// Keeper for the devnet demo: sets the mark from Pyth, and makes a market
// around it (a ladder of bids and asks), claiming its own fills in batches.
//
//   node bot.mjs            loops every INTERVAL seconds (default 20)
//   node bot.mjs --once     one round
import { SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import {
  LONG, MARK, MARKET, MARK_SCALE, SHORT, admin, conn, ix, keyFile, marginOf, marginState, marketState, onboard,
  pagesAround, pythCents, ro, rw, send, sg, u128, u32, u64, u8,
} from "./common.mjs";

const maker = keyFile("maker");
const LEVELS = 10;
const STEP = 3; // cents between levels
// Units of 0.001 SOL: thinner at the top, deeper further out, with jitter.
const size = (i) => Math.round((300 + 250 * i) * (0.7 + 0.6 * Math.random()));
const BATCH = 4; // instructions per transaction
const MOVE = 3; // re-quote once the mark moves this many cents
const STALE = 300; // or after this many seconds

function setMark(cents) {
  return send([ix([sg(admin.publicKey, false), ro(MARKET), rw(MARK)], [u8(11), u128(BigInt(cents) * MARK_SCALE)])], [admin]);
}

async function requote(cents) {
  const st = await marginState(maker.publicKey);
  const tail = [...pagesAround(cents).map(rw), ro(MARK)];
  const m = marginOf(maker.publicKey);
  // Claim what filled, cancel what is left, quote again.
  if (st.orders.length) {
    const ids = st.orders.flatMap((o) => [u64(o.price), u64(o.clock), u32(o.seq)]);
    await send([ix([ro(admin.publicKey), rw(m), rw(MARKET), ...tail], [u8(9), u8(st.orders.length), ...ids])], [admin], 400_000);
  }
  // Swap the ladder in place, nearest the mark first: each transaction
  // cancels old orders and places new ones together, so the book never
  // empties between rounds.
  const left = (await marginState(maker.publicKey)).orders.sort((a, b) => Math.abs(Number(a.price) - cents) - Math.abs(Number(b.price) - cents));
  const cancel = (o) => ix([sg(maker.publicKey, false), rw(m), rw(MARKET), ...tail], [u8(7), u64(o.price), u64(o.clock), u32(o.seq)]);
  const place = (side, price, n) => ix([sg(maker.publicKey), rw(m), rw(MARKET), ...tail, ro(SystemProgram.programId)],
    [u8(6), u8(side), u64(price), u64(n)]);
  const fresh = [];
  for (let i = 1; i <= LEVELS; i++) fresh.push(place(LONG, cents - i * STEP, size(i)), place(SHORT, cents + i * STEP, size(i)));
  const olds = left.map(cancel);
  try {
    for (let i = 0; olds.length || fresh.length; i++) {
      // Old orders a new quote would cross go in the first transaction.
      const nc = i === 0 ? Math.max(2, left.filter((o) => (o.side === 1 ? Number(o.price) <= cents - STEP : Number(o.price) >= cents + STEP)).length) : 2;
      await send([...olds.splice(0, nc), ...fresh.splice(0, 2)], [maker], 400_000);
    }
  } catch (e) {
    // A quote still crossed: clear what is left, then place the rest.
    console.error("swap failed, falling back:", e.message ?? e);
    const rest = (await marginState(maker.publicKey)).orders.filter((o) => left.some((l) => l.price === o.price && l.seq === o.seq && l.clock === o.clock));
    for (let i = 0; i < rest.length; i += BATCH) await send(rest.slice(i, i + BATCH).map(cancel), [maker], 400_000);
    for (let i = 0; i < fresh.length; i += BATCH) await send(fresh.slice(i, i + BATCH), [maker], 400_000);
  }
}

async function main() {
  if ((await conn.getBalance(maker.publicKey)) < 200_000_000) {
    await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({
      fromPubkey: admin.publicKey, toPubkey: maker.publicKey, lamports: 500_000_000 })), [admin]);
    await onboard(maker, 100_000_000_000n); // 100,000 test USDC
  }
  const once = process.argv.includes("--once");
  let quoted = 0, at = 0;
  for (;;) {
    try {
      const cents = await pythCents();
      const m = await setMark(cents);
      const b0 = await marketState();
      // Re-quote when the price moved, when a side was taken, or periodically.
      const thin = !(b0.bestBid > 0 && b0.bestAsk < 100_000) || b0.bestAsk - b0.bestBid > 2 * STEP + 1;
      if (once || thin || Math.abs(cents - quoted) >= MOVE || Date.now() - at > STALE * 1000) {
        await requote(cents);
        quoted = cents;
        at = Date.now();
      }
      const b = await marketState();
      console.log(`${new Date().toISOString()} mark $${(cents / 100).toFixed(2)} (set_mark ${m.cu} CU), book ${b.bestBid}/${b.bestAsk}`);
    } catch (e) {
      console.error(e.message ?? e);
    }
    if (once) break;
    await new Promise((r) => setTimeout(r, 1000 * Number(process.env.INTERVAL ?? 20)));
  }
}

main();
