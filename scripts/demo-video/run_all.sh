#!/bin/bash
cd /workspace/contests/solana-pm/strikeboard
PREP=$(npx tsx scripts/demo-video-prep.ts 100 120 | tail -1)
echo "PREP $PREP"
cd /workspace/contests/solana-pm/video-work
rm -rf rec
./venv/bin/python record.py "$PREP"
echo "RECORD EXIT $?"
