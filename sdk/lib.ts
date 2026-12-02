// StrikeBoard TS client helpers (PDAs, IDL/program loading, Pyth helpers).
// Devnet technical demo. Test tokens have no value. No real-money markets.
import * as anchor from "@coral-xyz/anchor";
import { BN, Program, Provider } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { createHash } from "crypto";
import idl from "../target/idl/strikeboard.json";
import type { Strikeboard } from "../target/types/strikeboard";

export const IDL = idl as Strikeboard;
export const PROGRAM_ID = new PublicKey(idl.address);
/** Pyth Solana Receiver program, "Core" (same id on devnet & mainnet). */
export const PYTH_RECEIVER_ID = new PublicKey("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
/** Pyth Solana Receiver program, "Core Compatible" (same PriceUpdateV2 layout). */
export const PYTH_RECEIVER_COMPAT_ID = new PublicKey("rec2HHDDnjLfj4kE7VyEtFA1HPGQLK33259532cRyHp");
/** The only owners `resolve` accepts (mirrors ALLOWED_PYTH_RECEIVERS in the program). */
export const ALLOWED_PYTH_RECEIVERS = [PYTH_RECEIVER_ID, PYTH_RECEIVER_COMPAT_ID] as const;
export const isAllowedReceiver = (owner: PublicKey) => ALLOWED_PYTH_RECEIVERS.some((r) => r.equals(owner));

/**
 * Pyth push-oracle programs. Their sponsored feed accounts (PDA [u16 LE shard, feed_id]) are
 * PriceUpdateV2 accounts kept fresh by Pyth for free:
 *  - core:   pythWSnsw… (accounts owned by rec5…) — on devnet only SOL/USD is fresh.
 *  - compat: pyt2F414… (accounts owned by rec2…) — SOL/BTC/ETH fresh (~every 45s or better).
 */
export const PUSH_ORACLE_IDS = {
  core: new PublicKey("pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT"),
  compat: new PublicKey("pyt2F414BA6dPttK6RddPZUdHfapoBN24GL5wbrPCou"),
} as const;
export type PushProgram = keyof typeof PUSH_ORACLE_IDS;

/** Sponsored push-feed PriceUpdateV2 account for a feed id (hex) under the given push program. */
export function pushFeedAccount(feedHex: string, which: PushProgram = "compat", shard = 0): PublicKey {
  const s = Buffer.alloc(2);
  s.writeUInt16LE(shard);
  const h = feedHex.replace(/^0x/, "");
  return PublicKey.findProgramAddressSync([s, Buffer.from(h, "hex")], PUSH_ORACLE_IDS[which])[0];
}

/** Push accounts to try for a feed, in order: compat first (fresh for SOL/BTC/ETH), then core. */
export function pushFeedCandidates(feedHex: string): { which: PushProgram; account: PublicKey }[] {
  return (["compat", "core"] as const).map((which) => ({ which, account: pushFeedAccount(feedHex, which) }));
}
/** Pyth price feed ids (hex, no 0x). */
export const FEEDS = {
  "SOL/USD": "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
  "BTC/USD": "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
  "ETH/USD": "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
} as const;

export const MIN_BUY_LAMPORTS = 1_000_000;
export const VOID_GRACE_SECS = 3600;

export function getProgram(provider: Provider): Program<Strikeboard> {
  return new Program<Strikeboard>(IDL, provider);
}

const u64le = (n: number | bigint | BN) => new BN(n.toString()).toArrayLike(Buffer, "le", 8);

export function configPda(programId = PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("config")], programId)[0];
}
export function marketPda(marketId: number | bigint | BN, programId = PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("market"), u64le(marketId)], programId)[0];
}
export function vaultPda(market: PublicKey, programId = PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("vault"), market.toBuffer()], programId)[0];
}
export function positionPda(market: PublicKey, owner: PublicKey, programId = PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("position"), market.toBuffer(), owner.toBuffer()],
    programId
  )[0];
}

export function feedIdBytes(hex: string): number[] {
  const h = hex.replace(/^0x/, "");
  if (h.length !== 64) throw new Error("feed id must be 32 bytes hex");
  return Array.from(Buffer.from(h, "hex"));
}

/** Encode a decimal strike like "151.25" as (price, expo) with the given exponent (e.g. -8, Pyth-style). */
export function encodeStrike(decimal: string, expo = -8): { price: BN; expo: number } {
  const [int, frac = ""] = decimal.split(".");
  const digits = -expo;
  if (frac.length > digits) throw new Error("too many decimals for expo");
  return { price: new BN(int + frac.padEnd(digits, "0")), expo };
}

/** Anchor account discriminator: sha256("account:<Name>")[..8]. */
export function accountDiscriminator(name: string): Buffer {
  return createHash("sha256").update(`account:${name}`).digest().subarray(0, 8);
}

export const PRICE_UPDATE_V2_LEN = 134;

export interface PriceMessage {
  feedId: Buffer | number[];
  price: bigint;
  conf: bigint;
  exponent: number;
  publishTime: bigint;
  prevPublishTime?: bigint;
  emaPrice?: bigint;
  emaConf?: bigint;
}

/**
 * Borsh-encode a `PriceUpdateV2` account (pyth-solana-receiver-sdk 1.0.1 layout):
 * disc(8) | write_authority(32) | verification_level (Partial{u8}=0+u8 | Full=1) |
 * feed_id(32) price(i64) conf(u64) exponent(i32) publish_time(i64) prev_publish_time(i64)
 * ema_price(i64) ema_conf(u64) | posted_slot(u64). Account is always allocated at 134 bytes
 * (sized for the larger Partial variant), so a Full account has one trailing zero byte.
 * Verified byte-identical against a real devnet account (tests/fixtures/sol_usd_price_update.json).
 * Used by tests to inject fake price accounts; real ones are posted by the Pyth receiver.
 */
export function encodePriceUpdateV2(opts: {
  writeAuthority?: PublicKey;
  verification: { full: true } | { partial: number };
  message: PriceMessage;
  postedSlot?: bigint;
}): Buffer {
  const buf = Buffer.alloc(PRICE_UPDATE_V2_LEN);
  let o = 0;
  accountDiscriminator("PriceUpdateV2").copy(buf, o); o += 8;
  (opts.writeAuthority ?? PublicKey.default).toBuffer().copy(buf, o); o += 32;
  if ("full" in opts.verification) {
    buf.writeUInt8(1, o); o += 1;
  } else {
    buf.writeUInt8(0, o); o += 1;
    buf.writeUInt8(opts.verification.partial, o); o += 1;
  }
  const m = opts.message;
  Buffer.from(m.feedId).copy(buf, o); o += 32;
  buf.writeBigInt64LE(m.price, o); o += 8;
  buf.writeBigUInt64LE(m.conf, o); o += 8;
  buf.writeInt32LE(m.exponent, o); o += 4;
  buf.writeBigInt64LE(m.publishTime, o); o += 8;
  buf.writeBigInt64LE(m.prevPublishTime ?? m.publishTime - 1n, o); o += 8;
  buf.writeBigInt64LE(m.emaPrice ?? m.price, o); o += 8;
  buf.writeBigUInt64LE(m.emaConf ?? m.conf, o); o += 8;
  buf.writeBigUInt64LE(opts.postedSlot ?? 0n, o); o += 8;
  return buf;
}

export interface DecodedPriceUpdateV2 {
  writeAuthority: PublicKey;
  verification: { full: true } | { partial: number };
  message: Required<PriceMessage> & { feedId: Buffer };
  postedSlot: bigint;
}

/** Decode a `PriceUpdateV2` account (inverse of `encodePriceUpdateV2`). Throws on bad discriminator / length. */
export function decodePriceUpdateV2(data: Buffer): DecodedPriceUpdateV2 {
  if (data.length < PRICE_UPDATE_V2_LEN - 1) throw new Error(`PriceUpdateV2 too short: ${data.length}`);
  if (!data.subarray(0, 8).equals(accountDiscriminator("PriceUpdateV2")))
    throw new Error("not a PriceUpdateV2 account (discriminator mismatch)");
  let o = 8;
  const writeAuthority = new PublicKey(data.subarray(o, o + 32)); o += 32;
  const tag = data.readUInt8(o); o += 1;
  let verification: DecodedPriceUpdateV2["verification"];
  if (tag === 1) verification = { full: true };
  else if (tag === 0) { verification = { partial: data.readUInt8(o) }; o += 1; }
  else throw new Error(`bad verification_level tag ${tag}`);
  const feedId = Buffer.from(data.subarray(o, o + 32)); o += 32;
  const price = data.readBigInt64LE(o); o += 8;
  const conf = data.readBigUInt64LE(o); o += 8;
  const exponent = data.readInt32LE(o); o += 4;
  const publishTime = data.readBigInt64LE(o); o += 8;
  const prevPublishTime = data.readBigInt64LE(o); o += 8;
  const emaPrice = data.readBigInt64LE(o); o += 8;
  const emaConf = data.readBigUInt64LE(o); o += 8;
  const postedSlot = data.readBigUInt64LE(o);
  return {
    writeAuthority,
    verification,
    message: { feedId, price, conf, exponent, publishTime, prevPublishTime, emaPrice, emaConf },
    postedSlot,
  };
}

/**
 * BN -> bigint via hex. We avoid BN#toString(10): under node 24 + mocha we observed the very first
 * decimal toString() of a decoded i64 return "…NaN" digits (subsequent calls correct); hex is unaffected.
 */
export function toBigInt(v: bigint | BN | number | string): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" || typeof v === "string") return BigInt(v);
  const neg = v.isNeg();
  const h = v.abs().toString(16);
  return neg ? -BigInt("0x" + h) : BigInt("0x" + h);
}

/** Human-readable decimal for a Pyth (price, expo) pair. */
export function formatPrice(price: bigint | BN | number, expo: number): string {
  const p = toBigInt(price);
  if (expo >= 0) return (p * 10n ** BigInt(expo)).toString();
  const neg = p < 0n;
  const s = (neg ? -p : p).toString().padStart(-expo + 1, "0");
  return (neg ? "-" : "") + s.slice(0, s.length + expo) + "." + s.slice(s.length + expo);
}

export { anchor };
