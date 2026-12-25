// The till list as the contract and the circuit hash it. `hash(a, b)` takes and returns 32 bytes.
import { bytes32, hex } from "./receipt.js";

const DEPTH = 20;
const ZERO = new Uint8Array(32);

/** A listed till. `kind` is 1 for a restaurant and 2 for a grocery shop. */
export async function leafOf(hash, key, serial, issuer, kind) {
  const half = (v) => hash(bytes32(hex(v.subarray(0, 16))), bytes32(hex(v.subarray(16))));
  return hash(await hash(await half(key.x), await half(key.y)), await hash(bytes32(serial), bytes32(BigInt(issuer) + (BigInt(kind) << 32n))));
}

/** The siblings on the way from leaf `at` to the root, and the root. A missing sibling is 0. */
export async function treePath(hash, leaves, at) {
  const path = [], right = [];
  let level = leaves;
  for (let d = 0; d < DEPTH; d++) {
    path.push(level[at ^ 1] ?? ZERO);
    right.push((at & 1) === 1);
    const up = [];
    for (let i = 0; i < level.length; i += 2) up.push(await hash(level[i], level[i + 1] ?? ZERO));
    level = up;
    at >>= 1;
  }
  return { path, right, root: level[0] };
}
