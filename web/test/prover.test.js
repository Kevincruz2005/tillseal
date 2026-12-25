import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, createPublicKey, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Noir } from "@noir-lang/noir_js";
import { adviserKey, openCopy, randomSecret, session } from "../src/prover/index.js";
import { ringUp } from "../src/prover/practice.js";
import { bytes32, hex, lunchInputs, readCertificate, readReceipt, signedText } from "../src/prover/receipt.js";
import { leafOf, treePath } from "../src/prover/tree.js";

const file = (name) => readFileSync(new URL(name, import.meta.url));
const { issuer, tills } = JSON.parse(file("../src/prover/practice-tills.json"));
const circuit = new Noir(JSON.parse(file("../artifacts/lunch.json")));
const cardCircuit = new Noir(JSON.parse(file("../artifacts/card.json")));
const certificate = (till) => Buffer.from(till.certificate, "base64");

const [TILL, OTHER, GROCERY, UNLISTED] = [tills[4], tills[1], tills[14], tills[19]];
const LISTED = [...tills.slice(0, 5), GROCERY];
const TIME = "2026-12-24T13:14:15", DAY = 20261224n;
const SCOPE = bytes32(0x1234567890abcdefn);
const [MEAL, SHOP] = [800n, 200n];
const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

let kit, leaves, adviser, worker, first, cards, honest, qr, result;
/** Stands in for the contract's `spent`: what each one-time code of the card changed. */
const spent = new Map();
const lookup = async (code) => spent.get(hex(code)) ?? null;

const cardOf = async (hash, owner, total, balance, salt) => hash(owner, await hash(await hash(bytes32(total), bytes32(balance)), salt));
/** What the contract does on `join`: the first card, with nothing on it. */
const join_ = async (who) => {
  const { owner, salt } = await kit.joining(who);
  return cardOf(kit.hash, owner, 0, 0, salt);
};

before(async () => {
  kit = await session();
  leaves = [];
  for (const t of LISTED) leaves.push(await leafOf(kit.hash, readCertificate(certificate(t)), BigInt("0x" + t.serial), t.issuer, t.kind));
  adviser = await adviserKey(randomSecret());
  worker = randomSecret();
  cards = [await join_(randomSecret()), await join_(worker), await join_(randomSecret())];
  qr = await ringUp(TILL, 1250, { time: TIME });
  first = await kit.state(worker, lookup);
  honest = { worker, card: first, qr, certificate: certificate(TILL), issuer: 9, tills: leaves, cards, adviser: adviser.publicKey, scope: SCOPE, meal: MEAL, grocery: SHOP };
  result = await kit.lunch(honest);
});
after(() => kit.close());

/** The circuit's inputs for a receipt, with no friendly checks in the way. */
async function inputs(text, { till = TILL, at = 4, who = worker, card = first, parsed, ...more } = {}) {
  const r = parsed ?? readReceipt(text);
  const { path, right } = await treePath(kit.hash, leaves, at);
  const mine = await treePath(kit.hash, cards, 1);
  const limit = till.kind === 2 ? SHOP : MEAL;
  return {
    ...lunchInputs(r, {
      amount: r.cents < limit ? r.cents : limit, day: r.time / 1_000_000n, meal: MEAL, grocery: SHOP, scope: SCOPE, adviser: adviser.publicKey,
      worker: who, key: readCertificate(certificate(till)), path, right, kind: till.kind, state: card, cardPath: mine.path, cardRight: mine.right, ephemeral: "0x07",
    }),
    ...more,
  };
}
const run = async (...args) => (await circuit.execute(await inputs(...args))).returnValue;

test("20 practice tills, each certified by the practice issuer and holding its own key", () => {
  const n = Buffer.from(issuer.modulus, "hex").toString("base64url");
  const issuerKey = createPublicKey({ key: { kty: "RSA", n, e: "AQAB" }, format: "jwk" });
  assert.equal(tills.length, 20);
  assert.equal(new Set(tills.map((t) => t.serial)).size, 20);
  assert.deepEqual([1, 2, 0].map((k) => tills.filter((t) => t.kind === k).length), [14, 4, 2]);
  for (const till of tills) {
    const x509 = new X509Certificate(certificate(till));
    assert.ok(x509.verify(issuerKey));
    assert.equal(x509.publicKey.export({ format: "jwk" }).x, till.privateKey.x);
    assert.equal(readCertificate(certificate(till)).serial, BigInt("0x" + till.serial));
    assert.ok(certificate(till).includes(Buffer.from("06072a28000a010b01", "hex")), "till mark");
  }
});

test("hashes like the circuit and the contract", async () => {
  // ONE_TWO, ONE_TILL_ROOT and FIRST_CARD in contracts/tillseal/src/test.rs
  assert.equal(hex(await kit.hash(bytes32(1), bytes32(2))), "0x038682aa1cb5ae4e0a3f13da432a95c77c5c111f6f030faf9cad641ce1ed7383");
  const till = readCertificate(file("../../contracts/tillseal/testdata/till.der"));
  const { root } = await treePath(kit.hash, [await leafOf(kit.hash, till, till.serial, 9, 1)], 0);
  assert.equal(hex(root), "0x2ca931a965686a7fe285bffe345bf730788d9dfd0a386922161d856ffb5da443");
  assert.equal(hex(await cardOf(kit.hash, bytes32(1), 0, 0, bytes32(2))), "0x2afab46246afe87ed6346a96741e34338f9663b1617e6126ae81915bb2bb01a1");
});

test("an honest proof says what the contract will build", async () => {
  const d = createHash("sha256").update(signedText(readReceipt(qr).body)).digest();
  assert.equal(result.amount, 800n, "a 12.50 bill pays the 8 euro limit");
  assert.equal(result.day, DAY);
  assert.equal(result.kind, 1);
  assert.equal(hex(result.tillRoot), hex((await treePath(kit.hash, leaves, 4)).root));
  assert.equal(hex(result.used), hex(await kit.hash(bytes32(hex(d.subarray(0, 16))), bytes32(hex(d.subarray(16))))));
  assert.equal(hex(result.cardRoot), hex((await treePath(kit.hash, cards, 1)).root));
  assert.equal(hex(result.spent), hex(first.spent));
  assert.equal(result.copy.length, 224);
  assert.equal(result.publicInputs.length, 704);
  const fields = [800n, DAY, MEAL, SHOP, BigInt(hex(SCOPE))].map(bytes32);
  const rest = [result.tillRoot, result.used, result.sender, result.copy, result.cardRoot, result.spent, result.newCard, result.dayCode];
  assert.equal(hex(result.publicInputs), hex(Buffer.concat([...fields, adviser.publicKey, ...rest])));
  assert.equal(result.proof.length, 9152);
});

const bb = process.env.BB ?? "bb";
const noBb = spawnSync(bb, ["--version"]).status === 0 ? false : "bb not found (set BB=/path/to/bb)";
/** The native checker, as independent of this code as it gets. */
function check(name, publicInputs, proof) {
  const dir = mkdtempSync(join(tmpdir(), "tillseal-"));
  try {
    writeFileSync(join(dir, "proof"), proof);
    writeFileSync(join(dir, "public_inputs"), publicInputs);
    const vk = new URL(`../artifacts/${name}.vk`, import.meta.url).pathname;
    execFileSync(bb, ["verify", "-k", vk, "-p", join(dir, "proof"), "-i", join(dir, "public_inputs"), "-t", "evm"], { stdio: "pipe" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
test("the native checker accepts the lunch proof, and no changed one", { skip: noBb }, () => {
  check("lunch", result.publicInputs, result.proof);
  for (const field of [0, 1, 4]) { // amount, day, scope
    const changed = result.publicInputs.slice();
    changed[32 * field + 31] ^= 1;
    assert.throws(() => check("lunch", changed, result.proof), `public value ${field}`);
  }
});

test("two proofs of one receipt share their one-time codes, not their locked copies", async () => {
  const again = await kit.lunch(honest);
  for (const same of ["used", "spent", "dayCode", "newCard"]) assert.equal(hex(again[same]), hex(result[same]), same);
  assert.notEqual(hex(again.sender), hex(result.sender));
  assert.notEqual(hex(again.copy), hex(result.copy));
});

test("the payout is the bill or the limit for that kind of shop, never anything else", async () => {
  const paid = async (cents, till, at) => (await circuit.execute(await inputs(await ringUp(till, cents, { time: TIME }), { till, at }))).returnValue;
  await paid(500, TILL, 4);
  await paid(1250, GROCERY, 5);
  await paid(150, GROCERY, 5);
  for (const [cents, amount, till, at] of [[1250, "1250", TILL, 4], [1250, "799", TILL, 4], [1250, "800", GROCERY, 5], [500, "800", TILL, 4]]) {
    const r = await ringUp(till, cents, { time: TIME });
    await assert.rejects(circuit.execute(await inputs(r, { till, at, amount })), /another amount/, `${cents} paid ${amount}`);
  }
});

test("a grocery till cannot pass for a restaurant", async () => {
  const r = await ringUp(GROCERY, 1250, { time: TIME });
  // Claiming the restaurant's limit means claiming another leaf, so another till list.
  const [root] = await run(r, { till: GROCERY, at: 5, kind: 1, amount: "800" });
  assert.notEqual(root, hex((await treePath(kit.hash, leaves, 5)).root));
  await assert.rejects(run(r, { till: GROCERY, at: 5, kind: 3 }), /not a food till/);
});

test("a printed issuer number cannot stand in for the kind of shop", async () => {
  // issuer + 2^32 with kind 1 would hash like issuer with kind 2.
  const text = await ringUp({ ...GROCERY, issuer: 9 + 2 ** 32 }, 1250, { time: TIME });
  const cut = text.lastIndexOf("_"), body = new TextEncoder().encode(text.slice(0, cut));
  const signature = new Uint8Array(Buffer.from(text.slice(cut + 1), "base64"));
  const s = BigInt(hex(signature.subarray(32)));
  if (s > P256_ORDER / 2n) signature.set(bytes32(P256_ORDER - s), 32);
  const bars = [...body].flatMap((c, i) => (c === 95 ? [i] : []));
  const parsed = { body, signature, timeAt: bars[3], turnoverAt: bars[9], cents: 1250n, time: 20261224131415n };
  await assert.rejects(run("", { till: GROCERY, at: 5, parsed, kind: 1, amount: "800" }), /assert_max_bit_size/);
});

/** `lunch` says why; and with its checks out of the way the circuit still refuses. */
async function cheat(change, message, circuitInput, reason) {
  await assert.rejects(kit.lunch({ ...honest, ...change }), message);
  await assert.rejects(circuit.execute(circuitInput), reason);
}

test("a changed amount on the receipt", async () => {
  const changed = qr.replace("_12,50_", "_92,50_");
  assert.notEqual(changed, qr);
  await cheat({ qr: changed }, /seal is wrong/, await inputs(changed), /no real seal/);
});

test("a changed signature", async () => {
  const cut = qr.lastIndexOf("_") + 1, sig = Buffer.from(qr.slice(cut), "base64");
  sig[5] ^= 1;
  const changed = qr.slice(0, cut) + sig.toString("base64");
  await cheat({ qr: changed }, /seal is wrong/, await inputs(changed), /no real seal/);
});

test("another till's certificate", async () => {
  await cheat({ certificate: certificate(OTHER) }, /another till/, await inputs(qr, { till: OTHER, at: 1 }), /no real seal/);
});

test("another till signing this till's receipt", async () => {
  const forged = await ringUp({ ...TILL, privateKey: OTHER.privateKey }, 1250, { time: TIME });
  await cheat({ qr: forged }, /seal is wrong/, await inputs(forged), /no real seal/);
});

test("a receipt from another day than claimed", async () => {
  await assert.rejects(circuit.execute(await inputs(qr, { day: "20261225" })), /another day/);
});

test("cancelled, training and unpaid receipts", async () => {
  for (const [kind, word] of [["STO", /cancelled/], ["TRA", /training/]]) {
    const unpaid = await ringUp(TILL, 1250, { time: TIME, kind });
    await cheat({ qr: unpaid }, word, await inputs(unpaid), /nothing was paid/);
  }
  const nothing = await ringUp(TILL, 0, { time: TIME });
  await assert.rejects(kit.lunch({ ...honest, qr: nothing }), /not an amount that was paid/);
  await assert.rejects(circuit.execute(await inputs(nothing)), /nothing was paid/);
  const back = await ringUp(TILL, -1250, { time: TIME });
  await assert.rejects(kit.lunch({ ...honest, qr: back }), /not an amount that was paid/);
  await assert.rejects(circuit.execute(await inputs(back, { amount: "800" })));
});

test("pointing the circuit at the wrong field", async () => {
  // The prover says where the time and the void mark start; a lie there would move a date or hide a cancellation.
  const good = await inputs(qr);
  for (const wrong of [{ time_at: good.time_at - 1 }, { time_at: good.turnover_at }, { turnover_at: good.turnover_at - 1 }]) {
    await assert.rejects(circuit.execute({ ...good, ...wrong }), /wrong positions|bad time|not a digit/);
  }
  const cancelled = await inputs(await ringUp(TILL, 1250, { time: TIME, kind: "STO" }));
  await assert.rejects(circuit.execute({ ...cancelled, turnover_at: cancelled.time_at }), /wrong positions/);
});

test("a till nobody marked as selling food", async () => {
  const own = await ringUp(UNLISTED, 1250, { time: TIME });
  await assert.rejects(kit.lunch({ ...honest, qr: own, certificate: certificate(UNLISTED) }), /not on the list of food tills/);
  // The circuit cannot know the list; it proves a root, and the contract refuses roots that never existed.
  const [root] = await run(own, { till: { ...UNLISTED, kind: 1 }, at: 4 });
  for (let n = 1; n <= leaves.length; n++) assert.notEqual(root, hex((await treePath(kit.hash, leaves.slice(0, n), 0)).root));
});

test("a year has at most 220 lunches of 8 euro", async () => {
  const full = { ...first, total: 176_000n - 799n };
  await assert.rejects(kit.lunch({ ...honest, card: full }), /used up/);
  await assert.rejects(run(qr, { card: full }), /more than a year of lunches/);
});

test("a card that is not on the list proves another root", async () => {
  const [, , , , [root]] = await run(qr, { card: { ...first, balance: 5000n } });
  assert.notEqual(root, hex(result.cardRoot));
  const [, , , , [theirs]] = await run(qr, { who: randomSecret() });
  assert.notEqual(theirs, hex(result.cardRoot));
});

test("things that do not fit", async () => {
  await assert.rejects(kit.lunch({ ...honest, issuer: 8 }), /added under 8/);
  await assert.rejects(kit.lunch({ ...honest, qr: await ringUp({ ...TILL, id: "X".repeat(80) }, 1250, { time: TIME }) }), /longer than the proof/);
  await assert.rejects(kit.lunch({ ...honest, certificate: Buffer.from("not a certificate") }), /not a till's certificate/);
  const stranger = await kit.state(randomSecret(), lookup);
  await assert.rejects(kit.lunch({ ...honest, card: stranger }), /join the pot first/);
});

test("after a lunch the card is found again from the secret alone, and can be cashed out and reported", async () => {
  spent.set(hex(result.spent), 800n);
  cards.push(result.newCard);
  const now = await kit.state(worker, lookup);
  assert.deepEqual([now.n, now.total, now.balance, hex(now.card)], [1, 800n, 800n, hex(result.newCard)]);
  // The new card is a fresh proof's input: a second lunch of the same day shows the same day code.
  const second = await kit.lunch({ ...honest, card: now, qr: await ringUp(TILL, 900, { time: TIME }) });
  assert.equal(hex(second.dayCode), hex(result.dayCode));
  assert.notEqual(hex(second.spent), hex(result.spent));

  const to = bytes32(0xbeefn);
  const out = await kit.spend({ worker, card: now, cards, amount: 500n, to, scope: SCOPE });
  assert.equal(hex(out.spent), hex(now.spent));
  assert.equal(out.total, 0n);
  assert.equal(hex(out.owner), hex(bytes32(0)));
  assert.equal(out.publicInputs.length, 8 * 32);
  assert.equal(hex(out.publicInputs.slice(0, 96)), hex(Buffer.concat([bytes32(500), to, SCOPE])));

  const report = await kit.spend({ worker, card: now, cards, amount: 0n, to, scope: SCOPE, report: true });
  assert.equal(report.total, 800n);
  assert.equal(hex(report.owner), hex((await kit.joining(worker)).owner));
  assert.equal(hex(report.newCard), hex((await kit.spend({ worker, card: now, cards, amount: 0n, to, scope: SCOPE })).newCard));

  const mine = await treePath(kit.hash, cards, 3);
  const over = { amount: "801", to: hex(to), scope: hex(SCOPE), worker, n: 1, total: "800", balance: "800", card_path: mine.path.map(hex), card_right: mine.right, report: false };
  await assert.rejects(cardCircuit.execute(over), /not that much on the card/);
  await assert.rejects(kit.spend({ worker, card: now, cards, amount: 801n, to, scope: SCOPE }), /not that much/);
});

test("the native checker accepts the card proof, and no changed one", { skip: noBb }, async () => {
  const now = await kit.state(worker, lookup);
  const out = await kit.spend({ worker, card: now, cards, amount: 500n, to: bytes32(7), scope: SCOPE });
  check("card", out.publicInputs, out.proof);
  const changed = out.publicInputs.slice();
  changed[31] ^= 1; // one cent more
  assert.throws(() => check("card", changed, out.proof));
});

test("the adviser unlocks the receipt and whose lunch it was, and only the adviser", async () => {
  const { text, owner } = await openCopy(adviser.secret, result.sender, result.copy);
  assert.equal(text, qr.slice(0, qr.lastIndexOf("_")));
  assert.equal(hex(owner), hex((await kit.joining(worker)).owner));
  await assert.rejects(openCopy(randomSecret(), result.sender, result.copy), /not locked to this secret/);
});

test("adviser keys", async () => {
  const one = await adviserKey("0x01"); // the generator itself
  assert.equal(hex(one.publicKey), hex(Buffer.concat([bytes32(1), bytes32(17631683881184975370165255887551781615748388533673675138860n)])));
  for (const bad of [undefined, "0x0", "12", "0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001"]) {
    await assert.rejects(adviserKey(bad), /not a secret key/);
  }
  // The circuit would lock to (0,0), which anyone can open; the contract refuses such a key too.
  const offCurve = Buffer.concat([bytes32(1), bytes32(1)]);
  for (const broken of [new Uint8Array(64), new Uint8Array(0), offCurve]) {
    await assert.rejects(kit.lunch({ ...honest, adviser: broken }), /adviser's key is broken/);
  }
});
