# Task: StrikeBoard Anchor program + local tests (milestone 1)

You are working in /workspace/contests/solana-pm/strikeboard (local git repo, NO remote; never add a remote, never git push).
Toolchain already installed: anchor-cli 0.31.1 at ~/.local/bin/anchor, solana-cli 2.2.20 at
/home/box/.local/share/solana/install/active_release/bin (add to PATH), node 24, cargo/rustc 1.85.
Box RAM is tight (~3GB free): build with CARGO_BUILD_JOBS=2.

## HARD RULES
- Devnet/local only. Never mainnet. No paid RPCs/APIs. Only free public endpoints (api.devnet.solana.com, hermes.pyth.network).
- NEVER read, print, cat, or copy keys/*.json or any keypair / mnemonic / wallet file. The deployer keypair is
  keys/devnet-deployer.json (pubkey BRRfvCXCXDguE8GDmwFLYpWRG3HGrmvhvYu7MJXzCuEP) — reference it only by path.
  Do NOT read ~/.config/solana/id.json or any other wallet. For program keypair, generate target/deploy/strikeboard-keypair.json via anchor (keys sync) — fine, never print it.
- No leverage, no funding rates, no liquidation. Fully collateralized only.
- Do NOT deploy to devnet yet (I will do that). Do not run `solana airdrop`.
- Do not touch anything outside this repo. Commit to local git when done (git config user.name "strikeboard-dev", user.email "dev@localhost" locally in repo).

## Product (方案 A)
Short-duration crypto price YES/NO markets, e.g. "Will SOL/USD be above $X at time T?". Settled automatically by Pyth.
Mechanism: parimutuel pools. Collateral = native devnet SOL (lamports) held in a per-market vault PDA.

### Accounts
- `Config` (PDA ["config"]): admin pubkey (initializer), market_count, optional paused flag. Keep it simple.
- `Market` (PDA ["market", market_id u64 LE]): creator, feed_id [u8;32] (Pyth price feed id), symbol (short string, e.g. "SOL/USD", <=16 bytes),
  strike_price i64 + strike_expo i32 (store strike in the same exponent as the Pyth price, or store as i64 with expo, and compare correctly
  by normalizing exponents), close_ts (trading stops), expiry_ts (settlement observation time; close_ts <= expiry_ts),
  settle_window_secs (e.g. 120: valid Pyth publish_time must be in [expiry_ts, expiry_ts + settle_window]),
  yes_pool u64, no_pool u64, status (Open / Resolved{outcome} / Voided), outcome (Yes/No), settled_price i64, settled_expo, settled_publish_time,
  bump, vault_bump.
- vault PDA ["vault", market] — SystemAccount holding lamports (or keep lamports on a dedicated PDA; whichever is cleanest & safe).
- `Position` (PDA ["position", market, user]): yes_amount u64, no_amount u64, claimed bool.

### Instructions
- `initialize_config`
- `create_market(params)`: anyone can create (demo). Validate: close_ts > now, expiry_ts >= close_ts, expiry - now <= some max (e.g. 7 days), settle_window in [30, 3600].
  Optional creator seed liquidity on both sides (seed_yes, seed_no lamports) so the pool is never one-sided — recorded as the creator's Position.
- `buy(side: Yes|No, amount)`: only while now < close_ts and status Open; min amount (e.g. 0.001 SOL); transfer lamports user -> vault; update pools and position. checked math.
- `resolve`: permissionless. Takes a Pyth `PriceUpdateV2` account (pyth-solana-receiver-sdk = "1.0.1", compatible with anchor 0.31.1;
  receiver program rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ on devnet). Must check: account owned by receiver program (Account<PriceUpdateV2> does this),
  verification_level == Full, price_message.feed_id == market.feed_id, publish_time in [expiry_ts, expiry_ts + settle_window].
  Do NOT use get_price_no_older_than against the current clock (resolve may happen long after expiry using a historical Hermes update);
  instead validate publish_time against the market window directly. outcome = YES if price > strike (strictly above; document tie => NO).
  If winning pool is 0 => status Voided (everyone refunded).
  If pyth dep causes build problems, you may parse PriceUpdateV2 manually (owner check + 8-byte discriminator + borsh layout) — document it.
- `void_market`: permissionless after expiry_ts + settle_window + grace (e.g. 1 hour... make grace a constant, document) if still unresolved -> Voided (refund path), so funds never get stuck.
- `claim`: if Resolved: payout = position.winning_amount * (yes_pool+no_pool) / winning_pool (u128 math, floor). If Voided: refund yes_amount+no_amount. Set claimed=true; second claim must fail. Transfer from vault with PDA signer. Losers get 0 (claim with 0 payout should error or just mark claimed — choose error `NothingToClaim`).
  Rounding dust stays in vault (document). Optionally `close_position` to reclaim rent — not required.
- No protocol fee (keep 0) to keep it simple.
- Emit events (MarketCreated, Bought, Resolved, Claimed, Voided).
- Clear error codes.

## Tests (must pass with `anchor test`)
Use TypeScript tests. Because resolve needs a Pyth PriceUpdateV2 account and time travel, use LiteSVM (`anchor-litesvm`/`litesvm` npm) or `solana-bankrun` + `anchor-bankrun`
so you can (a) set the clock and (b) inject a fake PriceUpdateV2 account owned by the receiver program id with correct discriminator & layout.
Cover: create market, buy YES and NO from two users, resolve with valid price (both outcomes), claim winners correct amounts, loser cannot claim,
double-claim fails, buy after close fails, resolve before expiry fails, resolve with wrong feed id fails, publish_time outside window fails,
partial verification fails, one-sided pool -> voided & refunds, void_market after grace and refunds.
If `anchor test` with a local validator is awkward, make `anchor test --skip-local-validator` or a `npm test` path work and document; but
ideally `anchor test` runs green. Also add `cargo` unit tests for payout math if handy.

## Also produce
- Anchor.toml with [programs.localnet] and [programs.devnet] set to the same generated program id (run `anchor keys sync`).
- `app/` NOT needed now (frontend is a later task). Put a small TS client helper in `sdk/` or `scripts/lib.ts` (PDAs, IDL load) for later scripts.
- README.md first line under title must contain exactly: Devnet technical demo. Test tokens have no value. No real-money markets.
  Include: what it is, mechanism, accounts/instructions, Pyth settlement rules, build & test steps, (placeholder) devnet deploy steps & program id.
- Report at the end: files, test results summary (number passing), program id, anything uncertain.
