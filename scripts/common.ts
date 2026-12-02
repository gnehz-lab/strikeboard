// Shared helpers for StrikeBoard devnet/local scripts.
// Devnet technical demo. Test tokens have no value. No real-money markets.
//
// Env:
//   RPC            default https://api.devnet.solana.com. Must be devnet (genesis-checked) or a localhost validator.
//   WALLET         default keys/devnet-deployer.json (loaded in-process; never printed).
//   PYTH_API_KEY   optional. Hermes price-update endpoints have required an API key (Bearer) since 2026-08;
//                  without it the Hermes path is skipped and the on-chain sponsored feed fallback is used.
//   HERMES_URL     default https://hermes.pyth.network
//   PRICE_MAX_AGE_SECS max age of the sponsored feed used for strikes (default 300).
//   PRICE_ACCOUNT  optional override: a receiver-owned PriceUpdateV2 account to use as the fallback price source.
import { AnchorProvider, BN, Program, Wallet } from "@coral-xyz/anchor";
import {
  Commitment,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Signer,
  SystemProgram,
  TransactionInstruction,
  VersionedTransaction,
} from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import {
  FEEDS,
  PROGRAM_ID,
  PYTH_RECEIVER_ID,
  VOID_GRACE_SECS,
  configPda,
  decodePriceUpdateV2,
  formatPrice,
  getProgram,
  marketPda,
  positionPda,
  vaultPda,
} from "../sdk/lib";
import type { Strikeboard } from "../target/types/strikeboard";

export const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
export const DEFAULT_RPC = "https://api.devnet.solana.com";
export const PUSH_ORACLE_ID = new PublicKey("pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT");
export const ROOT = path.join(__dirname, "..");

export const RPC = process.env.RPC ?? DEFAULT_RPC;
export const WALLET_PATH = process.env.WALLET ?? path.join(ROOT, "keys/devnet-deployer.json");
export const HERMES_URL = (process.env.HERMES_URL ?? "https://hermes.pyth.network").replace(/\/$/, "");
export const PYTH_API_KEY = process.env.PYTH_API_KEY;

export function isLocalRpc(url = RPC): boolean {
  const h = new URL(url).hostname;
  return h === "localhost" || h === "127.0.0.1" || h === "0.0.0.0" || h === "::1";
}

export type Ctx = {
  connection: Connection;
  wallet: Keypair;
  provider: AnchorProvider;
  program: Program<Strikeboard>;
  local: boolean;
};

/** Connect + mainnet guard: refuse unless genesis == devnet, or the RPC is a localhost test validator. */
export async function connect(opts: { wallet?: Keypair; commitment?: Commitment } = {}): Promise<Ctx> {
  const connection = new Connection(RPC, opts.commitment ?? "confirmed");
  const genesis = await connection.getGenesisHash();
  const local = isLocalRpc();
  if (genesis === MAINNET_GENESIS) throw new Error(`REFUSING: ${RPC} is MAINNET (genesis ${genesis})`);
  if (!local && genesis !== DEVNET_GENESIS)
    throw new Error(`REFUSING: ${RPC} genesis ${genesis} != devnet ${DEVNET_GENESIS}`);
  const wallet = opts.wallet ?? loadWallet();
  const provider = new AnchorProvider(connection, new Wallet(wallet), {
    commitment: opts.commitment ?? "confirmed",
    preflightCommitment: opts.commitment ?? "confirmed",
  });
  return { connection, wallet, provider, program: getProgram(provider), local };
}

/** Load a keypair file. The secret is never logged. */
export function loadWallet(file = WALLET_PATH): Keypair {
  if (!fs.existsSync(file)) throw new Error(`wallet file not found: ${file} (set WALLET=...)`);
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8"))));
}

export function clusterParam(): string {
  return isLocalRpc() ? `cluster=custom&customUrl=${encodeURIComponent(RPC)}` : "cluster=devnet";
}
export const txLink = (sig: string) => `https://explorer.solana.com/tx/${sig}?${clusterParam()}`;
export const addrLink = (a: PublicKey | string) => `https://explorer.solana.com/address/${a.toString()}?${clusterParam()}`;
export const sol = (lamports: number | bigint | BN) => `${(Number(lamports.toString()) / LAMPORTS_PER_SOL).toFixed(6)} SOL`;
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Cluster unix time (from the latest block), falling back to wall clock. */
export async function chainNow(connection: Connection): Promise<number> {
  try {
    const t = await connection.getBlockTime(await connection.getSlot("confirmed"));
    if (t) return t;
  } catch {}
  return Math.floor(Date.now() / 1000);
}

export function feedHexOf(feedId: number[] | Uint8Array): string {
  return Buffer.from(feedId).toString("hex");
}
export function symbolForFeed(hex: string): string | undefined {
  return (Object.entries(FEEDS) as [string, string][]).find(([, v]) => v === hex)?.[0];
}

/** Accept a market pubkey or a numeric market id. */
export function parseMarketArg(arg: string | undefined): PublicKey {
  if (!arg) throw new Error("usage: <market pubkey | market id>");
  return /^\d+$/.test(arg) ? marketPda(BigInt(arg)) : new PublicKey(arg);
}

export type MarketAccount = Awaited<ReturnType<Program<Strikeboard>["account"]["market"]["fetch"]>>;
export const statusName = (s: object) => Object.keys(s)[0];

export function describeMarket(pk: PublicKey, m: MarketAccount): string {
  const st = statusName(m.status);
  const iso = (t: BN) => new Date(t.toNumber() * 1000).toISOString().replace(".000", "");
  let s =
    `#${m.id.toString()} ${pk.toBase58()} ${m.symbol} > ${formatPrice(BigInt(m.strikePrice.toString()), m.strikeExpo)}` +
    ` | close ${iso(m.closeTs)} expiry ${iso(m.expiryTs)} window ${m.settleWindowSecs}s` +
    ` | YES ${sol(m.yesPool)} NO ${sol(m.noPool)} | ${st}`;
  if (st !== "open")
    s += ` outcome=${statusName(m.outcome)} settled=${formatPrice(BigInt(m.settledPrice.toString()), m.settledExpo)} @${m.settledPublishTime.toString()}`;
  return s;
}

// ------------------------------------------------------------------------------------------------
// Pyth price sources
// ------------------------------------------------------------------------------------------------

/** Pyth push-oracle "sponsored" price feed account (shard 0) for a feed id. */
export function sponsoredFeedAccount(feedHex: string, shard = 0): PublicKey {
  const s = Buffer.alloc(2);
  s.writeUInt16LE(shard);
  return PublicKey.findProgramAddressSync([s, Buffer.from(feedHex, "hex")], PUSH_ORACLE_ID)[0];
}

export async function readPriceAccount(connection: Connection, key: PublicKey) {
  const acc = await connection.getAccountInfo(key, "confirmed");
  if (!acc) return null;
  if (!acc.owner.equals(PYTH_RECEIVER_ID)) throw new Error(`${key.toBase58()} not owned by Pyth receiver`);
  return decodePriceUpdateV2(acc.data);
}

export type HermesUpdate = {
  binary: string[]; // base64 accumulator updates
  parsed: { id: string; price: { price: string; expo: number; publish_time: number } }[];
};

export class HermesUnauthorized extends Error {}

async function hermesGet(pathAndQuery: string): Promise<HermesUpdate> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (PYTH_API_KEY) headers.authorization = `Bearer ${PYTH_API_KEY}`;
  const r = await fetch(`${HERMES_URL}${pathAndQuery}`, { headers });
  if (r.status === 401 || r.status === 403)
    throw new HermesUnauthorized(
      `Hermes ${r.status} unauthorized${PYTH_API_KEY ? " (PYTH_API_KEY rejected)" : " (set PYTH_API_KEY)"}`
    );
  if (!r.ok) throw new Error(`Hermes ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j: any = await r.json();
  return { binary: j.binary.data, parsed: j.parsed };
}

/** First Hermes update at/after `ts` for one feed (GET /v2/updates/price/{ts}). */
export function hermesUpdateAt(ts: number, feedHex: string) {
  return hermesGet(`/v2/updates/price/${ts}?ids[]=${feedHex}&encoding=base64&parsed=true`);
}
export function hermesLatest(feedHex: string) {
  return hermesGet(`/v2/updates/price/latest?ids[]=${feedHex}&encoding=base64&parsed=true`);
}

/**
 * Current price for strike selection: Hermes latest if an API key works, else the on-chain sponsored
 * feed account if it is fresh (< maxAgeSecs). Returns null if no usable source.
 */
export async function currentPrice(
  connection: Connection,
  feedHex: string,
  maxAgeSecs = Number(process.env.PRICE_MAX_AGE_SECS ?? 300)
): Promise<{ price: bigint; expo: number; publishTime: number; source: string } | null> {
  if (PYTH_API_KEY) {
    try {
      const u = await hermesLatest(feedHex);
      const p = u.parsed[0].price;
      return { price: BigInt(p.price), expo: p.expo, publishTime: p.publish_time, source: "hermes" };
    } catch (e: any) {
      console.warn(`  hermes latest failed: ${e.message}`);
    }
  }
  const acc = sponsoredFeedAccount(feedHex);
  const d = await readPriceAccount(connection, acc);
  if (!d) return null;
  const age = (await chainNow(connection)) - Number(d.message.publishTime);
  if (age > maxAgeSecs) {
    console.warn(`  sponsored feed ${acc.toBase58()} is stale (${age}s old) — no key-free price for this feed`);
    return null;
  }
  return {
    price: d.message.price,
    expo: d.message.exponent,
    publishTime: Number(d.message.publishTime),
    source: `sponsored ${acc.toBase58()}`,
  };
}

// ------------------------------------------------------------------------------------------------
// Resolve
// ------------------------------------------------------------------------------------------------

export type ResolveResult = { signatures: string[]; path: "hermes" | "account"; priceAccount?: string };

/**
 * Permissionless resolve.
 *  1. Hermes path (needs a working PYTH_API_KEY): fetch the first update at/after expiry_ts, post it with
 *     the Pyth receiver (FULL Wormhole verification), call our `resolve` in the same tx batch, close accounts.
 *  2. Fallback: an existing receiver-owned PriceUpdateV2 account (PRICE_ACCOUNT override, else the
 *     sponsored push-oracle feed) whose current publish_time lies in [expiry, expiry + window].
 *     With `wait`, polls until the account publishes inside the window or the window passes.
 */
export async function resolveMarket(
  ctx: Ctx,
  market: PublicKey,
  opts: { wait?: boolean; log?: (s: string) => void; priceAccount?: PublicKey; skipHermes?: boolean } = {}
): Promise<ResolveResult> {
  const log = opts.log ?? console.log;
  const { connection, program, wallet } = ctx;
  let m = await program.account.market.fetch(market);
  if (statusName(m.status) !== "open") throw new Error(`market already ${statusName(m.status)}`);
  const expiry = m.expiryTs.toNumber();
  const windowEnd = expiry + m.settleWindowSecs;
  const feedHex = feedHexOf(m.feedId);

  let now = await chainNow(connection);
  if (now < expiry) {
    if (!opts.wait) throw new Error(`not expired yet: expiry in ${expiry - now}s (use --wait)`);
    log(`waiting ${expiry - now}s for expiry...`);
    while ((now = await chainNow(connection)) < expiry) await sleep(Math.min(5000, (expiry - now) * 1000 + 500));
  }

  // 1. Hermes + receiver
  if (!opts.skipHermes) {
    try {
      const upd = await hermesUpdateAt(expiry, feedHex);
      const pt = upd.parsed[0].price.publish_time;
      log(`hermes update for ${expiry}: publish_time ${pt} price ${formatPrice(BigInt(upd.parsed[0].price.price), upd.parsed[0].price.expo)}`);
      if (pt < expiry || pt > windowEnd) {
        log(`!! Hermes update publish_time ${pt} is OUTSIDE the settlement window [${expiry}, ${windowEnd}] — cannot settle with it.`);
      } else {
        const sigs = await postAndResolve(ctx, market, feedHex, upd.binary);
        return { signatures: sigs, path: "hermes" };
      }
    } catch (e: any) {
      log(`hermes path unavailable: ${e.message}`);
    }
  }

  // 2. Existing receiver-owned account
  const acc = opts.priceAccount ?? (process.env.PRICE_ACCOUNT ? new PublicKey(process.env.PRICE_ACCOUNT) : sponsoredFeedAccount(feedHex));
  for (;;) {
    const d = await readPriceAccount(connection, acc);
    if (!d) throw new Error(`price account ${acc.toBase58()} not found`);
    const pt = Number(d.message.publishTime);
    if (d.message.feedId.toString("hex") !== feedHex) throw new Error(`price account ${acc.toBase58()} has a different feed`);
    if (pt >= expiry && pt <= windowEnd) {
      log(`using price account ${acc.toBase58()}: publish_time ${pt} price ${formatPrice(d.message.price, d.message.exponent)}`);
      const sig = await program.methods
        .resolve()
        .accountsStrict({ market, priceUpdate: acc, resolver: wallet.publicKey })
        .rpc();
      return { signatures: [sig], path: "account", priceAccount: acc.toBase58() };
    }
    now = await chainNow(connection);
    if (pt > windowEnd || now > windowEnd + 5) {
      throw new Error(
        `price account ${acc.toBase58()} publish_time ${pt} is OUTSIDE the window [${expiry}, ${windowEnd}] ` +
          `and the window has passed. Resolve needs a historical update (Hermes + PYTH_API_KEY) or, after ` +
          `${windowEnd + VOID_GRACE_SECS}, anyone can void_market (refunds).`
      );
    }
    if (!opts.wait) throw new Error(`price account publish_time ${pt} not yet inside window [${expiry}, ${windowEnd}] (use --wait)`);
    log(`price account publish_time ${pt} < expiry ${expiry}; polling...`);
    await sleep(3000);
  }
}

/** Post a Hermes accumulator update with FULL verification and call `resolve` in the same batch. */
export async function postAndResolve(ctx: Ctx, market: PublicKey, feedHex: string, binary: string[]): Promise<string[]> {
  // Lazy import: the Pyth SDK pulls a large dep tree.
  const { PythSolanaReceiver } = await import("@pythnetwork/pyth-solana-receiver");
  const receiver = new PythSolanaReceiver({
    connection: ctx.connection,
    wallet: new Wallet(ctx.wallet) as any,
    treasuryId: 0,
  });
  const builder = receiver.newTransactionBuilder({ closeUpdateAccounts: true });
  await builder.addPostPriceUpdates(binary); // FULL verification (encoded VAA + all guardian sigs)
  await builder.addPriceConsumerInstructions(async (getPriceUpdateAccount) => {
    const ix: TransactionInstruction = await ctx.program.methods
      .resolve()
      .accountsStrict({ market, priceUpdate: getPriceUpdateAccount("0x" + feedHex), resolver: ctx.wallet.publicKey })
      .instruction();
    return [{ instruction: ix, signers: [] }];
  });
  const txs = await builder.buildVersionedTransactions({ computeUnitPriceMicroLamports: 1000 });
  const sigs: string[] = [];
  for (const { tx, signers } of txs) sigs.push(await signAndSendVersioned(ctx.connection, tx, [ctx.wallet, ...signers]));
  return sigs;
}

/** Sign a versioned tx with exactly the required signers among `candidates`, send, confirm (throws with logs on error). */
export async function signAndSendVersioned(
  connection: Connection,
  tx: VersionedTransaction,
  candidates: Signer[],
  opts: { skipPreflight?: boolean } = {}
): Promise<string> {
  const req = tx.message.staticAccountKeys.slice(0, tx.message.header.numRequiredSignatures).map((k) => k.toBase58());
  const missing = req.filter((k) => !candidates.some((s) => s.publicKey.toBase58() === k));
  if (missing.length) throw new Error(`missing signer(s): ${missing.join(",")}`);
  tx.sign(candidates.filter((s) => req.includes(s.publicKey.toBase58())));
  const lastValidBlockHeight = (await connection.getBlockHeight("confirmed")) + 150;
  const sig = await connection.sendTransaction(tx, { skipPreflight: opts.skipPreflight ?? false, maxRetries: 5 });
  const res = await connection.confirmTransaction(
    { signature: sig, blockhash: tx.message.recentBlockhash, lastValidBlockHeight },
    "confirmed"
  );
  if (res.value.err) {
    const t = await connection.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }).catch(() => null);
    throw Object.assign(new Error(`tx ${sig} failed: ${JSON.stringify(res.value.err)}`), { logs: t?.meta?.logMessages ?? [] });
  }
  return sig;
}

// ------------------------------------------------------------------------------------------------
// Program instruction wrappers
// ------------------------------------------------------------------------------------------------

export async function ensureConfig(ctx: Ctx): Promise<string | null> {
  const info = await ctx.connection.getAccountInfo(configPda());
  if (info) return null;
  return ctx.program.methods
    .initializeConfig()
    .accountsStrict({ config: configPda(), admin: ctx.wallet.publicKey, systemProgram: SystemProgram.programId })
    .rpc();
}

export async function createMarket(
  ctx: Ctx,
  p: {
    feedHex: string;
    symbol: string;
    strikePrice: bigint;
    strikeExpo: number;
    closeTs: number;
    expiryTs: number;
    settleWindowSecs: number;
    seedYes: number;
    seedNo: number;
  }
): Promise<{ market: PublicKey; id: number; sig: string }> {
  const cfg = await ctx.program.account.config.fetch(configPda());
  const id = cfg.marketCount.toNumber();
  const market = marketPda(id);
  const sig = await ctx.program.methods
    .createMarket({
      feedId: Array.from(Buffer.from(p.feedHex, "hex")),
      symbol: p.symbol,
      strikePrice: new BN(p.strikePrice.toString()),
      strikeExpo: p.strikeExpo,
      closeTs: new BN(p.closeTs),
      expiryTs: new BN(p.expiryTs),
      settleWindowSecs: p.settleWindowSecs,
      seedYes: new BN(p.seedYes),
      seedNo: new BN(p.seedNo),
    })
    .accountsStrict({
      config: configPda(),
      market,
      vault: vaultPda(market),
      creatorPosition: positionPda(market, ctx.wallet.publicKey),
      creator: ctx.wallet.publicKey,
      systemProgram: SystemProgram.programId,
    })
    .rpc();
  return { market, id, sig };
}

export function buyIx(ctx: Ctx, market: PublicKey, user: PublicKey, side: "yes" | "no", lamports: number) {
  return ctx.program.methods
    .buy(side === "yes" ? { yes: {} } : { no: {} }, new BN(lamports))
    .accountsStrict({
      config: configPda(),
      market,
      vault: vaultPda(market),
      position: positionPda(market, user),
      user,
      systemProgram: SystemProgram.programId,
    });
}

export function claimIx(ctx: Ctx, market: PublicKey, user: PublicKey) {
  return ctx.program.methods.claim().accountsStrict({
    market,
    vault: vaultPda(market),
    position: positionPda(market, user),
    user,
    systemProgram: SystemProgram.programId,
  });
}

export function closePositionIx(ctx: Ctx, market: PublicKey, user: PublicKey) {
  return ctx.program.methods.closePosition().accountsStrict({ market, position: positionPda(market, user), user });
}

/** Round a Pyth price to the nearest `step` (in whole quote units, e.g. 1 = $1). */
export function roundPrice(price: bigint, expo: number, step: number): bigint {
  const unit = BigInt(step) * 10n ** BigInt(-expo);
  const r = ((price + unit / 2n) / unit) * unit;
  return r > 0n ? r : unit;
}

export function main(fn: () => Promise<void>) {
  fn().then(
    () => process.exit(0),
    (e) => {
      console.error("ERROR:", e?.message ?? e);
      if (e?.logs) console.error(e.logs.join("\n"));
      process.exit(1);
    }
  );
}

export { PROGRAM_ID, FEEDS, formatPrice, marketPda, positionPda, vaultPda, configPda };
