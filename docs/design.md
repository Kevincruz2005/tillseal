# Design

## Roles

| Role | Can | Cannot |
| --- | --- | --- |
| Operator | List a till as selling meals or groceries | Remove a till, move money |
| Company | Open a pot, add people and money while it runs, take back what reached no card after closing | See receipts, take money off a card |
| Worker | Claim, cash out, report the year's total | Exceed the daily limit or the yearly cap on a card |
| Tax adviser | Decrypt the copy of each receipt | Change anything on chain |

## Protocol

1. **Tills.** `add_till` checks the certificate issuer's RSA-4096 signature on the till's certificate and adds the till's
   key, serial number and kind to a Poseidon2 Merkle tree. The official deployment takes tills certified by A-Trust and
   PrimeSign. A company's own closed till system (`AT0`) has no such certificate, so its receipts are not supported.
2. **Pot.** The company locks money and fixes the terms: dates within one calendar year, limit per lunch, weekdays, days
   off, the tax adviser's public key, and the key that signs its links. It can add money until the pot closes.
3. **Card.** Each link holds its own key and the company's signature for it, so links can be made at any time and the pot
   stores none of them. A link gives a worker one card: a commitment to an owner, the year's total and the balance,
   derived from a secret that stays on their device.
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

## Ways to cheat

| Attempt | What stops it | Test |
| --- | --- | --- |
| Change the amount, day, card or payee of a proof | The contract builds the public values itself, and the proof no longer fits | `real_proofs_pay_a_lunch_and_a_cash_out` |
| Use a proof in another pot | The proof names its contract and pot | same |
| Use a receipt twice at one company | The receipt's one-time code is stored | `a_receipt_a_day_and_a_card_are_each_used_once` |
| Take a second lunch in a day, or spend a card twice | One-time codes for the day and the card | same |
| Claim an old receipt, or one from a day off | The contract checks the day in Austrian time | `only_today_and_two_days_back_and_never_a_day_off` |
| Forge a till's certificate, or change a byte of one | The issuer's RSA-4096 signature is checked on chain | `no_byte_of_a_certificate_can_change` |
| Change a receipt, or sign it with another till | The till's ECDSA signature is checked in the circuit | `a changed amount on the receipt`, `another till signing this till's receipt` |
| Pass a grocery shop off as a restaurant | The kind of shop is part of the till's place in the list | `a grocery till cannot pass for a restaurant` |
| Join with a made-up link, or one from another pot | The company's signature covers the link and the pot | `only_the_company_s_own_links_give_a_card` |
| Send a proof that would leak the receipt | The verifier accepts only the kind that hides its inputs | `refuses_the_kind_of_proof_that_would_leak_the_receipt` |

Two companies that want to refuse each other's receipts list each other in their pots. There is no block across all
companies: anyone with a copy of a receipt could then use it up first in a pot of their own.

## Storage

The contract keeps every record it writes for the longest time the network allows, about half a year, and renews a pot's
own records with each lunch. A record that runs out is archived, not deleted: the network restores it for the next call
that needs it, and nobody can write it anew. So a used receipt stays used
(`what_is_written_lasts_and_a_used_receipt_stays_used`).
