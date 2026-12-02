import { useEffect, useRef, useState } from "react";
import { BN } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { errMsg, useApp, useQuotes } from "../lib/hooks";
import { configPda, FEEDS, MIN_BUY_LAMPORTS, marketPda, positionPda, SETTLE_WINDOW_SECS, vaultPda } from "../lib/chain";
import type { Sym } from "../lib/chain";

/** "151.25" -> {price: 15125000000, expo: -8} */
function encodeStrike(dec: string, expo = -8) {
  const [i, f = ""] = dec.split(".");
  if (f.length > -expo) throw new Error("too many decimals");
  return new BN(i + f.padEnd(-expo, "0"));
}

export default function Create() {
  const { program, wallet, toast, programFound } = useApp();
  const [sym, setSym] = useState<Sym>("SOL");
  const [strike, setStrike] = useState("");
  const [mins, setMins] = useState(15);
  const [seedYes, setSeedYes] = useState("0.01");
  const [seedNo, setSeedNo] = useState("0.01");
  const [busy, setBusy] = useState(false);
  const touched = useRef(false);
  const feed = FEEDS[sym];
  const quotes = useQuotes([feed]);
  const live = quotes[feed]?.price;

  useEffect(() => { touched.current = false; setStrike(""); }, [sym]);
  useEffect(() => {
    if (!touched.current && live !== undefined) setStrike(live >= 100 ? live.toFixed(2) : live.toFixed(4));
  }, [live, sym]);

  async function submit() {
    if (!wallet) return toast("err", "Connect a wallet first");
    setBusy(true);
    try {
      const sy = Number(seedYes), sn = Number(seedNo);
      for (const s of [sy, sn]) if (s !== 0 && s * 1e9 < MIN_BUY_LAMPORTS) throw new Error("Seed must be 0 or at least 0.001 SOL");
      const cfg = await program.account.config.fetchNullable(configPda());
      if (!cfg) throw new Error("Program config not initialized on devnet");
      const market = marketPda(cfg.marketCount);
      const now = Math.floor(Date.now() / 1000);
      const closeTs = now + mins * 60 - 30; // trading closes shortly before expiry
      const expiryTs = now + mins * 60;
      const sig = await program.methods
        .createMarket({
          feedId: Array.from(Buffer.from(feed, "hex")),
          symbol: `${sym}/USD`,
          strikePrice: encodeStrike(strike),
          strikeExpo: -8,
          closeTs: new BN(closeTs),
          expiryTs: new BN(expiryTs),
          settleWindowSecs: SETTLE_WINDOW_SECS,
          seedYes: new BN(Math.round(sy * 1e9)),
          seedNo: new BN(Math.round(sn * 1e9)),
        })
        .accountsStrict({
          config: configPda(), market, vault: vaultPda(market), creatorPosition: positionPda(market, wallet.publicKey),
          creator: wallet.publicKey, systemProgram: PublicKey.default,
        })
        .rpc();
      toast("ok", "Market created", sig);
      location.hash = `#/market/${market.toBase58()}`;
    } catch (e) { toast("err", `Create failed: ${errMsg(e)}`); }
    finally { setBusy(false); }
  }

  return (
    <div>
      <a href="#/">← Markets</a>
      <h2>Create market</h2>
      {programFound === "no" && <div className="banner warn">Program not found on devnet — cannot create markets.</div>}
      <div className="card form">
        <label>Asset
          <select value={sym} onChange={(e) => setSym(e.target.value as Sym)}>
            {Object.keys(FEEDS).map((s) => <option key={s}>{s}</option>)}
          </select>
        </label>
        <label>Strike (USD) {live !== undefined && <span className="muted small">live ${live.toLocaleString("en-US", { maximumFractionDigits: 4 })}</span>}
          <input value={strike} onChange={(e) => { touched.current = true; setStrike(e.target.value); }} inputMode="decimal" />
        </label>
        <label>Duration
          <select value={mins} onChange={(e) => setMins(Number(e.target.value))}>
            {[5, 15, 60].map((d) => <option key={d} value={d}>{d} min</option>)}
          </select>
        </label>
        <div className="row">
          <label>Seed YES (SOL)<input value={seedYes} onChange={(e) => setSeedYes(e.target.value)} inputMode="decimal" /></label>
          <label>Seed NO (SOL)<input value={seedNo} onChange={(e) => setSeedNo(e.target.value)} inputMode="decimal" /></label>
        </div>
        <p className="muted small">Trading closes 30s before expiry; settlement window is {SETTLE_WINDOW_SECS}s after expiry. Seed is your own stake on each side.</p>
        <button className="btn big" disabled={busy || !wallet || !strike || programFound !== "yes"} onClick={submit}>
          {wallet ? "Create market" : "Connect wallet"}
        </button>
      </div>
    </div>
  );
}
