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

**Hidden:** who claimed and on which card, the shop, the bill, the time, the receipt, and every card's balance. The more
people share a pot, the better each one hides.
