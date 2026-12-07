// The app's own JSON-RPC endpoint (POST /api/rpc), and why it exists. Solana's public mainnet RPC answers 403 to any
// request that carries an Origin header, which is every request a web page makes. The free endpoints that do allow
// browsers refuse indexed calls such as getProgramAccounts, which the portfolio needs. So the page sends its chain
// reads and its signed transactions here, and the server forwards them to SOLANA_RPC_URL (a private endpoint, when
// set; its key never reaches the browser), then to the cluster's public RPC, which serves server requests.
// It forwards only the calls the app makes, and getProgramAccounts only for Ballpark's own program.

export const ALLOWED_METHODS = new Set([
  'getAccountInfo',
  'getMultipleAccounts',
  'getProgramAccounts',
  'getBalance',
  'getTokenAccountBalance',
  'getLatestBlockhash',
  'isBlockhashValid',
  'getSignatureStatuses',
  'getTransaction',
  'sendTransaction',
  'simulateTransaction',
  'getSlot',
  'getBlockHeight',
  'getEpochInfo',
  'getVersion',
  'getGenesisHash',
  'getMinimumBalanceForRentExemption',
  'getFeeForMessage',
  'getRecentPrioritizationFees',
]);

/** Calls that browser-friendly free endpoints refuse without a personal token. */
const INDEXED = new Set(['getProgramAccounts']);
const MAX_BATCH = 10;

const PUBLIC: Record<string, string[]> = {
  mainnet: ['https://api.mainnet-beta.solana.com', 'https://solana-rpc.publicnode.com'],
  devnet: ['https://api.devnet.solana.com'],
  localnet: ['http://127.0.0.1:8899'],
};

export interface RpcCall {
  jsonrpc: '2.0';
  id: string | number | null;
  method: string;
  params?: unknown[];
}

export type CheckedBody = { ok: true; calls: RpcCall[] } | { ok: false; status: number; message: string };

/** Accepts one JSON-RPC 2.0 call or a batch of up to ten, each an allowed method; getProgramAccounts for `programId` only. */
export function checkRpcBody(body: unknown, programId: string): CheckedBody {
  const calls = (Array.isArray(body) ? body : [body]) as unknown[];
  if (!calls.length || calls.length > MAX_BATCH) return { ok: false, status: 400, message: `send between 1 and ${MAX_BATCH} calls` };
  for (const c of calls) {
    if (!c || typeof c !== 'object') return { ok: false, status: 400, message: 'not a JSON-RPC call' };
    const { jsonrpc, method, params } = c as Partial<RpcCall>;
    if (jsonrpc !== '2.0' || typeof method !== 'string') return { ok: false, status: 400, message: 'not a JSON-RPC 2.0 call' };
    if (!ALLOWED_METHODS.has(method)) return { ok: false, status: 403, message: `${method} is not served here` };
    if (params !== undefined && !Array.isArray(params)) return { ok: false, status: 400, message: 'params must be an array' };
    if (method === 'getProgramAccounts' && params?.[0] !== programId) {
      return { ok: false, status: 403, message: "getProgramAccounts is served for Ballpark's program only" };
    }
  }
  return { ok: true, calls: calls as RpcCall[] };
}

/** Where calls go, in order: SOLANA_RPC_URL (comma-separated) first, then the cluster's public endpoints. */
export function upstreamsFor(cluster: string, env: Record<string, string | undefined> = process.env): string[] {
  const own = (env.SOLANA_RPC_URL ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const out = [...own];
  for (const u of PUBLIC[cluster] ?? PUBLIC.mainnet!) if (!out.includes(u)) out.push(u);
  return out;
}

export interface Forwarded {
  status: number;
  body: string;
  /** The endpoint that answered, for logs; null when none did. Never sent to the browser (it may carry a key). */
  upstream: string | null;
  reason?: string;
}

/**
 * Sends the request body unchanged to each upstream in turn until one answers. It moves on after a network error,
 * a timeout, HTTP 403, 429 or 5xx, and skips endpoints that refuse indexed calls when the batch holds one. When none
 * answers, it returns 502, and the page's own failover (src/core/net.ts) moves to its next endpoint.
 */
export async function forwardRpc(
  text: string,
  calls: readonly RpcCall[],
  upstreams: readonly string[],
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<Forwarded> {
  const doFetch = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 8_000;
  const indexed = calls.some((c) => INDEXED.has(c.method));
  let reason = 'no endpoint';
  for (const u of upstreams) {
    if (indexed && /publicnode\.com/.test(u)) continue;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await doFetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: text, signal: ctrl.signal });
      if (res.status === 403 || res.status === 429 || res.status >= 500) {
        reason = `HTTP ${res.status}`;
        continue;
      }
      return { status: res.status, body: await res.text(), upstream: u };
    } catch (e) {
      reason = (e as Error).name === 'AbortError' ? 'timeout' : 'network';
    } finally {
      clearTimeout(timer);
    }
  }
  const id = calls.length === 1 ? calls[0]!.id : null;
  return {
    status: 502,
    body: JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32603, message: `Solana is not answering right now (${reason}).` } }),
    upstream: null,
    reason,
  };
}
