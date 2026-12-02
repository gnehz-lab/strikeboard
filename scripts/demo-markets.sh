#!/bin/bash
# One-click live-demo setup (devnet only). Devnet technical demo. Test tokens have no value. No real-money markets.
# Creates SOL/BTC/ETH markets expiring in 15, 20 and 30 minutes (strike = live Pyth push-feed price, rounded),
# 0.005 SOL seed on each side, 180 s settle window; then makes sure exactly one keeper is running.
# Env overrides: DEMO_MINUTES (default 15,20,30), DEMO_FEEDS (default SOL/USD,BTC/USD,ETH/USD), DEMO_SEED_LAMPORTS (5000000).
# Cost: ~0.012 SOL per market (seed is claimable back after settlement + ~0.002 rent/fees).
set -euo pipefail
cd "$(dirname "$0")/.."
unset RPC  # always devnet (scripts refuse anything that is not devnet/localhost anyway)
SEED_MINUTES="${DEMO_MINUTES:-15,20,30}" SEED_FEEDS="${DEMO_FEEDS:-SOL/USD,BTC/USD,ETH/USD}" \
  SEED_LAMPORTS="${DEMO_SEED_LAMPORTS:-5000000}" node_modules/.bin/tsx scripts/seed.ts
if pgrep -f "tsx scripts/keeper.ts" >/dev/null; then
  echo "keeper already running (pid $(pgrep -f 'tsx scripts/keeper.ts' | head -1))"
else
  mkdir -p target
  setsid nohup node_modules/.bin/tsx scripts/keeper.ts >> target/keeper-devnet.out 2>&1 < /dev/null &
  sleep 2; echo "keeper started (pid $(pgrep -f 'tsx scripts/keeper.ts' | head -1)); log: e2e-results/keeper.log"
fi
echo "Frontend: cd app && npm run dev  ->  http://localhost:5173"
