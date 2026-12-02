# Task 3: StrikeBoard frontend (app/)

Work ONLY inside app/ (another agent is editing scripts/, tests/, programs/ in parallel — don't touch them; read-only is fine).
Rules: devnet only, never read/print any keypair file (keys/, target/deploy/), no airdrop calls, no git remote/push, free endpoints only
(https://api.devnet.solana.com, https://hermes.pyth.network). Commit only app/ files locally with `git add app && git commit` (don't add other paths).

## Stack
Vite + React + TypeScript, @solana/wallet-adapter (Phantom, Solflare; wallet-standard autodetect), @coral-xyz/anchor 0.31.1, @solana/web3.js 1.x.
Copy the IDL from ../target/idl/strikeboard.json and types from ../target/types/strikeboard.ts into app/src/idl/ (add an npm script `sync-idl` that copies them).
Program id CRzXCg7zUqb7jNzhDMQmcvaTxiYgAxJDPSEKmveeUwKf (devnet). Read ../sdk/lib.ts and ../programs/strikeboard/src/lib.rs to learn PDAs/accounts/instructions.
NOTE: Anchor.toml has resolution=false — pass all accounts explicitly in .accounts()/.accountsStrict().
Cluster: devnet only, hardcoded; if the connected wallet/RPC genesis isn't devnet show an error.

## UI
- Top bar on every page, always visible, exact text: "Devnet technical demo. Test tokens have no value. No real-money markets." plus wallet button and cluster badge "devnet".
- Page 1 Markets list: all Market accounts (program.account.market.all()), cards with symbol, question "Will SOL/USD be above $X at HH:MM?", live Hermes price (poll https://hermes.pyth.network/v2/updates/price/latest?ids[]=... every 5s, parse=true), countdown to close/expiry, YES/NO pools and implied odds (pool share) & potential payout multiplier, status badge (Open / Closed-awaiting settlement / Resolved YES|NO / Voided).
- Page 2 Market detail: buy YES / buy NO with SOL amount input (min 0.001), shows estimated payout if wins at current pools; tx confirmation toast with explorer link (https://explorer.solana.com/tx/<sig>?cluster=devnet). After expiry show a "Settle with Pyth" button that resolves permissionlessly: fetch Hermes update for expiry_ts (GET https://hermes.pyth.network/v2/updates/price/{expiry_ts}?ids[]=<feed>) and use @pythnetwork/pyth-solana-receiver PythSolanaReceiver transaction builder (FULL verification, closeUpdateAccounts true) with addPriceConsumerInstructions calling our `resolve`. Show settled price/publish time.
- Page 3 Portfolio: user's Positions (filter by user via memcmp), claimable amount, Claim button (handles Resolved winner / Voided refund), and claimed status.
- Simple "Create market" form (symbol select SOL/BTC/ETH with feed ids: SOL ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d, BTC e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43, ETH ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace; strike prefilled from live price; duration 5/15/60 min; seed both sides).
- "How it works" panel: parimutuel, fully collateralized, no leverage/funding/liquidation, Pyth settlement window rule, void/refund rule.
- Clean, modern dark UI, plain CSS or a tiny lib; no paid services. Must handle program not-yet-deployed gracefully (show "program not found on devnet" banner instead of crashing).
- Node polyfills (Buffer) for Vite as needed.

## Deliver
- `cd app && npm install && npm run dev` works; `npm run build` passes (tsc clean).
- Take a screenshot of the running dev server with headless Chromium/Playwright if available on the box (try `npx playwright` with chromium; if it must download a browser that's ok, free) — save to app/screenshots/markets.png (and detail page if possible). If impossible, say so.
- app/README.md with start steps. Report files + how to run + screenshot paths.
