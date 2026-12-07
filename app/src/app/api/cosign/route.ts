// POST /api/cosign {"transaction": "<base64>"}: the last look. The trader's wallet has already signed the trade; the
// price service checks it against the live price and returns its own signature, or refuses (and then the trade cannot
// land, so nothing is charged). It never broadcasts. See packages/sdk/src/server/cosign.ts.
import { priceApi, toResponse } from '@/server/service';
import { RateLimiter, clientIp } from '@/server/ratelimit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// A person trades a few times a minute at most; this only stops a script from using the endpoint as a price oracle.
const perIp = new RateLimiter({ limit: 20, windowMs: 10_000 });

export async function POST(req: Request): Promise<Response> {
  const t0 = performance.now();
  const timing = () => ({ 'server-timing': `total;dur=${(performance.now() - t0).toFixed(1)}` });
  const ip = clientIp(req);
  const wait = perIp.hit(ip);
  if (wait > 0) {
    return toResponse(
      { status: 429, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'retry-after': String(Math.ceil(wait / 1000)) }, body: { error: 'RateLimited', message: 'Too many trades from this address; try again in a few seconds.' } },
      timing(),
    );
  }
  let body: unknown = null;
  try {
    const text = await req.text();
    body = text.length <= 8_192 ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  const r = await priceApi().api.cosign(body);
  const b = r.body as { error?: string; checked?: { ageSecs: number }; market?: string } | null;
  // One line per decision, for the proof log. No keys, no transaction bytes.
  console.log(`cosign ${r.status} ${b?.error ?? 'ok'}${b?.market ? ` market=${b.market}` : ''}${b?.checked ? ` age=${b.checked.ageSecs}s` : ''}`);
  return toResponse(r, timing());
}
