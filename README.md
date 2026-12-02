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

`resolve` takes a `PriceUpdateV2` account (from `pyth-solana-receiver-sdk = 1.0.1`) and checks:

1. Account is owned by the Pyth Receiver program `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ` and has the right
   discriminator (enforced by `Account<PriceUpdateV2>`).
2. `verification_level == Full` (partially verified updates are rejected).
3. `price_message.feed_id == market.feed_id`.
4. `expiry_ts <= publish_time <= expiry_ts + settle_window_secs`.
   Freshness is **not** checked against the current clock (`get_price_no_older_than` is deliberately not used), so a
   market can be resolved long after expiry by posting a *historical* Hermes update for the window.
5. `now >= expiry_ts`.

Strike vs. price comparison normalizes both to the smaller exponent in i128 (`math::price_strictly_above`).
Anyone may resolve with any valid update inside the window; the first valid one wins (the window is short by design).

Feed ids (hex): SOL/USD `ef0d8b6f…b56d`, BTC/USD `e62df6c8…5b43`, ETH/USD `ff61491a…0ace` — full values in `sdk/lib.ts`.

## Layout

```
programs/strikeboard/src/lib.rs   program
programs/strikeboard/src/math.rs  payout + price comparison (cargo unit tests)
tests/strikeboard.ts              LiteSVM integration tests (clock travel + injected PriceUpdateV2 accounts)
sdk/lib.ts                        TS helpers: PDAs, program/IDL loader, feed ids, strike encoding, PriceUpdateV2 encoder
scripts/build.sh                  anchor wrapper for boxes without rustup (see below)
scripts/toolchain-shim/           cargo / cargo-build-sbf / rustup shims used by build.sh
```

## Build & test

Requirements: anchor-cli 0.31.1, solana-cli 2.2.x (platform-tools v1.48), Rust stable ≥ 1.84, Node ≥ 20.

```bash
npm install
# Machines WITH rustup:
anchor build && anchor test
# This box (NO rustup): the wrapper puts shims on PATH and forwards args to anchor
./scripts/build.sh build
./scripts/build.sh test          # builds, starts solana-test-validator, runs the mocha suite
npm test                         # mocha suite only (LiteSVM; needs target/deploy/strikeboard.so + target/idl)
cargo test -p strikeboard        # Rust unit tests for the math
```

The TS tests run entirely in-process on **LiteSVM** (they do not use the local validator that `anchor test` starts):
they set the clock to time-travel and inject fake `PriceUpdateV2` accounts owned by the receiver program id.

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

## Devnet deploy (placeholder — not done yet)

```bash
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
./scripts/build.sh build
solana program deploy target/deploy/strikeboard.so \
  --program-id target/deploy/strikeboard-keypair.json \
  -u devnet -k keys/devnet-deployer.json
# then once: initialize_config (admin = caller)
```

Program id: `CRzXCg7zUqb7jNzhDMQmcvaTxiYgAxJDPSEKmveeUwKf` (keypair in `target/deploy/`, git-ignored — back it up).
