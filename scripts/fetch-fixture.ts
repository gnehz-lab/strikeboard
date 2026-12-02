// Fetch a real devnet Pyth sponsored push-feed PriceUpdateV2 account and save it as a test fixture (public data).
// Usage: npx tsx scripts/fetch-fixture.ts [SYMBOL=SOL/USD] [core|compat=core] [outfile]
//   default (SOL/USD core)  -> tests/fixtures/sol_usd_price_update.json
//   BTC/USD compat          -> tests/fixtures/btc_usd_price_update_compat.json
import { Connection } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import { FEEDS, PushProgram, pushFeedAccount } from "../sdk/lib";

const RPC = process.env.RPC ?? "https://api.devnet.solana.com";

async function main() {
  const sym = (process.argv[2] ?? "SOL/USD") as keyof typeof FEEDS;
  const which = (process.argv[3] ?? "core") as PushProgram;
  const feed = FEEDS[sym];
  if (!feed) throw new Error(`unknown symbol ${sym}`);
  const pubkey = pushFeedAccount(feed, which);
  const conn = new Connection(RPC, "confirmed");
  const acc = await conn.getAccountInfo(pubkey);
  if (!acc) throw new Error(`account ${pubkey.toBase58()} not found on ${RPC}`);
  const out = {
    pubkey: pubkey.toBase58(),
    owner: acc.owner.toBase58(),
    pushProgram: which,
    lamports: acc.lamports,
    cluster: "devnet",
    fetchedAt: new Date().toISOString(),
    feedId: feed,
    data: acc.data.toString("base64"),
  };
  const base = sym.split("/")[0].toLowerCase() + "_usd_price_update" + (which === "compat" ? "_compat" : "");
  const file = process.argv[4] ?? path.join(__dirname, `../tests/fixtures/${base}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
  console.log(`saved ${pubkey.toBase58()} (owner ${out.owner}, ${acc.data.length} bytes) -> ${file}`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
