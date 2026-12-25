# TillSeal

[![test](https://github.com/Kevincruz2005/tillseal/actions/workflows/test.yml/badge.svg)](https://github.com/Kevincruz2005/tillseal/actions/workflows/test.yml)

Private lunch allowances on Stellar. A worker proves in zero knowledge that a listed Austrian till signed their receipt,
and a Soroban contract credits the allowance to a hidden card. The employer never sees the receipt, the shop or the card.

Austrian law (RKSV) requires tills to sign receipts and print the signature as a QR code. TillSeal verifies that
signature (ECDSA P-256) in a Noir circuit on the worker's own device, and the till's certificate (RSA-4096) in the
contract.

**Site:** <https://tillseal.vercel.app>. The Demo page needs no wallet or sign-up, and Docs explains each role.
**Status:** Stellar testnet, test money only. Not audited.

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

[docs/design.md](docs/design.md) describes the protocol, what is public and what is hidden, and the known limitations.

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
