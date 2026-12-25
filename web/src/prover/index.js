// Everything secret happens here, on the person's own device. Works in a browser and in Node.
// Numbers that go on chain are returned as Uint8Array, big-endian, ready to pass to the contract.
import { Noir } from "@noir-lang/noir_js";
import { barretenberg, join } from "./bb.js";
import { bytes32, hex, lunchInputs, readCertificate, readReceipt, signedText } from "./receipt.js";
import { leafOf, treePath } from "./tree.js";

const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n; // BN254 scalar field
// Grumpkin's generator: any point will do where only the adviser's own public key is wanted.
const G = ["1", "17631683881184975370165255887551781615748388533673675138860"];
const node = globalThis.process?.versions?.node;

const unzip = async (b) =>
  new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());

/** One of the committed files, unzipped if it is (some servers unzip on the way). */
async function load(url) {
  let b;
  if (url.protocol === "file:") b = await process.getBuiltinModule("node:fs/promises").readFile(url);
  else {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`could not load ${url.pathname}: ${r.status}`);
    b = new Uint8Array(await r.arrayBuffer());
  }
  return b[0] === 0x1f && b[1] === 0x8b ? unzip(b) : b;
}
/** Vite's dev server takes a file with no ending for a script, so a page gets these as part of the code. */
const KEYS = {
  lunch: async () => (node ? new URL("../../artifacts/lunch.vk", import.meta.url) : new URL((await import("../../artifacts/lunch.vk?url&inline")).default)),
  card: async () => (node ? new URL("../../artifacts/card.vk", import.meta.url) : new URL((await import("../../artifacts/card.vk?url&inline")).default)),
};
const json = async (url) => JSON.parse(new TextDecoder().decode(await load(url)));
const circuitFile = {
  lunch: () => json(new URL("../../artifacts/lunch.json", import.meta.url)),
  card: () => json(new URL("../../artifacts/card.json", import.meta.url)),
  open: () => json(new URL("../../artifacts/open.json", import.meta.url)),
};

async function execute(circuit, inputs) {
  if (!node) {
    // Vite moves the packages' code away from their .wasm files, so hand each one its address.
    const [acvm, abi, acvmWasm, abiWasm] = await Promise.all([
      import("@noir-lang/acvm_js"),
      import("@noir-lang/noirc_abi"),
      import("@noir-lang/acvm_js/web/acvm_js_bg.wasm?url"),
      import("@noir-lang/noirc_abi/web/noirc_abi_wasm_bg.wasm?url"),
    ]);
    await Promise.all([acvm.default({ module_or_path: acvmWasm.default }), abi.default({ module_or_path: abiWasm.default })]);
  }
  return new Noir(circuit).execute(inputs);
}

/** Barretenberg, ready: in this thread under Node, in a worker in a browser. */
async function prover() {
  const module = await WebAssembly.compile(await load(new URL("../../artifacts/barretenberg.wasm.gz", import.meta.url)));
  if (node) {
    const call = await barretenberg(module);
    return { call: async (name, input) => call(name, input), close() {} };
  }
  // shortcut: at most 8 threads, more has not been measured.
  const threads = globalThis.crossOriginIsolated ? Math.min(8, navigator.hardwareConcurrency || 1) : 1;
  const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  const post = (message) =>
    new Promise((ok, no) => {
      worker.onmessage = ({ data }) => (data.error ? no(new Error(data.error)) : ok(data.result));
      worker.onerror = (e) => no(new Error(e.message || "the prover did not start"));
      worker.postMessage(message);
    });
  // One question at a time: the worker's answers carry no name to tell them apart.
  let last = Promise.resolve();
  const ask = (message) => {
    const answer = last.then(() => post(message));
    last = answer.catch(() => {});
    return answer;
  };
  const close = () => worker.terminate();
  await ask({ module, threads }).catch((e) => {
    close();
    throw e;
  });
  return { call: (name, input) => ask({ name, input }), close };
}

function secretNumber(secret) {
  const n = /^0x[0-9a-fA-F]{1,64}$/.test(secret) ? BigInt(secret) : 0n;
  if (n === 0n || n >= FIELD) throw new Error("this is not a secret key");
  return n;
}

/** A new secret, for a worker's card or for an adviser's key. */
export function randomSecret() {
  for (;;) {
    const b = crypto.getRandomValues(new Uint8Array(32));
    b[0] &= 0x3f; // 254 bits, so most tries are under the modulus
    const n = BigInt(hex(b));
    if (n > 0n && n < FIELD) return hex(b);
  }
}

async function open(secret, sender, copy) {
  const [publicKey, plain] = (await execute(await circuitFile.open(), { secret: hex(bytes32(secretNumber(secret))), sender, copy })).returnValue;
  return { publicKey, plain };
}

/**
 * The tax adviser's key pair. `secret` is a 0x hex string under the curve order; `publicKey` is 64 bytes, x then y.
 * To make a new secret: 31 random bytes as hex always fit, 32 usually do not.
 */
export async function adviserKey(secret) {
  const { publicKey } = await open(secret, G, Array(7).fill("0"));
  return { secret, publicKey: join(publicKey.map(bytes32)) };
}

/**
 * Unlocks a claim's copy with the adviser's secret: the receipt's text (without its seal, which the proof already
 * checked) and the card's owner, which says whose lunch it was.
 */
export async function openCopy(secret, sender, copy) {
  if (sender.length !== 64 || copy.length !== 224) throw new Error("this is not a claim's copy");
  const fields = (b) => Array.from({ length: b.length / 32 }, (_, i) => hex(b.subarray(32 * i, 32 * i + 32)));
  const { plain } = await open(secret, fields(sender), fields(copy));
  const body = plain.slice(0, 6);
  if (!body.every((v) => BigInt(v) < 1n << 248n)) throw new Error("this copy is not locked to this secret");
  const all = join(body.map((v) => bytes32(v).subarray(1)));
  const text = new TextDecoder().decode(all.subarray(0, all.findLastIndex((c) => c !== 0) + 1));
  return { text, owner: bytes32(plain[6]) };
}

/** A key that is not a point of the curve would leave the copy readable by anyone, or by nobody. */
function checkAdviser(key) {
  const [x, y] = key.length === 64 ? [key.subarray(0, 32), key.subarray(32)].map((b) => BigInt(hex(b))) : [0n, 0n];
  if (x >= FIELD || y >= FIELD || (y * y - x * x * x + 17n) % FIELD !== 0n) {
    throw new Error("the adviser's key is broken: nothing was proved");
  }
}

async function sealed(receipt, point) {
  const key = await crypto.subtle.importKey("raw", point, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, receipt.signature, signedText(receipt.body));
}

/** The public setup points (Aztec Ignition), and the matching G2 point that Barretenberg checks them with. */
async function setup() {
  const points_buf = await load(new URL("../../artifacts/bn254_g1_compressed.dat", import.meta.url));
  const g2 = [
    "0118c4d5b837bcc2bc89b5b398b5974e9f5944073b32078b7e231fec938883b0",
    "260e01b251f6f1c7e7ff4e580791dee8ea51d87a358e038b4efe30fac09383c1",
    "22febda3c0c0632a56475b4214e5615e11e6dd3f96e6cea2854a87d4dacc5e55",
    "04fc6369f7110fe3d25156c1bb9a72859cf2a04641f99ba4ee413c80da6a5fe4",
  ];
  return { points_buf, num_points: points_buf.length / 32, g2_point: Uint8Array.from(g2.join("").match(/../g), (h) => parseInt(h, 16)) };
}

/**
 * Everything a worker's device does. Close it when done: in a browser it holds a few threads and some 200 MB.
 * A "card state" is { n, total, balance, card, spent }: how often the card was used, what it took this year, what is
 * on it, its own hash and the one-time code that spending it will show.
 */
export async function session() {
  const bb = await prover();
  // The setup points load at once, while the page waits for the network. A failed load is tried again by the next proof.
  let points;
  const ready = () => (points ??= setup().then((s) => bb.call("SrsInitSrs", s)).catch((e) => ((points = undefined), Promise.reject(e))));
  ready().catch(() => {});
  const hash = async (a, b) => (await bb.call("Poseidon2Hash", { inputs: [a, b] })).hash;
  const keys = async (worker) => {
    const secret = bytes32(secretNumber(worker));
    const [owner, name, seed] = await Promise.all([1, 2, 3].map((i) => hash(secret, bytes32(i))));
    return { owner, name, seed };
  };
  const cardOf = async (owner, total, balance, salt) => hash(owner, await hash(await hash(bytes32(total), bytes32(balance)), salt));

  /** What `join` needs: the card's owner and the blinding number of its first, empty card. */
  async function joining(worker) {
    const { owner, seed } = await keys(worker);
    return { owner, salt: await hash(seed, bytes32(0)) };
  }

  /**
   * Finds the card as it is now from the secret alone, by following it through the contract's spent codes.
   * `spent(code)` returns what that spending changed, in cents (positive for a lunch), or null if it has not happened.
   */
  async function state(worker, spent) {
    const { owner, name, seed } = await keys(worker);
    let total = 0n, balance = 0n;
    for (let n = 0; ; n++) {
      const card = await cardOf(owner, total, balance, await hash(seed, bytes32(n)));
      const code = await hash(name, card);
      const change = await spent(code);
      if (change === null || change === undefined) return { n, total, balance, card, spent: code };
      if (change > 0) total += BigInt(change);
      balance += BigInt(change);
    }
  }

  async function place(leaves, leaf, what) {
    const at = leaves.findIndex((l) => hex(l) === hex(leaf));
    if (at < 0) throw new Error(what);
    return treePath(hash, leaves, at);
  }

  async function run(name, inputs) {
    const circuit = await circuitFile[name]();
    const { witness, returnValue } = await execute(circuit, inputs);
    await ready();
    const r = await bb.call("CircuitProve", {
      circuit: {
        name,
        bytecode: await unzip(Uint8Array.from(atob(circuit.bytecode), (c) => c.charCodeAt(0))),
        verification_key: await load(await KEYS[name]()),
      },
      witness: await unzip(witness),
      settings: { ipa_accumulation: false, oracle_hash_type: "keccak", disable_zk: false, optimized_solidity_verifier: false },
    });
    return { publicInputs: join(r.public_inputs), proof: join(r.proof), returnValue };
  }

  /**
   * Proves that `qr` is today's receipt from a listed food till and that the card may take the lunch money.
   *   certificate the till's certificate, DER bytes      issuer  the number after R1-AT
   *   tills, cards  every leaf of the contract's till list and of the pot's card list, in order (32 bytes each)
   *   card        the state from `state()`                adviser the adviser's public key, 64 bytes
   *   scope       what the contract's scope(pot) returned  meal, grocery  the pot's limits in cents (BigInt)
   * Returns the claim's numbers, `publicInputs` (704 bytes) and `proof`.
   */
  async function lunch({ worker, card, qr, certificate, issuer, tills, cards, adviser, scope, meal, grocery }) {
    const receipt = readReceipt(qr), key = readCertificate(certificate);
    if (receipt.serial !== key.serial) throw new Error("this receipt was sealed by another till than the certificate's");
    if (receipt.issuer !== Number(issuer)) throw new Error(`this receipt says R1-AT${receipt.issuer}, the certificate was added under ${issuer}`);
    if (!(await sealed(receipt, key.point))) throw new Error("the receipt's seal is wrong: it was changed, or another till made it");
    if (receipt.void) throw new Error(`this is a ${receipt.void} receipt: nothing was paid`);
    if (receipt.cents <= 0n || receipt.cents >= 1n << 40n) throw new Error("this receipt's total is not an amount that was paid");
    checkAdviser(adviser);

    let kind, till;
    for (const k of [1, 2]) {
      const leaf = await leafOf(hash, key, receipt.serial, receipt.issuer, k);
      const at = tills.findIndex((l) => hex(l) === hex(leaf));
      if (at >= 0) [kind, till] = [k, await treePath(hash, tills, at)];
    }
    if (!till) throw new Error("this till is not on the list of food tills");
    const limit = kind === 1 ? meal : grocery;
    const amount = receipt.cents < limit ? receipt.cents : limit;
    if (card.total + amount > 176_000n) throw new Error("this year's tax-free lunches are used up");
    const mine = await place(cards, card.card, "your card is not on the pot's list: join the pot first");

    const inputs = lunchInputs(receipt, {
      amount, day: receipt.time / 1_000_000n, meal, grocery, scope, adviser, worker: hex(bytes32(secretNumber(worker))),
      key, path: till.path, right: till.right, kind, state: card, cardPath: mine.path, cardRight: mine.right, ephemeral: randomSecret(),
    });
    const r = await run("lunch", inputs);
    const field = (from, n = 1) => r.publicInputs.slice(32 * from, 32 * (from + n));
    return {
      kind,
      amount,
      day: receipt.time / 1_000_000n,
      tillRoot: field(7),
      used: field(8),
      sender: field(9, 2),
      copy: field(11, 7),
      cardRoot: field(18),
      spent: field(19),
      newCard: field(20),
      dayCode: field(21),
      publicInputs: r.publicInputs,
      proof: r.proof,
    };
  }

  /**
   * Proves that the card holds at least `amount` cents, to cash it out. With `report` (and amount 0) it also tells the
   * card's owner and this year's total. `to` and `scope` are what the contract's payee() and scope() returned.
   */
  async function spend({ worker, card, cards, amount, to, scope, report = false }) {
    if (amount > card.balance) throw new Error("not that much is on the card");
    const mine = await place(cards, card.card, "your card is not on the pot's list: join the pot first");
    const r = await run("card", {
      amount: String(amount), to: hex(to), scope: hex(scope), worker: hex(bytes32(secretNumber(worker))), n: card.n,
      total: String(card.total), balance: String(card.balance), card_path: mine.path.map(hex), card_right: mine.right, report,
    });
    const field = (i) => r.publicInputs.slice(32 * i, 32 * (i + 1));
    return { cardRoot: field(3), spent: field(4), newCard: field(5), owner: field(6), total: BigInt(hex(field(7))), publicInputs: r.publicInputs, proof: r.proof };
  }

  return { hash, joining, state, lunch, spend, close: () => bb.close() };
}
