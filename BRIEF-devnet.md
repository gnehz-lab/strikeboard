# Task 2: real-Pyth validation + devnet scripts (program side)

Same HARD RULES as BRIEF-program.md (read it again): devnet/local only, never read/print any keypair file (keys/*.json, target/deploy/*.json),
no `solana airdrop`, no remote/push, free endpoints only (https://api.devnet.solana.com, https://hermes.pyth.network). Use ./scripts/build.sh wrappers.
Do NOT deploy (deployer has 0 SOL right now; the devnet RPC faucet is closed). Scripts must be ready to run as soon as it's funded.
Do NOT touch app/ (frontend is being built by another agent in parallel). Commit locally when done.

## A. Validate against REAL Pyth account bytes
A real Full-verified PriceUpdateV2 account exists on devnet: SOL/USD sponsored feed 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE
(owner rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ, 134 bytes; PDA of push oracle pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT with seeds [u16 LE shard 0, feed_id]).
1. Fetch it once with a script (scripts/fetch-fixture.ts) and save to tests/fixtures/sol_usd_price_update.json (pubkey, owner, base64 data). Commit it (it's public data).
2. Add a LiteSVM test that loads these exact bytes, creates a market whose expiry_ts window contains that fixture's publish_time, sets the clock, and resolves.
   Assert the decoded settled price/expo/publish_time match the bytes. Fix the program or sdk/lib.ts fake-account builder if the layout differs.
   Also make the fake builder in sdk/lib.ts produce byte-identical layout to the real account (test: rebuild from decoded fields == original bytes).

## B. Devnet scripts (TypeScript, run with ts-node / tsx; add npm scripts)
Config via env: RPC (default https://api.devnet.solana.com), WALLET (default keys/devnet-deployer.json; load it with Keypair.fromSecretKey in code — never log it).
Refuse to run if RPC genesis hash != devnet genesis (EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG) — mainnet guard.
- scripts/deploy-devnet.sh: build, then `solana program deploy` with --program-id keys/strikeboard-program-keypair.json (backup copy of target/deploy keypair, same id CRzXCg7zUqb7jNzhDMQmcvaTxiYgAxJDPSEKmveeUwKf), -u devnet, -k keys/devnet-deployer.json; print program id + explorer link https://explorer.solana.com/address/<id>?cluster=devnet. Check balance first and print how much SOL is needed.
- scripts/init-config.ts: initialize_config if not exists.
- scripts/seed.ts: create 3–5 short markets (SOL/USD, BTC/USD, ETH/USD; expiries +5 min and +15 min; strike = current Hermes price rounded) with small seed liquidity both sides (e.g. 0.01 SOL each side). Feed ids:
  SOL ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d, BTC e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43, ETH ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace (verify via Hermes /v2/price_feeds).
- scripts/resolve.ts <market>: permissionless resolver. Preferred path: fetch the Hermes update for the market expiry time
  (GET https://hermes.pyth.network/v2/updates/price/{expiry_ts}?ids[]=<feed>  — returns the first update at/after that time) and post it with
  @pythnetwork/pyth-solana-receiver (PythSolanaReceiver.newTransactionBuilder({closeUpdateAccounts:true}) + addPostPriceUpdates (FULL verification, not partially verified) + addPriceConsumerInstructions to call our resolve), then send. Fallback: if the sponsored feed account's current publish_time is inside the window, resolve with it directly.
  If the update's publish_time is outside [expiry, expiry+settle_window] say so clearly.
- scripts/claim.ts <market>, scripts/list.ts (print markets with pools/status).
- scripts/e2e-devnet.ts: full flow on devnet with throwaway generated user keypairs funded by transfer from the deployer (tiny amounts, e.g. 0.05 SOL each; keep their keypairs only in memory, sweep remaining SOL back to deployer at end):
  create market with expiry ~ now+90s (close a bit before), user A buys YES, user B buys NO, wait for expiry, resolve via Hermes+receiver, winner claims, double-claim fails, loser claim fails. Print every tx signature with explorer links and write them to e2e-results/devnet-<timestamp>.json.
- Make the same e2e runnable against a local `solana-test-validator` where possible (clone the Pyth receiver + wormhole programs from devnet with --clone-upgradeable-program rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ and the wormhole core receiver HDwcJBJXjL9FpJ7UBsYBtaDjsBUhuLCUYoz3zr8SWWaQ plus their needed accounts, e.g. wormhole guardian set accounts — figure out which). Local validator airdrop is fine (local only). If cloning is too painful, document and skip, but try: this lets us prove the Hermes posting path end-to-end before devnet SOL arrives. Keep validator ledger in test-ledger/ (gitignored) and kill the validator you started when done.
- Estimate in README the devnet SOL needed for deploy (program size ~358KB) + e2e.
## C. README: update build/test/deploy/demo sections; keep the exact disclaimer line.
Report: files, test counts, whether real-bytes test passed, whether local-validator Hermes e2e passed (signatures), anything uncertain.
