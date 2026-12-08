// A market's trades and how it ended, read from the program's own events. Solana keeps every transaction that touched
// the market's account; each one's logs carry the events the program wrote in it. A trade also carries the signed price
// it was made at, so the newest one tells us what the crowd's curve was, even after the source has taken its prices down.
import { parseEventsFromLogs } from '@ballpark/sdk/program/index';
import { ED25519_PROGRAM_ID, decodeQuoteMessage, parseEd25519InstructionData } from '@ballpark/sdk/quote';
import { VersionedTransaction } from '@solana/web3.js';
import { PROGRAM_ID } from './service.ts';
import { rpcBatch } from './solana.ts';

export const MAX_TRADES = 25;
const CACHE_MS = 10_000;
/** How many transactions one refresh may open, at ten a batch. Parsed ones are kept, so a busy market catches up. */
const MAX_LOOKUPS = 60;
const BATCH = 10;
/** A block's time and the clock a program reads can be a few seconds apart. */
const CLOCK_SLACK_SECS = 10;

/** Amounts are USDC units (and shares) as decimal strings: a JSON number is not exact enough for money. */
export interface TradeRow {
  tx: string;
  /** When the program recorded it, in ms. */
  at: number;
  side: 'buy' | 'sell';
  lo: number;
  hi: number;
  shares: string;
  amount: string;
  pricePpm: number;
}

export interface MarketEnd {
  how: 'settled' | 'voided';
  tx: string;
  at: number;
  /** The winning bracket, and the Jupiter result account that named it. Null for a void. */
  winner: number | null;
  result: string | null;
  /** A void's reason: Jupiter's outcome code (2 split, 3 refund), or 255 when the deadline passed. */
  reason: number | null;
}

/** The chances signed into a trade, in parts per million. */
export interface SignedCurve {
  probs: number[];
  at: number;
  tx: string;
}

export interface Activity {
  market: string;
  readAt: number;
  /** Newest first. */
  trades: TradeRow[];
  end: MarketEnd | null;
  curve: SignedCurve | null;
}

export interface SignatureInfo {
  signature: string;
  err: unknown;
  blockTime: number | null;
}
export interface RawTransaction {
  logs: readonly string[] | null;
  err: unknown;
  /** The transaction's bytes, base64. */
  wire: string;
}
export interface TradeReads {
  signatures: (market: string) => Promise<SignatureInfo[]>;
  transactions: (signatures: readonly string[]) => Promise<(RawTransaction | null)[]>;
}

/** What one transaction did to one market. */
export interface Seen {
  trades: TradeRow[];
  end: MarketEnd | null;
  curve: SignedCurve | null;
}

/**
 * The log lines `programId` itself wrote. Any program can print a line that looks like an event, so a line counts only
 * while ours is the one running.
 */
export function linesOf(logs: readonly string[], programId: string): string[] {
  const stack: string[] = [];
  const out: string[] = [];
  for (const line of logs) {
    const enter = line.match(/^Program (\w{32,44}) invoke \[\d+\]$/);
    if (enter) stack.push(enter[1]!);
    else if (/^Program \w{32,44} (success|failed)/.test(line)) stack.pop();
    else if (stack.at(-1) === programId) out.push(line);
  }
  return out;
}

/** The signed price inside a trade's own transaction, or null when there is none for this market. */
export function curveIn(wire: string, market: string): Omit<SignedCurve, 'tx'> | null {
  try {
    const msg = VersionedTransaction.deserialize(Buffer.from(wire, 'base64')).message;
    for (const ix of msg.compiledInstructions) {
      if (!msg.staticAccountKeys[ix.programIdIndex]?.equals(ED25519_PROGRAM_ID)) continue;
      const q = decodeQuoteMessage(parseEd25519InstructionData(Uint8Array.from(ix.data)).message);
      if (q.market.toBase58() === market) return { probs: q.probs, at: Number(q.ts) * 1000 };
    }
  } catch {
    /* not a transaction we can read: the trade still counts, without its curve */
  }
  return null;
}

export function readTransaction(tx: string, raw: RawTransaction, market: string, programId: string = PROGRAM_ID): Seen {
  const seen: Seen = { trades: [], end: null, curve: null };
  if (raw.err || !raw.logs) return seen;
  for (const ev of parseEventsFromLogs(linesOf(raw.logs, programId))) {
    if (!('market' in ev.data) || ev.data.market.toBase58() !== market) continue;
    if (ev.name === 'Bought' || ev.name === 'Sold') {
      const d = ev.data;
      seen.trades.push({ tx, at: Number(d.ts) * 1000, side: ev.name === 'Bought' ? 'buy' : 'sell', lo: d.lo, hi: d.hi, shares: String(d.shares), amount: String(d.amount), pricePpm: Number(d.pricePpm) });
    } else if (ev.name === 'Settled') {
      seen.end = { how: 'settled', tx, at: Number(ev.data.ts) * 1000, winner: ev.data.winner, result: ev.data.result.toBase58(), reason: null };
    } else if (ev.name === 'Voided') {
      seen.end = { how: 'voided', tx, at: Number(ev.data.ts) * 1000, winner: null, result: null, reason: ev.data.reason };
    }
  }
  if (seen.trades.length) {
    const c = curveIn(raw.wire, market);
    seen.curve = c && { ...c, tx };
  }
  return seen;
}

/**
 * Reads a market's activity. Trades can only happen before it closes and the end only after, so the newest trades are
 * looked for from the close backwards and the end from the close forwards: a market with hundreds of collected
 * winnings after it settled still finds both at once. `cache` keeps what each transaction did, which never changes.
 */
export async function readActivity(market: string, closeTs: number, reads: TradeReads, cache: Map<string, Seen> = new Map(), opts: { programId?: string; now?: () => number } = {}): Promise<Activity> {
  const readAt = (opts.now ?? Date.now)();
  const all = (await reads.signatures(market)).filter((s) => !s.err);
  const time = (s: SignatureInfo) => s.blockTime ?? closeTs - 1;
  const trading = all.filter((s) => time(s) < closeTs + CLOCK_SLACK_SECS).map((s) => s.signature);
  const after = all.filter((s) => time(s) >= closeTs - CLOCK_SLACK_SECS).map((s) => s.signature).reverse();
  let lookups = 0;

  const open = async (sigs: readonly string[]): Promise<(Seen | null)[]> => {
    const missing = sigs.filter((s) => !cache.has(s));
    lookups += missing.length;
    if (missing.length) {
      const raw = await reads.transactions(missing);
      missing.forEach((s, i) => {
        const t = raw[i];
        if (t) cache.set(s, readTransaction(s, t, market, opts.programId));
      });
    }
    return sigs.map((s) => cache.get(s) ?? null);
  };

  const out: Activity = { market, readAt, trades: [], end: null, curve: null };
  for (let i = 0; i < trading.length && out.trades.length < MAX_TRADES && lookups < MAX_LOOKUPS; i += BATCH) {
    for (const s of await open(trading.slice(i, i + BATCH))) {
      out.trades.push(...(s?.trades.toReversed() ?? []));
      out.curve ??= s?.curve ?? null;
    }
  }
  lookups = 0;
  for (let i = 0; i < after.length && !out.end && lookups < MAX_LOOKUPS; i += BATCH) {
    for (const s of await open(after.slice(i, i + BATCH))) out.end ??= s?.end ?? null;
  }
  out.trades.length = Math.min(out.trades.length, MAX_TRADES);
  return out;
}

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
