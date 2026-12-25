// The traveller: passkey wallet, join with the link, prove a receipt, claim, send money on.
import jsQR from "jsqr";
import * as chain from "./chain.js";
import { base64Bytes, parseReceipt, practiceReceipt, practiceTill, practiceTills } from "./receipt.js";
import { $, day, el, money, onPress, ready, short, showError, toCents, txLink, when } from "./ui.js";

const { Keypair, StrKey } = chain;

// Everything after # stays in the browser; the invite secret is never sent to a server.
const params = new URLSearchParams(location.hash.slice(1));
const kind = params.get("c") === "official" ? "official" : "practice";
const pot = Number(params.get("pot") ?? NaN);

let id, fees, wallet, invite, trip, proven, unlisted;

function feeAccount() {
  const stored = localStorage.getItem("tillseal.fees");
  if (stored) return Keypair.fromSecret(stored);
  const keypair = Keypair.random();
  localStorage.setItem("tillseal.fees", keypair.secret());
  return keypair;
}

async function start() {
  id = chain.config[kind]?.tillseal;
  try {
    invite = Keypair.fromSecret(params.get("k"));
  } catch {
    invite = null;
  }
  if (!invite || !id || !Number.isInteger(pot) || pot < 0) {
    throw new Error("Open this page with the whole link your company gave you.");
  }
  $("#kind").textContent = kind === "practice" ? "Practice receipts from test tills." : "Real Austrian receipts, paid in test money.";
  fees = feeAccount();
  trip = await chain.read(id, "pot", { pot });
  if (!(await chain.exists(fees))) await chain.friendbot(fees);
  wallet = await chain.passkeyWallet(fees);
  $("#sign").hidden = false;
  if (await wallet.connectWallet().catch(() => null)) await signedIn();
}

// ---- sign in ----

async function signedIn() {
  $("#who").replaceChildren(el("p", { className: "good" }, "Signed in. Wallet: ", el("code", {}, wallet.contractId)));
  $("#create").hidden = $("#signin").hidden = true;
  $("#join-section").hidden = $("#send-section").hidden = false;
  await showTrip();
}

onPress($("#create"), $("#sign-out"), async (box) => {
  const made = await wallet.createWallet("TillSeal", `Traveller ${new Date().toLocaleDateString("en-GB")}`, { autoSubmit: true });
  chain.walletResult(made.submitResult, id);
  box.replaceChildren();
  await signedIn();
});

onPress($("#signin"), $("#sign-out"), async (box) => {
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
  box.replaceChildren();
  await signedIn();
});

// ---- the trip ----

const joinedFlag = () => `tillseal.joined.${id}.${pot}.${wallet.contractId}`;

async function showTrip() {
  const who = wallet.contractId;
  const [share, balance] = await Promise.all([chain.read(id, "share", { pot, who }), chain.balance(who, kind)]);
  const joined = share > 0n || localStorage.getItem(joinedFlag()) !== null;
  const t = trip.terms;
  $("#trip").replaceChildren(
    el("p", {}, `Company ${short(trip.company)}, ${day(t.first)} to ${day(t.last)}. Claims are taken until ${when(trip.closes)}.`),
    el("p", {}, joined ? `You may still claim ${money(share)}. ` : "", `In your wallet: ${money(balance)}.`),
  );
  $("#join").hidden = joined;
  $("#receipt").hidden = $("#mine").hidden = !joined;
  $("#practice").hidden = kind !== "practice" || !practiceTills.length;
  $("#limit").textContent = `Up to ${money(t.per_receipt)} is paid at once. More waits for the company, and if it has not answered in 7 days the money can be returned to the pot.`;
  if (joined) await showClaims();
}

onPress($("#join"), $("#join-out"), async (box) => {
  const who = wallet.contractId;
  const message = await chain.read(id, "invitation", { pot, who });
  const { hash } = await chain.invoke(id, "join", { pot, who, invite: invite.rawPublicKey(), signature: invite.sign(message) }, fees);
  localStorage.setItem(joinedFlag(), "1");
  box.replaceChildren(el("p", { className: "good" }, "Joined. ", txLink(hash)));
  await showTrip();
});

// ---- the receipt ----

function forget() {
  proven = unlisted = undefined;
  $("#list-till").hidden = true;
  $("#claim").disabled = true;
  $("#prove-out").replaceChildren();
}

/** Another receipt may be from another till, so an uploaded certificate goes too. */
function changed() {
  forget();
  $("#certificate").value = "";
  $("#certificate-label").hidden = true;
}
$("#qr").addEventListener("input", changed);

function setReceipt(qr) {
  $("#qr").value = qr;
  changed();
}

let camera;
function stopCamera() {
  camera?.getTracks().forEach((track) => track.stop());
  camera = undefined;
  $("#video").hidden = true;
  $("#scan").textContent = "Scan with the camera";
}

$("#scan").addEventListener("click", async () => {
  if (camera) return stopCamera();
  const video = $("#video");
  try {
    camera = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1920 } } });
    video.srcObject = camera;
    video.hidden = false;
    $("#scan").textContent = "Stop the camera";
    await video.play();
  } catch (error) {
    stopCamera();
    return showError($("#prove-out"), new Error(`The camera is not available (${error.name}). Paste the text instead.`));
  }
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const look = () => {
    if (!camera) return;
    if (video.videoWidth) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      context.drawImage(video, 0, 0);
      const found = jsQR(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
      if (found?.data.startsWith("_R1-")) {
        setReceipt(found.data);
        return stopCamera();
      }
    }
    setTimeout(look, 150);
  };
  look();
});

onPress($("#ring"), $("#prove-out"), async (box) => {
  const cents = toCents($("#amount").value);
  if (!cents) throw new Error("Enter an amount such as 12.50.");
  const till = practiceTills[Math.floor(Math.random() * practiceTills.length)];
  setReceipt(await practiceReceipt(till, cents));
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

onPress($("#prove"), $("#prove-out"), async (box, status) => {
  forget();
  box.replaceChildren(status);
  const qr = $("#qr").value.trim();
  const receipt = parseReceipt(qr);
  if (receipt.void) throw new Error("This is a cancellation or training receipt. Nobody paid it.");
  if (receipt.cents <= 0n) throw new Error("There is nothing to pay back on this receipt.");
  const certificate = await certificateFor(receipt);
  let args;
  try {
    args = await chain.proveClaim({ id, pot, who: wallet.contractId, qr, certificate, issuer: receipt.issuer });
  } catch (error) {
    if (/not on the list/.test(error.message)) unlisted = { issuer: receipt.issuer, certificate };
    $("#list-till").hidden = !unlisted;
    throw error;
  }
  if ($("#qr").value.trim() !== qr) return; // changed while proving
  proven = args;
  const listed = Number(await chain.read(id, "tills"));
  const amount = chain.unitsFromCents(args.receipt.cents);
  box.replaceChildren(el("p", { className: "good" },
    `Proof ready for ${money(amount)}. `,
    amount > trip.terms.per_receipt ? "This is over the limit: it will wait for the company." : "This is within the limit: it is paid at once.",
    listed === 1
      ? " Only one till is listed, so the public record will show which shop this was."
      : ` The public record will show that the shop is one of the ${listed} tills listed so far.`,
    listed > 1 && listed < 10 ? " That is very few: someone could work out which." : "",
  ));
  $("#claim").disabled = false;
}, () => [$("#prove"), $("#ring")]);

// Listed by a new account that does nothing else, so the public record does not tie this shop to the wallet.
onPress($("#list-it"), $("#prove-out"), async (box) => {
  const till = unlisted;
  if (!till) return;
  const stranger = Keypair.random();
  await chain.friendbot(stranger);
  await chain.ensureTill(id, till.issuer, till.certificate, stranger);
  $("#list-till").hidden = true;
  box.replaceChildren(el("p", { className: "good" }, "Listed. Press “Make the proof” again. The shop is hidden only among the tills listed when the proof is made, so the more are listed by then, the better."));
});

onPress($("#claim"), $("#claim-out"), async (box) => {
  const args = proven;
  if (!args) throw new Error("Make the proof first.");
  proven = undefined; // one proof, one claim
  let hash;
  try {
    hash = await chain.claimWithPasskey(wallet, id, args, fees);
  } catch (error) {
    if (!error.unconfirmed) proven = args; // it did not go through, so the button may be pressed again
    throw error;
  }
  const tx = await chain.transaction(hash);
  const claim = await chain.read(id, "claimed", { pot, number: tx.returnValue.value });
  box.replaceChildren(
    el("p", { className: "good" }, claim.state === 0 ? `Paid: ${money(claim.amount)}.` : `${money(claim.amount)} is waiting for the company until ${when(claim.until)}.`),
    el("p", {}, txLink(hash)),
  );
  await showTrip();
}, () => [$("#claim"), $("#prove")], () => ($("#claim").disabled = !proven));

// ---- claims and money ----

const STATES = ["Paid", "Waiting for the company", "Returned to the pot"];

async function showClaims() {
  const mine = (await chain.claims(id, pot)).filter((c) => c.who === wallet.contractId);
  $("#claims").replaceChildren(mine.length
    ? el("ul", {}, ...mine.reverse().map((c) => {
      const overdue = c.state === 1 && Date.now() / 1000 >= Number(c.until);
      const box = el("div", { ariaLive: "polite" });
      let button;
      if (overdue) {
        button = el("button", { type: "button" }, "Return to the pot");
        onPress(button, box, async () => {
          await chain.invoke(id, "expire", { pot, number: c.number }, fees);
          await showTrip();
        });
      }
      return el("li", {},
        `${money(c.amount)} — ${overdue ? "Not answered in 7 days" : STATES[c.state]}`,
        c.state === 1 && !overdue ? ` (until ${when(c.until)})` : "",
        button, box);
    }))
    : el("p", { className: "muted" }, "None yet."));
}

onPress($("#refresh"), $("#mine-out"), showTrip);

onPress($("#send"), $("#send-out"), async (box) => {
  const to = $("#to").value.trim();
  const cents = toCents($("#send-amount").value);
  if (!StrKey.isValidEd25519PublicKey(to) && !StrKey.isValidContract(to)) throw new Error("That is not a G… or C… address.");
  if (!cents) throw new Error("Enter an amount such as 12.50.");
  const hash = await chain.transfer(wallet, chain.tokenId(kind), to, Number(cents) / 100, fees);
  box.replaceChildren(el("p", { className: "good" }, "Sent. ", txLink(hash)));
  await showTrip();
});

addEventListener("hashchange", () => location.reload());
if (ready()) start().catch((error) => showError($("#page-error"), error));
