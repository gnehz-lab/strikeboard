export const HERMES = "https://hermes.pyth.network";

export type Quote = { price: number; publishTime: number };

export async function fetchLatest(feedIds: string[]): Promise<Record<string, Quote>> {
  if (!feedIds.length) return {};
  const q = feedIds.map((i) => `ids[]=${i}`).join("&");
  const r = await fetch(`${HERMES}/v2/updates/price/latest?${q}&parse=true`);
  if (!r.ok) throw new Error(`Hermes ${r.status}`);
  const j = await r.json();
  const out: Record<string, Quote> = {};
  for (const p of j.parsed ?? []) {
    out[String(p.id).replace(/^0x/, "")] = { price: Number(p.price.price) * Math.pow(10, p.price.expo), publishTime: p.price.publish_time };
  }
  return out;
}

/** Base64 VAA-bearing update for the first Pyth price published at/after `ts`. */
export async function fetchUpdateAt(ts: number, feedId: string): Promise<{ data: string[]; publishTime: number }> {
  const r = await fetch(`${HERMES}/v2/updates/price/${ts}?ids[]=${feedId}&encoding=base64&parsed=true`);
  if (!r.ok) throw new Error(`Hermes has no update for ${ts} (${r.status}): ${(await r.text()).slice(0, 120)}`);
  const j = await r.json();
  return { data: j.binary.data as string[], publishTime: j.parsed?.[0]?.price?.publish_time ?? 0 };
}
