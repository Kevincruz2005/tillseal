// Practice tills: they sign exactly as real ones do, with keys that are public on purpose. Browser and Node.

/**
 * Rings up a sale on a practice till and returns the text of the QR code.
 *   till    { id, issuer, serial (hex), privateKey (JWK) }
 *   cents   total, may be negative for a cancellation
 *   options { time: "YYYY-MM-DDTHH:MM:SS" Austrian local time (default now), kind: "STO" | "TRA" }
 */
export async function ringUp(till, cents, options = {}) {
  throw new Error("not written");
}
