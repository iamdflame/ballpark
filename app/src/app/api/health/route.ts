// GET /api/health: per market, the age of the last signed quote and of its source. A serverless instance keeps no
// background loop, so the check signs fresh quotes first whenever an open market's last one is not current.
import { priceApi, toResponse } from '@/server/service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const REFRESH_AFTER_SEC = 45;

export async function GET(req: Request): Promise<Response> {
  const t0 = performance.now();
  const { api, service, signerError } = priceApi();
  const before = service.health();
  const due = before.markets.some((m) => m.status !== 'closed' && (m.lastQuoteAgeSec === null || m.lastQuoteAgeSec > REFRESH_AFTER_SEC));
  if (due) await service.refreshAll();
  const r = await api.health(new URL(req.url).searchParams);
  const body = { ...(r.body as Record<string, unknown>), signerError, refreshed: due };
  return toResponse({ ...r, body }, { 'server-timing': `total;dur=${(performance.now() - t0).toFixed(1)}` });
}
