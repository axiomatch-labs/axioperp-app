// Shared helpers for the devnet scripts.
import {
  ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getOrCreateAssociatedTokenAccount } from "@solana/spl-token";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";

export const conn = new Connection(process.env.RPC ?? "https://api.devnet.solana.com", "confirmed");
export const cfg = JSON.parse(readFileSync(new URL("./devnet.json", import.meta.url)));
export const PROGRAM = new PublicKey(cfg.program);
export const MARKET = new PublicKey(cfg.market);
export const MARK = new PublicKey(cfg.mark);
export const MINT = new PublicKey(cfg.mint);
export const POOL = new PublicKey(cfg.pool);
export const MARK_SCALE = 1_000_000n;
export const LONG = 0;
export const SHORT = 1;
export const admin = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(readFileSync(`${homedir()}/.config/solana/id.json`))));

export const u8 = (v) => Buffer.from([v]);
export const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
export const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
export const u128 = (v) => {
  const b = Buffer.alloc(16);
  const x = BigInt(v);
  b.writeBigUInt64LE(x & ((1n << 64n) - 1n));
  b.writeBigUInt64LE(x >> 64n, 8);
  return b;
};
export const ro = (pubkey) => ({ pubkey, isSigner: false, isWritable: false });
export const rw = (pubkey) => ({ pubkey, isSigner: false, isWritable: true });
export const sg = (pubkey, w = true) => ({ pubkey, isSigner: true, isWritable: w });
export const ix = (keys, data) => new TransactionInstruction({ programId: PROGRAM, keys, data: Buffer.concat(data) });
export const pda = (seeds) => PublicKey.findProgramAddressSync(seeds, PROGRAM)[0];
export const marginOf = (owner) => pda([Buffer.from("margin"), owner.toBuffer(), MINT.toBuffer()]);
export const pageOf = (k) => pda([Buffer.from("page"), MARKET.toBuffer(), u64(k)]);

export async function send(ixs, signers, limit = 200_000) {
  // A slightly different limit each time keeps repeated transactions (same
  // quotes, same blockhash) from being dropped as duplicates.
  const units = limit + Math.floor(Math.random() * 1000);
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units }), ...ixs);
  const sig = await sendAndConfirmTransaction(conn, tx, signers, { commitment: "confirmed" });
  const t = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  return { sig, cu: t?.meta?.computeUnitsConsumed };
}

/** A keypair kept in a local file, created on first use. */
export function keyFile(name) {
  const p = new URL(`./${name}.json`, import.meta.url);
  if (!existsSync(p)) writeFileSync(p, JSON.stringify([...Keypair.generate().secretKey]));
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(p))));
}

/** Pages around a price index (each covers `top` prices). */
export function pagesAround(price) {
  const k = Math.floor(price / cfg.top);
  return [k - 1, k, k + 1].filter((x) => x >= 0).map(pageOf);
}

export async function marginState(owner) {
  const a = await conn.getAccountInfo(marginOf(owner));
  if (!a) return null;
  const d = a.data;
  const rd128 = (o) => (d.readBigInt64LE(o + 8) << 64n) + d.readBigUInt64LE(o);
  const positions = [];
  for (let i = 0; i < 8; i++) {
    const o = 112 + i * 124;
    const market = new PublicKey(d.subarray(o, o + 32));
    if (!market.equals(PublicKey.default)) positions.push({ market, size: d.readBigInt64LE(o + 32) });
  }
  const orders = [];
  for (let i = 0; i < 32; i++) {
    const o = 1104 + i * 80;
    if (d[o + 53]) {
      orders.push({ price: d.readBigUInt64LE(o + 32), clock: d.readBigUInt64LE(o + 40),
        seq: d.readUInt32LE(o + 48), side: d[o + 52], size: d.readBigUInt64LE(o + 56) });
    }
  }
  return { collateral: rd128(80), positions, orders };
}

export async function marketState() {
  const d = (await conn.getAccountInfo(MARKET)).data;
  return { bestBid: Number(d.readBigUInt64LE(192)), bestAsk: Number(d.readBigUInt64LE(200)) };
}

/** Pyth SOL/USD on devnet (sponsored feed), in cents; or MARK_CENTS. */
export async function pythCents() {
  if (process.env.MARK_CENTS) return Number(process.env.MARK_CENTS);
  const a = await conn.getAccountInfo(new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"));
  const d = a.data;
  const o = 8 + 32 + 1 + 32;
  const price = d.readBigInt64LE(o);
  const expo = d.readInt32LE(o + 16);
  return Math.round(Number(price) * 10 ** (expo + 2));
}

/**
 * Creates the margin of `k` if needed (with SOL for page space), takes test
 * USDC from the faucet and deposits it.
 */
export async function onboard(k, usdc) {
  const m = marginOf(k.publicKey);
  if (!(await conn.getAccountInfo(m))) {
    await send([
      ix([sg(k.publicKey), rw(m), ro(MINT), ro(SystemProgram.programId)], [u8(3)]),
      SystemProgram.transfer({ fromPubkey: k.publicKey, toPubkey: m, lamports: 20_000_000 }),
    ], [k]);
  }
  const ata = (await getOrCreateAssociatedTokenAccount(conn, k, MINT, k.publicKey)).address;
  const faucet = new PublicKey(cfg.faucet);
  await send([
    ix([rw(MINT), ro(faucet), rw(ata), ro(TOKEN_PROGRAM_ID)], [u8(12), u64(usdc)]),
    ix([sg(k.publicKey, false), rw(m), rw(ata), rw(POOL), ro(TOKEN_PROGRAM_ID)], [u8(4), u64(usdc)]),
  ], [k]);
  return m;
}
