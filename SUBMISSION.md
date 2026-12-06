# AxioPerp

**An on-chain perpetuals order book for Solana that never runs out of compute.**

Live demo (devnet): https://axioperp.pages.dev

## Short description

> AxioPerp: the Solana perps order book that can't run out of compute. A market order across 300 prices costs 10,578 CU, 40x less than Phoenix. Liquidations always fit in one transaction. The only Solana perp order book with no crank, no keeper and markets in parallel.

## The problem

Every on-chain order book on Solana pays per price level and per order it touches. A market order that walks a deep book, or a liquidation that has to close a large position, gets more expensive the more it fills, until it hits the 1.4M compute-unit limit of a transaction and fails outright. That is exactly when a perps exchange needs it most: in a fast market, closing large positions.

## What AxioPerp does differently

- **Compute grows only logarithmically with the book.** Every other Solana book pays for each price and each order it fills; AxioPerp's cost barely moves. From 1 to 300 prices filled, a market order goes from 5,900 to 10,578 CU (1.8×); Manifest's goes from 7,436 to 343,356 (46×). Through a queue at one price it stays at 6,048 CU from 1 order to 300. It never reaches the transaction limit, at any depth.
- **Cheaper to make markets.** Priority fees are paid per compute unit, so at the same fee rate a quote costs 3.7× less to place than on Phoenix and 2× less than on Manifest, and a cancel up to 2.4× less. Market makers can update more often for the same budget, which means tighter, fresher books.
- **No crank, no keeper.** A trade completes in the trader's own transaction, and makers claim their own fills whenever they like. Drift needs filler bots, Jupiter Perps a keeper for every trade, Mango a crank.
- **Markets run in parallel.** No instruction in one market writes an account of another, so trades and liquidations in different markets run side by side. On Phoenix perpetuals every order writes the same four accounts, so a BTC liquidation waits for a SOL one.
- **Liquidation in one instruction.** It closes the position into the book, checks margin across all of the account's markets, and deleverages the remainder, all in one transaction. Deleveraging follows the path-independent rule of Schlegel and Mamageishvili ([arXiv 2611.26623](https://arxiv.org/abs/2611.26623)), so the outcome does not depend on the order in which traders are deleveraged.
- **Cross margin, up to 10× on the demo market**, with a leverage selector, live liquidation price and one-click close.

## Compute units against the other Solana order books

All books were run on the same local validator, with the same books built through each program's own instructions.

| | OpenBook v2 | Phoenix v1 | Manifest | **AxioPerp** |
|---|---:|---:|---:|---:|
| Place a limit order | 20,702–22,127 | 16,922–18,595 | 8,279–10,876 | **4,360–5,289** |
| Cancel the best order | 8,299–8,521 | 8,445–8,775 | 5,279–5,505 | **3,942–4,867** |
| Market order across 300 prices | fails (fills only 255) | 439,913 | 343,356 | **10,578** |
| Market order through 300 orders at one price | fails | 442,322 | 346,416 | **6,048** |
| Market order fails at | 256 prices | 906 prices | 1,229 prices | **never** |
| Liquidate a position (31 prices × 8 orders) | 1,630,189, over the limit (3 transactions) | 300,678 | 300,854 | **20,773** |

The spot books have no liquidation instruction, so the comparison runs the same work through their own instructions: sell the position into the same book, then pay the makers where the book needs a separate step. AxioPerp's figure also includes margin checked across 8 markets and deleveraging.

Our own worst case, a liquidation that also unwinds 32 open orders across 8 markets, is 83,079 CU: well inside one transaction.

## Try it

1. Open https://axioperp.pages.dev and connect Phantom, Solflare or Backpack, switched to **devnet**.
2. Get a little devnet SOL for fees from https://faucet.solana.com.
3. Click **Get 10,000 test USDC and deposit**.
4. Trade: place limit orders, send market orders, pick a leverage, close the position. Every transaction shows its compute units, with a link to the explorer.
5. **Portfolio** shows equity, positions with liquidation price, open orders and your history; **CU** has the full comparison.

The book is kept alive by bots on a Cloudflare Worker: an oracle, a market maker shaped like the real SOL book, and a taker that sends market orders.

## Built with

- Solana program in Rust (pinocchio), deployed on devnet
- Web app on Cloudflare Pages: TradingView Lightweight Charts, live order book read straight from the program
- Bots on a Cloudflare Worker
