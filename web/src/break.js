// The judge's page: a throwaway company and three workers, then try to cheat the real contract.
import * as chain from "./chain.js";
import { base64Bytes, parseReceipt, practiceDays, practiceReceipt, practiceTills } from "./receipt.js";
import { $, day, el, hex, log, money, onPress, ready, short, showError, txLink, when } from "./ui.js";

const { TEUR, Keypair } = chain;
const state = {};
const buttons = ["lunch", "more", "twice", "again", "shops", "cash", "record", "adviser"].map((id) => $("#" + id));
const group = () => buttons.filter((b) => !b.dataset.spent);

const tillOf = (kind) => practiceTills.filter((t) => t.kind === kind)[0];
const cents = (n) => money(chain.unitsFromCents(BigInt(n)));

async function setup() {
  $("#retry").hidden = true;
  $("#setup-error").replaceChildren();
  $("#setup").replaceChildren();
  const step = log($("#setup"));
  const id = chain.contractId("practice");
  if (!tillOf(1) || !tillOf(2) || !tillOf(0)) throw new Error("The practice tills (web/src/prover/practice-tills.json) are missing.");
  const { adviserKey, randomSecret, session } = await import("./prover/index.js");

  let s = step("Creating a company and its tax adviser's key…");
  const company = Keypair.random(), funded = chain.friendbot(company), probe = chain.sender();
  for (const made of [funded, probe]) made.catch(() => {}); // awaited below
  spareSender();
  const [kit, adviser] = await Promise.all([state.kit ?? session(), adviserKey(randomSecret())]);
  state.kit = kit;
  s.done("A company, and its tax adviser's key.");

  s = step("The company locks 500 TEUR for lunches: up to €8 a day at restaurants, €2 at grocery shops. Ana, Ben and Cleo each take up a link and get an empty card…");
  const invites = [Keypair.random(), Keypair.random(), Keypair.random()];
  const terms = {
    ...practiceDays(), meal: 800n, grocery: 200n, budget: 500n * TEUR, invites: invites.map((k) => k.rawPublicKey()),
    weekdays: 127, days_off: [], also_refuses: [], adviser_key: adviser.publicKey,
  };
  const workers = { ana: randomSecret(), ben: randomSecret(), cleo: randomSecret() };
  // All three have a card before any button works: a proof made against a list holding only Ana's would point at Ana.
  const { pot, hash } = await chain.practicePot({ kit, id, company, funded, terms, invites, workers: Object.values(workers) });
  s.done(`Pot number ${pot} is open, with 500 of the company's 1,000 TEUR. Ana, Ben and Cleo have a card that only their own device can read.`, hash);

  Object.assign(state, { id, pot, probe: await probe, adviser, workers, paid: undefined, wallet: undefined });
  buttons.forEach((button) => (button.disabled = false, delete button.dataset.spent));
}

function start() {
  setup().catch((error) => {
    showError($("#setup-error"), error);
    $("#retry").hidden = false;
  });
}

function steps(box) {
  const list = el("ol", { className: "steps" });
  box.append(list);
  return log(list);
}

/** A practice till rings up `amount` cents for this worker, and the device proves it for the card as it is, or as given. */
async function prove(name, kind, amount, card) {
  const till = tillOf(kind), qr = await practiceReceipt(till, amount);
  const args = await chain.proveLunch({
    kit: state.kit, id: state.id, pot: state.pot, worker: state.workers[name], qr, certificate: base64Bytes(till.certificate), issuer: till.issuer, card,
  });
  return { args, qr };
}
/** An honest claim's footprint: a refused call cannot be simulated and borrows one. */
const footprint = (args) => chain.footprint(state.id, "claim", args, state.probe);
/** The next brand-new account is made while the visitor reads: each still sends one thing only. */
const spareSender = () => (state.spare = chain.sender()).catch(() => {});
async function send(fn, args) {
  const by = await state.spare.catch(() => chain.sender());
  spareSender();
  return chain.invoke(state.id, fn, args, by);
}
const wallet = () => (state.wallet ??= chain.newAccount().catch((error) => ((state.wallet = undefined), Promise.reject(error))));
const card = (name) => chain.cardState({ kit: state.kit, id: state.id, pot: state.pot, worker: state.workers[name] });

async function refuse(box, args, data, expected, explanation) {
  const { hash, error } = await chain.sendRefused(state.id, "claim", args, state.probe, data);
  box.append(
    el("p", { className: "bad" }, `Refused: ${error.message}`),
    error.code === expected && el("p", {}, explanation),
    el("p", {}, txLink(hash, "See the refused transaction on stellar.expert")),
  );
}

async function getLunch(box) {
  if (state.paid) return box.append(el("p", { className: "muted" }, "Ana already had today's lunch money."));
  const step = steps(box);
  let s = step("The restaurant's till rings up €12.50 and your device makes the proof…");
  const before = await card("ana");
  const first = await prove("ana", 1, 1250n, before);
  s.done("Proof made. It says: a listed restaurant, today, so €8.00.");
  s = step("Sending the claim from a brand-new account, so nothing ties it to Ana…");
  const { hash, data } = await send("claim", first.args);
  s.done("The claim went through.");
  state.paid = { hash, args: first.args, data, before };
  wallet().catch(() => {}); // for the cash-out, made while the visitor reads
  const now = await card("ana");
  box.append(
    el("p", { className: "good" }, `Ana's card now holds ${cents(now.balance)}. Only her device can see that.`),
    el("p", {}, txLink(hash, "See the lunch on stellar.expert")),
  );
}

onPress($("#lunch"), $("#lunch-out"), getLunch, group);

onPress($("#more"), $("#more-out"), async (box) => {
  const step = steps(box);
  let s = step("Making Cleo's honest proof for an €8.00 lunch…");
  const { args } = await prove("cleo", 1, 1100n);
  const data = await footprint(args);
  s.done("The €8.00 claim would be accepted.");
  s = step("Sending the same proof, asking for €80.00…");
  await refuse(box, { ...args, lunch: { ...args.lunch, cents: 8000n } }, data, 16,
    "The proof says 800 cents. The contract builds the numbers to check from the claim itself, so another amount does not fit the proof.");
  s.done("The contract answered.");
}, group);

onPress($("#twice"), $("#twice-out"), async (box) => {
  if (!state.paid) await getLunch(box);
  const { args, data } = state.paid;
  await refuse(box, args, data, 13, "Every receipt leaves a one-time code. This one's is already there.");
}, group);

onPress($("#again"), $("#again-out"), async (box) => {
  if (!state.paid) await getLunch(box);
  const s = steps(box)("Another till receipt from today, and Ana's device makes a second proof…");
  // With the card from before the lunch, whose one-time code is public already. Her card as it is now would show the code
  // that her cash-out shows too, and so tie the lunch to her wallet.
  const { args } = await prove("ana", 1, 900n, state.paid.before);
  s.done("Proof made.");
  // This call was never acceptable, so it has no footprint of its own. It reads what the paid lunch read, but for these.
  const { args: { lunch: paid }, data } = state.paid;
  await refuse(box, args, chain.patchFootprint(data, ["used", "card_root", "till_root"].map((k) => [paid[k], args.lunch[k]])), 14,
    "Ana's device puts a code for this day into every proof. Nobody else can work it out, but the same code twice is visible.");
}, group);

onPress($("#shops"), $("#shops-out"), async (box) => {
  const step = steps(box);
  let s = step("The supermarket's till rings up €12.50 and your device makes the proof…");
  const { args } = await prove("ben", 2, 1250n);
  const { hash } = await send("claim", args);
  s.done("Ben's claim went through.", hash);
  const now = await card("ben");
  box.append(el("p", { className: "good" }, `Ben's card holds ${cents(now.balance)}, not ${cents(800)}: the till list says this shop sells groceries.`));
  s = step("Now a receipt from a till nobody listed…");
  await prove("cleo", 0, 900n).then(
    () => { throw new Error("This should have been refused, but a proof was made."); },
    (error) => {
      if (!/not on the list/.test(error.message)) throw error;
      s.done("Refused on the device.");
      box.append(el("p", { className: "bad" }, `No proof: ${error.message}. The contract would refuse one made any other way.`));
    },
  );
  $("#shops").dataset.spent = "1";
}, group, () => ($("#shops").disabled = Boolean($("#shops").dataset.spent)));

onPress($("#cash"), $("#cash-out"), async (box) => {
  if (!state.paid) await getLunch(box);
  const step = steps(box);
  let s = step("Making a wallet and the proof that the card holds at least €5.00…");
  const to = (await wallet()).publicKey();
  const args = await chain.proveSpend({ kit: state.kit, id: state.id, pot: state.pot, worker: state.workers.ana, to, cents: 500n });
  s.done("Proof made. It does not say which card, or what is left on it.");
  s = step("Cashing out…");
  const { hash } = await send("spend", args);
  s.done("Paid.", hash);
  const now = await card("ana");
  box.append(el("p", { className: "good" }, `The wallet has ${money(await chain.balance(to))}. ${cents(now.balance)} stay on Ana's card.`));
}, group);

const rows = (pairs) => el("dl", {}, ...pairs.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)]));

onPress($("#record"), $("#record-out"), async (box) => {
  if (!state.paid) await getLunch(box);
  const tx = await chain.transaction(state.paid.hash);
  if (tx.status !== "SUCCESS") throw new Error("The server no longer has this transaction. Reload the page for a new one.");
  const { fn, args: [pot, lunch, proof] } = chain.decodeCall(tx.envelopeXdr);
  const holders = (await chain.read(state.id, "pot", { pot })).joined;
  box.append(
    el("h3", {}, "What anyone can see"),
    rows([
      ["Sent", `${when(tx.createdAt)}, function ${fn}, by an account made for this one send`],
      ["Pot", `number ${pot}, where ${holders} people hold a card`],
      ["Amount", cents(lunch.cents)],
      ["Day", day(lunch.day)],
      ["Receipt's one-time code", el("code", {}, short(hex(lunch.used)))],
      ["Card", el("code", {}, `${short(hex(lunch.spent))} used up, ${short(hex(lunch.card))} new`)],
      ["Locked copy", el("code", {}, `${short(hex(lunch.copy))} (${lunch.copy.length} bytes)`)],
      ["Proof", `${proof.length.toLocaleString("en")} bytes`],
    ]),
    el("h3", {}, "What is not in it"),
    el("ul", {}, ...["Who had lunch, or which card changed", "Which shop or till", "The bill, the time, the receipt number and the till's signature", "What is on any card"].map((t) => el("li", {}, t))),
    el("p", {}, "The limits: more than €2.00 can only be a restaurant, and exactly €2.00 suggests a grocery shop. With few card holders a day and an amount hide little. A cash-out shows its wallet and amount. Someone who holds the receipt, such as the shop, can work out its one-time code and find this claim."),
    el("p", {}, txLink(state.paid.hash, "Check it yourself on stellar.expert")),
  );
}, group);

onPress($("#adviser"), $("#adviser-out"), async (box) => {
  if (!state.paid) await getLunch(box);
  const { openCopy, randomSecret } = await import("./prover/index.js");
  const claims = await chain.claims(state.id, state.pot);
  const used = hex(state.paid.args.lunch.used);
  const claim = claims.find((c) => hex(c.used) === used);
  const { text, owner } = await openCopy(state.adviser.secret, claim.sender, claim.copy);
  const r = parseReceipt(`${text}_`);
  const other = await openCopy(randomSecret(), claim.sender, claim.copy).then(() => "opened", () => "nothing");
  box.append(
    el("h3", {}, "With the adviser's key"),
    rows([
      ["Till", r.till], ["Receipt", r.number], ["Time", r.time.replace("T", " ")], ["Bill", cents(r.cents)],
      ["Paid", money(claim.amount)], ["Card number", el("code", {}, short(hex(owner)))],
    ]),
    el("p", {}, `With any other key, the company's included: ${other}.`),
    el("p", { className: "muted" }, "The card number says whose lunch it was, to someone who knows the number. The adviser is trusted not to pass single lunches on."),
  );
}, group);

$("#retry").addEventListener("click", start);
if (ready()) start();
