// The worker: take up a link, turn receipts into lunch money, cash out, tell payroll the total.
import jsQR from "jsqr";
import * as chain from "./chain.js";
import { lunchCard, picture, receiptPaper } from "./pictures.js";
import { base64Bytes, parseReceipt, practiceReceipt, practiceTill, practiceTills } from "./receipt.js";
import { $, day, el, hex, money, onPress, ready, showError, toCents, txLink, when } from "./ui.js";

const { Keypair, StrKey } = chain;

// Everything after # stays in the browser; the invite secret is never sent to a server.
const params = new URLSearchParams(location.hash.slice(1));
const kind = params.get("c") === "official" ? "official" : "practice";
const pot = Number(params.get("pot") ?? NaN);

let id, invite, pass, kit, worker, info, state, joined, wallet;

const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const slot = () => `tillseal.card.${id}.${pot}`;
const cents = (n) => money(chain.unitsFromCents(n));
/** The buttons that change the card wait for each other. */
const cardButtons = () => [$("#join"), $("#claim"), $("#cash"), $("#report"), $("#refresh")];

async function start() {
  id = chain.config[kind]?.tillseal;
  try {
    invite = Keypair.fromSecret(params.get("k"));
  } catch {
    invite = null;
  }
  if (!id || !Number.isInteger(pot) || pot < 0) {
    $("#no-link").hidden = false;
    return;
  }
  // Another contract's pot with the same number is another company's.
  if (params.get("t") !== id) throw new Error("This link is for an earlier version of TillSeal. Ask your company for a new one.");
  if (/^[0-9a-f]{128}$/.test(params.get("p"))) pass = Uint8Array.from(params.get("p").match(/../g), (h) => parseInt(h, 16));
  $("#kind").textContent = kind === "practice" ? "Practice receipts from test tills." : "Real Austrian receipts, paid in test money.";
  const { randomSecret, session } = await import("./prover/index.js");
  worker = localStorage.getItem(slot());
  if (!worker) localStorage.setItem(slot(), (worker = randomSecret()));
  kit = await session();
  await show();
}

async function show() {
  const [found, cards, now] = await Promise.all([
    chain.read(id, "pot", { pot }), chain.cardLeaves(id, pot), chain.cardState({ kit, id, pot, worker }),
  ]);
  [info, state] = [found, now];
  joined = cards.some((c) => hex(c) === hex(state.card));
  const t = info.terms;
  for (const section of ["#card-section", "#about-section", "#backup-section"]) $(section).hidden = false;
  $("#backup").value = worker;
  $("#pot").replaceChildren(
    el("p", {}, `${day(t.first)} to ${day(t.last)}: up to ${cents(t.meal)} a day at a restaurant, ${cents(t.grocery)} at a grocery shop, on ${WEEK.filter((_, i) => (t.weekdays >> i) & 1).join(", ")}. Lunches are taken until ${when(info.closes)}.`),
    el("p", {}, `${info.joined === 1 ? "1 person holds" : `${info.joined} people hold`} a card here. Your lunches hide among them.`,
      info.joined < 5 ? " That is few: a day and an amount may point to you." : ""),
  );
  $("#join").hidden = joined || !invite || !pass;
  $("#balance").replaceChildren(joined
    ? lunchCard("On your card", state.balance, state.balance, `Lunch money this year: ${cents(state.total)}`)
    : el("p", { className: "muted" }, invite ? "You have no card here yet." : "No card here. Open your company's link, or restore your backup code."));
  for (const section of ["#receipt", "#cash-section", "#report-section"]) $(section).hidden = !joined;
  $("#practice").hidden = kind !== "practice" || !practiceTills.length;
  if (joined) $("#number").value = hex((await kit.joining(worker)).owner);
}

onPress($("#join"), $("#join-out"), async (box) => {
  const { hash } = await chain.joinPot({ kit, id, pot, worker, invite, pass });
  box.replaceChildren(el("p", { className: "good" }, "You have a card. ", txLink(hash)));
  await show();
}, cardButtons);

onPress($("#refresh"), $("#join-out"), async (box) => {
  await show();
  box.replaceChildren();
}, cardButtons);

// A code replaces the one in this browser, so it must never lose a card: only a code with a card here is taken, and
// only by a browser that has none.
onPress($("#use-backup"), $("#backup-out"), async () => {
  const code = $("#restore").value.trim();
  if (!/^0x[0-9a-f]{64}$/.test(code)) throw new Error("A backup code is 0x and 64 characters.");
  if (joined) throw new Error("This browser already has a card in this pot, so nothing was changed.");
  const [cards, restored] = await Promise.all([chain.cardLeaves(id, pot), chain.cardState({ kit, id, pot, worker: code })]);
  if (!cards.some((c) => hex(c) === hex(restored.card))) throw new Error("This code has no card in this pot. Nothing was changed.");
  localStorage.setItem(slot(), code);
  location.reload();
}, cardButtons);

// ---- the receipt ----

function setReceipt(qr) {
  $("#qr").value = qr;
  changed();
}
/** Another receipt may be from another till, so an uploaded certificate goes too. */
function changed() {
  let paper = "";
  try {
    paper = receiptPaper(parseReceipt($("#qr").value.trim()));
  } catch {} // half-typed text shows nothing; pressing the button says what is wrong
  $("#summary").replaceChildren(paper);
  $("#certificate").value = "";
  $("#certificate-label").hidden = true;
  $("#claim-out").replaceChildren();
}
$("#qr").addEventListener("input", changed);

let camera;
function stopCamera() {
  camera?.getTracks().forEach((track) => track.stop());
  camera = undefined;
  $("#video").hidden = true;
  $("#scan").textContent = "Scan receipt";
}

$("#scan").addEventListener("click", async () => {
  if (camera) {
    $("#claim-out").replaceChildren();
    return stopCamera();
  }
  const video = $("#video");
  try {
    camera = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1920 } } });
    video.srcObject = camera;
    video.hidden = false;
    $("#scan").textContent = "Stop the camera";
    await video.play();
  } catch (error) {
    stopCamera();
    return showError($("#claim-out"), new Error(`The camera is not available (${error.name}). Paste the text instead.`));
  }
  $("#claim-out").replaceChildren(el("p", { className: "muted" }, "Looking for the receipt's code. Hold it steady, filling about half the picture."));
  // The device's own reader first. jsQR for devices without one: it misses codes photographed off a screen unless they
  // are blurred or shrunk a little, so each look tries the next mix. (Safari ignores the blur; the sizes still apply.)
  const native = window.BarcodeDetector && new window.BarcodeDetector({ formats: ["qr_code"] });
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const mine = camera;
  const look = async (turn) => {
    if (camera !== mine) return;
    if (video.videoWidth) {
      const codes = native ? await native.detect(video).catch(() => []) : [];
      let text = codes.find((c) => c.rawValue.startsWith("_R1-"))?.rawValue;
      if (!text) {
        const [size, blur] = [[1, 2], [0.5, 1], [0.75, 2], [0.33, 1], [0.2, 0]][turn % 5];
        canvas.width = Math.round(video.videoWidth * size);
        canvas.height = Math.round(video.videoHeight * size);
        context.filter = `blur(${blur}px)`;
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        text = jsQR(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)?.data;
      }
      if (camera !== mine) return;
      if (text?.startsWith("_R1-")) {
        setReceipt(text);
        $("#claim-out").replaceChildren(el("p", { className: "good" }, "Receipt read. Now press Get lunch money."));
        return stopCamera();
      }
    }
    setTimeout(look, 150, turn + 1);
  };
  look(0);
});

onPress($("#ring"), $("#claim-out"), async (box) => {
  const amount = toCents($("#amount").value);
  if (!amount) throw new Error("Enter an amount such as 12.50.");
  const tills = practiceTills.filter((t) => t.kind === Number($("#shop").value));
  setReceipt(await practiceReceipt(tills[Math.floor(Math.random() * tills.length)], amount));
  box.replaceChildren(el("p", { className: "muted" }, "A practice receipt, signed by a test till. No purchase happened."));
});

async function certificateFor(receipt) {
  const till = kind === "practice" && practiceTill(receipt.serial);
  if (till) return base64Bytes(till.certificate);
  const file = $("#certificate").files[0];
  if (!file) {
    $("#certificate-label").hidden = false;
    throw new Error("Upload this till's certificate first, then press the button again.");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  return text.includes("-----BEGIN") ? base64Bytes(text.replace(/-----[^-]+-----|\s/g, "")) : bytes;
}

onPress($("#claim"), $("#claim-out"), async (box) => {
  const qr = $("#qr").value.trim();
  const receipt = parseReceipt(qr);
  if (receipt.void) throw new Error("This is a cancellation or training receipt. Nobody paid it.");
  if (receipt.cents <= 0n) throw new Error("There is nothing paid on this receipt.");
  const certificate = await certificateFor(receipt);
  box.append(el("p", {}, "Making the proof on this device…"));
  const [args, by] = await Promise.all([chain.proveLunch({ kit, id, pot, worker, qr, certificate, issuer: receipt.issuer }), chain.sender()]);
  box.append(el("p", {}, "Sending it from a brand-new account…"));
  const { hash } = await chain.invoke(id, "claim", args, by);
  box.replaceChildren(el("p", { className: "good" }, `${cents(args.lunch.cents)} added to your card. `, txLink(hash)));
  await show();
  // The receipt tucks in behind the card. It shows what was added, so it stays true after a cash-out.
  $("#summary").replaceChildren();
  const landed = picture(receiptPaper(receipt), lunchCard("Added to your card", args.lunch.cents, 0n));
  landed.classList.add("tuck");
  box.prepend(landed);
}, cardButtons);

// ---- cash out, and the year's total ----

onPress($("#cash"), $("#cash-out"), async (box) => {
  const to = $("#to").value.trim();
  const amount = toCents($("#cash-amount").value);
  if (![StrKey.isValidEd25519PublicKey, StrKey.isValidContract, StrKey.isValidMed25519PublicKey].some((valid) => valid(to))) {
    throw new Error("That is not a G…, C… or M… address.");
  }
  if (!amount) throw new Error("Enter an amount such as 5.00.");
  const [args, by] = await Promise.all([chain.proveSpend({ kit, id, pot, worker, to, cents: amount }), chain.sender()]);
  const { hash } = await chain.invoke(id, "spend", args, by);
  box.replaceChildren(el("p", { className: "good" }, `${cents(amount)} sent. `, txLink(hash)));
  await show();
  if (wallet && to === wallet.contractId) await signedIn(); // so the wallet's figure is current
}, cardButtons);

onPress($("#report"), $("#report-out"), async (box) => {
  const [{ company }, total] = [info, state.total];
  const [args, by] = await Promise.all([chain.proveSpend({ kit, id, pot, worker, to: company, report: true }), chain.sender()]);
  const { hash } = await chain.invoke(id, "spend", args, by);
  box.replaceChildren(el("p", { className: "good" }, `Sent: ${cents(total)}. `, txLink(hash)));
  await show();
}, cardButtons);

// ---- a passkey wallet to cash out to ----

/** This browser's own funded account: it pays the wallet's fees and cannot move its money. It never touches the card. */
async function fees() {
  const stored = localStorage.getItem("tillseal.fees");
  const keypair = stored ? Keypair.fromSecret(stored) : Keypair.random();
  if (!stored) localStorage.setItem("tillseal.fees", keypair.secret());
  if (!(await chain.exists(keypair))) await chain.friendbot(keypair);
  return keypair;
}

async function signedIn() {
  const balance = await chain.balance(wallet.contractId, kind);
  $("#who").replaceChildren(el("p", { className: "good" }, "Passkey wallet: ", el("code", {}, wallet.contractId), `. In it: ${money(balance)}.`));
  $("#to").value = wallet.contractId;
  $("#create").hidden = $("#signin").hidden = true;
  $("#send-section").hidden = false;
}

let payer;

onPress($("#create"), $("#who"), async () => {
  wallet = await chain.passkeyWallet((payer = await fees()));
  const made = await wallet.createWallet("TillSeal", `Lunch card ${new Date().toLocaleDateString("en-GB")}`, { autoSubmit: true });
  chain.walletResult(made.submitResult, id);
  await signedIn();
});

onPress($("#signin"), $("#who"), async () => {
  wallet = await chain.passkeyWallet((payer = await fees()));
  // A wallet whose creation failed half way is finished with the same passkey.
  const [pending] = await wallet.credentials.getPending();
  if (pending) {
    // "pending" may also mean a deployed wallet the network failed to show once, so connect before deploying.
    const { credentialId } = pending;
    try {
      await wallet.connectWallet({ credentialId });
    } catch (error) {
      if (!/not found on-chain/.test(error.message)) throw error;
      const { submitResult } = await wallet.credentials.deploy(credentialId, { autoSubmit: true });
      chain.walletResult(submitResult, id);
      await wallet.connectWallet({ credentialId });
    }
  } else {
    await wallet.connectWallet({ prompt: true });
  }
  await signedIn();
});

onPress($("#send"), $("#send-out"), async (box) => {
  const to = $("#send-to").value.trim();
  const amount = toCents($("#send-amount").value);
  if (!StrKey.isValidEd25519PublicKey(to) && !StrKey.isValidContract(to)) throw new Error("That is not a G… or C… address.");
  if (!amount) throw new Error("Enter an amount such as 5.00.");
  const hash = await chain.transfer(wallet, chain.tokenId(kind), to, Number(amount) / 100, payer);
  box.replaceChildren(el("p", { className: "good" }, "Sent. ", txLink(hash)));
  await signedIn();
});

addEventListener("hashchange", () => location.reload());
if (ready()) start().catch((error) => showError($("#page-error"), error));
