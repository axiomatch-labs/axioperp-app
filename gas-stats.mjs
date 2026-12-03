// Compute units of AxioPerp instructions on devnet, by action: reads the
// market's recent transactions and takes each AxioPerp instruction's own
// consumption from the program log ("consumed N of M"), so instructions
// batched in one transaction count one by one. Writes gas.json (count,
// mean, median, p95, min, max).
//
//   node gas-stats.mjs [how many, default 1000]
import { Connection, PublicKey } from "@solana/web3.js";
import { readFileSync, writeFileSync } from "node:fs";

const cfg = JSON.parse(readFileSync(new URL("./devnet.json", import.meta.url)));
const conn = new Connection(process.env.RPC ?? "https://api.devnet.solana.com", "confirmed");
const PROGRAM = cfg.program;
const NAMES = { 6: "Place", 7: "Cancel", 8: "Market order", 9: "Claim", 10: "Liquidate", 11: "Set mark" };
const want = Number(process.argv[2] ?? 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let sigs = [], before;
while (sigs.length < want) {
  const page = await conn.getSignaturesForAddress(new PublicKey(cfg.market), { limit: Math.min(1000, want - sigs.length), before });
  if (!page.length) break;
  sigs.push(...page.filter((s) => !s.err).map((s) => s.signature));
  before = page[page.length - 1].signature;
}
const by = {};
async function fetch(batch) {
  for (let wait = 2000; ; wait *= 2) {
    try {
      return await conn.getTransactions(batch, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    } catch (e) {
      if (!String(e.message).includes("429") && !String(e.message).includes("Too many")) throw e;
      await sleep(wait);
    }
  }
}
for (let i = 0; i < sigs.length; i += 5) {
  const txs = await fetch(sigs.slice(i, i + 5));
  for (const t of txs) {
    if (!t?.meta || t.meta.err) continue;
    const keys = t.transaction.message.staticAccountKeys.map((k) => k.toBase58());
    const ours = t.transaction.message.compiledInstructions.filter((c) => keys[c.programIdIndex] === PROGRAM);
    const used = [];
    let depth = 0;
    for (const l of t.meta.logMessages ?? []) {
      const inv = l.match(/^Program (\w+) invoke \[(\d+)\]/);
      if (inv) { depth = Number(inv[2]); continue; }
      const c = l.match(/^Program (\w+) consumed (\d+) of/);
      if (c && c[1] === PROGRAM && depth === 1) used.push(Number(c[2]));
      if (c || /^Program \w+ (success|failed)/.test(l)) depth = Math.max(0, depth - (c ? 0 : 1));
    }
    if (used.length !== ours.length) continue;
    ours.forEach((o, i) => {
      const name = NAMES[o.data[0]];
      if (name) (by[name] ??= []).push(used[i]);
    });
  }
  await sleep(700);
}
const out = {};
for (const [name, v] of Object.entries(by)) {
  v.sort((a, b) => a - b);
  const q = (p) => v[Math.min(v.length - 1, Math.floor(p * v.length))];
  out[name] = { count: v.length, mean: Math.round(v.reduce((a, b) => a + b, 0) / v.length), median: q(0.5), p95: q(0.95), min: v[0], max: v[v.length - 1] };
}
out._meta = { transactions: sigs.length, at: new Date().toISOString() };
writeFileSync(new URL("./gas.json", import.meta.url), JSON.stringify(out, null, 2));
console.log(out);
