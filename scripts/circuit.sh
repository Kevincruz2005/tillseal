#!/usr/bin/env bash
# Rebuilds what is made from the circuits. Needs nargo 1.1.0 and bb 6.1.0 on PATH; the results are committed.
set -euo pipefail
cd "$(dirname "$0")/.."
(cd circuit && nargo compile)
(cd open && nargo compile)
mkdir -p web/artifacts
# nargo writes this machine's folder names into its output; keep them out of the repository.
for c in circuit/target/receipt.json open/target/open.json; do
  sed "s#$PWD/##g" "$c" >"web/artifacts/$(basename "$c")"
done
out=$(mktemp -d)
bb write_vk -b circuit/target/receipt.json -t evm -o "$out"
cp "$out/vk" contracts/verifier/vk
cp "$out/vk" web/artifacts/vk
rm -r "$out"
