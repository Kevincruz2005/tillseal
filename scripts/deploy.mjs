// node scripts/deploy.mjs [--keep]
// Puts a fresh copy of everything on Stellar's TEST network and writes web/config.json. With --keep, only the two lunch
// contracts are new: the test euros, the verifiers, the faucet and the batch contract in web/config.json stay.
// Needs the Stellar CLI (to build the contracts) on the PATH or in STELLAR. The contracts have no admin and only the
// faucet can still make test euros.
// One key is kept, outside the repository: the operator's, which may mark more tills as selling food and nothing else.
// The practice copy's operator key is forgotten once the practice tills are listed, so its list never changes.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as S from "@stellar/stellar-sdk";

const { Asset, Keypair, Operation, TransactionBuilder, xdr } = S;
const rpc = "https://soroban-testnet.stellar.org", friendbot = "https://friendbot.stellar.org", network = S.Networks.TESTNET;
// Smart Account Kit's own wallet code and passkey checker, already on the test network.
const passkey = {
  accountWasmHash: "1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a",
  webauthnVerifier: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F",
};
const KEEP = 3_100_000; // ledgers, about 180 days: just under the network's longest
const kept = process.argv.includes("--keep") && JSON.parse(readFileSync(new URL("../web/config.json", import.meta.url)));
const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root));

const server = new S.rpc.Server(rpc);
if ((await server.getNetwork()).passphrase !== network) throw new Error("this is not the test network");
execFileSync(process.env.STELLAR ?? "stellar", ["contract", "build"], { cwd: root, stdio: "inherit" });

const admin = Keypair.random(), mint = Keypair.random(), practiceOperator = Keypair.random(), operator = Keypair.random();
// Written before anything is deployed with it: a lost key could never be replaced.
const keyDir = process.env.TILLSEAL_KEYS ?? join(homedir(), ".config", "tillseal");
mkdirSync(keyDir, { recursive: true, mode: 0o700 });
const keyFile = join(keyDir, `operator-${operator.publicKey()}.secret`);
writeFileSync(keyFile, operator.secret() + "\n", { mode: 0o600, flag: "wx" });
for (const key of [admin, mint, practiceOperator]) {
  const r = await fetch(`${friendbot}?addr=${key.publicKey()}`);
  if (!r.ok) throw new Error(`friendbot answered ${r.status}`);
}

/** Every long-lived entry that any call here reads or writes. */
const keep = new Map();
const note = (key) => {
  if (key.type === "contractCode" || (key.type === "contractData" && key.contractData.durability.name === "persistent")) {
    keep.set(key.toXdr("base64"), key);
  }
};

async function send(signer, operation, data) {
  const builder = new TransactionBuilder(await server.getAccount(signer.publicKey()), { fee: "1000000", networkPassphrase: network })
    .addOperation(operation)
    .setTimeout(120);
  if (data) builder.setSorobanData(data);
  let tx = builder.build(), cost;
  const soroban = operation.body.type !== "changeTrust";
  if (soroban) {
    const sim = await server.simulateTransaction(tx);
    if (sim.error) throw new Error(sim.error);
    if (!data) [...sim.transactionData.getReadOnly(), ...sim.transactionData.getReadWrite()].forEach(note);
    cost = sim.transactionData.build().resources.instructions;
    tx = S.rpc.assembleTransaction(tx, sim).build();
  }
  tx.sign(signer);
  const sent = await server.sendTransaction(tx);
  if (sent.status !== "PENDING") throw new Error(`not taken: ${sent.status}`);
  const got = await server.pollTransaction(sent.hash, { attempts: 60, sleepStrategy: () => 1000 });
  if (got.status !== "SUCCESS") throw new Error(`transaction ${sent.hash}: ${got.status}`);
  return { hash: sent.hash, value: got.returnValue && S.scValToNative(got.returnValue), cost };
}

const address = (a) => new S.Address(a).toScVal();
const u32 = (n) => S.nativeToScVal(n, { type: "u32" });
const bytes = (b) => xdr.ScVal.scvBytes(b);
const issuer = ({ code, exponent, modulus }) => xdr.ScVal.scvMap(
  [["code", u32(code)], ["exponent", u32(exponent)], ["modulus", bytes(Buffer.from(modulus, "hex"))]]
    .map(([k, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val })),
);

const wasm = {};
for (const name of kept ? ["tillseal"] : ["verifier", "faucet", "batch", "tillseal"]) {
  const code = read(`target/wasm32v1-none/release/${name}.wasm`);
  await send(admin, Operation.uploadContractWasm({ wasm: code }));
  wasm[name] = S.hash(code);
  console.log(`uploaded ${name}: ${code.length} bytes`);
}
const create = async (name, constructorArgs = []) => {
  const op = Operation.createCustomContract({ address: new S.Address(admin.publicKey()), wasmHash: wasm[name], constructorArgs });
  const { value, hash } = await send(admin, op);
  console.log(`${name}: ${value}  (${hash})`);
  return value;
};

// ---- test euros, the checker and the two copies of the contract ----
async function helpers() {
  const teur = new Asset("TEUR", mint.publicKey());
  const token = (await send(mint, Operation.createStellarAssetContract({ asset: teur }))).value;
  console.log(`TEUR: ${token}`);
  const lunchVerifier = await create("verifier", [bytes(read("web/artifacts/lunch.vk"))]);
  const cardVerifier = await create("verifier", [bytes(read("web/artifacts/card.vk"))]);
  const faucet = await create("faucet", [address(token)]);
  const batch = await create("batch");
  await send(mint, Operation.invokeContractFunction({ contract: token, function: "set_admin", args: [address(faucet)] }));
  return { token, asset: `TEUR:${mint.publicKey()}`, lunchVerifier, cardVerifier, faucet, batch };
}
const { token, asset, lunchVerifier, cardVerifier, faucet, batch } = kept
  ? { ...kept.practice, lunchVerifier: kept.lunchVerifier, cardVerifier: kept.cardVerifier }
  : await helpers();

const practiceFile = JSON.parse(read("web/src/prover/practice-tills.json"));
const official = JSON.parse(read("scripts/issuers.json")).issuers;
const copy = (who, issuers) => create("tillseal",
  [address(token), address(lunchVerifier), address(cardVerifier), address(who), xdr.ScVal.scvVec(issuers.map(issuer))]);
const practice = await copy(practiceOperator.publicKey(), [practiceFile.issuer]);
const real = await copy(operator.publicKey(), official);

const food = practiceFile.tills.filter((t) => t.kind);
for (const [i, till] of food.entries()) {
  const args = [u32(till.issuer), bytes(Buffer.from(till.certificate, "base64")), u32(till.kind)];
  const { cost } = await send(practiceOperator, Operation.invokeContractFunction({ contract: practice, function: "add_till", args }));
  console.log(`listed practice till ${i + 1} of ${food.length} (${(cost / 1e6).toFixed(0)}M instructions)`);
}

// ---- keep it all alive past the judging ----
const instance = (contract) => new S.Contract(contract).getFootprint();
[token, lunchVerifier, cardVerifier, faucet, batch, practice, real, passkey.webauthnVerifier].forEach((c) => note(instance(c)));
const code = (hash) => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash }));
note(code(Buffer.from(passkey.accountWasmHash, "hex")));
const checker = await server.getContractData(passkey.webauthnVerifier, xdr.ScVal.scvLedgerKeyContractInstance());
note(code(checker.val.contractData.val.instance.executable.wasmHash));

const keys = [...keep.values()];
for (let at = 0; at < keys.length; at += 20) {
  const data = new S.SorobanDataBuilder().setReadOnly(keys.slice(at, at + 20)).build();
  await send(admin, Operation.extendFootprintTtl({ extendTo: KEEP }), data);
}
const { entries, latestLedger } = await server.getLedgerEntries(...keys);
const shortest = Math.min(...entries.map((e) => e.liveUntilLedgerSeq - latestLedger));
if (entries.length !== keys.length || shortest < KEEP - 1000) throw new Error(`only ${entries.length} of ${keys.length} entries, shortest ${shortest} ledgers`);
console.log(`${keys.length} entries kept for ${Math.floor((shortest * 5) / 86_400)} days or more (at 5 seconds a ledger)`);

const config = {
  network, rpc, friendbot, lunchVerifier, cardVerifier,
  practice: { tillseal: practice, token, asset, faucet, batch },
  official: { tillseal: real },
  passkey,
};
writeFileSync(new URL("web/config.json", root), JSON.stringify(config, null, 2) + "\n");
console.log(`wrote web/config.json\nthe official copy's operator key is in ${keyFile}: keep it, and keep it out of the repository`);
