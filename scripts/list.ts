// Print all markets with pools/status. Usage: tsx scripts/list.ts [--open]
import { chainNow, connect, describeMarket, main, statusName } from "./common";

main(async () => {
  const ctx = await connect();
  const now = await chainNow(ctx.connection);
  const all = await ctx.program.account.market.all();
  all.sort((a, b) => a.account.id.cmp(b.account.id));
  const onlyOpen = process.argv.includes("--open");
  console.log(`${all.length} market(s); chain time ${now} (${new Date(now * 1000).toISOString()})`);
  for (const { publicKey, account: m } of all) {
    if (onlyOpen && statusName(m.status) !== "open") continue;
    let phase = "";
    if (statusName(m.status) === "open") {
      const exp = m.expiryTs.toNumber(), end = exp + m.settleWindowSecs;
      phase = now < m.closeTs.toNumber() ? " [trading]" : now < exp ? " [closed, awaiting expiry]" : now <= end ? " [RESOLVABLE now]" : " [window passed: needs historical update or void after grace]";
    }
    console.log(describeMarket(publicKey, m) + phase);
  }
});
