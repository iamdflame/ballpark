// Signed fair curves from /api/quote, checked in the browser before use: the signature must be the configured price
// signer's over the exact bytes, for this market, with this market's bucket count. A quote that fails any check is
// never put in a transaction.
import { type SignedQuote, verifySignedQuote } from '@ballpark/sdk/quote';
import { TradeError } from './errors.ts';

export interface QuoteResponse extends SignedQuote {
  eventId: string;
  closeTs: number;
  labels: string[];
  curve: { coverage: number; rawSum: number; sourceFetchedAt: string; sourceAgeMs: number };
}

export interface FetchQuoteOptions {
  apiBase?: string;
  /** config.price_signer from chain; when given, any other signer is refused. */
  expectedSigner?: string;
  expectedBuckets?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export async function fetchQuote(market: string, opts: FetchQuoteOptions = {}): Promise<QuoteResponse> {
  const doFetch = opts.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 8_000);
  const onAbort = () => ctrl.abort();
  opts.signal?.addEventListener('abort', onAbort);
  let res: Response;
  try {
    res = await doFetch(`${opts.apiBase ?? ''}/api/quote?market=${encodeURIComponent(market)}`, { cache: 'no-store', signal: ctrl.signal });
  } catch (e) {
    if (opts.signal?.aborted) throw e;
    throw new TradeError('QuoteUnavailable', {
      title: "Couldn't fetch a price just now.",
      detail: ctrl.signal.aborted ? 'The price service took too long. Try again.' : 'Check your connection and try again.',
      retryable: true,
      nothingCharged: true,
      cause: e,
    });
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const code = (body as { error?: string } | null)?.error ?? `HTTP ${res.status}`;
    if (code === 'MarketClosing') {
      throw new TradeError('MarketClosed', { title: 'Trading on this market has closed.', detail: 'Prices stop ten minutes before the source closes. It settles when the result is in.', nothingCharged: true, data: { code } });
    }
    throw new TradeError('QuoteUnavailable', {
      title: 'Prices for this market are paused for a moment.',
      detail: code === 'SourceUnavailable' || code === 'NoFairCurve' ? "The source's prices aren't readable right now. Try again in a few seconds." : 'Try again in a few seconds.',
      retryable: true,
      nothingCharged: true,
      data: { code, status: res.status },
    });
  }
  const q = body as QuoteResponse;
  const v = verifySignedQuote(q, { expectedSigner: opts.expectedSigner, expectedMarket: market, expectedBuckets: opts.expectedBuckets });
  if (!v.ok) {
    throw new TradeError('QuoteRefused', { title: "The price we received didn't check out, so we didn't use it.", detail: 'Nothing was sent. Try again.', retryable: true, nothingCharged: true, data: { reason: v.reason } });
  }
  return q;
}
