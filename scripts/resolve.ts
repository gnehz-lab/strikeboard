// Permissionless resolver. Usage: tsx scripts/resolve.ts <market pubkey | id> [--wait]
// 1) Hermes update at expiry_ts (needs PYTH_API_KEY) posted via the Pyth receiver with FULL verification,
//    resolve called in the same batch; 2) fallback: sponsored feed account (or PRICE_ACCOUNT) if its
//    publish_time is inside [expiry, expiry + settle_window].
import { connect, describeMarket, main, parseMarketArg, resolveMarket, txLink } from "./common";

main(async () => {
  const market = parseMarketArg(process.argv[2]);
  const ctx = await connect();
  const res = await resolveMarket(ctx, market, { wait: process.argv.includes("--wait") });
  console.log(`resolved via ${res.path}${res.priceAccount ? ` (${res.priceAccount})` : ""}`);
  for (const s of res.signatures) console.log(`  tx ${txLink(s)}`);
  console.log(describeMarket(market, await ctx.program.account.market.fetch(market)));
});
