// node scripts/verify.mjs
// Checks docs/testnet-run.json against Stellar: each transaction called the TillSeal contract, and was accepted or refused as
// recorded. Reads the public testnet server only; needs no packages, wallet or keys.
import { readFileSync } from "node:fs";

const { contracts, steps } = JSON.parse(readFileSync(new URL("../docs/testnet-run.json", import.meta.url), "utf8"));

/** A C… address as Horizon shows it among a call's parameters: base64 XDR of a contract address value. */
function asParameter(address) {
  const bits = [...address].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  const bytes = bits.match(/.{8}/g).map((b) => parseInt(b, 2)).slice(1, 33); // without the version byte and the checksum
  return Buffer.from([0, 0, 0, 18, 0, 0, 0, 1, ...bytes]).toString("base64");
}
const tillseal = asParameter(contracts.practice);

async function call(hash) {
  for (let tries = 1; ; tries++) {
    const response = await fetch(`https://horizon-testnet.stellar.org/transactions/${hash}/operations`).catch(() => undefined);
    if (response?.ok) return (await response.json())._embedded.records[0];
    if (response?.status === 404) throw new Error("not on testnet (it is reset now and then)");
    if (tries === 4) throw new Error(`no answer from Horizon${response ? ` (${response.status})` : ""}`);
    await new Promise((done) => setTimeout(done, 1000 * tries));
  }
}

let wrong = 0;
const sent = steps.filter((step) => step.transaction);
for (const { what, transaction } of sent) {
  const refused = what.startsWith("refused: ");
  const problem = await call(transaction.split("/").at(-1)).then((operation) => {
    if (operation.parameters?.[0]?.value !== tillseal) return "did not call the TillSeal contract";
    if (operation.transaction_successful === refused) return refused ? "was accepted" : "was refused";
  }, (error) => error.message);
  if (problem) wrong++;
  console.log(`${problem ? "WRONG" : "ok   "} ${what}${problem ? `: ${problem}` : ""}\n      ${transaction}`);
}
console.log(wrong ? `\n${wrong} of ${sent.length} are not as recorded.` : `\nAll ${sent.length} transactions on Stellar testnet are as recorded.`);
process.exitCode = wrong ? 1 : 0;
