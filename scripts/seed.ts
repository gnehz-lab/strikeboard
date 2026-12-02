// Create short demo markets (SOL/BTC/ETH; expiries +5 and +15 min; strike = current price rounded) with
// 0.01 SOL seed liquidity on each side. Feeds without a usable price source are skipped (see README).
// Env: SEED_LAMPORTS (default 10_000_000 = 0.01 SOL per side), SEED_FEEDS (default "SOL/USD,BTC/USD,ETH/USD").
import {
  FEEDS, addrLink, chainNow, connect, createMarket, currentPrice, describeMarket, ensureConfig, formatPrice, main, roundPrice, sol, txLink,
} from "./common";

const STEP: Record<string, number> = { "SOL/USD": 1, "BTC/USD": 100, "ETH/USD": 10 };
const PLAN: [string, number][] = [
  ["SOL/USD", 5], ["SOL/USD", 15], ["BTC/USD", 5], ["BTC/USD", 15], ["ETH/USD", 15],
];

main(async () => {
  const ctx = await connect();
  const seed = Number(process.env.SEED_LAMPORTS ?? 10_000_000);
  const feeds = (process.env.SEED_FEEDS ?? Object.keys(FEEDS).join(",")).split(",");
  const bal = await ctx.connection.getBalance(ctx.wallet.publicKey);
  console.log(`wallet ${ctx.wallet.publicKey.toBase58()} balance ${sol(bal)}`);
  const cfgSig = await ensureConfig(ctx);
  if (cfgSig) console.log(`initialized config: ${txLink(cfgSig)}`);

  const prices: Record<string, Awaited<ReturnType<typeof currentPrice>>> = {};
  for (const sym of feeds) {
    prices[sym] = await currentPrice(ctx.connection, FEEDS[sym as keyof typeof FEEDS]);
    console.log(`${sym}: ${prices[sym] ? `${formatPrice(prices[sym]!.price, prices[sym]!.expo)} (${prices[sym]!.source})` : "NO PRICE SOURCE — skipping"}`);
  }
  let created = 0;
  for (const [sym, mins] of PLAN) {
    const p = prices[sym];
    if (!feeds.includes(sym) || !p) continue;
    const now = await chainNow(ctx.connection);
    const expiry = now + mins * 60;
    const strike = roundPrice(p.price, p.expo, STEP[sym]);
    const { market, sig } = await createMarket(ctx, {
      feedHex: FEEDS[sym as keyof typeof FEEDS], symbol: sym, strikePrice: strike, strikeExpo: p.expo,
      closeTs: expiry - 60, expiryTs: expiry, settleWindowSecs: 120, seedYes: seed, seedNo: seed,
    });
    created++;
    console.log(describeMarket(market, await ctx.program.account.market.fetch(market)));
    console.log(`  tx ${txLink(sig)}\n  ${addrLink(market)}`);
  }
  console.log(`created ${created} market(s)`);
});
