// Small JSON-over-HTTP helper: a token-bucket rate limiter, timeouts, retries on 429/5xx/network errors.
// Jupiter's keyless gateway answers with x-ratelimit-* headers (observed 2026-12-07: 100 requests per rolling 10 s window).

export class HttpError extends Error {
  readonly status: number;
  readonly url: string;
  readonly body: string;
  readonly code?: string;
  constructor(url: string, status: number, body: string) {
    let code: string | undefined;
    let msg = body.slice(0, 300);
    try {
      const j = JSON.parse(body);
      code = j.code ?? j.error?.code;
      msg = j.message ?? j.error?.message ?? j.error ?? msg;
    } catch {
      /* not JSON */
    }
    super(`HTTP ${status} from ${redactUrl(url)}: ${msg}`);
    this.name = 'HttpError';
    this.status = status;
    this.url = redactUrl(url);
    this.body = body.slice(0, 2000);
    this.code = code;
  }
}

function redactUrl(u: string): string {
  return u.replace(/(api[-_]?key=)[^&]+/gi, '$1***');
}

export class RateLimiter {
  private tokens: number;
  private last = Date.now();
  private queue: Promise<void> = Promise.resolve();
  private pausedUntil = 0;
  private readonly ratePerSec: number;
  private readonly burst: number;
  constructor(ratePerSec: number, burst = Math.max(1, Math.ceil(ratePerSec))) {
    this.ratePerSec = ratePerSec;
    this.burst = burst;
    this.tokens = burst;
  }
  /** Resolve when a request may go out. Calls are served in order. */
  take(): Promise<void> {
    const next = this.queue.then(() => this.wait());
    this.queue = next.catch(() => undefined);
    return next;
  }
  /** Stop everyone until `untilMs` (after a 429). */
  pause(untilMs: number) {
    this.pausedUntil = Math.max(this.pausedUntil, untilMs);
  }
  private async wait(): Promise<void> {
    for (;;) {
      const now = Date.now();
      if (now < this.pausedUntil) {
        await sleep(this.pausedUntil - now);
        continue;
      }
      this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.ratePerSec);
      this.last = now;
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      await sleep(((1 - this.tokens) / this.ratePerSec) * 1000);
    }
  }
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** Extra attempts after the first, for 429, 5xx and network errors. Never used for 4xx other than 429. */
  retries?: number;
  limiter?: RateLimiter;
  fetchImpl?: typeof fetch;
}

export interface JsonResponse<T> {
  status: number;
  data: T;
  headers: Headers;
  ms: number;
}

export async function requestJson<T>(url: string, opts: RequestOptions = {}): Promise<JsonResponse<T>> {
  const retries = opts.retries ?? 3;
  const f = opts.fetchImpl ?? fetch;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (opts.limiter) await opts.limiter.take();
    const t0 = Date.now();
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 20_000);
    try {
      const res = await f(url, {
        method: opts.method ?? 'GET',
        headers: {
          accept: 'application/json',
          'accept-encoding': 'gzip',
          'user-agent': 'ballpark-sdk/0.1',
          ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...opts.headers,
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: ctl.signal,
      });
      const text = await res.text();
      if (res.status === 429 || res.status >= 500) {
        lastErr = new HttpError(url, res.status, text);
        if (res.status === 429) {
          const reset = Number(res.headers.get('x-ratelimit-reset'));
          const retryAfter = Number(res.headers.get('retry-after'));
          const until = reset > 1e9 ? reset * 1000 + 250 : Date.now() + (retryAfter > 0 ? retryAfter * 1000 : 2000 * (attempt + 1));
          opts.limiter?.pause(until);
          if (!opts.limiter) await sleep(Math.max(0, until - Date.now()));
        } else {
          await sleep(500 * 2 ** attempt);
        }
        continue;
      }
      if (!res.ok) throw new HttpError(url, res.status, text);
      let data: T;
      try {
        data = JSON.parse(text) as T;
      } catch {
        throw new HttpError(url, res.status, `invalid JSON: ${text.slice(0, 200)}`);
      }
      return { status: res.status, data, headers: res.headers, ms: Date.now() - t0 };
    } catch (e) {
      if (e instanceof HttpError && e.status !== 429 && e.status < 500) throw e;
      lastErr = e;
      if (attempt < retries) await sleep(500 * 2 ** attempt);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/** Run `fn` over `items` with at most `n` in flight; results keep the input order. */
export async function mapLimit<T, R>(items: readonly T[], n: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}
