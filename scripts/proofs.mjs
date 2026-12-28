// node scripts/proofs.mjs
// Makes the two real proofs that contracts/tillseal's test `real_proofs_pay_a_lunch_and_a_cash_out` runs through the
// contract. A proof fits one contract, pot and payee, so the test puts them at the fixed addresses below. Run this again
// whenever a circuit changes.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Address } from "@stellar/stellar-sdk";
import { adviserKey, session } from "../web/src/prover/index.js";
import { ringUp } from "../web/src/prover/practice.js";
import { hex, readCertificate } from "../web/src/prover/receipt.js";
import { leafOf } from "../web/src/prover/tree.js";

const folder = new URL("../contracts/tillseal/testdata/proofs/", import.meta.url);
const { issuer, tills: [till] } = JSON.parse(readFileSync(new URL("../web/src/prover/practice-tills.json", import.meta.url)));
const certificate = Buffer.from(till.certificate, "base64");

// As the contract's `scope` and `payee` work them out, for pot 0.
const xdr = (byte) => Address.contract(Buffer.alloc(32, byte)).toScVal().toXdr();
const short = (...parts) => {
  const hash = createHash("sha256").update(Buffer.concat(parts)).digest();
  hash[0] = 0;
  return new Uint8Array(hash);
};
const here = Buffer.concat([xdr(7), Buffer.alloc(4)]);
const scope = short(here), payee = short(here, xdr(8));

const kit = await session();
const worker = "0x07";
const { owner, salt } = await kit.joining(worker);
const adviser = await adviserKey("0x09");
const spent = new Map();
const state = () => kit.state(worker, async (code) => spent.get(hex(code)));
const empty = await state();
const cards = [empty.card];
const lunch = await kit.lunch({
  worker, card: empty, qr: await ringUp(till, 1250, { time: "2026-12-24T12:00:00" }), certificate, issuer: till.issuer,
  tills: [await leafOf(kit.hash, readCertificate(certificate), BigInt("0x" + till.serial), till.issuer, till.kind)],
  cards, adviser: adviser.publicKey, scope, meal: 800n, grocery: 200n,
});
spent.set(hex(lunch.spent), lunch.amount);
cards.push(lunch.newCard);
const cash = await kit.spend({ worker, card: await state(), cards, amount: 500n, to: payee, scope });
kit.close();

mkdirSync(folder, { recursive: true });
const files = {
  "issuer.bin": Buffer.from(issuer.modulus, "hex"), "till.der": certificate, join: Buffer.concat([owner, salt]),
  lunch_public: lunch.publicInputs, lunch_proof: lunch.proof, card_public: cash.publicInputs, card_proof: cash.proof,
};
for (const [name, bytes] of Object.entries(files)) writeFileSync(new URL(name, folder), bytes);
console.log(Object.entries(files).map(([name, bytes]) => `${name}: ${bytes.length} bytes`).join("\n"));
