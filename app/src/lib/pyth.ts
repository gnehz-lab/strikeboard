// Pyth prices from Pyth's FREE on-chain sponsored push-feed accounts (no Hermes — Hermes now needs a paid key).
// Each account is a PriceUpdateV2 (pyth-solana-receiver-sdk layout) owned by an official Pyth receiver:
//   compat: PDA of pyt2F414… [u16 LE shard 0, feed_id], owner rec2HHDD…  (SOL/BTC/ETH fresh on devnet)  [preferred]
//   core:   PDA of pythWSnsw… [u16 LE shard 0, feed_id], owner rec5EKMG… (only SOL fresh on devnet)    [fallback]
// Decoder mirrors sdk/lib.ts decodePriceUpdateV2.
import { PublicKey } from "@solana/web3.js";
import type { AccountInfo } from "@solana/web3.js";
import { connection } from "./chain";

export const PYTH_RECEIVER_CORE = new PublicKey("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
export const PYTH_RECEIVER_COMPAT = new PublicKey("rec2HHDDnjLfj4kE7VyEtFA1HPGQLK33259532cRyHp");
export const ALLOWED_RECEIVERS = [PYTH_RECEIVER_CORE, PYTH_RECEIVER_COMPAT];
export const PUSH_PROGRAMS = {
  compat: new PublicKey("pyt2F414BA6dPttK6RddPZUdHfapoBN24GL5wbrPCou"),
  core: new PublicKey("pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT"),
} as const;
export type PushKind = keyof typeof PUSH_PROGRAMS;
/** sha256("account:PriceUpdateV2")[..8] */
const DISC = "22f123639d7ef4cd";

export function pushFeedAccount(feedHex: string, kind: PushKind = "compat"): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.alloc(2), Buffer.from(feedHex, "hex")], PUSH_PROGRAMS[kind])[0];
}

export type PushPrice = {
  account: PublicKey;
  kind: PushKind;
  owner: PublicKey;
  full: boolean;
  feedHex: string;
  price: bigint;
  expo: number;
  publishTime: number;
  /** price as a JS number (display only) */
  value: number;
};
/** Display quote (kept compatible with the old Hermes Quote shape). */
export type Quote = { price: number; publishTime: number; account: string; kind: PushKind };

export function decodePush(account: PublicKey, kind: PushKind, info: AccountInfo<Buffer> | null): PushPrice | null {
  if (!info || !ALLOWED_RECEIVERS.some((r) => r.equals(info.owner))) return null;
  const d = Buffer.from(info.data);
  if (d.length < 133 || d.subarray(0, 8).toString("hex") !== DISC) return null;
  let o = 40;
  const tag = d.readUInt8(o); o += 1;
  if (tag === 0) o += 1; // Partial { num_signatures }
  else if (tag !== 1) return null;
  const feedHex = d.subarray(o, o + 32).toString("hex"); o += 32;
  const price = d.readBigInt64LE(o); o += 8;
  o += 8; // conf
  const expo = d.readInt32LE(o); o += 4;
  const publishTime = Number(d.readBigInt64LE(o));
  return { account, kind, owner: info.owner, full: tag === 1, feedHex, price, expo, publishTime, value: Number(price) * Math.pow(10, expo) };
}

/** Read compat + core push accounts for each feed. */
export async function readPush(feeds: string[]): Promise<PushPrice[]> {
  const keys = feeds.flatMap((f) => (["compat", "core"] as const).map((k) => ({ f, k, a: pushFeedAccount(f, k) })));
  if (!keys.length) return [];
  const infos = await connection.getMultipleAccountsInfo(keys.map((x) => x.a), "confirmed");
  return keys
    .map((x, i) => decodePush(x.a, x.k, infos[i] as AccountInfo<Buffer> | null))
    .filter((p, i): p is PushPrice => !!p && p.full && p.feedHex === keys[i].f);
}

/** Freshest full-verified push price per feed. */
export function freshest(list: PushPrice[]): Record<string, PushPrice> {
  const out: Record<string, PushPrice> = {};
  for (const p of list) if (!out[p.feedHex] || p.publishTime > out[p.feedHex].publishTime) out[p.feedHex] = p;
  return out;
}

/** An in-window update (earliest publish_time ≥ expiry, ≤ windowEnd) among the given push prices, if any. */
export function inWindow(list: PushPrice[], expiry: number, windowEnd: number): PushPrice | undefined {
  return list
    .filter((p) => p.full && p.publishTime >= expiry && p.publishTime <= windowEnd)
    .sort((a, b) => a.publishTime - b.publishTime)[0];
}

export const toQuote = (p: PushPrice): Quote => ({ price: p.value, publishTime: p.publishTime, account: p.account.toBase58(), kind: p.kind });
