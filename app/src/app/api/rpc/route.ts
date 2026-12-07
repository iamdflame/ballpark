// POST /api/rpc: the page's JSON-RPC endpoint. It forwards the app's own calls to Solana; see src/server/rpcproxy.ts
// for why it exists and what it refuses.
import { RateLimiter, clientIp } from '@/server/ratelimit';
import { checkRpcBody, forwardRpc, upstreamsFor } from '@/server/rpcproxy';
import { CLUSTER, PROGRAM_ID } from '@/server/service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Loading a page reads a handful of accounts, and a trade polls its signature about once a second. 120 calls in ten
// seconds per address leaves room for both, and still stops a script from using this as a free RPC.
const perIp = new RateLimiter({ limit: 120, windowMs: 10_000 });
const MAX_BODY = 16_384;

function reply(status: number, body: string, extra: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra } });
}
const rpcError = (code: number, message: string) => JSON.stringify({ jsonrpc: '2.0', id: null, error: { code, message } });

export async function POST(req: Request): Promise<Response> {
  const wait = perIp.hit(clientIp(req));
  if (wait > 0) return reply(429, rpcError(-32005, 'Too many requests from this address; try again in a few seconds.'), { 'retry-after': String(Math.ceil(wait / 1000)) });
  const text = await req.text();
  if (text.length > MAX_BODY) return reply(413, rpcError(-32600, 'Request too large.'));
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return reply(400, rpcError(-32700, 'Not JSON.'));
  }
  const checked = checkRpcBody(body, PROGRAM_ID);
  if (!checked.ok) return reply(checked.status, rpcError(-32601, checked.message));
  const r = await forwardRpc(text, checked.calls, upstreamsFor(CLUSTER));
  if (!r.upstream) console.log(`rpc 502 ${r.reason} methods=${checked.calls.map((c) => c.method).join(',')}`);
  return reply(r.status, r.body);
}
