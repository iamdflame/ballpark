// What a wallet holds: which state each position is in, what it is worth, and how the page groups and totals them. The
// settlement cases run on Jupiter's real result accounts for a market that resolved on 7 December 2026.
import { readFileSync } from 'node:fs';
import { DEFAULT_FEES, type MarketAccount, type PositionAccount, STATUS_OPEN, STATUS_SETTLED, STATUS_VOIDED, decodeMarket, previewSell } from '@ballpark/sdk/program/index';
import type { ResultRead } from '@ballpark/sdk/settlement';
import { PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { rangeText } from '../src/ui/numbers.ts';
import { type Held, groupByNeed, judge, marketFromChain, needOf, partOf, settlementOf, totalsOf, worthNow } from '../src/ui/positions.ts';

const real = JSON.parse(readFileSync(new URL('./fixtures/dec5-7-results.json', import.meta.url), 'utf8')) as { owner: string; closeTs: number; brackets: { label: string; lower: number; result: string; data: string | null }[] };
const recorded = JSON.parse(readFileSync(new URL('./fixtures/program-logs.json', import.meta.url), 'utf8')) as { marketAccount: string };
const CLOSE = real.closeTs;
/** 115-139, the bracket that won. */
const WINNER = 3;
const RESOLVED = 1_796_670_612; // 19:10:12 UTC, one second after its settlement time

const reads = (only?: (i: number) => boolean): (ResultRead | null)[] => real.brackets.map((b, i) => (b.data && (only?.(i) ?? true) ? { owner: new PublicKey(real.owner), data: Buffer.from(b.data, 'base64') } : null));
const market = (over: Partial<MarketAccount> = {}): MarketAccount => ({
  ...decodeMarket(Buffer.from(recorded.marketAccount, 'base64')),
  numBuckets: real.brackets.length, status: STATUS_OPEN, winner: 255, closeTs: BigInt(CLOSE), settleDeadline: BigInt(CLOSE + 14 * 86_400), createdTs: BigInt(CLOSE - 2 * 86_400),
  title: 'Elon Musk # tweets December 5 - December 7, 2026?', unit: 'posts', decimals: 0, sourceEvent: 'POLY-1501418',
  lower: real.brackets.map((b) => BigInt(b.lower)), resultAccounts: real.brackets.map((b) => new PublicKey(b.result)), liab: real.brackets.map(() => 0n),
  ...over,
});
const MARKET = new PublicKey('76gbHeenKfhdKdFUAQTVDojvByYaT766yPrnFXSf2tyy');
const position = (lo: number, hi: number, shares = 30_000_000n, costBasis = 11_729_940n): PositionAccount => ({ owner: PublicKey.default, market: MARKET, lo, hi, shares, costBasis, bump: 255 });
const at = (m: MarketAccount | null, p: PositionAccount, now: number, r = reads()): Held => judge('P', p, 1_112_520, m, m && m.status === STATUS_OPEN && now >= CLOSE ? settlementOf(m, r, now) : null, now);

describe('the bracket that won, from the result accounts recorded in the market', () => {
  it("finds 115-139 in Jupiter's real accounts", () => {
    const plan = settlementOf(market(), reads(), RESOLVED);
    expect(plan).toMatchObject({ action: 'settle', bucket: WINNER, outcome: 'yes' });
    expect(real.brackets[WINNER]!.label).toBe('115-139');
    expect(plan.buckets.map((b) => b.state)).toEqual(['absent', 'absent', 'no', 'yes', 'absent', 'absent', 'absent', 'absent', 'absent']);
  });
  it('has nothing to settle before the close, before the result is final, or while the winner has no account', () => {
    expect(settlementOf(market(), reads(), CLOSE - 1).action).toBe('none');
    expect(settlementOf(market(), reads(), RESOLVED - 60)).toMatchObject({ action: 'none' });
    expect(settlementOf(market(), reads((i) => i !== WINNER), RESOLVED).action).toBe('none');
  });
  it('refuses an account Jupiter does not own, and one written before the market opened', () => {
    const forged = reads();
    forged[WINNER] = { ...forged[WINNER]!, owner: new PublicKey('11111111111111111111111111111111') };
    expect(settlementOf(market(), forged, RESOLVED).action).toBe('none');
    expect(settlementOf(market({ createdTs: BigInt(RESOLVED) }), reads(), RESOLVED + 1).action).toBe('none');
  });
});

describe('one position', () => {
  it('is open until the market closes, then waits', () => {
    expect(at(market(), position(2, 4), CLOSE - 1)).toMatchObject({ state: 'open', pays: null, landed: null, paid: 11_729_940n, deposit: 1_112_520 });
    expect(at(market(), position(2, 4), RESOLVED, reads(() => false))).toMatchObject({ state: 'waiting', pays: null, settleFirst: null });
  });
  it('collects in one transaction once the result is on chain and nobody has settled', () => {
    const first = { bucket: WINNER, result: real.brackets[WINNER]!.result };
    expect(at(market(), position(2, 4), RESOLVED)).toMatchObject({ state: 'won', landed: WINNER, pays: 30_000_000n, settleFirst: first });
    expect(at(market(), position(5, 7), RESOLVED)).toMatchObject({ state: 'lost', landed: WINNER, pays: 0n, settleFirst: first });
  });
  it("follows the market's own account once it has settled, at both edges of the range", () => {
    const m = market({ status: STATUS_SETTLED, winner: WINNER });
    for (const [lo, hi, state] of [[3, 3, 'won'], [0, 3, 'won'], [3, 8, 'won'], [0, 2, 'lost'], [4, 8, 'lost']] as const) expect(at(m, position(lo, hi), RESOLVED), `${lo}-${hi}`).toMatchObject({ state, settleFirst: null });
  });
  it('is refunded what it cost when the market is void, and is past saving when the account is gone', () => {
    expect(at(market({ status: STATUS_VOIDED }), position(2, 4), RESOLVED)).toMatchObject({ state: 'void', landed: null, pays: 11_729_940n });
    expect(at(null, position(2, 4), RESOLVED)).toMatchObject({ state: 'gone', pays: null });
  });
  it("is worth what the program's own sale would pay", () => {
    const probs = [10_000, 40_000, 200_000, 400_000, 250_000, 60_000, 30_000, 7_000, 3_000];
    const h = at(market(), position(2, 4), CLOSE - 1);
    expect(worthNow(DEFAULT_FEES, probs, h)).toBe(previewSell(DEFAULT_FEES, probs, 2, 4, 30_000_000n).amount);
    expect(worthNow(DEFAULT_FEES, probs, h)).toBeLessThan((30_000_000n * 850_000n) / 1_000_000n); // below fair: the fee
  });
});

describe('the portfolio', () => {
  const settled = market({ status: STATUS_SETTLED, winner: WINNER });
  const item = (held: Held, worth: bigint | null = null, closeTs: number | null = CLOSE) => ({ held, worth, closeTs });
  const open = (id: string, closeTs: number, worth: bigint | null, paid = 10_000_000n) => item({ ...at(market(), position(2, 4, 30_000_000n, paid), CLOSE - 1), id }, worth, closeTs);
  const items = [
    open('late', CLOSE + 500, 9_000_000n),
    item({ ...at(settled, position(0, 2), RESOLVED), id: 'lost' }),
    item({ ...at(settled, position(3, 3, 5_000_000n), RESOLVED), id: 'small win' }),
    item({ ...at(market(), position(2, 4), RESOLVED, reads(() => false)), id: 'waiting' }),
    open('soon', CLOSE + 100, null, 4_000_000n),
    item({ ...at(settled, position(2, 4), RESOLVED), id: 'big win' }),
    item({ ...at(market({ status: STATUS_VOIDED }), position(1, 1, 8_000_000n, 2_500_000n), RESOLVED), id: 'void' }),
    item({ ...at(null, position(7, 8), RESOLVED), id: 'gone' }, null, null),
  ];
  it('puts money to collect first, then what is open, waiting and finished', () => {
    const g = groupByNeed(items);
    expect(Object.entries(g).map(([k, v]) => [k, v.map((i) => i.held.id)])).toEqual([['collect', ['big win', 'small win', 'void']], ['open', ['soon', 'late']], ['waiting', ['waiting']], ['finished', ['lost', 'gone']]]);
    expect(Object.values(g).flat()).toHaveLength(items.length);
  });
  it('totals only what is true: payouts and refunds to collect, and open ranges that have a price', () => {
    expect(totalsOf(items)).toEqual({ ready: 37_500_000n, worth: 9_000_000n, worthPaid: 10_000_000n, priced: 1, unpriced: 1, deposits: 1_112_520 });
    expect(totalsOf([])).toEqual({ ready: 0n, worth: 0n, worthPaid: 0n, priced: 0, unpriced: 0, deposits: 0 });
  });
  it('asks for nothing it cannot have: a position whose market is gone is finished', () => {
    expect(needOf({ state: 'gone' })).toBe('finished');
  });
  it('splits a position without losing a share', () => {
    expect(partOf(70_054_109n, 50)).toBe(35_027_054n);
    expect(partOf(70_054_109n, 100)).toBe(70_054_109n);
    expect([partOf(99n, 0), partOf(99n, -5), partOf(99n, 400), partOf(99n, 33.4)]).toEqual([0n, 0n, 99n, 32n]);
  });
});

describe('a market this build does not list', () => {
  it('still says what it was, in its own account\'s words', () => {
    const u = marketFromChain('M', market());
    expect(u).toMatchObject({ title: 'How many times will Elon Musk post on X, Dec 5 – 7?', noun: 'posts', closeTs: CLOSE, market: 'M', probs: null });
    expect([rangeText(u.ladder, 2, 4), rangeText(u.ladder, 8, 8), u.labels[3]]).toEqual(['90–164', '240 or more', '115–139']);
  });
  it('reads an open first bracket, single values and money from edge to edge', () => {
    const min = -(2n ** 63n);
    const pce = marketFromChain('M', market({ title: 'Core PCE YoY - November 2026', unit: '%', decimals: 1, lower: [min, 31n, 32n, 33n] }));
    expect([rangeText(pce.ladder, 0, 1), rangeText(pce.ladder, 1, 2), rangeText(pce.ladder, 3, 3)]).toEqual(['3.1% or less', '3.1–3.2%', '3.3% or more']);
    const btc = marketFromChain('M', market({ title: 'Bitcoin price on December 12?', unit: 'USD', decimals: 0, lower: [min, 80_000n, 84_000n, 88_000n] }));
    expect([rangeText(btc.ladder, 0, 0), rangeText(btc.ladder, 1, 2)]).toEqual(['under $80K', '$80K–88K']);
  });
});
