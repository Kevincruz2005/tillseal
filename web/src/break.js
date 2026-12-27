// The demo page: a throwaway company and three workers, valid claims, and invalid ones the contract must refuse.
import * as chain from "./chain.js";
import { envelope, lunchCard, picture, receiptPaper, stamp } from "./pictures.js";
import { base64Bytes, parseReceipt, practiceDays, practiceReceipt, practiceTills } from "./receipt.js";
import { $, day, el, hex, log, money, onPress, ready, short, showError, txLink, when } from "./ui.js";

const { TEUR, Keypair } = chain;
const state = {};
const STEPS = ["lunch", "more", "twice", "again", "shops", "cash", "record", "adviser"];
const buttons = STEPS.map((id) => $("#" + id));
const group = () => buttons.filter((b) => !b.dataset.spent);
const tab = (id) => $(`[data-step="${id}"]`);

/** Shows one step. */
function go(id, focus = true) {
  for (const other of STEPS) {
    $(`#panel-${other}`).hidden = other !== id;
    if (other === id) tab(other).setAttribute("aria-current", "step");
    else tab(other).removeAttribute("aria-current");
  }
  const next = STEPS[STEPS.indexOf(id) + 1];
  $("#next").hidden = !next;
  if (next) Object.assign($("#next"), { textContent: `Next: ${tab(next).textContent}`, value: next });
  if (focus) $(`#panel-${id} h2`).focus();
}

/** A step's button. The job answers how it ended, for the mark in the list: "paid", "refused" or "done". */
function action(id, job, settle) {
  onPress($("#" + id), $(`#${id}-out`), async (box) => {
    tab(id).dataset.mark = "running";
    try {
      tab(id).dataset.mark = (await job(box)) ?? "";
    } catch (error) {
      tab(id).dataset.mark = "";
      throw error;
    }
  }, group, settle);
}

const tillOf = (kind) => practiceTills.filter((t) => t.kind === kind)[0];
const cents = (n) => money(chain.unitsFromCents(BigInt(n)));

async function setup() {
  $("#retry").hidden = true;
  $("#setup-error").replaceChildren();
  $("#setup").replaceChildren();
  $("#setup-card").classList.remove("done");
  const step = log($("#setup"));
  const id = chain.contractId("practice");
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

  $("#setup-card").classList.add("done");
  Object.assign(state, { id, pot, probe: await probe, adviser, workers, paid: undefined, wallet: undefined });
  // The lunch button works during setup. If a lunch is waiting or running, its own end turns the buttons on.
  const busy = $("#lunch").hasAttribute("aria-busy");
  buttons.forEach((button) => (delete button.dataset.spent, busy || (button.disabled = false)));
}

function start() {
  state.ready = setup().catch((error) => {
    showError($("#setup-error"), error);
    $("#retry").hidden = false;
  });
}

function steps(box) {
  const list = el("ol", { className: "steps" });
  box.append(list);
  return log(list);
}

/** A practice till of this kind rings up `amount` cents. */
const ring = (kind, amount) => practiceReceipt(tillOf(kind), amount);
/** The device proves a receipt for this worker, for the card as it is, or as given. */
function prove(name, kind, qr, card) {
  const till = tillOf(kind);
  return chain.proveLunch({
    kit: state.kit, id: state.id, pot: state.pot, worker: state.workers[name], qr, certificate: base64Bytes(till.certificate), issuer: till.issuer, card,
  });
}
/** An honest claim's footprint: a refused call cannot be simulated and borrows one. */
const footprint = (args) => chain.footprint(state.id, "claim", args, state.probe);
/** The next brand-new account is made ahead of time: each still sends one thing only. */
const spareSender = () => (state.spare = chain.sender()).catch(() => {});
async function send(fn, args) {
  const by = await state.spare.catch(() => chain.sender());
  spareSender();
  return chain.invoke(state.id, fn, args, by);
}
const wallet = () => (state.wallet ??= chain.newAccount().catch((error) => ((state.wallet = undefined), Promise.reject(error))));
const card = (name) => chain.cardState({ kit: state.kit, id: state.id, pot: state.pot, worker: state.workers[name] });

/** Sends a claim the contract must refuse. The stamp appears only for the refusal this step is about. */
async function refuse(box, args, data, expected, explanation, qr) {
  const { hash, error } = await chain.sendRefused(state.id, "claim", args, state.probe, data);
  const asExpected = error.code === expected;
  box.append(
    picture(receiptPaper(parseReceipt(qr), asExpected && "Refused")),
    el("p", { className: "bad" }, asExpected ? `Refused: ${error.message}` : `Not the refusal this step is about: ${error.message}`),
    ...(asExpected ? [el("p", {}, explanation)] : []),
    el("p", {}, txLink(hash, "See the refused transaction on stellar.expert")),
  );
  return asExpected ? "refused" : undefined;
}

const lunchArt = $("#lunch-art");
/** Ana's receipt, drawn as soon as the page opens. It needs no setup: a practice till only signs. */
const lunchReceipt = () => (state.lunchQr ??= ring(1, 1250n).then((qr) => {
  lunchArt.replaceChildren(receiptPaper(parseReceipt(qr)));
  lunchArt.hidden = false;
  return qr;
}).catch((error) => ((state.lunchQr = undefined), Promise.reject(error))));

/** Ana's lunch. Not `asked` means another step needs it first. */
async function getLunch(box, asked = true) {
  if (state.paid) {
    box.append(el("p", { className: "muted" }, "Ana already had today's lunch money."));
    return "paid";
  }
  const step = steps(box);
  const qr = await lunchReceipt();
  if (!state.pot) {
    const waiting = step("Finishing your company and workers first (see above)…");
    await state.ready;
    if (!state.pot) throw new Error("Setting up did not finish. Press “Start setup again” above, then try this again.");
    waiting.done("Your company and workers are ready.");
  }
  let s = step(`${asked ? "" : "First, Ana's lunch. "}The restaurant's till rang up €12.50. Your device is making the proof…`);
  const paper = lunchArt.querySelector(".receipt");
  const beam = el("span", { className: "beam", ariaHidden: "true" });
  paper.append(beam);
  let before, args;
  try {
    before = await card("ana");
    args = await prove("ana", 1, qr, before);
  } finally {
    beam.remove();
  }
  s.done("Proof made. It says: a listed restaurant, today, so €8.00.");
  s = step("Sending the claim from a brand-new account, so nothing ties it to Ana…");
  const { hash, data } = await send("claim", args);
  s.done("The claim went through.");
  state.paid = { hash, args, data, before, qr };
  tab("lunch").dataset.mark = "paid";
  wallet().catch(() => {}); // for the cash-out, made ahead of time
  const now = await card("ana");
  paper.append(stamp("Paid"));
  lunchArt.append(envelope(args.lunch.cents, args.lunch.day), lunchCard("Ana's card", now.balance, before.balance));
  box.append(
    el("p", { className: "good" }, `Ana's card now holds ${cents(now.balance)}. Only her device can see that.`),
    el("p", {}, txLink(hash, "See the lunch on stellar.expert")),
  );
  return "paid";
}

// Pressed during setup, this button was the only one on, so it turns the others on when it ends.
action("lunch", (box) => getLunch(box), () => state.pot && buttons.forEach((b) => b.dataset.spent || (b.disabled = false)));

action("more", async (box) => {
  const step = steps(box);
  let s = step("Making Cleo's honest proof for an €8.00 lunch…");
  const qr = await ring(1, 1100n);
  const args = await prove("cleo", 1, qr);
  const data = await footprint(args);
  s.done("The €8.00 claim would be accepted.");
  s = step("Sending the same proof, asking for €80.00…");
  const ended = await refuse(box, { ...args, lunch: { ...args.lunch, cents: 8000n } }, data, 16,
    "The proof says 800 cents. The contract builds the numbers to check from the claim itself, so another amount does not fit the proof.", qr);
  s.done("The contract answered.");
  return ended;
});

action("twice", async (box) => {
  if (!state.paid) await getLunch(box, false);
  const { args, data, qr } = state.paid;
  return refuse(box, args, data, 13, "Every receipt leaves a one-time code. This one's is already there.", qr);
});

action("again", async (box) => {
  if (!state.paid) await getLunch(box, false);
  const s = steps(box)("Another till receipt from today, and Ana's device makes a second proof…");
  // With the card from before the lunch, whose one-time code is public already. Her card as it is now would show the code
  // that her cash-out shows too, and so tie the lunch to her wallet.
  const qr = await ring(1, 900n);
  const args = await prove("ana", 1, qr, state.paid.before);
  s.done("Proof made.");
  // This call was never acceptable, so it has no footprint of its own. It reads what the paid lunch read, but for these.
  const { args: { lunch: paid }, data } = state.paid;
  return refuse(box, args, chain.patchFootprint(data, ["used", "card_root", "till_root"].map((k) => [paid[k], args.lunch[k]])), 14,
    "Ana's device puts a code for this day into every proof. Nobody else can work it out, but the same code twice is visible.", qr);
});

action("shops", async (box) => {
  const step = steps(box);
  let s = step("The supermarket's till rings up €12.50 and your device makes the proof…");
  const qr = await ring(2, 1250n);
  const args = await prove("ben", 2, qr);
  const { hash } = await send("claim", args);
  s.done("Ben's claim went through.", hash);
  const now = await card("ben");
  box.append(
    picture(receiptPaper(parseReceipt(qr), "Paid"), lunchCard("Ben's card", now.balance, 0n)),
    el("p", { className: "good" }, `Ben's card holds ${cents(now.balance)}, not ${cents(800)}: the till list says this shop sells groceries.`),
  );
  s = step("Now a receipt from a till nobody listed…");
  const unlisted = await ring(0, 900n);
  await prove("cleo", 0, unlisted).then(
    () => { throw new Error("This should have been refused, but a proof was made."); },
    (error) => {
      if (!/not on the list/.test(error.message)) throw error;
      s.done("Refused on the device.");
      box.append(
        picture(receiptPaper(parseReceipt(unlisted), "Refused")),
        el("p", { className: "bad" }, `No proof: ${error.message}. The contract would refuse one made any other way.`),
        el("p", { className: "muted" }, "Nothing was sent, so there is no transaction to show."),
      );
    },
  );
  $("#shops").dataset.spent = "1";
  return "done";
}, () => ($("#shops").disabled = Boolean($("#shops").dataset.spent)));

action("cash", async (box) => {
  if (!state.paid) await getLunch(box, false);
  const step = steps(box);
  let s = step("Making a wallet and the proof that the card holds at least €5.00…");
  const to = (await wallet()).publicKey();
  const args = await chain.proveSpend({ kit: state.kit, id: state.id, pot: state.pot, worker: state.workers.ana, to, cents: 500n });
  s.done("Proof made. It does not say which card, or what is left on it.");
  s = step("Cashing out…");
  const { hash } = await send("spend", args);
  s.done("Paid.", hash);
  const now = await card("ana");
  const held = money(await chain.balance(to));
  box.append(
    picture(
      lunchCard("Ana's card", now.balance, BigInt(now.balance) + 500n),
      el("div", { className: "receipt" },
        el("div", { className: "paper" }, el("p", { className: "shop" }, "Ana's new wallet"), el("p", { className: "row total" }, held)),
        stamp("Paid"))),
    el("p", { className: "good" }, `The wallet has ${held}. ${cents(now.balance)} stay on Ana's card.`),
  );
  return "paid";
});

const rows = (pairs) => el("dl", {}, ...pairs.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)]));

action("record", async (box) => {
  if (!state.paid) await getLunch(box, false);
  const tx = await chain.transaction(state.paid.hash);
  if (tx.status !== "SUCCESS") throw new Error("The server no longer has this transaction. Reload the page for a new one.");
  const { fn, args: [pot, lunch, proof] } = chain.decodeCall(tx.envelopeXdr);
  const holders = (await chain.read(state.id, "pot", { pot })).joined;
  box.append(
    picture(envelope(lunch.cents, lunch.day)),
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
    el("p", {}, txLink(state.paid.hash, "Check it yourself on stellar.expert")),
  );
  return "done";
});

action("adviser", async (box) => {
  if (!state.paid) await getLunch(box, false);
  const { openCopy, randomSecret } = await import("./prover/index.js");
  const claims = await chain.claims(state.id, state.pot);
  const used = hex(state.paid.args.lunch.used);
  const claim = claims.find((c) => hex(c.used) === used);
  const { text, owner } = await openCopy(state.adviser.secret, claim.sender, claim.copy);
  const r = parseReceipt(`${text}_`);
  const other = await openCopy(randomSecret(), claim.sender, claim.copy).then(() => "opened", () => "nothing");
  box.append(
    picture(receiptPaper(r)),
    el("h3", {}, "With the adviser's key"),
    rows([
      ["Till", r.till], ["Receipt", r.number], ["Time", r.time.replace("T", " ")], ["Bill", `€${(Number(r.cents) / 100).toFixed(2)}`],
      ["Paid", money(claim.amount)], ["Card number", el("code", {}, short(hex(owner)))],
    ]),
    el("p", {}, `With any other key, the company's included: ${other}.`),
    el("p", { className: "muted" }, "The card number says whose lunch it was, to someone who knows the number. The adviser is trusted not to pass single lunches on."),
  );
  return "done";
});

$("#retry").addEventListener("click", start);
for (const id of STEPS) tab(id).addEventListener("click", () => go(id));
$("#next").addEventListener("click", () => go($("#next").value));
go("lunch", false);
if (ready()) {
  lunchReceipt().catch(() => {}); // a press tries again and shows why
  start();
  $("#lunch").disabled = false;
}
