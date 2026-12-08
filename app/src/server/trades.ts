// A market's trades as /api/trades serves them: read from Solana by this server, kept for ten seconds, and shared by
// everyone asking. What they are and how they are read is in core/activity.ts, which the page uses too.
import { type Activity, type Seen, type SignatureInfo, type TradeReads, readActivity } from '../core/activity.ts';
import { rpcBatch } from './solana.ts';

const CACHE_MS = 10_000;

const chain: TradeReads = {
  signatures: async (market) => (await rpcBatch([{ method: 'getSignaturesForAddress', params: [market, { limit: 1_000, commitment: 'confirmed' }] }]))[0] as SignatureInfo[],
  transactions: async (sigs) =>
    (await rpcBatch(sigs.map((s) => ({ method: 'getTransaction', params: [s, { encoding: 'base64', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }] })))).map((r) => {
      const t = r as { transaction: [string, string]; meta: { err: unknown; logMessages: string[] | null } | null } | null;
      return t?.meta ? { logs: t.meta.logMessages, err: t.meta.err, wire: t.transaction[0] } : null;
    }),
};

const opened = new Map<string, Seen>();
const answers = new Map<string, { at: number; activity: Activity }>();
const asking = new Map<string, Promise<Activity>>();

/**
 * A market's activity at most ten seconds old, shared by everyone asking. When Solana does not answer, the last one read
 * is returned with its own time on it; it throws only when there has never been one.
 */
export async function activityOf(market: string, closeTs: number): Promise<Activity> {
  const hit = answers.get(market);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.activity;
  let p = asking.get(market);
  if (!p) {
    if (opened.size > 5_000) opened.clear();
    p = readActivity(market, closeTs, chain, opened)
      .then((activity) => {
        answers.set(market, { at: Date.now(), activity });
        return activity;
      })
      .finally(() => asking.delete(market));
    asking.set(market, p);
  }
  try {
    return await p;
  } catch (e) {
    if (hit) return hit.activity;
    throw e;
  }
}
