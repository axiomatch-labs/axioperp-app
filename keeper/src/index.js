// AxioPerp devnet bots as a Cloudflare Worker: each one-minute run keeps the
// oracle, the market maker and the sniper (keeper/src/core.js) going for 50
// seconds. Secrets: ADMIN_KEY, MAKER_KEY, TAKER_KEY (JSON keypair arrays)
// and RPC_URL (a devnet RPC that accepts Cloudflare: the public one refuses
// it).
import { Keypair } from "@solana/web3.js";
import { Bots } from "./core.js";
import cfg from "../../devnet.json";

const key = (s) => (s ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(s))) : null);

export default {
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
