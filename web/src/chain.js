// Every call to the network.
import { Asset, BASE_FEE, Keypair, Operation, StrKey, TransactionBuilder, contract, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { config } from "./config.js";
import { parseReceipt } from "./receipt.js";

export { config, Keypair, StrKey };

/** TEUR, like every classic Stellar asset, has 7 decimals. */
export const TEUR = 10_000_000n;
export const unitsFromCents = (cents) => cents * (TEUR / 100n);

export const PLAIN = {
  1: "This is not a till certificate.",
  2: "The certificate was not signed by a certificate issuer this contract trusts.",
  3: "This till is already on the list.",
  4: "The till list is full.",
  5: "These trip terms are not allowed.",
  6: "There is no trip with this number.",
  7: "The trip is closed to claims.",
  8: "This link is not valid for this trip, or it was already used.",
  9: "This wallet has not joined the trip.",
  10: "The purchase is too old or outside the trip: only today and the two days before count.",
  11: "The proof was made against a till list this contract never had.",
  12: "A number in the claim is out of range.",
  13: "This receipt was already used.",
  14: "The amount is more than this person may still claim.",
  15: "The pot does not have that much money left.",
  16: "The proof does not fit the claim.",
  17: "No claim is waiting under this number.",
  18: "Too late: the 7 days to answer are over.",
  19: "Too early: this is not possible yet.",
};

export class Refused extends Error {
  constructor({ code, other, text }, hash) {
    super(
      code === undefined ? `The network did not accept this: ${text.slice(0, 200)}`
      : other && [config.practice?.token, config.official?.token].includes(other) ? `The token contract refused (its error ${code}): most likely not enough TEUR, or no TEUR trustline.`
      : other ? `Another contract involved in this call refused (its error ${code}).`
      : `${PLAIN[code] ?? "The contract refused."} (contract error ${code})`,
    );
    this.code = other ? undefined : code;
    this.hash = hash;
  }
}

/** Finds the contract error in a failed simulation. `other` is the contract that raised it, if not `id`. */
export function simulationError(text, id) {
  // The log is newest first, so the last entry is where the error started.
  const origin = [...text.matchAll(/contract:(C[A-Z2-7]{55}), topics:\[error, Error\(Contract, #(\d+)\)\]/g)].at(-1);
  const code = origin?.[2] ?? /Error\(Contract, #(\d+)\)/.exec(text)?.[1];
  return { text, code: code === undefined ? undefined : Number(code), other: origin && origin[1] !== id ? origin[1] : undefined };
}

const network = () => config.network;
const http = () => ({ allowHttp: config.rpc.startsWith("http:") });
export const server = () => new rpc.Server(config.rpc, http());

export const contractId = (kind) => config[kind].tillseal;
// shortcut: config.json names no token for "official", so it is taken to use the practice token; add official.token if not.
export const tokenId = (kind) => config[kind].token ?? config.practice.token;

// One transaction at a time per account, or they collide on the account's sequence number.
const queues = new Map();
function inTurn(account, job) {
  const next = (queues.get(account) ?? Promise.resolve()).then(job);
  queues.set(account, next.catch(() => {}));
  return next;
}

const specs = new Map();
export async function client(id, keypair) {
  const options = { contractId: id, networkPassphrase: network(), rpcUrl: config.rpc, ...http() };
  if (!specs.has(id)) {
    const loading = contract.Client.from(options).then((c) => c.spec);
    loading.catch(() => specs.delete(id));
    specs.set(id, loading);
  }
  const signer = keypair && { publicKey: keypair.publicKey(), ...contract.basicNodeSigner(keypair, network()) };
  return new contract.Client(await specs.get(id), { ...options, ...signer });
}

/** Builds and simulates a call; throws Refused if it would fail. */
export async function build(id, fn, args, keypair) {
  const c = await client(id, keypair);
  const options = { fee: "1000000", timeoutInSeconds: 90 };
  const at = await (args ? c[fn](args, options) : c[fn](options));
  if (at.simulation?.error) throw new Refused(simulationError(at.simulation.error, id));
  return at;
}

const value = (result) => (result?.unwrap ? result.unwrap() : result);
export const read = async (id, fn, args) => value((await build(id, fn, args)).result);

/** Sends a call that needs only this account's signature. */
export function invoke(id, fn, args, keypair) {
  return inTurn(keypair.publicKey(), async () => {
    // Pot and claim numbers are counted on chain: if someone else takes ours after the simulation, the transaction
    // fails and changes nothing. A fresh simulation gets the next number, or raises the real refusal.
    for (let tries = 1; ; tries++) {
      const at = await build(id, fn, args, keypair);
      const sent = await at.signAndSend();
      const hash = sent.sendTransactionResponse?.hash;
      const status = sent.getTransactionResponse?.status;
      if (status === "SUCCESS") return { hash, value: value(sent.result) };
      // Only a confirmed failure is sent again: an unconfirmed one may still go through.
      if (status !== "FAILED" || tries === 3) throw Object.assign(new Error(`Transaction ${status ?? "not confirmed"}.`), { hash });
    }
  });
}

/** The ledger footprint and resource fee of an honest call that would pass now. */
export async function footprint(id, fn, args, keypair) {
  return (await build(id, fn, args, keypair)).simulationData.transactionData;
}

function diagnosticCode(events = [], id) {
  const own = StrKey.decodeContract(id).join();
  let fallback;
  for (const { event } of events) {
    const body = event.body.v0 ?? event.body.value;
    const topic = body?.topics?.find((t) => t.type === "scvError" && (t.error ?? t.value).type === "sceContract");
    if (!topic) continue;
    const code = (topic.error ?? topic.value).contractCode;
    const from = event.contractId?.toXdr().slice(-32);
    if (from?.join() === own) return { code };
    fallback ??= { code, other: from && StrKey.encodeContract(from) };
  }
  return fallback;
}

/**
 * Sends a call that will be refused, so that the refusal is a real transaction anyone can look up.
 * A failing call cannot be simulated, so it borrows the footprint of an honest twin.
 */
export function sendRefused(id, fn, args, keypair, data) {
  return inTurn(keypair.publicKey(), async () => {
    const c = await client(id, keypair);
    const s = server();
    const call = new xdr.InvokeContractArgs({
      contractAddress: scContract(id),
      functionName: fn,
      args: c.spec.funcArgsToScVals(fn, args),
    });
    const auth = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call),
        subInvocations: [],
      }),
    });
    const tx = new TransactionBuilder(await s.getAccount(keypair.publicKey()), { fee: "1000000", networkPassphrase: network() })
      .addOperation(Operation.invokeHostFunction({ func: xdr.HostFunction.hostFunctionTypeInvokeContract(call), auth: [auth] }))
      .setTimeout(90)
      .setSorobanData(data) // build() adds its resource fee to the fee
      .build();
    tx.sign(keypair);
    const { hash, got } = await submit(s, tx);
    if (got.status === "SUCCESS") throw Object.assign(new Error("This call should have been refused, but the contract accepted it."), { hash });
    if (got.status !== "FAILED") throw Object.assign(new Error("Sent, but not confirmed yet."), { hash });
    const found = diagnosticCode(got.diagnosticEventsXdr, id);
    return { hash, error: new Refused(found ?? { text: "the server did not report the reason" }, hash) };
  });
}
const scContract = (id) => xdr.ScAddress.scAddressTypeContract(new xdr.ContractId(StrKey.decodeContract(id)));

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

async function submit(s, tx) {
  let sent = await s.sendTransaction(tx);
  for (let i = 0; sent.status === "TRY_AGAIN_LATER" && i < 8; i++) {
    await wait(2000);
    sent = await s.sendTransaction(tx);
  }
  if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") throw new Error("The network did not take the transaction. Try again.");
  return { hash: sent.hash, got: await s.pollTransaction(sent.hash, { attempts: 40, sleepStrategy: () => 1000 }) };
}

export const transaction = (hash) => server().getTransaction(hash);

/** The function and arguments of a sent contract call, as anyone can read them. */
export function decodeCall(envelope) {
  const tx = TransactionBuilder.fromXdr(envelope.toXdr("base64"), network());
  const func = tx.operations[0].func;
  const call = func.invokeContract ?? func.value;
  return { fn: String(call.functionName), args: call.args.map((a) => scValToNative(a)) };
}

// ---- throwaway accounts and test money ----

export async function friendbot(keypair) {
  const response = await fetch(`${config.friendbot}?addr=${keypair.publicKey()}`);
  if (!response.ok) throw new Error(`Friendbot, which hands out test XLM, answered ${response.status}. Try again in a moment.`);
}

export const exists = (keypair) => server().getAccount(keypair.publicKey()).then(() => true, () => false);

export function trust(keypair) {
  return inTurn(keypair.publicKey(), async () => {
    const s = server();
    const tx = new TransactionBuilder(await s.getAccount(keypair.publicKey()), { fee: BASE_FEE, networkPassphrase: network() })
      .addOperation(Operation.changeTrust({ asset: new Asset(...config.practice.asset.split(":")) }))
      .setTimeout(90)
      .build();
    tx.sign(keypair);
    if ((await submit(s, tx)).got.status !== "SUCCESS") throw new Error("Could not add the TEUR trustline.");
  });
}

export const drip = (keypair) => invoke(config.practice.faucet, "drip", { to: keypair.publicKey() }, keypair);

/** An account with XLM for fees, a TEUR trustline and, if asked, 1,000 TEUR. */
export async function newAccount({ money = false } = {}) {
  const keypair = Keypair.random();
  await friendbot(keypair);
  await trust(keypair);
  if (money) await drip(keypair);
  return keypair;
}

export const balance = (address, kind = "practice") => read(tokenId(kind), "balance", { id: address });

// ---- tills and claims ----

export async function leaves(id) {
  const count = Number(await read(id, "tills"));
  const all = [];
  // shortcut: one simulation per till; read the ledger entries in batches once the list grows.
  for (let from = 0; from < count; from += 10) {
    const some = Array.from({ length: Math.min(10, count - from) }, (_, i) => read(id, "leaf", { index: from + i }));
    all.push(...(await Promise.all(some)));
  }
  return all;
}

/** Adds the till to the public list unless it is there already. */
export async function ensureTill(id, issuer, certificate, keypair) {
  try {
    await invoke(id, "add_till", { issuer, certificate }, keypair);
  } catch (error) {
    if (error.code === 3) return;
    // Someone else may have added it between our simulation and our transaction.
    const listed = await build(id, "add_till", { issuer, certificate }, keypair).then(() => false, (e) => e.code === 3);
    if (!listed) throw error;
  }
}

/** Makes the proof on this device and returns the arguments of `claim`. */
export async function proveClaim({ id, pot, who, qr, certificate, issuer }) {
  const { prove } = await import("./prover/index.js");
  const [[from, to], whoBytes, list, { terms }] = await Promise.all([
    read(id, "window", { pot }),
    read(id, "who", { pot, who }),
    leaves(id),
    read(id, "pot", { pot }),
  ]);
  const time = BigInt(parseReceipt(qr).time.replace(/\D/g, ""));
  if (time < from || time > to) throw new Error(PLAIN[10]);
  return proofArgs(pot, who, await prove({ qr, certificate, issuer, leaves: list, company: terms.company_key, who: whoBytes, from, to }), from, to);
}

export const proofArgs = (pot, who, out, from, to) => ({
  pot,
  who,
  receipt: { cents: out.cents, from, to, root: out.root, used: out.used, sender: out.sender, copy: out.copy },
  proof: out.proof,
});

export async function claims(id, pot) {
  const count = Number(await read(id, "claims", { pot }));
  return Promise.all(Array.from({ length: count }, async (_, number) => ({ number, ...(await read(id, "claimed", { pot, number })) })));
}

// ---- the traveller's passkey wallet ----

/** `fees` is this browser's own funded account: it pays fees and deploys the wallet. It cannot move the wallet's money. */
// shortcut: the wallet address derives from this account, so a passkey synced to another browser cannot find the
// wallet there; use a shared deployer behind a fee relayer to lift that.
export async function passkeyWallet(fees) {
  const { SmartAccountKit, IndexedDBStorage } = await import("smart-account-kit");
  return new SmartAccountKit({
    rpcUrl: config.rpc,
    networkPassphrase: network(),
    accountWasmHash: config.passkey.accountWasmHash,
    webauthnVerifierAddress: config.passkey.webauthnVerifier,
    deployerSecret: fees.secret(), // never the kit's shared default deployer
    storage: new IndexedDBStorage(),
    sessionExpiryMs: 90 * 86_400_000, // longer than the longest trip
    rpName: "TillSeal",
  });
}

/** Turns the kit's `{ success: false }` into an error. A hash with a time-out means: do not send again. */
export function walletResult(result, id, isToken = false) {
  if (result.success) return result.hash;
  const text = result.error?.message ?? String(result.error);
  const found = simulationError(text, id);
  if (isToken) found.other ??= id; // the token's error numbers are not the trip contract's
  const unconfirmed = /timed out/i.test(text) && Boolean(result.hash);
  const error = unconfirmed ? new Error("Sent, but not confirmed yet. Look at the transaction before trying again.")
    : /failed on-chain/i.test(text) ? new Error("The network ran the transaction and it failed. Nothing moved. You can press the button again.")
    : found.code === undefined ? new Error(text) : new Refused(found, result.hash);
  throw Object.assign(error, { hash: result.hash, unconfirmed });
}

export function claimWithPasskey(wallet, id, args, fees) {
  return inTurn(fees.publicKey(), async () => walletResult(await wallet.signAndSubmit(await build(id, "claim", args, fees)), id));
}

export function transfer(wallet, token, recipient, amount, fees) {
  return inTurn(fees.publicKey(), async () => walletResult(await wallet.transfer(token, recipient, amount), token, true));
}
