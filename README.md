# Bonafide

A company locks trip money. Anna scans an Austrian receipt, her phone proves privately that it is real, and she is
paid in seconds. AI can fake a photo of a receipt, but not the signature from the shop's till.

Austrian tills must sign every receipt (the RKSV law) and print the signature as a QR code. Bonafide checks that
signature inside a zero-knowledge proof, so a Stellar contract can pay without the receipt ever being published.

It is for companies that pay back travel costs for trips in Austria. It runs on Stellar's **test network** with
**test money** (TEUR, worth nothing). No company has asked for it yet.

## How to run

Open **<https://bonafide-five.vercel.app>**. Or run it yourself: it needs Node 22.12 or newer and, from a fresh copy, one
command (no settings, keys or environment variables):

```sh
npm run demo
```

Then open the address it prints. The first page, "Try to break it", needs no wallet or sign-up: it makes two throwaway
companies and a traveller for you (35 to 45 seconds), then:

| Button | What happens |
| --- | --- |
| Get paid | A practice till rings up €20, your computer makes the proof, the pot pays |
| Change €20 to €200 | The contract refuses: the proof does not fit |
| Claim again at the second company | Refused: the receipt was already used |
| Use an old receipt | Refused: only today and the two days before count |
| Read the public record | What a stranger can and cannot learn from the payment |

Refusals are real transactions you can open on stellar.expert. "Use the app as a company" leads to the full app: create
a trip, send each person their link; they sign in with a passkey, scan or paste a receipt, claim, and send the money on.

## How it works

1. **Till list.** Anyone may add a till by handing the contract its certificate. The contract checks the issuer's
   RSA-4096 signature on it. Nobody can remove one.
2. **Trip.** The company locks money and sets the dates, a limit per receipt and per person, and whose paid receipts it
   also refuses. That works one way: two companies must each name the other.
3. **Claim.** The traveller's own device proves: a listed till signed this receipt, for this amount, inside these
   dates, for this person, and here is its one-time code. The contract builds the 18 public values itself and checks the
   proof.
4. **Company copy.** The proof also shows that an encrypted copy of the receipt, stored with the claim, is the same
   receipt. Only the company can open it.
5. **Over the limit.** The money is set aside until the company says yes or no. No answer in 7 days: anyone can return
   it to the pot, and the receipt is free again.

Code: `circuit/` (Noir), `contracts/` (Soroban: the contract, the proof checker, a test-money faucet), `web/` (the
pages and on-device proving, UltraHonk from Barretenberg 6.1.0).

## On Stellar testnet

| | Contract |
| --- | --- |
| Practice copy (practice tills only) | `CDSBHLPP6RFU3LWOFPKAB23B3EZFH3KWBTQGCR36GGAY4ECR355BMEBX` |
| Official copy (A-Trust and PrimeSign only) | `CAV2VO4MPQYWZMPYGATF4ED7YW2XX5A3Z5L5GGBDFSJ77SVB7RAWRK72` |
| Proof checker | `CDZR7NE4QFEESAH2KF5UOQX466JTJZV6JG4QAZ32BEKCV6J7XPI2CCG3` |
| Test euro (TEUR) | `CAJRV4MLQSNUQLYUDJL53EEKZYU2HCSXHVGONPTA3MDCM4W3OBKDL5OI` |

The other addresses are in `web/config.json`. The two copies of Bonafide and the proof checker have no admin and cannot be upgraded. The test euro's only admin is
the faucet, which can do nothing but make more of it. [`evidence.json`](evidence.json)
links the transactions of one full run: payments, an approval, a refusal by the company and four refusals by the contract.

Two genuine receipts from 2018, published by a third party for testing, were also checked: the official copy accepts
their till certificates, and a proof made from each passes the deployed checker. Both were simulated only, and neither
receipt is in this project.

## Measured

| | |
| --- | --- |
| The proof alone, Chrome on a laptop | 2 to 3 seconds |
| The app's "Make the proof" button, network reads included | 3 to 5 seconds |
| The proof alone, mid-range Android phone (outside the app) | 5 to 6 seconds |
| A claim, sent to confirmed | 3 to 13 seconds |
| A claim on chain | about 113 million of 400 million instructions |
| The first page: setup, then "Get paid" | 35 to 45 seconds, then 15 to 20 |

## What anyone sees

**Public:** the amount, the wallet paid, the trip, the time of the claim, the three days the purchase may fall in, a
one-time code and the encrypted copy.

**Hidden:** the exact time, the receipt number, and which shop, though only among the tills listed when the proof was
made. The ledger shows how many that was. The date can roughly be guessed. The company reads the whole receipt, and a shop that holds one can work out its code and find the payment.

## Limits

- Austria only, and only receipts with a signed QR code. Not every seller issues them.
- A till cannot be forged without its key, but a dishonest shop can sign a sale that never happened.
- The proof cannot show who paid at the till.
- The app does not fetch a till's certificate. Before the first claim from a till that is not listed, someone has to get
  its certificate and upload it.
- A shop is hidden only among the tills listed before the claim's proof. The official copy starts with none: its first
  claims would name their shops until many tills are listed. Listing a till just before claiming narrows it further.
- The company's copy includes the till's signature, so a company that read a receipt could claim it itself somewhere
  that does not refuse its receipts.
- A sale undone later by a separate cancellation receipt can still be claimed with the first receipt.
- The third Austrian issuer, Globaltrust, is not included.
- No recovery: a passkey wallet and a company's keys live in one browser. Lose it and they are gone.
- The proof checker is [Nethermind's `ultrahonk_soroban_verifier`](https://crates.io/crates/ultrahonk_soroban_verifier)
  0.2.0-beta.1. It is a beta; the published audit covers an older version.
- Storage on the test network was extended to about half a year from 25 December 2026, and the network can be reset.

## Not done

The app has not been tried on a phone or an iPhone, camera scanning has not been tried on a printed
receipt, and passkeys were tried with a simulated fingerprint sensor.

## Develop

```sh
npm test                     # pages and prover (BB=/path/to/bb also runs the native proof check)
cargo test                   # contracts
node scripts/replay.mjs      # the whole story on testnet, writes evidence.json
node scripts/deploy.mjs      # a fresh copy of everything, writes web/config.json (needs Rust and the Stellar CLI)
scripts/circuit.sh           # rebuild the circuits (needs Noir 1.1.0 and Barretenberg 6.1.0)
```

## Licence

MIT. Barretenberg, in `web/artifacts/`, is Aztec's under the Apache License 2.0.
