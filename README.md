# TillSeal

[![test](https://github.com/Kevincruz2005/tillseal/actions/workflows/test.yml/badge.svg)](https://github.com/Kevincruz2005/tillseal/actions/workflows/test.yml)

**Your company pays for lunch. It never learns where you ate.**

Private lunch allowances on Stellar, using zero-knowledge proofs of signed Austrian till receipts.

**[Try the demo](https://tillseal.vercel.app/demo.html)** (no wallet, no sign-up, testnet money) · [Site](https://tillseal.vercel.app) · [How the protocol works](docs/design.md)

![A receipt on the left; on the right, the sealed envelope the company gets: 8 euros and the day](docs/landing.png)

## The problem

Austrian wage tax guidelines set €8 a day for meals. When workers hand in receipts to get it, the company or its app
can see where each one ate, when, and what.

## The answer

Austrian tills already sign their receipts (RKSV) and print the signature as a QR code.

1. The worker scans that code.
2. Their own device proves that a listed till signed the receipt, and what it pays. Only an encrypted copy of the receipt, for the tax adviser, leaves the device.
3. A Soroban contract checks the proof and puts the money on a card whose balance only the worker can read.
4. The company sees the day and the amount. Its tax adviser, and only its tax adviser, can open the receipt for records.

The till's signature (ECDSA P-256) is verified in a Noir circuit on the worker's device, and the till's certificate
(RSA-4096) in the contract.

**Why zero knowledge:** the contract must be sure the receipt is genuine and unused without being shown it.

**Why Stellar:** Soroban's BN254 and Poseidon2 host functions let the contract verify the proof on chain (a claim takes
about 136M of 400M instructions) and move the money in the same transaction.

## Check it yourself

Every row links to a real testnet transaction from [the last end-to-end run](docs/testnet-run.json).

| Attempt | Result |
| --- | --- |
| Claim a €12.50 restaurant receipt | [€8.00 credited](https://stellar.expert/explorer/testnet/tx/61587287c95f1ec5c41e753db607c697cde1551b44042057f08dcb15b38d852f) |
| Send an €8 claim as €80 | [Refused](https://stellar.expert/explorer/testnet/tx/1bc6a9d1bfb9b87a617c9e24f20412161d7461ddd0939bfaf18fc240aeef4f72) |
| Use the same receipt twice | [Refused](https://stellar.expert/explorer/testnet/tx/555a810a7c6e73b787db432458acf888b2edcbfd670d6b6c46094237ae28dc25) |
| Claim a second lunch on the same day | [Refused](https://stellar.expert/explorer/testnet/tx/c6c10eab2c4f2cb98dee2fd9dd4ea3536d5fb7151f2c1e27b00e7cc6bbe5324d) |
| Claim a receipt ten days old | [Refused](https://stellar.expert/explorer/testnet/tx/b9b714e0a91fcf57b1af57b1b8c9fe5501db477d119b0baca23519e92bb5a270) |
| Cash out €5 without saying which card | [Paid](https://stellar.expert/explorer/testnet/tx/d90e8a4cb5552d6d5cae4413aff23836c21db06ce35d87a0471e07bc18d826be) |

**Status:** Stellar testnet, test money only. The demo uses practice receipts from test tills; three genuine Austrian receipts
were also checked in simulation. Receipts from closed till systems (`AT0`) are not supported.

## Run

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

[docs/design.md](docs/design.md) describes the protocol and what is public and what is hidden.

## Test

```sh
cargo test                   # contracts
npm test                     # proofs and pages; BB=/path/to/bb adds a check with the native verifier
node scripts/e2e.mjs         # full flow on testnet, writes docs/testnet-run.json
```

CI runs the first two on every push, rebuilds the circuits, and fails if the committed proving files differ.
[docs/testnet-run.json](docs/testnet-run.json) links every transaction of the last end-to-end run.

Three genuine receipts (two from 2018, one from November 2026) were also checked in simulation: the official deployment
accepts their tills' certificates, and the deployed verifier accepts their proofs. They are not in this repository.

## Build and deploy

```sh
scripts/circuit.sh           # circuits and verification keys; needs Noir 1.1.0 and Barretenberg 6.1.0
node scripts/deploy.mjs      # all contracts, writes web/config.json; needs Rust and the Stellar CLI
```

## Deployment

| Contract (testnet) | Address |
| --- | --- |
| TillSeal, practice tills | `CATEPBTMTPYINFOLGQS75LD2LBX3RCLQLD7BOHMXBIWMHFDRLUUPP7XR` |
| TillSeal, official A-Trust and PrimeSign keys | `CD2OILQPDODAH4YTWPXHW2TPDSEDSH2UTKP46VXM6W4DSU3KXHCS34LC` |
| Verifier, lunch circuit | `CCIZKGKZVR3VI5VFDTAKW6VAYQ5W2KUVGNVYPIYGZ44A4MLURCQD6WWG` |
| Verifier, card circuit | `CDCCYTQGGGZTPJDCNCUKR7TRYCKRVDVJMACVJNUC7JR4UDU5LIMXMNB4` |
| Test euro (TEUR) | `CA2YXVZZFPMUZHWZ2LYUVI3DSLVOLVISWOP2ALTPM6Y7YW42TKAN6YEZ` |

No contract can be upgraded, and no role can move a pot's money. The operator can only list tills; the faucet can only
mint test money.

## Performance

| | |
| --- | --- |
| Lunch proof, Chrome, 16-core laptop | about 1.6 s |
| Card proof, same laptop | about 0.2 s |
| Demo lunch, proof to confirmed | 7 to 12 s on the laptop, 27 s on a Redmi Note 12 5G |
| `claim` | about 136M of 400M instructions |
| `spend` | about 125M of 400M instructions |

## Licence

MIT. Barretenberg, in `web/artifacts/`, is Aztec's under the Apache License 2.0.
