// Typed client for Jupiter Prediction (https://lite-api.jup.ag/prediction/v1) and its on-chain MarketResult accounts.
// The facts this relies on are in the program's published IDL (prediction_market 0.10.0); evidence/SETTLEMENT.md checks them.

import { type Connection, PublicKey } from '@solana/web3.js';
import { RateLimiter, requestJson } from './http.ts';

/** Jupiter Prediction on mainnet, whatever network this runs against. */
export const JUPITER_MAINNET_PROGRAM_ID = new PublicKey('3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp');
/**
 * Whose result accounts settle a market. Mainnet: Jupiter Prediction's own program. On Solana's test network Jupiter does
 * not exist, and NEXT_PUBLIC_RESULTS_PROGRAM names programs/results-relay, which holds copies of its results.
 */
export const JUPITER_PREDICTION_PROGRAM_ID = new PublicKey(process.env.NEXT_PUBLIC_RESULTS_PROGRAM || JUPITER_MAINNET_PROGRAM_ID);
/** sha256("account:MarketResult")[0..8] */
export const MARKET_RESULT_DISCRIMINATOR = Uint8Array.from(Buffer.from('e474c0ea7d36458e', 'hex'));
export const MARKET_RESULT_SEED = 'market_result';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const JUPUSD_MINT = 'JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD';
export const DEFAULT_JUPITER_BASE = 'https://lite-api.jup.ag/prediction/v1';
/** Smallest order Jupiter will build ($5, 6 decimals). */
export const MIN_ORDER_MICRO_USD = '5000000';

/** Prices are micro-USD per contract (850000 = $0.85); volume is micro-USD. */
export interface JupPricing {
  buyYesPriceUsd: number | null;
  sellYesPriceUsd: number | null;
  buyNoPriceUsd: number | null;
  sellNoPriceUsd: number | null;
  volume: number | null;
}

export interface JupMarket {
  marketId: string;
  eventId?: string;
  provider?: string;
  title: string;
  status: 'open' | 'closed' | 'cancelled' | string;
  result: 'yes' | 'no' | null | string;
  lifecycleStatus?: string;
  marketResultPubkey: string | null;
  openTime: number | null;
  closeTime: number | null;
  resolveAt: number | null;
  rulesPrimary?: string;
  pricing?: JupPricing;
  clobTokenIds?: string[];
  conditionId?: string;
  outcomes?: string[];
  isTeamMarket?: boolean;
  sportsMarketType?: string | null;
  sportsLine?: number | null;
}

export interface JupEventMetadata {
  title: string;
  slug?: string;
  subtitle?: string;
  closeTime?: string;
  imageUrl?: string;
  series?: string;
  eventId?: string;
}

export interface JupEvent {
  eventId: string;
  isActive: boolean;
  isLive: boolean;
  category: string;
  subcategory?: string;
  tags?: string[];
  metadata: JupEventMetadata;
  /** micro-USD, as a decimal string */
  volumeUsd: string;
  volume24hr?: string;
  beginAt?: string | null;
  closeCondition?: string;
  markets?: JupMarket[];
}

export interface JupPage<T> {
  data: T[];
  pagination?: { start: number; end: number; total?: number; hasNext: boolean };
}

export interface JupTrade {
  id: string;
  ownerPubkey: string;
  marketId: string;
  eventId: string;
  action: 'buy' | 'sell' | string;
  side: 'yes' | 'no' | string;
  amountUsd: string;
  priceUsd: string;
  timestamp: number;
  eventTitle?: string;
  marketTitle?: string;
}

export interface JupOrderbook {
  /** [priceCents, size] levels for YES bids (and NO), as returned. */
  yes: [number, number][];
  no: [number, number][];
  yes_dollars?: [string, number][];
  no_dollars?: [string, number][];
}

export interface UnsignedOrderBuild {
  marketId: string;
  marketIdHash: string;
  /** base64 of the UNSIGNED transaction Jupiter built. Never signed or sent by Ballpark. */
  transaction: string;
  owner: string;
  depositMint: string;
  /** The marketIdHash's ASCII bytes appear inside the transaction (the Jupiter instruction carries the id). */
  hashInTransaction: boolean;
}

export interface JupiterClientOptions {
  baseUrl?: string;
  /** Optional Jupiter portal key (x-api-key). Never logged. */
  apiKey?: string;
  /** Requests per second across this client (default 8: under the observed 100 per 10 s). */
  ratePerSec?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class JupiterClient {
  readonly baseUrl: string;
  readonly limiter: RateLimiter;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl?: typeof fetch;

  constructor(opts: JupiterClientOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? process.env.JUPITER_PREDICTION_API ?? DEFAULT_JUPITER_BASE).replace(/\/$/, '');
    this.apiKey = opts.apiKey ?? process.env.JUPITER_API_KEY ?? undefined;
    this.limiter = new RateLimiter(opts.ratePerSec ?? 8, 4);
    this.timeoutMs = opts.timeoutMs ?? 20_000;
    this.fetchImpl = opts.fetchImpl;
  }

  private async get<T>(path: string): Promise<T> {
    const r = await requestJson<T>(this.baseUrl + path, {
      limiter: this.limiter,
      timeoutMs: this.timeoutMs,
      headers: this.apiKey ? { 'x-api-key': this.apiKey } : undefined,
      fetchImpl: this.fetchImpl,
    });
    return r.data;
  }

  /** GET /events (start/end pagination, at most 100 per page). */
  listEvents(q: {
    start: number;
    end: number;
    includeMarkets?: boolean;
    category?: string;
    sortBy?: 'volume' | 'beginAt';
    sortDirection?: 'asc' | 'desc';
    filter?: 'new' | 'live' | 'trending' | 'upcoming';
    provider?: 'polymarket' | 'kalshi' | 'bisonfi';
  }): Promise<JupPage<JupEvent>> {
    const p = new URLSearchParams({ start: String(q.start), end: String(q.end), includeMarkets: String(q.includeMarkets ?? false) });
    if (q.category) p.set('category', q.category);
    if (q.sortBy) p.set('sortBy', q.sortBy);
    if (q.sortDirection) p.set('sortDirection', q.sortDirection);
    if (q.filter) p.set('filter', q.filter);
    if (q.provider) p.set('provider', q.provider);
    return this.get(`/events?${p}`);
  }

  /** Every event Jupiter lists (without markets), paging 100 at a time. */
  async listAllEvents(opts: { category?: string; maxPages?: number; onPage?: (n: number, total: number) => void } = {}): Promise<JupEvent[]> {
    const out: JupEvent[] = [];
    const seen = new Set<string>();
    for (let page = 0; page < (opts.maxPages ?? 500); page++) {
      const start = page * 100;
      const r = await this.listEvents({ start, end: start + 100, includeMarkets: false, category: opts.category });
      for (const e of r.data) {
        if (!seen.has(e.eventId)) {
          seen.add(e.eventId);
          out.push(e);
        }
      }
      opts.onPage?.(page + 1, out.length);
      if (!r.pagination?.hasNext || r.data.length === 0) break;
    }
    return out;
  }

  searchEvents(query: string, limit = 20): Promise<JupPage<JupEvent>> {
    return this.get(`/events/search?${new URLSearchParams({ query, limit: String(limit) })}`);
  }

  /** GET /events/{eventId}: the event with all its markets and live pricing. */
  async getEvent(eventId: string): Promise<JupEvent> {
    const r = await this.get<JupEvent | { data: JupEvent }>(`/events/${encodeURIComponent(eventId)}`);
    return 'data' in r && r.data ? r.data : (r as JupEvent);
  }

  async getMarket(marketId: string): Promise<JupMarket> {
    const r = await this.get<JupMarket | { data: JupMarket }>(`/markets/${encodeURIComponent(marketId)}`);
    return 'data' in r && r.data ? r.data : (r as JupMarket);
  }

  getOrderbook(marketId: string): Promise<JupOrderbook> {
    return this.get(`/orderbook/${encodeURIComponent(marketId)}`);
  }

  /** The latest fills across Jupiter (the endpoint returns the most recent 20). */
  async getTrades(): Promise<JupTrade[]> {
    const r = await this.get<JupPage<JupTrade>>(`/trades`);
    return r.data ?? [];
  }

  async getPositions(ownerPubkey: string): Promise<unknown[]> {
    const r = await this.get<JupPage<unknown>>(`/positions?${new URLSearchParams({ ownerPubkey })}`);
    return r.data ?? [];
  }

  /**
   * POST /orders: asks Jupiter to BUILD an unsigned $5 YES buy for `owner`, only to read `order.marketIdHash`.
   * The returned transaction is never signed and never sent. Jupiter refuses to build for an owner holding
   * less than $5 of `depositMint` ("Insufficient funds").
   */
  async buildUnsignedOrder(args: { marketId: string; owner: string; depositMint?: string }): Promise<UnsignedOrderBuild> {
    const depositMint = args.depositMint ?? USDC_MINT;
    const r = await requestJson<{ transaction?: string; order?: { marketId?: string; marketIdHash?: string } }>(this.baseUrl + '/orders', {
      method: 'POST',
      limiter: this.limiter,
      timeoutMs: this.timeoutMs,
      retries: 2,
      headers: this.apiKey ? { 'x-api-key': this.apiKey } : undefined,
      fetchImpl: this.fetchImpl,
      body: { ownerPubkey: args.owner, marketId: args.marketId, isYes: true, isBuy: true, depositAmount: MIN_ORDER_MICRO_USD, depositMint },
    });
    const hash = r.data.order?.marketIdHash;
    if (!hash || !/^[0-9a-f]{32}$/.test(hash)) throw new Error(`no valid marketIdHash in Jupiter's order build for ${args.marketId}`);
    if (r.data.order?.marketId && r.data.order.marketId !== args.marketId) throw new Error(`order build answered for ${r.data.order.marketId}, asked ${args.marketId}`);
    const tx = r.data.transaction ?? '';
    const hashInTransaction = tx ? Buffer.from(tx, 'base64').includes(Buffer.from(hash, 'ascii')) : false;
    return { marketId: args.marketId, marketIdHash: hash, transaction: tx, owner: args.owner, depositMint, hashInTransaction };
  }
}

/** PDA(["market_result", marketIdHash], Jupiter Prediction): where Jupiter writes this bracket's result. */
export function deriveMarketResultAddress(marketIdHash: string, program: PublicKey = JUPITER_PREDICTION_PROGRAM_ID): PublicKey {
  if (!/^[0-9a-f]{32}$/.test(marketIdHash)) throw new Error(`marketIdHash must be 32 lowercase hex chars, got "${marketIdHash}"`);
  return PublicKey.findProgramAddressSync([Buffer.from(MARKET_RESULT_SEED), Buffer.from(marketIdHash, 'ascii')], program)[0];
}

export const OUTCOME_NAMES = ['no', 'yes', 'split', 'refund'] as const;

export interface MarketResultAccount {
  marketId: string;
  /** 0 = No, 1 = Yes, 2 = Split (50/50), 3 = Refund */
  outcome: number;
  outcomeName: (typeof OUTCOME_NAMES)[number] | 'unknown';
  /** Unix seconds after which claims are permitted. */
  settlementTime: bigint;
  claimsEnabled: boolean;
  createdAt: bigint;
  bump: number;
}

/** Borsh-decode a MarketResult account (discriminator e474c0ea7d36458e). Trailing zero padding is allowed. */
export function parseMarketResult(data: Uint8Array): MarketResultAccount {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (buf.length < 8 + 4) throw new Error('MarketResult: too short');
  if (!buf.subarray(0, 8).equals(Buffer.from(MARKET_RESULT_DISCRIMINATOR))) throw new Error('MarketResult: wrong discriminator');
  let o = 8;
  const len = buf.readUInt32LE(o);
  o += 4;
  if (len > 64 || o + len + 1 + 8 + 1 + 8 + 1 > buf.length) throw new Error('MarketResult: bad market_id length');
  const marketId = buf.subarray(o, o + len).toString('ascii');
  o += len;
  const outcome = buf.readUInt8(o);
  o += 1;
  const settlementTime = buf.readBigInt64LE(o);
  o += 8;
  const cl = buf.readUInt8(o);
  o += 1;
  if (cl > 1) throw new Error('MarketResult: claims_enabled is not a bool');
  const createdAt = buf.readBigInt64LE(o);
  o += 8;
  const bump = buf.readUInt8(o);
  return {
    marketId,
    outcome,
    outcomeName: OUTCOME_NAMES[outcome] ?? 'unknown',
    settlementTime,
    claimsEnabled: cl === 1,
    createdAt,
    bump,
  };
}

export interface FetchedMarketResult {
  address: PublicKey;
  owner: PublicKey;
  result: MarketResultAccount;
  /** owner is Jupiter Prediction and the address re-derives from the stored market_id. */
  authentic: boolean;
}

/** Read a result account from chain; null when it does not exist yet. */
export async function fetchMarketResult(connection: Connection, address: PublicKey): Promise<FetchedMarketResult | null> {
  const info = await connection.getAccountInfo(address, 'confirmed');
  if (!info) return null;
  const result = parseMarketResult(info.data);
  let authentic = info.owner.equals(JUPITER_PREDICTION_PROGRAM_ID);
  try {
    authentic = authentic && deriveMarketResultAddress(result.marketId).equals(address);
  } catch {
    authentic = false;
  }
  return { address, owner: info.owner, result, authentic };
}

/** Human-readable mid in [0,1] for logging. */
export function microUsd(n: number | null | undefined): number | null {
  return typeof n === 'number' && Number.isFinite(n) ? n / 1e6 : null;
}
