// What a wallet holds, and what each range needs from its owner. Pure: accounts read from Solana go in; the state, the
// money and the one next step come out. The winner comes from the market's own account, or, while nobody has settled it,
// from the Jupiter result accounts recorded in it, judged by the program's own rules (@ballpark/sdk/settlement). No API
// has a say in either.
import { type FeeParams, type MarketAccount, type PositionAccount, STATUS_OPEN, STATUS_SETTLED, previewSell } from '@ballpark/sdk/program/index';
import { type ResultRead, type SettlementPlan, planSettlement } from '@ballpark/sdk/settlement';
import { story } from './editorial.ts';
import type { UiMarket } from './model.ts';
import { type Ladder, type LadderMode, rangeText } from './numbers.ts';

export type HeldState =
  | 'open'
  /** Closed, and no final result yet. */
  | 'waiting'
  | 'won'
  | 'lost'
  /** No single answer, or none in time: everyone gets back what they paid. */
  | 'void'
  /** The market's own account was closed after it finished; only a losing range can be left behind by that. */
  | 'gone';

/** The Jupiter result that settles a market, for a transaction that settles it before collecting. */
export interface SettleFirst {
  bucket: number;
  result: string;
}

export interface Held {
  /** The position's account. */
  id: string;
  market: string;
  lo: number;
  hi: number;
  /** A share pays $1, so this is also the payout in USDC units if the number lands in the range. */
  shares: bigint;
  /** What the shares still held cost, in USDC units. */
  paid: bigint;
  /** Lamports that come back when the position's account closes. */
  deposit: number;
  state: HeldState;
  /** The bracket where the number landed, once the chain says so. */
  landed: number | null;
  /** Set when the result is final on chain but nobody has settled this market yet. */
  settleFirst: SettleFirst | null;
  /** What closing the position pays in USDC units, once the market has ended: shares, what was paid, or nothing. */
  pays: bigint | null;
}

/** What settles `m` right now, by the program's own rules. `reads[i]` is the account at `m.resultAccounts[i]`. */
export const settlementOf = (m: MarketAccount, reads: readonly (ResultRead | null)[], nowSecs: number): SettlementPlan => planSettlement(m, reads, nowSecs);

const inside = (p: { lo: number; hi: number }, k: number): boolean => p.lo <= k && k <= p.hi;

/**
 * One position as its owner should see it. `m` is null when the market's account no longer exists. `plan` is what its
 * result accounts say (settlementOf), needed only for a market that has closed and is still open on chain.
 */
export function judge(id: string, p: PositionAccount, lamports: number, m: MarketAccount | null, plan: SettlementPlan | null, nowSecs: number): Held {
  const base: Held = { id, market: p.market.toBase58(), lo: p.lo, hi: p.hi, shares: p.shares, paid: p.costBasis, deposit: lamports, state: 'open', landed: null, settleFirst: null, pays: null };
  const ended = (state: 'won' | 'lost' | 'void', landed: number | null, settleFirst: SettleFirst | null = null): Held => ({ ...base, state, landed, settleFirst, pays: state === 'won' ? p.shares : state === 'void' ? p.costBasis : 0n });
  if (!m) return { ...base, state: 'gone' };
  if (m.status === STATUS_SETTLED) return ended(inside(p, m.winner) ? 'won' : 'lost', m.winner);
  if (m.status !== STATUS_OPEN) return ended('void', null);
  if (BigInt(nowSecs) < m.closeTs) return base;
  if (plan?.action === 'settle') {
    const first = { bucket: plan.bucket, result: plan.result.toBase58() };
    return plan.outcome === 'yes' ? ended(inside(p, plan.bucket) ? 'won' : 'lost', plan.bucket, first) : ended('void', null, first);
  }
  return { ...base, state: 'waiting' };
}

/** What the pool pays for the whole position now, by the program's arithmetic on this curve. */
export const worthNow = (fees: FeeParams, probs: readonly number[], h: Pick<Held, 'lo' | 'hi' | 'shares'>): bigint => previewSell(fees, probs, h.lo, h.hi, h.shares).amount;

/** What a range needs from its owner: money to pick up, nothing yet, patience, or tidying away. */
export type Need = 'collect' | 'open' | 'waiting' | 'finished';
export const needOf = (h: Pick<Held, 'state'>): Need => (h.state === 'won' || h.state === 'void' ? 'collect' : h.state === 'open' ? 'open' : h.state === 'waiting' ? 'waiting' : 'finished');
export const NEEDS: readonly Need[] = ['collect', 'open', 'waiting', 'finished'];

export interface HeldItem {
  held: Held;
  /** When its market closes, in unix seconds; null when the market's account is gone and nothing else says. */
  closeTs: number | null;
  /** What the pool pays for it now; null when there is no live price. */
  worth: bigint | null;
}

/** Groups in the order they matter. Inside one: the most to collect first, then the next to close, then the last to have closed. */
export function groupByNeed<T extends HeldItem>(items: readonly T[]): Record<Need, T[]> {
  const out: Record<Need, T[]> = { collect: [], open: [], waiting: [], finished: [] };
  for (const i of items) out[needOf(i.held)].push(i);
  const close = (i: T) => i.closeTs ?? 0;
  const big = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);
  const same = (a: T, b: T) => a.held.lo - b.held.lo || a.held.hi - b.held.hi || (a.held.id < b.held.id ? -1 : 1);
  out.collect.sort((a, b) => big(b.held.pays ?? 0n, a.held.pays ?? 0n) || same(a, b));
  out.open.sort((a, b) => close(a) - close(b) || same(a, b));
  out.waiting.sort((a, b) => close(a) - close(b) || same(a, b));
  out.finished.sort((a, b) => close(b) - close(a) || same(a, b));
  return out;
}

export interface Totals {
  /** Ready to collect, in USDC units. */
  ready: bigint;
  /** What the pool would pay now for the open ranges that have a live price, and what those cost. */
  worth: bigint;
  worthPaid: bigint;
  priced: number;
  /** Open ranges with no live price: left out of `worth`, and said so. */
  unpriced: number;
  /** Lamports that come back from closing the finished ones. */
  deposits: number;
}

export function totalsOf(items: readonly HeldItem[]): Totals {
  const t: Totals = { ready: 0n, worth: 0n, worthPaid: 0n, priced: 0, unpriced: 0, deposits: 0 };
  for (const { held, worth } of items) {
    if (held.state === 'open') {
      if (worth === null) t.unpriced++;
      else {
        t.worth += worth;
        t.worthPaid += held.paid;
        t.priced++;
      }
    } else if (held.state === 'won' || held.state === 'void') t.ready += held.pays ?? 0n;
    else if (held.state === 'lost') t.deposits += held.deposit;
  }
  return t;
}

/** Shares for a part of a position, in hundredths of it. The whole is the whole: no share is left behind by rounding. */
export function partOf(shares: bigint, percent: number): bigint {
  const p = Math.max(0, Math.min(100, Math.round(percent)));
  return p === 100 ? shares : (shares * BigInt(p)) / 100n;
}

const I64_MIN = -(2n ** 63n);
const MONEY = new Set(['USD', 'GBP', 'EUR', '%']);

/**
 * A market in the words of its own account, for one this build does not list: the source's title and the bracket edges
 * written on chain. The account does not say whether a bracket's last number is inside it, so only counts ("posts") are
 * read that way; everything else is written from edge to edge, which is what the chain holds.
 */
export function marketFromChain(address: string, m: MarketAccount): UiMarket {
  const unit = m.unit || null;
  const edge = (v: bigint | undefined): number | null => (v === undefined || v === I64_MIN ? null : Number(v));
  const buckets = m.lower.map((v, i) => ({ lower: edge(v), upper: edge(m.lower[i + 1]) }));
  const closed = buckets.filter((b) => b.lower !== null && b.upper !== null);
  const one = closed.length > 0 && closed.every((b) => b.upper! - b.lower! === 1);
  const mode: LadderMode = one ? 'points' : unit && !MONEY.has(unit) && m.decimals === 0 ? 'ranges-discrete' : 'ranges-continuous';
  const ladder: Ladder = { unit, decimals: m.decimals, mode, buckets };
  return {
    ...story({ eventId: m.sourceEvent, title: m.title, unit }),
    eventId: m.sourceEvent,
    market: address,
    kind: 'other',
    ladder,
    labels: buckets.map((_, i) => rangeText(ladder, i, i)),
    resultAccounts: m.resultAccounts.map((r) => r.toBase58()),
    probs: null,
    asks: [],
    closeTs: Number(m.closeTs),
    sourceVolumeUsd: null,
    sourceUrl: null,
    pricedAt: null,
    gap: null,
  };
}
