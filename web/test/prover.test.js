import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, createPublicKey, randomBytes, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, test } from "node:test";
import { gunzipSync } from "node:zlib";
import { Noir } from "@noir-lang/noir_js";
import { barretenberg } from "../src/prover/bb.js";
import { companyKey, openCopy, prove } from "../src/prover/index.js";
import { ringUp } from "../src/prover/practice.js";
import { bytes32, circuitInputs, hex, readCertificate, readReceipt, signedText } from "../src/prover/receipt.js";
import { leafOf, treePath } from "../src/prover/tree.js";

const file = (name) => readFileSync(new URL(name, import.meta.url));
const { issuer, tills } = JSON.parse(file("../src/prover/practice-tills.json"));
const circuit = new Noir(JSON.parse(file("../artifacts/receipt.json")));
const certificate = (till) => Buffer.from(till.certificate, "base64");

const [TILL, OTHER, UNLISTED] = [tills[4], tills[1], tills[19]];
const TIME = "2026-12-24T13:14:15", FROM = 20261223000000n, TO = 20261225235959n;
const WHO = bytes32(0x1234567890abcdefn);
const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

const newSecret = () => "0x" + randomBytes(31).toString("hex");

let hash, leaves, company, honest, qr, result;

before(async () => {
  const call = await barretenberg(await WebAssembly.compile(gunzipSync(file("../artifacts/barretenberg.wasm.gz"))));
  hash = (a, b) => call("Poseidon2Hash", { inputs: [a, b] }).hash;
  leaves = [];
  for (const t of tills.slice(0, 5)) leaves.push(await leafOf(hash, readCertificate(certificate(t)), BigInt("0x" + t.serial), t.issuer));
  company = await companyKey(newSecret());
  qr = await ringUp(TILL, 1250, { time: TIME });
  honest = { qr, certificate: certificate(TILL), issuer: 9, leaves, company: company.publicKey, who: WHO, from: FROM, to: TO };
  result = await prove(honest);
});

/** The circuit's inputs for a receipt, with no friendly checks in the way. */
async function inputs(text, till = TILL, at = 4) {
  const { path, right } = await treePath(hash, leaves, at);
  return circuitInputs(readReceipt(text), {
    key: readCertificate(certificate(till)), path, right, company: company.publicKey, who: WHO, from: FROM, to: TO, secret: "0x07",
  });
}

test("20 practice tills, each certified by the practice issuer and holding its own key", () => {
  const n = Buffer.from(issuer.modulus, "hex").toString("base64url");
  const issuerKey = createPublicKey({ key: { kty: "RSA", n, e: "AQAB" }, format: "jwk" });
  assert.equal(tills.length, 20);
  assert.equal(new Set(tills.map((t) => t.serial)).size, 20);
  for (const till of tills) {
    const x509 = new X509Certificate(certificate(till));
    assert.ok(x509.verify(issuerKey));
    assert.equal(x509.publicKey.export({ format: "jwk" }).x, till.privateKey.x);
    assert.equal(readCertificate(certificate(till)).serial, BigInt("0x" + till.serial));
    assert.ok(certificate(till).includes(Buffer.from("06072a28000a010b01", "hex")), "till mark");
  }
});

test("hashes like the circuit and the contract", async () => {
  // ONE_TWO and ONE_TILL_ROOT in contracts/tillseal/src/test.rs
  assert.equal(hex(await hash(bytes32(1), bytes32(2))), "0x038682aa1cb5ae4e0a3f13da432a95c77c5c111f6f030faf9cad641ce1ed7383");
  const till = readCertificate(file("../../contracts/tillseal/testdata/till.der"));
  const { root } = await treePath(hash, [await leafOf(hash, till, till.serial, 9)], 0);
  assert.equal(hex(root), "0x1d7074cf1cca3e264225b9be6e5b2d4105073ff14b289e5d699b77d755440bde");
});

test("the circuit reaches the same root from any place in the list", async () => {
  for (const at of [0, 3, 4]) {
    const { returnValue } = await circuit.execute(await inputs(await ringUp(tills[at], 5, { time: TIME }), tills[at], at));
    assert.equal(returnValue[0], hex((await treePath(hash, leaves, at)).root));
  }
});

test("an honest proof says what the contract will build", async () => {
  const fields = [1250n, FROM, TO, BigInt(hex(WHO))].map(bytes32);
  const d = createHash("sha256").update(signedText(readReceipt(qr).body)).digest();
  assert.equal(result.cents, 1250n);
  assert.equal(hex(result.root), hex((await treePath(hash, leaves, 4)).root));
  assert.equal(hex(result.used), hex(await hash(bytes32(hex(d.subarray(0, 16))), bytes32(hex(d.subarray(16))))));
  assert.equal(result.sender.length, 64);
  assert.equal(result.copy.length, 256);
  assert.equal(result.publicInputs.length, 576);
  assert.equal(
    hex(result.publicInputs),
    hex(Buffer.concat([...fields, company.publicKey, result.root, result.used, result.sender, result.copy])),
  );
  assert.equal(result.proof.length, 9152);
});

test("two proofs of one receipt share only its one-time code", async () => {
  const again = await prove(honest);
  assert.equal(hex(again.used), hex(result.used));
  assert.notEqual(hex(again.sender), hex(result.sender));
  assert.notEqual(hex(again.copy), hex(result.copy));
});

const bb = process.env.BB ?? "bb";
const noBb = spawnSync(bb, ["--version"]).status === 0 ? false : "bb not found (set BB=/path/to/bb)";
test("the native checker accepts the proof, and no changed one", { skip: noBb }, () => {
  const dir = mkdtempSync(join(tmpdir(), "tillseal-"));
  const verify = (publicInputs) => {
    writeFileSync(join(dir, "proof"), result.proof);
    writeFileSync(join(dir, "public_inputs"), publicInputs);
    const vk = new URL("../artifacts/vk", import.meta.url).pathname;
    execFileSync(bb, ["verify", "-k", vk, "-p", join(dir, "proof"), "-i", join(dir, "public_inputs"), "-t", "evm"], { stdio: "pipe" });
  };
  try {
    verify(result.publicInputs);
    const more = result.publicInputs.slice();
    more[31] ^= 1; // one cent more
    assert.throws(() => verify(more));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the company unlocks the receipt, and only the company", async () => {
  // Till signatures come in two forms; the proof takes the low one, so a high one must still work.
  const isHigh = (text) => BigInt("0x" + Buffer.from(text.slice(text.lastIndexOf("_") + 1), "base64").subarray(32).toString("hex")) > P256_ORDER / 2n;
  for (const high of [false, true]) {
    let text;
    do text = await ringUp(TILL, 1250, { time: TIME });
    while (isHigh(text) !== high);
    const { returnValue: [, , sender, copy] } = await circuit.execute(await inputs(text));
    const opened = await openCopy(company.secret, Buffer.concat(sender.map(bytes32)), Buffer.concat(copy.map(bytes32)));
    assert.equal(opened.slice(0, opened.lastIndexOf("_")), text.slice(0, text.lastIndexOf("_")));
    assert.equal(isHigh(opened), false);
    if (!high) assert.equal(opened, text);
    const { signature, body } = readReceipt(opened);
    const key = await crypto.subtle.importKey("raw", readCertificate(certificate(TILL)).point, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    assert.ok(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, signature, signedText(body)));
  }
  assert.equal(await openCopy(company.secret, result.sender, result.copy).then((t) => t.split("_")[5]), "12,50");
  await assert.rejects(openCopy(newSecret(), result.sender, result.copy), /not locked to this secret/);
});

test("company keys", async () => {
  const one = await companyKey("0x01"); // the generator itself
  assert.equal(hex(one.publicKey), hex(Buffer.concat([bytes32(1), bytes32(17631683881184975370165255887551781615748388533673675138860n)])));
  assert.equal(hex((await companyKey(company.secret)).publicKey), hex(company.publicKey));
  for (const bad of [undefined, "0x0", "12", "0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001"]) {
    await assert.rejects(companyKey(bad), /not a company secret/);
  }
  // The circuit would lock to (0,0), which anyone can open; the contract refuses such a key too.
  const offCurve = Buffer.concat([bytes32(1), bytes32(1)]);
  for (const broken of [new Uint8Array(64), new Uint8Array(0), offCurve]) {
    await assert.rejects(prove({ ...honest, company: broken }), /company's key is broken/);
  }
});

/** `prove` says why; and with its checks out of the way the circuit still refuses. */
async function cheat(change, message, circuitInput, reason) {
  await assert.rejects(prove({ ...honest, ...change }), message);
  await assert.rejects(circuit.execute(circuitInput), reason);
}

test("a changed amount", async () => {
  const changed = qr.replace("_12,50_", "_92,50_");
  assert.notEqual(changed, qr);
  await cheat({ qr: changed }, /seal is wrong/, await inputs(changed), /no real seal/);
  // claiming more than the receipt says
  await assert.rejects(circuit.execute({ ...(await inputs(qr)), cents: "9250" }), /another total/);
});

test("a changed signature", async () => {
  const cut = qr.lastIndexOf("_") + 1, sig = Buffer.from(qr.slice(cut), "base64");
  sig[5] ^= 1;
  const changed = qr.slice(0, cut) + sig.toString("base64");
  await cheat({ qr: changed }, /seal is wrong/, await inputs(changed), /no real seal/);
});

test("another till's certificate", async () => {
  await cheat({ certificate: certificate(OTHER) }, /another till/, await inputs(qr, OTHER, 1), /no real seal/);
});

test("another till signing this till's receipt", async () => {
  const forged = await ringUp({ ...TILL, privateKey: OTHER.privateKey }, 1250, { time: TIME });
  await cheat({ qr: forged }, /seal is wrong/, await inputs(forged), /no real seal/);
});

test("a receipt from outside the dates", async () => {
  for (const time of ["2026-12-22T23:59:59", "2026-12-26T00:00:00"]) {
    const late = await ringUp(TILL, 1250, { time });
    await cheat({ qr: late }, /outside the dates/, await inputs(late), /outside the dates/);
  }
});

test("cancelled and training receipts", async () => {
  for (const [kind, word] of [["STO", /cancelled/], ["TRA", /training/]]) {
    const unpaid = await ringUp(TILL, 1250, { time: TIME, kind });
    await cheat({ qr: unpaid }, word, await inputs(unpaid), /nothing was paid/);
  }
  const nothing = await ringUp(TILL, 0, { time: TIME });
  await assert.rejects(prove({ ...honest, qr: nothing }), /not an amount that was paid/);
  await assert.rejects(circuit.execute(await inputs(nothing)).then(() => {}), /nothing was paid/);
  await assert.rejects(circuit.execute({ ...(await inputs(nothing)), cents: "0" }), /nothing was paid/);
  const back = await ringUp(TILL, -1250, { time: TIME });
  await assert.rejects(prove({ ...honest, qr: back }), /not an amount that was paid/);
  await assert.rejects(circuit.execute({ ...(await inputs(back)), cents: "1250" }));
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

test("a till that is not listed", async () => {
  const own = await ringUp(UNLISTED, 1250, { time: TIME });
  await assert.rejects(prove({ ...honest, qr: own, certificate: certificate(UNLISTED) }), /not on the list/);
  // The circuit cannot know the list; it proves a root, and the contract refuses roots that never existed.
  const { returnValue } = await circuit.execute(await inputs(own, UNLISTED, 4));
  for (let n = 1; n <= leaves.length; n++) assert.notEqual(returnValue[0], hex((await treePath(hash, leaves.slice(0, n), 0)).root));
});

test("things that do not fit", async () => {
  await assert.rejects(prove({ ...honest, issuer: 8 }), /added under 8/);
  await assert.rejects(prove({ ...honest, qr: await ringUp({ ...TILL, id: "X".repeat(80) }, 1250, { time: TIME }) }), /longer than the proof/);
  await assert.rejects(prove({ ...honest, certificate: Buffer.from("not a certificate") }), /not a till's certificate/);
});

test("things that are not receipts", async () => {
  for (const text of ["", "hello", qr.slice(0, -4), qr.replace("12,50", "12.50")]) {
    await assert.rejects(prove({ ...honest, qr: text }), /not the code of an Austrian receipt/);
  }
});
