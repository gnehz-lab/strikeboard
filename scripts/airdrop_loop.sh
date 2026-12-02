#!/bin/bash
# Devnet-only faucet retry loop with backoff. Stops when balance >= TARGET SOL.
export PATH="/home/box/.local/share/solana/install/active_release/bin:$PATH"
cd "$(dirname "$0")/.."
KP=keys/devnet-deployer.json
TARGET=${TARGET:-6}
SLEEP=60
while true; do
  BAL=$(solana balance -u devnet -k $KP 2>/dev/null | awk '{print $1}')
  echo "$(date '+%F %T') balance=$BAL"
  awk "BEGIN{exit !($BAL >= $TARGET)}" && { echo reached; exit 0; }
  for AMT in 2 1 0.5; do
    if solana airdrop $AMT -u devnet -k $KP >/dev/null 2>&1; then echo "$(date '+%T') airdrop $AMT ok"; SLEEP=60; break; fi
  done
  sleep $SLEEP; SLEEP=$(( SLEEP*2 > 1200 ? 1200 : SLEEP*2 ))
done
