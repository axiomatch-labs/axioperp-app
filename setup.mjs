// Sets up the devnet demo market: test-USDC mint (authority: the program's
// faucet address), pool account, market, mark. Writes devnet.json.
//
//   node setup.mjs <program-id>
//
// The wallet is the Solana CLI default (~/.config/solana/id.json); it is
// the market admin and the oracle.

import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction,
} from "@solana/web3.js";
import { MINT_SIZE, TOKEN_PROGRAM_ID, createInitializeMint2Instruction, getOrCreateAssociatedTokenAccount } from "@solana/spl-token";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";

const conn = new Connection(process.env.RPC ?? "https://api.devnet.solana.com", "confirmed");
const PROGRAM = new PublicKey(process.argv[2]);
const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${homedir()}/.config/solana/id.json`))));

// Market: one unit is 0.001 SOL, the price index counts cents (1 to 99_999,
// i.e. $0.01 to $999.99), collateral is 6-decimal USDC. One unit at index p
// is worth 0.001 * p / 100 USD = 10 * p micro-USDC.
const MIN = 1n, MAX = 99_999n, TOP = 1000n, HEADER = 328, NODE = 64;
const u8 = (v) => Buffer.from([v]);
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const u128 = (v) => { const b = Buffer.alloc(16); v = BigInt(v); b.writeBigUInt64LE(v & ((1n << 64n) - 1n)); b.writeBigUInt64LE(v >> 64n, 8); return b; };
const pda = (seeds) => PublicKey.findProgramAddressSync(seeds, PROGRAM)[0];

async function main() {
  const mint = Keypair.generate();
  const faucet = pda([Buffer.from("faucet"), mint.publicKey.toBuffer()]);
  await sendAndConfirmTransaction(conn, new Transaction().add(
    SystemProgram.createAccount({ fromPubkey: admin.publicKey, newAccountPubkey: mint.publicKey, space: MINT_SIZE,
      lamports: await conn.getMinimumBalanceForRentExemption(MINT_SIZE), programId: TOKEN_PROGRAM_ID }),
    createInitializeMint2Instruction(mint.publicKey, 6, faucet, null),
  ), [admin, mint]);
  const poolAuth = pda([Buffer.from("pool"), mint.publicKey.toBuffer()]);
  const pool = await getOrCreateAssociatedTokenAccount(conn, admin, mint.publicKey, poolAuth, true);

  const market = Keypair.generate();
  const n = Number(((MAX + TOP - 1n) / TOP) * TOP / TOP - (MIN / TOP)) + 1;
  const len = HEADER + n * NODE + Math.ceil(n / 64) * 8;
  const mark = pda([Buffer.from("mark"), market.publicKey.toBuffer()]);
  const config = Buffer.concat([
    u64(MIN), u64(MAX), u64(10), u64(1), // quote: 10 micro-USDC per unit x index
    u32(100_000), u32(50_000), // 10x initial, 20x maintenance
    u32(500), u32(0), // taker 5 bp, maker 0
    u32(5_000), u32(5_000), u32(50_000), // liquidation bonus, insurance, band 5%
    u32(100), // claim rebate 1 bp
    u64(10), u64(50_000_000), // min resting order 0.01 SOL, bonus cap 50 USDC
    u64(3600),
  ]);
  const ix = (keys, data) => new TransactionInstruction({ programId: PROGRAM, keys, data: Buffer.concat(data) });
  await sendAndConfirmTransaction(conn, new Transaction().add(
    SystemProgram.createAccount({ fromPubkey: admin.publicKey, newAccountPubkey: market.publicKey, space: len,
      lamports: await conn.getMinimumBalanceForRentExemption(len), programId: PROGRAM }),
    ix([{ pubkey: admin.publicKey, isSigner: true, isWritable: true }, { pubkey: market.publicKey, isSigner: false, isWritable: true },
      { pubkey: mark, isSigner: false, isWritable: true }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }],
      [u8(0), config, admin.publicKey.toBuffer(), mint.publicKey.toBuffer()]),
  ), [admin, market]);

  const out = { program: PROGRAM.toBase58(), mint: mint.publicKey.toBase58(), faucet: faucet.toBase58(),
    pool: pool.address.toBase58(), market: market.publicKey.toBase58(), mark: mark.toBase58(),
    admin: admin.publicKey.toBase58(), min: Number(MIN), max: Number(MAX), top: Number(TOP) };
  writeFileSync(new URL("./devnet.json", import.meta.url), JSON.stringify(out, null, 2));
  console.log(out);
}

main().catch((e) => { console.error(e); process.exit(1); });
