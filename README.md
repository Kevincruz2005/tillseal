# TillSeal

Your company pays for lunch. It never learns where you ate.

Paying people back for a receipt has two problems. A photo of a receipt proves little: in a
[2026 survey](https://www.emburse.com/blog/ai-generated-receipts-expense-fraud) of 2,000 US and UK professionals, 34%
said they had used AI to make a fake one for a business expense (the survey is by Emburse, which sells expense
software). And a real receipt tells the employer where you were, when, and what you spent.

TillSeal needs neither the photo nor the employer's eyes. Where the law makes the till itself sign each receipt, the
worker's own device checks that signature inside a zero-knowledge proof, and a Stellar contract adds the money to the
worker's hidden card. The receipt, the shop and the card are never published. AI can fake a photo, but not the signature
from a shop's till.

**It starts with lunch in Austria**, where all of this exists today: tills must sign receipts and print the signature as
a QR code (the RKSV law), the companies that certify till keys are known, and employers may give up to €8 a day at
restaurants and €2 at grocery shops free of income tax ([LStR 2002, Rz 93–96](https://findok.bmf.gv.at/findok/volltext?dokumentId=d740b08f-cf0e-44e6-bc5a-a512ce488721&segmentId=0465e415-0bc3-42e6-958b-393183d55aed&indexName=findok-bmf)).

It runs on Stellar's **test network** with **test money** (TEUR, worth nothing). No company has asked for it yet. Whether
a payout in a stablecoin keeps the tax benefit is **not confirmed**: the same guidance treats subsidies in cash as
taxable, which is the risk with cashing out.

## How to run

Open **<https://tillseal.vercel.app>**. Or run it yourself: it needs Node 22.12 or newer and, from a fresh copy, one
command (no settings, keys or environment variables):

```sh
npm run demo
```

Then open the address it prints. The first page, "Try to break it", needs no wallet or sign-up: it makes a throwaway
company and three workers for you (about 10 seconds), then:

| Button | What happens |
| --- | --- |
| Lunch | A practice restaurant rings up €12.50, your computer makes the proof, €8.00 goes onto Ana's card |
| Ask for €80 instead of €8 | The contract refuses: the proof does not fit |
| Use the same receipt again | Refused: the receipt was already used |
| A second lunch on the same day | Refused, without the contract knowing it is Ana |
| A supermarket, and a shop that sells no food | €2.00 only; then no proof at all |
| Cash out | €5.00 from the card to a wallet |
| Read the public record | What a stranger, or the boss, can and cannot learn |
| What the tax adviser reads | The adviser opens the receipt; no other key can |

Refusals are real transactions you can open on stellar.expert.

The full app has a page for each person: the **tax adviser** makes a key; the **company** opens a pot with that key and
sends each person a link; the **worker** takes up the link, scans receipts, cashes out to a passkey wallet or any
account, and tells payroll the year's total; the adviser reads the receipts.

## How it works

1. **Food tills.** A till is listed with its certificate, on which the contract checks the issuer's RSA-4096 signature,
   and with the operator's word that it sells meals or groceries. Nobody can remove one. The operator has no say over
   money.
2. **Pot.** The company locks money and sets the dates (one calendar year), the limit per lunch, the days of the week,
   holidays, and the tax adviser's public key.
3. **Card.** Each worker's link gives them one card: a commitment to an owner, this year's total and the balance, made
   from a secret that never leaves their device. The contract starts it empty.
4. **Lunch.** The device proves: a listed till signed this receipt on this day; the payout is the bill or the limit for
   that kind of shop; my card now holds that much more; the year stays at or under €1,760 (220 × €8). It also gives
   one-time codes for the receipt, the day and the old card. Nobody signs the transaction: the proof is the permission,
   and it can only change its own card. The contract builds the 22 public values itself.
5. **Adviser copy.** The proof shows that an encrypted copy, stored with the claim, holds this receipt and this card's
   number. Only the adviser's key opens it.
6. **Cash out or report.** A second, small proof takes money off the card without saying which card, or tells the card
   number and year's total for the payroll slip (L16). The total is stored with its time: only one told after the pot
   closed is sure to be final.

The company cannot take back money that is on a card. After the pot closes it gets back only what reached no card.

Code: `lunch/`, `card/`, `open/`, `shared/` (Noir), `contracts/` (Soroban: the contract, the proof checker, and for
practice a test-money faucet and a contract that makes several calls in one transaction), `web/` (the pages and on-device proving, UltraHonk from Barretenberg 6.1.0).

## On Stellar testnet

| | Contract |
| --- | --- |
| Practice copy (practice tills only) | `CATEPBTMTPYINFOLGQS75LD2LBX3RCLQLD7BOHMXBIWMHFDRLUUPP7XR` |
| Official copy (A-Trust and PrimeSign only) | `CD2OILQPDODAH4YTWPXHW2TPDSEDSH2UTKP46VXM6W4DSU3KXHCS34LC` |
| Checker for lunch proofs | `CCIZKGKZVR3VI5VFDTAKW6VAYQ5W2KUVGNVYPIYGZ44A4MLURCQD6WWG` |
| Checker for card proofs | `CDCCYTQGGGZTPJDCNCUKR7TRYCKRVDVJMACVJNUC7JR4UDU5LIMXMNB4` |
| Test euro (TEUR) | `CA2YXVZZFPMUZHWZ2LYUVI3DSLVOLVISWOP2ALTPM6Y7YW42TKAN6YEZ` |

The other addresses are in `web/config.json`. No contract can be upgraded, and nobody can move a pot's money by hand.
The only powers left are the operator's, to list more food tills, and the faucet's, to make more test money.
[`evidence.json`](evidence.json) links the transactions of one full run: two lunches, a cash-out, a report and five
refusals by the contract.

Three genuine receipts that others had put online, two from 2018 and one from November 2026, were also checked: the
official copy accepts their till certificates, and a lunch proof made from each passes the deployed checker. All of this
was simulated only. The newest one is not from a food shop, and none of the receipts is in this project.

## Measured

| | |
| --- | --- |
| Lunch proof, Chrome on a 16-core laptop | about 1.6 seconds (2.4 the first time) |
| Cash-out or report proof, same laptop | about 0.2 seconds |
| A lunch, cash-out or report, sent to confirmed | 4 to 11 seconds |
| A lunch on chain | about 136 million of 400 million instructions |
| A cash-out on chain | about 125 million |
| The first page: until the first button, then "Get lunch money" | 9 to 13 seconds, then 7 to 12, on the same laptop |

## What anyone sees

**Public:** the pot, each lunch's day and amount, one-time codes, the encrypted copy, how many people hold a card. For a
cash-out, the wallet and the amount. For a report, the card number and its total; the company knows whose number that is.

**Hidden:** who had lunch and on which card, which shop, the bill, the time, the receipt, and what is on any card.

**What can still be guessed:** more than €2.00 can only be a restaurant, and exactly €2.00 suggests a grocery shop. With
few card holders, a day and an amount may point to one person; a company that sends one link knows. Cashing out right
after an unusual lunch ties the wallet to it. Someone who holds a receipt, such as the shop, can work out its one-time
code and find the claim. The network server a browser talks to sees which entries it asks for.

## Limits

- Austria only, and only receipts with a signed QR code. Not every seller issues them. Another country would need tills
  that sign receipts and a public way to tell a real till's key from a made-up one.
- A till cannot be forged without its key, but a dishonest shop can sign a sale that never happened.
- The proof cannot show who paid at the till: a found or borrowed receipt can be claimed.
- A receipt lists no items, so alcohol and the like cannot be excluded.
- What a till sells is one operator's word, per till.
- The contract cannot check who holds the adviser's key. A company that made it could read the receipts.
- The company makes the links, so it can take some up itself and make the crowd look bigger than it is.
- The yearly cap is per card: two employers, or two pots, give two caps. Companies can refuse each other's receipts.
- A sale undone later by a separate cancellation receipt can still be claimed with the first receipt.
- On testnet each lunch is sent by a new account. A real deployment needs a relayer that does not link them.
- The app does not fetch a till's certificate, and the official copy starts with no tills listed
  (`scripts/list-till.mjs`).
- Tills certified under PrimeSign's newest key, "RKSV CA 2026", are refused: it is an elliptic curve key (P-384), and the
  contract checks RSA only. The third Austrian issuer, Globaltrust, is not included.
- A worker's card lives in one browser and one backup code. Lose both and the money on it is gone.
- The circuits are not audited. The proof checker is [Nethermind's
  `ultrahonk_soroban_verifier`](https://crates.io/crates/ultrahonk_soroban_verifier) 0.2.0-beta.1; its published audit
  covers an older version.
- Storage on the test network was extended to about half a year from 25 December 2026, and the network can be reset.

## Not done

On one Android phone (Redmi Note 12 5G, Chrome) the first page and scanning a practice receipt's QR code off a laptop
screen work; timed once there, the live page took 12 seconds to get ready and 27 to get lunch money, 17 of them for the
proof. Not tried: iPhone, Safari, Firefox, scanning a printed receipt, and passkeys on a real fingerprint sensor (only a
simulated one).

## Develop

```sh
npm test                     # pages and proofs (BB=/path/to/bb also runs the native proof check)
cargo test                   # contracts
node scripts/replay.mjs      # the whole story on testnet, writes evidence.json
node scripts/deploy.mjs      # a fresh copy of everything, writes web/config.json (needs Rust and the Stellar CLI)
scripts/circuit.sh           # rebuild the circuits (needs Noir 1.1.0 and Barretenberg 6.1.0)
```

GitHub runs both test suites on every push, and rebuilds the circuits to check that the committed proving files and keys
come from this source.

## Licence

MIT. Barretenberg, in `web/artifacts/`, is Aztec's under the Apache License 2.0.
