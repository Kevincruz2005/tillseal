// Proves: "I hold a card with at least `amount` on it." Used to cash out, and to tell payroll the year's total.
// Which card, whose it is and what is left stay private, except what `report` chooses to tell.
use shared::{card, climb, DEPTH, hash2, keys};

/// Returns (root of the card list, the old card's one-time code, the new card, the owner and total if told).
fn main(
    amount: pub u64, // cents taken off the card; 0 for a report
    to: pub Field, // where the money goes
    scope: pub Field, // the contract and pot this proof is for
    worker: Field,
    n: u32,
    total: u64,
    balance: u64,
    card_path: [Field; DEPTH],
    card_right: [bool; DEPTH],
    report: bool,
) -> pub (Field, Field, Field, Field, Field) {
    assert(amount <= balance, "not that much on the card");
    let (owner, name, seed) = keys(worker);
    let old = card(owner, total, balance, hash2(seed, n as Field));
    let new = card(owner, total, balance - amount, hash2(seed, (n + 1) as Field));
    let (told_owner, told_total) = if report { (owner, total as Field) } else { (0, 0) };
    (climb(old, card_path, card_right), hash2(name, old), new, told_owner, told_total)
}
