// Writes the site (demo/) from site/, devnet.json, the measured compute
// units in numbers.json and the devnet averages in gas.json.
//
//   node build.mjs [rpc]
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";

const at = (p) => new URL(p, import.meta.url);
const cfg = JSON.parse(readFileSync(at("./devnet.json")));
const nums = JSON.parse(readFileSync(at("./numbers.json")));
const gas = existsSync(at("./gas.json")) ? JSON.parse(readFileSync(at("./gas.json"))) : {};
// The site reads through the keeper Worker (Helius behind it): the public
// devnet server rate-limits pages hard.
const rpc = process.argv[2] ?? "https://axioperp-keeper.jiangruichao-ok.workers.dev";
// Where the book is now: the page reads the pages around it first.
const hint = await (async () => {
  try {
    const r = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [cfg.market, { encoding: "base64" }] }) });
    const d = Buffer.from((await r.json()).result.value.data[0], "base64");
    return Number(d.readBigUInt64LE(192));
  } catch { return 7000; }
})();
const pages = [["index.html", "Trade"], ["portfolio.html", "Portfolio"], ["docs.html", "Docs"], ["cu.html", "CU"]];
// Pages with a wallet: the top bar carries the connect button and its menu.
const walletPages = new Set(["index.html", "portfolio.html"]);
const nav = (me) => `<header class="nav"><div class="nav-in">
  <a class="brand" href="index.html"><div class="logo"></div><div class="word">AxioPerp</div></a>
  <nav class="tabs">${pages.map(([f, t]) => `<a href="${f}"${f === me ? ' class="on"' : ""}>${t}</a>`).join("")}</nav>
  <div class="right"><span class="pill"><span class="live"></span><b>Solana devnet</b></span>${walletPages.has(me) ? `
    <div class="acct"><button id="connect" class="sm">Connect wallet</button><div class="who" id="who"></div>
      <div class="menu" id="acctMenu"><button id="copyAddr">Copy address</button><button id="viewAddr">View in explorer ↗</button><button id="disconnect">Disconnect</button></div></div>` : `<span class="pill">SOL-PERP</span>`}</div>
</div></header>`;
mkdirSync(at("./demo/"), { recursive: true });
for (const f of readdirSync(at("./site/"))) {
  if (!f.endsWith(".html")) { copyFileSync(at(`./site/${f}`), at(`./demo/${f}`)); continue; }
  const html = readFileSync(at(`./site/${f}`), "utf8")
    .replace("__NAV__", nav(f))
    .replace("__CONFIG__", JSON.stringify({ ...cfg, rpc, hint }))
    .replace("__NUMS__", JSON.stringify(nums))
    .replace("__GAS__", JSON.stringify(gas))
    .replaceAll("__PROGRAM_SHORT__", cfg.program.slice(0, 4) + "…" + cfg.program.slice(-4))
    .replaceAll("__PROGRAM__", cfg.program);
  writeFileSync(at(`./demo/${f}`), html);
}
console.log("wrote demo/ for", rpc);
