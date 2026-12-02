// Prep for the demo-video recording (devnet only). Devnet technical demo. Test tokens have no value.
//  - creates/loads the throwaway test wallet keys/test-wallets/demo.json (600), tops it up from the deployer (pubkey printed only)
//  - creates a demo market whose strike is ~2% below spot (so YES wins), close/expiry relative to now, and adds it to the
//    keeper skip list so the on-screen "Settle with Pyth" click does the settling.
// Usage: tsx scripts/demo-video-prep.ts [closeInSecs=130] [expiryInSecs=150]   Output: one JSON line (no secrets).
import * as fs from "fs";
import * as path from "path";
import { Keypair, LAMPORTS_PER_SOL, SystemProgram, Transaction } from "@solana/web3.js";
import { ROOT, connect, chainNow, createMarket, currentPrice, main, FEEDS } from "./common";

main(async () => {
  const closeIn = Number(process.argv[2] ?? 130), expiryIn = Number(process.argv[3] ?? 150);
  const dir = path.join(ROOT, "keys/test-wallets");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const f = path.join(dir, "demo.json");
  if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  fs.chmodSync(f, 0o600);
  const demo = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(f, "utf8"))));
  const ctx = await connect();
  const want = Math.round(0.08 * LAMPORTS_PER_SOL);
  const bal = await ctx.connection.getBalance(demo.publicKey);
  if (bal < want * 0.6)
    await ctx.provider.sendAndConfirm(new Transaction().add(SystemProgram.transfer({ fromPubkey: ctx.wallet.publicKey, toPubkey: demo.publicKey, lamports: want - bal })));
  const feed = FEEDS["SOL/USD"];
  const p = await currentPrice(ctx.connection, feed);
  if (!p) throw new Error("no fresh SOL/USD push price");
  const spot = Number(p.price) * Math.pow(10, p.expo);
  const strikeUsd = Math.floor(spot * 0.98);
  const now = await chainNow(ctx.connection);
  const m = await createMarket(ctx, {
    feedHex: feed, symbol: "SOL/USD", strikePrice: BigInt(strikeUsd) * 10n ** 8n, strikeExpo: -8,
    closeTs: now + closeIn, expiryTs: now + expiryIn, settleWindowSecs: 180, seedYes: 3_000_000, seedNo: 3_000_000,
  });
  fs.appendFileSync(path.join(ROOT, "e2e-results/keeper-skip.txt"), m.market.toBase58() + "\n");
  console.log(JSON.stringify({ demoWallet: demo.publicKey.toBase58(), market: m.market.toBase58(), id: m.id, strikeUsd, spot, closeTs: now + closeIn, expiryTs: now + expiryIn, windowEnd: now + expiryIn + 180 }));
});
