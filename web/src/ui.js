// Page building blocks. Text always goes in as text, never as HTML.
import "./style.css";
import { config } from "./config.js";

export const $ = (selector) => document.querySelector(selector);

export function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

/** Shows one message and hides the page if web/config.json is missing or incomplete. */
export function ready() {
  const needed = [config?.network, config?.rpc, config?.friendbot, config?.practice?.tillseal, config?.practice?.token,
    config?.practice?.asset, config?.practice?.faucet, config?.practice?.batch, config?.passkey?.accountWasmHash, config?.passkey?.webauthnVerifier];
  if (needed.every(Boolean)) return true;
  $("main").replaceChildren(el("p", { className: "card bad", role: "alert" },
    "Not set up yet: web/config.json is missing or incomplete. The deploy script writes it with the contract addresses."));
  return false;
}

export const txUrl = (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const txLink = (hash, label = "See the transaction on stellar.expert") =>
  el("a", { href: txUrl(hash), target: "_blank", rel: "noreferrer" }, label);

export const short = (text) => (text.length > 16 ? `${text.slice(0, 6)}…${text.slice(-6)}` : text);
export const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** 125_000_000n -> "12.50 TEUR" */
export function money(units) {
  const sign = units < 0n ? "-" : "";
  const cents = (units < 0n ? -units : units) / 100_000n;
  return `${sign}${cents / 100n}.${String(cents % 100n).padStart(2, "0")} TEUR`;
}

/** "12,5" or "12.50" -> 1250n cents, or null. */
export function toCents(text) {
  const m = /^\s*(\d{1,9})(?:[.,](\d{1,2}))?\s*$/.exec(text);
  return m ? BigInt(m[1]) * 100n + BigInt((m[2] ?? "").padEnd(2, "0")) : null;
}

export const day = (yyyymmdd) => String(yyyymmdd).replace(/^(\d{4})(\d\d)(\d\d).*/, "$1-$2-$3");
export const when = (seconds) => new Date(Number(seconds) * 1000).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });

/** A reported total, {total, at} from the contract: final only if told once no more lunches were taken. */
export const toldText = ({ total, at }, closes) =>
  `${money(total * 100_000n)} as told on ${when(at)}${at >= closes ? ", final" : ", not final: lunches can still be added"}`;

/** A list of steps that fills in as work happens. */
export function log(list) {
  return (text) => {
    const item = el("li", {}, text);
    list.append(item);
    return {
      done(extra, hash) {
        item.className = "done";
        item.replaceChildren(extra ?? text, ...(hash ? [" ", txLink(hash, "transaction")] : []));
      },
    };
  };
}

export function showError(box, error) {
  console.error(error);
  box.replaceChildren(
    el("p", { className: "bad" }, error.message || String(error)),
    ...(error.hash ? [el("p", {}, txLink(error.hash))] : []),
  );
}

/**
 * Runs `job` when the button is pressed: buttons of the same group wait, errors appear in `box`, time is shown.
 * `settle` runs last, for a button that must stay off afterwards.
 */
export function onPress(button, box, job, group = () => [button], settle) {
  button.addEventListener("click", async () => {
    const others = group().filter((b) => !b.disabled);
    others.forEach((b) => (b.disabled = true));
    button.setAttribute("aria-busy", "true");
    const status = el("p", { className: "muted" }, "Working…");
    const started = Date.now();
    const tick = setInterval(() => (status.textContent = `Working… ${Math.round((Date.now() - started) / 1000)} s`), 1000);
    box.replaceChildren(status);
    try {
      await job(box, status);
    } catch (error) {
      showError(box, error);
    } finally {
      clearInterval(tick);
      status.remove();
      button.removeAttribute("aria-busy");
      others.forEach((b) => (b.disabled = false));
      settle?.();
    }
  });
}
