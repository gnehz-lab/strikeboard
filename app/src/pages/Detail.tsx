import { useCallback, useEffect, useState } from "react";
import { BN } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { PythSolanaReceiver } from "@pythnetwork/pyth-solana-receiver";
import { useApp, useNow, useQuotes, errMsg } from "../lib/hooks";
import {
  claimable, configPda, connection, countdown, estPayout, feedHex, fmtPriceExpo, fmtSol, hhmm, lamportsToSol, MIN_BUY_LAMPORTS,
  odds, positionPda, question, statusOf, strikeNum, vaultPda, VOID_GRACE_SECS,
} from "../lib/chain";
import type { MarketAcc, PositionAcc } from "../lib/chain";
import { fetchUpdateAt } from "../lib/hermes";
import { StatusBadge } from "./Markets";

export default function Detail({ id }: { id: string }) {
  const { program, wallet, toast, programFound } = useApp();
  const now = useNow();
  const [m, setM] = useState<MarketAcc | null>(null);
  const [pos, setPos] = useState<PositionAcc | null>(null);
  const [missing, setMissing] = useState(false);
  const [amt, setAmt] = useState("0.01");
  const [busy, setBusy] = useState(false);
  let key: PublicKey | null = null;
  try { key = new PublicKey(id); } catch { /* invalid */ }
  const quotes = useQuotes(m ? [feedHex(m.feedId)] : []);

  const load = useCallback(async () => {
    if (!key || programFound !== "yes") return;
    try {
      const acc = await program.account.market.fetchNullable(key);
      if (!acc) { setMissing(true); return; }
      setM(acc as unknown as MarketAcc);
      if (wallet) {
        const p = await program.account.position.fetchNullable(positionPda(key, wallet.publicKey));
        setPos(p as unknown as PositionAcc | null);
      } else setPos(null);
    } catch (e) { toast("err", errMsg(e)); }
  }, [key?.toBase58(), program, wallet, programFound]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); const t = setInterval(load, 8000); return () => clearInterval(t); }, [load]);

  if (!key || missing) return <div><a href="#/">← Markets</a><p className="muted">Market not found.</p></div>;
  if (!m) return <div><a href="#/">← Markets</a><p className="muted">Loading…</p></div>;

  const status = statusOf(m, now);
  const o = odds(m);
  const amtSol = Number(amt);
  const amtOk = Number.isFinite(amtSol) && amtSol * 1e9 >= MIN_BUY_LAMPORTS;
  const expiry = m.expiryTs.toNumber();
  const windowEnd = expiry + m.settleWindowSecs;
  const voidAt = windowEnd + VOID_GRACE_SECS;
  const quote = quotes[feedHex(m.feedId)];
  const isOpenStatus = "open" in m.status;

  async function run(label: string, fn: () => Promise<string | undefined>) {
    if (busy) return;
    setBusy(true);
    try {
      const sig = await fn();
      toast("ok", `${label} confirmed`, sig);
      await load();
    } catch (e) { toast("err", `${label} failed: ${errMsg(e)}`); }
    finally { setBusy(false); }
  }

  const buy = (side: "yes" | "no") => run(`Buy ${side.toUpperCase()}`, async () => {
    if (!wallet) throw new Error("Connect a wallet first");
    const market = key!;
    return program.methods
      .buy(side === "yes" ? { yes: {} } : { no: {} }, new BN(Math.round(amtSol * 1e9)))
      .accountsStrict({
        config: configPda(), market, vault: vaultPda(market), position: positionPda(market, wallet.publicKey),
        user: wallet.publicKey, systemProgram: PublicKey.default,
      })
      .rpc();
  });

  const claim = () => run("Claim", async () => {
    if (!wallet) throw new Error("Connect a wallet first");
    const market = key!;
    return program.methods.claim()
      .accountsStrict({ market, vault: vaultPda(market), position: positionPda(market, wallet.publicKey), user: wallet.publicKey, systemProgram: PublicKey.default })
      .rpc();
  });

  const voidIt = () => run("Void market", async () => {
    if (!wallet) throw new Error("Connect a wallet first");
    return program.methods.voidMarket().accountsStrict({ market: key!, caller: wallet.publicKey }).rpc();
  });

  const settle = () => run("Settlement", async () => {
    if (!wallet) throw new Error("Connect a wallet first");
    const market = key!;
    const feed = feedHex(m.feedId);
    toast("info", "Fetching Pyth update for expiry from Hermes…");
    const upd = await fetchUpdateAt(expiry, feed);
    if (upd.publishTime && (upd.publishTime < expiry || upd.publishTime > windowEnd))
      throw new Error(`Hermes price published at ${upd.publishTime} is outside the settlement window [${expiry}, ${windowEnd}]. Market can only be voided after the grace period.`);
    const receiver = new PythSolanaReceiver({ connection, wallet: wallet as never });
    const builder = receiver.newTransactionBuilder({ closeUpdateAccounts: true });
    await builder.addPostPriceUpdates(upd.data);
    const resolveIx = await program.methods.resolve()
      .accountsStrict({ market, priceUpdate: PublicKey.default, resolver: wallet.publicKey })
      .instruction();
    await builder.addPriceConsumerInstructions(async (getPriceUpdateAccount) => {
      const priceUpdate = getPriceUpdateAccount(feed);
      const ix = resolveIx.keys.map((k) => (k.pubkey.equals(PublicKey.default) ? { ...k, pubkey: priceUpdate } : k));
      return [{ instruction: { ...resolveIx, keys: ix } as typeof resolveIx, signers: [] }];
    });
    const txs = await builder.buildVersionedTransactions({ computeUnitPriceMicroLamports: 50_000 });
    const sigs = await receiver.provider.sendAll(txs, { skipPreflight: false });
    return sigs[sigs.length - 1];
  });

  const myClaim = pos ? claimable(m, pos) : 0n;
  const side = (s: "yes" | "no") => {
    const mult = s === "yes" ? o.yesMult : o.noMult;
    return (
      <div className={`buy ${s}`}>
        <button className={`btn big ${s}`} disabled={busy || !amtOk || status !== "open"} onClick={() => buy(s)}>
          Buy {s.toUpperCase()}
        </button>
        <div className="small muted">
          pool {fmtSol(s === "yes" ? m.yesPool : m.noPool)} · now {mult ? `${mult.toFixed(2)}x` : "–"}
        </div>
        <div className="small">If wins: <b>{amtOk ? `${estPayout(m, s, amtSol).toFixed(4)} SOL` : "–"}</b></div>
      </div>
    );
  };

  return (
    <div>
      <a href="#/">← Markets</a>
      <div className="card detail">
        <div className="row between"><b className="sym">{m.symbol}</b><StatusBadge m={m} now={now} /></div>
        <h2>{question(m)}</h2>
        <div className="stats">
          <div><span className="muted small">Live price</span><b>{quote ? `$${quote.price.toLocaleString("en-US", { maximumFractionDigits: 4 })}` : "…"}</b></div>
          <div><span className="muted small">Strike</span><b>${strikeNum(m).toLocaleString("en-US", { maximumFractionDigits: 6 })}</b></div>
          <div><span className="muted small">{status === "open" ? "Trading closes in" : "Expiry"}</span>
            <b>{status === "open" ? countdown(m.closeTs.toNumber() - now) : now < expiry ? `in ${countdown(expiry - now)}` : hhmm(expiry)}</b></div>
          <div><span className="muted small">Settle window</span><b>{hhmm(expiry)}–{hhmm(windowEnd)}</b></div>
        </div>
        <div className="bar"><div className="yes" style={{ width: `${o.yesPct}%` }} /></div>
        <div className="row between small">
          <span className="ycol">YES {o.yesPct.toFixed(1)}% · {fmtSol(m.yesPool)}</span>
          <span className="ncol">NO {o.noPct.toFixed(1)}% · {fmtSol(m.noPool)}</span>
        </div>

        {status === "open" && (
          <div className="trade">
            <label>Amount (SOL, min 0.001)
              <input value={amt} onChange={(e) => setAmt(e.target.value)} inputMode="decimal" />
            </label>
            <div className="row sides">{side("yes")}{side("no")}</div>
            {!wallet && <p className="muted small">Connect a wallet (devnet) to trade.</p>}
            <p className="muted small">Estimate assumes pools don't change before close; parimutuel payouts depend on final pools.</p>
          </div>
        )}

        {isOpenStatus && now >= expiry && (
          <div className="trade">
            <button className="btn big" disabled={busy || !wallet} onClick={settle}>Settle with Pyth</button>
            <p className="muted small">Permissionless. Posts the Hermes price for {hhmm(expiry)} (fully verified) and calls <code>resolve</code>; update accounts are closed afterward to recover rent.</p>
            {now > voidAt && <button className="btn" disabled={busy || !wallet} onClick={voidIt}>Void market (refund everyone)</button>}
            {now <= voidAt && <p className="muted small">If nobody settles by {hhmm(voidAt)} the market can be voided and all stakes refunded.</p>}
          </div>
        )}
        {isOpenStatus && now < expiry && status === "closed" && <p className="muted">Trading closed. Settlement opens at expiry ({countdown(expiry - now)}).</p>}

        {!isOpenStatus && (
          <div className="trade">
            {"resolved" in m.status && (
              <p>Settled price <b>${fmtPriceExpo(m.settledPrice, m.settledExpo)}</b> (Pyth publish time {new Date(m.settledPublishTime.toNumber() * 1000).toLocaleTimeString()}) → <b>{"yes" in m.outcome ? "YES" : "NO"}</b> wins.</p>
            )}
            {"voided" in m.status && (
              <p>Market voided{m.settledPublishTime.toNumber() ? <> (settled price ${fmtPriceExpo(m.settledPrice, m.settledExpo)} had no winners)</> : " (unresolved)"} — all stakes refundable.</p>
            )}
          </div>
        )}

        {pos && (
          <div className="trade">
            <b>Your position</b>
            <div className="small">YES {fmtSol(pos.yesAmount)} · NO {fmtSol(pos.noAmount)} {pos.claimed && <span className="badge st-resolved-yes">claimed</span>}</div>
            {myClaim > 0n && <button className="btn big" disabled={busy} onClick={claim}>Claim {lamportsToSol(myClaim).toFixed(4)} SOL</button>}
          </div>
        )}
      </div>
    </div>
  );
}
