// LOCAL VALIDATOR ONLY. Writes a solana-test-validator `--account` JSON for a PriceUpdateV2 owned by the Pyth
// receiver, built from the REAL devnet fixture bytes with publish_time moved to now + LEAD seconds.
// This stands in for the sponsored-feed fallback path locally (a test validator's clock cannot be rewound to
// match a cloned account). The Wormhole/Hermes posting path is exercised separately by local-wormhole-check.ts.
// Usage: tsx scripts/make-local-price.ts <out.json> [leadSecs=240]   -> prints the account pubkey
import { Keypair } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import { decodePriceUpdateV2, encodePriceUpdateV2 } from "../sdk/lib";

const out = process.argv[2];
const lead = BigInt(process.argv[3] ?? 240);
const fx = JSON.parse(fs.readFileSync(path.join(__dirname, "../tests/fixtures/sol_usd_price_update.json"), "utf8"));
const d = decodePriceUpdateV2(Buffer.from(fx.data, "base64"));
const pt = BigInt(Math.floor(Date.now() / 1000)) + lead;
const data = encodePriceUpdateV2({
  writeAuthority: d.writeAuthority,
  verification: d.verification,
  message: { ...d.message, publishTime: pt, prevPublishTime: pt - 1n },
  postedSlot: d.postedSlot,
});
const pubkey = Keypair.generate().publicKey.toBase58();
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(
  out,
  JSON.stringify({
    pubkey,
    account: { lamports: 1_825_000, data: [data.toString("base64"), "base64"], owner: fx.owner, executable: false, rentEpoch: 0, space: data.length },
  })
);
console.log(pubkey);
