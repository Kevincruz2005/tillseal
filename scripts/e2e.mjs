// node scripts/e2e.mjs
// End-to-end test on testnet, against the contracts in web/config.json and through the modules the web pages use: makes
// real proofs, checks every result, and writes the transaction links to docs/testnet-run.json. New keys each run.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createServer } from "vite";

const vite = await createServer({ root: new URL("../web", import.meta.url).pathname, configFile: false, logLevel: "error",
  server: { middlewareMode: true, ws: false, watch: null }, appType: "custom", optimizeDeps: { noDiscovery: true } });
const load = (path) => vite.ssrLoadModule(path);
const chain = await load("/src/chain.js");
const { practiceTills, practiceReceipt, practiceDays, base64Bytes } = await load("/src/receipt.js");
const { adviserKey, openCopy, randomSecret, session } = await load("/src/prover/index.js");
const { TEUR, Keypair, config } = chain;
if (!config) throw new Error("web/config.json is missing: run node scripts/deploy.mjs");

const id = chain.contractId("practice");
const steps = [];
const record = (what, hash, extra = {}) => {
  steps.push({ what, ...extra, ...(hash && { transaction: `https://stellar.expert/explorer/testnet/tx/${hash}` }) });
  console.log(`${what}${extra.seconds ? ` (${extra.seconds} s)` : ""}${hash ? `\n    ${hash}` : ""}`);
};
const since = (start) => Number(((Date.now() - start) / 1000).toFixed(1));

const [restaurant, grocery, unlisted] = [1, 2, 0].map((kind) => practiceTills.find((t) => t.kind === kind));
const cert = (till) => base64Bytes(till.certificate);
const kit = await session();

// ---- two companies, a tax adviser, three workers ----
const [a, b, sender] = await Promise.all([chain.newAccount({ money: true }), chain.newAccount({ money: true }), chain.sender()]);
const adviser = await adviserKey(randomSecret());
const pots = [];
for (const [i, company] of [a, b].entries()) {
  const inviter = Keypair.random();
  const terms = {
    ...practiceDays(), meal: 800n, grocery: 200n, budget: 500n * TEUR, inviter: inviter.rawPublicKey(), weekdays: 127, days_off: [],
    also_refuses: [[a, b][1 - i].publicKey()], adviser_key: adviser.publicKey,
  };
  const opened = await chain.invoke(id, "open", { company: company.publicKey(), terms }, company);
  record(`open: company ${i + 1} locks 500 TEUR`, opened.hash);
  pots.push({ pot: opened.value, company, inviter });
}
const [one, two] = pots;
// Ana has a separate secret for the second company: one secret in two pots would tie the two cards together.
const [ana, ben, cleo, anaElsewhere] = [randomSecret(), randomSecret(), randomSecret(), randomSecret()];
const join = async (name, worker, { pot, inviter }) => {
  const invite = Keypair.random();
  const { hash } = await chain.joinPot({ kit, id, pot, worker, invite, pass: (await chain.passes(id, pot, inviter))(invite) });
  record(`join: ${name} gets an empty card in pot ${pot}`, hash);
};
await join("Ana", ana, one);
await join("Ben", ben, one);
await join("Ana", anaElsewhere, two);
await assert.rejects(join("Mallory", randomSecret(), { pot: one.pot, inviter: two.inviter }), (e) => e.code === 8);
record("no card for a link another company signed (local)");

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
  record(`refused: ${what} (contract error ${code})`, hash);
}

const receipt = await practiceReceipt(restaurant, 1250n);
const first = await prove(one.pot, ana, restaurant, receipt);
record("lunch proof made locally", undefined, { seconds: first.seconds });
// These three must be made before the lunch is paid: afterwards no honest call like them passes.
const elsewhere = (await prove(two.pot, anaElsewhere, restaurant, receipt)).args;
const supper = (await prove(one.pot, ana, restaurant, await practiceReceipt(restaurant, 900n))).args;
const [honestData, elsewhereData, supperData] = [await footprint(first.args), await footprint(elsewhere), await footprint(supper)];
await refuse("claim with the amount changed from 8.00 to 80.00", 16, { ...first.args, lunch: { ...first.args.lunch, cents: 8000n } }, honestData);
await send("claim: 12.50 restaurant receipt, 8.00 credited to Ana's card", "claim", first.args);
await refuse("receipt reused in the same pot", 13, first.args, honestData);
await refuse("receipt reused in a pot that excludes the first company's", 13, elsewhere, elsewhereData);
await refuse("second claim by Ana for the same day", 14, supper, supperData);

// ---- the pot grows: more money, and one more person after the first lunch ----
const added = await chain.invoke(id, "top_up", { pot: one.pot, amount: 100n * TEUR }, a);
assert.equal(added.value, (500n - 8n + 100n) * TEUR);
record("top up: company 1 adds 100 TEUR to its open pot", added.hash);
await join("Cleo", cleo, one);

// ---- a grocery, an unlisted shop, an old receipt ----
await send("claim: 12.50 grocery receipt, 2.00 credited to Ben's card", "claim",
  (await prove(one.pot, ben, grocery, await practiceReceipt(grocery, 1250n))).args);
await assert.rejects(prove(one.pot, cleo, unlisted, await practiceReceipt(unlisted, 900n)), /not on the list of food tills/);
record("no proof for a till that is not listed (local)");
{
  const spare = (await prove(one.pot, cleo, restaurant, await practiceReceipt(restaurant, 900n))).args;
  const data = await footprint(spare);
  const [{ terms }, scope, tills, cards, card] = await Promise.all([chain.read(id, "pot", { pot: one.pot }),
    chain.read(id, "scope", { pot: one.pot }), chain.tillLeaves(id), chain.cardLeaves(id, one.pot), chain.cardState({ kit, id, pot: one.pot, worker: cleo })]);
  const out = await kit.lunch({ worker: cleo, card, qr: await practiceReceipt(restaurant, 900n, 10), certificate: cert(restaurant),
    issuer: restaurant.issuer, tills, cards, adviser: terms.adviser_key, scope, meal: terms.meal, grocery: terms.grocery });
  await refuse("valid proof of a receipt ten days old", 10, chain.lunchArgs(one.pot, out), data);
}

// ---- only the tax adviser can read the copy ----
const [copy] = await chain.claims(id, one.pot);
const opened = await openCopy(adviser.secret, copy.sender, copy.copy);
assert.equal(opened.text, receipt.slice(0, receipt.lastIndexOf("_")));
const anaOwner = (await kit.joining(ana)).owner;
assert.deepEqual(Buffer.from(opened.owner), Buffer.from(anaOwner));
record("adviser copy decrypts to the receipt and Ana's card number");
await assert.rejects(openCopy(randomSecret(), copy.sender, copy.copy), /not locked to this secret/);
record("adviser copy does not decrypt with another key");

// ---- cash out and report ----
const state = await chain.cardState({ kit, id, pot: one.pot, worker: ana });
assert.deepEqual([state.total, state.balance], [800n, 800n]);
record("card state recovered from the worker's secret: 8.00");
const wallet = await chain.newAccount();
const balance = () => chain.balance(wallet.publicKey());
await send("spend: 5.00 from the card to a wallet", "spend",
  await chain.proveSpend({ kit, id, pot: one.pot, worker: ana, to: wallet.publicKey(), cents: 500n }));
assert.equal(await balance(), 5n * TEUR);
await assert.rejects(chain.proveSpend({ kit, id, pot: one.pot, worker: ana, to: wallet.publicKey(), cents: 301n }), /not that much/);
record("no proof for more than the balance (local)");
await send("report: the card's yearly total, no transfer", "spend",
  await chain.proveSpend({ kit, id, pot: one.pot, worker: ana, to: wallet.publicKey(), report: true }));
assert.equal((await chain.read(id, "report", { pot: one.pot, owner: anaOwner })).total, 800n);
assert.equal(await balance(), 5n * TEUR);

// ---- the copy that takes real Austrian receipts does not take practice tills ----
await assert.rejects(chain.build(chain.contractId("official"), "add_till",
  { issuer: restaurant.issuer, certificate: cert(restaurant), kind: 1 }, sender), (e) => e.code === 2);
record("official contract refuses a practice till (contract error 2, simulated)");

kit.close();
writeFileSync(new URL("../docs/testnet-run.json", import.meta.url),
  JSON.stringify({ made: new Date().toISOString(), network: "Stellar testnet",
    contracts: { practice: id, official: chain.contractId("official"), lunchVerifier: config.lunchVerifier, cardVerifier: config.cardVerifier },
    steps }, null, 2) + "\n");
console.log("\nAll checks passed. Links are in docs/testnet-run.json.");
await vite.close();
