import { BN } from "@coral-xyz/anchor";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";
import { LiteSVMProvider } from "anchor-litesvm";
import { Clock, LiteSVM } from "litesvm";
import { expect } from "chai";
import * as path from "path";
import {
  FEEDS,
  PRICE_UPDATE_V2_LEN,
  PROGRAM_ID,
  PYTH_RECEIVER_COMPAT_ID,
  PYTH_RECEIVER_ID,
  VOID_GRACE_SECS,
  configPda,
  encodePriceUpdateV2,
  feedIdBytes,
  getProgram,
  marketPda,
  positionPda,
  vaultPda,
} from "../sdk/lib";

const SOL = LAMPORTS_PER_SOL;
const T0 = 1_800_000_000n; // arbitrary base unix time for the simulated clock
const SOL_FEED = feedIdBytes(FEEDS["SOL/USD"]);
const BTC_FEED = feedIdBytes(FEEDS["BTC/USD"]);

describe("strikeboard", () => {
  const svm = new LiteSVM();
  svm.addProgramFromFile(PROGRAM_ID, path.join(__dirname, "../target/deploy/strikeboard.so"));
  const payer = Keypair.generate();
  svm.airdrop(payer.publicKey, BigInt(100 * SOL));
  const provider = new LiteSVMProvider(svm, new (require("@coral-xyz/anchor").Wallet)(payer));
  const program = getProgram(provider);

  const creator = Keypair.generate();
  const alice = Keypair.generate();
  const bob = Keypair.generate();
  for (const k of [creator, alice, bob]) svm.airdrop(k.publicKey, BigInt(50 * SOL));

  let now = T0;
  const setTime = (t: bigint) => {
    now = t;
    const c = svm.getClock();
    svm.setClock(new Clock(c.slot + 1n, c.epochStartTimestamp, c.epoch, c.leaderScheduleEpoch, t));
    svm.expireBlockhash();
  };
  const bal = (k: PublicKey) => BigInt(svm.getAccount(k)?.lamports ?? 0);

  /** Run an rpc builder and assert it fails with the given anchor error name. */
  async function expectErr(p: Promise<unknown>, name: string) {
    try {
      await p;
    } catch (e: any) {
      const text = [e?.message, e?.error?.errorCode?.code, ...(e?.logs ?? []), ...(e?.transactionLogs ?? [])]
        .filter(Boolean)
        .join("\n");
      expect(text, `expected ${name}, got:\n${text}`).to.include(name);
      return;
    }
    expect.fail(`expected failure ${name}`);
  }

  let priceAccCounter = 0;
  function injectPrice(opts: {
    feed?: number[];
    price: bigint;
    expo?: number;
    publishTime: bigint;
    partial?: number;
    owner?: PublicKey;
    corruptDiscriminator?: boolean;
    conf?: bigint;
  }): PublicKey {
    const key = Keypair.generate().publicKey;
    priceAccCounter++;
    const data = encodePriceUpdateV2({
      verification: opts.partial !== undefined ? { partial: opts.partial } : { full: true },
      message: {
        feedId: opts.feed ?? SOL_FEED,
        price: opts.price,
        conf: opts.conf ?? 1000n,
        exponent: opts.expo ?? -8,
        publishTime: opts.publishTime,
      },
    });
    if (opts.corruptDiscriminator) data[0] ^= 0xff;
    svm.setAccount(key, {
      lamports: Number(svm.minimumBalanceForRentExemption(BigInt(PRICE_UPDATE_V2_LEN))),
      data,
      owner: opts.owner ?? PYTH_RECEIVER_ID,
      executable: false,
    });
    return key;
  }

  let nextMarketId = 0;
  async function createMarket(o: {
    strike: bigint;
    strikeExpo?: number;
    closeIn?: number;
    expiryIn?: number;
    window?: number;
    seedYes?: number;
    seedNo?: number;
    feed?: number[];
  }) {
    const id = nextMarketId;
    const market = marketPda(id);
    const closeTs = now + BigInt(o.closeIn ?? 600);
    const expiryTs = now + BigInt(o.expiryIn ?? 900);
    await program.methods
      .createMarket({
        feedId: o.feed ?? SOL_FEED,
        symbol: "SOL/USD",
        strikePrice: new BN(o.strike.toString()),
        strikeExpo: o.strikeExpo ?? -8,
        closeTs: new BN(closeTs.toString()),
        expiryTs: new BN(expiryTs.toString()),
        settleWindowSecs: o.window ?? 120,
        seedYes: new BN(o.seedYes ?? 0),
        seedNo: new BN(o.seedNo ?? 0),
      })
      .accountsStrict({
        config: configPda(),
        market,
        vault: vaultPda(market),
        creatorPosition: positionPda(market, creator.publicKey),
        creator: creator.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([creator])
      .rpc();
    svm.expireBlockhash();
    nextMarketId++;
    return { id, market, vault: vaultPda(market), closeTs, expiryTs };
  }

  const buy = (market: PublicKey, user: Keypair, side: "yes" | "no", amount: number) => {
    svm.expireBlockhash();
    return program.methods
      .buy(side === "yes" ? { yes: {} } : { no: {} }, new BN(amount))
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
  };

  const resolve = (market: PublicKey, priceUpdate: PublicKey) => {
    svm.expireBlockhash();
    return program.methods
      .resolve()
      .accountsStrict({ market, priceUpdate, resolver: payer.publicKey })
      .rpc();
  };

  const claim = (market: PublicKey, user: Keypair) => {
    svm.expireBlockhash();
    return program.methods
      .claim()
      .accountsStrict({
        market,
        vault: vaultPda(market),
        position: positionPda(market, user.publicKey),
        user: user.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([user])
      .rpc();
  };

  const voidMarket = (market: PublicKey) => {
    svm.expireBlockhash();
    return program.methods.voidMarket().accountsStrict({ market, caller: payer.publicKey }).rpc();
  };

  /** Claim and return the exact lamport delta (fees are paid by `payer`, not the user). */
  async function claimDelta(market: PublicKey, user: Keypair): Promise<bigint> {
    const before = bal(user.publicKey);
    await claim(market, user);
    return bal(user.publicKey) - before;
  }

  before(() => setTime(T0));

  it("initializes config", async () => {
    await program.methods
      .initializeConfig()
      .accountsStrict({ config: configPda(), admin: payer.publicKey, systemProgram: SystemProgram.programId })
      .rpc();
    const cfg = await program.account.config.fetch(configPda());
    expect(cfg.admin.toBase58()).to.eq(payer.publicKey.toBase58());
    expect(cfg.marketCount.toNumber()).to.eq(0);
  });

  it("rejects invalid market params", async () => {
    const market = marketPda(nextMarketId);
    const base = {
      feedId: SOL_FEED,
      symbol: "SOL/USD",
      strikePrice: new BN(150e8),
      strikeExpo: -8,
      closeTs: new BN((now + 600n).toString()),
      expiryTs: new BN((now + 900n).toString()),
      settleWindowSecs: 120,
      seedYes: new BN(0),
      seedNo: new BN(0),
    };
    const accts = {
      config: configPda(),
      market,
      vault: vaultPda(market),
      creatorPosition: positionPda(market, creator.publicKey),
      creator: creator.publicKey,
      systemProgram: SystemProgram.programId,
    };
    const send = (over: Partial<typeof base>) => {
      svm.expireBlockhash();
      return program.methods.createMarket({ ...base, ...over }).accountsStrict(accts).signers([creator]).rpc();
    };
    await expectErr(send({ closeTs: new BN((now - 1n).toString()) }), "InvalidCloseTime");
    await expectErr(send({ expiryTs: new BN((now + 599n).toString()) }), "InvalidExpiryTime");
    await expectErr(send({ expiryTs: new BN((now + 8n * 86400n).toString()) }), "ExpiryTooFar");
    await expectErr(send({ settleWindowSecs: 29 }), "InvalidSettleWindow");
    await expectErr(send({ settleWindowSecs: 3601 }), "InvalidSettleWindow");
    await expectErr(send({ symbol: "X".repeat(17) }), "InvalidSymbol");
    await expectErr(send({ seedYes: new BN(999_999) }), "AmountTooSmall");
  });

  describe("market resolving YES (two users + creator seed)", () => {
    let m: Awaited<ReturnType<typeof createMarket>>;
    const seed = 0.01 * SOL;
    const aliceYes = 1 * SOL;
    const bobNo = 2 * SOL;

    it("creates market with seed liquidity on both sides", async () => {
      m = await createMarket({ strike: 150_00000000n, seedYes: seed, seedNo: seed });
      const mk = await program.account.market.fetch(m.market);
      expect(mk.id.toNumber()).to.eq(m.id);
      expect(mk.yesPool.toNumber()).to.eq(seed);
      expect(mk.noPool.toNumber()).to.eq(seed);
      expect(mk.symbol).to.eq("SOL/USD");
      expect(mk.status).to.deep.eq({ open: {} });
      const pos = await program.account.position.fetch(positionPda(m.market, creator.publicKey));
      expect(pos.yesAmount.toNumber()).to.eq(seed);
      const rentMin = svm.minimumBalanceForRentExemption(0n);
      expect(bal(m.vault)).to.eq(rentMin + BigInt(2 * seed));
      const cfg = await program.account.config.fetch(configPda());
      expect(cfg.marketCount.toNumber()).to.eq(1);
    });

    it("alice buys YES, bob buys NO", async () => {
      const before = bal(m.vault);
      await buy(m.market, alice, "yes", aliceYes);
      await buy(m.market, bob, "no", bobNo / 2);
      await buy(m.market, bob, "no", bobNo / 2); // accumulates into existing position
      expect(bal(m.vault) - before).to.eq(BigInt(aliceYes + bobNo));
      const mk = await program.account.market.fetch(m.market);
      expect(mk.yesPool.toNumber()).to.eq(seed + aliceYes);
      expect(mk.noPool.toNumber()).to.eq(seed + bobNo);
      const pb = await program.account.position.fetch(positionPda(m.market, bob.publicKey));
      expect(pb.noAmount.toNumber()).to.eq(bobNo);
      expect(pb.yesAmount.toNumber()).to.eq(0);
    });

    it("rejects buy below minimum", async () => {
      await expectErr(buy(m.market, alice, "yes", 999_999), "AmountTooSmall");
    });

    it("rejects claim before settlement", async () => {
      await expectErr(claim(m.market, alice), "MarketNotSettled");
    });

    it("rejects buy after close", async () => {
      setTime(m.closeTs);
      await expectErr(buy(m.market, alice, "yes", SOL), "TradingClosed");
    });

    it("rejects resolve before expiry", async () => {
      setTime(m.expiryTs - 1n);
      const pu = injectPrice({ price: 160_00000000n, publishTime: m.expiryTs });
      await expectErr(resolve(m.market, pu), "NotExpired");
    });

    it("rejects resolve with wrong feed id", async () => {
      setTime(m.expiryTs + 30n);
      const pu = injectPrice({ feed: BTC_FEED, price: 160_00000000n, publishTime: m.expiryTs + 5n });
      await expectErr(resolve(m.market, pu), "FeedIdMismatch");
    });

    it("rejects publish_time outside the settlement window", async () => {
      const early = injectPrice({ price: 160_00000000n, publishTime: m.expiryTs - 1n });
      await expectErr(resolve(m.market, early), "PublishTimeOutsideWindow");
      const late = injectPrice({ price: 160_00000000n, publishTime: m.expiryTs + 121n });
      await expectErr(resolve(m.market, late), "PublishTimeOutsideWindow");
    });

    it("rejects partially verified price updates", async () => {
      const pu = injectPrice({ price: 160_00000000n, publishTime: m.expiryTs + 5n, partial: 5 });
      await expectErr(resolve(m.market, pu), "PriceNotFullyVerified");
    });

    it("rejects price accounts not owned by an official Pyth receiver (random program, system, our program)", async () => {
      for (const owner of [Keypair.generate().publicKey, SystemProgram.programId, PROGRAM_ID]) {
        const pu = injectPrice({ price: 160_00000000n, publishTime: m.expiryTs + 5n, owner });
        await expectErr(resolve(m.market, pu), "PriceAccountNotOwnedByReceiver");
      }
    });

    it("rejects a Pyth price whose confidence interval is wider than 1% (MAX_CONF_BPS)", async () => {
      // price 160.00000000, 1% = 1.6 => conf 1.60000001 rejected
      const wide = injectPrice({ price: 160_00000000n, publishTime: m.expiryTs + 5n, conf: 1_60000001n });
      await expectErr(resolve(m.market, wide), "PriceConfidenceTooWide");
    });

    it("rejects non-positive Pyth prices", async () => {
      for (const price of [0n, -1n]) {
        const pu = injectPrice({ price, publishTime: m.expiryTs + 5n, conf: 0n });
        await expectErr(resolve(m.market, pu), "InvalidPrice");
      }
    });

    it("rejects receiver-owned accounts with a wrong discriminator", async () => {
      for (const owner of [PYTH_RECEIVER_ID, PYTH_RECEIVER_COMPAT_ID]) {
        const pu = injectPrice({ price: 160_00000000n, publishTime: m.expiryTs + 5n, owner, corruptDiscriminator: true });
        await expectErr(resolve(m.market, pu), "AccountDiscriminatorMismatch");
      }
    });

    it("rejects partially verified updates from the compat receiver too", async () => {
      const pu = injectPrice({ price: 160_00000000n, publishTime: m.expiryTs + 5n, partial: 5, owner: PYTH_RECEIVER_COMPAT_ID });
      await expectErr(resolve(m.market, pu), "PriceNotFullyVerified");
    });

    it("resolves YES with a valid price at the window edge", async () => {
      // price 150.00000001 > 150 => YES; publish_time exactly at window end is valid
      const pu = injectPrice({ price: 150_00000001n, publishTime: m.expiryTs + 120n });
      await resolve(m.market, pu);
      const mk = await program.account.market.fetch(m.market);
      expect(mk.status).to.deep.eq({ resolved: {} });
      expect(mk.outcome).to.deep.eq({ yes: {} });
      expect(mk.settledPrice.toString()).to.eq("15000000001");
      expect(mk.settledExpo).to.eq(-8);
      expect(mk.settledPublishTime.toString()).to.eq((m.expiryTs + 120n).toString());
      expect(mk.settledReceiver.toBase58()).to.eq(PYTH_RECEIVER_ID.toBase58());
    });

    it("rejects resolving twice", async () => {
      const pu = injectPrice({ price: 100_00000000n, publishTime: m.expiryTs + 10n });
      await expectErr(resolve(m.market, pu), "MarketNotOpen");
    });

    it("pays winners pro-rata, loser cannot claim, double-claim fails", async () => {
      const total = BigInt(2 * seed + aliceYes + bobNo);
      const winPool = BigInt(seed + aliceYes);
      const vaultBefore = bal(m.vault);

      const a = await claimDelta(m.market, alice);
      expect(a).to.eq((BigInt(aliceYes) * total) / winPool);
      const c = await claimDelta(m.market, creator);
      expect(c).to.eq((BigInt(seed) * total) / winPool);

      await expectErr(claim(m.market, bob), "NothingToClaim");
      await expectErr(claim(m.market, alice), "AlreadyClaimed");

      // vault keeps rent reserve + rounding dust only
      const rentMin = svm.minimumBalanceForRentExemption(0n);
      const dust = vaultBefore - a - c - rentMin;
      expect(bal(m.vault)).to.eq(rentMin + dust);
      expect(dust >= 0n && dust < 2n).to.eq(true);
      const pa = await program.account.position.fetch(positionPda(m.market, alice.publicKey));
      expect(pa.claimed).to.eq(true);
    });

    it("closes positions to reclaim rent (claimed winner and loser)", async () => {
      for (const u of [alice, bob]) {
        svm.expireBlockhash();
        await program.methods
          .closePosition()
          .accountsStrict({ market: m.market, position: positionPda(m.market, u.publicKey), user: u.publicKey })
          .signers([u])
          .rpc();
        expect(svm.getAccount(positionPda(m.market, u.publicKey))?.lamports ?? 0).to.eq(0);
      }
    });
  });

  describe("market resolving NO (tie => NO, mixed exponents)", () => {
    it("tie at strike resolves NO; NO bettors win the whole pool", async () => {
      // strike 150 with expo 0, price 150.00000000 with expo -8 => equal => NO
      const m = await createMarket({ strike: 150n, strikeExpo: 0 });
      await buy(m.market, alice, "yes", 3 * SOL);
      await buy(m.market, bob, "no", 1 * SOL);
      setTime(m.expiryTs + 1n);
      await resolve(m.market, injectPrice({ price: 150_00000000n, publishTime: m.expiryTs }));
      const mk = await program.account.market.fetch(m.market);
      expect(mk.status).to.deep.eq({ resolved: {} });
      expect(mk.outcome).to.deep.eq({ no: {} });
      expect(await claimDelta(m.market, bob)).to.eq(BigInt(4 * SOL));
      await expectErr(claim(m.market, alice), "NothingToClaim");
      // creator had no seed -> zero position -> nothing to claim
      await expectErr(claim(m.market, creator), "NothingToClaim");
      expect(bal(m.vault)).to.eq(svm.minimumBalanceForRentExemption(0n));
    });
  });

  describe("Core Compatible receiver (rec2…)", () => {
    it("resolves NO from a rec2-owned PriceUpdateV2 at the window start and records the receiver", async () => {
      const m = await createMarket({ strike: 150_00000000n, seedYes: 0.01 * SOL, seedNo: 0.01 * SOL, window: 180 });
      await buy(m.market, alice, "yes", 1 * SOL);
      await buy(m.market, bob, "no", 1 * SOL);
      setTime(m.expiryTs + 200n);
      // wrong feed / out-of-window still rejected for rec2-owned accounts
      await expectErr(
        resolve(m.market, injectPrice({ feed: BTC_FEED, price: 1n, publishTime: m.expiryTs, owner: PYTH_RECEIVER_COMPAT_ID })),
        "FeedIdMismatch"
      );
      await expectErr(
        resolve(m.market, injectPrice({ price: 1n, publishTime: m.expiryTs + 181n, owner: PYTH_RECEIVER_COMPAT_ID })),
        "PublishTimeOutsideWindow"
      );
      const pu = injectPrice({ price: 149_99999999n, publishTime: m.expiryTs, owner: PYTH_RECEIVER_COMPAT_ID });
      await resolve(m.market, pu);
      const mk = await program.account.market.fetch(m.market);
      expect(mk.status).to.deep.eq({ resolved: {} });
      expect(mk.outcome).to.deep.eq({ no: {} });
      expect(mk.settledPublishTime.toString()).to.eq(m.expiryTs.toString());
      expect(mk.settledReceiver.toBase58()).to.eq(PYTH_RECEIVER_COMPAT_ID.toBase58());
      // bob: 1.01 NO pool, total 2.02 => bob gets floor(1 * 2.02 / 1.01) = 2 SOL
      expect(await claimDelta(m.market, bob)).to.eq(BigInt(2 * SOL));
      await expectErr(claim(m.market, alice), "NothingToClaim");
    });
  });

  describe("one-sided pool", () => {
    it("voids when the winning side is empty and refunds everyone", async () => {
      const m = await createMarket({ strike: 150_00000000n });
      await buy(m.market, alice, "yes", 2 * SOL);
      await buy(m.market, bob, "yes", 1 * SOL);
      setTime(m.expiryTs + 10n);
      // price below strike => NO wins, but NO pool is empty => Voided
      await resolve(m.market, injectPrice({ price: 140_00000000n, publishTime: m.expiryTs + 3n }));
      const mk = await program.account.market.fetch(m.market);
      expect(mk.status).to.deep.eq({ voided: {} });
      expect(await claimDelta(m.market, alice)).to.eq(BigInt(2 * SOL));
      expect(await claimDelta(m.market, bob)).to.eq(BigInt(1 * SOL));
      await expectErr(claim(m.market, bob), "AlreadyClaimed");
      expect(bal(m.vault)).to.eq(svm.minimumBalanceForRentExemption(0n));
    });
  });

  describe("void_market after grace", () => {
    it("refunds everyone if never resolved", async () => {
      const seed = 0.05 * SOL;
      const m = await createMarket({ strike: 150_00000000n, seedYes: seed, seedNo: seed, window: 60 });
      await buy(m.market, alice, "yes", 1.5 * SOL);
      await buy(m.market, bob, "no", 0.5 * SOL);
      await buy(m.market, bob, "yes", 0.25 * SOL);

      const deadline = m.expiryTs + 60n + BigInt(VOID_GRACE_SECS);
      setTime(m.expiryTs);
      await expectErr(voidMarket(m.market), "VoidTooEarly");
      setTime(deadline);
      await expectErr(voidMarket(m.market), "VoidTooEarly");
      setTime(deadline + 1n);
      await voidMarket(m.market);
      const mk = await program.account.market.fetch(m.market);
      expect(mk.status).to.deep.eq({ voided: {} });

      await expectErr(resolve(m.market, injectPrice({ price: 1n, publishTime: m.expiryTs + 1n })), "MarketNotOpen");
      await expectErr(voidMarket(m.market), "MarketNotOpen");

      expect(await claimDelta(m.market, alice)).to.eq(BigInt(1.5 * SOL));
      expect(await claimDelta(m.market, bob)).to.eq(BigInt(0.75 * SOL));
      expect(await claimDelta(m.market, creator)).to.eq(BigInt(2 * seed));
      await expectErr(claim(m.market, alice), "AlreadyClaimed");
      expect(bal(m.vault)).to.eq(svm.minimumBalanceForRentExemption(0n));
    });
  });

  describe("signer / account substitution", () => {
    it("cannot claim someone else's position, use another market's vault, or skip the user signature", async () => {
      const m = await createMarket({ strike: 150_00000000n });
      const m2 = await createMarket({ strike: 150_00000000n, seedYes: 0.01 * SOL, seedNo: 0.01 * SOL });
      await buy(m.market, alice, "yes", 1 * SOL);
      await buy(m.market, bob, "no", 1 * SOL);
      setTime(m.expiryTs + 10n);
      await resolve(m.market, injectPrice({ price: 160_00000000n, publishTime: m.expiryTs + 3n }));
      const eve = Keypair.generate();
      svm.airdrop(eve.publicKey, BigInt(1 * SOL));
      // eve signs but passes alice's position => position PDA seeds (market, user) don't match
      svm.expireBlockhash();
      await expectErr(
        program.methods.claim().accountsStrict({
          market: m.market, vault: vaultPda(m.market), position: positionPda(m.market, alice.publicKey),
          user: eve.publicKey, systemProgram: SystemProgram.programId,
        }).signers([eve]).rpc(),
        "ConstraintSeeds"
      );
      // alice tries to drain another market's vault
      svm.expireBlockhash();
      await expectErr(
        program.methods.claim().accountsStrict({
          market: m.market, vault: vaultPda(m2.market), position: positionPda(m.market, alice.publicKey),
          user: alice.publicKey, systemProgram: SystemProgram.programId,
        }).signers([alice]).rpc(),
        "ConstraintSeeds"
      );
      // alice's claim without alice's signature (fee payer only) must be rejected
      svm.expireBlockhash();
      let failed = false;
      try {
        const ix = await program.methods.claim().accountsStrict({
          market: m.market, vault: vaultPda(m.market), position: positionPda(m.market, alice.publicKey),
          user: alice.publicKey, systemProgram: SystemProgram.programId,
        }).instruction();
        ix.keys.forEach((k) => { if (k.pubkey.equals(alice.publicKey)) k.isSigner = false; });
        await provider.sendAndConfirm!(new (require("@solana/web3.js").Transaction)().add(ix));
      } catch { failed = true; }
      expect(failed, "unsigned claim must fail").to.eq(true);
      // the real owner can still claim exactly 2 SOL
      expect(await claimDelta(m.market, alice)).to.eq(BigInt(2 * SOL));
    });

    it("void_market is rejected before expiry + window + grace and on resolved markets", async () => {
      const m = await createMarket({ strike: 150_00000000n, seedYes: 0.01 * SOL, seedNo: 0.01 * SOL, window: 60 });
      setTime(m.expiryTs + 61n);
      await expectErr(voidMarket(m.market), "VoidTooEarly");
      await resolve(m.market, injectPrice({ price: 160_00000000n, publishTime: m.expiryTs + 30n }));
      setTime(m.expiryTs + 60n + BigInt(VOID_GRACE_SECS) + 1n);
      await expectErr(voidMarket(m.market), "MarketNotOpen");
    });
  });

  describe("admin pause", () => {
    it("only admin can pause; paused blocks create/buy", async () => {
      svm.expireBlockhash();
      await expectErr(
        program.methods.setPaused(true).accountsStrict({ config: configPda(), admin: alice.publicKey }).signers([alice]).rpc(),
        "Unauthorized"
      );
      const m = await createMarket({ strike: 1n });
      svm.expireBlockhash();
      await program.methods.setPaused(true).accountsStrict({ config: configPda(), admin: payer.publicKey }).rpc();
      await expectErr(buy(m.market, alice, "yes", SOL), "Paused");
      svm.expireBlockhash();
      await program.methods.setPaused(false).accountsStrict({ config: configPda(), admin: payer.publicKey }).rpc();
      await buy(m.market, alice, "yes", SOL);
    });
  });
});
