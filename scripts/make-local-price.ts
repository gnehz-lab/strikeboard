// LOCAL VALIDATOR ONLY. Writes solana-test-validator `--account` JSON files that place REAL devnet
// "Core Compatible" push-feed bytes (tests/fixtures/*_compat.json, owner rec2HHDD…) at their REAL push-feed
// addresses (PDA of pyt2F414… [shard 0, feed_id]), with publish_time moved to now + LEAD seconds.
// Rationale: a test validator's clock can't be rewound to match a cloned (already past) update, so we shift the
// timestamp forward; everything else (address, owner, discriminator, layout, Full verification) is real, and
// clients discover the account exactly as on devnet (no PRICE_ACCOUNT override needed).
// Usage: tsx scripts/make-local-price.ts <outdir> [leadSecs=240] [symbols=SOL,BTC,ETH]
//   -> writes <outdir>/<sym>-compat.json and prints "--account <pubkey> <file>" lines for the validator.
import * as fs from "fs";
import * as path from "path";
import { decodePriceUpdateV2, encodePriceUpdateV2 } from "../sdk/lib";

const outdir = process.argv[2];
const lead = BigInt(process.argv[3] ?? 240);
const syms = (process.argv[4] ?? "SOL,BTC,ETH").split(",");
fs.mkdirSync(outdir, { recursive: true });
const base = BigInt(Math.floor(Date.now() / 1000)) + lead;
syms.forEach((sym, i) => {
  const fx = JSON.parse(
    fs.readFileSync(path.join(__dirname, `../tests/fixtures/${sym.toLowerCase()}_usd_price_update_compat.json`), "utf8")
  );
  const d = decodePriceUpdateV2(Buffer.from(fx.data, "base64"));
  const pt = base + BigInt(i); // distinct, all in the future
  const data = encodePriceUpdateV2({
    writeAuthority: d.writeAuthority,
    verification: d.verification,
    message: { ...d.message, publishTime: pt, prevPublishTime: pt - 1n },
    postedSlot: d.postedSlot,
  });
  const file = path.join(outdir, `${sym.toLowerCase()}-compat.json`);
  fs.writeFileSync(
    file,
    JSON.stringify({
      pubkey: fx.pubkey,
      account: { lamports: fx.lamports, data: [data.toString("base64"), "base64"], owner: fx.owner, executable: false, rentEpoch: 0, space: data.length },
    })
  );
  console.log(`--account ${fx.pubkey} ${file}`);
});
