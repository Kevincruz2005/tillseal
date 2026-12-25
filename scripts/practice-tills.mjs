// node scripts/practice-tills.mjs: makes the practice issuer and its 20 tills, once. The issuer's private key is never
// written anywhere, so nobody can add a till to the set later. The tills' own keys are public on purpose.
import { createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";

const tlv = (tag, ...parts) => {
  const body = Buffer.concat(parts.map((p) => Buffer.from(p))), n = body.length;
  return Buffer.concat([Buffer.from(n < 128 ? [tag, n] : n < 256 ? [tag, 0x81, n] : [tag, 0x82, n >> 8, n & 255]), body]);
};
const seq = (...p) => tlv(0x30, ...p), hex = (s) => Buffer.from(s, "hex");
const RSA_SHA256 = seq(hex("06092a864886f70d01010b0500"));
const TILL_MARK = hex("06072a28000a010b01"); // 1.2.40.0.10.1.11.1
const name = (cn) => seq(tlv(0x31, seq(hex("0603550403"), tlv(0x0c, Buffer.from(cn)))));
const day = (y) => tlv(0x17, Buffer.from(`${y}1201000000Z`));

const code = 9, exponent = 65537;
const issuer = generateKeyPairSync("rsa", { modulusLength: 4096, publicExponent: exponent });

const tills = Array.from({ length: 20 }, (_, i) => {
  const id = `PRACTICE${String(i + 1).padStart(2, "0")}`;
  const serial = "4" + randomBytes(8).toString("hex").slice(1);
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const signed = seq(tlv(0xa0, hex("020102")), tlv(0x02, hex(serial)), RSA_SHA256, name("PRACTICE ISSUER, NOT REAL"), seq(day(26), day(31)),
    name("PRACTICE TILL, NOT REAL"), publicKey.export({ type: "spki", format: "der" }), tlv(0xa3, seq(seq(TILL_MARK, tlv(0x04, tlv(0x0c, Buffer.from("PRACTICE")))))));
  const certificate = seq(signed, RSA_SHA256, tlv(0x03, [0], createSign("sha256").update(signed).sign(issuer.privateKey)));
  // The first 14 sell meals, four sell groceries, two sell neither and so are never listed.
  return { id, issuer: code, serial, kind: i < 14 ? 1 : i < 18 ? 2 : 0, certificate: certificate.toString("base64"), privateKey: privateKey.export({ format: "jwk" }) };
});

const modulus = Buffer.from(issuer.publicKey.export({ format: "jwk" }).n, "base64url").toString("hex");
// "wx": refuses to replace the committed tills, which are listed on the deployed contract.
writeFileSync(new URL("../web/src/prover/practice-tills.json", import.meta.url), JSON.stringify({ issuer: { code, exponent, modulus }, tills }, null, 1) + "\n", { flag: "wx" });
