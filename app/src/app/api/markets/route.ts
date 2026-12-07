// GET /api/markets[?scope=listed|catalogue&kind=&limit=]: market definitions with their live fair curves.
import { priceApi, toResponse } from '@/server/service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  const t0 = performance.now();
  const r = await priceApi().api.markets(new URL(req.url).searchParams);
  return toResponse(r, { 'server-timing': `total;dur=${(performance.now() - t0).toFixed(1)}` });
}
