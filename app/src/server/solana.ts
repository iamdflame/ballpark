// The server's own reads of Solana: a market's trades, and the account its page is first painted with. They go down the
// same list of endpoints as the page's calls (rpcproxy.ts). Here an endpoint that answers with a JSON-RPC error counts
// as no answer, so the next one is tried; the proxy passes such answers through to the page.
import { type RpcCall, forwardRpc, upstreamsFor } from './rpcproxy.ts';
import { CLUSTER } from './service.ts';

interface RpcAnswer {
  id: number;
  result?: unknown;
  error?: { message?: string };
}

/** Runs the calls as one batch and returns their results in order. Throws when no endpoint answers all of them. */
export async function rpcBatch(calls: readonly { method: string; params: unknown[] }[], opts: { timeoutMs?: number; upstreams?: readonly string[] } = {}): Promise<unknown[]> {
  if (!calls.length) return [];
  const body: RpcCall[] = calls.map((c, id) => ({ jsonrpc: '2.0', id, method: c.method, params: c.params }));
  const text = JSON.stringify(body.length === 1 ? body[0] : body);
  let why = 'no endpoint';
  for (const u of opts.upstreams ?? upstreamsFor(CLUSTER)) {
    const r = await forwardRpc(text, body, [u], { timeoutMs: opts.timeoutMs ?? 6_000 });
    if (!r.upstream) {
      why = r.reason ?? 'no answer';
      continue;
    }
    let answers: RpcAnswer[];
    try {
      const j = JSON.parse(r.body) as RpcAnswer | RpcAnswer[];
      answers = Array.isArray(j) ? j : [j];
    } catch {
      why = 'an answer that is not JSON';
      continue;
    }
    // a batch may be answered in any order
    const byId = new Map(answers.map((a) => [a.id, a]));
    const bad = body.map((c) => byId.get(c.id as number)).find((a) => !a || a.error);
    if (bad !== undefined || answers.length < body.length) {
      why = bad?.error?.message ?? 'a call without an answer';
      continue;
    }
    return body.map((c) => byId.get(c.id as number)!.result ?? null);
  }
  throw new Error(`Solana did not answer: ${why}`);
}

export interface RawAccount {
  /** base64 */
  data: string;
  owner: string;
  lamports: number;
}

/** Accounts as they are on chain now, in the order asked for; null where there is none. At most 100. */
export async function readAccounts(keys: readonly string[], opts: { timeoutMs?: number } = {}): Promise<(RawAccount | null)[]> {
  if (!keys.length) return [];
  const [r] = await rpcBatch([{ method: 'getMultipleAccounts', params: [keys, { encoding: 'base64', commitment: 'confirmed' }] }], opts);
  const value = (r as { value: ({ data: [string, string]; owner: string; lamports: number } | null)[] }).value;
  return value.map((a) => (a ? { data: a.data[0], owner: a.owner, lamports: a.lamports } : null));
}
