import { ALL_FEEDS, useApp, useMarkets, useNow, useQuotes } from "../lib/hooks";
import { countdown, feedHex, fmtSol, odds, question, statusOf, STATUS_LABEL } from "../lib/chain";
import type { MarketRow } from "../lib/chain";
import type { Quote } from "../lib/hermes";

export function StatusBadge({ m, now }: { m: MarketRow["acc"]; now: number }) {
  const s = statusOf(m, now);
  return <span className={`badge st-${s}`}>{STATUS_LABEL[s]}</span>;
}

export function MarketCard({ row, now, quote }: { row: MarketRow; now: number; quote?: Quote }) {
  const m = row.acc;
  const o = odds(m);
  const s = statusOf(m, now);
  const left = m.expiryTs.toNumber() - now;
  const closeLeft = m.closeTs.toNumber() - now;
  return (
    <a className="card market" href={`#/market/${row.pubkey.toBase58()}`}>
      <div className="row between">
        <b className="sym">{m.symbol}</b>
        <StatusBadge m={m} now={now} />
      </div>
      <div className="q">{question(m)}</div>
      <div className="row between muted small">
        <span>Live: <b className="live">{quote ? `$${quote.price.toLocaleString("en-US", { maximumFractionDigits: 4 })}` : "…"}</b></span>
        <span>{s === "open" ? `closes in ${countdown(closeLeft)}` : left > 0 ? `expires in ${countdown(left)}` : "expired"}</span>
      </div>
      <div className="bar"><div className="yes" style={{ width: `${o.yesPct}%` }} /></div>
      <div className="row between small">
        <span className="ycol">YES {o.yesPct.toFixed(0)}% · {fmtSol(m.yesPool)} · {o.yesMult ? `${o.yesMult.toFixed(2)}x` : "–"}</span>
        <span className="ncol">NO {o.noPct.toFixed(0)}% · {fmtSol(m.noPool)} · {o.noMult ? `${o.noMult.toFixed(2)}x` : "–"}</span>
      </div>
    </a>
  );
}

export default function Markets() {
  const { programFound } = useApp();
  const { markets, error } = useMarkets();
  const now = useNow();
  const quotes = useQuotes(ALL_FEEDS);
  return (
    <div>
      <div className="row between">
        <h2>Markets</h2>
        <a className="btn" href="#/create">+ Create market</a>
      </div>
      {error && <div className="banner warn">RPC error: {error}</div>}
      {markets === null && programFound !== "no" && <p className="muted">Loading markets…</p>}
      {markets && markets.length === 0 && programFound === "yes" && <p className="muted">No markets yet. Create the first one.</p>}
      <div className="grid">
        {markets?.map((r) => <MarketCard key={r.pubkey.toBase58()} row={r} now={now} quote={quotes[feedHex(r.acc.feedId)]} />)}
      </div>
    </div>
  );
}
