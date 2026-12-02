// Create short demo markets (SOL/BTC/ETH; expiries +5 and +15 min; strike = current Pyth push-feed price,
// rounded) with 0.01 SOL seed liquidity on each side and a 180s settle window. Feeds without a fresh push
// account are skipped. Env: SEED_LAMPORTS (default 10_000_000 = 0.01 SOL per side),
// SEED_FEEDS (default "SOL/USD,BTC/USD,ETH/USD"), SEED_MINUTES (default "5,15").
import {
  DEFAULT_SETTLE_WINDOW_SECS, FEEDS, addrLink, chainNow, connect, createMarket, currentPrice, describeMarket, ensureConfig,
  formatPrice, main, roundPrice, sol, txLink,
} from "./common";

/** Rounding step in whole USD: strikes land on round numbers near spot. */
const STEP: Record<string, number> = { "SOL/USD": 1, "BTC/USD": 100, "ETH/USD": 10 };

main(async () => {
  const ctx = await connect();
  const seed = Number(process.env.SEED_LAMPORTS ?? 10_000_000);
  const feeds = (process.env.SEED_FEEDS ?? Object.keys(FEEDS).join(",")).split(",");
  const minutes = (process.env.SEED_MINUTES ?? "5,15").split(",").map(Number);
  const bal = await ctx.connection.getBalance(ctx.wallet.publicKey);
  console.log(`wallet ${ctx.wallet.publicKey.toBase58()} balance ${sol(bal)}`);
  const cfgSig = await ensureConfig(ctx);
  if (cfgSig) console.log(`initialized config: ${txLink(cfgSig)}`);

  let created = 0;
  for (const sym of feeds) {
    const feed = FEEDS[sym as keyof typeof FEEDS];
    if (!feed) throw new Error(`unknown feed ${sym}`);
    const p = await currentPrice(ctx.connection, feed);
    console.log(`${sym}: ${p ? `${formatPrice(p.price, p.expo)} (${p.source})` : "NO FRESH PUSH FEED — skipping"}`);
    if (!p) continue;
    const strike = roundPrice(p.price, p.expo, STEP[sym] ?? 1);
    for (const mins of minutes) {
      const now = await chainNow(ctx.connection);
      const expiry = now + mins * 60;
      const { market, sig } = await createMarket(ctx, {
        feedHex: feed, symbol: sym, strikePrice: strike, strikeExpo: p.expo,
        closeTs: expiry - 60, expiryTs: expiry, settleWindowSecs: DEFAULT_SETTLE_WINDOW_SECS, seedYes: seed, seedNo: seed,
      });
      created++;
      console.log(describeMarket(market, await ctx.program.account.market.fetch(market)));
      console.log(`  tx ${txLink(sig)}\n  ${addrLink(market)}`);
    }
  }
  console.log(`created ${created} market(s). Run the keeper to settle them: npm run keeper`);
});
