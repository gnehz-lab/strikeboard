// Claim winnings / refund for the WALLET's position. Usage: tsx scripts/claim.ts <market pubkey | id> [--close]
import { claimIx, closePositionIx, connect, describeMarket, main, parseMarketArg, positionPda, sol, txLink } from "./common";

main(async () => {
  const market = parseMarketArg(process.argv[2]);
  const ctx = await connect();
  const m = await ctx.program.account.market.fetch(market);
  console.log(describeMarket(market, m));
  const pos = await ctx.program.account.position.fetchNullable(positionPda(market, ctx.wallet.publicKey));
  if (!pos) throw new Error(`no position for ${ctx.wallet.publicKey.toBase58()} in this market`);
  console.log(`position YES ${sol(pos.yesAmount)} NO ${sol(pos.noAmount)} claimed=${pos.claimed}`);
  const before = await ctx.connection.getBalance(ctx.wallet.publicKey);
  if (!pos.claimed) {
    const sig = await claimIx(ctx, market, ctx.wallet.publicKey).rpc();
    const after = await ctx.connection.getBalance(ctx.wallet.publicKey);
    console.log(`claimed ~${sol(after - before)} (net of fee)\n  tx ${txLink(sig)}`);
  }
  if (process.argv.includes("--close")) {
    const sig = await closePositionIx(ctx, market, ctx.wallet.publicKey).rpc();
    console.log(`closed position (rent reclaimed)\n  tx ${txLink(sig)}`);
  }
});
