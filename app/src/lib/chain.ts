import { AnchorProvider, BN, Program } from "@coral-xyz/anchor";
import type { Wallet } from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import idl from "../idl/strikeboard.json";
import type { Strikeboard } from "../idl/strikeboard";

/** RPC: devnet by default; VITE_RPC may override (e.g. http://127.0.0.1:8899 for a local test validator). */
export const RPC_URL: string = (import.meta.env.VITE_RPC as string | undefined) || "https://api.devnet.solana.com";
export const IS_LOCAL_RPC = ["localhost", "127.0.0.1", "0.0.0.0", "[::1]"].includes(new URL(RPC_URL).hostname);
export const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
export const CLUSTER_LABEL = IS_LOCAL_RPC ? "localnet" : "devnet";
export const PROGRAM_ID = new PublicKey("CRzXCg7zUqb7jNzhDMQmcvaTxiYgAxJDPSEKmveeUwKf");
export const MIN_BUY_LAMPORTS = 1_000_000;
export const VOID_GRACE_SECS = 3600;
export const SETTLE_WINDOW_SECS = 180;
const clusterQ = IS_LOCAL_RPC ? `cluster=custom&customUrl=${encodeURIComponent(RPC_URL)}` : "cluster=devnet";
export const explorerTx = (sig: string) => `https://explorer.solana.com/tx/${sig}?${clusterQ}`;
export const explorerAddr = (a: string) => `https://explorer.solana.com/address/${a}?${clusterQ}`;
/** In-app link to a market detail page (query-string route; hash routes #/market/<pk> still work). */
export const marketHref = (pk: PublicKey | string) => `?market=${pk.toString()}`;

export const FEEDS = {
  SOL: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
  BTC: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
  ETH: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
} as const;
export type Sym = keyof typeof FEEDS;

export const connection = new Connection(RPC_URL, "confirmed");

export type MarketAcc = {
  id: BN; creator: PublicKey; feedId: number[]; symbol: string; strikePrice: BN; strikeExpo: number;
  closeTs: BN; expiryTs: BN; settleWindowSecs: number; yesPool: BN; noPool: BN;
  status: Record<string, object>; outcome: Record<string, object>;
  settledPrice: BN; settledExpo: number; settledPublishTime: BN; settledReceiver: PublicKey; createdTs: BN;
};
export type PositionAcc = { market: PublicKey; owner: PublicKey; yesAmount: BN; noAmount: BN; claimed: boolean };
export type MarketRow = { pubkey: PublicKey; acc: MarketAcc };

export function makeProgram(wallet?: Wallet): Program<Strikeboard> {
  const w: Wallet = wallet ?? ({
    publicKey: Keypair.generate().publicKey, // read-only placeholder; never signs
    signTransaction: async () => { throw new Error("connect a wallet"); },
    signAllTransactions: async () => { throw new Error("connect a wallet"); },
  } as unknown as Wallet);
  return new Program<Strikeboard>(idl as Strikeboard, new AnchorProvider(connection, w, { commitment: "confirmed" }));
}

const u64le = (n: BN | number) => new BN(n).toArrayLike(Buffer, "le", 8);
export const configPda = () => PublicKey.findProgramAddressSync([Buffer.from("config")], PROGRAM_ID)[0];
export const marketPda = (id: BN | number) => PublicKey.findProgramAddressSync([Buffer.from("market"), u64le(id)], PROGRAM_ID)[0];
export const vaultPda = (m: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("vault"), m.toBuffer()], PROGRAM_ID)[0];
export const positionPda = (m: PublicKey, o: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("position"), m.toBuffer(), o.toBuffer()], PROGRAM_ID)[0];

export const feedHex = (bytes: number[]) => Buffer.from(bytes).toString("hex");

export type Status = "open" | "closed" | "resolved-yes" | "resolved-no" | "voided";
export function statusOf(m: MarketAcc, now: number): Status {
  if ("voided" in m.status) return "voided";
  if ("resolved" in m.status) return "yes" in m.outcome ? "resolved-yes" : "resolved-no";
  return now < m.closeTs.toNumber() ? "open" : "closed";
}
export const STATUS_LABEL: Record<Status, string> = {
  open: "Open", closed: "Closed – awaiting settlement", "resolved-yes": "Resolved YES", "resolved-no": "Resolved NO", voided: "Voided",
};

/** BN -> bigint via hex (avoids decimal BN#toString, see sdk/lib.ts toBigInt). */
export const big = (v: BN | bigint | number): bigint =>
  typeof v === "bigint" ? v : typeof v === "number" ? BigInt(v) : (v.isNeg() ? -1n : 1n) * BigInt("0x" + v.abs().toString(16));
export function fmtPriceExpo(price: BN | bigint | number, expo: number): string {
  const n = Number(big(price)) * Math.pow(10, expo);
  return n.toLocaleString("en-US", { maximumFractionDigits: n >= 100 ? 2 : 4 });
}
export const strikeNum = (m: MarketAcc) => Number(big(m.strikePrice)) * Math.pow(10, m.strikeExpo);
export const lamportsToSol = (l: number | BN | bigint) => Number(l.toString()) / 1e9;
export const fmtSol = (l: number | BN | bigint) => lamportsToSol(l).toLocaleString("en-US", { maximumFractionDigits: 4 }) + " SOL";
export const hhmm = (ts: number) => new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
export function countdown(secs: number): string {
  if (secs <= 0) return "0s";
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = Math.floor(secs % 60);
  return h ? `${h}h ${m}m` : m ? `${m}m ${s}s` : `${s}s`;
}
export const question = (m: MarketAcc) =>
  `Will ${m.symbol} be above $${strikeNum(m).toLocaleString("en-US", { maximumFractionDigits: 6 })} at ${hhmm(m.expiryTs.toNumber())}?`;

export function odds(m: MarketAcc) {
  const y = lamportsToSol(m.yesPool), n = lamportsToSol(m.noPool), t = y + n;
  return { yesPct: t ? (y / t) * 100 : 50, noPct: t ? (n / t) * 100 : 50, yesMult: y ? t / y : null, noMult: n ? t / n : null };
}
/** payout (SOL) if `amountSol` on `side` wins, given current pools (includes the stake itself). */
export function estPayout(m: MarketAcc, side: "yes" | "no", amountSol: number): number {
  const y = lamportsToSol(m.yesPool), n = lamportsToSol(m.noPool);
  const win = (side === "yes" ? y : n) + amountSol;
  return win > 0 ? (amountSol * (y + n + amountSol)) / win : 0;
}

/** claimable lamports for a position (0 if nothing / already claimed). Mirrors program `claim`. */
export function claimable(m: MarketAcc, p: PositionAcc): bigint {
  if (p.claimed) return 0n;
  const yes = BigInt(p.yesAmount.toString()), no = BigInt(p.noAmount.toString());
  if ("voided" in m.status) return yes + no;
  if (!("resolved" in m.status)) return 0n;
  const yp = BigInt(m.yesPool.toString()), np = BigInt(m.noPool.toString());
  const [stake, win] = "yes" in m.outcome ? [yes, yp] : [no, np];
  return win === 0n ? 0n : (stake * (yp + np)) / win;
}
