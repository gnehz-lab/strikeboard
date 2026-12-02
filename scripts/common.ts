// Shared helpers for StrikeBoard devnet/local scripts.
// Devnet technical demo. Test tokens have no value. No real-money markets.
//
// Env:
//   RPC            default https://api.devnet.solana.com. Must be devnet (genesis-checked) or a localhost validator.
//   WALLET         default keys/devnet-deployer.json (loaded in-process; never printed).
//   PYTH_API_KEY   optional, default unset. Hermes price-update endpoints now require a (paid) API key, so by
//                  default StrikeBoard never calls Hermes: prices + settlement come from Pyth's free on-chain
//                  push-feed accounts. If set, Hermes is only used as a last resort (historical update).
//   HERMES_URL     default https://hermes.pyth.network
//   PRICE_MAX_AGE_SECS max age of the sponsored feed used for strikes (default 300).
//   PRICE_ACCOUNT  optional override: a receiver-owned PriceUpdateV2 account to use instead of the push feeds.
export const DEFAULT_SETTLE_WINDOW_SECS = 180;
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
  DecodedPriceUpdateV2,
  FEEDS,
  PROGRAM_ID,
  PYTH_RECEIVER_ID,
  VOID_GRACE_SECS,
  configPda,
  decodePriceUpdateV2,
  isAllowedReceiver,
  pushFeedAccount,
  pushFeedCandidates,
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
    `#${m.id.toString()} ${pk.toBase58()} ${m.symbol} > ${formatPrice(m.strikePrice, m.strikeExpo)}` +
    ` | close ${iso(m.closeTs)} expiry ${iso(m.expiryTs)} window ${m.settleWindowSecs}s` +
    ` | YES ${sol(m.yesPool)} NO ${sol(m.noPool)} | ${st}`;
  if (st !== "open")
    s += ` outcome=${statusName(m.outcome)} settled=${formatPrice(m.settledPrice, m.settledExpo)} @${m.settledPublishTime.toString()}`;
  return s;
}

// ------------------------------------------------------------------------------------------------
// Pyth price sources
// ------------------------------------------------------------------------------------------------
//
// Default (key-free): Pyth's sponsored PUSH-FEED accounts — PriceUpdateV2 accounts that Pyth keeps
// updating on devnet for free. Two official push programs / receivers:
//   compat  pyt2F414… -> accounts owned by rec2HHDD…  (SOL, BTC, ETH fresh, ~every <=45s)   [preferred]
//   core    pythWSnsw… -> accounts owned by rec5EKMG… (only SOL fresh on devnet)            [fallback]
// Optional: Hermes historical updates, only when PYTH_API_KEY is set (Hermes now requires a paid key).

/** @deprecated kept for older callers: core push-feed account. Use pushFeedAccount(feed, which). */
export function sponsoredFeedAccount(feedHex: string, shard = 0): PublicKey {
  return pushFeedAccount(feedHex, "core", shard);
}

export type PriceRead = DecodedPriceUpdateV2 & { account: PublicKey; owner: PublicKey; source: string };

/** Read + decode a PriceUpdateV2 account; rejects anything not owned by an official Pyth receiver. */
export async function readPriceAccount(connection: Connection, key: PublicKey): Promise<PriceRead | null> {
  const acc = await connection.getAccountInfo(key, "confirmed");
  if (!acc) return null;
  if (!isAllowedReceiver(acc.owner))
    throw new Error(`${key.toBase58()} owned by ${acc.owner.toBase58()}, not an official Pyth receiver`);
  return { ...decodePriceUpdateV2(acc.data), account: key, owner: acc.owner, source: key.toBase58() };
}

/** Price accounts to consider for a feed: PRICE_ACCOUNT override, else compat then core push feed. */
export function priceAccountCandidates(feedHex: string, override?: PublicKey): { account: PublicKey; label: string }[] {
  const o = override ?? (process.env.PRICE_ACCOUNT ? new PublicKey(process.env.PRICE_ACCOUNT) : undefined);
  if (o) return [{ account: o, label: "PRICE_ACCOUNT" }];
  return pushFeedCandidates(feedHex).map(({ which, account }) => ({ account, label: `push:${which}` }));
}

/** Read all candidate push accounts for a feed (missing / foreign-owned / wrong-feed ones are skipped). */
export async function readPushFeeds(connection: Connection, feedHex: string, override?: PublicKey): Promise<PriceRead[]> {
  const cands = priceAccountCandidates(feedHex, override);
  const infos = await connection.getMultipleAccountsInfo(cands.map((c) => c.account), "confirmed");
  const out: PriceRead[] = [];
  infos.forEach((acc, i) => {
    if (!acc || !isAllowedReceiver(acc.owner)) return;
    try {
      const d = decodePriceUpdateV2(acc.data);
      if (d.message.feedId.toString("hex") !== feedHex) return;
      out.push({ ...d, account: cands[i].account, owner: acc.owner, source: `${cands[i].label} ${cands[i].account.toBase58()}` });
    } catch {}
  });
  return out;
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

/** First Hermes update at/after `ts` for one feed (GET /v2/updates/price/{ts}). Requires PYTH_API_KEY. */
export function hermesUpdateAt(ts: number, feedHex: string) {
  return hermesGet(`/v2/updates/price/${ts}?ids[]=${feedHex}&encoding=base64&parsed=true`);
}
export function hermesLatest(feedHex: string) {
  return hermesGet(`/v2/updates/price/latest?ids[]=${feedHex}&encoding=base64&parsed=true`);
}

/**
 * Current price for strike selection: the freshest push-feed account (compat preferred, core fallback)
 * younger than maxAgeSecs; Hermes latest only if PYTH_API_KEY is set and no push feed is fresh.
 */
export async function currentPrice(
  connection: Connection,
  feedHex: string,
  maxAgeSecs = Number(process.env.PRICE_MAX_AGE_SECS ?? 300)
): Promise<{ price: bigint; expo: number; publishTime: number; source: string } | null> {
  const now = await chainNow(connection);
  const reads = (await readPushFeeds(connection, feedHex)).filter((d) => d.verification && "full" in d.verification);
  reads.sort((a, b) => Number(b.message.publishTime - a.message.publishTime));
  const best = reads[0];
  if (best && now - Number(best.message.publishTime) <= maxAgeSecs)
    return { price: best.message.price, expo: best.message.exponent, publishTime: Number(best.message.publishTime), source: best.source };
  if (best) console.warn(`  freshest push feed ${best.source} is stale (${now - Number(best.message.publishTime)}s old)`);
  if (PYTH_API_KEY) {
    try {
      const u = await hermesLatest(feedHex);
      const p = u.parsed[0].price;
      return { price: BigInt(p.price), expo: p.expo, publishTime: p.publish_time, source: "hermes" };
    } catch (e: any) {
      console.warn(`  hermes latest failed: ${e.message}`);
    }
  }
  return null;
}

// ------------------------------------------------------------------------------------------------
// Resolve
// ------------------------------------------------------------------------------------------------

export type ResolveResult = {
  signatures: string[];
  path: "push" | "hermes";
  priceAccount?: string;
  receiver?: string;
  publishTime?: number;
};

/** Pick the in-window candidate (earliest publish_time, i.e. closest to expiry) among push-feed reads. */
export function pickInWindow(reads: PriceRead[], expiry: number, windowEnd: number): PriceRead | undefined {
  return reads
    .filter((d) => "full" in d.verification)
    .filter((d) => Number(d.message.publishTime) >= expiry && Number(d.message.publishTime) <= windowEnd)
    .sort((a, b) => Number(a.message.publishTime - b.message.publishTime))[0];
}

export function resolveIx(ctx: Ctx, market: PublicKey, priceUpdate: PublicKey) {
  return ctx.program.methods.resolve().accountsStrict({ market, priceUpdate, resolver: ctx.wallet.publicKey });
}

const isWindowErr = (e: any) =>
  [e?.message, ...(e?.logs ?? []), ...(e?.transactionLogs ?? [])].join("\n").includes("PublishTimeOutsideWindow");

/**
 * One non-blocking push-feed resolve attempt. Returns the result, or null if no candidate account is
 * currently inside [expiry, expiry + window]. Throws on other errors.
 */
export async function tryResolveFromPush(
  ctx: Ctx,
  market: PublicKey,
  m: { feedId: number[]; expiryTs: BN; settleWindowSecs: number },
  opts: { priceAccount?: PublicKey; reads?: PriceRead[] } = {}
): Promise<ResolveResult | null> {
  const expiry = m.expiryTs.toNumber();
  const windowEnd = expiry + m.settleWindowSecs;
  const reads = opts.reads ?? (await readPushFeeds(ctx.connection, feedHexOf(m.feedId), opts.priceAccount));
  const pick = pickInWindow(reads, expiry, windowEnd);
  if (!pick) return null;
  try {
    const sig = await resolveIx(ctx, market, pick.account).rpc();
    return {
      signatures: [sig],
      path: "push",
      priceAccount: pick.account.toBase58(),
      receiver: pick.owner.toBase58(),
      publishTime: Number(pick.message.publishTime),
    };
  } catch (e: any) {
    // The account may have been overwritten by a newer (out-of-window) update between read and execution.
    if (isWindowErr(e)) return null;
    throw e;
  }
}

/**
 * Permissionless resolve.
 *  Default (key-free): read the sponsored push-feed accounts (compat rec2…, then core rec5…, or PRICE_ACCOUNT)
 *  and resolve with one whose publish_time is inside [expiry, expiry + settle_window]. With `wait`, poll every
 *  3s until such an update appears or the window passes.
 *  Optional: if PYTH_API_KEY is set (and the push path found nothing), post the Hermes update at expiry_ts via
 *  the Pyth receiver with FULL verification and resolve in the same tx batch.
 */
export async function resolveMarket(
  ctx: Ctx,
  market: PublicKey,
  opts: { wait?: boolean; log?: (s: string) => void; priceAccount?: PublicKey; pollMs?: number } = {}
): Promise<ResolveResult> {
  const log = opts.log ?? console.log;
  const { connection, program } = ctx;
  const m = await program.account.market.fetch(market);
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

  let lastLog = 0;
  for (;;) {
    const reads = await readPushFeeds(connection, feedHex, opts.priceAccount);
    if (!reads.length) log(`no readable Pyth push-feed account for feed ${feedHex}`);
    const res = await tryResolveFromPush(ctx, market, m, { priceAccount: opts.priceAccount, reads });
    if (res) {
      log(`resolved from ${res.priceAccount} (receiver ${res.receiver}) publish_time ${res.publishTime}`);
      return res;
    }
    now = await chainNow(connection);
    const latest = Math.max(0, ...reads.map((d) => Number(d.message.publishTime)));
    if (now > windowEnd + 5) {
      if (PYTH_API_KEY) return resolveViaHermes(ctx, market, expiry, windowEnd, feedHex, log);
      throw new Error(
        `no Pyth push update inside the window [${expiry}, ${windowEnd}] is available any more ` +
          `(push accounts only hold the LATEST update; latest publish_time ${latest}). ` +
          `Options: anyone can void_market after ${windowEnd + VOID_GRACE_SECS} ` +
          `(${new Date((windowEnd + VOID_GRACE_SECS) * 1000).toISOString()}) => full refunds ` +
          `(tsx scripts/void.ts ${market.toBase58()}); or set PYTH_API_KEY to post the historical Hermes update.`
      );
    }
    if (!opts.wait)
      throw new Error(`no push update inside [${expiry}, ${windowEnd}] yet (latest publish_time ${latest}, now ${now}); use --wait`);
    if (Date.now() - lastLog > 15000) {
      log(`waiting for the next Pyth update inside [${expiry}, ${windowEnd}] (latest publish_time ${latest}, now ${now})...`);
      lastLog = Date.now();
    }
    await sleep(opts.pollMs ?? 3000);
  }
}

/** Optional (paid key) path: historical Hermes update at expiry posted via the receiver with FULL verification. */
async function resolveViaHermes(
  ctx: Ctx,
  market: PublicKey,
  expiry: number,
  windowEnd: number,
  feedHex: string,
  log: (s: string) => void
): Promise<ResolveResult> {
  const upd = await hermesUpdateAt(expiry, feedHex);
  const pt = upd.parsed[0].price.publish_time;
  log(`hermes update for ${expiry}: publish_time ${pt} price ${formatPrice(BigInt(upd.parsed[0].price.price), upd.parsed[0].price.expo)}`);
  if (pt < expiry || pt > windowEnd)
    throw new Error(`Hermes update publish_time ${pt} is OUTSIDE the settlement window [${expiry}, ${windowEnd}]`);
  const sigs = await postAndResolve(ctx, market, feedHex, upd.binary);
  return { signatures: sigs, path: "hermes", receiver: PYTH_RECEIVER_ID.toBase58(), publishTime: pt };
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

export { pushFeedAccount, PROGRAM_ID, FEEDS, formatPrice, marketPda, positionPda, vaultPda, configPda };
