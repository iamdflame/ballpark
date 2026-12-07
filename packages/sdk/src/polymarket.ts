// Polymarket, the source Jupiter Prediction mirrors: gamma (event metadata, negRisk) and the CLOB order books.
// Used to verify that a ladder's brackets are mutually exclusive (negRisk) and complete on Jupiter, and to check our
// fair curve against the source's own prices.

import { RateLimiter, requestJson } from './http.ts';

export interface GammaMarket {
  id: string;
  conditionId: string;
  groupItemTitle?: string;
  groupItemThreshold?: string;
  clobTokenIds?: string | string[];
  active?: boolean;
  closed?: boolean;
  archived?: boolean;
  outcomePrices?: string | string[];
}

export interface GammaEvent {
  id: string;
  title: string;
  slug: string;
  negRisk?: boolean;
  enableNegRisk?: boolean;
  negRiskAugmented?: boolean;
  closed?: boolean;
  active?: boolean;
  markets: GammaMarket[];
}

export interface ClobLevel {
  price: string;
  size: string;
}

export interface ClobBook {
  market: string;
  asset_id: string;
  timestamp: string;
  bids: ClobLevel[];
  asks: ClobLevel[];
  tick_size?: string;
  neg_risk?: boolean;
  last_trade_price?: string;
}

export interface BookTop {
  tokenId: string;
  bestBid: number | null;
  bestAsk: number | null;
  /** (bid + ask) / 2 when both sides exist, else the side that exists. */
  mid: number | null;
  spread: number | null;
  lastTrade: number | null;
  /** server timestamp of the book (ms) */
  bookTs: number | null;
  fetchedAt: number;
}

export class PolymarketClient {
  readonly gammaBase: string;
  readonly clobBase: string;
  private readonly gammaLimiter = new RateLimiter(5, 5);
  private readonly clobLimiter = new RateLimiter(20, 20);
  constructor(opts: { gammaBase?: string; clobBase?: string } = {}) {
    this.gammaBase = (opts.gammaBase ?? 'https://gamma-api.polymarket.com').replace(/\/$/, '');
    this.clobBase = (opts.clobBase ?? 'https://clob.polymarket.com').replace(/\/$/, '');
  }

  /** gamma /events/{id}; `id` may be "POLY-1471365" or "1471365". */
  async getEvent(id: string): Promise<GammaEvent> {
    const numeric = id.replace(/^POLY-/, '');
    if (!/^\d+$/.test(numeric)) throw new Error(`not a Polymarket event id: ${id}`);
    return (await requestJson<GammaEvent>(`${this.gammaBase}/events/${numeric}`, { limiter: this.gammaLimiter })).data;
  }

  async getBook(tokenId: string): Promise<ClobBook> {
    return (await requestJson<ClobBook>(`${this.clobBase}/book?token_id=${encodeURIComponent(tokenId)}`, { limiter: this.clobLimiter })).data;
  }

  async getBookTop(tokenId: string): Promise<BookTop> {
    const b = await this.getBook(tokenId);
    return bookTop(tokenId, b);
  }
}

export function bookTop(tokenId: string, b: ClobBook): BookTop {
  const bids = (b.bids ?? []).map((l) => Number(l.price)).filter((x) => Number.isFinite(x) && x > 0);
  const asks = (b.asks ?? []).map((l) => Number(l.price)).filter((x) => Number.isFinite(x) && x > 0);
  const bestBid = bids.length ? Math.max(...bids) : null;
  const bestAsk = asks.length ? Math.min(...asks) : null;
  const mid = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : (bestAsk ?? bestBid);
  return {
    tokenId,
    bestBid,
    bestAsk,
    mid,
    spread: bestBid !== null && bestAsk !== null ? bestAsk - bestBid : null,
    lastTrade: b.last_trade_price ? Number(b.last_trade_price) : null,
    bookTs: b.timestamp ? Number(b.timestamp) : null,
    fetchedAt: Date.now(),
  };
}

export function gammaTokenIds(m: GammaMarket): string[] {
  if (Array.isArray(m.clobTokenIds)) return m.clobTokenIds;
  if (typeof m.clobTokenIds === 'string') {
    try {
      return JSON.parse(m.clobTokenIds);
    } catch {
      return [];
    }
  }
  return [];
}
