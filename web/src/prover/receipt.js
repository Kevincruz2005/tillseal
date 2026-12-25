// Reads a receipt's QR text and a till's certificate into what the circuit takes. Validity is decided by the circuit, not here.
const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const BODY = 168; // as in circuit/src/main.nr
const te = new TextEncoder();

export const hex = (b) => "0x" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export const bytes32 = (n) => Uint8Array.from({ length: 32 }, (_, i) => Number((BigInt(n) >> BigInt(8 * (31 - i))) & 255n));
const base64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const signedText = (body) =>
  te.encode("eyJhbGciOiJFUzI1NiJ9." + btoa(String.fromCharCode(...body)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", ""));

export function readReceipt(qr) {
  const text = qr.trim(), cut = text.lastIndexOf("_"), head = text.slice(0, cut), f = head.split("_");
  const issuer = /^R1-AT(\d{1,9})$/.exec(f[1])?.[1];
  const body = te.encode(head);
  let signature;
  try {
    signature = base64(text.slice(cut + 1));
  } catch {}
  if (
    f.length !== 13 || f[0] !== "" || !issuer || signature?.length !== 64 ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(f[4]) ||
    !f.slice(5, 10).every((a) => /^-?\d+,\d\d$/.test(a)) ||
    !/^[0-9a-fA-F]{1,40}$/.test(f[11])
  ) throw new Error("this is not the code of an Austrian receipt");
  if (body.length > BODY) throw new Error(`the receipt's text is longer than the proof can take (${body.length} of ${BODY} bytes)`);

  // The circuit only takes the "low" one of the two signatures that fit.
  const s = BigInt(hex(signature.subarray(32)));
  if (s > P256_ORDER / 2n) signature.set(bytes32(P256_ORDER - s), 32);

  const bars = [...body].flatMap((c, i) => (c === 95 ? [i] : []));
  return {
    body,
    signature,
    issuer: Number(issuer),
    serial: BigInt("0x" + f[11]),
    time: BigInt(f[4].replace(/\D/g, "")),
    cents: f.slice(5, 10).reduce((n, a) => n + BigInt(a.replace(",", "")), 0n),
    void: { U1RP: "cancelled", VFJB: "training" }[f[10]],
    timeAt: bars[3],
    turnoverAt: bars[9],
  };
}

/** Takes one element with this tag off the front of `b`. Returns its content. Same strictness as cert.rs. */
function take(b, tag) {
  let [t, len] = b.rest, head = 2;
  if (t !== tag) len = undefined;
  else if (len === 0x81) (len = b.rest[2]), (head = 3);
  else if (len === 0x82) (len = (b.rest[2] << 8) | b.rest[3]), (head = 4);
  else if (len > 0x7f) len = undefined;
  if (len === undefined || head + len > b.rest.length) throw new Error("this is not a till's certificate");
  const body = b.rest.subarray(head, head + len);
  b.rest = b.rest.subarray(head + len);
  return { rest: body };
}

/** The serial number and the P-256 public key of a DER certificate. */
export function readCertificate(der) {
  const signed = take(take({ rest: der }, 0x30), 0x30);
  take(signed, 0xa0); // version
  const serial = BigInt(hex(take(signed, 0x02).rest));
  for (let i = 0; i < 4; i++) take(signed, 0x30); // algorithm, issuer, validity, subject
  const info = take(signed, 0x30).rest, key = info.subarray(-65);
  // SEQUENCE { ecPublicKey, prime256v1 }, BIT STRING with an uncompressed point
  if (info.length !== 89 || hex(info.subarray(0, 24)) !== "0x301306072a8648ce3d020106082a8648ce3d030107034200" || key[0] !== 4) {
    throw new Error("this certificate's key is not a till's P-256 key");
  }
  return { serial, point: key, x: key.subarray(1, 33), y: key.subarray(33) };
}

/** The lunch circuit's inputs, by the names in its `main`. */
export function lunchInputs(r, p) {
  const body = new Uint8Array(BODY);
  body.set(r.body);
  return {
    amount: String(p.amount),
    day: String(p.day),
    meal: String(p.meal),
    grocery: String(p.grocery),
    scope: hex(p.scope),
    adviser: [hex(p.adviser.subarray(0, 32)), hex(p.adviser.subarray(32))],
    body: [...body],
    len: r.body.length,
    time_at: r.timeAt,
    turnover_at: r.turnoverAt,
    signature: [...r.signature],
    key_x: [...p.key.x],
    key_y: [...p.key.y],
    path: p.path.map(hex),
    right: p.right,
    kind: p.kind,
    worker: p.worker,
    n: p.state.n,
    total: String(p.state.total),
    balance: String(p.state.balance),
    card_path: p.cardPath.map(hex),
    card_right: p.cardRight,
    ephemeral: p.ephemeral,
  };
}
