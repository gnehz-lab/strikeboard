// Fetch the real devnet SOL/USD sponsored PriceUpdateV2 account (push oracle shard 0) and save it as a test fixture.
// Public data only. Usage: npx tsx scripts/fetch-fixture.ts [outfile]
import { Connection, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";

const RPC = process.env.RPC ?? "https://api.devnet.solana.com";
const PUSH_ORACLE = new PublicKey("pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT");
const SOL_FEED = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";

async function main() {
  const shard = Buffer.alloc(2);
  shard.writeUInt16LE(0);
  const [pubkey] = PublicKey.findProgramAddressSync([shard, Buffer.from(SOL_FEED, "hex")], PUSH_ORACLE);
  const conn = new Connection(RPC, "confirmed");
  const acc = await conn.getAccountInfo(pubkey);
  if (!acc) throw new Error(`account ${pubkey.toBase58()} not found on ${RPC}`);
  const out = {
    pubkey: pubkey.toBase58(),
    owner: acc.owner.toBase58(),
    lamports: acc.lamports,
    cluster: "devnet",
    fetchedAt: new Date().toISOString(),
    feedId: SOL_FEED,
    data: acc.data.toString("base64"),
  };
  const file = process.argv[2] ?? path.join(__dirname, "../tests/fixtures/sol_usd_price_update.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
  console.log(`saved ${pubkey.toBase58()} (owner ${out.owner}, ${acc.data.length} bytes) -> ${file}`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
