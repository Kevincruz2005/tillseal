// The pages' own reading of receipts, amounts and refusals. Vite loads them as a browser build would.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "vite";

const vite = await createServer({ root: new URL("..", import.meta.url).pathname, configFile: false, logLevel: "error",
  server: { middlewareMode: true, ws: false, watch: null }, appType: "custom", optimizeDeps: { noDiscovery: true } });
after(() => vite.close());
const load = (name) => vite.ssrLoadModule(`/src/${name}.js`);

test("reads what a receipt's code says", async () => {
  const { parseReceipt } = await load("receipt");
  const qr = "_R1-AT3_BAR-1_77_2026-12-24T13:14:15_12,50_1,00_0,00_0,00_0,00_abc=_4f_prev=_sig=";
  const r = parseReceipt(qr);
  assert.deepEqual([r.issuer, r.till, r.number, r.time, r.cents, r.serial, r.void], [3, "BAR-1", "77", "2026-12-24T13:14:15", 1350n, "4f", false]);
  assert.equal(parseReceipt(qr.replace("abc=", "U1RP")).void, true);
  for (const bad of ["", "hello", qr.slice(0, -5), qr.replace("12,50", "12.50")]) assert.throws(() => parseReceipt(bad), /not the text/);
  // a closed system's code is real, so it is not called unreadable
  assert.throws(() => parseReceipt(qr.replace("R1-AT3", "R1-AT0").replace("_4f_", "_U:ATU00000000-1_")), /closed till system/);
});

test("reads and writes amounts", async () => {
  const { toCents, money } = await load("ui");
  assert.deepEqual(["12", "12,5", "0.07", " 3.40 "].map(toCents), [1200n, 1250n, 7n, 340n]);
  assert.deepEqual(["", "-1", "1.234", "1e3", "12,"].map(toCents), [null, null, null, null, null]);
  assert.equal(money(125_000_000n), "12.50 TEUR");
});

test("names the contract that refused", async () => {
  const { simulationError, Refused, StrKey } = await load("chain");
  const [mine, token] = [1, 2].map((n) => StrKey.encodeContract(new Uint8Array(32).fill(n)));
  const line = (c, n) => `[Diagnostic Event] contract:${c}, topics:[error, Error(Contract, #${n})], data:"x"\n`;
  assert.deepEqual([simulationError(line(mine, 13), mine).code, simulationError(line(mine, 13), mine).other], [13, undefined]);
  // the token refused, and the contract passed its error on: the newest line is first
  assert.equal(simulationError(line(mine, 10) + line(token, 10), mine).other, token);
  assert.match(new Refused({ code: 13, text: "" }).message, /already used/);
});

test("funds an account through a lost answer and a server that lags behind", async () => {
  const { friendbot, Keypair } = await load("chain");
  const known = { key: "AAAAAAAAAADHm0Qp0+7PQU+jflJiBtK21zWzs9oJ/YWqdlLYqT483g==", lastModifiedLedgerSeq: 1,
    xdr: "AAAAAAAAAADHm0Qp0+7PQU+jflJiBtK21zWzs9oJ/YWqdlLYqT483gAAABdIdhPjAGIsAAAAAAIAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAAAAAAAAAAAAAAAAAADAAAAAABiLA0AAAAAay4+LA==" };
  const real = globalThis.fetch;
  let asked = 0, looked = 0;
  globalThis.fetch = async (url) => {
    if (String(url.url ?? url).includes("friendbot")) {
      if (++asked === 1) throw new TypeError("fetch failed");
      return new Response("{}");
    }
    return Response.json({ jsonrpc: "2.0", id: 1, result: { latestLedger: 1, entries: ++looked < 4 ? [] : [known] } });
  };
  try {
    await friendbot(Keypair.random());
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual([asked, looked], [2, 4]);
});

test("the docs page names the same contracts as the README", async () => {
  const { readFile } = await import("node:fs/promises");
  const [page, readme] = await Promise.all(["../docs.html", "../../README.md"].map((p) => readFile(new URL(p, import.meta.url), "utf8")));
  const addresses = (text) => [...new Set(text.match(/\bC[A-Z2-7]{55}\b/g))].sort();
  assert.equal(addresses(page).length, 5);
  assert.deepEqual(addresses(page), addresses(readme));
});
