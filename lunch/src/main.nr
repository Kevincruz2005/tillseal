// Proves: "A listed food till sealed a receipt dated `day`, and my lunch card now holds `amount` more."
// The receipt, the till, the worker and the card stay private.
use shared::{card, climb, DEPTH, hash2, keys};
use std::embedded_curve_ops::{EmbeddedCurvePoint, EmbeddedCurveScalar, fixed_base_scalar_mul, multi_scalar_mul};
use std::hash::sha256_compression;

global BODY: u32 = 168; // longest receipt text (without its signature) that fits four SHA-256 blocks
global CHARS: u32 = 224; // the same text in base64url
global MSG: u32 = 256;
global COPY: u32 = 7; // the receipt text, 31 bytes a field, then the card's owner
global YEAR: u64 = 176000; // cents: 8 euro on each of 220 workdays, the most that stays tax-free (LStR 95a)
global HEAD: [u8; 21] = "eyJhbGciOiJFUzI1NiJ9.".as_bytes();
global URL: [u8; 64] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".as_bytes();
global IV: [u32; 8] = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

/// Encrypts the receipt and the card's owner so that only the tax adviser's secret opens them.
fn lock(body: [u8; BODY], owner: Field, adviser: [Field; 2], ephemeral: Field) -> ([Field; 2], [Field; COPY]) {
    assert(ephemeral != 0);
    let s = EmbeddedCurveScalar::from_field(ephemeral);
    let shared = multi_scalar_mul([EmbeddedCurvePoint { x: adviser[0], y: adviser[1] }], [s]);
    let key = hash2(shared.x, shared.y);
    let mut copy = [0; COPY];
    for i in 0..COPY - 1 {
        let mut v = 0;
        for k in 0..31 {
            let at = 31 * i + k;
            v = v * 256 + if at < BODY { body[at] as Field } else { 0 };
        }
        copy[i] = v + hash2(key, i as Field);
    }
    copy[COPY - 1] = owner + hash2(key, (COPY - 1) as Field);
    let r = fixed_base_scalar_mul(s);
    ([r.x, r.y], copy)
}

/// The till signs base64url(header) "." base64url(text), hashed with SHA-256.
fn digest(body: [u8; BODY], len: u32) -> [u8; 32] {
    let mut msg = [0 as u8; MSG];
    for i in 0..21 {
        msg[i] = HEAD[i];
    }
    let n = (len * 4 + 2) / 3;
    for g in 0..BODY / 3 {
        let v = (body[3 * g] as u32) * 65536 + (body[3 * g + 1] as u32) * 256 + (body[3 * g + 2] as u32);
        let six = [v / 262144, (v / 4096) % 64, (v / 64) % 64, v % 64];
        for k in 0..4 {
            let i = 4 * g + k;
            msg[21 + i] = if i < n { URL[six[k]] } else if i == n { 0x80 } else { 0 };
        }
    }
    if n == CHARS {
        msg[21 + CHARS] = 0x80;
    }
    let blocks = (21 + n + 9 + 63) / 64;
    let (mut state, mut out) = (IV, IV);
    for b in 0..MSG / 64 {
        let mut w = [0 as u32; 16];
        for i in 0..16 {
            let at = 64 * b + 4 * i;
            w[i] = (msg[at] as u32) * 16777216 + (msg[at + 1] as u32) * 65536 + (msg[at + 2] as u32) * 256 + (msg[at + 3] as u32);
        }
        if b + 1 == blocks {
            w[15] = (21 + n) * 8;
        }
        state = sha256_compression(w, state);
        if b + 1 == blocks {
            out = state;
        }
    }
    let mut bytes = [0 as u8; 32];
    for i in 0..8 {
        let b: [u8; 4] = (out[i] as Field).to_be_bytes();
        for k in 0..4 {
            bytes[4 * i + k] = b[k];
        }
    }
    bytes
}

fn digit(c: u8) -> Field {
    assert((c >= 48) & (c <= 57), "not a digit");
    (c - 48) as Field
}

struct Read {
    issuer: Field,
    time: u64,
    cents: u64,
    serial: Field,
}

/// _R1-AT<issuer>_<till>_<number>_<time>_<five amounts>_<turnover>_<serial>_<chain>
fn read(body: [u8; BODY], len: u32, time_at: u32, turnover_at: u32) -> Read {
    let start = "_R1-AT".as_bytes();
    for i in 0..6 {
        assert(body[i] == start[i], "not a receipt");
    }
    let (mut bars, mut issuer, mut serial) = (1 as u32, 0, 0);
    let (mut cur, mut minus, mut decimals, mut total) = (0, false, 0 as u32, 0);
    let (mut time_ok, mut turnover_ok) = (false, false);
    for i in 6..BODY {
        let c = body[i];
        if i >= len {
            assert(c == 0, "text after the end");
        } else if c == 95 {
            if (bars >= 5) & (bars <= 9) {
                assert(decimals == 3, "bad amount");
                total += if minus { 0 - cur } else { cur };
            }
            bars += 1;
            cur = 0;
            minus = false;
            decimals = 0;
            time_ok = time_ok | ((bars == 4) & (i == time_at));
            turnover_ok = turnover_ok | ((bars == 10) & (i == turnover_at));
        } else if bars == 1 {
            issuer = issuer * 10 + digit(c);
        } else if (bars >= 5) & (bars <= 9) {
            if c == 45 {
                assert(body[i - 1] == 95, "bad sign");
                minus = true;
            } else if c == 44 {
                assert(decimals == 0, "bad amount");
                decimals = 1;
            } else {
                cur = cur * 10 + digit(c);
                decimals += if decimals > 0 { 1 } else { 0 };
            }
        } else if bars == 11 {
            let low = if c >= 97 { c - 32 } else { c };
            serial = serial * 16 + if low >= 65 {
                assert(low <= 70, "not hex");
                (low - 55) as Field
            } else {
                digit(low)
            };
        }
    }
    assert(bars == 12, "wrong number of fields");
    assert(time_ok & turnover_ok, "wrong positions");

    let mut time = 0;
    for k in 0..19 {
        let c = body[time_at + 1 + k];
        if (k == 4) | (k == 7) {
            assert(c == 45, "bad time");
        } else if k == 10 {
            assert(c == 84, "bad time");
        } else if (k == 13) | (k == 16) {
            assert(c == 58, "bad time");
        } else {
            time = time * 10 + digit(c);
        }
    }
    assert(body[time_at + 20] == 95, "bad time");
    // "STO" and "TRA" in base64: a cancelled or a training receipt.
    let mut mark = 0;
    for k in 0..5 {
        mark = mark * 256 + body[turnover_at + 1 + k] as Field;
    }
    assert((mark != 0x553152505f) & (mark != 0x56464a425f), "nothing was paid");
    total.assert_max_bit_size::<40>(); // also refuses totals below zero
    assert(total != 0, "nothing was paid");
    Read { issuer, time: time as u64, cents: total as u64, serial }
}

fn half(b: [u8; 32], from: u32) -> Field {
    let mut v = 0;
    for i in 0..16 {
        v = v * 256 + b[from + i] as Field;
    }
    v
}

/// Returns (root of the till list, the receipt's one-time code, the sender's half of the key, the locked copy,
/// [root of the card list, the old card's one-time code, the new card, the day's one-time code]).
fn main(
    amount: pub u64,
    day: pub u64,
    meal: pub u64, // the company's limit for a restaurant, in cents
    grocery: pub u64, // and for a grocery shop
    scope: pub Field, // the contract and pot this proof is for
    adviser: pub [Field; 2],
    body: [u8; BODY],
    len: u32,
    time_at: u32,
    turnover_at: u32,
    signature: [u8; 64],
    key_x: [u8; 32],
    key_y: [u8; 32],
    path: [Field; DEPTH],
    right: [bool; DEPTH],
    kind: u8, // 1 a restaurant's till, 2 a grocery shop's
    worker: Field,
    n: u32, // how many times the card was used before
    total: u64,
    balance: u64,
    card_path: [Field; DEPTH],
    card_right: [bool; DEPTH],
    ephemeral: Field,
) -> pub (Field, Field, [Field; 2], [Field; COPY], [Field; 4]) {
    assert(len <= BODY);
    let r = read(body, len, time_at, turnover_at);
    assert(r.time / 1000000 == day, "another day");

    let d = digest(body, len);
    assert(std::ecdsa_secp256r1::verify_signature(key_x, key_y, signature, d), "no real seal");

    // The till list says what kind of shop this is. The printed issuer number must not be able to stand in for it.
    assert((kind == 1) | (kind == 2), "not a food till");
    r.issuer.assert_max_bit_size::<32>();
    let key = hash2(hash2(half(key_x, 0), half(key_x, 16)), hash2(half(key_y, 0), half(key_y, 16)));
    let till_root = climb(hash2(key, hash2(r.serial, r.issuer + 4294967296 * (kind as Field))), path, right);

    let limit = if kind == 1 { meal } else { grocery };
    assert(amount == if r.cents < limit { r.cents } else { limit }, "another amount");

    let (owner, name, seed) = keys(worker);
    let old = card(owner, total, balance, hash2(seed, n as Field));
    let sum = total + amount;
    assert(sum <= YEAR, "more than a year of lunches");
    let new = card(owner, sum, balance + amount, hash2(seed, (n + 1) as Field));

    // The whole signed text goes in, so knowing the shop and the receipt number is not enough to find it.
    let used = hash2(half(d, 0), half(d, 16));
    let (sender, copy) = lock(body, owner, adviser, ephemeral);
    let cards = [climb(old, card_path, card_right), hash2(name, old), new, hash2(name, day as Field)];
    (till_root, used, sender, copy, cards)
}
