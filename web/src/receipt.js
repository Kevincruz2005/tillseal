// The text of an Austrian receipt's QR code (RKSV "R1"): read here only to show it and to pick the till.
import { config } from "./config.js";
import practice from "./prover/practice-tills.json";

export const practiceTills = practice.tills;

export function parseReceipt(qr) {
  const parts = qr.trim().split("_");
  const issuer = /^R1-AT(\d+)$/.exec(parts[1] ?? "");
  const sums = parts.slice(-9, -4);
  const serial = parts.at(-3) ?? "";
  // AT0 is a company's own closed till system: no issuer certified its key, so the contract could never check it.
  if (parts[0] === "" && parts[1] === "R1-AT0") throw new Error("This shop uses its own closed till system, which TillSeal cannot check.");
  if (parts.length < 14 || parts[0] !== "" || !issuer || !/^[0-9a-f]{1,40}$/i.test(serial) || !sums.every((s) => /^-?\d+,\d\d$/.test(s))) {
    throw new Error("This is not the text of an Austrian receipt code. It starts with _R1-AT.");
  }
  return {
    issuer: Number(issuer[1]),
    serial,
    till: parts.slice(2, -11).join("_"),
    number: parts.at(-11),
    time: parts.at(-10),
    cents: sums.reduce((total, s) => total + BigInt(s.replace(",", "")), 0n),
    // "STO" (cancellation) and "TRA" (training) in base64.
    void: ["U1RP", "VFJB"].includes(parts.at(-4)),
  };
}

export const base64Bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export const practiceTill = (serial) => practiceTills.find((t) => BigInt("0x" + t.serial) === BigInt("0x" + serial));

/** The clock on an Austrian wall, `daysAgo` days back: 2026-12-24T12:00:00 */
export const vienna = (daysAgo = 0) =>
  new Date(Date.now() - daysAgo * 86_400_000).toLocaleString("sv", { timeZone: "Europe/Vienna" }).replace(" ", "T");

export async function practiceReceipt(till, cents, daysAgo = 0) {
  if (!config || !till) throw new Error("The practice tills (web/src/prover/practice-tills.json) are missing.");
  const { ringUp } = await import("./prover/practice.js");
  return ringUp(till, Number(cents), { time: vienna(daysAgo) });
}

/** Today in Austria, or `daysAgo` days back, as the contract writes days. */
export const dayNumber = (daysAgo = 0) => Number(vienna(daysAgo).slice(0, 10).replaceAll("-", ""));

/** A practice pot's first and last day: the two days before today and a week ahead, inside this calendar year. */
export function practiceDays() {
  const year = Math.floor(dayNumber() / 10_000) * 10_000;
  return { first: Math.max(dayNumber(2), year + 101), last: Math.min(dayNumber(-7), year + 1231) };
}

/** 0 for Monday to 6 for Sunday, of a day written as yyyymmdd. */
export const weekday = (day) => (new Date(Date.UTC(Math.floor(day / 10_000), (Math.floor(day / 100) % 100) - 1, day % 100)).getUTCDay() + 6) % 7;
