// GET /api/trades?market=<Market account>: the market's latest trades, how it ended, and the last price curve a trade
// was signed at, all from the program's own events on Solana (src/server/trades.ts). The page's own RPC endpoint does
// not list signatures; this is the one place that does, for Ballpark's markets only.
import { RateLimiter, clientIp } from '@/server/ratelimit';
import { priceApi } from '@/server/service';
import { activityOf } from '@/server/trades';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// The page asks every fifteen seconds per market; a portfolio asks once for each market that has closed.
const perIp = new RateLimiter({ limit: 60, windowMs: 10_000 });

const reply = (status: number, body: unknown, cache = 'no-store', extra: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cache, ...extra } });

export async function GET(req: Request): Promise<Response> {
  const wait = perIp.hit(clientIp(req));
  if (wait > 0) return reply(429, { error: 'RateLimited', message: 'Too many requests from this address; try again in a few seconds.' }, 'no-store', { 'retry-after': String(Math.ceil(wait / 1000)) });
  const key = new URL(req.url).searchParams.get('market') ?? '';
  const listed = priceApi().service.getListed(key);
  if (!listed) return reply(404, { error: 'UnknownMarket', message: 'Pass ?market=<a Ballpark market account>.' });
  try {
    return reply(200, await activityOf(listed.market, listed.closeTs), 'public, max-age=5, s-maxage=10, stale-while-revalidate=30');
  } catch (e) {
    console.log(`trades 502 market=${key} ${(e as Error).message}`);
    return reply(502, { error: 'NoAnswer', message: "Solana isn't answering right now. The trades are safe there; this clears by itself." });
  }
}
