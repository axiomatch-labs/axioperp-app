// The devnet bots (oracle, market maker, sniper; keeper/src/core.js), run
// locally until stopped. Creates and funds the sniper's account on first run.
//
//   node run-bots.mjs
import { SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { admin, cfg, conn, keyFile, marginOf, onboard } from "./common.mjs";
import { Bots } from "./keeper/src/core.js";

const maker = keyFile("maker");
const taker = keyFile("taker");
if (!(await conn.getAccountInfo(marginOf(taker.publicKey)))) {
  await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({
    fromPubkey: admin.publicKey, toPubkey: taker.publicKey, lamports: 300_000_000 })), [admin]);
  await onboard(taker, 100_000_000_000n); // 100,000 test USDC
  console.log("sniper account funded");
}
const bots = new Bots({ cfg, rpc: process.env.RPC ?? "https://api.devnet.solana.com", admin, maker, taker,
  log: (m) => console.log(new Date().toISOString(), m) });
for (;;) await bots.runFor(60_000);
