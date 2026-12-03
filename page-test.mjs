// Drives demo/index.html in a headless browser with a stand-in wallet that
// signs like Phantom: get USDC and deposit, place, market order, claim,
// cancel. Prints the page's transaction log.
//
//   node page-test.mjs <rpc>
import { createRequire } from "node:module";
import { Connection, Keypair, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");

const rpc = process.argv[2] ?? "http://127.0.0.1:8899";
const judge = Keypair.generate();
const conn = new Connection(rpc, "confirmed");
if (rpc.includes("127.0.0.1")) {
  await conn.confirmTransaction(await conn.requestAirdrop(judge.publicKey, 2 * LAMPORTS_PER_SOL), "confirmed");
} else {
  // Devnet's faucet is rate-limited: fund from the admin wallet.
  const { SystemProgram, Transaction, sendAndConfirmTransaction } = await import("@solana/web3.js");
  const { admin } = await import("./common.mjs");
  await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({
    fromPubkey: admin.publicKey, toPubkey: judge.publicKey, lamports: 0.1 * LAMPORTS_PER_SOL })), [admin]);
}

const browser = await chromium.launch();
const page = await browser.newPage();
page.on("dialog", async (d) => { console.log("dialog:", d.message()); await d.dismiss(); });
page.on("pageerror", (e) => console.log("page error:", e.message));
page.on("console", (m) => { if (m.type() === "error") console.log("console error:", m.text().slice(0, 300)); });
await page.addInitScript((secret) => {
  window.addEventListener("load", () => {
    const kp = solanaWeb3.Keypair.fromSecretKey(Uint8Array.from(secret));
    window.solana = {
      publicKey: kp.publicKey,
      connect: async () => ({ publicKey: kp.publicKey }),
      signTransaction: async (tx) => { tx.partialSign(kp); return tx; },
    };
  });
}, [...judge.secretKey]);
// Served over http: a file:// page may not call a local RPC.
const { createServer } = await import("node:http");
const { readFileSync } = await import("node:fs");
const server = createServer((req, res) => {
  const name = (req.url.split("?")[0].replace(/^\//, "") || "index.html").replace(/[^\w.-]/g, "");
  try {
    const body = readFileSync(fileURLToPath(new URL(`./demo/${name}`, import.meta.url)));
    res.writeHead(200, { "content-type": name.endsWith(".css") ? "text/css" : "text/html" });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
}).listen(8765);
await page.goto(process.env.PAGE_URL ?? "http://127.0.0.1:8765/");
await page.waitForTimeout(1500);
const click = async (id, wait = Number(process.env.WAIT ?? 4000)) => { await page.click(`#${id}`); await page.waitForTimeout(wait); };
await click("connect", 500);
// The wallet picker: the stand-in wallet shows as a detected browser wallet.
await page.click(".wallet-opt.ready");
await page.waitForTimeout(1500);
await click("onboard", 6000);
await page.fill("#lprice", process.env.LPRICE ?? "70.00");
await page.fill("#lsize", "0.20");
await click("place");

await page.click(`.mode button[data-mode="market"]`);
await page.click(`.seg[data-for="mside"] button[data-v="0"]`);
await page.fill("#msize", "0.30");
await click("take");
await page.click(`.seg[data-for="mside"] button[data-v="1"]`);
await page.fill("#msize", "0.10");
await click("take");
await click("claim");
const cancel = await page.$("#orders button[data-c]");
if (cancel) { await cancel.click(); await page.waitForTimeout(4000); }
const log = await page.$$eval("#log tr", (rows) => rows.map((r) => [...r.children].map((c) => c.textContent).join(" | ")));
console.log(log.reverse().join("\n"));
console.log("collateral", await page.textContent("#coll"), "position", await page.textContent("#pos"));
console.log("book asks", await page.$$eval("#asks .lvl", (r) => r.length), "bids", await page.$$eval("#bids .lvl", (r) => r.length), "|", await page.textContent("#bookfoot"));
await page.screenshot({ path: process.env.SHOT ?? "/tmp/trade.png", fullPage: true });
await browser.close();
server.close();
