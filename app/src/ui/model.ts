// What a screen needs to know about one market, from the API's market object: its words, its brackets and their
// chances, and the price of any range computed in the browser with the program's own rule, so the figures move on the
// same frame as the drag. `fieldMarket` is the shape the chart (src/field/field.js) draws.
import { DEFAULT_FEES, type FeeParams, feeBps, impactBps, MAX_PRICE_PPM, previewBuy, rangeProbPpm } from '@ballpark/sdk/program/index';
import { type Story, artFor, story } from './editorial.ts';
import { type Ladder, type LadderMode, centreText, endText, rangeText, startText, stepOf, valueText } from './numbers.ts';

/** One entry of GET /api/markets. */
export interface ApiMarket {
  market: string | null;
  status: string;
  eventId: string;
  title: string;
  kind: string | null;
  unit: string | null;
  decimals: number | null;
  ladderMode: LadderMode | null;
  closeTs: number;
  volumeUsd: number | null;
  polymarketUrl: string | null;
  curve: { ok: boolean; reason: string | null; coverage: number; rawSum: number; sourceFetchedAt: string; sourceAgeMs: number } | null;
  buckets: { label: string; lower: number | null; upper: number | null; marketId: string; resultAccount: string | null; prob: number | null; mid: number | null; ask?: number | null }[];
}

export interface UiMarket extends Story {
  eventId: string;
  /** Ballpark's Market account; null while the ladder has no pool yet. */
  market: string | null;
  kind: string;
  ladder: Ladder;
  labels: string[];
  resultAccounts: (string | null)[];
  /** Each bracket's chance in parts per million (they add to 1,000,000), or null when the source has no readable price. */
  probs: number[] | null;
  /** What one share of each bracket costs to buy at the source right now, in dollars; null where nobody is selling. */
  asks: (number | null)[];
  closeTs: number;
  /** Traded on Jupiter Prediction, in dollars. */
  sourceVolumeUsd: number | null;
  sourceUrl: string | null;
  /** When the source's prices were read, in ms. */
  pricedAt: number | null;
  /** The largest distance, over all brackets, between our chance and the source's own price (0.01 is one point). */
  gap: number | null;
}

export function toUiMarket(m: ApiMarket): UiMarket {
  const unit = m.unit || null;
  const s = story({ eventId: m.eventId, title: m.title, unit });
  const complete = m.buckets.every((b) => b.prob !== null);
  return {
    ...s,
    eventId: m.eventId,
    market: m.market,
    kind: m.kind ?? 'other',
    ladder: { unit, decimals: m.decimals ?? 0, mode: m.ladderMode ?? 'ranges-continuous', buckets: m.buckets.map(({ lower, upper }) => ({ lower, upper })) },
    labels: m.buckets.map((b) => b.label),
    resultAccounts: m.buckets.map((b) => b.resultAccount),
    probs: m.curve?.ok && complete ? m.buckets.map((b) => b.prob!) : null,
    asks: m.buckets.map((b) => b.ask ?? null),
    closeTs: m.closeTs,
    sourceVolumeUsd: m.volumeUsd,
    sourceUrl: m.polymarketUrl,
    pricedAt: m.curve ? Date.parse(m.curve.sourceFetchedAt) : null,
    gap: m.curve?.ok && complete ? Math.max(...m.buckets.map((b) => (b.mid === null ? 0 : Math.abs(b.prob! / 1e6 - b.mid)))) : null,
  };
}

/** Two markets must not share an address: a later one gets its event number, or its own account's first letters. */
export function withUniqueSlugs(list: UiMarket[]): UiMarket[] {
  const seen = new Set<string>();
  return list.map((m) => {
    const slug = [m.slug, `${m.slug}-${m.eventId.replace(/\D/g, '')}`, `${m.slug}-${(m.market ?? m.eventId).slice(0, 6).toLowerCase()}`].find((s) => !seen.has(s)) ?? `${m.slug}-${seen.size}`;
    seen.add(slug);
    return slug === m.slug ? m : { ...m, slug };
  });
}

export interface RangePrice {
  chance: number;
  width: number;
  fee: number;
  price: number;
  multiple: number;
}

/** The price of one share of brackets i..j before size impact, or null when the pool does not sell it (above 99¢). */
export function rangePrice(probs: readonly number[], i: number, j: number, fees: FeeParams = DEFAULT_FEES): (RangePrice & { sold: boolean }) {
  const p = Number(rangeProbPpm(probs, i, j));
  const f = Number(feeBps(fees, j - i + 1));
  const ppm = Math.max(fees.minPricePpm, Math.ceil((p * (10_000 + f)) / 10_000));
  const price = Math.min(ppm, Number(MAX_PRICE_PPM)) / 1e6;
  return { chance: p / 1e6, width: j - i + 1, fee: f / 10_000, price, multiple: 1 / price, sold: ppm <= Number(MAX_PRICE_PPM) };
}

export interface Ticket {
  /** Whole micro-shares the stake buys (a share pays $1 = 1,000,000 units). */
  shares: bigint;
  /** What they cost, in USDC units: never above the stake. */
  cost: bigint;
  pricePpm: bigint;
  chance: number;
  /** $1 per share if the number lands in the range. */
  payout: number;
  multiple: number;
}

/**
 * The most shares of brackets i..j that `stake` USDC units buy, by the program's own arithmetic: size impact makes each
 * extra share dearer, so this searches for the largest whole amount whose cost fits. Null when the range is not sold.
 */
export function ticketFor(probs: readonly number[], i: number, j: number, stake: bigint, fees: FeeParams = DEFAULT_FEES): Ticket | null {
  if (stake <= 0n) return null;
  const cost = (shares: bigint): bigint | null => {
    try {
      return previewBuy(fees, probs, i, j, shares).amount;
    } catch {
      return null; // PriceTooHigh: the pool does not sell this range at this size
    }
  };
  if (cost(1n) === null) return null;
  let lo = 0n;
  let hi = (stake * 1_000_000n) / BigInt(fees.minPricePpm) + 1n;
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    const c = cost(mid);
    if (c !== null && c <= stake) lo = mid;
    else hi = mid - 1n;
  }
  if (lo === 0n) return null;
  const q = previewBuy(fees, probs, i, j, lo);
  const payout = Number(lo) / 1e6;
  return { shares: lo, cost: q.amount, pricePpm: q.pricePpm, chance: Number(q.probPpm) / 1e6, payout, multiple: payout / (Number(q.amount) / 1e6) };
}

/** The smallest run of brackets around the likeliest one that holds at least `target` of the crowd. */
export function likeliestRange(probs: readonly number[], target = 1 / 3): [number, number] {
  let mode = 0;
  for (let k = 1; k < probs.length; k++) if (probs[k]! > probs[mode]!) mode = k;
  let [i, j, c] = [mode, mode, probs[mode]!];
  while (c < target * 1e6 && (i > 0 || j < probs.length - 1)) {
    const left = i > 0 ? probs[i - 1]! : -1;
    const right = j < probs.length - 1 ? probs[j + 1]! : -1;
    if (right >= left) c += probs[++j]!;
    else c += probs[--i]!;
  }
  return [i, j];
}

/**
 * The market as the chart draws it. `fees` are the market's own once it is on chain. With a `stake`, a range's multiple is
 * the one the ticket shows for that amount, so the figure in the light and the figure on the ticket are the same number.
 */
export function fieldMarket(m: UiMarket, probs: readonly number[], fees: FeeParams = DEFAULT_FEES, stake: bigint | null = null) {
  const l = m.ladder;
  const k = 10 ** l.decimals;
  const step = stepOf(l);
  return {
    slug: m.slug,
    unit: l.unit === 'USD' ? '$' : m.noun || (l.unit ?? ''),
    axisUnit: m.axis,
    points: l.mode === 'points',
    buckets: l.buckets.map((b, i) => ({
      label: m.labels[i]!,
      a: (b.lower ?? b.upper! - step) / k,
      b: (b.upper ?? b.lower! + step) / k,
      open: b.lower === null ? ('low' as const) : b.upper === null ? ('high' as const) : null,
      p: probs[i]! / 1e6,
    })),
    priceRange: (i: number, j: number): RangePrice => {
      const p = rangePrice(probs, i, j, fees);
      const t = stake === null ? null : ticketFor(probs, i, j, stake, fees);
      return t ? { ...p, price: 1 / t.multiple, multiple: t.multiple } : p;
    },
    // on the chart an open-ended bracket is "580+", which fits under its cap; in a sentence it is "580 or more"
    rangeText: (i: number, j: number): string => (i === j && l.buckets[j]!.upper === null ? endText(l, j) : rangeText(l, i, j)),
    startText: (i: number): string => startText(l, i),
    endText: (j: number): string => endText(l, j),
    edgeText: (v: number): string => valueText(l, Math.round(v * k)),
  };
}
export type FieldMarket = ReturnType<typeof fieldMarket>;

/** "280–339 posts", "$34K–40K". */
export const rangeWithNoun = (m: UiMarket, i: number, j: number): string => `${rangeText(m.ladder, i, j)}${m.noun ? ` ${m.noun}` : ''}`;
/** "about 330 posts", "over $400M". */
export function crowdSays(m: UiMarket): { how: string; value: string } {
  return m.probs ? centreText(m.ladder, m.probs.map((p) => p / 1e6)) : { how: '', value: '' };
}
export const art = (m: UiMarket) => artFor(m.art);
export const impactFor = impactBps;
