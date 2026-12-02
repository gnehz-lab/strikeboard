# StrikeBoard

Devnet technical demo. Test tokens have no value. No real-money markets.

StrikeBoard is a Solana (Anchor 0.31.1) program for **short-duration crypto price YES/NO markets** —
e.g. *"Will SOL/USD be above $150 at 14:00 UTC?"* — settled permissionlessly from **Pyth** price updates.

- Fully collateralized parimutuel pools in native (devnet) SOL. **No leverage, no funding, no liquidation, no fees.**
- Program id (localnet & devnet): `CRzXCg7zUqb7jNzhDMQmcvaTxiYgAxJDPSEKmveeUwKf` *(not yet deployed to devnet)*

## Mechanism

Each market has a YES pool and a NO pool. Buying a side moves lamports from the user into the market's vault PDA.
After expiry the market is resolved from a Pyth price:

- `price > strike` (strictly) ⇒ **YES** wins. **Tie ⇒ NO.**
- Winners receive `stake * (yes_pool + no_pool) / winning_pool` (u128 math, floored). Losers receive nothing.
- If the winning pool is empty (one-sided market), the market is **Voided** and everyone is refunded their stake.
- If nobody resolves before `expiry_ts + settle_window_secs + VOID_GRACE_SECS` (grace = 3600 s), anyone may call
  `void_market` ⇒ Voided ⇒ refunds. Funds can never get stuck.
- Rounding dust (< 1 lamport per winner) stays in the vault, together with the vault's rent-exempt reserve
  (funded by the market creator at creation, not part of any pool).

## Accounts

| Account | Seeds | Contents |
|---|---|---|
| `Config` | `["config"]` | admin, market_count, paused, bump |
| `Market` | `["market", market_id u64 LE]` | id, creator, feed_id [u8;32], symbol (≤16 B), strike_price i64, strike_expo i32, close_ts, expiry_ts, settle_window_secs, yes_pool, no_pool, status (Open/Resolved/Voided), outcome (Undecided/Yes/No), settled_price/expo/publish_time, created_ts, bump, vault_bump |
| vault | `["vault", market]` | system-owned PDA holding the market's lamports (program signs transfers out with seeds) |
| `Position` | `["position", market, user]` | market, owner, yes_amount, no_amount, claimed, bump |

## Instructions

| Instruction | Who | Notes |
|---|---|---|
| `initialize_config` | anyone, once | caller becomes admin |
| `set_paused(bool)` | admin | blocks only `create_market` and `buy`; never resolve/void/claim |
| `create_market(params)` | anyone (demo) | `close_ts > now`, `expiry_ts >= close_ts`, `expiry_ts - now <= 7 days`, `settle_window_secs ∈ [30, 3600]`, symbol 1..16 bytes, `strike_price > 0`, `|strike_expo| <= 18`. Optional `seed_yes` / `seed_no` (0 or ≥ 0.001 SOL) recorded as the creator's Position. Creator also funds the vault rent reserve. |
| `buy(side, amount)` | anyone | status Open, `now < close_ts`, `amount >= 0.001 SOL`; position created on first buy |
| `resolve` | anyone | see Pyth rules below |
| `void_market` | anyone | only if still Open and `now > expiry_ts + settle_window_secs + 3600` |
| `claim` | position owner | Resolved ⇒ pro-rata payout; Voided ⇒ refund `yes_amount + no_amount`. Zero payout ⇒ `NothingToClaim`; second claim ⇒ `AlreadyClaimed` |
| `close_position` | position owner | reclaim rent once claimed, or if the position can never claim (loser / empty) |

Events: `MarketCreated`, `Bought`, `Resolved`, `Voided`, `Claimed`.

## Pyth settlement rules

`resolve` takes a Pyth `PriceUpdateV2` account (layout from `pyth-solana-receiver-sdk = 1.0.1`) and checks:

1. The account owner is one of the two **official Pyth receiver programs** (hard-coded allowlist
   `ALLOWED_PYTH_RECEIVERS`): `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ` (Pyth Core) or
   `rec2HHDDnjLfj4kE7VyEtFA1HPGQLK33259532cRyHp` (Pyth Core Compatible). Then `PriceUpdateV2::try_deserialize`
   (8-byte discriminator + layout). Any other owner fails with `PriceAccountNotOwnedByReceiver`.
2. `verification_level == Full` (partially verified updates are rejected).
3. `price_message.feed_id == market.feed_id`.
4. `expiry_ts <= publish_time <= expiry_ts + settle_window_secs` (scripts/UI default window: 180 s).
   Freshness is checked against the market window, **not** the current clock.
5. `now >= expiry_ts`.

The receiver used is stored on the market (`settled_receiver`) and emitted in the `Resolved` event.

Strike vs. price comparison normalizes both to the smaller exponent in i128 (`math::price_strictly_above`).
Anyone may resolve with any valid update inside the window; the first valid one wins. **Known limitation:** a resolver can
choose which official in-window update to use (e.g. the core or compat feed, or a later update within the window). The window
is kept short (180 s, ~4-6 push updates) to bound this; the keeper resolves with the earliest in-window update it sees.

Feed ids (hex): SOL/USD `ef0d8b6f…b56d`, BTC/USD `e62df6c8…5b43`, ETH/USD `ff61491a…0ace` — full values in `sdk/lib.ts`.

## Layout

```
programs/strikeboard/src/lib.rs   program
programs/strikeboard/src/math.rs  payout + price comparison (cargo unit tests)
tests/strikeboard.ts              LiteSVM integration tests (clock travel + injected PriceUpdateV2 accounts)
tests/real-pyth.ts                LiteSVM tests against REAL devnet PriceUpdateV2 bytes (fixture)
tests/fixtures/                   sol_usd_price_update.json — real devnet SOL/USD sponsored feed account (public data)
sdk/lib.ts                        TS helpers: PDAs, program/IDL loader, feed ids, strike encoding,
                                  PriceUpdateV2 encoder/decoder (byte-identical to real accounts), formatPrice
scripts/common.ts                 shared script lib: devnet guard, wallet loading, Hermes/receiver resolve, ix wrappers
scripts/*.ts                      devnet/local CLI scripts (see "Devnet")
scripts/deploy-devnet.sh          build + balance check + `solana program deploy` (devnet only)
scripts/local-validator.sh        local solana-test-validator with Pyth receiver + Wormhole cloned from devnet
scripts/build.sh                  anchor wrapper for boxes without rustup (see below)
scripts/toolchain-shim/           cargo / cargo-build-sbf / rustup shims used by build.sh
e2e-results/                      JSON logs (signatures + explorer links) of e2e runs
```

## Build & test

Requirements: anchor-cli 0.31.1, solana-cli 2.2.x (platform-tools v1.48), Rust stable ≥ 1.84, Node ≥ 20 (24 used).

```bash
npm install
# Machines WITH rustup:
anchor build && anchor test
# This box (NO rustup): the wrapper puts shims on PATH and forwards args to anchor
./scripts/build.sh build
./scripts/build.sh test          # builds, starts solana-test-validator, runs the mocha suite
npm test                         # mocha suite only (LiteSVM; needs target/deploy/strikeboard.so + target/idl) — 34 tests
cargo test -p strikeboard        # Rust unit tests for the math
npm run typecheck                # tsc over scripts/, sdk/, tests/
```

The TS tests run entirely in-process on **LiteSVM** (they do not use the local validator that `anchor test` starts):
they set the clock to time-travel and inject `PriceUpdateV2` accounts owned by the receiver program id.

**Real Pyth bytes.** `tests/real-pyth.ts` loads `tests/fixtures/sol_usd_price_update.json` — the exact 134 bytes of
the devnet SOL/USD sponsored feed `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` (owner `rec5EKMG…`, Full
verification) — at its real address, creates a market whose window contains its `publish_time`, resolves, and asserts
`settled_price/expo/publish_time` equal the decoded bytes and the payout is exact. It also checks that
`sdk/lib.ts::encodePriceUpdateV2(decodePriceUpdateV2(bytes)) == bytes` (a Full account is 133 bytes of data + 1 zero
pad byte, because the account is sized for the Partial variant). Refresh the fixture with `npm run fixture:fetch`.

Build notes / pins (see `Cargo.lock`):
- `Cargo.lock` is pinned so all crates build with platform-tools rustc 1.84 (no `edition2024` crates): anchor-* =
  0.31.1, `pyth-solana-receiver-sdk = "=1.0.1"`, `solana-program` 2.3.0 (pythnet-sdk otherwise pulls 4.x and
  anchor-lang 1.x), `blake3` 1.8.2, `ahash` 0.8.12. Avoid `cargo update` without re-checking.
- `Anchor.toml` has `resolution = false`: on this toolchain anchor-syn 0.31.1's IDL seed parser fails
  ("cannot find value `market` in this scope"), so the IDL has no auto-resolved PDAs. Clients pass every account
  explicitly (`accountsStrict`) using the helpers in `sdk/lib.ts`.
- `scripts/build.sh` shims: `cargo-build-sbf` is run with `--no-rustup-override --skip-tools-install`; host builds
  (IDL generation) use the system stable cargo/rustc because the platform-tools rustc (`1.84.1-dev`) is detected as
  nightly by proc-macro2.

## Pyth price sources (important, 2026-12)

- **Hermes now requires a (paid) API key.** Since 2026-08-26 `hermes.pyth.network` returns `401 unauthorized` for every
  price-update endpoint; only metadata like `/v2/price_feeds` is public. StrikeBoard therefore does **not** use Hermes
  by default (no paid APIs, no keys). An optional `PYTH_API_KEY` path is kept in `scripts/resolve.ts` but is off.
- **Default = Pyth's free sponsored push-feed accounts on devnet.** These are `PriceUpdateV2` accounts, Full-verified,
  written by Pyth and readable by anyone (PDA seeds `[u16 LE shard 0, feed_id]`):

  | Feed | Pyth Core Compatible (push `pyt2F414…`, owner `rec2HHDD…`) — **preferred** | Pyth Core (push `pythWSns…`, owner `rec5EKMG…`) |
  |---|---|---|
  | SOL/USD | `7AviUf9nL62mcxNbQGKm4nKDQnPjswo6c5MX4D57HmyE` (fresh) | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` (fresh) |
  | BTC/USD | `APgzQGGdv2qCgBkX6aHVkrGePtBVDDg68GiqaM7rmtf5` (fresh) | `4cSM2e6r…` (stale on devnet) |
  | ETH/USD | `7odryi4WfoMFHtv2eubdMgP1pqQMmdiXSK1N2tqZ2nRH` (fresh) | `42amVS4K…` (stale on devnet) |

  Measured on 2026-12-02: updates roughly every 30-45 s.
- **Keeper.** A push account only holds the latest price, so resolution must happen inside the window.
  `npm run devnet:keeper` (scripts/keeper.ts) polls every 3 s and resolves each expired market with the first in-window
  update; the UI "Settle with Pyth" button does the same. If nobody resolves in time, anyone can `void_market` after
  `expiry + window + 1 h` and every stake is refunded — funds can never get stuck.
- Live prices in the UI come from the same on-chain accounts (`getMultipleAccountsInfo` + `onAccountChange`).

## Devnet

All scripts: `RPC` (default `https://api.devnet.solana.com`), `WALLET` (default `keys/devnet-deployer.json`, loaded
in-process with `Keypair.fromSecretKey`, never printed). Every script checks the genesis hash and **refuses to run
unless it is devnet** (`EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`) or a localhost test validator; mainnet is
always refused. Markets can be passed as pubkey or numeric id.

```bash
npm run devnet:deploy                # build, show balance + SOL needed, deploy with keys/strikeboard-program-keypair.json
SKIP_BUILD=1 npm run devnet:deploy   # reuse target/deploy/strikeboard.so
npm run devnet:init                  # initialize_config if missing (caller = admin)
npm run devnet:seed                  # SOL/USD (+BTC/ETH if priced) markets, +5/+15 min, strike = price rounded, 0.01 SOL/side
npm run devnet:list                  # markets with pools / status / phase
npm run devnet:resolve -- <market> [--wait]   # permissionless; Hermes+receiver, else sponsored feed
npm run devnet:claim -- <market> [--close]    # claim winnings/refund for WALLET, optionally close position
npm run devnet:void -- <market>               # after expiry + window + 1h grace
npm run devnet:e2e                   # full flow with throwaway users (see below)
```

**resolve.ts** — (1) `GET {HERMES_URL}/v2/updates/price/{expiry_ts}?ids[]=<feed>` (first update at/after expiry). If
its `publish_time` is outside `[expiry, expiry + window]` it says so explicitly; otherwise it is posted with
`@pythnetwork/pyth-solana-receiver`: `newTransactionBuilder({closeUpdateAccounts: true})` →
`addPostPriceUpdates` (**Full** verification: encoded VAA + all guardian signatures, never the partially-verified
variant) → `addPriceConsumerInstructions` (our `resolve`) → close the temporary accounts. (2) Fallback: an existing
receiver-owned account (`PRICE_ACCOUNT` env or the sponsored feed) whose current `publish_time` is in the window.

**e2e-devnet.ts** — creates a SOL/USD market (expiry ≈ now+90 s, close 20 s earlier, strike = current price), funds
two throwaway in-memory keypairs (0.05 SOL each, by transfer from the deployer), A buys YES 0.02, B buys NO 0.02, waits,
resolves, the winner claims (asserts payout = 0.04 SOL), double-claim → `AlreadyClaimed`, loser claim →
`NothingToClaim`, closes both positions, and sweeps all user lamports back (also on failure). Every signature +
explorer link is printed and written to `e2e-results/<cluster>-<timestamp>.json`. Tie (price == strike) ⇒ NO.

### Local validator (proves the flow before devnet SOL arrives)

```bash
./scripts/build.sh build
npm run local:validator          # solana-test-validator, ledger in test-ledger/ (gitignored), clones from devnet:
                                 #   rec5EKMG… receiver + HDwcJBJX… wormhole (upgradeable programs), receiver config
                                 #   DaWUKXCy…, GuardianSet 0 C7RmcKdj… and 1 8d9szTd1…, treasury[0] 8hQfT7SV…,
                                 #   SOL sponsored feed 7UVimffx…; loads strikeboard.so at its program id; injects a
                                 #   PriceUpdateV2 built from the real fixture with publish_time = start + 240 s.
npm run local:e2e                # full e2e (funder = in-memory key airdropped by the LOCAL validator)
npm run local:wormhole-check     # posts a live guardian-signed VAA through the cloned Wormhole (FULL verification)
npm run local:validator:stop
```

Locally the price comes from the injected account (a test validator's clock cannot be rewound to a cloned account's
`publish_time`). The Wormhole/receiver posting path is checked with `local-wormhole-check.ts`: without a key it posts
the public `publisher_stake_caps` update's VAA (same accumulator/VAA format, real guardian set 1 signatures) through
`init_encoded_vaa → write_encoded_vaa → verify_encoded_vaa_v1` and asserts the encoded VAA is `Verified`; with
`PYTH_API_KEY` it posts a real SOL/USD price update with Full verification.

### Devnet SOL budget

Rent figures are from `solana rent -u devnet` (devnet rent is currently lower than the classic 0.00089 SOL minimum).

| Item | SOL |
|---|---|
| Program deploy (357,880-byte .so) — **peak** (buffer + ProgramData both funded during deploy) | ~1.86 |
| …of which stays locked as ProgramData rent (rest refunded when the buffer closes) | ~0.92 |
| `initialize_config` (Config rent) | ~0.0005 |
| Seed: per market (market 0.0008 + vault 0.0003 + creator position 0.0006 rent + 0.02 seed; seed is claimable) | ~0.022 |
| Seed run (2 SOL/USD markets without key; up to 5 with a Hermes key) | 0.045–0.11 |
| e2e run: needs ≥ 0.11 in the wallet; net cost measured on the local validator **0.0059** (classic rent; devnet ≈ 0.002) | ≤ 0.006 |
| Hermes path per resolve: temporary encoded VAA + price update rent (refunded on close) + fees | ~0.01 temp |

**Recommended: fund the deployer with ≥ 2.1 SOL** (≈ 1.0 SOL remains after deploy for init/seed/e2e/demo).

## Threat model

What StrikeBoard defends against, and how (all enforced on-chain in `programs/strikeboard/src/lib.rs`):

| Threat | Defence | Test |
|---|---|---|
| Fake / forged price account | `resolve` accepts only accounts **owned by the two official Pyth receiver programs** (`rec5EKMG…`, `rec2HHDD…`) with the `PriceUpdateV2` discriminator; anything else → `PriceAccountNotOwnedByReceiver` / `AccountDiscriminatorMismatch` | strikeboard.ts, real-pyth*.ts |
| Partially verified Wormhole update | `verification_level == Full` required → `PriceNotFullyVerified` | both receivers tested |
| Wrong asset | `feed_id` must equal the market's feed → `FeedIdMismatch` | ✓ |
| Stale or early price (staleness) | `publish_time` must be in `[expiry_ts, expiry_ts + settle_window]` (window 30–3600 s; default 180 s) → `PublishTimeOutsideWindow`; resolve before expiry → `NotExpired` | ✓ |
| Noisy / unreliable price | **Confidence check:** `conf ≤ price × 1%` (`MAX_CONF_BPS = 100`) → `PriceConfidenceTooWide`; `price > 0` → `InvalidPrice`. Observed devnet conf ≈ 0.01–0.1 % | ✓ |
| Re-settlement / outcome flip | `resolve` requires `status == Open` → `MarketNotOpen`; outcome is final | ✓ |
| Claiming someone else's winnings | Position PDA = `["position", market, user]` with `user: Signer`; mismatched user/position → `ConstraintSeeds`; unsigned claim rejected | ✓ signer test |
| Draining another market's vault | Vault PDA = `["vault", market]` checked by seeds → `ConstraintSeeds` | ✓ |
| Double claim / double refund | `position.claimed` flag → `AlreadyClaimed` | ✓ (local + devnet) |
| Loser claim | payout 0 → `NothingToClaim` | ✓ |
| Integer overflow | all pool/position arithmetic uses `checked_*` (→ `MathOverflow`), payout in u128, `overflow-checks = true` in release profile; price/strike comparison in i128 with bounded exponents | cargo unit tests |
| Vault rent drain | vault rent-exempt minimum is paid by the creator outside both pools, so payouts can never take the vault below rent | ✓ (vault == rent after all claims) |
| Funds stuck (nobody settles / oracle down / conf too wide) | permissionless `void_market` after `expiry + window + 1 h` → full refunds; one-sided winner pool → `Voided` at resolve → full refunds | ✓ (local + devnet) |
| Admin abuse | the only admin power is `set_paused` (blocks *new* markets and buys). Admin **cannot** resolve, void early, move funds or change outcomes | ✓ |
| Leverage / liquidation risk | none exist: fully collateralised; max loss = stake | by design |

## Limitations

- **Devnet technical demo only.** Test tokens have no value. No real-money markets. Not audited.
- **Settlement-window dependence.** Hermes (historical signed prices) now needs a paid key, so settlement uses Pyth's free
  push-feed accounts, which only hold the latest price. A market must be resolved within its window (default 180 s,
  ~4–6 Pyth updates); the keeper does this automatically. If missed → void + full refund after 1 h.
- **Resolver choice inside the window.** Any official, fully verified, in-window update is accepted, so a resolver can
  pick between in-window updates (core vs compat feed, or a later update in the window). The short window bounds this.
  A production version would pin "first update at/after expiry" (e.g. require `prev_publish_time < expiry_ts`) and use
  Hermes/benchmarks for historical proofs.
- **Upgradeable program.** The upgrade authority is the devnet deployer key (single key). A production deployment
  would use a multisig or make the program immutable.
- **Parimutuel UX.** Payout depends on final pools; a one-sided market resolves to `Voided` (refund). Creators can seed
  both sides. No fees, no order book, no early exit (no selling a position before expiry).
- **Feeds.** SOL/USD, BTC/USD, ETH/USD only (fresh devnet push feeds). `create_market` accepts any feed id; the UI and
  scripts restrict to these three.
- **Rounding.** Floor division; dust stays in the vault.

## Deployed on devnet

- Program id: `CRzXCg7zUqb7jNzhDMQmcvaTxiYgAxJDPSEKmveeUwKf` — <https://explorer.solana.com/address/CRzXCg7zUqb7jNzhDMQmcvaTxiYgAxJDPSEKmveeUwKf?cluster=devnet>
- Deploy tx: <https://explorer.solana.com/tx/5TirWenqQRUo9H6dRTqXAv8JWBh8VebTriM29MFo9pCEMi63L3BHtnL8KHnBaWUuBCMM8ZQL4YR2kWP5TXs3M5x7?cluster=devnet>
- Config PDA: `EoZnpuAEi7iNCWUixYitU4yyBr4wMbfNU6wdRitQv9Fn` (init tx 3eufDm9R…)
- Seeded markets (SOL/BTC/ETH, +5/+15 min): `Cb98b36G…`, `FZt3ckmC…`, `944DWMS4…`, `2a1Us1HZ…`, `3CC21cZS…`, `D8qLXav2…`
- Devnet e2e (create → buy YES/NO → keeper settles from Pyth push feed → winner claims → double/loser claim fail): market
  `3irzSVzAC8LnWR1GpDorAFQPRtpvpcEiztCiMCHa3RHE`, full signatures in `e2e-results/devnet-2026-12-02T02-27-41-396Z.json`
  (settle tx <https://explorer.solana.com/tx/27E777cx5tij4LnAW6RgL3nrR6KYdDLskheKoMf9TAS4ekGAYs4nTuZ99gymaJ4xwzVNtCQZMWEy14y7dwPiNvoH?cluster=devnet>).
- Frontend: `cd app && npm install && npm run dev` → http://localhost:5173 (devnet). Screenshots in `app/screenshots/devnet-*.png`.
- Demo: keep `npm run devnet:keeper` running so expired markets get settled inside their 180 s window.

Program keypair: `target/deploy/strikeboard-keypair.json`, backed up at `keys/strikeboard-program-keypair.json` (git-ignored).

## Demo video (draft, local only)

A ~2:00 English walkthrough lives at
`/workspace/contests/solana-pm/submission-draft/video/strikeboard-demo.mp4`
(1280×800, H.264 + AAC). It is a draft: not uploaded, not the official submission until g approves.

It was recorded headlessly with this box's Playwright Chromium (no desktop browser, no MetaMask, no real wallet)
against **devnet**, with English narration from the free local Piper voice `en_US-lessac-medium`. The exact
disclaimer — *Devnet technical demo. Test tokens have no value. No real-money markets.* — is on the title card,
the end card, the app's top bar, and the caption bar.

**What the cut shows (≈2:00, not 3:00):** title + disclaimer → markets list and live Pyth prices → How it works
(fully collateralized, no leverage) → connect the demo test wallet and buy YES (0.01 SOL) → create a 5-minute
market in the UI → after expiry, Settle with Pyth (Resolved YES, settled price) → claim from Portfolio → a second
claim is rejected on-chain (`AlreadyClaimed`) → on-chain safety-checks slide → end card with the program id.

Captions sit in a reserved **128 px black bar at the bottom of the 1280×800 frame**. The page is padded so
buttons and toasts stay above the bar and are never covered. There is no terminal in the video. A Solana
Explorer clip was attempted and skipped (the toast's explorer link was not still on screen at the end of the last act).

### Demo mode (`VITE_DEMO_WALLET=1`, off by default)

When the frontend is started with `VITE_DEMO_WALLET=1`, it:

- Shows a yellow badge: `DEMO MODE · test wallet · no real funds`.
- Offers only one wallet adapter, labelled **Demo Test Wallet (devnet only)** — not Phantom or Solflare.
- Reads the secret at runtime from `window.__STRIKEBOARD_DEMO_KEY__`, which the recorder injects. The key is a
  throwaway devnet wallet at `keys/test-wallets/demo.json` (mode 600, git-ignored). It is **never** in the repo,
  the bundle, or any committed file.
- Adds a "Demo: try claiming again" button on a claimed position, so the video can show `AlreadyClaimed` without a real second wallet.

Ordinary `npm run dev` does not enable this.

### Re-recording

Needs a venv with `piper-tts` and `playwright` (this box: `/workspace/contests/solana-pm/video-work/venv`),
the Piper voice under `video-work/voices/`, and the demo dev server:

```bash
cd app && VITE_DEMO_WALLET=1 npm run dev -- --port 5391
# in another shell:
./scripts/demo-video/run_all.sh   # prep a short-expiry market, record, then compose.py writes the mp4
```

`scripts/demo-video-prep.ts` tops up the test wallet from the deployer, creates a SOL/USD market with the strike
a little under spot (so YES wins), and adds it to the keeper skip list so the on-screen Settle click does the work.

