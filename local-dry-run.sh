#!/bin/bash
# Runs the devnet setup, one keeper round and the browser test against a
# fresh local validator. Needs the contract repository next to this one
# (or CONTRACT_DIR) to build and deploy the program.
set -e
export PATH="/root/.local/share/solana/install/active_release/bin:$PATH"
APP="$(cd "$(dirname "$0")" && pwd)"
CONTRACT="${CONTRACT_DIR:-$APP/../solana-perp}"
cd "$CONTRACT"
cargo build-sbf --manifest-path programs/perp/Cargo.toml --features devnet-faucet 2>&1 | grep -E "^error" -A5 || true
LEDGER=$(mktemp -d)
solana-test-validator --reset --quiet --ledger "$LEDGER" >/dev/null 2>&1 &
VPID=$!
trap 'kill $VPID 2>/dev/null; rm -rf "$LEDGER"' EXIT
for i in $(seq 1 30); do solana -u localhost cluster-version >/dev/null 2>&1 && break; sleep 2; done
solana -u localhost airdrop 50 >/dev/null
PID=$(solana-keygen pubkey target/deploy/axiom_perp-keypair.json)
solana -u localhost program deploy --program-id target/deploy/axiom_perp-keypair.json target/deploy/axiom_perp.so >/dev/null
cd "$APP"
export RPC=http://127.0.0.1:8899 MARK_CENTS=7095
node setup.mjs "$PID" | tail -3
node bot.mjs --once
node build.mjs "$RPC"
node page-test.mjs "$RPC"
