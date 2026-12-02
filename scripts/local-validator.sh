#!/bin/bash
# Start a LOCAL solana-test-validator with StrikeBoard + the Pyth receiver / Wormhole programs cloned from devnet.
# Ledger in test-ledger/ (gitignored). Usage:
#   ./scripts/local-validator.sh start   # starts in background, writes target/local-accounts/env.sh (RPC, PRICE_ACCOUNT)
#   ./scripts/local-validator.sh stop    # kills the validator this script started
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="/home/box/.local/share/solana/install/active_release/bin:$PATH"
LEDGER=test-ledger
PIDFILE=target/local-accounts/validator.pid   # outside the ledger: --reset wipes it
ACCTS=target/local-accounts
PORT="${PORT:-8899}"

# Cloned from devnet (all public):
RECEIVER=rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ        # Pyth Solana Receiver (upgradeable)
WORMHOLE=HDwcJBJXjL9FpJ7UBsYBtaDjsBUhuLCUYoz3zr8SWWaQ        # Wormhole core bridge used by the receiver (upgradeable)
RECEIVER_CONFIG=DaWUKXCyXsnzcvLUyeJRWou8KTn7XtadgTsdhJ6RHS7b # receiver Config PDA ["config"] (guardian program, fee, min sigs)
GUARDIAN_SET_0=C7RmcKdjeFscYSyekkmCjvHcnBQd7qJDkeB9RmRtuB3L  # wormhole GuardianSet PDA ["GuardianSet", 0u32 BE]
GUARDIAN_SET_1=8d9szTd157GKCLcxBqiLUgB7mek3v65rbsy2ErRyjwQ5  # ["GuardianSet", 1] — index used by current Hermes VAAs
TREASURY_0=8hQfT7SVhkCrzUSgBq6u2wYEt1sH3xmofZ5ss3YaydZW      # receiver treasury PDA ["treasury", 0] (fee sink)
SOL_SPONSORED=7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE   # real SOL/USD sponsored PriceUpdateV2 (snapshot)

case "${1:-start}" in
start)
  if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then echo "already running (pid $(cat $PIDFILE))"; exit 0; fi
  [ -f target/deploy/strikeboard.so ] || { echo "build first: ./scripts/build.sh build"; exit 1; }
  mkdir -p "$ACCTS"
  PRICE_ACCOUNT=$(npx tsx scripts/make-local-price.ts "$ACCTS/local-price.json" "${PRICE_LEAD_SECS:-240}")
  nohup solana-test-validator --reset --quiet --ledger "$LEDGER" --rpc-port "$PORT" \
    --url https://api.devnet.solana.com \
    --bpf-program CRzXCg7zUqb7jNzhDMQmcvaTxiYgAxJDPSEKmveeUwKf target/deploy/strikeboard.so \
    --clone-upgradeable-program "$RECEIVER" --clone-upgradeable-program "$WORMHOLE" \
    --clone "$RECEIVER_CONFIG" --clone "$GUARDIAN_SET_0" --clone "$GUARDIAN_SET_1" \
    --clone "$TREASURY_0" --clone "$SOL_SPONSORED" \
    --account "$PRICE_ACCOUNT" "$ACCTS/local-price.json" \
    > "$ACCTS/validator.out" 2>&1 &
  echo $! > "$PIDFILE"
  for i in $(seq 1 90); do
    if solana cluster-version -u "http://127.0.0.1:$PORT" >/dev/null 2>&1; then break; fi
    kill -0 "$(cat $PIDFILE)" 2>/dev/null || { echo "validator exited:"; tail -20 "$ACCTS/validator.out"; exit 1; }
    sleep 1
  done
  sleep "${WARMUP_SECS:-10}"   # let the fresh validator produce a few blocks before clients connect
  printf 'export RPC=http://127.0.0.1:%s\nexport PRICE_ACCOUNT=%s\n' "$PORT" "$PRICE_ACCOUNT" > "$ACCTS/env.sh"
  echo "validator pid $(cat $PIDFILE) on http://127.0.0.1:$PORT"
  echo "injected local PriceUpdateV2 (SOL/USD, publish_time = start + ${PRICE_LEAD_SECS:-240}s): $PRICE_ACCOUNT"
  echo "source $ACCTS/env.sh"
  ;;
stop)
  if [ -f "$PIDFILE" ]; then kill "$(cat "$PIDFILE")" 2>/dev/null || true; rm -f "$PIDFILE"; echo stopped; else echo "not running"; fi
  ;;
*) echo "usage: $0 start|stop"; exit 1;;
esac
