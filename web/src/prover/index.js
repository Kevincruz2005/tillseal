// Everything secret happens here, on the person's own device. Works in a browser and in Node.
// Numbers that go on chain are returned as Uint8Array, big-endian, ready to pass to the contract.

/** The company's key pair. `secret` is a 0x hex string under the curve order; `publicKey` is 64 bytes, x then y. */
export async function companyKey(secret) {
  throw new Error("not written");
}

/**
 * Proves that `qr` is a receipt from a listed till.
 *   qr          the whole text of the receipt's QR code
 *   certificate the till's certificate, DER bytes
 *   issuer      the number after R1-AT that the certificate was added under
 *   leaves      every leaf of the contract's till list, in order (32 bytes each)
 *   company     the company's public key, 64 bytes
 *   who         what the contract's who(pot, address) returned, 32 bytes
 *   from, to    what the contract's window(pot) returned (BigInt, yyyymmddhhmmss)
 * Returns { cents (BigInt), root, used, sender (64 bytes), copy (256 bytes), publicInputs (576 bytes), proof }.
 */
export async function prove({ qr, certificate, issuer, leaves, company, who, from, to }) {
  throw new Error("not written");
}

/** Unlocks a claim's copy with the company's secret. Returns the receipt's QR text. */
export async function openCopy(secret, sender, copy) {
  throw new Error("not written");
}
