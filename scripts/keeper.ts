// Long-running StrikeBoard keeper (devnet or local). Devnet technical demo. Test tokens have no value.
// Every KEEPER_INTERVAL_MS (3000): list markets; for each Open market
//   - past expiry & inside its settle window: resolve as soon as a Pyth push-feed update (compat rec2… / core rec5…)
//     with publish_time in [expiry, expiry + window] exists;
//   - past expiry + window + VOID_GRACE_SECS: void_market (full refunds).
// Permissionless: the wallet (default keys/devnet-deployer.json) only pays tx fees. Logs to e2e-results/keeper.log.
// Usage: tsx scripts/keeper.ts [--once]   Env: KEEPER_INTERVAL_MS, KEEPER_SYMBOLS (e.g. "BTC/USD,ETH/USD"), KEEPER_LOG, KEEPER_SKIP_FILE
import * as fs from "fs";
import * as path from "path";
import {
  PROGRAM_ID, ROOT, RPC, chainNow, connect, feedHexOf, main, readPushFeeds, sleep, statusName,
  tryResolveFromPush, txLink, PriceRead,
} from "./common";
import { VOID_GRACE_SECS } from "../sdk/lib";

/** Optional comma list of symbols to handle (e.g. "ETH/USD"); default: all markets. */
const ONLY = process.env.KEEPER_SYMBOLS?.split(",").map((x) => x.trim());
const INTERVAL = Number(process.env.KEEPER_INTERVAL_MS ?? 3000);
/** Markets the keeper must ignore (one pubkey per line), e.g. markets a wallet-flow test settles/voids itself. Re-read every tick. */
const SKIP_FILE = process.env.KEEPER_SKIP_FILE ?? path.join(ROOT, "e2e-results/keeper-skip.txt");
const skipped = () => new Set(fs.existsSync(SKIP_FILE) ? fs.readFileSync(SKIP_FILE, "utf8").split(/\s+/).filter(Boolean) : []);
const LOG = process.env.KEEPER_LOG ?? path.join(ROOT, "e2e-results/keeper.log");

function log(s: string) {
  const line = `${new Date().toISOString()} ${s}`;
  console.log(line);
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  fs.appendFileSync(LOG, line + "\n");
}

main(async () => {
  const ctx = await connect();
  const once = process.argv.includes("--once");
  log(`keeper start rpc=${RPC} program=${PROGRAM_ID.toBase58()} wallet=${ctx.wallet.publicKey.toBase58()} interval=${INTERVAL}ms`);
  const noted = new Set<string>(); // de-dupe "window missed" messages
  let stop = false;
  process.on("SIGINT", () => { stop = true; log("keeper stopping (SIGINT)"); });
  process.on("SIGTERM", () => { stop = true; log("keeper stopping (SIGTERM)"); });

  while (!stop) {
    try {
      const now = await chainNow(ctx.connection);
      const skip = skipped();
      const markets = (await ctx.program.account.market.all()).filter((x) => statusName(x.account.status) === "open" && (!ONLY || ONLY.includes(x.account.symbol)) && !skip.has(x.publicKey.toBase58()));
      const feedCache = new Map<string, PriceRead[]>();
      for (const { publicKey: market, account: m } of markets) {
        const expiry = m.expiryTs.toNumber();
        const windowEnd = expiry + m.settleWindowSecs;
        const voidAfter = windowEnd + VOID_GRACE_SECS;
        const tag = `#${m.id.toString()} ${m.symbol} ${market.toBase58()}`;
        if (now < expiry) continue;
        if (now > voidAfter) {
          try {
            const sig = await ctx.program.methods.voidMarket().accountsStrict({ market, caller: ctx.wallet.publicKey }).rpc();
            log(`VOID ${tag} (unresolved past grace) sig=${sig} ${txLink(sig)}`);
          } catch (e: any) {
            log(`void failed ${tag}: ${e.message}`);
          }
          continue;
        }
        if (now > windowEnd + 5) {
          if (!noted.has(market.toBase58())) {
            noted.add(market.toBase58());
            log(`MISSED ${tag}: no in-window push update was captured; void_market allowed after ${new Date(voidAfter * 1000).toISOString()}`);
          }
          continue;
        }
        const feed = feedHexOf(m.feedId);
        if (!feedCache.has(feed)) feedCache.set(feed, await readPushFeeds(ctx.connection, feed));
        try {
          const res = await tryResolveFromPush(ctx, market, m, { reads: feedCache.get(feed) });
          if (res) {
            const after = await ctx.program.account.market.fetch(market);
            log(
              `RESOLVED ${tag} outcome=${statusName(after.outcome)} status=${statusName(after.status)} ` +
                `publish_time=${res.publishTime} (expiry ${expiry}, +${res.publishTime! - expiry}s) via ${res.priceAccount} ` +
                `receiver=${res.receiver} sig=${res.signatures[0]} ${txLink(res.signatures[0])}`
            );
          }
        } catch (e: any) {
          log(`resolve failed ${tag}: ${e.message}`);
        }
      }
    } catch (e: any) {
      log(`tick error: ${e.message}`);
    }
    if (once) break;
    await sleep(INTERVAL);
  }
});
