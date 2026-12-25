// Practice tills: they sign exactly as real ones do, with keys that are public on purpose. Browser and Node.
import { signedText } from "./receipt.js";

const random = (n) => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(n))));

/**
 * Rings up a sale on a practice till and returns the text of the QR code.
 *   till    { id, issuer, serial (hex), privateKey (JWK) }
 *   cents   total, may be negative for a cancellation
 *   options { time: "YYYY-MM-DDTHH:MM:SS" Austrian local time (default now), kind: "STO" | "TRA" }
 */
export async function ringUp(till, cents, options = {}) {
  const { time = new Date().toLocaleString("sv", { timeZone: "Europe/Vienna" }).replace(" ", "T"), kind } = options;
  if (!Number.isSafeInteger(Number(cents))) throw new Error("cents must be a whole number");
  const c = BigInt(cents), abs = c < 0n ? -c : c;
  const total = `${c < 0n ? "-" : ""}${abs / 100n},${String(abs % 100n).padStart(2, "0")}`;
  const turnover = kind ? btoa(kind) : random(5); // real tills put their encrypted running total here
  const body = `_R1-AT${till.issuer}_${till.id}_${Date.now()}_${time}_${total}_0,00_0,00_0,00_0,00_${turnover}_${till.serial}_${random(8)}`;
  const key = await crypto.subtle.importKey("jwk", till.privateKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, signedText(new TextEncoder().encode(body)));
  return `${body}_${btoa(String.fromCharCode(...new Uint8Array(signature)))}`;
}
