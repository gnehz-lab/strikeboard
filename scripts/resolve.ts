// Permissionless resolver (key-free). Usage: tsx scripts/resolve.ts <market pubkey | id> [--wait]
// Reads Pyth's free sponsored push-feed accounts (compat rec2… preferred, core rec5… fallback, or PRICE_ACCOUNT)
// and resolves with one whose publish_time is inside [expiry, expiry + settle_window].
// --wait: wait for expiry, then poll every 3s until an in-window update appears or the window passes
// (then it explains the void_market refund path). Hermes is used only if PYTH_API_KEY is set (paid key).
import { connect, describeMarket, main, parseMarketArg, resolveMarket, txLink } from "./common";

main(async () => {
  const market = parseMarketArg(process.argv[2]);
  const ctx = await connect();
  const res = await resolveMarket(ctx, market, { wait: process.argv.includes("--wait") });
  console.log(`resolved via ${res.path}${res.priceAccount ? ` (${res.priceAccount}, receiver ${res.receiver})` : ""}`);
  for (const s of res.signatures) console.log(`  tx ${txLink(s)}`);
  console.log(describeMarket(market, await ctx.program.account.market.fetch(market)));
});
