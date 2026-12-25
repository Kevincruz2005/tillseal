// The drawings the pages share: a receipt, a stamp, a lunch card and the envelope. Text goes in as text only.
import { el, money } from "./ui.js";

const teur = (cents) => money(BigInt(cents) * 100_000n);

/** 20261214 -> "Mon 14 Dec 2026" */
export const longDay = (yyyymmdd) =>
  new Date(String(yyyymmdd).replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3")).toLocaleDateString("en-GB",
    { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).replace(",", "");

export const picture = (...parts) => el("div", { className: "picture" }, ...parts);

export const stamp = (word) => el("span", { className: `stamp lands${word === "Paid" ? " paid" : ""}` }, word);

/** What a receipt's code says, as parseReceipt reads it. It names no items, so none are drawn. */
export function receiptPaper({ till, time, cents }, word) {
  const [date, clock] = time.split("T");
  return el("div", { className: "receipt" },
    el("div", { className: "paper" },
      el("p", { className: "shop" }, till),
      el("p", { className: "small" }, `${date.split("-").reverse().join(".")}, ${clock.slice(0, 5)}`),
      el("p", { className: "row total" }, el("span", {}, "Total €"), el("span", {}, (Number(cents) / 100).toFixed(2)))),
    word && stamp(word));
}

/** What the company gets of one claim. */
export const envelope = (cents, day) =>
  el("div", { className: "envelope" },
    el("p", { className: "sealed" }, "Receipt sealed inside"),
    el("div", { className: "window" }, el("p", {}, "Lunch allowance"), el("p", { className: "amount" }, teur(cents)), el("p", {}, longDay(day))));

/** The card with `cents` on it, counting from `from` for the eye; a screen reader hears only the result. */
export function lunchCard(name, cents, from = cents, note) {
  const shown = el("strong", { ariaHidden: "true" }, teur(from));
  const [start, end] = [Number(from), Number(cents)];
  if (start === end || matchMedia("(prefers-reduced-motion: reduce)").matches) shown.textContent = teur(cents);
  else {
    let began;
    requestAnimationFrame(function step(now) {
      const part = Math.max(0, Math.min(1, (now - (began ??= now) - 400) / 900)); // the card has risen by then
      shown.textContent = teur(Math.round(start + (end - start) * part));
      if (part < 1) requestAnimationFrame(step);
    });
  }
  return el("div", { className: "lunch-card" }, el("span", {}, name), shown, el("span", { className: "sr-only" }, teur(cents)),
    note && el("small", {}, note));
}
