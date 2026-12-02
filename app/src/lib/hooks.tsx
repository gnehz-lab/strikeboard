import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useAnchorWallet } from "@solana/wallet-adapter-react";
import type { Wallet } from "@coral-xyz/anchor";
import { connection, DEVNET_GENESIS, explorerTx, FEEDS, IS_LOCAL_RPC, MAINNET_GENESIS, makeProgram, PROGRAM_ID } from "./chain";
import type { MarketRow } from "./chain";
import { freshest, pushFeedAccount, readPush, toQuote } from "./pyth";
import type { PushPrice, Quote } from "./pyth";

export function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

/**
 * Live Pyth prices straight from the on-chain push-feed accounts (compat + core), keyed by hex feed id.
 * Subscribes with onAccountChange (websocket) and also re-reads every 10s as a fallback.
 */
export function usePushPrices(feedIds: string[]) {
  const key = [...new Set(feedIds)].sort().join(",");
  const [raw, setRaw] = useState<Record<string, PushPrice>>({}); // keyed by account
  useEffect(() => {
    const ids = key ? key.split(",") : [];
    if (!ids.length) return;
    let dead = false;
    const put = (list: PushPrice[]) =>
      !dead && setRaw((prev) => { const n = { ...prev }; for (const p of list) n[p.account.toBase58()] = p; return n; });
    const tick = () => readPush(ids).then(put).catch(() => {});
    tick();
    const t = setInterval(tick, 10000);
    const subs: number[] = [];
    for (const f of ids)
      for (const k of ["compat", "core"] as const) {
        const acct = pushFeedAccount(f, k);
        try {
          subs.push(connection.onAccountChange(acct, () => { readPush([f]).then(put).catch(() => {}); }, "confirmed"));
        } catch { /* websocket unavailable: polling still works */ }
      }
    return () => { dead = true; clearInterval(t); subs.forEach((id) => connection.removeAccountChangeListener(id).catch(() => {})); };
  }, [key]);
  return useMemo(() => Object.values(raw), [raw]);
}

/** Display quotes (freshest push account per feed). */
export function useQuotes(feedIds: string[]): Record<string, Quote> {
  const list = usePushPrices(feedIds);
  return useMemo(() => {
    const out: Record<string, Quote> = {};
    for (const [f, p] of Object.entries(freshest(list))) out[f] = toQuote(p);
    return out;
  }, [list]);
}
export const ALL_FEEDS = Object.values(FEEDS) as string[];

type Toast = { id: number; kind: "ok" | "err" | "info"; text: string; sig?: string };
type Ctx = {
  program: ReturnType<typeof makeProgram>;
  wallet: Wallet | undefined;
  chainOk: "checking" | "ok" | "wrong";
  programFound: "checking" | "yes" | "no";
  toast: (kind: Toast["kind"], text: string, sig?: string) => void;
};
const C = createContext<Ctx>(null as unknown as Ctx);
export const useApp = () => useContext(C);

export function AppProvider({ children }: { children: ReactNode }) {
  const aw = useAnchorWallet();
  const wallet = aw as unknown as Wallet | undefined;
  const program = useMemo(() => makeProgram(wallet), [aw]); // eslint-disable-line react-hooks/exhaustive-deps
  const [chainOk, setChainOk] = useState<Ctx["chainOk"]>("checking");
  const [programFound, setProgramFound] = useState<Ctx["programFound"]>("checking");
  const [toasts, setToasts] = useState<Toast[]>([]);

  useEffect(() => {
    // Devnet genesis required, except when VITE_RPC explicitly points at a localhost test validator.
    connection.getGenesisHash()
      .then((g) => setChainOk(g === DEVNET_GENESIS || (IS_LOCAL_RPC && g !== MAINNET_GENESIS) ? "ok" : "wrong"))
      .catch(() => setChainOk("wrong"));
    connection.getAccountInfo(PROGRAM_ID).then((a) => setProgramFound(a?.executable ? "yes" : "no")).catch(() => setProgramFound("no"));
  }, []);

  const toast = useCallback((kind: Toast["kind"], text: string, sig?: string) => {
    const id = Math.random();
    setToasts((t) => [...t, { id, kind, text, sig }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 12000);
  }, []);

  return (
    <C.Provider value={{ program, wallet, chainOk, programFound, toast }}>
      {children}
      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`} onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}>
            {t.text}
            {t.sig && (<> — <a href={explorerTx(t.sig)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>view on explorer ↗</a></>)}
          </div>
        ))}
      </div>
    </C.Provider>
  );
}

/** Load all markets (refreshes every 10s and on demand). */
export function useMarkets() {
  const { program, programFound } = useApp();
  const [markets, setMarkets] = useState<MarketRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    if (programFound !== "yes") { setMarkets([]); return; }
    try {
      const all = await program.account.market.all();
      const rows = all.map((a) => ({ pubkey: a.publicKey, acc: a.account as unknown as MarketRow["acc"] }));
      rows.sort((a, b) => b.acc.id.cmp(a.acc.id));
      setMarkets(rows); setError(null);
    } catch (e) { setError(String((e as Error).message ?? e)); setMarkets((m) => m ?? []); }
  }, [program, programFound]);
  useEffect(() => { refresh(); const t = setInterval(refresh, 10000); return () => clearInterval(t); }, [refresh]);
  return { markets, error, refresh };
}

export function errMsg(e: unknown): string {
  const m = (e as { message?: string })?.message ?? String(e);
  return m.length > 220 ? m.slice(0, 220) + "…" : m;
}
