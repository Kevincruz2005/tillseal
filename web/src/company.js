// The company: lock a pot, hand out one link per person, see what was paid (never where or to whom).
import * as chain from "./chain.js";
import { dayNumber, vienna } from "./receipt.js";
import { $, day, el, hex, money, onPress, ready, showError, toCents, toldText, txLink, when } from "./ui.js";

const { Keypair } = chain;
const KEY = "tillseal.company"; // { key: "S…" }
const POTS = "tillseal.pots"; // [{ kind, contract, company, pot, invites: ["S…"] }]
const load = (name, otherwise) => JSON.parse(localStorage.getItem(name)) ?? otherwise;
const save = (name, value) => localStorage.setItem(name, JSON.stringify(value));
const cents = (n) => money(chain.unitsFromCents(n));

let me;

async function showAccount() {
  const address = me.publicKey();
  $("#account").replaceChildren(
    el("p", { className: "figure" }, el("span", {}, "Balance"), el("strong", {}, money(await chain.balance(address)))),
    el("p", { className: "muted" }, "Address ", el("code", {}, address)),
  );
}

async function connect(box) {
  let stored = load(KEY);
  if (!stored) save(KEY, (stored = { key: Keypair.random().secret() }));
  me = Keypair.fromSecret(stored.key);
  $("#make").hidden = true;
  if (!(await chain.exists(me))) await chain.friendbot(me);
  await chain.trust(me); // harmless if it is there already
  if (!(await chain.balance(me.publicKey()))) await chain.drip(me); // nobody can do anything with none
  box.replaceChildren();
  try {
    await showAccount();
    // Reading the pots back from the ledger takes seconds, and the form waits for them.
    box.replaceChildren(el("p", { className: "muted" }, "Loading your pots…"));
    await showPots();
    box.replaceChildren();
  } finally {
    if ($("#pots .card")) $("#new").before($("#list")); // someone with pots came for them
    for (const id of ["#money", "#new", "#list"]) $(id).hidden = false;
  }
}

// ---- a new pot ----

const number = (date) => Number(date.replaceAll("-", ""));

function terms(form) {
  /** An error in a folded field opens the fold, so the field can be seen. */
  const optional = (message) => {
    form.querySelector("#optional").open = true;
    return new Error(message);
  };
  const field = (name) => form.elements[name].value.trim();
  const [first, last] = [number(field("first")), number(field("last"))];
  const [meal, grocery, budget] = ["meal", "grocery", "budget"].map((name) => {
    const amount = toCents(field(name));
    if (!amount) throw new Error("Amounts are numbers above zero, such as 8 or 6.50.");
    return amount;
  });
  const people = Number(field("people"));
  if (!first || !last || first > last) throw new Error("The last day must not be before the first.");
  if (last < dayNumber()) throw new Error("The pot must not be over already.");
  if (Math.floor(first / 10_000) !== Math.floor(last / 10_000)) throw new Error("A pot stays in one calendar year, as the yearly tax figure does.");
  if (meal > 800n || grocery > 200n) throw new Error("Austria's guideline is at most 8 at a restaurant and 2 at a grocery shop.");
  if (!Number.isInteger(people) || people < 1 || people > 20) throw new Error("1 to 20 people.");
  const adviser = field("adviser").replace(/\s|^0x/g, "");
  if (!/^[0-9a-f]{128}$/i.test(adviser)) throw new Error("The adviser's public key is 128 characters. They copy it from the adviser page.");
  const days_off = [...new Set(field("days_off").split(/[\s,]+/).filter(Boolean).map((d) => {
    if (!/^\d{4}-\d\d-\d\d$/.test(d)) throw optional("Holidays are written as 2026-12-31.");
    return number(d);
  }))];
  const also_refuses = [...new Set(field("refuses").split(/[\s,]+/).filter(Boolean))];
  if (also_refuses.length > 10 || !also_refuses.every((a) => chain.StrKey.isValidEd25519PublicKey(a) || chain.StrKey.isValidContract(a))) {
    throw optional("Other companies are G… or C… addresses, at most 10.");
  }
  const weekdays = [...form.querySelectorAll("[name=weekday]:checked")].reduce((bits, box) => bits | (1 << Number(box.value)), 0);
  if (!weekdays) throw new Error("Choose at least one day of the week.");
  const adviser_key = Uint8Array.from(adviser.match(/../g), (h) => parseInt(h, 16));
  return { first, last, meal, grocery, budget: chain.unitsFromCents(budget), people, weekdays, days_off, also_refuses, adviser_key };
}

$("#form").addEventListener("submit", (event) => event.preventDefault());
// Practice pots are tried on any day; real ones start from the working week.
$("#form").elements.kind.addEventListener("change", ({ target }) => {
  for (const day of [5, 6]) $(`#form [name=weekday][value="${day}"]`).checked = target.value === "practice";
});
onPress($("#open"), $("#new-out"), async (box) => {
  const form = $("#form");
  const kind = form.elements.kind.value;
  const { people, ...wanted } = terms(form);
  const company = me.publicKey();
  if (wanted.budget > (await chain.balance(company, kind))) throw new Error("Not enough test money for this budget. Get more above.");
  const id = chain.contractId(kind);
  const invites = Array.from({ length: people }, () => Keypair.random());
  const args = { company, terms: { ...wanted, invites: invites.map((k) => k.rawPublicKey()) } };
  // Saved before sending: the links are the only way onto a card, so they must survive a closed tab.
  const expected = (await chain.build(id, "open", args, me)).result.unwrap();
  const mine = { kind, contract: id, company, pot: expected, invites: invites.map((k) => k.secret()) };
  save(POTS, [...load(POTS, []), mine]);
  const { value, hash } = await chain.invoke(id, "open", args, me);
  save(POTS, load(POTS, []).map((p) => (p.invites[0] === mine.invites[0] ? { ...p, pot: value } : p)));
  box.replaceChildren(el("p", { className: "good" }, "Pot created. ", txLink(hash)));
  await showAccount();
  await showPots();
}, () => [$("#open")]);

// ---- the pots ----

/** The stored pot number was a prediction until the transaction confirmed, so look from there on. */
async function findPot(mine) {
  const invite = hex(Keypair.fromSecret(mine.invites[0]).rawPublicKey());
  for (let pot = mine.pot; ; pot++) { // ends at the first pot that does not exist
    let found;
    try {
      found = await chain.read(mine.contract, "pot", { pot });
    } catch (error) {
      if (error.code === 6) return null;
      throw error;
    }
    if (found.company === mine.company && found.terms.invites.some((k) => hex(k) === invite)) return { pot, ...found };
  }
}

function link(mine, pot, secret, person) {
  const url = new URL("lunch.html#" + new URLSearchParams({ c: mine.kind, pot, k: secret }), location.href).href;
  const input = el("input", { readOnly: true, value: url });
  const copy = el("button", { type: "button", className: "plain" }, "Copy");
  copy.addEventListener("click", () => navigator.clipboard.writeText(url).then(() => (copy.textContent = "Copied")));
  return el("div", {}, el("label", {}, `Link for person ${person} (send it to them alone)`, input), copy);
}

/** Payroll asks for one person's total with the card number they were given. */
function lookup(mine, pot, closes) {
  const input = el("input", { autocomplete: "off", spellcheck: false });
  const button = el("button", { type: "button", className: "plain" }, "Look up the total");
  const box = el("div", { ariaLive: "polite" });
  onPress(button, box, async () => {
    const owner = input.value.trim().replace(/^0x/, "");
    if (!/^[0-9a-f]{64}$/i.test(owner)) throw new Error("A card number is 64 characters.");
    const bytes = Uint8Array.from(owner.match(/../g), (h) => parseInt(h, 16));
    const total = await chain.read(mine.contract, "report", { pot, owner: bytes });
    box.replaceChildren(el("p", {}, total ? `Lunch money this year: ${toldText(total, closes)}.` : "No total has been sent for this card."));
  });
  return el("div", {}, el("label", {}, "Payroll: an employee's card number", input), button, box);
}

async function potCard(mine) {
  const found = await findPot(mine);
  if (!found) return el("div", { className: "card" }, el("p", {}, `A pot that was never created (expected number ${mine.pot}). No money moved for it.`));
  const { pot, terms: t, left, owed, joined, closes } = found;
  const claims = await chain.claims(mine.contract, pot);
  const closed = Date.now() / 1000 >= Number(closes);
  const box = el("div", { ariaLive: "polite" });
  const take = el("button", { type: "button" }, `Take back ${money(left)}`);
  onPress(take, box, async () => {
    const { hash } = await chain.invoke(mine.contract, "close", { pot }, me);
    box.replaceChildren(el("p", { className: "good" }, "Done. ", txLink(hash)));
    take.remove();
    await showAccount();
  });
  const figure = (label, value) => el("p", { className: "figure" }, el("span", {}, label), el("strong", {}, value));
  return el("div", { className: "card" },
    el("h3", {}, `Pot ${pot}: ${day(t.first)} to ${day(t.last)}`),
    el("p", { className: "muted" }, `${mine.kind === "practice" ? "Practice receipts" : "Real Austrian receipts"}, test money. Restaurant ${cents(t.meal)}, grocery shop ${cents(t.grocery)}.`),
    el("div", { className: "figures" },
      figure("Left in the pot", money(left)),
      figure("On workers' cards", money(owed)),
      figure("People with a card", `${joined} of ${t.invites.length}`)),
    el("details", {}, el("summary", {}, `Links for ${mine.invites.length} people`),
      ...mine.invites.map((secret, i) => link(mine, pot, secret, i + 1))),
    el("h4", {}, "Lunches paid"),
    el("p", { className: "muted" }, "You see the day and the amount, never who or where."),
    claims.length
      ? el("table", {},
        el("thead", {}, el("tr", {}, el("th", { scope: "col" }, "Day"), el("th", { scope: "col" }, "Amount"))),
        el("tbody", {}, ...claims.map((c) => el("tr", {}, el("td", {}, day(c.day)), el("td", {}, money(c.amount))))))
      : el("p", { className: "muted" }, "None yet."),
    lookup(mine, pot, closes),
    !closed && el("p", { className: "muted" }, `Lunches are taken until ${when(closes)}. After that you can take back what reached no card.`),
    closed && left > 0n && take,
    box,
  );
}

async function showPots() {
  const mine = load(POTS, []).filter((p) => p.company === me.publicKey() && p.contract === chain.config[p.kind]?.tillseal);
  const cards = await Promise.all(mine.map(potCard));
  $("#pots").replaceChildren(...(cards.length ? cards.reverse() : [el("p", { className: "muted" }, "No pots yet.")]));
}

if (ready()) {
  if (chain.config.official?.tillseal) $("#form select").append(el("option", { value: "official" }, "Real Austrian receipts (paid in test money)"));
  $("#form").elements.first.value = vienna().slice(0, 10);
  $("#form").elements.last.value = `${vienna().slice(0, 4)}-12-31`;
  onPress($("#make"), $("#account-out"), connect);
  onPress($("#money"), $("#account-out"), async (box) => {
    const { hash } = await chain.drip(me);
    box.replaceChildren(el("p", { className: "good" }, "1,000 test money added. ", txLink(hash)));
    await showAccount();
  });
  onPress($("#refresh"), $("#list-out"), async () => {
    await showAccount();
    await showPots();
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
