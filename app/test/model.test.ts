import { readFileSync } from 'node:fs';
import { previewBuy } from '@ballpark/sdk/program/index';
import { DEFAULT_FEES } from '@ballpark/sdk/program/index';
import { describe, expect, it } from 'vitest';
import { artFor, artForPage, story } from '../src/ui/editorial.ts';
import { type ApiMarket, fieldMarket, likeliestRange, rangePrice, ticketFor, toUiMarket, withUniqueSlugs } from '../src/ui/model.ts';

const S = (title: string, unit: string | null = null) => story({ eventId: 'POLY-1', title, unit });

describe('the source question in our words', () => {
  it('turns weekly and daily series into a question a person asks', () => {
    expect(S('Elon Musk # tweets December 8 - December 15, 2026?', 'posts')).toMatchObject({ slug: 'elon-posts-dec-8-15', title: 'How many times will Elon Musk post on X, Dec 8 – 15?', short: 'Elon Musk posts, Dec 8–15', noun: 'posts' });
    expect(S('Elon Musk # tweets December 29 - January 5, 2027?').title).toBe('How many times will Elon Musk post on X, Dec 29 – Jan 5?');
    expect(S('"Avengers: Doomsday" Opening Weekend Box Office', 'USD')).toMatchObject({ slug: 'avengers-doomsday-opening', title: 'How much will Avengers: Doomsday make on its opening weekend?', noun: '' });
    expect(S('Bitcoin price on December 12?', 'USD')).toMatchObject({ slug: 'bitcoin-dec-12', title: 'What will Bitcoin cost on Dec 12?' });
    expect(S('Core PCE YoY - November 2026', '%').title).toBe('What will US core inflation (PCE) be for November, year on year?');
    expect(S('How many 5.5 or above earthquakes worldwide December 7 - December 13?').title).toBe('How many earthquakes of 5.5 or above will hit worldwide, Dec 7 – 13?');
  });
  it('keeps the source words when nothing matches', () => {
    expect(S('Sarawak State Election: GPS # of seats?')).toMatchObject({ title: 'Sarawak State Election: GPS # of seats?', slug: 'sarawak-state-election-gps-of-seats' });
  });
  it('gives every live ladder a title and an address', () => {
    const cat = JSON.parse(readFileSync(new URL('../../data/catalogue.json', import.meta.url), 'utf8')) as { markets: { eventId: string; title: string; unit: string }[] };
    const slugs = cat.markets.map((m) => story(m));
    expect(slugs.every((s) => s.title.length > 5 && /^[a-z0-9-]+$/.test(s.slug))).toBe(true);
  });
});

const probs = [50_000, 200_000, 400_000, 250_000, 100_000];
describe('prices in the browser are the program\'s', () => {
  it('spends at most the stake, and one more unit of shares would cost more', () => {
    for (const stake of [1_000_000n, 2_370_000n, 25_000_000n, 100_000_000n]) {
      for (const [i, j] of [[0, 0], [2, 2], [1, 3], [0, 3]] as const) {
        const t = ticketFor(probs, i, j, stake)!;
        expect(t.cost).toBeLessThanOrEqual(stake);
        expect(t.cost).toBe(previewBuy(DEFAULT_FEES, probs, i, j, t.shares).amount);
        expect(previewBuy(DEFAULT_FEES, probs, i, j, t.shares + 5n).amount).toBeGreaterThanOrEqual(stake);
      }
    }
  });
  it('refuses a range the pool does not sell, and a stake of nothing', () => {
    expect(ticketFor(probs, 0, 4, 25_000_000n)).toBeNull();
    expect(ticketFor(probs, 1, 1, 0n)).toBeNull();
    expect(rangePrice(probs, 0, 4).sold).toBe(false);
  });
  it('shows the price before size impact', () => {
    const p = rangePrice(probs, 1, 3); // 85% x (1 + 1% + 0.66%) = 86.411% by the program's integer fee of 166 bps
    expect(p.price).toBeCloseTo(0.864110, 6);
    expect(p.chance).toBeCloseTo(0.85, 9);
  });
  it('opens on the likeliest third of the crowd', () => {
    expect(likeliestRange(probs)).toEqual([2, 2]);
    expect(likeliestRange(probs, 0.6)).toEqual([2, 3]);
  });
});

describe('the API market as a screen sees it', () => {
  const api: ApiMarket = {
    market: null, status: 'catalogue', eventId: 'POLY-1460858', title: 'Core PCE YoY - November 2026', kind: 'macro', unit: '%', decimals: 1, ladderMode: 'points', closeTs: 1, volumeUsd: 8911, polymarketUrl: null,
    curve: { ok: true, reason: null, coverage: 1, rawSum: 1.01, sourceFetchedAt: '2026-12-07T19:25:06.912Z', sourceAgeMs: 1 },
    buckets: [[null, 31, 100_000], [31, 32, 500_000], [32, 33, 300_000], [33, null, 100_000]].map(([lower, upper, prob], k) => ({ label: `b${k}`, lower: lower!, upper: upper!, marketId: `M-${k}`, resultAccount: null, prob: prob!, mid: prob! / 1e6 })),
  };
  it('draws one-value brackets with their own text', () => {
    const u = toUiMarket(api);
    const f = fieldMarket(u, u.probs!);
    expect(f.points).toBe(true);
    expect([f.rangeText(1, 2), f.startText(0), f.endText(3), f.edgeText(3.1)]).toEqual(['3.1–3.2%', '3.0% or less', '3.3%+', '3.1%']);
    expect(f.buckets[0]).toMatchObject({ open: 'low', b: 3.1, p: 0.1 });
  });
  it('has no chances when one bracket has no price', () => {
    expect(toUiMarket({ ...api, buckets: api.buckets.map((b, k) => (k === 1 ? { ...b, prob: null } : b)) }).probs).toBeNull();
  });
  it('never gives two markets one address', () => {
    const u = toUiMarket(api);
    expect(withUniqueSlugs([u, { ...u, eventId: 'POLY-77' }]).map((m) => m.slug)).toEqual(['core-pce-yearly-nov', 'core-pce-yearly-nov-77']);
  });
});

describe('pictures', () => {
  it('never repeats one on a page, and keeps each market its own when it has one', () => {
    // null is the scoreboard, which spells the question's own number
    const p = artForPage(['posts', 'bitcoin', 'boxoffice', 'prices', 'stands', 'boxoffice'], [artFor('posts').src]).map((a) => a?.src ?? null);
    expect(p).toEqual([null, null, artFor('boxoffice').src, null, artFor('stands').src, null]);
  });
});
