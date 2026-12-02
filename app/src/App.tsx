import { useEffect, useMemo, useState } from "react";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider, WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import { SolflareWalletAdapter } from "@solana/wallet-adapter-solflare";
import "@solana/wallet-adapter-react-ui/styles.css";
import { RPC_URL, CLUSTER_LABEL } from "./lib/chain";
import { DEMO_MODE, DemoWalletAdapter } from "./lib/demoWallet";
import { AppProvider, useApp } from "./lib/hooks";
import Markets from "./pages/Markets";
import Detail from "./pages/Detail";
import Portfolio from "./pages/Portfolio";
import Create from "./pages/Create";
import HowItWorks from "./pages/HowItWorks";

function useHash() {
  const [h, setH] = useState(location.hash || "#/");
  useEffect(() => {
    const f = () => { setH(location.hash || "#/"); window.scrollTo(0, 0); };
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);
  return h;
}

function Shell() {
  const { chainOk, programFound } = useApp();
  const hash = useHash();
  // "#/market/<pk>" -> ["#", "market", "<pk>"]; also accept "?market=<pk>" (shareable link).
  const qMarket = new URLSearchParams(location.search).get("market");
  let [, page, arg] = hash.split("/");
  if (qMarket && !location.hash) { page = "market"; arg = qMarket; }
  return (
    <>
      <header className="top">
        <div className="disclaimer">Devnet technical demo. Test tokens have no value. No real-money markets.</div>
        <div className="bar-row">
          <a className="logo" href="#/">Strike<span>Board</span></a>
          <nav>
            <a href="#/" className={!page ? "on" : ""}>Markets</a>
            <a href="#/portfolio" className={page === "portfolio" ? "on" : ""}>Portfolio</a>
            <a href="#/create" className={page === "create" ? "on" : ""}>Create</a>
          </nav>
          <span className="cluster">{CLUSTER_LABEL}</span>
          {DEMO_MODE && <span className="demo-badge">DEMO MODE · test wallet · no real funds</span>}
          <WalletMultiButton />
        </div>
      </header>
      <main>
        {chainOk === "wrong" && <div className="banner err">The RPC at {RPC_URL} is not reporting devnet's genesis hash. Switch your wallet and network to Solana devnet — this app only works on devnet.</div>}
        {programFound === "no" && <div className="banner warn">Program not found on devnet. StrikeBoard hasn't been deployed (or the RPC is unreachable) — no markets to show yet.</div>}
        {page === "market" && arg ? <Detail id={arg} /> : page === "portfolio" ? <Portfolio /> : page === "create" ? <Create /> : <Markets />}
        <HowItWorks />
      </main>
    </>
  );
}

export default function App() {
  const wallets = useMemo(() => (DEMO_MODE ? [new DemoWalletAdapter()] : [new PhantomWalletAdapter(), new SolflareWalletAdapter()]), []);
  return (
    <ConnectionProvider endpoint={RPC_URL}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>
          <AppProvider><Shell /></AppProvider>
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
