// Scripted/headless wallet-flow test on devnet. Devnet technical demo. Test tokens have no value. No real-money markets.
// Uses freshly generated devnet-only TEST wallets (keys/test-wallets/*.json, chmod 600, git-ignored). Each test wallet
// signs AND pays its own fees, exactly like a browser wallet would. The deployer only funds them with tiny amounts.
//
//   tsx scripts/wallet-flow-devnet.ts flow   # A) create -> buy YES/NO -> settle (by a test wallet) -> claim / loser & double claim fail
//                                            # B) one-sided market -> resolve => Voided -> refund
//                                            # C) create a market that nobody settles (added to keeper skip list)
//   tsx scripts/wallet-flow-devnet.ts void   # C) after expiry + window + 1h grace: void_market by a test wallet -> refunds
//   tsx scripts/wallet-flow-devnet.ts sweep  # return test-wallet SOL to the deployer
// Results: e2e-results/wallet-flow-devnet.json (appended per phase). State: e2e-results/wallet-flow-state.json
import * as fs from "fs";
import * as path from "path";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import {
  ROOT, connect, chainNow, createMarket, buyIx, claimIx, closePositionIx, currentPrice, tryResolveFromPush,
  txLink, sol, sleep, statusName, main, FEEDS, isLocalRpc, Ctx,
} from "./common";
import { VOID_GRACE_SECS } from "../sdk/lib";

const WALLET_DIR = path.join(ROOT, "keys/test-wallets");
const OUT = path.join(ROOT, "e2e-results/wallet-flow-devnet.json");
const STATE = path.join(ROOT, "e2e-results/wallet-flow-state.json");
const SKIP = path.join(ROOT, "e2e-results/keeper-skip.txt");
const FUND = Math.round(0.05 * LAMPORTS_PER_SOL);
const BET = Math.round(0.01 * LAMPORTS_PER_SOL);
const SOL_FEED = (FEEDS as any)["SOL/USD"] ?? "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";

type Step = { phase: string; step: string; signature?: string; explorer?: string; note?: string };
const steps: Step[] = [];
function record(phase: string, step: string, signature?: string, note?: string) {
  steps.push({ phase, step, signature, explorer: signature ? txLink(signature) : undefined, note });
  console.log(`✔ [${phase}] ${step}${signature ? `\n    ${txLink(signature)}` : ""}${note ? ` (${note})` : ""}`);
}
function flush(extra: object = {}) {
  const prev = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : { runs: [] };
  prev.runs.push({ at: new Date().toISOString(), steps, ...extra });
  fs.writeFileSync(OUT, JSON.stringify(prev, null, 2));
}
async function expectFail(phase: string, label: string, p: Promise<unknown>, code: string) {
  try { await p; } catch (e: any) {
    const t = [e?.message, ...(e?.logs ?? []), ...(e?.transactionLogs ?? [])].join("\n");
    if (!t.includes(code)) throw new Error(`${label}: expected ${code}, got ${e?.message}`);
    record(phase, `${label} — failed as expected with ${code}`);
    return;
  }
  throw new Error(`${label}: expected failure ${code}`);
}

/** Load or create a devnet-only test wallet. File mode 600; secret never printed. */
function testWallet(name: string): Keypair {
  fs.mkdirSync(WALLET_DIR, { recursive: true, mode: 0o700 });
  const f = path.join(WALLET_DIR, `${name}.json`);
  if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  fs.chmodSync(f, 0o600);
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(f, "utf8"))));
}
function skip(market: PublicKey) {
  fs.appendFileSync(SKIP, market.toBase58() + "\n");
}

async function topUp(funder: Ctx, ks: Keypair[], min: number) {
  const tx = new Transaction();
  for (const k of ks) {
    const b = await funder.connection.getBalance(k.publicKey);
    if (b < min) tx.add(SystemProgram.transfer({ fromPubkey: funder.wallet.publicKey, toPubkey: k.publicKey, lamports: FUND - b }));
  }
  if (tx.instructions.length) record("setup", `fund test wallets from deployer (top up to ${sol(FUND)})`, await funder.provider.sendAndConfirm(tx));
}

async function strikeNow(ctx: Ctx) {
  const p = await currentPrice(ctx.connection, SOL_FEED);
  if (!p) throw new Error("no fresh SOL/USD Pyth push feed");
  return p;
}

async function waitResolve(ctx: Ctx, phase: string, market: PublicKey) {
  for (;;) {
    const m = await ctx.program.account.market.fetch(market);
    if (statusName(m.status) !== "open") throw new Error("market already settled by someone else");
    const now = await chainNow(ctx.connection);
    if (now >= m.expiryTs.toNumber()) {
      const r = await tryResolveFromPush(ctx, market, m as any);
      if (r) {
        const after = await ctx.program.account.market.fetch(market);
        record(phase, `resolve by test wallet ${ctx.wallet.publicKey.toBase58().slice(0, 6)}… from Pyth push feed ${r.priceAccount} (publish_time ${r.publishTime}) → status=${statusName(after.status)} outcome=${statusName(after.outcome)}`, r.signatures[0]);
        return after;
      }
      if (now > m.expiryTs.toNumber() + m.settleWindowSecs) throw new Error("missed settle window");
    }
    await sleep(3000);
  }
}

main(async () => {
  if (isLocalRpc()) console.log("(local validator)");
  const phase = process.argv[2] ?? "flow";
  const funder = await connect();
  const creatorK = testWallet("creator"), aliceK = testWallet("alice"), bobK = testWallet("bob");
  const [creator, alice, bob] = await Promise.all([creatorK, aliceK, bobK].map((w) => connect({ wallet: w })));
  console.log(`test wallets: creator ${creatorK.publicKey.toBase58()} alice ${aliceK.publicKey.toBase58()} bob ${bobK.publicKey.toBase58()}`);

  if (phase === "flow") {
    await topUp(funder, [creatorK, aliceK, bobK], Math.round(0.035 * LAMPORTS_PER_SOL));
    const now = await chainNow(creator.connection);
    const p = await strikeNow(creator);

    // ---- A) normal market: create (test wallet) -> buys -> settle -> claim -------------------------------
    const a = await createMarket(creator, {
      feedHex: SOL_FEED, symbol: "SOL/USD", strikePrice: p.price, strikeExpo: p.expo,
      closeTs: now + 60, expiryTs: now + 80, settleWindowSecs: 180, seedYes: 2_000_000, seedNo: 2_000_000,
    });
    skip(a.market); // the keeper must not race the test wallet
    record("A", `creator creates SOL/USD market #${a.id} ${a.market.toBase58()} strike=${p.price}e${p.expo} seed 0.002/0.002`, a.sig);
    record("A", `alice buys YES ${sol(BET)}`, await buyIx(alice, a.market, aliceK.publicKey, "yes", BET).rpc());
    record("A", `bob buys NO ${sol(BET)}`, await buyIx(bob, a.market, bobK.publicKey, "no", BET).rpc());

    // ---- B) one-sided market: strike $1 => YES certain; only NO stakes => winning pool empty => Voided -------
    const b = await createMarket(creator, {
      feedHex: SOL_FEED, symbol: "SOL/USD", strikePrice: 100000000n, strikeExpo: -8,
      closeTs: now + 60, expiryTs: now + 80, settleWindowSecs: 180, seedYes: 0, seedNo: 0,
    });
    skip(b.market);
    record("B", `creator creates one-sided SOL/USD > $1 market #${b.id} ${b.market.toBase58()} (no seed)`, b.sig);
    record("B", `bob buys NO ${sol(BET)} (only stake)`, await buyIx(bob, b.market, bobK.publicKey, "no", BET).rpc());

    // ---- C) market nobody settles -> void_market after grace ----------------------------------------------
    const c = await createMarket(creator, {
      feedHex: SOL_FEED, symbol: "SOL/USD", strikePrice: p.price, strikeExpo: p.expo,
      closeTs: now + 40, expiryTs: now + 60, settleWindowSecs: 30, seedYes: 0, seedNo: 0,
    });
    skip(c.market);
    record("C", `creator creates SOL/USD market #${c.id} ${c.market.toBase58()} that nobody will settle (window 30s)`, c.sig);
    record("C", `alice buys YES ${sol(BET)}`, await buyIx(alice, c.market, aliceK.publicKey, "yes", BET).rpc());
    record("C", `bob buys NO ${sol(BET)}`, await buyIx(bob, c.market, bobK.publicKey, "no", BET).rpc());
    fs.writeFileSync(STATE, JSON.stringify({ voidMarket: c.market.toBase58(), voidAfter: now + 60 + 30 + VOID_GRACE_SECS }, null, 2));

    // A: settle + claims
    await expectFail("A", "alice claims before settlement", claimIx(alice, a.market, aliceK.publicKey).rpc(), "MarketNotSettled");
    const am = await waitResolve(alice, "A", a.market);
    const yesWon = statusName(am.outcome) === "yes";
    const [win, winK, lose, loseK] = yesWon ? [alice, aliceK, bob, bobK] : [bob, bobK, alice, aliceK];
    const before = await win.connection.getBalance(winK.publicKey);
    const sig = await claimIx(win, a.market, winK.publicKey).rpc();
    const after = await win.connection.getBalance(winK.publicKey);
    record("A", `winner ${yesWon ? "alice (YES)" : "bob (NO)"} claims (balance +${sol(after - before)} net of fee; pool 0.024 * stake share)`, sig);
    await expectFail("A", "winner double-claim", claimIx(win, a.market, winK.publicKey).rpc(), "AlreadyClaimed");
    await expectFail("A", "loser claim", claimIx(lose, a.market, loseK.publicKey).rpc(), "NothingToClaim");
    record("A", "creator claims its winning-side seed share", await claimIx(creator, a.market, creatorK.publicKey).rpc());
    for (const [ctx, k, n] of [[win, winK, "winner"], [lose, loseK, "loser"], [creator, creatorK, "creator"]] as const)
      record("A", `close_position ${n} (rent back)`, await closePositionIx(ctx, a.market, k.publicKey).rpc());

    // B: resolve -> voided -> refund
    const bm = await waitResolve(bob, "B", b.market);
    if (statusName(bm.status) !== "voided") throw new Error(`B expected voided, got ${statusName(bm.status)}`);
    const b0 = await bob.connection.getBalance(bobK.publicKey);
    const rs = await claimIx(bob, b.market, bobK.publicKey).rpc();
    record("B", `bob claims full refund (balance +${sol((await bob.connection.getBalance(bobK.publicKey)) - b0)} net of fee)`, rs);
    await expectFail("B", "bob double refund", claimIx(bob, b.market, bobK.publicKey).rpc(), "AlreadyClaimed");
    record("B", "close_position bob", await closePositionIx(bob, b.market, bobK.publicKey).rpc());

    // C: void too early must fail
    await expectFail("C", "void_market before expiry + window + 1h grace", alice.program.methods.voidMarket().accountsStrict({ market: c.market, caller: aliceK.publicKey }).rpc(), "VoidTooEarly");
    flush({ phase: "flow", voidMarket: c.market.toBase58() });
    console.log(`FLOW PASSED. void phase allowed after ${new Date((now + 60 + 30 + VOID_GRACE_SECS) * 1000).toISOString()} → run: tsx scripts/wallet-flow-devnet.ts void`);
  } else if (phase === "void") {
    const st = JSON.parse(fs.readFileSync(STATE, "utf8"));
    const market = new PublicKey(st.voidMarket);
    while ((await chainNow(bob.connection)) <= st.voidAfter) { console.log("waiting for grace to pass..."); await sleep(30_000); }
    const m0 = await bob.program.account.market.fetch(market);
    if (statusName(m0.status) === "open")
      record("C", `bob (any wallet) calls void_market on ${market.toBase58()}`, await bob.program.methods.voidMarket().accountsStrict({ market, caller: bobK.publicKey }).rpc());
    else record("C", `market already ${statusName(m0.status)} (keeper?)`);
    const m = await bob.program.account.market.fetch(market);
    if (statusName(m.status) !== "voided") throw new Error("expected voided");
    for (const [ctx, k, n] of [[alice, aliceK, "alice"], [bob, bobK, "bob"]] as const) {
      const b0 = await ctx.connection.getBalance(k.publicKey);
      const s = await claimIx(ctx, market, k.publicKey).rpc();
      record("C", `${n} claims refund (balance +${sol((await ctx.connection.getBalance(k.publicKey)) - b0)} net of fee)`, s);
      await expectFail("C", `${n} double refund`, claimIx(ctx, market, k.publicKey).rpc(), "AlreadyClaimed");
      record("C", `close_position ${n}`, await closePositionIx(ctx, market, k.publicKey).rpc());
    }
    flush({ phase: "void" });
    console.log("VOID PHASE PASSED");
  } else if (phase === "sweep") {
    for (const [ctx, k] of [[creator, creatorK], [alice, aliceK], [bob, bobK]] as const) {
      const b = await ctx.connection.getBalance(k.publicKey);
      if (b > 5000) record("sweep", `return ${sol(b - 5000)} from ${k.publicKey.toBase58()}`,
        await ctx.provider.sendAndConfirm(new Transaction().add(SystemProgram.transfer({ fromPubkey: k.publicKey, toPubkey: funder.wallet.publicKey, lamports: b - 5000 }))));
    }
    flush({ phase: "sweep" });
  }
});
