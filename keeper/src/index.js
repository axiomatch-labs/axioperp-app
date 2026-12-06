// AxioPerp devnet bots as a Cloudflare Worker: each one-minute run keeps the
// oracle, the market maker and the sniper (keeper/src/core.js) going for 50
// seconds. Secrets: ADMIN_KEY, MAKER_KEY, TAKER_KEY (JSON keypair arrays)
// and RPC_URL (a devnet RPC that accepts Cloudflare: the public one refuses
// it).
import { Keypair } from "@solana/web3.js";
import { Bots } from "./core.js";
import cfg from "../../devnet.json";

const key = (s) => (s ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(s))) : null);

// The site's RPC: the same Helius endpoint, so pages never touch the public
// devnet server and its rate limits. Only the methods the site uses pass;
// the key stays in the Worker. Websocket subscriptions (trade feed,
// confirmations) are passed through as well.
const METHODS = new Set([
  "getAccountInfo", "getMultipleAccounts", "getBalance", "getLatestBlockhash", "getSignatureStatuses",
  "getSignaturesForAddress", "getTransaction", "simulateTransaction", "sendTransaction",
  "getMinimumBalanceForRentExemption", "getSlot", "getBlockHeight", "getGenesisHash", "getVersion",
]);
const ORIGINS = [/^https:\/\/([a-z0-9-]+\.)?axioperp\.pages\.dev$/, /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/];
const cors = (origin) => ({
  "access-control-allow-origin": ORIGINS.some((r) => r.test(origin)) ? origin : "https://axioperp.pages.dev",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type, solana-client",
  "access-control-max-age": "86400",
  vary: "origin",
});

async function rpc(request, env) {
  const origin = request.headers.get("origin") ?? "";
  const upstream = env.RPC_URL || env.RPC;
  if (request.headers.get("upgrade") === "websocket") {
    if (origin && !ORIGINS.some((r) => r.test(origin))) return new Response("forbidden", { status: 403 });
    return fetch(upstream, { headers: { upgrade: "websocket" } });
  }
  if (request.method === "OPTIONS") return new Response(null, { headers: cors(origin) });
  if (request.method !== "POST") return new Response("AxioPerp devnet RPC", { headers: cors(origin) });
  const body = await request.text();
  let calls;
  try { calls = JSON.parse(body); } catch { return new Response("bad json", { status: 400, headers: cors(origin) }); }
  const list = Array.isArray(calls) ? calls : [calls];
  const bad = list.find((c) => !METHODS.has(c?.method));
  if (bad || list.length > 20) return Response.json({ jsonrpc: "2.0", id: bad?.id ?? null, error: { code: -32601, message: `not allowed: ${bad?.method ?? "batch too large"}` } }, { status: 403, headers: cors(origin) });
  const r = await fetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body });
  return new Response(r.body, { status: r.status, headers: { "content-type": "application/json", ...cors(origin) } });
}

export default {
  fetch: rpc,
  async scheduled(_event, env, ctx) {
    const bots = new Bots({
      cfg,
      rpc: env.RPC_URL || env.RPC,
      admin: key(env.ADMIN_KEY),
      maker: key(env.MAKER_KEY),
      taker: key(env.TAKER_KEY),
      // A free RPC plan (1M requests a month): a tick every 20 s, the mark
      // with it, and a random market order about once a minute: about 650k
      // requests a month.
      settings: { TICK: 20_000, ORACLE_EVERY: 20_000, SNIPE_EVERY: 60_000 },
    });
    ctx.waitUntil(bots.runFor(50_000).catch((e) => console.error("bots:", e?.message ?? e)));
  },
};
