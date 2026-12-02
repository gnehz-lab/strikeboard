// Permissionless void_market after expiry + settle_window + VOID_GRACE_SECS. Usage: tsx scripts/void.ts <market | id>
import { connect, describeMarket, main, parseMarketArg, txLink } from "./common";

main(async () => {
  const market = parseMarketArg(process.argv[2]);
  const ctx = await connect();
  const sig = await ctx.program.methods.voidMarket().accountsStrict({ market, caller: ctx.wallet.publicKey }).rpc();
  console.log(`voided\n  tx ${txLink(sig)}`);
  console.log(describeMarket(market, await ctx.program.account.market.fetch(market)));
});
