#!/usr/bin/env bash
# Rebuilds what is made from the circuits. Needs nargo 1.1.0 and bb 6.1.0 on PATH; the results are committed.
set -euo pipefail
cd "$(dirname "$0")/.."
for c in lunch card open; do (cd circuits/$c && nargo compile); done
mkdir -p web/artifacts
# nargo writes this machine's folder names into its output; keep them out of the repository.
for c in lunch card open; do sed "s#$PWD/##g" circuits/$c/target/$c.json >web/artifacts/$c.json; done
out=$(mktemp -d)
for c in lunch card; do
  bb write_vk -b circuits/$c/target/$c.json -t evm -o "$out"
  cp "$out/vk" web/artifacts/$c.vk
done
rm -r "$out"
