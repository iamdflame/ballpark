// GET /api/quote?market=<Market account>: a fair curve for that market, signed by the price signer.
import { priceApi, toResponse } from '@/server/service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  const t0 = performance.now();
  const r = await priceApi().api.quote(new URL(req.url).searchParams);
  return toResponse(r, { 'server-timing': `total;dur=${(performance.now() - t0).toFixed(1)}` });
}

export function OPTIONS(): Response {
  return new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, OPTIONS' } });
}
