import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { checkLadder, classifyKind, verifySource } from '../src/catalogue.ts';
import { bucketMid, computeFairCurve, CurveService, normalizePpm } from '../src/curve.ts';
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
    expect(Math.abs(c.probs![i]! - (1 + (0.3015 / 1.0165) * 999_982))).toBeLessThanOrEqual(1);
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
