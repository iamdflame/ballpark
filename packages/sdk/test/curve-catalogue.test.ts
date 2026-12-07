import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { checkLadder, classifyKind, verifySource } from '../src/catalogue.ts';
import { bookRoom, bucketMid, computeFairCurve, CurveService, fitToBooks, normalizePpm } from '../src/curve.ts';
import { deriveMarketResultAddress, type JupEvent, type JupiterClient, parseMarketResult } from '../src/jupiter.ts';

const load = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8')) as JupEvent;
const open = load('event_POLY-1471365_open.json'); // saved 2026-12-07, 18 open + 12 resolved-NO brackets
const resolved = load('event_POLY-831375_resolved.json');
const ctx = { now: Date.parse('2026-12-07T05:40:00Z'), maxDays: 21, minLeadSec: 600, minBuckets: 6, maxBuckets: 64 };

describe('normalizePpm', () => {
  it('sums to exactly 1_000_000 with a 1 ppm floor', () => {
    for (const w of [[0.302, 0.235, 0.2, 0.111, 0.06, 0, 0, 0.0005], [1, 1, 1], Array(64).fill(0.01), [1e-9, 0.5, 0.5]]) {
      const p = normalizePpm(w);
      expect(p.reduce((a, b) => a + b, 0)).toBe(1_000_000);
      expect(Math.min(...p)).toBeGreaterThanOrEqual(1);
      p.forEach((x, i) => expect(Math.abs(x - (w[i]! / w.reduce((a, b) => a + b, 0)) * 1e6)).toBeLessThanOrEqual(1 + 64));
    }
  });
  it('refuses empty or zero weights', () => {
    expect(() => normalizePpm([0, 0])).toThrow();
    expect(() => normalizePpm([-1, 2])).toThrow();
  });
});

describe('bucketMid (SPEC: both sides -> mid, else the one present, else last known)', () => {
  const m = (buy: number | null, sell: number | null, status = 'open', result: string | null = null) =>
    ({ status, result, pricing: { buyYesPriceUsd: buy, sellYesPriceUsd: sell, buyNoPriceUsd: null, sellNoPriceUsd: null, volume: 0 } }) as const;
  it('mid of bid and ask', () => expect(bucketMid(m(307_000, 303_000)).mid).toBeCloseTo(0.305, 9));
  it('a 0 bid is no bid: the ask alone', () => expect(bucketMid(m(1_000, 0))).toMatchObject({ mid: 0.001, source: 'ask', live: true }));
  it('nothing quoted: last known, not live', () => expect(bucketMid(m(null, null), 0.04)).toMatchObject({ mid: 0.04, source: 'last-known', live: false }));
  it('resolved NO is a certain 0', () => expect(bucketMid(m(0, 0, 'closed', 'no'))).toMatchObject({ mid: 0, source: 'resolved', live: true }));
});

describe('catalogue on a saved live event (Elon Musk # tweets Dec 1-8)', () => {
  const v = checkLadder(open, ctx);
  it('is accepted, sorted, and drops the 12 brackets already resolved NO below the count', () => {
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    const d = v.def;
    expect(d.kind).toBe('posts');
    expect(d.unit).toBe('posts');
    expect(d.buckets.length).toBe(18);
    expect(d.buckets[0]).toMatchObject({ label: '240-259', lower: 240, upper: 260 });
    expect(d.buckets.at(-1)).toMatchObject({ label: '580+', lower: 580, upper: null });
    expect(d.droppedResolved.below).toHaveLength(12);
    for (let i = 1; i < d.buckets.length; i++) expect(d.buckets[i]!.lower).toBe(d.buckets[i - 1]!.upper);
    expect(d.closeTs).toBe(1796749200);
  });
  it('needs the source to say the brackets are mutually exclusive', () => {
    if (!v.ok) throw new Error('expected ok');
    const gamma = { id: '1471365', title: '', slug: '', negRisk: true, markets: open.markets!.map((m) => ({ id: m.marketId, conditionId: m.conditionId! })) };
    expect(verifySource(open, v.def, gamma).ok).toBe(true);
    expect(verifySource(open, v.def, { ...gamma, negRisk: false })).toMatchObject({ ok: false, rejection: { reason: 'not-mutually-exclusive' } });
    expect(verifySource(open, v.def, { ...gamma, markets: [...gamma.markets, { id: 'x', conditionId: '0xmissing' }] })).toMatchObject({ ok: false, rejection: { reason: 'jupiter-missing-brackets' } });
    expect(verifySource(open, v.def, null)).toMatchObject({ ok: false, rejection: { reason: 'source-unverified' } });
  });
  it('the fair curve sums to 1_000_000 and follows the order of the definition', () => {
    if (!v.ok) throw new Error('expected ok');
    const c = computeFairCurve(v.def, open, { now: ctx.now });
    expect(c.ok).toBe(true);
    expect(c.probs!.reduce((a, b) => a + b, 0)).toBe(1_000_000);
    const i = v.def.buckets.findIndex((b) => b.label === '340-359');
    // saved snapshot: 340-359 at 302000/301000 => mid 0.3015. Raw sum of the 18 mids, by hand: 12 two-sided mids
    // (0.3015 .2250 .1995 .1120 .0595 .0550 .0295 .0145 .0065 .0035 .0025 .0015) = 1.0105, plus 6 ask-only tails at 0.001.
    expect(c.buckets[i]!.mid).toBeCloseTo(0.3015, 6);
    expect(c.rawSum).toBeCloseTo(1.0165, 9);
    // The fit moves each bracket inside its own book: 340-359 stays between its bid and ask, where a plain rescale
    // would have put it at 0.2966, below its own bid.
    expect(c.probs![i]!).toBeGreaterThanOrEqual(301_000);
    expect(c.probs![i]!).toBeLessThanOrEqual(302_000);
    for (const b of c.buckets) {
      if (b.source !== 'both') continue;
      expect(b.ppm!).toBeGreaterThanOrEqual(Math.floor(b.bid! * 1e6) - 1);
      expect(b.ppm!).toBeLessThanOrEqual(Math.ceil(b.ask! * 1e6) + 1);
    }
  });
  it('a resolved event is refused (already-resolved) and its curve too', () => {
    expect(checkLadder(resolved, { ...ctx, now: Date.parse('2026-08-10T00:00:00Z') })).toMatchObject({ ok: false, rejection: { reason: 'already-resolved' } });
    const c = computeFairCurve({ eventId: resolved.eventId, buckets: resolved.markets!.map((m) => ({ marketId: m.marketId })) }, resolved);
    expect(c.ok).toBe(false);
    expect(c.reason).toMatch(/resolved/);
  });
  it('refuses a curve with fewer than 80 % live prices or a raw sum outside 0.85..1.15', () => {
    if (!v.ok) throw new Error('expected ok');
    const thin = structuredClone(open);
    let k = 0;
    for (const m of thin.markets!) if (m.status === 'open' && k++ < 4) m.pricing = { buyYesPriceUsd: null, sellYesPriceUsd: null, buyNoPriceUsd: null, sellNoPriceUsd: null, volume: 0 };
    expect(computeFairCurve(v.def, thin)).toMatchObject({ ok: false });
    const rich = structuredClone(open);
    for (const m of rich.markets!) if (m.pricing && m.status === 'open') m.pricing.buyYesPriceUsd! *= 1.3, (m.pricing.sellYesPriceUsd! *= 1.3);
    expect(computeFairCurve(v.def, rich).reason).toMatch(/raw sum/);
  });
});

describe('CurveService cache', () => {
  it('quotes use a source at most 2 s old (from when it arrived); display serves up to 30 s and refreshes behind', async () => {
    const v = checkLadder(open, ctx);
    if (!v.ok) throw new Error('expected ok');
    let calls = 0;
    const jupiter = { getEvent: async () => (calls++, structuredClone(open)) } as unknown as JupiterClient;
    const cs = new CurveService({ jupiter });
    vi.useFakeTimers({ toFake: ['Date'] }); // only the clock: setImmediate below must stay real
    const settle = () => new Promise((r) => setImmediate(r)); // let a background refresh finish
    try {
      vi.setSystemTime(1_000_000);
      await Promise.all([cs.getCurve(v.def), cs.getCurve(v.def)]);
      expect(calls).toBe(1); // concurrent requests share one fetch
      vi.setSystemTime(1_001_900);
      await cs.getCurve(v.def);
      expect(calls).toBe(1);
      vi.setSystemTime(1_002_000);
      expect((await cs.getCurve(v.def)).sourceFetchedAt).toBe(1_002_000);
      expect(calls).toBe(2);
      vi.setSystemTime(1_020_000); // 18 s later: display answers at once from the old source and refreshes behind
      expect((await cs.getDisplayCurve(v.def)).sourceFetchedAt).toBe(1_002_000);
      expect(calls).toBe(3);
      await settle();
      vi.setSystemTime(1_021_000);
      expect((await cs.getDisplayCurve(v.def)).sourceFetchedAt).toBe(1_020_000); // the refreshed source, no new fetch
      expect(calls).toBe(3);
      vi.setSystemTime(1_100_000); // older than 30 s: display waits for a fresh source too
      expect((await cs.getDisplayCurve(v.def)).sourceFetchedAt).toBe(1_100_000);
      expect(calls).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('kinds', () => {
  it('classifies real titles', () => {
    expect(classifyKind({ title: 'Elon Musk # tweets December 1 - December 8, 2026?', category: 'culture', tags: ['tweets-markets'] })).toBe('posts');
    expect(classifyKind({ title: '"Avengers: Doomsday" Opening Weekend Box Office', category: 'culture' })).toBe('box_office');
    expect(classifyKind({ title: '"Godzilla Minus Zero" total domestic gross by December 15?', category: 'culture' })).toBe('box_office');
    expect(classifyKind({ title: 'Micron Q1 adjusted gross margin?', category: 'tech' })).toBe('other');
    expect(classifyKind({ title: 'Anthropic IPO Closing Market Cap', category: 'finance' })).toBe('market_cap');
    expect(classifyKind({ title: 'Bitcoin price on December 7?', category: 'crypto' })).toBe('crypto_price');
    expect(classifyKind({ title: 'November Inflation US - Annual', category: 'economics' })).toBe('macro');
    expect(classifyKind({ title: 'Highest temperature in Chengdu on December 7?', category: 'climate & science' })).toBe('weather');
    expect(classifyKind({ title: 'Sarawak State Election: GPS # of seats?', category: 'politics' })).toBe('other');
  });
});

describe('Jupiter result accounts', () => {
  it('derives the known YES account of POLY-831375 240-259', () => {
    expect(deriveMarketResultAddress('66beab3350176312e9b136367da6fbf0').toBase58()).toBe('GmM6ontD2wET7i5BehRbEHpDVoZBX7i78haN9nV84yt5');
    expect(deriveMarketResultAddress('5baa482112dc22fe0e757cdadfb6c521').toBase58()).toBe('2vJuEW8SH4wuo3PJAQtoUfQZcyL3XhmDMHXmbyPPoLfs');
    expect(() => deriveMarketResultAddress('POLY-3506020')).toThrow();
  });
  it('parses the real account data (fetched from mainnet 2026-12-07, owner 3ZZuTbw…)', () => {
    const yes = parseMarketResult(Buffer.from('5HTA6n02RY4gAAAANjZiZWFiMzM1MDE3NjMxMmU5YjEzNjM2N2RhNmZiZjABb5OIagAAAAABbpOIagAAAAD/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', 'base64'));
    expect(yes).toMatchObject({ marketId: '66beab3350176312e9b136367da6fbf0', outcome: 1, outcomeName: 'yes', claimsEnabled: true, bump: 255 });
    expect(new Date(Number(yes.settlementTime) * 1000).toISOString().slice(0, 10)).toBe('2026-08-21');
    const no = parseMarketResult(Buffer.from('5HTA6n02RY4gAAAANWJhYTQ4MjExMmRjMjJmZTBlNzU3Y2RhZGZiNmM1MjEAbZOIagAAAAABbJOIagAAAAD/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', 'base64'));
    expect(no).toMatchObject({ marketId: '5baa482112dc22fe0e757cdadfb6c521', outcome: 0, outcomeName: 'no' });
    expect(() => parseMarketResult(Buffer.alloc(95))).toThrow(/discriminator/);
  });
});

describe('last-known mids expire after 60 s (SECURITY-READ.md L4)', () => {
  // Three brackets; the middle one loses its book after the first read.
  const ev = (mid: [number | null, number | null]) =>
    ({
      eventId: 'POLY-L4',
      markets: [
        { marketId: 'a', title: 'a', status: 'open', result: null, pricing: { buyYesPriceUsd: 310_000, sellYesPriceUsd: 290_000 } },
        { marketId: 'b', title: 'b', status: 'open', result: null, pricing: { buyYesPriceUsd: mid[0], sellYesPriceUsd: mid[1] } },
        { marketId: 'c', title: 'c', status: 'open', result: null, pricing: { buyYesPriceUsd: 310_000, sellYesPriceUsd: 290_000 } },
        { marketId: 'd', title: 'd', status: 'open', result: null, pricing: { buyYesPriceUsd: 90_000, sellYesPriceUsd: 70_000 } },
        { marketId: 'e', title: 'e', status: 'open', result: null, pricing: { buyYesPriceUsd: 10_000, sellYesPriceUsd: 10_000 } },
      ],
    }) as unknown as JupEvent;
  const def = { eventId: 'POLY-L4', buckets: ['a', 'b', 'c', 'd', 'e'].map((marketId) => ({ marketId })) };
  const t0 = Date.parse('2026-12-07T09:00:00Z');
  it('stands in for a missing quote for up to 60 s, then stops counting', () => {
    const known = new Map();
    expect(computeFairCurve(def, ev([300_000, 280_000]), { sourceFetchedAt: t0, lastKnown: known }).buckets[1]).toMatchObject({ source: 'both', live: true });
    const at30 = computeFairCurve(def, ev([null, null]), { sourceFetchedAt: t0 + 30_000, lastKnown: known });
    expect(at30.buckets[1]).toMatchObject({ source: 'last-known', live: false });
    expect(at30.buckets[1]!.mid).toBeCloseTo(0.29, 12);
    const at61 = computeFairCurve(def, ev([null, null]), { sourceFetchedAt: t0 + 61_000, lastKnown: known });
    expect(at61.buckets[1]).toMatchObject({ source: 'none', mid: null, live: false });
    // 4 of 5 brackets live is still 80 % coverage, but the curve no longer leans on a 61-second-old price
    expect(at61.ok).toBe(false);
    expect(at61.reason).toMatch(/no price for bracket "b"/);
  });

  it('a bracket with no price is unknown, not impossible: the market is not quoted', () => {
    // e's 1-cent book disappears. Its mass is small enough that the raw sum stays inside the band, so before this rule
    // the curve went out with e at the 1 ppm floor, and the pool would have sold e at the minimum price.
    const gone = ev([300_000, 280_000]);
    (gone.markets![4] as { pricing: unknown }).pricing = { buyYesPriceUsd: null, sellYesPriceUsd: null };
    const c = computeFairCurve(def, gone, { sourceFetchedAt: t0 });
    expect(c.rawSum).toBeGreaterThan(0.85);
    expect(c.ok).toBe(false);
    expect(c.reason).toMatch(/no price for bracket "e"/);
    // a bracket resolved NO is known: it counts as 0 and the rest is quoted
    (gone.markets![4] as { status: string; result: string | null }).status = 'closed';
    (gone.markets![4] as { status: string; result: string | null }).result = 'no';
    const known = computeFairCurve(def, gone, { sourceFetchedAt: t0 });
    expect(known.ok).toBe(true);
    expect(known.probs![4]).toBe(1);
  });
});

describe('fitToBooks: the curve sums to 1 by moving each bracket inside its own book', () => {
  const two = (bid: number, ask: number) => ({ mid: (bid + ask) / 2, bid, ask, source: 'both' as const });
  const askOnly = (ask: number) => ({ mid: ask, bid: null, ask, source: 'ask' as const });
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

  it('a liquid bracket stays inside its spread when the ladder sums short (like the deportations market)', () => {
    // 0.949 raw: the 0.62 bracket has a 2-cent book; the thin tails have wide ones.
    const ladder = [two(0.61, 0.63), two(0.15, 0.21), two(0.05, 0.11), two(0.02, 0.08), askOnly(0.019)];
    const raw = sum(ladder.map((b) => b.mid));
    expect(raw).toBeCloseTo(0.949, 9);
    const fit = fitToBooks(ladder);
    expect(sum(fit)).toBeCloseTo(1, 12);
    expect(fit[0]!).toBeGreaterThanOrEqual(0.61);
    expect(fit[0]!).toBeLessThanOrEqual(0.63);
    // a plain rescale would have shown 0.653, three points above the crowd's own price
    expect(0.62 / raw).toBeGreaterThan(0.65);
    ladder.forEach((b, i) => b.source === 'both' && expect(fit[i]!).toBeLessThanOrEqual(b.ask + 1e-12));
  });

  it('a ladder that sums long takes the excess from the widest books and the ask-only tails first', () => {
    const ladder = [two(0.5, 0.52), two(0.3, 0.36), askOnly(0.12), askOnly(0.08)];
    const fit = fitToBooks(ladder);
    expect(sum(fit)).toBeCloseTo(1, 12);
    expect(fit[0]!).toBeGreaterThanOrEqual(0.5);
    expect(fit[1]!).toBeGreaterThanOrEqual(0.3);
    expect(fit[2]! + fit[3]!).toBeLessThan(0.2);
  });

  it('what the books cannot explain is shared in proportion, and nothing goes negative', () => {
    const tight = [two(0.5, 0.5), two(0.3, 0.3), two(0.1, 0.1)]; // no room at all, sums to 0.9
    const fit = fitToBooks(tight);
    expect(sum(fit)).toBeCloseTo(1, 12);
    expect(fit[0]! / fit[1]!).toBeCloseTo(0.5 / 0.3, 9);
    const long = fitToBooks([askOnly(0.9), two(0.6, 0.6)]);
    expect(long.every((x) => x >= 0)).toBe(true);
    expect(sum(long)).toBeCloseTo(1, 12);
  });

  it('a bracket resolved NO stays at 0, and each source gets the room its book allows', () => {
    const fit = fitToBooks([{ mid: 0, bid: null, ask: null, source: 'resolved' }, two(0.4, 0.5), two(0.4, 0.5)]);
    expect(fit[0]).toBe(0);
    expect(bookRoom(two(0.4, 0.5))).toEqual({ up: expect.closeTo(0.05, 12), down: expect.closeTo(0.05, 12) });
    expect(bookRoom(askOnly(0.03))).toEqual({ up: 0, down: 0.03 });
    expect(bookRoom({ mid: 0.2, bid: 0.2, ask: null, source: 'bid' })).toEqual({ up: 0.2, down: 0 });
    expect(bookRoom({ mid: 0.2, bid: null, ask: null, source: 'last-known' })).toEqual({ up: 0.1, down: 0.1 });
  });
});
