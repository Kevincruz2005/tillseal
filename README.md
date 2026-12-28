# TillSeal

[![test](https://github.com/Kevincruz2005/tillseal/actions/workflows/test.yml/badge.svg)](https://github.com/Kevincruz2005/tillseal/actions/workflows/test.yml)

**Your company pays for lunch. It never learns where you ate.**

Private lunch allowances on Stellar, using zero-knowledge proofs of signed Austrian till receipts.

**[Try the demo](https://tillseal.vercel.app/demo.html)** (no wallet, no sign-up, testnet money) · [Watch it (2:26)](https://youtu.be/Zt3ux35Kp9w) · [Site](https://tillseal.vercel.app) · [How the protocol works](docs/design.md)

Built during [Stellar Hacks: Full Orbit](https://dorahacks.io/build/57000); the first commit is from 25 December 2026.

![A receipt on the left; on the right, the sealed envelope the company gets: 8 euros and the day](docs/landing.png)

## The problem

Austrian wage tax guidelines set €8 a day for meals. When workers hand in receipts to get it, the company or its app
can see where each one ate, when, and what.

Every expense receipt tells an employer more than the amount. TillSeal starts with lunch in Austria, because tills there
already sign each receipt. Germany is the natural next country: every receipt there must carry a check value from the till's
certified security module ([KassenSichV § 6](https://www.gesetze-im-internet.de/kassensichv/__6.html)).

**Who it is for:** Austrian employers who give a meal allowance, their workers, and their tax advisers.

## The answer

Austrian tills already sign their receipts (RKSV) and print the signature as a QR code.

1. The worker scans that code.
2. Their own device proves that a listed till signed the receipt, and what it pays. Only an encrypted copy of the receipt, for the tax adviser, leaves the device.
3. A Soroban contract checks the proof and puts the money on a card whose balance only the worker can read.
4. The company sees the day and the amount. Its tax adviser, and only its tax adviser, can open the receipt for records.

A company can add people and money while a pot is running. The more people share a pot, the better each one hides.

The till's signature (ECDSA P-256) is verified in a Noir circuit on the worker's device, and the till's certificate
(RSA-4096) in the contract.

**Why zero knowledge:** the contract must be sure the receipt is genuine and unused without being shown it.

**Why Stellar:** Soroban's BN254 and Poseidon2 host functions let the contract verify the proof on chain (a claim takes
about 136M of 400M instructions) and move the money in the same transaction.

## Check it yourself

Every row links to a real testnet transaction from [the last end-to-end run](docs/testnet-run.json). `npm run verify` checks
the whole run against Stellar's public server in a few seconds, with nothing to install and no keys.

| Attempt | Result |
| --- | --- |
| Claim a €12.50 restaurant receipt | [€8.00 credited](https://stellar.expert/explorer/testnet/tx/58b2f4df975a38b8eaf3aef1afb71962d3939e37f54b1185cc7716d18ae6379f) |
| Send an €8 claim as €80 | [Refused](https://stellar.expert/explorer/testnet/tx/a8a87571940368c991ce30a927e3c6b0e6c25642e39916e406ae66f5c68a6cbf) |
| Use the same receipt twice | [Refused](https://stellar.expert/explorer/testnet/tx/9359bc1a9a4a967c3cf687afc241f4d74bca7f81495cbc3f65e3434f6d7eacff) |
| Claim a second lunch on the same day | [Refused](https://stellar.expert/explorer/testnet/tx/058748663754f2f762f51c60ace239d5b3487b4410814ee17608580e5050268c) |
| Claim a receipt ten days old | [Refused](https://stellar.expert/explorer/testnet/tx/bd9fd215132daf84cf021ee878811da336f57b4f798e9581074d99136f817215) |
| Add €100 to a running pot | [Added](https://stellar.expert/explorer/testnet/tx/d00afaeb62e932d878d24747b89f5fbb02a12784f3ca7af9dc92eb19b9c1d1f2) |
| Cash out €5 without saying which card | [Paid](https://stellar.expert/explorer/testnet/tx/5dfa9c858f8c38a5729b8e183c59c5d2119ec0c181994a805e8b403f8463e1a9) |

**What is real:** the proofs, the contracts and every transaction above, on Stellar testnet. The money is test money, and the
demo's receipts come from practice tills. Three genuine Austrian receipts (two from 2018, one from November 2026) pass as
well, checked in simulation: the official deployment accepts their tills' certificates, and the deployed verifier accepts
their proofs.

## How to run

Needs Node 22.12 or newer. No keys or settings.

```sh
npm run demo
```

## Architecture

```
worker's device                               Stellar testnet
receipt QR ─► circuits/lunch ─► proof ─────► contracts/tillseal ─► contracts/verifier
              circuits/card  ─► proof ─────►   (tills, pots,          (UltraHonk)
                                                hidden cards)
tax adviser ◄─ circuits/open ◄─ encrypted copy ◄──┘
```

| Path | Contents |
| --- | --- |
| `circuits/lunch` | Proves a receipt from a listed till, the payout, and the card's new state |
| `circuits/card` | Proves a cash-out or a yearly report without naming the card |
| `circuits/open` | Decrypts the adviser's copy; run locally, never proved |
| `contracts/tillseal` | Tills, pots, cards, claims and cash-outs |
| `contracts/verifier` | UltraHonk verifier with a fixed key, one instance per circuit |
| `contracts/faucet`, `contracts/batch` | Testnet helpers: test money, and several calls in one transaction |
| `web` | The pages, with proving in the browser (Barretenberg 6.1.0) |
| `scripts` | Deployment, end-to-end test, circuit build |

[docs/design.md](docs/design.md) describes the protocol, what is public and what is hidden, and each way to cheat with the
test that covers it.

## Test

```sh
cargo test                   # contracts, with real proofs through the real verifier
npm test                     # proofs and pages; BB=/path/to/bb adds a check with the native verifier
npm run verify               # the recorded testnet transactions, read-only
node scripts/e2e.mjs         # full flow on testnet, writes docs/testnet-run.json
```

CI runs the first two on every push, rebuilds the circuits, and fails if the committed proving files differ.
[docs/testnet-run.json](docs/testnet-run.json) links every transaction of the last end-to-end run.

## Build and deploy

```sh
scripts/circuit.sh           # circuits and verification keys; needs Noir 1.1.0 and Barretenberg 6.1.0
node scripts/proofs.mjs      # the proofs `cargo test` uses, after a circuit has changed
node scripts/deploy.mjs      # all contracts, writes web/config.json; needs Rust and the Stellar CLI
```

## Deployment

| Contract (testnet) | Address |
| --- | --- |
| TillSeal, practice tills | `CAHEAVA7EUQWYWN5YUFPMK3Z4DPAZTFXOEJGZMLU5PFAP5NPHZTLPZRF` |
| TillSeal, official A-Trust and PrimeSign keys | `CBNU27Q77T7AYGKC7CVDX3J6FR6LNFF3OZRATDM5JYBLXXH4YNVFWQLR` |
| Verifier, lunch circuit | `CCIZKGKZVR3VI5VFDTAKW6VAYQ5W2KUVGNVYPIYGZ44A4MLURCQD6WWG` |
| Verifier, card circuit | `CDCCYTQGGGZTPJDCNCUKR7TRYCKRVDVJMACVJNUC7JR4UDU5LIMXMNB4` |
| Test euro (TEUR) | `CA2YXVZZFPMUZHWZ2LYUVI3DSLVOLVISWOP2ALTPM6Y7YW42TKAN6YEZ` |

A pot's money can go to only two places: workers with a valid proof, or back to the company once the pot has ended. Money
already on a card cannot be taken back, and no contract can be upgraded. The operator can only list tills; the faucet can
only mint test money.

## Performance

| | |
| --- | --- |
| Lunch proof, Chrome, 16-core laptop | about 1.6 s |
| Card proof, same laptop | about 0.2 s |
| Demo lunch, proof to confirmed | 7 to 12 s on the laptop, 27 s on a Redmi Note 12 5G |
| Lunch in a pot with 301 cards, same laptop | 8 s, proof to confirmed |
| `claim` | about 136M of 400M instructions |
| `spend` | about 125M of 400M instructions |

## Licence

MIT. Barretenberg, in `web/artifacts/`, is Aztec's under the Apache License 2.0.
