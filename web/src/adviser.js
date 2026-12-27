// The tax adviser: the only one who can read the receipts, grouped by card, as payroll records need them.
import * as chain from "./chain.js";
import { parseReceipt } from "./receipt.js";
import { $, day, el, hex, money, onPress, ready, toldText } from "./ui.js";

const KEY = "tillseal.adviser"; // the secret, 0x…
const cents = (n) => money(chain.unitsFromCents(n));
const euro = (n) => `€${(Number(n) / 100).toFixed(2)}`; // the bill was paid in euro, not test money
let secret;

async function show() {
  const { adviserKey } = await import("./prover/index.js");
  secret = localStorage.getItem(KEY);
  const { publicKey } = await adviserKey(secret);
  $("#public").value = hex(publicKey);
  $("#secret").value = secret;
  $("#make").hidden = true;
  $("#have").hidden = $("#read").hidden = false;
}

onPress($("#make"), $("#key-out"), async (box) => {
  const { randomSecret } = await import("./prover/index.js");
  if (!localStorage.getItem(KEY)) localStorage.setItem(KEY, randomSecret());
  await show();
  box.replaceChildren();
});

$("#copy").addEventListener("click", () => navigator.clipboard.writeText($("#public").value).then(() => ($("#copy").textContent = "Copied")));

onPress($("#open"), $("#open-out"), async (box) => {
  const id = chain.contractId($("#kind").value);
  const pot = Number($("#pot").value || NaN);
  if (!Number.isInteger(pot) || pot < 0) throw new Error("Which pot? The company knows its number.");
  const { closes } = await chain.read(id, "pot", { pot }); // says so if there is no such pot
  const { openCopy } = await import("./prover/index.js");
  const cards = new Map(); // card number -> lunches
  let closed = 0;
  for (const claim of await chain.claims(id, pot)) {
    let copy;
    try {
      copy = await openCopy(secret, claim.sender, claim.copy);
    } catch {
      closed++;
      continue;
    }
    const number = hex(copy.owner);
    cards.set(number, [...(cards.get(number) ?? []), { claim, receipt: parseReceipt(`${copy.text}_`) }]);
  }
  const sections = await Promise.all([...cards].map(async ([number, lunches]) => {
    const told = await chain.read(id, "report", { pot, owner: Uint8Array.from(number.match(/../g), (h) => parseInt(h, 16)) });
    const sum = lunches.reduce((total, l) => total + l.claim.amount, 0n);
    const columns = ["Day", "Paid", "Bill", "Till", "Receipt", "Time"];
    return el("div", { className: "card" },
      el("p", {}, "Card number ", el("code", {}, number)),
      el("div", { className: "scroll", tabIndex: 0, role: "region", ariaLabel: `Lunches of card ${number.slice(0, 6)}` },
        el("table", { className: "receipts" },
          el("thead", {}, el("tr", {}, ...columns.map((name) => el("th", { scope: "col" }, name)))),
          el("tbody", {}, ...lunches.map(({ claim, receipt: r }) =>
            el("tr", {}, ...[day(claim.day), money(claim.amount), euro(r.cents), r.till, r.number, r.time.slice(11, 16)].map((v) => el("td", {}, v))))))),
      el("p", {}, el("strong", {}, `Total: ${money(sum)}.`), told ? ` The worker's total for payroll: ${toldText(told, closes)}.` : " The worker has sent no total yet."),
    );
  }));
  box.replaceChildren(
    ...(sections.length ? sections : [el("p", { className: "muted" }, "No claim in this pot opens with your key.")]),
    closed > 0 && el("p", { className: "muted" }, `${closed} claims in this pot are locked to another key.`) || "",
  );
});

if (ready()) {
  if (localStorage.getItem(KEY)) show();
  else $("#make").hidden = false;
}
