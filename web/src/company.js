// The company: open a trip, hand out one link per person, read and answer claims.
import * as chain from "./chain.js";
import { parseReceipt, vienna } from "./receipt.js";
import { $, day, el, hex, money, onPress, ready, short, showError, toCents, txLink, when } from "./ui.js";

const { Keypair, TEUR } = chain;
const KEY = "bonafide.company"; // { key: "S…", secret: "0x…" }
const TRIPS = "bonafide.trips"; // [{ kind, contract, company, pot, invites: ["S…"] }]
const load = (name, otherwise) => JSON.parse(localStorage.getItem(name)) ?? otherwise;
const save = (name, value) => localStorage.setItem(name, JSON.stringify(value));

let me; // { keypair, secret }

async function showAccount() {
  const address = me.keypair.publicKey();
  $("#account").replaceChildren(
    el("p", {}, "Address: ", el("code", {}, address)),
    el("p", {}, `Balance: ${money(await chain.balance(address))}`),
  );
}

async function connect(box) {
  let stored = load(KEY);
  if (!stored) {
    stored = { key: Keypair.random().secret(), secret: "0x" + hex(crypto.getRandomValues(new Uint8Array(31))) };
    save(KEY, stored);
  }
  me = { keypair: Keypair.fromSecret(stored.key), secret: stored.secret };
  $("#make").hidden = true;
  if (!(await chain.exists(me.keypair))) await chain.friendbot(me.keypair);
  await chain.trust(me.keypair); // harmless if it is there already
  if (!(await chain.balance(me.keypair.publicKey()))) await chain.drip(me.keypair); // nobody can do anything with none
  box.replaceChildren();
  for (const id of ["#money", "#new", "#list"]) $(id).hidden = false;
  await showAccount();
  await showTrips();
}

// ---- new trip ----

function terms(form) {
  const field = (name) => form.elements[name].value;
  const [first, last] = ["first", "last"].map((name) => Number(field(name).replaceAll("-", "")));
  const [per_receipt, per_person, budget] = ["per_receipt", "per_person", "budget"].map((name) => {
    const cents = toCents(field(name));
    if (!cents) throw new Error("Amounts are numbers above zero, such as 50 or 12.50.");
    return chain.unitsFromCents(cents);
  });
  const people = Number(field("people"));
  if (!first || !last || first > last) throw new Error("The last day must not be before the first.");
  if (last < Number(vienna().slice(0, 10).replaceAll("-", ""))) throw new Error("The trip must not be over already.");
  if ((new Date(field("last")) - new Date(field("first"))) / 86_400_000 > 60) throw new Error("A trip covers at most 60 days after its first.");
  if (per_receipt > per_person) throw new Error("The limit per receipt cannot be above the total per person.");
  if (!Number.isInteger(people) || people < 1 || people > 20) throw new Error("1 to 20 people.");
  const also_refuses = [...new Set(field("refuses").split(/[\s,]+/).filter(Boolean))];
  if (also_refuses.length > 10 || !also_refuses.every((a) => chain.StrKey.isValidEd25519PublicKey(a) || chain.StrKey.isValidContract(a))) {
    throw new Error("Other companies are G… or C… addresses, at most 10.");
  }
  return { first, last, per_receipt, per_person, budget, people, also_refuses };
}

$("#form").addEventListener("submit", (event) => event.preventDefault());
onPress($("#open"), $("#new-out"), async (box) => {
  const form = $("#form");
  const kind = form.elements.kind.value;
  const { people, ...wanted } = terms(form);
  const company = me.keypair.publicKey();
  if (wanted.budget > (await chain.balance(company, kind))) throw new Error("Not enough test money for this budget. Get more above.");
  const { companyKey } = await import("./prover/index.js");
  const id = chain.contractId(kind);
  const invites = Array.from({ length: people }, () => Keypair.random());
  const args = {
    company,
    terms: { ...wanted, invites: invites.map((k) => k.rawPublicKey()), company_key: (await companyKey(me.secret)).publicKey },
  };
  // Saved before sending: the links are the only way into the money, so they must survive a closed tab.
  const expected = (await chain.build(id, "open", args, me.keypair)).result.unwrap();
  const trip = { kind, contract: id, company, pot: expected, invites: invites.map((k) => k.secret()) };
  save(TRIPS, [...load(TRIPS, []), trip]);
  const { value, hash } = await chain.invoke(id, "open", args, me.keypair);
  save(TRIPS, load(TRIPS, []).map((t) => (t.invites[0] === trip.invites[0] ? { ...t, pot: value } : t)));
  box.replaceChildren(el("p", { className: "good" }, "Trip created. ", txLink(hash)));
  await showAccount();
  await showTrips();
}, () => [$("#open")]);

// ---- trips and claims ----

/** The stored pot number was a prediction until the transaction confirmed, so look from there on. */
async function findPot(trip) {
  const mine = hex(Keypair.fromSecret(trip.invites[0]).rawPublicKey());
  for (let pot = trip.pot; ; pot++) { // ends at the first pot that does not exist
    let found;
    try {
      found = await chain.read(trip.contract, "pot", { pot });
    } catch (error) {
      if (error.code === 6) return null;
      throw error;
    }
    if (found.company === trip.company && found.terms.invites.some((k) => hex(k) === mine)) return { pot, ...found };
  }
}

const STATES = ["Paid", "Waiting for your answer", "Returned to the pot"];

function link(trip, pot, secret, number) {
  const url = new URL("trip.html#" + new URLSearchParams({ c: trip.kind, pot, k: secret }), location.href).href;
  const input = el("input", { readOnly: true, value: url });
  const copy = el("button", { type: "button", className: "plain" }, "Copy");
  copy.addEventListener("click", () => navigator.clipboard.writeText(url).then(() => (copy.textContent = "Copied")));
  return el("div", {}, el("label", {}, `Link for person ${number} (send it to them alone)`, input), copy);
}

function act(label, trip, fn, args, after) {
  const button = el("button", { type: "button" }, label);
  const box = el("div", { ariaLive: "polite" });
  onPress(button, box, async () => {
    const { hash } = await chain.invoke(trip.contract, fn, args, me.keypair);
    box.replaceChildren(el("p", { className: "good" }, "Done. ", txLink(hash), " Press Refresh to update."));
    button.remove();
    await after?.();
  });
  return el("span", {}, button, box);
}

function claimCard(trip, pot, claim) {
  const overdue = claim.state === 1 && Date.now() / 1000 >= Number(claim.until);
  const args = { pot, number: claim.number };
  const unlock = el("button", { type: "button", className: "plain" }, "Unlock the receipt");
  const receipt = el("div", { ariaLive: "polite" });
  onPress(unlock, receipt, async () => {
    const { openCopy } = await import("./prover/index.js");
    const qr = await openCopy(me.secret, claim.sender, claim.copy);
    const r = parseReceipt(qr);
    receipt.replaceChildren(
      el("p", {}, `${money(chain.unitsFromCents(r.cents))} at till ${r.till}, receipt ${r.number}, ${r.time.replace("T", " ")}`),
      el("pre", {}, qr),
    );
  });
  return el("li", {},
    el("p", {}, el("strong", {}, money(claim.amount)), ` — ${overdue ? "Not answered in 7 days" : STATES[claim.state]}`),
    el("p", { className: "muted" }, `Claimed by ${short(claim.who)}`,
      claim.state === 1 && !overdue ? `. Answer before ${when(claim.until)}.` : ""),
    unlock, receipt,
    claim.state === 1 && !overdue && act("Approve and pay", trip, "approve", args),
    claim.state === 1 && !overdue && act("Refuse", trip, "refuse", args),
    overdue && act("Return to the pot", trip, "expire", args),
  );
}

async function tripCard(trip) {
  const found = await findPot(trip);
  if (!found) return el("div", { className: "card" }, el("p", {}, `A trip that was never created (expected pot ${trip.pot}). No money moved for it.`));
  const { pot, terms: t, left, closes } = found;
  const claims = await chain.claims(trip.contract, pot);
  const closed = Date.now() / 1000 >= Number(closes);
  return el("div", { className: "card" },
    el("h3", {}, `Trip ${pot}: ${day(t.first)} to ${day(t.last)} (${trip.kind === "practice" ? "practice receipts" : "real Austrian receipts"}, test money)`),
    el("p", {}, `Per receipt ${money(t.per_receipt)}, per person ${money(t.per_person)}. Left in the pot: ${money(left)} of ${money(t.budget)}.`),
    el("details", {}, el("summary", {}, `Links for ${trip.invites.length} people`),
      ...trip.invites.map((secret, i) => link(trip, pot, secret, i + 1))),
    el("h3", {}, "Claims"),
    claims.length ? el("ul", {}, ...claims.map((c) => claimCard(trip, pot, c))) : el("p", { className: "muted" }, "None yet."),
    !closed && el("p", { className: "muted" }, `Claims are taken until ${when(closes)}. After that you can take back what is left.`),
    closed && left > 0n && act(`Take back ${money(left)}`, trip, "close", { pot }, showAccount),
  );
}

async function showTrips() {
  const mine = load(TRIPS, []).filter((t) => t.company === me.keypair.publicKey() && t.contract === chain.config[t.kind]?.bonafide);
  const cards = await Promise.all(mine.map((t) => tripCard(t)));
  $("#trips").replaceChildren(...(cards.length ? cards.reverse() : [el("p", { className: "muted" }, "No trips yet.")]));
}

if (ready()) {
  if (chain.config.official?.bonafide) $("#form select").append(el("option", { value: "official" }, "Real Austrian receipts (paid in test money)"));
  const today = vienna().slice(0, 10);
  $("#form").elements.first.value = today;
  $("#form").elements.last.value = vienna(-7).slice(0, 10);
  onPress($("#make"), $("#account-out"), connect);
  onPress($("#money"), $("#account-out"), async (box) => {
    const { hash } = await chain.drip(me.keypair);
    box.replaceChildren(el("p", { className: "good" }, "1,000 test money added. ", txLink(hash)));
    await showAccount();
  });
  onPress($("#refresh"), $("#list-out"), async () => {
    await showAccount();
    await showTrips();
  });
  if (load(KEY)) {
    $("#account-out").replaceChildren(el("p", { className: "muted" }, "Connecting…"));
    connect($("#account-out")).catch((error) => {
      showError($("#account-out"), error);
      $("#make").hidden = false;
      $("#make").textContent = "Try again";
    });
  } else $("#make").hidden = false;
}
