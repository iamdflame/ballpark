// Framework-agnostic handlers for the price service's public API. Each takes the query string and returns
// { status, headers, body }; dev-server.ts adapts them to node:http, and any serverless adapter can do the same.
//   GET /api/markets[?scope=listed|catalogue&kind=&limit=&events=]  definitions + live curves (+ registry status);
//                                                            events= names catalogue ladders by id, in that order
//   GET /api/quote?market=<Market pubkey>                    a signed fair curve for that market
//   GET /api/health[?refresh=1]                              per market: last quote age, source freshness
//   POST /api/cosign {transaction: base64}                   the last look: the price signer's signature on a
//                                                            wallet-signed trade, or a refusal (cosign.ts)

import type { MarketDefinition } from '../catalogue.ts';
import { type FairCurve } from '../curve.ts';
import { mapLimit } from '../http.ts';
import { type PriceService, ServiceError } from './price-service.ts';
import type { ListedMarket } from './registry.ts';

export interface ApiResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

export interface CatalogueSnapshot {
  generatedAt: string;
  markets: MarketDefinition[];
}

export interface ApiDeps {
  service: PriceService;
  /** the latest catalogue (data/catalogue.json), or null */
  catalogue: () => CatalogueSnapshot | null;
  programId?: string | null;
  cluster?: string | null;
}

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' };
const json = (status: number, body: unknown, cache = 'no-store'): ApiResponse => ({ status, headers: { ...JSON_HEADERS, 'cache-control': cache }, body });

function curveView(curve: FairCurve | null | undefined, now: number) {
  if (!curve) return null;
  return {
    ok: curve.ok,
    reason: curve.reason ?? null,
    coverage: Number(curve.coverage.toFixed(3)),
    rawSum: Number(curve.rawSum.toFixed(4)),
    sourceFetchedAt: new Date(curve.sourceFetchedAt).toISOString(),
    sourceAgeMs: now - curve.sourceFetchedAt,
  };
}

function bucketsView(def: MarketDefinition | undefined, listed: ListedMarket | undefined, curve: FairCurve | null | undefined) {
  const order = listed ? listed.buckets.map((b) => b.marketId) : (def?.buckets ?? []).map((b) => b.marketId);
  const byId = new Map((def?.buckets ?? []).map((b) => [b.marketId, b]));
  return order.map((marketId, i) => {
    const d = byId.get(marketId);
    const c = curve?.buckets[i];
    return {
      label: d?.label ?? listed?.buckets[i]?.label ?? c?.label ?? marketId,
      lower: d ? d.lower : (listed?.buckets[i]?.lower ?? null),
      upper: d ? d.upper : (listed?.buckets[i]?.upper ?? null),
      marketId,
      resultAccount: listed?.buckets[i]?.resultAccount ?? d?.resultAccount ?? null,
      prob: curve?.ok && curve.probs ? curve.probs[i] : null,
      mid: c?.mid ?? null,
      bid: c?.bid ?? null,
      ask: c?.ask ?? null,
      priceSource: c?.source ?? null,
    };
  });
}

export function createApi(deps: ApiDeps) {
  const { service } = deps;
  const defsByEvent = () => new Map((deps.catalogue()?.markets ?? []).map((d) => [d.eventId, d]));

  async function markets(q: URLSearchParams): Promise<ApiResponse> {
    const scope = q.get('scope') ?? 'listed';
    const kind = q.get('kind');
    const limit = Math.max(1, Math.min(200, Number(q.get('limit') ?? 24) || 24));
    const now = Date.now();
    const defs = defsByEvent();
    if (scope === 'catalogue') {
      let list = deps.catalogue()?.markets ?? [];
      const events = (q.get('events') ?? '').split(',').map((e) => e.trim()).filter(Boolean).slice(0, 48);
      if (events.length) list = events.map((id) => defs.get(id)).filter((d): d is MarketDefinition => !!d);
      if (kind) list = list.filter((d) => d.kind === kind);
      list = list.slice(0, limit);
      const listedByEvent = new Map(service.listMarkets().map((m) => [m.eventId, m]));
      const out = await mapLimit(list, 6, async (d) => {
        let curve: FairCurve | null = null;
        try {
          curve = await service.curves.getDisplayCurve(d);
        } catch {
          curve = null;
        }
        const listed = listedByEvent.get(d.eventId);
        return {
          market: listed?.market ?? null,
          status: listed?.status ?? 'catalogue',
          eventId: d.eventId,
          title: d.title,
          kind: d.kind,
          unit: d.unit,
          decimals: d.decimals,
          ladderMode: d.ladderMode,
          closeTime: d.closeTime,
          closeTs: d.closeTs,
          volumeUsd: d.jupiterVolumeUsd,
          hashesComplete: d.hashesComplete,
          polymarketUrl: d.polymarketUrl,
          jupiterApiUrl: d.jupiterApiUrl,
          curve: curveView(curve, Date.now()), // after the fetch: the age is never negative
          buckets: bucketsView(d, undefined, curve),
        };
      });
      return json(200, { generatedAt: new Date(now).toISOString(), catalogueGeneratedAt: deps.catalogue()?.generatedAt ?? null, scope, signer: service.signerPublicKey, markets: out }, 'public, max-age=2');
    }
    const listed = service.listMarkets().filter((m) => !kind || (defs.get(m.eventId)?.kind ?? m.kind) === kind);
    const out = await mapLimit(listed, 6, async (m) => {
      const d = defs.get(m.eventId);
      let curve: FairCurve | null = null;
      try {
        curve = await service.curves.getDisplayCurve({ eventId: m.eventId, buckets: m.buckets });
      } catch {
        curve = service.lastCurve(m.market) ?? null;
      }
      return {
        market: m.market,
        id: m.id ?? null,
        status: m.status,
        eventId: m.eventId,
        title: d?.title ?? m.title ?? m.eventId,
        kind: d?.kind ?? m.kind ?? null,
        unit: d?.unit ?? m.unit ?? null,
        decimals: d?.decimals ?? m.decimals ?? null,
        ladderMode: d?.ladderMode ?? m.ladderMode ?? null,
        closeTs: m.closeTs,
        closeTime: new Date(m.closeTs * 1000).toISOString(),
        volumeUsd: d?.jupiterVolumeUsd ?? null,
        polymarketUrl: d?.polymarketUrl ?? m.polymarketUrl ?? null,
        jupiterApiUrl: d?.jupiterApiUrl ?? m.jupiterApiUrl ?? null,
        curve: curveView(curve, Date.now()), // after the fetch: the age is never negative
        buckets: bucketsView(d, m, curve),
      };
    });
    return json(200, { generatedAt: new Date(now).toISOString(), scope: 'listed', programId: deps.programId ?? null, cluster: deps.cluster ?? null, signer: service.signerPublicKey, markets: out }, 'public, max-age=2');
  }

  async function quote(q: URLSearchParams): Promise<ApiResponse> {
    const market = q.get('market');
    if (!market) return json(400, { error: 'MissingMarket', message: 'pass ?market=<Market account>' });
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(market)) return json(400, { error: 'BadMarket', message: 'market must be a base58 public key' });
    try {
      return json(200, await service.quote(market));
    } catch (e) {
      const err = e instanceof ServiceError ? e : new ServiceError(500, 'Internal', (e as Error).message);
      return json(err.status, { error: err.code, message: err.message });
    }
  }

  async function cosign(body: unknown): Promise<ApiResponse> {
    const tx = (body as { transaction?: unknown } | null)?.transaction;
    if (typeof tx !== 'string' || tx.length === 0 || tx.length > 2_000) return json(400, { error: 'BadTransaction', message: 'POST {"transaction": "<base64 of the wallet-signed transaction>"}' });
    try {
      return json(200, await service.cosign(tx));
    } catch (e) {
      const err = e instanceof ServiceError ? e : new ServiceError(500, 'Internal', (e as Error).message);
      return json(err.status, { error: err.code, message: err.message });
    }
  }

  async function health(q: URLSearchParams): Promise<ApiResponse> {
    if (q.get('refresh') === '1') await service.refreshAll();
    const h = service.health();
    // `ok` means every open market has a fresh price. One that pauses itself, because its source's prices stopped adding
    // up, is the service working; 503 is for when nothing can be priced.
    const open = h.markets.filter((m) => m.status !== 'closed');
    return json(!open.length || open.some((m) => m.status === 'ok') ? 200 : 503, h);
  }

  async function handle(method: string, rawUrl: string, body?: unknown): Promise<ApiResponse> {
    const url = new URL(rawUrl, 'http://localhost');
    const path = url.pathname.replace(/\/$/, '');
    if (method === 'OPTIONS') return { status: 204, headers: { ...JSON_HEADERS, 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type' }, body: null };
    if (path === '/api/cosign') return method === 'POST' ? cosign(body) : json(405, { error: 'MethodNotAllowed' });
    if (method !== 'GET') return json(405, { error: 'MethodNotAllowed' });
    switch (path) {
      case '/api/markets':
        return markets(url.searchParams);
      case '/api/quote':
        return quote(url.searchParams);
      case '/api/health':
        return health(url.searchParams);
      default:
        return json(404, { error: 'NotFound', routes: ['/api/markets', '/api/quote?market=', '/api/health', 'POST /api/cosign'] });
    }
  }

  return { markets, quote, health, cosign, handle };
}
