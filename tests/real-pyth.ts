// Validates the program and sdk/lib.ts against REAL Pyth PriceUpdateV2 bytes captured from devnet
// (tests/fixtures/sol_usd_price_update.json, produced by scripts/fetch-fixture.ts).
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
  PYTH_RECEIVER_ID,
  configPda,
  decodePriceUpdateV2,
  encodePriceUpdateV2,
  feedIdBytes,
  getProgram,
  marketPda,
  positionPda,
  vaultPda,
} from "../sdk/lib";

const SOL = LAMPORTS_PER_SOL;
const fixture: { pubkey: string; owner: string; data: string } = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures/sol_usd_price_update.json"), "utf8")
);

describe("real Pyth PriceUpdateV2 bytes (devnet fixture)", () => {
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

  it("fixture is the expected account (owner, size, feed, Full verification)", () => {
    expect(fixture.owner).to.eq(PYTH_RECEIVER_ID.toBase58());
    expect(raw.length).to.eq(PRICE_UPDATE_V2_LEN);
    expect(decoded.message.feedId.toString("hex")).to.eq(FEEDS["SOL/USD"]);
    expect(decoded.verification).to.deep.eq({ full: true });
    expect(decoded.message.exponent).to.eq(-8);
    expect(decoded.message.price > 0n).to.eq(true);
    expect(decoded.message.prevPublishTime <= publishTime).to.eq(true);
  });

  it("sdk encodePriceUpdateV2 rebuilds the real account byte-for-byte", () => {
    const rebuilt = encodePriceUpdateV2({
      writeAuthority: decoded.writeAuthority,
      verification: decoded.verification,
      message: decoded.message,
      postedSlot: decoded.postedSlot,
    });
    expect(rebuilt.toString("hex")).to.eq(raw.toString("hex"));
  });

  it("creates a market around the fixture's publish_time, resolves with the real bytes, decodes settlement", async () => {
    // Load the exact bytes, owned by the Pyth receiver program, at their real address.
    svm.setAccount(priceKey, {
      lamports: Number(svm.minimumBalanceForRentExemption(BigInt(raw.length))),
      data: raw,
      owner: PYTH_RECEIVER_ID,
      executable: false,
    });

    // Market: expiry 30s before publish_time, 120s window => publish_time inside [expiry, expiry+120].
    const expiry = publishTime - 30n;
    const close = expiry - 60n;
    setTime(close - 600n);

    await program.methods
      .initializeConfig()
      .accountsStrict({ config: configPda(), admin: payer.publicKey, systemProgram: SystemProgram.programId })
      .rpc();

    // Strike just below the real price => YES must win.
    const strike = decoded.message.price - 1n;
    const market = marketPda(0);
    svm.expireBlockhash();
    await program.methods
      .createMarket({
        feedId: feedIdBytes(FEEDS["SOL/USD"]),
        symbol: "SOL/USD",
        strikePrice: new BN(strike.toString()),
        strikeExpo: -8,
        closeTs: new BN(close.toString()),
        expiryTs: new BN(expiry.toString()),
        settleWindowSecs: 120,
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

    for (const [user, side] of [
      [alice, { yes: {} }],
      [bob, { no: {} }],
    ] as const) {
      svm.expireBlockhash();
      await program.methods
        .buy(side as any, new BN(0.05 * SOL))
        .accountsStrict({
          config: configPda(),
          market,
          vault: vaultPda(market),
          position: positionPda(market, user.publicKey),
          user: user.publicKey,
          systemProgram: SystemProgram.programId,
        })
        .signers([user])
        .rpc();
    }

    setTime(publishTime + 5n);
    await program.methods.resolve().accountsStrict({ market, priceUpdate: priceKey, resolver: payer.publicKey }).rpc();

    const m = await program.account.market.fetch(market);
    expect(m.status).to.deep.eq({ resolved: {} });
    expect(m.outcome).to.deep.eq({ yes: {} });
    expect(m.settledPrice.toString()).to.eq(decoded.message.price.toString());
    expect(m.settledExpo).to.eq(decoded.message.exponent);
    expect(m.settledPublishTime.toString()).to.eq(publishTime.toString());

    // Winner (alice) gets stake * total / yes_pool.
    const total = 0.12 * SOL;
    const before = BigInt(svm.getAccount(alice.publicKey)!.lamports);
    svm.expireBlockhash();
    await program.methods
      .claim()
      .accountsStrict({
        market,
        vault: vaultPda(market),
        position: positionPda(market, alice.publicKey),
        user: alice.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([alice])
      .rpc();
    const after = BigInt(svm.getAccount(alice.publicKey)!.lamports);
    // Fee payer is the provider wallet, so alice's delta is exactly the payout.
    expect(after - before).to.eq(BigInt(Math.floor((0.05 * SOL * total) / (0.06 * SOL))));
  });

  it("rejects the same real bytes when publish_time is outside the window", async () => {
    const expiry = publishTime + 1n; // publish_time is 1s before expiry
    setTime(expiry - 100n);
    const market = marketPda(1);
    svm.expireBlockhash();
    await program.methods
      .createMarket({
        feedId: feedIdBytes(FEEDS["SOL/USD"]),
        symbol: "SOL/USD",
        strikePrice: new BN(1),
        strikeExpo: -8,
        closeTs: new BN((expiry - 10n).toString()),
        expiryTs: new BN(expiry.toString()),
        settleWindowSecs: 60,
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
    setTime(expiry + 10n);
    try {
      await program.methods.resolve().accountsStrict({ market, priceUpdate: priceKey, resolver: payer.publicKey }).rpc();
      expect.fail("should fail");
    } catch (e: any) {
      expect(String(e?.message) + (e?.logs ?? []).join("\n")).to.include("PublishTimeOutsideWindow");
    }
  });
});
