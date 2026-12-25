// Everything secret happens here, on the person's own device. Works in a browser and in Node.
// Numbers that go on chain are returned as Uint8Array, big-endian, ready to pass to the contract.
import { Noir } from "@noir-lang/noir_js";
import { barretenberg, join } from "./bb.js";
import { bytes32, circuitInputs, hex, readCertificate, readReceipt, signedText } from "./receipt.js";
import { leafOf, treePath } from "./tree.js";

const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n; // BN254 scalar field
// Grumpkin's generator: any point will do where only the company's own public key is wanted.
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
/** Vite's dev server takes a file with no ending for a script, so a page gets this one as part of the code. */
const verificationKey = async () =>
  load(node ? new URL("../../artifacts/vk", import.meta.url) : new URL((await import("../../artifacts/vk?url&inline")).default));
const json = async (url) => JSON.parse(new TextDecoder().decode(await load(url)));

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
  const ask = (message) =>
    new Promise((ok, no) => {
      worker.onmessage = ({ data }) => (data.error ? no(new Error(data.error)) : ok(data.result));
      worker.onerror = (e) => no(new Error(e.message || "the prover did not start"));
      worker.postMessage(message);
    });
  const close = () => worker.terminate();
  await ask({ module, threads }).catch((e) => {
    close();
    throw e;
  });
  return { call: (name, input) => ask({ name, input }), close };
}

function secretNumber(secret) {
  const n = /^0x[0-9a-fA-F]{1,64}$/.test(secret) ? BigInt(secret) : 0n;
  if (n === 0n || n >= FIELD) throw new Error("this is not a company secret");
  return n;
}

function randomSecret() {
  for (;;) {
    const b = crypto.getRandomValues(new Uint8Array(32));
    b[0] &= 0x3f; // 254 bits, so most tries are under the modulus
    const n = BigInt(hex(b));
    if (n > 0n && n < FIELD) return hex(b);
  }
}

async function open(secret, sender, copy) {
  const circuit = await json(new URL("../../artifacts/open.json", import.meta.url));
  const [publicKey, plain] = (await execute(circuit, { secret: hex(bytes32(secretNumber(secret))), sender, copy })).returnValue;
  return { publicKey, plain };
}

/**
 * The company's key pair. `secret` is a 0x hex string under the curve order; `publicKey` is 64 bytes, x then y.
 * To make a new secret: 31 random bytes as hex always fit, 32 usually do not.
 */
export async function companyKey(secret) {
  const { publicKey } = await open(secret, G, Array(8).fill("0"));
  return { secret, publicKey: join(publicKey.map(bytes32)) };
}

/** A company key that is not a point of the curve would leave the receipt readable by anyone, or by nobody. */
function checkCompany(key) {
  const [x, y] = key.length === 64 ? [key.subarray(0, 32), key.subarray(32)].map((b) => BigInt(hex(b))) : [0n, 0n];
  if (x >= FIELD || y >= FIELD || (y * y - x * x * x + 17n) % FIELD !== 0n) {
    throw new Error("the company's key is broken: nothing was proved");
  }
}

async function sealed(receipt, point) {
  const key = await crypto.subtle.importKey("raw", point, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, receipt.signature, signedText(receipt.body));
}

/**
 * Proves that `qr` is a receipt from a listed till.
 *   qr          the whole text of the receipt's QR code
 *   certificate the till's certificate, DER bytes
 *   issuer      the number after R1-AT that the certificate was added under
 *   leaves      every leaf of the contract's till list, in order (32 bytes each)
 *   company     the company's public key, 64 bytes
 *   who         what the contract's who(pot, address) returned, 32 bytes
 *   from, to    what the contract's window(pot) returned (BigInt, yyyymmddhhmmss)
 * Returns { cents (BigInt), root, used, sender (64 bytes), copy (256 bytes), publicInputs (576 bytes), proof }.
 */
export async function prove({ qr, certificate, issuer, leaves, company, who, from, to }) {
  const receipt = readReceipt(qr), key = readCertificate(certificate);
  if (receipt.serial !== key.serial) throw new Error("this receipt was sealed by another till than the certificate's");
  if (receipt.issuer !== Number(issuer)) throw new Error(`this receipt says R1-AT${receipt.issuer}, the certificate was added under ${issuer}`);
  if (!(await sealed(receipt, key.point))) throw new Error("the receipt's seal is wrong: it was changed, or another till made it");
  if (receipt.void) throw new Error(`this is a ${receipt.void} receipt: nothing was paid`);
  if (receipt.cents <= 0n || receipt.cents >= 1n << 40n) throw new Error("this receipt's total is not an amount that was paid");
  if (receipt.time < from || receipt.time > to) throw new Error("this receipt is outside the dates that can be claimed now");
  checkCompany(company);

  const circuit = await json(new URL("../../artifacts/receipt.json", import.meta.url));
  const bb = await prover();
  try {
    const hash = async (a, b) => (await bb.call("Poseidon2Hash", { inputs: [a, b] })).hash;
    const leaf = hex(await leafOf(hash, key, receipt.serial, receipt.issuer));
    const at = leaves.findIndex((l) => hex(l) === leaf);
    if (at < 0) throw new Error("this till is not on the list: add its certificate first");

    const { path, right } = await treePath(hash, leaves, at);
    const inputs = circuitInputs(receipt, { key, path, right, company, who, from, to, secret: randomSecret() });
    const { witness } = await execute(circuit, inputs);
    await bb.call("SrsInitSrs", await setup());
    const r = await bb.call("CircuitProve", {
      circuit: {
        name: "receipt",
        bytecode: await unzip(Uint8Array.from(atob(circuit.bytecode), (c) => c.charCodeAt(0))),
        verification_key: await verificationKey(),
      },
      witness: await unzip(witness),
      settings: { ipa_accumulation: false, oracle_hash_type: "keccak", disable_zk: false, optimized_solidity_verifier: false },
    });
    const publicInputs = join(r.public_inputs), field = (from, n = 1) => publicInputs.slice(32 * from, 32 * (from + n));
    return {
      cents: receipt.cents,
      root: field(6),
      used: field(7),
      sender: field(8, 2),
      copy: field(10, 8),
      publicInputs,
      proof: join(r.proof),
    };
  } finally {
    bb.close();
  }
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
 * Unlocks a claim's copy with the company's secret. Returns the receipt's QR text. Its signature may be the other of the
 * two that fit (the "low" one), so do not compare the whole text with the code as printed.
 */
export async function openCopy(secret, sender, copy) {
  if (sender.length !== 64 || copy.length !== 256) throw new Error("this is not a claim's copy");
  const fields = (b) => Array.from({ length: b.length / 32 }, (_, i) => hex(b.subarray(32 * i, 32 * i + 32)));
  const { plain } = await open(secret, fields(sender), fields(copy));
  if (!plain.every((v) => BigInt(v) < 1n << 248n)) throw new Error("this copy is not locked to this secret");
  const all = join(plain.map((v) => bytes32(v).subarray(1))), body = all.subarray(0, 168);
  const text = new TextDecoder().decode(body.subarray(0, body.findLastIndex((c) => c !== 0) + 1));
  return `${text}_${btoa(String.fromCharCode(...all.subarray(168, 232)))}`;
}
