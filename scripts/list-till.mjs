// node scripts/list-till.mjs <certificate> <issuer number> <1 meals | 2 groceries>
// Marks a real till as selling food on the official copy, so that its receipts count. Needs the operator key that
// deploy.mjs kept: TILLSEAL_OPERATOR=$(cat ~/.config/tillseal/operator-G….secret). Test network only.
import { readFileSync } from "node:fs";
import { createServer } from "vite";

const [file, issuer, kind] = process.argv.slice(2);
if (!process.env.TILLSEAL_OPERATOR || !file || !/^\d+$/.test(issuer ?? "") || !/^[12]$/.test(kind ?? "")) {
  console.error("usage: TILLSEAL_OPERATOR=S… node scripts/list-till.mjs <certificate> <issuer number> <1 meals | 2 groceries>");
  process.exit(1);
}
const vite = await createServer({ root: new URL("../web", import.meta.url).pathname, configFile: false, logLevel: "error",
  server: { middlewareMode: true, ws: false, watch: null }, appType: "custom", optimizeDeps: { noDiscovery: true } });
const chain = await vite.ssrLoadModule("/src/chain.js");
const operator = chain.Keypair.fromSecret(process.env.TILLSEAL_OPERATOR.trim());
if (!(await chain.exists(operator))) await chain.friendbot(operator);
const bytes = readFileSync(file), text = bytes.toString("latin1");
const certificate = text.includes("-----BEGIN") ? Buffer.from(text.replace(/-----[^-]+-----|\s/g, ""), "base64") : bytes;
await chain.ensureTill(chain.contractId("official"), Number(issuer), certificate, Number(kind), operator);
console.log("listed");
await vite.close();
