// End-to-end flow against devnet (default) or a local solana-test-validator (RPC=http://127.0.0.1:8899).
// Devnet technical demo. Test tokens have no value. No real-money markets.
//
// create SOL/USD market (expiry ~now+90s) -> user A buys YES, user B buys NO -> wait for expiry ->
// resolve (Hermes+receiver if PYTH_API_KEY works, else sponsored feed / PRICE_ACCOUNT) -> winner claims ->
// double-claim fails -> loser claim fails -> close positions -> sweep throwaway users back to the funder.
//
// Users are throwaway keypairs kept only in memory, funded by transfer from the funder (WALLET), and swept back.
// Local mode: the funder is an in-memory keypair airdropped by the LOCAL validator (never devnet airdrop).
// Env: E2E_EXPIRY_SECS (90), E2E_USER_FUND_LAMPORTS (50_000_000), E2E_BET_LAMPORTS (20_000_000),
//      PRICE_ACCOUNT (local: injected PriceUpdateV2 printed by scripts/local-validator.sh).
import { LAMPORTS_PER_SOL, Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import {
  FEEDS, PROGRAM_ID, ROOT, RPC, addrLink, chainNow, claimIx, closePositionIx, connect, createMarket, currentPrice,
  describeMarket, ensureConfig, formatPrice, isLocalRpc, main, readPriceAccount, resolveMarket, sol, statusName, txLink, buyIx, Ctx,
} from "./common";

const FEED = FEEDS["SOL/USD"];
const EXPIRY_SECS = Number(process.env.E2E_EXPIRY_SECS ?? 90);
const FUND = Number(process.env.E2E_USER_FUND_LAMPORTS ?? 50_000_000);
const BET = Number(process.env.E2E_BET_LAMPORTS ?? 20_000_000);

type Step = { step: string; signature?: string; explorer?: string; note?: string };
const steps: Step[] = [];
function record(step: string, signature?: string, note?: string) {
  steps.push({ step, signature, explorer: signature ? txLink(signature) : undefined, note });
  console.log(`✔ ${step}${note ? ` — ${note}` : ""}${signature ? `\n    ${txLink(signature)}` : ""}`);
}

async function expectFail(p: Promise<unknown>, code: string, step: string) {
  try {
    await p;
  } catch (e: any) {
    const text = [e?.message, e?.error?.errorCode?.code, ...(e?.logs ?? []), ...(e?.transactionLogs ?? [])].join("\n");
    if (!text.includes(code)) throw new Error(`${step}: expected ${code}, got: ${text.slice(0, 500)}`);
    record(step, undefined, `failed as expected with ${code}`);
    return;
  }
  throw new Error(`${step}: expected failure ${code} but tx succeeded`);
}

main(async () => {
  const local = isLocalRpc();
  let funder: Keypair | undefined;
  if (local && !process.env.WALLET) {
    funder = Keypair.generate();
  }
  const ctx: Ctx = await connect(funder ? { wallet: funder } : {});
  const startedAt = new Date();
  console.log(`E2E on ${local ? "LOCAL validator" : "DEVNET"} ${RPC}\nprogram ${PROGRAM_ID.toBase58()} funder ${ctx.wallet.publicKey.toBase58()}`);

  if (funder) {
    const sig = await ctx.connection.requestAirdrop(funder.publicKey, 10 * LAMPORTS_PER_SOL); // local validator only
    await ctx.connection.confirmTransaction(sig, "confirmed");
    record("local validator airdrop to in-memory funder", sig);
  }
  const prog = await ctx.connection.getAccountInfo(PROGRAM_ID);
  if (!prog?.executable) throw new Error("program not deployed on this cluster");
  const startBal = await ctx.connection.getBalance(ctx.wallet.publicKey);
  console.log(`funder balance ${sol(startBal)}`);
  const minNeeded = 2 * FUND + 10_000_000;
  if (startBal < minNeeded) throw new Error(`funder needs >= ${sol(minNeeded)}`);

  const cfgSig = await ensureConfig(ctx);
  if (cfgSig) record("initialize_config", cfgSig);

  // --- timing & strike ---------------------------------------------------------------------------
  const priceAccount = process.env.PRICE_ACCOUNT ? new PublicKey(process.env.PRICE_ACCOUNT) : undefined;
  const now = await chainNow(ctx.connection);
  let expiry = now + EXPIRY_SECS;
  let strike: { price: bigint; expo: number; source: string };
  if (priceAccount) {
    const d = await readPriceAccount(ctx.connection, priceAccount);
    if (!d) throw new Error(`PRICE_ACCOUNT ${priceAccount.toBase58()} not found`);
    const pt = Number(d.message.publishTime);
    expiry = pt - 30; // the injected publish_time must fall inside [expiry, expiry + 120]
    if (expiry < now + 30) throw new Error(`PRICE_ACCOUNT publish_time ${pt} too close (now ${now}); restart the local validator`);
    strike = { price: d.message.price, expo: d.message.exponent, source: `PRICE_ACCOUNT ${priceAccount.toBase58()}` };
  } else {
    const p = await currentPrice(ctx.connection, FEED);
    if (!p) throw new Error("no SOL/USD price source (Hermes key or fresh sponsored feed)");
    strike = p;
  }
  const close = expiry - 20;
  console.log(`strike ${formatPrice(strike.price, strike.expo)} from ${strike.source}; close ${close} expiry ${expiry} (now ${now})`);

  const { market, id, sig: createSig } = await createMarket(ctx, {
    feedHex: FEED, symbol: "SOL/USD", strikePrice: strike.price, strikeExpo: strike.expo,
    closeTs: close, expiryTs: expiry, settleWindowSecs: 120, seedYes: 0, seedNo: 0,
  });
  record(`create_market #${id} ${market.toBase58()}`, createSig);

  // --- throwaway users ------------------------------------------------------------------------------
  const A = Keypair.generate();
  const B = Keypair.generate();
  const users = [A, B];
  try {
    const fundTx = new Transaction().add(
      ...users.map((u) => SystemProgram.transfer({ fromPubkey: ctx.wallet.publicKey, toPubkey: u.publicKey, lamports: FUND }))
    );
    record(`fund users A ${A.publicKey.toBase58()} / B ${B.publicKey.toBase58()} with ${sol(FUND)} each`, await ctx.provider.sendAndConfirm(fundTx));

    // The funder (provider wallet) pays tx fees; users sign for their stake + position rent.
    record(`A buys YES ${sol(BET)}`, await buyIx(ctx, market, A.publicKey, "yes", BET).signers([A]).rpc());
    record(`B buys NO ${sol(BET)}`, await buyIx(ctx, market, B.publicKey, "no", BET).signers([B]).rpc());
    console.log(describeMarket(market, await ctx.program.account.market.fetch(market)));

    // --- resolve -----------------------------------------------------------------------------------
    const res = await resolveMarket(ctx, market, { wait: true, priceAccount, log: (s) => console.log(`  ${s}`) });
    res.signatures.forEach((s, i) => record(`resolve via ${res.path} (${i + 1}/${res.signatures.length})`, s));
    const m = await ctx.program.account.market.fetch(market);
    console.log(describeMarket(market, m));
    if (statusName(m.status) !== "resolved") throw new Error(`unexpected status ${statusName(m.status)}`);
    const yesWon = statusName(m.outcome) === "yes";
    const [winner, loser] = yesWon ? [A, B] : [B, A];
    const wName = yesWon ? "A (YES)" : "B (NO)";
    const lName = yesWon ? "B (NO)" : "A (YES)";

    // --- claims ------------------------------------------------------------------------------------
    const before = await ctx.connection.getBalance(winner.publicKey);
    const claimSig = await claimIx(ctx, market, winner.publicKey).signers([winner]).rpc();
    const gained = (await ctx.connection.getBalance(winner.publicKey)) - before;
    const expected = 2 * BET; // winner takes the whole pool (only bettor on the winning side)
    if (gained !== expected) throw new Error(`winner payout ${gained} != expected ${expected}`);
    record(`winner ${wName} claims ${sol(gained)}`, claimSig);
    await expectFail(claimIx(ctx, market, winner.publicKey).signers([winner]).rpc(), "AlreadyClaimed", `winner ${wName} double-claim`);
    await expectFail(claimIx(ctx, market, loser.publicKey).signers([loser]).rpc(), "NothingToClaim", `loser ${lName} claim`);

    for (const [u, n] of [[winner, wName], [loser, lName]] as const) {
      record(`close_position ${n} (rent back to user)`, await closePositionIx(ctx, market, u.publicKey).signers([u]).rpc());
    }
  } finally {
    // --- sweep everything back to the funder (funder pays the fee, so balances go to exactly 0) ---
    for (const u of users) {
      const lamports = await ctx.connection.getBalance(u.publicKey);
      if (lamports === 0) continue;
      try {
        const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: u.publicKey, toPubkey: ctx.wallet.publicKey, lamports }));
        record(`sweep ${sol(lamports)} from ${u.publicKey.toBase58()} back to funder`, await ctx.provider.sendAndConfirm(tx, [u]));
      } catch (e: any) {
        console.error(`sweep failed for ${u.publicKey.toBase58()}: ${e.message}`);
      }
    }
  }

  const endBal = await ctx.connection.getBalance(ctx.wallet.publicKey);
  const out = {
    cluster: local ? "local" : "devnet",
    rpc: RPC,
    program: PROGRAM_ID.toBase58(),
    market: market.toBase58(),
    marketId: id,
    marketExplorer: addrLink(market),
    funder: ctx.wallet.publicKey.toBase58(),
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    funderSpentLamports: startBal - endBal,
    final: describeMarket(market, await ctx.program.account.market.fetch(market)),
    steps,
  };
  const dir = path.join(ROOT, "e2e-results");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${local ? "local" : "devnet"}-${startedAt.toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
  console.log(`\nE2E PASSED. funder spent ${sol(startBal - endBal)} (market+vault rent + fees). Results: ${path.relative(ROOT, file)}`);
});
