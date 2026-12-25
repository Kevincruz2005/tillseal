// node scripts/replay.mjs
// Plays the whole story against the contracts in web/config.json, with the same code the web pages use, makes real proofs
// on this computer, checks every result, and writes the transaction links to evidence.json. New throwaway keys each run.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createServer } from "vite";

const vite = await createServer({ root: new URL("../web", import.meta.url).pathname, configFile: false, logLevel: "error",
  server: { middlewareMode: true, ws: false, watch: null }, appType: "custom", optimizeDeps: { noDiscovery: true } });
const load = (path) => vite.ssrLoadModule(path);
const chain = await load("/src/chain.js");
const { practiceTills, practiceReceipt, base64Bytes, vienna } = await load("/src/receipt.js");
const { companyKey, openCopy, prove } = await load("/src/prover/index.js");
const { TEUR, Keypair, config } = chain;
if (!config) throw new Error("web/config.json is missing: run node scripts/deploy.mjs");

const id = chain.contractId("practice");
const evidence = [];
const record = (what, hash, extra = {}) => {
  evidence.push({ what, ...extra, ...(hash && { transaction: `https://stellar.expert/explorer/testnet/tx/${hash}` }) });
  console.log(`${what}${extra.seconds ? ` (${extra.seconds} s)` : ""}${hash ? `\n    ${hash}` : ""}`);
};
const since = (start) => Number(((Date.now() - start) / 1000).toFixed(1));
const randomSecret = () => "0x" + Buffer.from(crypto.getRandomValues(new Uint8Array(31))).toString("hex");
const yyyymmdd = (daysAgo) => Number(vienna(daysAgo).slice(0, 10).replaceAll("-", ""));

// ---- two companies, one traveller ----
const [a, b, traveller] = await Promise.all([chain.newAccount({ money: true }), chain.newAccount({ money: true }), chain.newAccount()]);
const who = traveller.publicKey();
const till = practiceTills[0], certificate = base64Bytes(till.certificate);
const trips = [];
for (const [i, company] of [a, b].entries()) {
  const invite = Keypair.random(), secret = randomSecret();
  const terms = {
    first: yyyymmdd(2), last: yyyymmdd(-7), per_receipt: 50n * TEUR, per_person: 500n * TEUR, budget: 1000n * TEUR,
    invites: [invite.rawPublicKey()], also_refuses: [[a, b][1 - i].publicKey()], company_key: (await companyKey(secret)).publicKey,
  };
  const opened = await chain.invoke(id, "open", { company: company.publicKey(), terms }, company);
  record(`company ${i + 1} locks 1000 TEUR for a trip`, opened.hash);
  trips.push({ pot: opened.value, company, secret, invite });
}
for (const [i, { pot, invite }] of trips.entries()) {
  const message = await chain.read(id, "invitation", { pot, who });
  const { hash } = await chain.invoke(id, "join", { pot, who, invite: invite.rawPublicKey(), signature: invite.sign(message) }, traveller);
  record(`the traveller joins trip ${i + 1} with their link`, hash);
}

const [one, two] = trips;
const proofFor = async ({ pot }, qr) => {
  const start = Date.now();
  const args = await chain.proveClaim({ id, pot, who, qr, certificate, issuer: till.issuer });
  return { args, seconds: since(start) };
};
const balance = () => chain.balance(who);
async function claim(what, args) {
  const at = await chain.build(id, "claim", args, traveller);
  const instructions = at.simulationData.transactionData.resources.instructions;
  const start = Date.now();
  const { hash, value } = await chain.invoke(id, "claim", args, traveller);
  record(what, hash, { seconds: since(start), instructions });
  return value;
}
async function refuse(what, code, args, footprint) {
  const { hash, error } = await chain.sendRefused(id, "claim", args, traveller, footprint);
  assert.equal(error.code, code, `${what}: ${error.message}`);
  record(`REFUSED: ${what} (contract error ${code})`, hash);
}

// ---- a receipt is paid once, for its own amount ----
const lunch = await practiceReceipt(till, 2000n);
const first = await proofFor(one, lunch);
record("proof made on this computer", undefined, { seconds: first.seconds });
const atSecond = (await proofFor(two, lunch)).args, secondData = await chain.footprint(id, "claim", atSecond, traveller);
const honestData = await chain.footprint(id, "claim", first.args, traveller);
await refuse("the same proof, asking for 200 instead of 20", 16, { ...first.args, receipt: { ...first.args.receipt, cents: 20000n } }, honestData);

const before = await balance();
await claim("PAID: a 20 TEUR receipt", first.args);
assert.equal((await balance()) - before, 20n * TEUR);
await refuse("the same receipt at a company that refuses the first one's", 13, atSecond, secondData);
await refuse("the same receipt again at the first company", 13, first.args, honestData);

// ---- an old receipt ----
const spare = await proofFor(one, await practiceReceipt(till, 2000n));
const spareData = await chain.footprint(id, "claim", spare.args, traveller);
{
  const day = vienna(10).slice(0, 10).replaceAll("-", "");
  const [from, to] = [BigInt(day + "000000"), BigInt(day + "235959")];
  const [whoBytes, leaves, { terms }] = await Promise.all([chain.read(id, "who", { pot: one.pot, who }), chain.leaves(id), chain.read(id, "pot", { pot: one.pot })]);
  const out = await prove({ qr: await practiceReceipt(till, 2000n, 10), certificate, issuer: till.issuer, leaves, company: terms.company_key, who: whoBytes, from, to });
  await refuse("a receipt from ten days ago, honestly proved", 10, chain.proofArgs(one.pot, who, out, from, to), spareData);
}

// ---- over the limit: the company decides, and only it can read the receipt ----
const dinner = await practiceReceipt(till, 6000n);
const big = await proofFor(one, dinner);
const held = await balance();
let number = await claim("60 TEUR is over the 50 limit: it waits", big.args);
assert.equal(await balance(), held);
const [waiting] = (await chain.claims(id, one.pot)).filter((c) => c.number === number);
const opened = await openCopy(one.secret, waiting.sender, waiting.copy);
assert.equal(opened.split("_").slice(0, -1).join("_"), dinner.split("_").slice(0, -1).join("_"));
record("the company unlocks its copy of the receipt: it is the one the till printed");
await assert.rejects(openCopy(two.secret, waiting.sender, waiting.copy), /not locked to this secret/);
record("the other company cannot unlock it");
record("the company says no", (await chain.invoke(id, "refuse", { pot: one.pot, number }, one.company)).hash);
assert.equal(await balance(), held);
number = await claim("the receipt is free again and claimed again", (await proofFor(one, dinner)).args);
record("the company says yes: paid", (await chain.invoke(id, "approve", { pot: one.pot, number }, one.company)).hash);
assert.equal((await balance()) - held, 60n * TEUR);

// ---- the copy that takes real Austrian receipts does not take practice tills ----
await assert.rejects(chain.build(chain.contractId("official"), "add_till", { issuer: till.issuer, certificate }, traveller), (e) => e.code === 2);
record("the official copy refuses a practice till (contract error 2, simulated)");

writeFileSync(new URL("../evidence.json", import.meta.url),
  JSON.stringify({ made: new Date().toISOString(), network: "Stellar testnet", contracts: { practice: id, official: chain.contractId("official"), verifier: config.verifier }, steps: evidence }, null, 2) + "\n");
console.log("\nEverything behaved. Links are in evidence.json.");
await vite.close();
