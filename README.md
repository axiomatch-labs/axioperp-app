# AxioPerp app

The devnet site at https://axioperp.pages.dev and its keeper. The program
itself lives in `axiomatch-labs/solana-perp`.

| Path | What |
|---|---|
| `site/` | Trade, Docs and CU pages. `node build.mjs` fills them with `devnet.json`, `numbers.json` and `gas.json` into `demo/`. |
| `keeper/` | Cloudflare Worker, every minute: sets the SOL-PERP mark from Pyth and keeps the maker's quotes around it. Keys are Worker secrets `ADMIN_KEY` and `MAKER_KEY`. |
| `bot.mjs`, `common.mjs` | The same keeper as a local loop. |
| `setup.mjs` | Creates the devnet market (once). |
| `gas-stats.mjs` | Compute units of recent devnet instructions, into `gas.json`. |
| `page-test.mjs` | Drives the built site in a headless browser with a test wallet. |
| `local-dry-run.sh` | Everything above against a local validator (needs the contract repository next to this one). |

```bash
npm install
npm run deploy          # build the site and publish it to Cloudflare Pages
npm run keeper:deploy   # publish the keeper Worker
```

Keys (`maker.json`, the admin keypair) are never committed.
