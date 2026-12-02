#!/bin/bash
# Build + deploy StrikeBoard to DEVNET. Never mainnet.
# Uses keys/devnet-deployer.json (payer/upgrade authority) and keys/strikeboard-program-keypair.json
# (program id CRzXCg7zUqb7jNzhDMQmcvaTxiYgAxJDPSEKmveeUwKf). Keypairs are referenced by path only.
# Env: SKIP_BUILD=1 to reuse target/deploy/strikeboard.so; RPC to override the devnet URL.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="/home/box/.local/share/solana/install/active_release/bin:$HOME/.local/bin:$PATH"

RPC="${RPC:-https://api.devnet.solana.com}"
DEPLOYER=keys/devnet-deployer.json
PROGRAM_KP=keys/strikeboard-program-keypair.json
EXPECTED_ID=CRzXCg7zUqb7jNzhDMQmcvaTxiYgAxJDPSEKmveeUwKf
DEVNET_GENESIS=EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG
SO=target/deploy/strikeboard.so

# Mainnet guard: the RPC must be devnet.
GENESIS=$(solana genesis-hash -u "$RPC")
if [ "$GENESIS" != "$DEVNET_GENESIS" ]; then
  echo "REFUSING: $RPC genesis $GENESIS is not devnet ($DEVNET_GENESIS)" >&2; exit 1
fi

for f in "$DEPLOYER" "$PROGRAM_KP"; do [ -f "$f" ] || { echo "missing $f" >&2; exit 1; }; done
PROGRAM_ID=$(solana-keygen pubkey "$PROGRAM_KP")
if [ "$PROGRAM_ID" != "$EXPECTED_ID" ]; then
  echo "program keypair pubkey $PROGRAM_ID != expected $EXPECTED_ID" >&2; exit 1
fi
DEPLOYER_PK=$(solana-keygen pubkey "$DEPLOYER")

if [ "${SKIP_BUILD:-0}" != "1" ]; then ./scripts/build.sh build; fi
[ -f "$SO" ] || { echo "missing $SO (build failed?)" >&2; exit 1; }

SO_BYTES=$(stat -c %s "$SO")
# ProgramData = 45-byte header + program bytes. Deploy first funds a buffer (~same rent), then
# DeployWithMaxDataLen makes the payer fund ProgramData and refunds the closed buffer afterwards.
# So the PEAK requirement is ~2x rent + write-tx fees; ~1x rent is refunded at the end.
RENT=$(solana rent $((SO_BYTES + 45)) -u "$RPC" | awk '/Rent-exempt minimum/{print $3}')
WRITES=$(( SO_BYTES / 1000 + 10 ))
NEED=$(awk -v r="$RENT" -v w="$WRITES" 'BEGIN{printf "%.4f", 2*r + w*0.000006 + 0.01}')
KEEP=$(awk -v r="$RENT" 'BEGIN{printf "%.4f", r}')
BAL=$(solana balance "$DEPLOYER_PK" -u "$RPC" | awk '{print $1}')

echo "program id : $PROGRAM_ID"
echo "deployer   : $DEPLOYER_PK"
echo "program    : $SO ($SO_BYTES bytes)"
echo "rent       : $RENT SOL (ProgramData) + ~$WRITES write txs"
echo "need       : ~$NEED SOL peak (~$KEEP SOL stays locked as program rent, rest refunded) | balance: $BAL SOL"

if solana program show "$PROGRAM_ID" -u "$RPC" >/dev/null 2>&1; then
  echo "program already deployed -> this is an UPGRADE (needs a temporary buffer of the same size: ~$NEED SOL; refunded after)"
fi
if awk -v b="$BAL" -v n="$NEED" 'BEGIN{exit !(b < n)}'; then
  echo "INSUFFICIENT FUNDS: need ~$NEED SOL, have $BAL SOL. Fund $DEPLOYER_PK on devnet and re-run (SKIP_BUILD=1 to skip the build)." >&2
  exit 2
fi

solana program deploy "$SO" \
  --program-id "$PROGRAM_KP" \
  -u "$RPC" -k "$DEPLOYER" \
  --with-compute-unit-price 1000 \
  --max-sign-attempts 50 \
  --use-rpc

echo
echo "Deployed program id: $PROGRAM_ID"
echo "Explorer: https://explorer.solana.com/address/$PROGRAM_ID?cluster=devnet"
echo "Next: npm run devnet:init && npm run devnet:seed"
