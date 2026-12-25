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
const { adviserKey, openCopy, randomSecret, session } = await load("/src/prover/index.js");
const { TEUR, Keypair, config } = chain;
if (!config) throw new Error("web/config.json is missing: run node scripts/deploy.mjs");

const id = chain.contractId("practice");
const evidence = [];
const record = (what, hash, extra = {}) => {
  evidence.push({ what, ...extra, ...(hash && { transaction: `https://stellar.expert/explorer/testnet/tx/${hash}` }) });
  console.log(`${what}${extra.seconds ? ` (${extra.seconds} s)` : ""}${hash ? `\n    ${hash}` : ""}`);
};
const since = (start) => Number(((Date.now() - start) / 1000).toFixed(1));
const yyyymmdd = (daysAgo) => Number(vienna(daysAgo).slice(0, 10).replaceAll("-", ""));
const year = Math.floor(yyyymmdd(0) / 10000);

const [restaurant, grocery, unlisted] = [1, 2, 0].map((kind) => practiceTills.find((t) => t.kind === kind));
const cert = (till) => base64Bytes(till.certificate);
const kit = await session();

// ---- two companies, a tax adviser, three workers ----
const [a, b, sender] = await Promise.all([chain.newAccount({ money: true }), chain.newAccount({ money: true }), chain.sender()]);
const adviser = await adviserKey(randomSecret());
const pots = [];
for (const [i, company] of [a, b].entries()) {
  const invites = [Keypair.random(), Keypair.random(), Keypair.random()];
  // The last day stays in this calendar year, as the contract asks.
  const terms = {
    first: Math.max(yyyymmdd(2), year * 10000 + 101), last: Math.min(yyyymmdd(-6), year * 10000 + 1231),
    meal: 800n, grocery: 200n, budget: 500n * TEUR, invites: invites.map((k) => k.rawPublicKey()), days_off: [],
    also_refuses: [[a, b][1 - i].publicKey()], adviser_key: adviser.publicKey,
  };
  const opened = await chain.invoke(id, "open", { company: company.publicKey(), terms }, company);
  record(`company ${i + 1} locks 500 TEUR for lunches`, opened.hash);
  pots.push({ pot: opened.value, company, invites });
}
const [one, two] = pots;
const [ana, ben, cleo] = [randomSecret(), randomSecret(), randomSecret()];
for (const [name, worker, invite, pot] of [["Ana", ana, one.invites[0], one.pot], ["Ben", ben, one.invites[1], one.pot],
  ["Cleo", cleo, one.invites[2], one.pot], ["Ana", ana, two.invites[0], two.pot]]) {
  const { hash } = await chain.joinPot({ kit, id, pot, worker, invite });
  record(`${name} takes up a link and gets an empty card in pot ${pot}`, hash);
}

// ---- one lunch ----
const prove = async (pot, worker, till, qr) => {
  const start = Date.now();
  const args = await chain.proveLunch({ kit, id, pot, worker, qr, certificate: cert(till), issuer: till.issuer });
  return { args, seconds: since(start) };
};
const footprint = (args) => chain.footprint(id, "claim", args, sender);
async function send(what, fn, args) {
  const by = await chain.sender();
  const at = await chain.build(id, fn, args, by);
  const instructions = at.simulationData.transactionData.resources.instructions;
  const start = Date.now();
  const { hash } = await chain.invoke(id, fn, args, by);
  record(what, hash, { seconds: since(start), instructions });
}
async function refuse(what, code, args, data) {
  const { hash, error } = await chain.sendRefused(id, "claim", args, sender, data);
  assert.equal(error.code, code, `${what}: ${error.message}`);
  record(`REFUSED: ${what} (contract error ${code})`, hash);
}

const receipt = await practiceReceipt(restaurant, 1250n);
const first = await prove(one.pot, ana, restaurant, receipt);
record("proof made on this computer", undefined, { seconds: first.seconds });
// These three must be made before the lunch is paid: afterwards no honest call like them passes.
const elsewhere = (await prove(two.pot, ana, restaurant, receipt)).args;
const supper = (await prove(one.pot, ana, restaurant, await practiceReceipt(restaurant, 900n))).args;
const [honestData, elsewhereData, supperData] = [await footprint(first.args), await footprint(elsewhere), await footprint(supper)];
await refuse("the same proof, asking for 80 instead of 8", 16, { ...first.args, lunch: { ...first.args.lunch, cents: 8000n } }, honestData);
await send("LUNCH: a 12.50 restaurant receipt puts 8.00 on Ana's card", "claim", first.args);
await refuse("the same receipt again", 13, first.args, honestData);
await refuse("the same receipt at a company that refuses the first one's", 13, elsewhere, elsewhereData);
await refuse("a second lunch for Ana on the same day", 14, supper, supperData);

// ---- a grocery, an unlisted shop, an old receipt ----
await send("LUNCH: a 12.50 grocery receipt puts 2.00 on Ben's card", "claim",
  (await prove(one.pot, ben, grocery, await practiceReceipt(grocery, 1250n))).args);
await assert.rejects(prove(one.pot, cleo, unlisted, await practiceReceipt(unlisted, 900n)), /not on the list of food tills/);
record("a shop nobody listed as selling food gets no proof (on the device)");
{
  const spare = (await prove(one.pot, cleo, restaurant, await practiceReceipt(restaurant, 900n))).args;
  const data = await footprint(spare);
  const [{ terms }, scope, tills, cards, card] = await Promise.all([chain.read(id, "pot", { pot: one.pot }),
    chain.read(id, "scope", { pot: one.pot }), chain.tillLeaves(id), chain.cardLeaves(id, one.pot), chain.cardState({ kit, id, pot: one.pot, worker: cleo })]);
  const out = await kit.lunch({ worker: cleo, card, qr: await practiceReceipt(restaurant, 900n, 10), certificate: cert(restaurant),
    issuer: restaurant.issuer, tills, cards, adviser: terms.adviser_key, scope, meal: terms.meal, grocery: terms.grocery });
  await refuse("a receipt from ten days ago, honestly proved", 10, chain.lunchArgs(one.pot, out), data);
}

// ---- only the tax adviser can read the copy ----
const [copy] = await chain.claims(id, one.pot);
const opened = await openCopy(adviser.secret, copy.sender, copy.copy);
assert.equal(opened.text, receipt.slice(0, receipt.lastIndexOf("_")));
const anaOwner = (await kit.joining(ana)).owner;
assert.deepEqual(Buffer.from(opened.owner), Buffer.from(anaOwner));
record("the tax adviser unlocks the copy: the receipt the till printed, and that it was Ana's");
await assert.rejects(openCopy(randomSecret(), copy.sender, copy.copy), /not locked to this secret/);
record("nobody else can unlock it, the company included");

// ---- cash out and report ----
const state = await chain.cardState({ kit, id, pot: one.pot, worker: ana });
assert.deepEqual([state.total, state.balance], [800n, 800n]);
record("Ana's device finds her card again from her secret alone: 8.00 on it");
const wallet = await chain.newAccount();
const balance = () => chain.balance(wallet.publicKey());
await send("CASH OUT: 5.00 of the card to a wallet", "spend",
  await chain.proveSpend({ kit, id, pot: one.pot, worker: ana, to: wallet.publicKey(), cents: 500n }));
assert.equal(await balance(), 5n * TEUR);
await assert.rejects(chain.proveSpend({ kit, id, pot: one.pot, worker: ana, to: wallet.publicKey(), cents: 301n }), /not that much/);
record("more than is left on the card gets no proof (on the device)");
await send("REPORT: Ana tells payroll the year's total, moving nothing", "spend",
  await chain.proveSpend({ kit, id, pot: one.pot, worker: ana, to: wallet.publicKey(), report: true }));
assert.equal(await chain.read(id, "report", { pot: one.pot, owner: anaOwner }), 800n);
assert.equal(await balance(), 5n * TEUR);

// ---- the copy that takes real Austrian receipts does not take practice tills ----
await assert.rejects(chain.build(chain.contractId("official"), "add_till",
  { issuer: restaurant.issuer, certificate: cert(restaurant), kind: 1 }, sender), (e) => e.code === 2);
record("the official copy refuses a practice till (contract error 2, simulated)");

kit.close();
writeFileSync(new URL("../evidence.json", import.meta.url),
  JSON.stringify({ made: new Date().toISOString(), network: "Stellar testnet",
    contracts: { practice: id, official: chain.contractId("official"), lunchVerifier: config.lunchVerifier, cardVerifier: config.cardVerifier },
    steps: evidence }, null, 2) + "\n");
console.log("\nEverything behaved. Links are in evidence.json.");
await vite.close();
