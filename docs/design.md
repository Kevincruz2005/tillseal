# Design

## Roles

| Role | Can | Cannot |
| --- | --- | --- |
| Operator | List a till as selling meals or groceries | Remove a till, move money |
| Company | Open a pot, invite workers, take back what reached no card after closing | See receipts, take money off a card |
| Worker | Claim, cash out, report the year's total | Exceed the daily limit or the yearly cap on a card |
| Tax adviser | Decrypt the copy of each receipt | Change anything on chain |

## Protocol

1. **Tills.** `add_till` checks the certificate issuer's RSA-4096 signature on the till's certificate and adds the till's
   key, serial number and kind to a Poseidon2 Merkle tree.
2. **Pot.** The company locks money and fixes the terms: dates within one calendar year, limit per lunch, weekdays, days
   off, and the tax adviser's public key.
3. **Card.** An invitation gives a worker one card: a commitment to an owner, the year's total and the balance, derived
   from a secret that stays on their device.
4. **Claim.** The proof shows that a listed till signed the receipt on that day; that the payout is the bill or the limit
   for that kind of shop, whichever is lower; that the new card holds that much more; and that the year stays at or
   under €1,760 (220 × €8). It reveals one-time codes for the receipt, the day and the old card, which the contract
   stores to refuse reuse. The contract builds all 22 public values itself. No signature is needed: the proof is the
   permission, and it can only change its own card.
5. **Adviser copy.** The same proof shows that the encrypted copy stored with the claim holds this receipt and this
   card's number.
6. **Spend.** A second proof takes money off a card without saying which one, or reveals the card's number and yearly
   total for the payroll slip. A total is final only if it was reported after the pot closed.

The limits of €8 for meals and €2 for groceries follow the Austrian wage tax guidelines
([LStR 2002, Rz 93–96](https://findok.bmf.gv.at/findok/volltext?dokumentId=d740b08f-cf0e-44e6-bc5a-a512ce488721&segmentId=0465e415-0bc3-42e6-958b-393183d55aed&indexName=findok-bmf)).

## Privacy

**Public:** the pot; each claim's day, amount, one-time codes and encrypted copy; the number of cards. For a cash-out, the
wallet and amount. For a report, the card number and total; the company knows whose number that is.

**Hidden:** who claimed and on which card, the shop, the bill, the time, the receipt, and every card's balance.

**Can be inferred:**

- More than €2.00 means a restaurant; exactly €2.00 suggests a grocery shop.
- With few cards in a pot, a day and an amount may point to one person. A pot with one card hides nobody.
- A cash-out right after an unusual claim can tie the wallet to it.
- Whoever holds a receipt, such as the shop, can compute its one-time code and find the claim.
- The RPC server a browser uses sees which entries it asks for.

## Limitations

**Receipts**

- Only Austrian receipts with a signed QR code. Another country needs signing tills and a public way to verify their keys.
- A dishonest shop can sign a sale that never happened, and a found or borrowed receipt can be claimed.
- Receipts list no items, so alcohol cannot be excluded. A sale cancelled by a later receipt can still be claimed.
- PrimeSign's "RKSV CA 2026" key is an elliptic curve key (P-384) and is not supported; nor is the issuer Globaltrust.

**Trust**

- What a till sells is the operator's word.
- The contract cannot check who holds the adviser's key. A company that made it could read the receipts.
- The company makes the invitations, so it can take some itself and make the group look larger.
- The yearly cap is per card: two pots give two caps. Companies can refuse receipts already used at each other.
- The circuits are not audited. The verifier is Nethermind's
  [`ultrahonk_soroban_verifier`](https://crates.io/crates/ultrahonk_soroban_verifier) 0.2.0-beta.1; its published audit
  covers an older version.
- Whether a payout in a stablecoin keeps the tax benefit is not confirmed. The guidelines treat cash subsidies as taxable.

**Deployment**

- Each claim is sent by a new, faucet-funded account. Production needs a relayer that does not link them.
- The app does not fetch till certificates, and the official deployment starts with no tills listed
  (`scripts/list-till.mjs`).
- A card lives in one browser and one backup code. Losing both loses the money on it.
- Testnet storage was extended to about half a year from 25 December 2026, and testnet can be reset.
- Tested in Chrome on Linux and on one Android phone. Not tested: iPhone, Safari, Firefox, printed receipts, and passkeys
  on real hardware.
