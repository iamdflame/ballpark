import { describe, expect, it } from 'vitest';
import type { MarketDefinition } from '../src/catalogue.ts';
import { createApi } from '../src/server/handlers.ts';
import type { PriceService } from '../src/server/price-service.ts';
import { listedFromDefinition } from '../src/server/registry.ts';

const def = (eventId: string): MarketDefinition => ({
  eventId, title: `Question ${eventId}`, chainTitle: `Question ${eventId}`, kind: 'posts', unit: 'posts', decimals: 0, closeTime: '2026-12-15T17:00:00.000Z', closeTs: 1_797_354_000,
  buckets: [[null, 20], [20, 40], [40, null]].map(([lower, upper], k) => ({ label: `b${k}`, lower: lower ?? null, upper: upper ?? null, marketId: `POLY-9${k}`, marketIdHash: null, resultAccount: null, status: 'open' as const, clobTokenId: null })),
  source: 'jupiter', category: 'x', ladderMode: 'ranges-discrete', step: null, jupiterVolumeUsd: 5, jupiterVolume24hUsd: 1, hashesComplete: true, droppedResolved: { below: [], above: [] },
  discoveryPrices: { rawSum: 1, coverage: 1 }, warnings: [], polymarketUrl: 'https://polymarket.com/event/x', jupiterApiUrl: 'https://lite-api.jup.ag/x', discoveredAt: '2026-12-07T00:00:00Z',
});

function api(catalogue: MarketDefinition[], listed = [listedFromDefinition(def('POLY-1'), 'Market1111')]) {
  const service = {
    signerPublicKey: 'S', listMarkets: () => listed, lastCurve: () => null,
    curves: { getDisplayCurve: async () => { throw new Error('the source has closed'); } },
  } as unknown as PriceService;
  return createApi({ service, catalogue: () => ({ generatedAt: 'now', markets: catalogue }) });
}
type Body = { markets: { eventId: string; title: string; unit: string | null; decimals: number | null; ladderMode: string | null; buckets: { label: string; lower: number | null; upper: number | null }[] }[] };

describe('GET /api/markets', () => {
  it('a market that has left the live catalogue still says what it is', async () => {
    const r = (await api([]).markets(new URLSearchParams({ scope: 'listed' }))).body as Body;
    expect(r.markets[0]).toMatchObject({ eventId: 'POLY-1', title: 'Question POLY-1', unit: 'posts', decimals: 0, ladderMode: 'ranges-discrete' });
    expect(r.markets[0]!.buckets.map((b) => [b.lower, b.upper])).toEqual([[null, 20], [20, 40], [40, null]]);
  });
  it('serves the ladders asked for by id, in that order, and ignores ids it does not know', async () => {
    const r = (await api([def('POLY-1'), def('POLY-2'), def('POLY-3')]).markets(new URLSearchParams({ scope: 'catalogue', events: 'POLY-3, POLY-9,POLY-1' }))).body as Body;
    expect(r.markets.map((m) => m.eventId)).toEqual(['POLY-3', 'POLY-1']);
  });
});
