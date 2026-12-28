// Every call to the network.
import { Address, Asset, BASE_FEE, Keypair, Operation, StrKey, TransactionBuilder, contract, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { config } from "./config.js";
import { hex } from "./prover/receipt.js";
import { parseReceipt, weekday } from "./receipt.js";

export { config, Keypair, StrKey };

/** TEUR, like every classic Stellar asset, has 7 decimals. */
export const TEUR = 10_000_000n;
export const unitsFromCents = (cents) => cents * (TEUR / 100n);

export const PLAIN = {
  1: "This is not a till certificate.",
  2: "The certificate was not signed by a certificate issuer this contract trusts.",
  3: "This till is already on the list.",
  4: "A list is full.",
  5: "These terms are not allowed.",
  6: "There is no pot with this number.",
  7: "This pot is closed to new lunches.",
  8: "This link is not valid for this pot, or it was already used.",
  9: "This person already has a card in this pot.",
  10: "The receipt is too old or outside the dates: only today and the two days before count.",
  11: "The proof was made against a till list this contract never had.",
  12: "A number in the claim is out of range.",
  13: "This receipt was already used.",
  14: "This person already had lunch money for that day.",
  15: "The pot does not have that much money.",
  16: "The proof does not fit the claim.",
  17: "This card was already spent: refresh it and try again.",
  18: "The proof was made against a card list this pot never had.",
  19: "Too early: the pot has not closed yet.",
  20: "The company pays no lunch money on that day.",
  21: "A till sells either meals (1) or groceries (2).",
  22: "That is not an amount that can be added.",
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
  let at;
  for (let tries = 1; !at; tries++) {
    try {
      at = await (args ? c[fn](args, options) : c[fn](options));
    } catch (error) {
      // The public server says this when many ask at once; a simulation changes nothing, so asking again is safe.
      if (tries === 6 || !/queue full|retry later/i.test(error.message)) throw error;
      await wait(500 * tries);
    }
  }
  if (at.simulation?.error) throw new Refused(simulationError(at.simulation.error, id));
  return at;
}

const value = (result) => (result?.unwrap ? result.unwrap() : result);
export const read = async (id, fn, args) => value((await build(id, fn, args)).result);

/** Sends a call that needs only this account's signature. `data` in the answer is its footprint. */
export function invoke(id, fn, args, keypair) {
  return inTurn(keypair.publicKey(), async () => {
    // Pot, claim and card places are counted on chain: if someone else takes ours after the simulation, the transaction
    // fails and changes nothing. A fresh simulation gets the next one, or raises the real refusal. The proof stays good.
    for (let tries = 1; ; tries++) {
      const at = await build(id, fn, args, keypair);
      const data = at.simulationData.transactionData;
      await at.sign();
      // Not the SDK's signAndSend: it looks for the result ever more slowly, this looks once a second.
      const { hash, got } = await submit(server(), at.signed);
      if (got.status === "SUCCESS") return { hash, data, value: value(at.options.parseResultXdr(got.returnValue)) };
      // Only a confirmed failure is sent again: an unconfirmed one may still go through.
      if (got.status !== "FAILED" || tries === 5) throw Object.assign(new Error("The transaction failed or is not confirmed yet."), { hash });
    }
  });
}

/** The ledger footprint and resource fee of an honest call that would pass now. */
export async function footprint(id, fn, args, keypair) {
  return (await build(id, fn, args, keypair)).simulationData.transactionData;
}

/** A footprint with some 32-byte codes in its keys replaced: [from, to] pairs. No entry may be in it twice. */
export function patchFootprint(data, pairs) {
  const swapped = pairs.map((pair) => pair.map((code) => hex(code).slice(2)))
    .reduce((text, [from, to]) => (text.includes(to) ? text : text.replaceAll(from, to)), data.toXdr("hex"));
  return xdr.SorobanTransactionData.fromXdr(swapped, "hex");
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

export const exists = (keypair) => server().getAccount(keypair.publicKey()).then(() => true, () => false);

/** Funds a new account and returns once the RPC server knows it, which can be a few seconds after friendbot answers. */
export async function friendbot(keypair) {
  let status = "nothing";
  for (let tries = 1; tries <= 4; tries++) {
    // Asking again is safe: an account is only funded once, and a lost answer may still have funded it.
    const response = await fetch(`${config.friendbot}?addr=${keypair.publicKey()}`).catch(() => undefined);
    status = response?.status ?? status;
    for (let looks = 0; looks < (response?.ok ? 10 : 1); looks++) {
      if (await exists(keypair)) return;
      await wait(1000);
    }
  }
  throw new Error(`Friendbot, which hands out test XLM, answered ${status}. Try again in a moment.`);
}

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

/** A new account with fee money and nothing else: what sends a lunch or a card, so that nothing links two of them. */
export async function sender() {
  const keypair = Keypair.random();
  await friendbot(keypair);
  return keypair;
}

export const balance = (address, kind = "practice") => read(tokenId(kind), "balance", { id: address });

// ---- the lists ----

/** `count` entries stored as `name(...first, index)`, read from the ledger itself, 100 to a request. */
async function list(id, name, first, count) {
  const u32 = (n) => xdr.ScVal.scvU32(n);
  const keys = Array.from({ length: count }, (_, i) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: scContract(id),
    key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name), ...first.map(u32), u32(i)]),
    durability: xdr.ContractDataDurability.persistent,
  })));
  const parts = Array.from({ length: Math.ceil(count / 100) }, (_, i) => keys.slice(100 * i, 100 * (i + 1)));
  const found = new Map();
  for (const { entries } of await Promise.all(parts.map((part) => server().getLedgerEntries(...part)))) {
    for (const e of entries) {
      const { key, val } = e.val.contractData;
      found.set(scValToNative(key).at(-1), scValToNative(val));
    }
  }
  if (found.size !== count) throw new Error(`could read only ${found.size} of ${count} list entries`);
  return Array.from({ length: count }, (_, i) => found.get(i));
}

export const tillLeaves = async (id) => list(id, "Leaf", [], Number(await read(id, "tills")));
export const cardLeaves = async (id, pot) => list(id, "Card", [pot], Number(await read(id, "cards", { pot })));

/** Lists the till as selling meals (1) or groceries (2), unless it is listed already. `operator` must sign. */
export async function ensureTill(id, issuer, certificate, kind, operator) {
  try {
    await invoke(id, "add_till", { issuer, certificate, kind }, operator);
  } catch (error) {
    if (error.code !== 3) throw error;
  }
}

// ---- the worker's card ----
// `kit` is a proving session from prover/index.js; `worker` is the secret that never leaves the device.

/** What the inviter signs to let a link into a pot: `(invite) => message`, after one question to the network. */
async function admissions(id, pot) {
  const message = await read(id, "admission", { pot, invite: new Uint8Array(32) });
  return (invite) => Uint8Array.from([...message.subarray(0, -32), ...invite.rawPublicKey()]);
}

/** Signs any number of links of one pot: `(invite) => pass`. */
export async function passes(id, pot, inviter) {
  const message = await admissions(id, pot);
  return (invite) => inviter.sign(message(invite));
}

/** Takes up a link, its secret key and its pass: gives the worker an empty card. A new account sends it. */
export async function joinPot({ kit, id, pot, worker, invite, pass }) {
  const { owner, salt } = await kit.joining(worker);
  const [{ terms }, admission, message] = await Promise.all([
    read(id, "pot", { pot }), admissions(id, pot), read(id, "invitation", { pot, owner, salt }),
  ]);
  // The contract would refuse it too, but can only say that some signature is wrong.
  if (!Keypair.fromPublicKey(StrKey.encodeEd25519PublicKey(terms.inviter)).verify(admission(invite), pass)) throw new Refused({ code: 8 });
  const from = await sender();
  const args = { pot, invite: invite.rawPublicKey(), pass, signature: invite.sign(message), owner, salt };
  return invoke(id, "join", args, from);
}

/**
 * A company with 1,000 TEUR, its pot, and a card for each worker, in one transaction. Everything is prepared while
 * `funded` brings the company its first XLM.
 */
export async function practicePot({ kit, id, company, funded, terms: wanted, workers }) {
  const { batch, token, faucet } = config.practice;
  const by = company.publicKey();
  const cards = await Promise.all(workers.map((worker) => kit.joining(worker)));
  const inviter = Keypair.random(), invites = workers.map(() => Keypair.random());
  const terms = { ...wanted, inviter: inviter.rawPublicKey() };
  for (let tries = 1; ; tries++) {
    // The links sign the pot's number before the pot exists. If someone else's pot takes the number first, nothing in
    // this transaction happens, and the next number is tried.
    const pot = await nextPot(id);
    const pass = await passes(id, pot, inviter);
    const joins = await Promise.all(cards.map(async ({ owner, salt }, i) => {
      const signature = invites[i].sign(await read(id, "invitation", { pot, owner, salt }));
      return [id, "join", { pot, invite: invites[i].rawPublicKey(), pass: pass(invites[i]), signature, owner, salt }];
    }));
    // By hand: the SDK's own description of a token does not know `trust` yet.
    const trustline = [token, "trust", [new Address(by).toScVal()]];
    const calls = [trustline, ...await Promise.all([[faucet, "drip", { to: by }], [id, "open", { company: by, terms }], ...joins]
      .map(async ([contract, fn, args]) => [contract, fn, (await client(contract)).spec.funcArgsToScVals(fn, args)]))];
    await Promise.all([funded, client(batch)]);
    try {
      return { pot, hash: (await invoke(batch, "run", { by, calls }, company)).hash };
    } catch (error) {
      if (tries === 10 || (await nextPot(id)) === pot) throw error;
    }
  }
}

/** The number the next pot will get. */
async function nextPot(id) {
  const entry = await server().getContractData(id, xdr.ScVal.scvLedgerKeyContractInstance());
  const pots = entry.val.contractData.val.instance.storage.find(({ key }) => scValToNative(key)[0] === "Pots");
  return pots ? scValToNative(pots.val) : 0;
}

/** The card as it is now: how often it was used, this year's total and what is on it. */
// shortcut: one network read per earlier use of the card; keep the last known place once a year of lunches is slow.
export const cardState = ({ kit, id, pot, worker }) => kit.state(worker, (code) => read(id, "spent", { pot, code }));

/** Makes a lunch proof on this device and returns the arguments of `claim`. */
export async function proveLunch({ kit, id, pot, worker, qr, certificate, issuer, card }) {
  const [[from, to], { terms }, scope, tills, cards, state] = await Promise.all([
    read(id, "window", { pot }),
    read(id, "pot", { pot }),
    read(id, "scope", { pot }),
    tillLeaves(id),
    cardLeaves(id, pot),
    card ?? cardState({ kit, id, pot, worker }),
  ]);
  const day = Number(parseReceipt(qr).time.slice(0, 10).replaceAll("-", ""));
  if (day < from || day > to) throw new Error(PLAIN[10]);
  if (!((terms.weekdays >> weekday(day)) & 1) || terms.days_off.includes(day)) throw new Error(PLAIN[20]);
  const out = await kit.lunch({
    worker, card: state, qr, certificate, issuer, tills, cards, adviser: terms.adviser_key, scope,
    meal: terms.meal, grocery: terms.grocery,
  });
  return lunchArgs(pot, out);
}

export const lunchArgs = (pot, out) => ({
  pot,
  lunch: {
    cents: out.amount,
    day: Number(out.day),
    till_root: out.tillRoot,
    used: out.used,
    sender: out.sender,
    copy: out.copy,
    card_root: out.cardRoot,
    spent: out.spent,
    card: out.newCard,
    day_code: out.dayCode,
  },
  proof: out.proof,
});

/** Makes the proof for a cash-out of `cents` to `to`, or with `report` for telling payroll the year's total. */
export async function proveSpend({ kit, id, pot, worker, to, cents = 0n, report = false }) {
  const [payee, scope, cards, card] = await Promise.all([
    read(id, "payee", { pot, to }), read(id, "scope", { pot }), cardLeaves(id, pot), cardState({ kit, id, pot, worker }),
  ]);
  const out = await kit.spend({ worker, card, cards, amount: cents, to: payee, scope, report });
  const change = { cents, card_root: out.cardRoot, spent: out.spent, card: out.newCard, owner: out.owner, total: out.total };
  return { pot, to, change, proof: out.proof };
}

export async function claims(id, pot) {
  return list(id, "Claim", [pot], Number(await read(id, "claims", { pot })));
}

// ---- the worker's passkey wallet, where a cash-out can go ----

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
    sessionExpiryMs: 90 * 86_400_000,
    rpName: "TillSeal",
  });
}

/** Turns the kit's `{ success: false }` into an error. A hash with a time-out means: do not send again. */
export function walletResult(result, id, isToken = false) {
  if (result.success) return result.hash;
  const text = result.error?.message ?? String(result.error);
  const found = simulationError(text, id);
  if (isToken) found.other ??= id; // the token's error numbers are not the lunch contract's
  const unconfirmed = /timed out/i.test(text) && Boolean(result.hash);
  const error = unconfirmed ? new Error("Sent, but not confirmed yet. Look at the transaction before trying again.")
    : /failed on-chain/i.test(text) ? new Error("The network ran the transaction and it failed. Nothing moved. You can press the button again.")
    : found.code === undefined ? new Error(text) : new Refused(found, result.hash);
  throw Object.assign(error, { hash: result.hash, unconfirmed });
}

export function transfer(wallet, token, recipient, amount, fees) {
  return inTurn(fees.publicKey(), async () => walletResult(await wallet.transfer(token, recipient, amount), token, true));
}
