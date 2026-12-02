import { SETTLE_WINDOW_SECS, VOID_GRACE_SECS } from "../lib/chain";

export default function HowItWorks() {
  return (
    <details className="card how" open>
      <summary>How it works</summary>
      <ul>
        <li><b>Parimutuel:</b> YES and NO stakes go into two pools. Winners split the whole pot pro-rata to their stake; the payout multiplier is total pool ÷ winning pool and moves as people buy.</li>
        <li><b>Fully collateralized:</b> every lamport sits in a per-market vault PDA. No leverage, no funding rates, no liquidation, no fees.</li>
        <li><b>Pyth settlement:</b> after expiry anyone can settle with a fully verified Pyth price from an official Pyth receiver account. Its confidence interval must be within 1% of the price and its publish time must fall in <code>[expiry, expiry + settle window]</code> (default {SETTLE_WINDOW_SECS}s); price must be strictly above the strike for YES, otherwise NO.</li>
        <li><b>Void / refund:</b> if nobody settles within the window + {VOID_GRACE_SECS / 60} min grace, anyone can void the market and every stake is refunded. A market with no winning-side stakes is also voided and refunded.</li>
      </ul>
    </details>
  );
}
