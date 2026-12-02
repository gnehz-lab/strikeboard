// Validates resolve against REAL bytes from Pyth's "Core Compatible" push feed on devnet:
// BTC/USD account APgzQGGd… under push program pyt2F414…, owned by receiver rec2HHDD…
// (tests/fixtures/btc_usd_price_update_compat.json, produced by `tsx scripts/fetch-fixture.ts BTC/USD compat`).
import { BN, Wallet } from "@coral-xyz/anchor";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";
import { LiteSVMProvider } from "anchor-litesvm";
import { Clock, LiteSVM } from "litesvm";
import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import {
  FEEDS,
  PRICE_UPDATE_V2_LEN,
  PROGRAM_ID,
  PYTH_RECEIVER_COMPAT_ID,
  configPda,
  decodePriceUpdateV2,
  encodePriceUpdateV2,
  feedIdBytes,
  getProgram,
  marketPda,
  positionPda,
  pushFeedAccount,
  toBigInt,
  vaultPda,
} from "../sdk/lib";

const SOL = LAMPORTS_PER_SOL;
const fixture: { pubkey: string; owner: string; data: string } = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures/btc_usd_price_update_compat.json"), "utf8")
);

describe("real Pyth Core-Compatible push feed bytes (BTC/USD, rec2 receiver)", () => {
  const raw = Buffer.from(fixture.data, "base64");
  const priceKey = new PublicKey(fixture.pubkey);
  const decoded = decodePriceUpdateV2(raw);
  const publishTime = decoded.message.publishTime;

  const svm = new LiteSVM();
  svm.addProgramFromFile(PROGRAM_ID, path.join(__dirname, "../target/deploy/strikeboard.so"));
  const payer = Keypair.generate();
  const alice = Keypair.generate();
  const bob = Keypair.generate();
  for (const k of [payer, alice, bob]) svm.airdrop(k.publicKey, BigInt(20 * SOL));
  const provider = new LiteSVMProvider(svm, new Wallet(payer));
  const program = getProgram(provider);

  const setTime = (t: bigint) => {
    const c = svm.getClock();
    svm.setClock(new Clock(c.slot + 1n, c.epochStartTimestamp, c.epoch, c.leaderScheduleEpoch, t));
    svm.expireBlockhash();
  };
  const putAccount = (owner: PublicKey) =>
    svm.setAccount(priceKey, {
      lamports: Number(svm.minimumBalanceForRentExemption(BigInt(raw.length))),
      data: raw,
      owner,
      executable: false,
    });

  async function newMarket(id: number, strike: bigint, expiry: bigint, window: number) {
    const market = marketPda(id);
    svm.expireBlockhash();
    await program.methods
      .createMarket({
        feedId: feedIdBytes(FEEDS["BTC/USD"]),
        symbol: "BTC/USD",
        strikePrice: new BN(strike.toString()),
        strikeExpo: decoded.message.exponent,
        closeTs: new BN((expiry - 60n).toString()),
        expiryTs: new BN(expiry.toString()),
        settleWindowSecs: window,
        seedYes: new BN(0.01 * SOL),
        seedNo: new BN(0.01 * SOL),
      })
      .accountsStrict({
        config: configPda(),
        market,
        vault: vaultPda(market),
        creatorPosition: positionPda(market, payer.publicKey),
        creator: payer.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    return market;
  }
  const resolve = (market: PublicKey) => {
    svm.expireBlockhash();
    return program.methods.resolve().accountsStrict({ market, priceUpdate: priceKey, resolver: payer.publicKey }).rpc();
  };

  it("fixture is the compat push-feed PDA, owned by rec2, Full verification, BTC feed, byte-identical re-encode", () => {
    expect(fixture.owner).to.eq(PYTH_RECEIVER_COMPAT_ID.toBase58());
    expect(pushFeedAccount(FEEDS["BTC/USD"], "compat").toBase58()).to.eq(fixture.pubkey);
    expect(raw.length).to.eq(PRICE_UPDATE_V2_LEN);
    expect(raw.subarray(0, 8).toString("hex")).to.eq("22f123639d7ef4cd");
    expect(decoded.verification).to.deep.eq({ full: true });
    expect(decoded.message.feedId.toString("hex")).to.eq(FEEDS["BTC/USD"]);
    const rebuilt = encodePriceUpdateV2({
      writeAuthority: decoded.writeAuthority,
      verification: decoded.verification,
      message: decoded.message,
      postedSlot: decoded.postedSlot,
    });
    expect(rebuilt.toString("hex")).to.eq(raw.toString("hex"));
  });

  it("resolves a BTC market from the real rec2-owned bytes (180s window) and records the receiver", async () => {
    const expiry = publishTime - 100n;
    setTime(expiry - 600n);
    await program.methods
      .initializeConfig()
      .accountsStrict({ config: configPda(), admin: payer.publicKey, systemProgram: SystemProgram.programId })
      .rpc();
    const market = await newMarket(0, decoded.message.price + 1n, expiry, 180); // strike just above => NO
    putAccount(PYTH_RECEIVER_COMPAT_ID);
    setTime(publishTime + 3n);
    await resolve(market);
    const m = await program.account.market.fetch(market);
    expect(m.status).to.deep.eq({ resolved: {} });
    expect(m.outcome).to.deep.eq({ no: {} });
    expect(toBigInt(m.settledPrice)).to.eq(decoded.message.price);
    expect(m.settledExpo).to.eq(decoded.message.exponent);
    expect(toBigInt(m.settledPublishTime)).to.eq(publishTime);
    expect(m.settledReceiver.toBase58()).to.eq(PYTH_RECEIVER_COMPAT_ID.toBase58());
  });

  it("rejects the same real bytes when re-owned by a non-Pyth program or the system program", async () => {
    const expiry = publishTime - 10n;
    setTime(expiry - 600n);
    const market = await newMarket(1, 1n, expiry, 180);
    setTime(publishTime + 3n);
    for (const owner of [Keypair.generate().publicKey, SystemProgram.programId]) {
      putAccount(owner);
      try {
        await resolve(market);
        expect.fail("should fail");
      } catch (e: any) {
        expect(String(e?.message) + (e?.logs ?? []).join("\n")).to.include("PriceAccountNotOwnedByReceiver");
      }
    }
    putAccount(PYTH_RECEIVER_COMPAT_ID);
    await resolve(market);
    expect((await program.account.market.fetch(market)).outcome).to.deep.eq({ yes: {} });
  });
});
