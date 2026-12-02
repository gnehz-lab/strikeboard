# Task 4: settle from free on-chain Pyth push feeds (no Hermes), BTC/ETH support, keeper, frontend update

Same HARD RULES as BRIEF-program.md (re-read). Hermes needs a paid API key now => we must NOT use Hermes at all in the default path
(no new keys, no paid APIs). Keep the optional PYTH_API_KEY Hermes code path in scripts but default off; in the frontend REMOVE Hermes usage entirely.

## Findings (verified on devnet just now)
- Pyth "Core" push program pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT (accounts owned by receiver rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ):
  SOL/USD fresh (~30s updates); BTC, ETH stale (days old).
- Pyth "Core Compatible" push program pyt2F414BA6dPttK6RddPZUdHfapoBN24GL5wbrPCou (accounts owned by receiver rec2HHDDnjLfj4kE7VyEtFA1HPGQLK33259532cRyHp,
  same 134-byte PriceUpdateV2 layout, same discriminator 22f123639d7ef4cd, Full verification):
  SOL 7AviUf9nL62mcxNbQGKm4nKDQnPjswo6c5MX4D57HmyE, BTC APgzQGGdv2qCgBkX6aHVkrGePtBVDDg68GiqaM7rmtf5, ETH 7odryi4WfoMFHtv2eubdMgP1pqQMmdiXSK1N2tqZ2nRH — all fresh (~45s or better).
  PDA seeds: [u16 LE shard 0, feed_id] under the push program. scratch/poll.js shows how I polled them (read-only).

## Program change (opus-level care; this is the money path)
- `resolve` must accept a PriceUpdateV2 owned by EITHER official receiver: rec5EKMG... or rec2HHDD... (hard-coded allowlist, nothing else).
  Implement with an UncheckedAccount/AccountInfo + explicit owner check against the allowlist + PriceUpdateV2::try_deserialize (discriminator check), keep all existing checks
  (Full verification, feed_id match, publish_time in [expiry, expiry+window]). Store which receiver was used in the Resolved event (optional field on market is fine).
- Consider re-checking the window semantics: keep [expiry_ts, expiry_ts + settle_window]. Default settle_window used by scripts/UI = 180s.
- Add tests: rec2-owned account resolves; account owned by any other program (e.g. a random program id, or system) rejected; existing tests still pass.
  Also a real-bytes fixture from the rec2 BTC account (tests/fixtures/btc_usd_price_update_compat.json).
- Rebuild IDL/types; `./scripts/build.sh test` green.

## Scripts
- sdk/lib.ts: helper `pushFeedAccount(feedId, which: 'core'|'compat')`; default for SOL/BTC/ETH = compat program accounts (fallback core for SOL).
- resolve.ts: default path = read push account; if publish_time in window resolve with it; with --wait poll every 3s until an in-window update appears or window passes (then explain void path).
- scripts/keeper.ts: long-running devnet keeper: every ~3s list markets; for each Open market past expiry, resolve as soon as an in-window push update exists; void markets past grace. Log signatures to e2e-results/keeper.log. Safe to run with deployer wallet (it only pays fees).
- seed.ts: SOL/BTC/ETH markets using push-account price for strike (round sensibly), expiries +5/+15 min.
- e2e-devnet.ts: use push-feed path (no Hermes), BTC or SOL. Must work with ~1 SOL left after deploy.
- Verify on LOCAL validator: clone rec2 receiver program + one compat push account? (clock issue means injected account as before is OK). Re-run local e2e and record signatures.

## Frontend (app/)
- Live prices: read the push accounts via connection.getAccountInfo / onAccountChange (decode with the sdk decoder; copy needed bits into app/src), no Hermes.
- "Settle with Pyth" button: resolve using the push account when an in-window update exists; show "waiting for next Pyth update…" while polling; after window passes show void option after grace.
- Create market: strike prefilled from push-account price; settle window 180s.
- Copy refreshed IDL (`npm run sync-idl`), `npm run build` must pass.
- Try screenshots again with headless Chromium (playwright) of markets list + a market detail page (use a route the app actually supports; if hash routing failed before, make routes work via ?market=<pubkey> or similar). Since program isn't deployed, you can point the app at a local validator via VITE_RPC=http://127.0.0.1:8899 (add that env option, default devnet; the genesis check must allow localhost only when VITE_RPC is localhost) with the program deployed locally + seeded markets, to capture realistic screenshots. Save to app/screenshots/. Kill any validator you start.

## Docs
README: explain Hermes now requires paid key, so StrikeBoard settles from Pyth's free sponsored push-feed accounts (both official receivers), the keeper, and the honest limitation (resolution must happen within the settle window, else void+refund after grace; resolver can choose any official in-window update — document as known limitation/tradeoff). Keep exact disclaimer line.
Commit locally. Report concisely: changes, test counts, local e2e signatures, screenshot paths, open issues.
