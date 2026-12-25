// The judge's page: throwaway companies and a traveller, then try to cheat the real contract.
import * as chain from "./chain.js";
import { base64Bytes, practiceReceipt, practiceTills, vienna } from "./receipt.js";
import { $, day, el, hex, log, money, onPress, ready, short, showError, txLink, when } from "./ui.js";

const { TEUR, Keypair } = chain;
const state = {};
const buttons = ["paid", "more", "twice", "old", "record"].map((id) => $("#" + id));
const group = () => buttons;

const randomSecret = () => "0x" + hex(crypto.getRandomValues(new Uint8Array(31))); // under the curve order
const yyyymmdd = (daysAgo) => Number(vienna(daysAgo).slice(0, 10).replaceAll("-", ""));

async function setup() {
  $("#retry").hidden = true;
  $("#setup-error").replaceChildren();
  $("#setup").replaceChildren();
  const step = log($("#setup"));
  const id = chain.contractId("practice");
  if (!practiceTills.length) throw new Error("The practice tills (web/src/prover/practice-tills.json) are missing.");
  const till = practiceTills[Math.floor(Math.random() * practiceTills.length)];
  const { companyKey } = await import("./prover/index.js");

  const accounts = step("Creating three test accounts with test money…");
  const [a, b, traveller] = await Promise.all([chain.newAccount({ money: true }), chain.newAccount({ money: true }), chain.newAccount()]);
  accounts.done("Two companies with 1,000 TEUR each, and one traveller.");

  const pots = step("Each company locks 1,000 TEUR in a pot for a trip…");
  const companies = [];
  // One after the other: opened at once, both would expect the same pot number.
  for (const [i, keypair] of [a, b].entries()) {
    const invite = Keypair.random();
    const terms = {
      first: yyyymmdd(2), last: yyyymmdd(-7),
      per_receipt: 50n * TEUR, per_person: 1000n * TEUR, budget: 1000n * TEUR,
      invites: [invite.rawPublicKey()],
      also_refuses: [[a, b][1 - i].publicKey()],
      company_key: (await companyKey(randomSecret())).publicKey,
    };
    const opened = await chain.invoke(id, "open", { company: keypair.publicKey(), terms }, keypair);
    companies.push({ pot: opened.value, invite, hash: opened.hash });
  }
  pots.done(`Pots number ${companies[0].pot} and ${companies[1].pot} are open.`, companies[0].hash);

  const joining = step("The traveller joins both trips…");
  const who = traveller.publicKey();
  let joined;
  for (const { pot, invite } of companies) {
    const message = await chain.read(id, "invitation", { pot, who });
    joined = await chain.invoke(id, "join", { pot, who, invite: invite.rawPublicKey(), signature: invite.sign(message) }, traveller);
  }
  joining.done("The traveller joined both trips.", joined.hash);

  const listing = step("Making sure the practice till is on the public till list…");
  const certificate = base64Bytes(till.certificate);
  await chain.ensureTill(id, till.issuer, certificate, traveller);
  listing.done("The practice till is on the list.");

  Object.assign(state, { id, till, certificate, traveller, companies, paid: undefined, twin: undefined });
  buttons.forEach((button) => (button.disabled = false));
}

function start() {
  setup().catch((error) => {
    showError($("#setup-error"), error);
    $("#retry").hidden = false;
  });
}

/** Proof that the traveller may show pot number `which` for this receipt. */
const prove = (which, qr) => chain.proveClaim({
  id: state.id, pot: state.companies[which].pot, who: state.traveller.publicKey(),
  qr, certificate: state.certificate, issuer: state.till.issuer,
});

/** Keeps an honest claim's footprint: a refused call cannot be simulated and borrows one. */
async function honest(args) {
  return { args, data: await chain.footprint(state.id, "claim", args, state.traveller) };
}

function steps(box) {
  const list = el("ol", { className: "steps" });
  box.append(list);
  return log(list);
}

function refused(box, { hash, error }, explanation) {
  box.append(
    el("p", { className: "bad" }, `Refused: ${error.message}`),
    el("p", {}, explanation),
    el("p", {}, txLink(hash, "See the refused transaction on stellar.expert")),
  );
}

async function getPaid(box) {
  const step = steps(box);
  let s = step("The till rings up €20.00 and your device makes the proof…");
  const qr = await practiceReceipt(state.till, 2000n);
  const first = await prove(0, qr);
  s.done("Proof made for the first company.");
  // Both of these must exist before the payment: afterwards no honest call with this receipt passes.
  s = step("Preparing the same receipt for the second company (for button 3)…");
  const second = await honest(await prove(1, qr));
  state.twin = await honest(first);
  s.done("Kept for later, not sent.");

  s = step("Sending the claim…");
  const before = await chain.balance(state.traveller.publicKey());
  const { hash } = await chain.invoke(state.id, "claim", first, state.traveller);
  const after = await chain.balance(state.traveller.publicKey());
  s.done("The claim went through.");
  state.paid = { hash, second };
  box.append(
    el("p", { className: "good" }, `Paid: the traveller's balance went from ${money(before)} to ${money(after)}.`),
    el("p", {}, txLink(hash, "See the payment on stellar.expert")),
  );
}

onPress($("#paid"), $("#paid-out"), getPaid, group);

onPress($("#more"), $("#more-out"), async (box) => {
  const step = steps(box);
  let s = step("Making the honest proof for €20.00…");
  const { args, data } = (state.twin = await honest(await prove(0, await practiceReceipt(state.till, 2000n))));
  s.done("The €20.00 claim would be accepted.");
  s = step("Sending the same proof, claiming €200.00…");
  const result = await chain.sendRefused(state.id, "claim", { ...args, receipt: { ...args.receipt, cents: 20000n } }, state.traveller, data);
  s.done("The contract answered.");
  refused(box, result, "The proof says 2000 cents. The contract builds the numbers to check from the claim itself, so another amount does not fit the proof.");
}, group);

onPress($("#twice"), $("#twice-out"), async (box) => {
  if (!state.paid) await getPaid(box);
  const { args, data } = state.paid.second;
  const s = steps(box)("Claiming the paid receipt from the second company…");
  // shortcut: the proof covers today's claim window; after midnight in Austria, press "Get paid" again.
  const result = await chain.sendRefused(state.id, "claim", args, state.traveller, data);
  s.done("The contract answered.");
  refused(box, result, "The second company's pot names the first in its terms, so it also refuses every receipt the first one paid.");
}, group);

onPress($("#old"), $("#old-out"), async (box) => {
  const step = steps(box);
  if (!state.twin) {
    const s = step("First preparing an ordinary claim, only to borrow its footprint…");
    state.twin = await honest(await prove(0, await practiceReceipt(state.till, 2000n)));
    s.done("Kept, not sent.");
  }
  let s = step("The till rings up €20.00, dated ten days ago, and your device proves it…");
  const qr = await practiceReceipt(state.till, 2000n, 10);
  const oldDay = vienna(10).slice(0, 10).replaceAll("-", "");
  const [from, to] = [BigInt(oldDay + "000000"), BigInt(oldDay + "235959")];
  const { id, traveller, companies, till, certificate } = state;
  const pot = companies[0].pot;
  const who = traveller.publicKey();
  const [whoBytes, leaves, { terms }] = await Promise.all([
    chain.read(id, "who", { pot, who }), chain.leaves(id), chain.read(id, "pot", { pot }),
  ]);
  const { prove: proveOld } = await import("./prover/index.js");
  const proof = await proveOld({ qr, certificate, issuer: till.issuer, leaves, company: terms.company_key, who: whoBytes, from, to });
  s.done(`Proof made: it says the purchase was on ${day(oldDay)}, which is true.`);
  s = step("Sending the claim…");
  const result = await chain.sendRefused(id, "claim", chain.proofArgs(pot, who, proof, from, to), traveller, state.twin.data);
  s.done("The contract answered.");
  refused(box, result, "The proof is honest about the date. The contract only takes claims about today and the two days before.");
}, group);

const stamp = (n) => String(n).replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, "$1-$2-$3 $4:$5");
const rows = (pairs) => el("dl", {}, ...pairs.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)]));

onPress($("#record"), $("#record-out"), async (box) => {
  if (!state.paid) await getPaid(box);
  const tx = await chain.transaction(state.paid.hash);
  if (tx.status !== "SUCCESS") throw new Error("The server no longer has this transaction. Press “Get paid” for a new one.");
  const { fn, args: [pot, who, receipt, proof] } = chain.decodeCall(tx.envelopeXdr);
  const listed = Number(await chain.read(state.id, "tills"));
  box.append(
    el("h3", {}, "What anyone can see"),
    rows([
      ["Sent", `${when(tx.createdAt)}, function ${fn}`],
      ["Trip", `pot number ${pot}`],
      ["Paid to", el("code", {}, who)],
      ["Amount", money(chain.unitsFromCents(receipt.cents))],
      ["Purchase", `some time from ${stamp(receipt.from)} to ${stamp(receipt.to)}`],
      ["One-time code", el("code", {}, hex(receipt.used))],
      ["Till list", el("code", {}, `${short(hex(receipt.root))} (fingerprint of the whole list at that moment, which also shows how many tills it held)`)],
      ["Locked copy", el("code", {}, `${short(hex(receipt.copy))} (${receipt.copy.length} bytes, plus ${receipt.sender.length} to unlock it)`)],
      ["Proof", `${proof.length.toLocaleString("en")} bytes`],
    ]),
    el("h3", {}, "What is not in it"),
    el("ul", {}, ...[`Which shop or till: only that it is one of the ${listed} listed`, "The receipt number", "The exact date and time", "The till's signature and the receipt's text"].map((t) => el("li", {}, t))),
    el("p", {}, "Two limits: the company can unlock the copy and read the whole receipt. And someone who already holds the receipt, such as the shop, can work out its one-time code and find this payment."),
    el("p", {}, txLink(state.paid.hash, "Check it yourself on stellar.expert")),
  );
}, group);

$("#retry").addEventListener("click", start);
if (ready()) start();
