// Signs fair curves for listed markets. Never signs for a market it cannot map bucket-for-bucket to Jupiter brackets,
// never signs a curve the sanity rules refuse, and stops quoting 600 s before the source closes.

import { type CurveService, type FairCurve } from '../curve.ts';
import { type QuoteSigner, type SignedQuote, signQuote } from '../quote.ts';
import { type ListedMarket, validateListedMarket } from './registry.ts';

export const STOP_BEFORE_CLOSE_SEC = 600;
/** A quote older than this is "stale" in /api/health (T12 asks for < 60 s). */
export const HEALTHY_QUOTE_AGE_SEC = 60;

export class ServiceError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.name = 'ServiceError';
  }
}

export interface QuoteResult extends SignedQuote {
  eventId: string;
  closeTs: number;
  labels: string[];
  curve: { coverage: number; rawSum: number; sourceFetchedAt: string; sourceAgeMs: number };
}

/** Optional on-chain cross-check of a listed market (account exists, bucket count and result accounts match). */
export interface ChainVerifier {
  verify(m: ListedMarket): Promise<{ ok: boolean; reason?: string }>;
}

interface MarketState {
  lastQuote?: QuoteResult;
  lastQuoteAt?: number;
  lastError?: { at: number; code: string; message: string };
  lastCurve?: FairCurve;
}

export interface PriceServiceOptions {
  markets: ListedMarket[];
  curves: CurveService;
  signer: QuoteSigner | null;
  chain?: ChainVerifier;
  /** serve status "planned" entries (local dev); off by default */
  allowPlanned?: boolean;
  stopBeforeCloseSec?: number;
  now?: () => number;
}

export class PriceService {
  readonly curves: CurveService;
  private readonly signer: QuoteSigner | null;
  private readonly chain?: ChainVerifier;
  private readonly stopBeforeCloseSec: number;
  private readonly now: () => number;
  private readonly byKey = new Map<string, ListedMarket>();
  private readonly state = new Map<string, MarketState>();
  readonly invalid: { market: string; errors: string[] }[] = [];

  constructor(opts: PriceServiceOptions) {
    this.curves = opts.curves;
    this.signer = opts.signer;
    this.chain = opts.chain;
    this.stopBeforeCloseSec = opts.stopBeforeCloseSec ?? STOP_BEFORE_CLOSE_SEC;
    this.now = opts.now ?? Date.now;
    for (const m of opts.markets) {
      if (m.status === 'planned' && !opts.allowPlanned) continue;
      const errors = validateListedMarket(m);
      if (errors.length) {
        this.invalid.push({ market: m.market, errors });
        continue;
      }
      this.byKey.set(m.market, m);
    }
  }

  get signerPublicKey(): string | null {
    return this.signer ? this.signer.publicKey.toBase58() : null;
  }

  listMarkets(): ListedMarket[] {
    return [...this.byKey.values()];
  }

  getListed(market: string): ListedMarket | undefined {
    return this.byKey.get(market);
  }

  lastCurve(market: string): FairCurve | undefined {
    return this.state.get(market)?.lastCurve;
  }

  private st(market: string): MarketState {
    let s = this.state.get(market);
    if (!s) this.state.set(market, (s = {}));
    return s;
  }

  /** Sign a fresh quote for `market` (base58 Market account). Throws ServiceError with an HTTP status. */
  async quote(market: string): Promise<QuoteResult> {
    const m = this.byKey.get(market);
    if (!m) throw new ServiceError(404, 'UnknownMarket', `no listed market ${market}`);
    const s = this.st(market);
    try {
      if (!this.signer) throw new ServiceError(503, 'NoSigner', 'price signer not configured');
      const nowSec = Math.floor(this.now() / 1000);
      if (nowSec >= m.closeTs - this.stopBeforeCloseSec) throw new ServiceError(409, 'MarketClosing', `quotes stop ${this.stopBeforeCloseSec}s before close (${new Date(m.closeTs * 1000).toISOString()})`);
      if (this.chain) {
        const v = await this.chain.verify(m);
        if (!v.ok) throw new ServiceError(409, 'ChainMismatch', v.reason ?? 'on-chain market does not match the registry');
      }
      let curve: FairCurve;
      try {
        curve = await this.curves.getCurve({ eventId: m.eventId, buckets: m.buckets });
      } catch (e) {
        throw new ServiceError(503, 'SourceUnavailable', `Jupiter: ${(e as Error).message}`);
      }
      s.lastCurve = curve;
      if (!curve.ok || !curve.probs) throw new ServiceError(503, 'NoFairCurve', curve.reason ?? 'curve refused');
      if (curve.probs.length !== m.numBuckets) throw new ServiceError(500, 'BucketCount', `curve has ${curve.probs.length} buckets, market ${m.numBuckets}`);
      const signed = signQuote({ market: m.market, probs: curve.probs, signer: this.signer, ts: nowSec, expectedBuckets: m.numBuckets });
      const q: QuoteResult = {
        ...signed,
        eventId: m.eventId,
        closeTs: m.closeTs,
        labels: curve.buckets.map((b) => b.label),
        curve: {
          coverage: Number(curve.coverage.toFixed(3)),
          rawSum: Number(curve.rawSum.toFixed(4)),
          sourceFetchedAt: new Date(curve.sourceFetchedAt).toISOString(),
          sourceAgeMs: this.now() - curve.sourceFetchedAt,
        },
      };
      s.lastQuote = q;
      s.lastQuoteAt = this.now();
      s.lastError = undefined;
      return q;
    } catch (e) {
      const err = e instanceof ServiceError ? e : new ServiceError(500, 'Internal', (e as Error).message);
      s.lastError = { at: this.now(), code: err.code, message: err.message };
      throw err;
    }
  }

  /** Sign a fresh quote for every listed market that is still quotable (what keeps /api/health green). */
  async refreshAll(): Promise<{ ok: number; failed: number }> {
    let ok = 0;
    let failed = 0;
    for (const m of this.byKey.values()) {
      try {
        await this.quote(m.market);
        ok++;
      } catch {
        failed++;
      }
    }
    return { ok, failed };
  }

  health() {
    const now = this.now();
    const markets = [...this.byKey.values()].map((m) => {
      const s = this.state.get(m.market) ?? {};
      const closing = Math.floor(now / 1000) >= m.closeTs - this.stopBeforeCloseSec;
      const ageSec = s.lastQuoteAt ? Math.round((now - s.lastQuoteAt) / 100) / 10 : null;
      const sourceAgeSec = s.lastCurve ? Math.round((now - s.lastCurve.sourceFetchedAt) / 100) / 10 : null;
      const status = closing ? 'closed' : ageSec !== null && ageSec < HEALTHY_QUOTE_AGE_SEC ? 'ok' : s.lastError ? 'no-quote' : 'stale';
      return {
        market: m.market,
        eventId: m.eventId,
        title: m.title,
        status,
        lastQuoteTs: s.lastQuote?.ts ?? null,
        lastQuoteAgeSec: ageSec,
        sourceAgeSec,
        coverage: s.lastCurve ? Number(s.lastCurve.coverage.toFixed(3)) : null,
        rawSum: s.lastCurve ? Number(s.lastCurve.rawSum.toFixed(4)) : null,
        error: s.lastError ? `${s.lastError.code}: ${s.lastError.message}` : null,
      };
    });
    const open = markets.filter((x) => x.status !== 'closed');
    return {
      ok: !!this.signer && open.every((x) => x.status === 'ok'),
      now: new Date(now).toISOString(),
      signer: this.signerPublicKey,
      maxQuoteAgeSec: HEALTHY_QUOTE_AGE_SEC,
      markets,
      invalidEntries: this.invalid,
    };
  }
}
