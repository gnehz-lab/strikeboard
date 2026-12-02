# StrikeBoard frontend

Devnet technical demo. Test tokens have no value. No real-money markets.

Vite + React + TypeScript, `@solana/wallet-adapter` (Phantom, Solflare + wallet-standard autodetect),
`@coral-xyz/anchor` 0.31.1, `@pythnetwork/pyth-solana-receiver`. Devnet only (RPC `https://api.devnet.solana.com`,
prices from `https://hermes.pyth.network`); an error banner shows if the RPC genesis isn't devnet.

## Run

```bash
cd app
npm install
npm run dev        # http://localhost:5173
npm run build      # tsc --noEmit + vite build
npm run sync-idl   # re-copy ../target/idl + ../target/types into src/idl/ after program changes
```

Pages (hash routes): `#/` markets, `#/market/<pubkey>` detail (buy / settle with Pyth / void / claim),
`#/portfolio` positions + claim, `#/create` new market. If the program isn't deployed yet, a
"Program not found on devnet" banner is shown instead of markets.

Settlement: after expiry, "Settle with Pyth" fetches the Hermes update for `expiry_ts`, posts it via
`PythSolanaReceiver` (full verification, update accounts closed afterwards) and calls `resolve` in the same tx batch.
Wallet needs devnet SOL (fund it yourself; the app never airdrops).

Screenshot: `screenshots/markets.png` (headless Chrome; shows the program-not-deployed banner since no markets exist yet).
