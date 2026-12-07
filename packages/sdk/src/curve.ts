// The fair curve: one probability per bucket, from Jupiter's live YES prices for each bracket (SPEC.md "Fair curve").
//   mid = (buyYes + sellYes) / 2 when both are quoted, else the one quoted, else the last mid we saw in the last 60 s
//   (a last-known mid older than that is dropped, so a bracket whose book went away stops counting as priced).
//   A bracket already resolved NO is priced 0 (that is certain, so it counts as priced).
//   Refuse to quote when any bracket has no price at all, when fewer than 80 % of buckets have a live price, or when the
//   raw sum of mids is outside 0.85..1.15.
//   Fit the mids to sum to 1 inside each bracket's own book (fitToBooks): a bracket with a tight book, where the
//   crowd's money is, moves least; only what the books cannot explain is shared in proportion. Then round to exactly
//   1_000_000 ppm with a floor of 1 ppm per bucket. Jupiter reads are cached for 2 s.
// Plus an independent check of the curve against Polymarket's own CLOB books.

import type { JupEvent, JupMarket } from './jupiter.ts';
import { JupiterClient } from './jupiter.ts';
import { mapLimit } from './http.ts';
import { type BookTop, PolymarketClient } from './polymarket.ts';

export const CURVE_CACHE_MS = 2_000;
export const MIN_COVERAGE = 0.8;
export const SUM_MIN = 0.85;
export const SUM_MAX = 1.15;
export const PPM_TOTAL = 1_000_000;
export const PPM_FLOOR = 1;
/** A bracket's last live mid stands in for a missing quote for at most this long (SECURITY-READ.md L4). */
export const LAST_KNOWN_MAX_AGE_MS = 60_000;

/** The last live mid seen for each bracket, with when it was seen. */
export type LastKnownMids = Map<string, { mid: number; at: number }>;

export type PriceSource = 'both' | 'ask' | 'bid' | 'last-known' | 'resolved' | 'none';

export interface BucketMid {
  /** probability in [0, 1], or null when nothing is known */
  mid: number | null;
  bid: number | null;
  ask: number | null;
  source: PriceSource;
  /** a price quoted now (or a certain 0 for a bracket resolved NO) */
  live: boolean;
}

const priced = (x: number | null | undefined): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0 && x <= 1_000_000;

/** Mid of one Jupiter bracket. Zero or missing sides count as not quoted (a 0 bid means no bid). */
export function bucketMid(m: Pick<JupMarket, 'status' | 'result' | 'pricing'>, lastKnown?: number): BucketMid {
  if (m.status !== 'open' && m.result === 'no') return { mid: 0, bid: null, ask: null, source: 'resolved', live: true };
  const ask = priced(m.pricing?.buyYesPriceUsd) ? m.pricing!.buyYesPriceUsd! / 1e6 : null;
  const bid = priced(m.pricing?.sellYesPriceUsd) ? m.pricing!.sellYesPriceUsd! / 1e6 : null;
  if (m.status === 'open' && ask !== null && bid !== null) return { mid: (ask + bid) / 2, bid, ask, source: 'both', live: true };
  if (m.status === 'open' && ask !== null) return { mid: ask, bid, ask, source: 'ask', live: true };
  if (m.status === 'open' && bid !== null) return { mid: bid, bid, ask, source: 'bid', live: true };
  if (lastKnown !== undefined) return { mid: lastKnown, bid, ask, source: 'last-known', live: false };
  return { mid: null, bid, ask, source: 'none', live: false };
}

/**
 * Normalise non-negative weights to integers that sum to exactly `total`, each at least `floor`.
 * Largest-remainder rounding, so no bucket moves by more than 1 ppm from its exact share (before the floor).
 */
export function normalizePpm(weights: readonly number[], total = PPM_TOTAL, floor = PPM_FLOOR): number[] {
  const n = weights.length;
  if (n === 0) return [];
  if (floor * n > total) throw new Error('floor too high for this many buckets');
  if (weights.some((w) => !Number.isFinite(w) || w < 0)) throw new Error('weights must be finite and >= 0');
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) throw new Error('weights sum to zero');
  // Give every bucket its floor, share out the rest in proportion to the weights.
  const rest = total - floor * n;
  const exact = weights.map((w) => (w / sum) * rest);
  const out = exact.map((x) => floor + Math.floor(x));
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0; k = (k + 1) % n, left--) out[order[k]![1]]! += 1;
  return out;
}

/**
 * How far each bracket's mid may move up and down while staying inside what its own book says.
 * - two-sided: half the spread each way (it stays between bid and ask);
 * - ask only: down to 0, not up (someone sells at the ask, nobody bids);
 * - bid only: not down; up by at most the bid again (nobody sells, so it is worth at least the bid);
 * - last-known: half the mid each way; resolved NO: fixed at 0.
 */
export function bookRoom(b: Pick<BucketMid, 'mid' | 'bid' | 'ask' | 'source'>): { up: number; down: number } {
  const mid = b.mid ?? 0;
  switch (b.source) {
    case 'both':
      return { up: Math.max(0, (b.ask ?? mid) - mid), down: Math.max(0, mid - (b.bid ?? mid)) };
    case 'ask':
      return { up: 0, down: mid };
    case 'bid':
      return { up: Math.min(1 - mid, mid), down: 0 };
    case 'last-known':
      return { up: mid / 2, down: mid / 2 };
    default:
      return { up: 0, down: 0 };
  }
}

/**
 * Make the mids sum to 1 by moving each bracket inside its own book, in proportion to the room its book leaves
 * (bookRoom). On a mutually exclusive ladder the books bracket 1 (the bids sum to at most 1 and the asks to at least 1,
 * or there is a free trade), so this usually lands every bracket inside its own spread. What the books cannot explain
 * is shared in proportion to the fitted values. Returns non-negative numbers summing to 1.
 */
export function fitToBooks(buckets: readonly Pick<BucketMid, 'mid' | 'bid' | 'ask' | 'source'>[]): number[] {
  const mids = buckets.map((b) => Math.max(0, b.mid ?? 0));
  const gap = 1 - mids.reduce((a, b) => a + b, 0);
  const room = buckets.map((b) => (gap >= 0 ? bookRoom(b).up : bookRoom(b).down));
  const total = room.reduce((a, b) => a + b, 0);
  const need = Math.abs(gap);
  // In proportion to room, never past it: amount * room_i / total <= room_i whenever amount <= total.
  const used = total > 0 ? Math.min(need, total) : 0;
  const moved = mids.map((m, i) => Math.max(0, m + Math.sign(gap) * (total > 0 ? (used * room[i]!) / total : 0)));
  const sum = moved.reduce((a, b) => a + b, 0);
  return sum > 0 ? moved.map((m) => m / sum) : moved;
}

export interface CurveBucket {
  marketId: string;
  label: string;
  status: string;
  bid: number | null;
  ask: number | null;
  mid: number | null;
  source: PriceSource;
  live: boolean;
  /** normalised probability, ppm (null when the curve is refused) */
  ppm: number | null;
}

export interface FairCurve {
  eventId: string;
  /** when the Jupiter data used here arrived (ms) */
  sourceFetchedAt: number;
  computedAt: number;
  buckets: CurveBucket[];
  /** sum of the mids before normalising (1.0 = a perfect distribution) */
  rawSum: number;
  /** share of buckets with a live price */
  coverage: number;
  ok: boolean;
  reason?: string;
  /** ppm per bucket, summing to exactly 1_000_000; null when refused */
  probs: number[] | null;
}

export interface CurveInput {
  eventId: string;
  buckets: { marketId: string; label?: string }[];
}

/** Pure: the curve for `def`'s buckets (in their on-chain order) from one Jupiter event payload. */
export function computeFairCurve(def: CurveInput, event: JupEvent, opts: { sourceFetchedAt?: number; lastKnown?: LastKnownMids; now?: number } = {}): FairCurve {
  const byId = new Map((event.markets ?? []).map((m) => [m.marketId, m]));
  const seenAt = opts.sourceFetchedAt ?? opts.now ?? Date.now();
  const buckets: CurveBucket[] = def.buckets.map((b) => {
    const m = byId.get(b.marketId);
    if (!m) return { marketId: b.marketId, label: b.label ?? b.marketId, status: 'missing', bid: null, ask: null, mid: null, source: 'none', live: false, ppm: null };
    const known = opts.lastKnown?.get(b.marketId);
    const fresh = known && seenAt - known.at <= LAST_KNOWN_MAX_AGE_MS ? known.mid : undefined;
    const p = bucketMid(m, fresh);
    if (p.live && p.source !== 'resolved' && p.mid !== null) opts.lastKnown?.set(b.marketId, { mid: p.mid, at: seenAt });
    return { marketId: b.marketId, label: m.title, status: m.status === 'open' ? 'open' : `${m.status}/${m.result ?? '-'}`, bid: p.bid, ask: p.ask, mid: p.mid, source: p.source, live: p.live, ppm: null };
  });
  const rawSum = buckets.reduce((s, b) => s + (b.mid ?? 0), 0);
  const coverage = buckets.length ? buckets.filter((b) => b.live).length / buckets.length : 0;
  const base = { eventId: def.eventId, sourceFetchedAt: opts.sourceFetchedAt ?? Date.now(), computedAt: opts.now ?? Date.now(), buckets, rawSum, coverage };
  const yes = (event.markets ?? []).find((m) => m.result === 'yes');
  if (yes) return { ...base, ok: false, reason: `resolved: "${yes.title}" won`, probs: null };
  if (buckets.length === 0) return { ...base, ok: false, reason: 'no buckets', probs: null };
  // A bracket with no price at all (no book, no last price from the past 60 s, not resolved NO) is unknown, not
  // impossible. Normalising it to the 1 ppm floor would sell it at the minimum price, so the market is not quoted.
  const dark = buckets.filter((b) => b.mid === null);
  if (dark.length) return { ...base, ok: false, reason: `no price for ${dark.length === 1 ? 'bracket' : `${dark.length} brackets`} ${dark.slice(0, 3).map((b) => `"${b.label}"`).join(', ')}${dark.length > 3 ? ', ...' : ''}`, probs: null };
  if (coverage < MIN_COVERAGE) return { ...base, ok: false, reason: `only ${(coverage * 100).toFixed(0)}% of buckets have a live price (need ${MIN_COVERAGE * 100}%)`, probs: null };
  if (rawSum < SUM_MIN || rawSum > SUM_MAX) return { ...base, ok: false, reason: `raw sum ${rawSum.toFixed(3)} outside ${SUM_MIN}..${SUM_MAX}`, probs: null };
  const probs = normalizePpm(fitToBooks(buckets));
  probs.forEach((p, i) => (buckets[i]!.ppm = p));
  return { ...base, ok: true, probs };
}

/** Fetches Jupiter events at most once per `cacheMs` each (in-flight requests are shared) and computes curves. */
export class CurveService {
  readonly jupiter: JupiterClient;
  readonly cacheMs: number;
  private readonly events = new Map<string, { event: JupEvent; fetchedAt: number }>();
  private readonly inflight = new Map<string, Promise<{ event: JupEvent; fetchedAt: number }>>();
  private readonly lastKnown: LastKnownMids = new Map();
  constructor(opts: { jupiter?: JupiterClient; cacheMs?: number } = {}) {
    this.jupiter = opts.jupiter ?? new JupiterClient();
    this.cacheMs = opts.cacheMs ?? CURVE_CACHE_MS;
  }

  private fetchEvent(eventId: string): Promise<{ event: JupEvent; fetchedAt: number }> {
    const pending = this.inflight.get(eventId);
    if (pending) return pending;
    // The in-flight entry goes in the same step that stores the result, so no caller can join a finished fetch.
    const p = this.jupiter.getEvent(eventId).then(
      (event) => {
        this.inflight.delete(eventId);
        const v = { event, fetchedAt: Date.now() };
        this.events.set(eventId, v);
        return v;
      },
      (e: unknown) => {
        this.inflight.delete(eventId);
        throw e;
      },
    );
    this.inflight.set(eventId, p);
    return p;
  }

  /** The event as Jupiter served it at most `cacheMs` ago (counted from when the response arrived). */
  getEvent(eventId: string): Promise<{ event: JupEvent; fetchedAt: number }> {
    const hit = this.events.get(eventId);
    if (hit && Date.now() - hit.fetchedAt < this.cacheMs) return Promise.resolve(hit);
    return this.fetchEvent(eventId);
  }

  /** The curve a quote is signed from: source no older than the 2 s cache. */
  async getCurve(def: CurveInput): Promise<FairCurve> {
    const { event, fetchedAt } = await this.getEvent(def.eventId);
    return computeFairCurve(def, event, { sourceFetchedAt: fetchedAt, lastKnown: this.lastKnown });
  }

  /**
   * For display only (/api/markets), never for signing: a curve from a source up to `staleMs` old is returned at once
   * and refreshed in the background, so a page of 24 markets does not wait on 24 Jupiter round trips. The response
   * carries sourceFetchedAt, so the age is visible.
   */
  async getDisplayCurve(def: CurveInput, staleMs = 30_000): Promise<FairCurve> {
    const hit = this.events.get(def.eventId);
    if (!hit || Date.now() - hit.fetchedAt >= staleMs) return this.getCurve(def);
    if (Date.now() - hit.fetchedAt >= this.cacheMs) this.fetchEvent(def.eventId).catch(() => {});
    // a copy: an older payload must not overwrite newer last-known mids
    return computeFairCurve(def, hit.event, { sourceFetchedAt: hit.fetchedAt, lastKnown: new Map(this.lastKnown) });
  }
}

export interface ClobComparison {
  eventId: string;
  label: string;
  marketId: string;
  tokenId: string;
  /** our normalised probability (ppm / 1e6) */
  curve: number;
  /** Jupiter's raw mid for the bracket */
  jupiterMid: number | null;
  clobBid: number | null;
  clobAsk: number | null;
  clobMid: number | null;
  clobSpread: number | null;
  /** |curve - clobMid| in percentage points */
  diffPp: number | null;
  /** |jupiterMid - clobMid| in percentage points */
  rawDiffPp: number | null;
  /** Polymarket shows the last trade instead of the mid when the spread is above 10 cents */
  wideSpread: boolean;
  /** ms between the Jupiter read and the CLOB read */
  msApart: number;
}

/**
 * Compare our curve with Polymarket's CLOB for some buckets of one market, read within the same few seconds.
 * `pick`: 'all' buckets, or the `top` N by probability (what a judge looks at first).
 */
export async function compareWithClob(
  def: CurveInput & { buckets: { marketId: string; label?: string; clobTokenId?: string | null }[] },
  curves: CurveService,
  poly: PolymarketClient,
  opts: { pick?: 'all' | 'top'; top?: number } = {},
): Promise<{ curve: FairCurve; rows: ClobComparison[] }> {
  const curve = await curves.getCurve(def);
  if (!curve.ok || !curve.probs) return { curve, rows: [] };
  let idx = def.buckets.map((_, i) => i).filter((i) => def.buckets[i]!.clobTokenId && curve.buckets[i]!.source !== 'resolved');
  if (opts.pick === 'top') idx = idx.sort((a, b) => curve.probs![b]! - curve.probs![a]!).slice(0, opts.top ?? 3);
  const tops = await mapLimit(idx, 8, async (i): Promise<BookTop | null> => {
    try {
      return await poly.getBookTop(def.buckets[i]!.clobTokenId!);
    } catch {
      return null;
    }
  });
  const rows: ClobComparison[] = [];
  idx.forEach((i, k) => {
    const t = tops[k];
    const b = def.buckets[i]!;
    const c = curve.probs![i]! / PPM_TOTAL;
    const jm = curve.buckets[i]!.mid;
    rows.push({
      eventId: def.eventId,
      label: curve.buckets[i]!.label,
      marketId: b.marketId,
      tokenId: b.clobTokenId!,
      curve: c,
      jupiterMid: jm,
      clobBid: t?.bestBid ?? null,
      clobAsk: t?.bestAsk ?? null,
      clobMid: t?.mid ?? null,
      clobSpread: t?.spread ?? null,
      diffPp: t?.mid != null ? Math.abs(c - t.mid) * 100 : null,
      rawDiffPp: t?.mid != null && jm != null ? Math.abs(jm - t.mid) * 100 : null,
      wideSpread: (t?.spread ?? 0) > 0.1,
      msApart: t ? Math.abs(t.fetchedAt - curve.sourceFetchedAt) : NaN,
    });
  });
  return { curve, rows };
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
