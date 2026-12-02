// DEMO MODE ONLY (VITE_DEMO_WALLET=1, off by default): a devnet test wallet adapter used to record the demo video
// headlessly. The secret key is NEVER in the repo or the bundle: the recording harness injects it at runtime as
// window.__STRIKEBOARD_DEMO_KEY__ (a throwaway devnet test wallet). If it isn't present the adapter reports "NotDetected".
// Devnet technical demo. Test tokens have no value. No real-money markets.
import {
  BaseSignerWalletAdapter, WalletReadyState, WalletName, WalletNotConnectedError, WalletConnectionError,
} from "@solana/wallet-adapter-base";
import type { SupportedTransactionVersions, TransactionOrVersionedTransaction } from "@solana/wallet-adapter-base";
import { Keypair, PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";

export const DEMO_MODE = import.meta.env.VITE_DEMO_WALLET === "1";
export const DEMO_WALLET_NAME = "Demo Test Wallet (devnet only)" as WalletName<"Demo Test Wallet (devnet only)">;
const ICON =
  "data:image/svg+xml;base64," +
  btoa('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="6" fill="#f5b942"/><text x="16" y="22" font-size="16" text-anchor="middle" fill="#000" font-family="sans-serif">T</text></svg>');

function loadKey(): Keypair | null {
  const raw = (window as unknown as { __STRIKEBOARD_DEMO_KEY__?: number[] }).__STRIKEBOARD_DEMO_KEY__;
  try { return raw ? Keypair.fromSecretKey(Uint8Array.from(raw)) : null; } catch { return null; }
}

export class DemoWalletAdapter extends BaseSignerWalletAdapter {
  name = DEMO_WALLET_NAME;
  url = "https://github.com/solana-labs/wallet-adapter";
  icon = ICON;
  supportedTransactionVersions: SupportedTransactionVersions = new Set(["legacy", 0] as const);
  private _kp: Keypair | null = null;
  private _pk: PublicKey | null = null;
  private _state = WalletReadyState.NotDetected;

  constructor() {
    super();
    if (DEMO_MODE && loadKey()) this._state = WalletReadyState.Installed;
  }
  get publicKey() { return this._pk; }
  get connecting() { return false; }
  get readyState() { return this._state; }

  async connect(): Promise<void> {
    const kp = loadKey();
    if (!DEMO_MODE || !kp) throw new WalletConnectionError("Demo wallet is only available in demo mode");
    this._kp = kp;
    this._pk = kp.publicKey;
    this.emit("connect", kp.publicKey);
  }
  async disconnect(): Promise<void> {
    this._kp = null; this._pk = null; this.emit("disconnect");
  }
  async signTransaction<T extends TransactionOrVersionedTransaction<this["supportedTransactionVersions"]>>(tx: T): Promise<T> {
    if (!this._kp) throw new WalletNotConnectedError();
    if (tx instanceof VersionedTransaction) tx.sign([this._kp]);
    else (tx as Transaction).partialSign(this._kp);
    return tx;
  }
  async signAllTransactions<T extends TransactionOrVersionedTransaction<this["supportedTransactionVersions"]>>(txs: T[]): Promise<T[]> {
    return Promise.all(txs.map((t) => this.signTransaction(t)));
  }
}
