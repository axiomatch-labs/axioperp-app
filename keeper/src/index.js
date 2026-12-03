// AxioPerp devnet keeper, as a Cloudflare Worker on a one-minute schedule:
// sets the mark from Pyth, claims the maker's fills, and swaps its ladder of
// quotes in place (nearest the mark first) when the mark has moved or an
// order has filled. Same logic as bot.mjs; all state is read
// from chain, so a run needs nothing from the last one.
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import cfg from "../../devnet.json";

const PROGRAM = new PublicKey(cfg.program), MARKET = new PublicKey(cfg.market), MARK = new PublicKey(cfg.mark);
const MINT = new PublicKey(cfg.mint);
const PYTH = new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
const LONG = 0, SHORT = 1, LEVELS = 10, STEP = 3, MOVE = 3, MARK_SCALE = 1_000_000n;
const size = (i) => Math.round((300 + 250 * i) * (0.7 + 0.6 * Math.random()));

const u8 = (v) => Buffer.from([v]);
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const u128 = (v) => { const b = Buffer.alloc(16); const x = BigInt(v); b.writeBigUInt64LE(x & ((1n << 64n) - 1n)); b.writeBigUInt64LE(x >> 64n, 8); return b; };
const ro = (pubkey) => ({ pubkey, isSigner: false, isWritable: false });
const rw = (pubkey) => ({ pubkey, isSigner: false, isWritable: true });
const sg = (pubkey, w = true) => ({ pubkey, isSigner: true, isWritable: w });
const ix = (keys, data) => new TransactionInstruction({ programId: PROGRAM, keys, data: Buffer.concat(data) });
const pda = (seeds) => PublicKey.findProgramAddressSync(seeds, PROGRAM)[0];
const pageOf = (k) => pda([Buffer.from("page"), MARKET.toBuffer(), u64(k)]);
const pagesAround = (p) => { const k = Math.floor(p / cfg.top); return [k - 1, k, k + 1].filter((x) => x >= 0).map(pageOf); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function retry(f) {
  for (let i = 0, wait = 500; ; i++, wait *= 2) {
    try { return await f(); } catch (e) {
      if (i >= 5 || !/429|Too Many|fetch failed|timed out/i.test(String(e?.message ?? e))) throw e;
      await sleep(wait);
    }
  }
}

async function send(conn, ixs, signers, limit = 400_000) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: limit + Math.floor(Math.random() * 1000) }), ...ixs);
  tx.feePayer = signers[0].publicKey;
  tx.recentBlockhash = (await retry(() => conn.getLatestBlockhash("confirmed"))).blockhash;
  tx.sign(...signers);
  const sig = await retry(() => conn.sendRawTransaction(tx.serialize(), { skipPreflight: false }));
  for (let i = 0; i < 40; i++) {
    await sleep(750);
    const st = (await retry(() => conn.getSignatureStatuses([sig]))).value[0];
    if (st?.err) throw new Error(`${sig} failed: ${JSON.stringify(st.err)}`);
    if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return sig;
  }
  throw new Error(`${sig} not confirmed`);
}

async function pythCents(conn) {
  const d = (await retry(() => conn.getAccountInfo(PYTH))).data;
  const o = 8 + 32 + 1 + 32;
  return Math.round(Number(d.readBigInt64LE(o)) * 10 ** (d.readInt32LE(o + 16) + 2));
}

async function orders(conn, margin) {
  const d = (await retry(() => conn.getAccountInfo(margin))).data;
  const out = [];
  for (let i = 0; i < 32; i++) {
    const o = 1104 + i * 80;
    if (d[o + 53]) out.push({ price: Number(d.readBigUInt64LE(o + 32)), clock: d.readBigUInt64LE(o + 40), seq: d.readUInt32LE(o + 48), side: d[o + 52] });
  }
  return out;
}

async function round(env) {
  // The public devnet RPC refuses Cloudflare's addresses: a provider URL
  // (with its key) is set as the secret RPC_URL.
  const conn = new Connection(env.RPC_URL || env.RPC, { commitment: "confirmed", disableRetryOnRateLimit: true });
  const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(env.ADMIN_KEY)));
  const maker = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(env.MAKER_KEY)));
  const m = pda([Buffer.from("margin"), maker.publicKey.toBuffer(), MINT.toBuffer()]);

  const cents = await pythCents(conn);
  await send(conn, [ix([sg(admin.publicKey, false), ro(MARKET), rw(MARK)], [u8(11), u128(BigInt(cents) * MARK_SCALE)])], [admin], 200_000);

  // Re-quote when an order has filled (fewer than the full ladder) or the
  // ladder's middle is MOVE cents or more from the mark.
  let left = await orders(conn, m);
  const bids = left.filter((o) => o.side === LONG).map((o) => o.price), asks = left.filter((o) => o.side === SHORT).map((o) => o.price);
  const mid = bids.length && asks.length ? (Math.max(...bids) + Math.min(...asks)) / 2 : null;
  if (left.length === 2 * LEVELS && mid !== null && Math.abs(mid - cents) < MOVE) return `mark ${cents}, quotes kept`;

  const tail = [...pagesAround(cents).map(rw), ro(MARK)];
  if (left.length) {
    const ids = left.flatMap((o) => [u64(o.price), u64(o.clock), u32(o.seq)]);
    await send(conn, [ix([ro(admin.publicKey), rw(m), rw(MARKET), ...tail], [u8(9), u8(left.length), ...ids])], [admin]);
    left = await orders(conn, m);
  }
  left.sort((a, b) => Math.abs(a.price - cents) - Math.abs(b.price - cents));
  const cancel = (o) => ix([sg(maker.publicKey, false), rw(m), rw(MARKET), ...tail], [u8(7), u64(o.price), u64(o.clock), u32(o.seq)]);
  const place = (side, price, n) => ix([sg(maker.publicKey), rw(m), rw(MARKET), ...tail, ro(SystemProgram.programId)], [u8(6), u8(side), u64(price), u64(n)]);
  const fresh = [];
  for (let i = 1; i <= LEVELS; i++) fresh.push(place(LONG, cents - i * STEP, size(i)), place(SHORT, cents + i * STEP, size(i)));
  const olds = left.map(cancel);
  try {
    for (let i = 0; olds.length || fresh.length; i++) {
      // Old orders a new quote would cross go in the first transaction.
      const nc = i === 0 ? Math.max(2, left.filter((o) => (o.side === SHORT ? o.price <= cents - STEP : o.price >= cents + STEP)).length) : 2;
      await send(conn, [...olds.splice(0, nc), ...fresh.splice(0, 2)], [maker]);
    }
  } catch (e) {
    // A quote still crossed: clear what is left of the old ladder, then place the rest.
    const old = new Set(left.map((o) => `${o.price}:${o.seq}:${o.clock}`));
    const rest = (await orders(conn, m)).filter((o) => old.has(`${o.price}:${o.seq}:${o.clock}`));
    for (let i = 0; i < rest.length; i += 4) await send(conn, rest.slice(i, i + 4).map(cancel), [maker]);
    for (let i = 0; i < fresh.length; i += 4) await send(conn, fresh.slice(i, i + 4), [maker]);
  }
  return `mark ${cents}, re-quoted`;
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(round(env).then((r) => console.log(r), (e) => console.error("keeper:", e?.message ?? e)));
  },
};
