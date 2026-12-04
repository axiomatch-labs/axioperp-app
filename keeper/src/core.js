// The devnet bots, shared by the Cloudflare Worker (keeper/src/index.js) and
// the local runner (run-bots.mjs).
//
// - Oracle: writes the SOL-PERP mark from Pyth.
// - Market maker: a ladder of LEVELS quotes a side around the mark, shaped
//   like the live SOL book on Binance (its gaps and sizes, scaled down).
//   Every tick it resizes the levels that drifted most from that book; it
//   rebuilds the ladder when an order filled or the mark moved. Each change
//   is one transaction: a batch cancel plus the new quotes.
// - Sniper: buys asks quoted below the mark and sells into bids above it;
//   otherwise, now and then, a small market order either way. Its position
//   stays within MAX_POS lots.
//
// Every tick reads the chain afresh (one request for all four accounts), so
// a run needs nothing from the last one.
import { ComputeBudgetProgram, Connection, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";

// The market's addresses (devnet.json), set by `configure` before use: the
// Worker and Node load that file differently.
let PROGRAM, MARKET, MARK, MINT, TOP;
export function configure(cfg) {
  [PROGRAM, MARKET, MARK, MINT] = [cfg.program, cfg.market, cfg.mark, cfg.mint].map((k) => new PublicKey(k));
  TOP = cfg.top;
}
const PYTH = new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
const LONG = 0, SHORT = 1, MARK_SCALE = 1_000_000n;

// Defaults for a local run; the Worker slows the tick to fit a free RPC plan.
export const SETTINGS = {
  TICK: 3_000, // ms between market-maker ticks
  ORACLE_EVERY: 15_000, // ms between mark updates
  LEVELS: 10, // quotes a side
  MOVE: 3, // rebuild once the ladder's middle is this far from the mark
  SCALE: 40, // the reference book's sizes are divided by this
  RESHAPE: 3, // levels a side resized per tick between rebuilds
  SNIPE_EVERY: 14_000, // mean ms between the sniper's random market orders
  EDGE: 2, // cents past the mark at which a quote is sniped
  MAX_POS: 5_000, // sniper position bound, in lots of 0.001 SOL
};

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
const pagesAround = (p) => { const k = Math.floor(p / TOP); return [k - 1, k, k + 1].filter((x) => x >= 0).map(pageOf); };
export const marginOf = (owner) => pda([Buffer.from("margin"), owner.toBuffer(), MINT.toBuffer()]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);

async function retry(f) {
  for (let i = 0, wait = 500; ; i++, wait *= 2) {
    try { return await f(); } catch (e) {
      if (i >= 4 || !/429|Too Many|fetch failed|timed out|ECONNRESET|503|502/i.test(String(e?.message ?? e))) throw e;
      await sleep(wait);
    }
  }
}

function parseMargin(d) {
  if (!d) return null;
  const orders = [];
  for (let slot = 0; slot < 32; slot++) {
    const o = 1104 + slot * 80;
    if (d[o + 53]) orders.push({ slot, price: Number(d.readBigUInt64LE(o + 32)), clock: d.readBigUInt64LE(o + 40), seq: d.readUInt32LE(o + 48), side: d[o + 52], size: Number(d.readBigUInt64LE(o + 56)) });
  }
  let pos = 0;
  for (let i = 0; i < 8; i++) {
    const o = 112 + i * 124;
    if (MARKET.equals(new PublicKey(d.subarray(o, o + 32)))) pos = Number(d.readBigInt64LE(o + 32));
  }
  return { orders, pos };
}

export class Bots {
  constructor({ cfg, rpc, admin, maker, taker, settings = {}, log = console.log }) {
    configure(cfg);
    Object.assign(SETTINGS, settings);
    this.conn = new Connection(rpc, { commitment: "confirmed", disableRetryOnRateLimit: true });
    Object.assign(this, { admin, maker, taker, log });
    this.mm = marginOf(maker.publicKey);
    this.tm = taker ? marginOf(taker.publicKey) : null;
    this.hash = null; this.hashAt = 0; this.markAt = 0;
  }

  async blockhash() {
    if (Date.now() - this.hashAt > 45_000) {
      this.hash = (await retry(() => this.conn.getLatestBlockhash("confirmed"))).blockhash;
      this.hashAt = Date.now();
    }
    return this.hash;
  }

  // Sends and waits for confirmation; a stale blockhash is refreshed once.
  async send(ixs, signers, units = 300_000) {
    for (let attempt = 0; ; attempt++) {
      const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: units + Math.floor(Math.random() * 1000) }), ...ixs);
      tx.feePayer = signers[0].publicKey;
      tx.recentBlockhash = await this.blockhash();
      tx.sign(...signers);
      try {
        const sig = await retry(() => this.conn.sendRawTransaction(tx.serialize()));
        for (let i = 0; i < 15; i++) {
          await sleep(i === 0 ? 1_500 : 1_000);
          const st = (await retry(() => this.conn.getSignatureStatuses([sig]))).value[0];
          if (st?.err) throw new Error(`failed: ${JSON.stringify(st.err)}`);
          if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return sig;
        }
        throw new Error("not confirmed");
      } catch (e) {
        if (attempt === 0 && /blockhash/i.test(String(e?.message))) { this.hashAt = 0; continue; }
        throw e;
      }
    }
  }

  // Everything a tick needs, in one request.
  async state() {
    const keys = [PYTH, MARKET, this.mm, ...(this.tm ? [this.tm] : [])];
    const [pyth, market, mm, tm] = await retry(() => this.conn.getMultipleAccountsInfo(keys));
    const o = 8 + 32 + 1 + 32;
    const cents = Math.round(Number(pyth.data.readBigInt64LE(o)) * 10 ** (pyth.data.readInt32LE(o + 16) + 2));
    return {
      cents,
      bestBid: Number(market.data.readBigUInt64LE(192)),
      bestAsk: Number(market.data.readBigUInt64LE(200)),
      maker: parseMargin(mm?.data),
      taker: parseMargin(tm?.data),
    };
  }

  // The mark update, when due: it goes into the maker's next transaction
  // (both keys sign it), so it costs no transaction of its own.
  markIx(cents) {
    if (Date.now() - this.markAt < SETTINGS.ORACLE_EVERY) return [];
    this.markAt = Date.now();
    return [ix([sg(this.admin.publicKey, false), ro(MARKET), rw(MARK)], [u8(11), u128(BigInt(cents) * MARK_SCALE)])];
  }
  withMark(ixs, cents) {
    const m = this.markIx(cents);
    return [[...m, ...ixs], m.length ? [this.maker, this.admin] : [this.maker]];
  }

  // ---- Market maker --------------------------------------------------------
  tail(cents) { return [...pagesAround(cents).map(rw), ro(MARK)]; }
  cancelMany(slots, cents) {
    return ix([sg(this.maker.publicKey, false), rw(this.mm), rw(MARKET), ...this.tail(cents)], [u8(14), u8(slots.length), Buffer.from(slots)]);
  }
  place(side, price, n, cents) {
    return ix([sg(this.maker.publicKey), rw(this.mm), rw(MARKET), ...this.tail(cents), ro(SystemProgram.programId)], [u8(6), u8(side), u64(price), u64(n)]);
  }
  claim(orders, cents) {
    const ids = orders.flatMap((o) => [u64(o.price), u64(o.clock), u32(o.seq)]);
    return ix([ro(this.admin.publicKey), rw(this.mm), rw(MARKET), ...this.tail(cents)], [u8(9), u8(orders.length), ...ids]);
  }

  // The shape of a real SOL book: for each side, the top LEVELS levels as
  // (cents from that side's best, size in lots). Binance's public market
  // data mirror first, then Coinbase; if both fail, a lumpy random shape.
  async shape() {
    const fromLevels = (levels) => {
      const best = Number(levels[0][0]);
      return levels.slice(0, SETTINGS.LEVELS).map(([p, q]) => ({
        off: Math.round(Math.abs(Number(p) - best) * 100),
        lots: Math.min(150_000, Math.max(50, Math.round((Number(q) / SETTINGS.SCALE) * 1000))),
      }));
    };
    const why = [];
    for (const [url, src] of [
      ["https://data-api.binance.vision/api/v3/depth?symbol=SOLUSDT&limit=20", "binance"],
      ["https://api.exchange.coinbase.com/products/SOL-USD/book?level=2", "coinbase"],
    ]) {
      try {
        const r = await fetch(url, { headers: { "user-agent": "axioperp-devnet-keeper" } });
        if (!r.ok) { why.push(`${src} ${r.status}`); continue; }
        const d = await r.json();
        if (d.bids?.length >= SETTINGS.LEVELS && d.asks?.length >= SETTINGS.LEVELS) return { src: why.length ? `${src} (${why.join("; ")})` : src, bids: fromLevels(d.bids), asks: fromLevels(d.asks) };
      } catch (e) { why.push(`${src} ${String(e?.message ?? e).slice(0, 60)}`); }
    }
    const lumpy = () => { let off = 0; return Array.from({ length: SETTINGS.LEVELS }, (_, i) => { off += i ? (Math.random() < 0.25 ? 2 : 1) : 0; return { off, lots: Math.round(rand(2, 30) * (Math.random() < 0.15 ? 3 : 1) * 1000) }; }); };
    return { src: `random (${why.join("; ")})`, bids: lumpy(), asks: lumpy() };
  }

  // Our price for a reference level: one cent either side of the mark,
  // then the reference's gaps.
  priceOf(side, lvl, cents) {
    return side === LONG ? cents - 1 - lvl.off : cents + 1 + lvl.off;
  }

  // The whole ladder anew, in two transactions. The batch cancel also books
  // whatever of the old ladder filled.
  async rebuild(st, ref) {
    const { cents, maker } = st;
    const fresh = [];
    for (let i = 0; i < SETTINGS.LEVELS; i++) {
      fresh.push(this.place(LONG, this.priceOf(LONG, ref.bids[i], cents), ref.bids[i].lots, cents));
      fresh.push(this.place(SHORT, this.priceOf(SHORT, ref.asks[i], cents), ref.asks[i].lots, cents));
    }
    const out = maker.orders.map((o) => o.slot);
    const [first, signers] = this.withMark([...(out.length ? [this.cancelMany(out, cents)] : []), ...fresh.slice(0, 8)], cents);
    await this.send(first, signers);
    await this.send(fresh.slice(8), [this.maker]);
    return `rebuilt ${SETTINGS.LEVELS}x2 around ${cents} from ${ref.src}`;
  }

  // Between rebuilds: resize the levels that differ most from the
  // reference's sizes now (the top one first), at the same prices.
  async reshape(st, ref) {
    const { cents, maker } = st;
    const out = [], add = [];
    for (const [side, levels] of [[LONG, ref.bids], [SHORT, ref.asks]]) {
      const book = maker.orders.filter((o) => o.side === side).sort((a, b) => (side === LONG ? b.price - a.price : a.price - b.price));
      const diff = book.map((o, i) => ({ o, i, want: levels[i]?.lots ?? 0, have: o.size }))
        .filter((x) => x.want && Math.abs(x.want - x.have) / x.have > 0.1)
        .sort((a, b) => (a.i === 0 ? -1 : b.i === 0 ? 1 : Math.abs(b.want - b.have) / b.have - Math.abs(a.want - a.have) / a.have))
        .slice(0, SETTINGS.RESHAPE);
      for (const x of diff) {
        out.push(x.o.slot);
        add.push(this.place(side, x.o.price, x.want, cents));
      }
    }
    if (!out.length) {
      const m = this.markIx(cents);
      if (m.length) await this.send(m, [this.admin], 20_000);
      return "book matches the reference";
    }
    const [ixs, signers] = this.withMark([this.cancelMany(out, cents), ...add], cents);
    await this.send(ixs, signers);
    return `resized ${out.length} from ${ref.src}`;
  }

  async makerTick(st) {
    const { cents, maker } = st;
    const ref = await this.shape();
    const bids = maker.orders.filter((o) => o.side === LONG).map((o) => o.price), asks = maker.orders.filter((o) => o.side === SHORT).map((o) => o.price);
    const mid = bids.length && asks.length ? (Math.max(...bids) + Math.min(...asks)) / 2 : null;
    if (maker.orders.length < 2 * SETTINGS.LEVELS || mid === null || Math.abs(mid - cents) >= SETTINGS.MOVE) return this.rebuild(st, ref);
    return this.reshape(st, ref);
  }

  // ---- Sniper --------------------------------------------------------------
  // Each tick: a stale quote is taken at once; otherwise a random market
  // order goes out with a chance that averages one per SNIPE_EVERY. A
  // chance rather than a timer, because each Worker run starts afresh.
  async takerTick(st) {
    if (!this.taker || !st.taker) return null;
    const { cents, bestBid, bestAsk } = st, pos = st.taker.pos;
    let side = null, why = "";
    if (bestAsk <= cents - SETTINGS.EDGE && pos < SETTINGS.MAX_POS) [side, why] = [LONG, `ask ${bestAsk} under mark ${cents}`];
    else if (bestBid >= cents + SETTINGS.EDGE && pos > -SETTINGS.MAX_POS) [side, why] = [SHORT, `bid ${bestBid} over mark ${cents}`];
    else if (Math.random() < Math.min(1, SETTINGS.TICK / SETTINGS.SNIPE_EVERY)) {
      if (pos >= SETTINGS.MAX_POS) [side, why] = [SHORT, "trim long"];
      else if (pos <= -SETTINGS.MAX_POS) [side, why] = [LONG, "trim short"];
      else [side, why] = [Math.random() < 0.5 ? LONG : SHORT, "noise"];
    }
    if (side === null) return null;
    const lots = Math.round(rand(50, 1200));
    const near = side === LONG ? bestAsk : bestBid;
    await this.send([ix([sg(this.taker.publicKey, false), rw(this.tm), rw(MARKET), ...this.tail(near)], [u8(8), u8(side), u64(lots), u64(0)])], [this.taker], 60_000);
    return `${side === LONG ? "bought" : "sold"} ${(lots / 1000).toFixed(3)} SOL (${why})`;
  }

  // Runs ticks until `ms` has passed.
  async runFor(ms) {
    const end = Date.now() + ms;
    while (Date.now() < end - SETTINGS.TICK) {
      const t0 = Date.now();
      try {
        const st = await this.state();
        const m = await this.makerTick(st);
        const t = await this.takerTick(st).catch((e) => `sniper: ${String(e?.message ?? e).slice(0, 120)}`);
        this.log(`mark ${(st.cents / 100).toFixed(2)} book ${st.bestBid}/${st.bestAsk} | ${m}${t ? ` | ${t}` : ""}`);
      } catch (e) {
        this.log(`error: ${String(e?.message ?? e).slice(0, 200)}`);
      }
      await sleep(Math.max(0, SETTINGS.TICK - (Date.now() - t0)));
    }
  }
}
