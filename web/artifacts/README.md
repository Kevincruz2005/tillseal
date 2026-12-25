# Built files, committed so that nobody needs the proof tools

| File | What it is | From |
| --- | --- | --- |
| `lunch.json`, `card.json`, `open.json`, `lunch.vk`, `card.vk` | the three circuits and the two proofs' verification keys | `scripts/circuit.sh` |
| `barretenberg.wasm.gz` | the prover, gzipped, otherwise unchanged | Barretenberg 6.1.0, `barretenberg.wasm` inside [barretenberg-threads-wasm.tar.gz](https://github.com/AztecProtocol/aztec-packages/releases/download/v6.1.0/barretenberg-threads-wasm.tar.gz) (archive sha256 `95233771e247b0f278983f6e0a6046bfab6421ca6d60b7e395c31a4c096ca23f`) |
| `bn254_g1_compressed.dat` | the first 2^17 points of Aztec's public BN254 setup (Ignition), 32 bytes each | the first 4 MiB of `crs.aztec-cdn.foundation/g1_compressed.dat` (sha256 `fad8203ae1fd103658d4bb33b2b4cf126a28352b5de4684737cff23cc15fb94b`) |

Barretenberg is by Aztec, under the Apache License 2.0: see `barretenberg.LICENSE`
([source](https://github.com/AztecProtocol/aztec-packages/tree/v6.1.0/barretenberg)).

2^17 points is the lunch circuit's size, and Barretenberg takes compressed points only in blocks of that many.
