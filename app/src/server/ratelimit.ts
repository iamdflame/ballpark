// A fixed-window counter per key, in this server instance's memory. On serverless each warm instance counts on its
// own, which is fine for its job: keeping a script from hammering an endpoint, not metering people.

export class RateLimiter {
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly hits = new Map<string, { start: number; count: number }>();

  constructor(opts: { limit: number; windowMs: number; now?: () => number }) {
    this.limit = opts.limit;
    this.windowMs = opts.windowMs;
    this.now = opts.now ?? Date.now;
  }

  /** Counts one hit for `key`. Returns 0 when allowed, else the milliseconds until the window resets. */
  hit(key: string): number {
    const t = this.now();
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (t - v.start >= this.windowMs) this.hits.delete(k);
    const h = this.hits.get(key);
    if (!h || t - h.start >= this.windowMs) {
      this.hits.set(key, { start: t, count: 1 });
      return 0;
    }
    h.count++;
    return h.count > this.limit ? h.start + this.windowMs - t : 0;
  }
}

/** The caller's address as the platform reports it (Vercel sets x-forwarded-for; the first entry is the client). */
export function clientIp(req: Request): string {
  const fwd = req.headers.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]!.trim();
  return req.headers.get('x-real-ip') ?? 'local';
}
