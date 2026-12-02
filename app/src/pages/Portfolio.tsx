import { useCallback, useEffect, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { errMsg, useApp, useMarkets, useNow } from "../lib/hooks";
import { claimable, fmtSol, lamportsToSol, positionPda, question, vaultPda } from "../lib/chain";
import type { PositionAcc } from "../lib/chain";
import { StatusBadge } from "./Markets";

type PosRow = { pubkey: PublicKey; acc: PositionAcc };

export default function Portfolio() {
  const { program, wallet, toast, programFound } = useApp();
  const { markets, refresh } = useMarkets();
  const now = useNow();
  const [pos, setPos] = useState<PosRow[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!wallet || programFound !== "yes") { setPos([]); return; }
    try {
      // Position layout: 8 disc | 32 market | 32 owner -> owner memcmp at offset 40
      const all = await program.account.position.all([{ memcmp: { offset: 40, bytes: wallet.publicKey.toBase58() } }]);
      setPos(all.map((a) => ({ pubkey: a.publicKey, acc: a.account as unknown as PositionAcc })));
    } catch (e) { toast("err", errMsg(e)); setPos([]); }
  }, [program, wallet, programFound, toast]);
  useEffect(() => { load(); }, [load]);

  if (!wallet) return <div><h2>Portfolio</h2><p className="muted">Connect a wallet to see your positions.</p></div>;

  const rows = (pos ?? []).map((p) => ({ p, m: markets?.find((r) => r.pubkey.equals(p.acc.market)) })).filter((r) => r.m);
  const total = rows.reduce((s, r) => s + claimable(r.m!.acc, r.p.acc), 0n);

  async function claim(market: PublicKey) {
    setBusy(market.toBase58());
    try {
      const sig = await program.methods.claim()
        .accountsStrict({ market, vault: vaultPda(market), position: positionPda(market, wallet!.publicKey), user: wallet!.publicKey, systemProgram: PublicKey.default })
        .rpc();
      toast("ok", "Claim confirmed", sig);
      await Promise.all([load(), refresh()]);
    } catch (e) { toast("err", `Claim failed: ${errMsg(e)}`); }
    finally { setBusy(null); }
  }

  return (
    <div>
      <h2>Portfolio</h2>
      <p className="muted">Total claimable: <b>{lamportsToSol(total).toFixed(4)} SOL</b></p>
      {pos === null && <p className="muted">Loading…</p>}
      {pos && rows.length === 0 && <p className="muted">No positions yet.</p>}
      <div className="grid">
        {rows.map(({ p, m }) => {
          const c = claimable(m!.acc, p.acc);
          const st = "resolved" in m!.acc.status;
          const lost = st && c === 0n && !p.acc.claimed;
          return (
            <div className="card" key={p.pubkey.toBase58()}>
              <div className="row between"><b className="sym">{m!.acc.symbol}</b><StatusBadge m={m!.acc} now={now} /></div>
              <a href={`#/market/${m!.pubkey.toBase58()}`} className="q">{question(m!.acc)}</a>
              <div className="small">YES {fmtSol(p.acc.yesAmount)} · NO {fmtSol(p.acc.noAmount)}</div>
              <div className="row between">
                <span className="small">
                  {p.acc.claimed ? <span className="badge st-resolved-yes">claimed</span>
                    : c > 0n ? <>Claimable <b>{lamportsToSol(c).toFixed(4)} SOL</b>{"voided" in m!.acc.status && " (refund)"}</>
                    : lost ? <span className="muted">Lost</span> : <span className="muted">Pending</span>}
                </span>
                {c > 0n && <button className="btn" disabled={busy === m!.pubkey.toBase58()} onClick={() => claim(m!.pubkey)}>Claim</button>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
