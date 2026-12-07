import { describe, expect, it } from 'vitest';
import { checkRpcBody, forwardRpc, upstreamsFor, type RpcCall } from '../src/server/rpcproxy.ts';
import { absoluteUrl, readConfig } from '../src/core/env.ts';

const PROGRAM = '6zzBQ6pizm1kEPXsvHUFALbLNAFQWnGRPfufCAgbbcQ3';
const call = (method: string, params: unknown[] = []): RpcCall => ({ jsonrpc: '2.0', id: 1, method, params });

describe('checkRpcBody', () => {
  it('accepts the calls the app makes, alone or in a batch', () => {
    expect(checkRpcBody(call('getLatestBlockhash'), PROGRAM)).toMatchObject({ ok: true });
    expect(checkRpcBody([call('getAccountInfo', ['x']), call('getSignatureStatuses', [['s']])], PROGRAM)).toMatchObject({ ok: true });
    expect(checkRpcBody(call('getProgramAccounts', [PROGRAM, { filters: [] }]), PROGRAM)).toMatchObject({ ok: true });
  });

  it('refuses methods it does not serve, other programs, malformed calls and big batches', () => {
    expect(checkRpcBody(call('getTokenLargestAccounts'), PROGRAM)).toMatchObject({ ok: false, status: 403 });
    expect(checkRpcBody(call('getProgramAccounts', ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA']), PROGRAM)).toMatchObject({ ok: false, status: 403 });
    expect(checkRpcBody({ jsonrpc: '1.0', method: 'getSlot' }, PROGRAM)).toMatchObject({ ok: false, status: 400 });
    expect(checkRpcBody({ jsonrpc: '2.0', method: 'getSlot', params: 'x' }, PROGRAM)).toMatchObject({ ok: false, status: 400 });
    expect(checkRpcBody([], PROGRAM)).toMatchObject({ ok: false, status: 400 });
    expect(checkRpcBody(Array.from({ length: 11 }, () => call('getSlot')), PROGRAM)).toMatchObject({ ok: false, status: 400 });
  });
});

describe('upstreamsFor', () => {
  it('puts SOLANA_RPC_URL first, then the cluster public endpoints, without repeats', () => {
    expect(upstreamsFor('mainnet', { SOLANA_RPC_URL: 'https://private.example/?k=1' })).toEqual([
      'https://private.example/?k=1',
      'https://api.mainnet-beta.solana.com',
      'https://solana-rpc.publicnode.com',
    ]);
    expect(upstreamsFor('localnet', {})).toEqual(['http://127.0.0.1:8899']);
  });
});

describe('forwardRpc', () => {
  const ok = (body = '{"jsonrpc":"2.0","id":1,"result":7}') => new Response(body, { status: 200 });

  it('moves past 403, 429, 5xx and network errors to the first endpoint that answers', async () => {
    const seen: string[] = [];
    const plan: Record<string, () => Response> = {
      'https://a': () => new Response('', { status: 403 }),
      'https://b': () => new Response('', { status: 429 }),
      'https://c': () => {
        throw new TypeError('fetch failed');
      },
      'https://d': () => new Response('', { status: 503 }),
      'https://e': () => ok(),
    };
    const fetchImpl = (async (url: string) => {
      seen.push(url);
      return plan[url]!();
    }) as unknown as typeof fetch;
    const r = await forwardRpc('{}', [call('getSlot')], Object.keys(plan), { fetchImpl });
    expect(r).toMatchObject({ status: 200, upstream: 'https://e' });
    expect(JSON.parse(r.body).result).toBe(7);
    expect(seen).toEqual(['https://a', 'https://b', 'https://c', 'https://d', 'https://e']);
  });

  it('skips endpoints that refuse indexed calls when the batch holds one', async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string) => {
      seen.push(url);
      return ok();
    }) as unknown as typeof fetch;
    await forwardRpc('{}', [call('getProgramAccounts', [PROGRAM])], ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'], { fetchImpl });
    expect(seen).toEqual(['https://api.mainnet-beta.solana.com']);
  });

  it('answers 502 with a JSON-RPC error when nothing answers, so the page fails over', async () => {
    const fetchImpl = (async () => new Response('', { status: 500 })) as unknown as typeof fetch;
    const r = await forwardRpc('{}', [call('getSlot')], ['https://a'], { fetchImpl });
    expect(r.status).toBe(502);
    expect(r.upstream).toBeNull();
    expect(JSON.parse(r.body)).toMatchObject({ jsonrpc: '2.0', id: 1, error: { code: -32603 } });
  });
});

describe('the page RPC list', () => {
  it('starts with the app endpoint and ends with a browser-reachable public one on mainnet', () => {
    expect(readConfig({ NEXT_PUBLIC_CLUSTER: 'mainnet' }).rpcUrls).toEqual(['/api/rpc', 'https://solana-rpc.publicnode.com']);
    expect(readConfig({ NEXT_PUBLIC_CLUSTER: 'mainnet', NEXT_PUBLIC_API_BASE: 'https://api.example/' }).rpcUrls[0]).toBe('https://api.example/api/rpc');
    expect(readConfig({ NEXT_PUBLIC_CLUSTER: 'localnet', NEXT_PUBLIC_RPC_URLS: 'http://127.0.0.1:8899' }).rpcUrls).toEqual(['http://127.0.0.1:8899']);
  });

  it('turns the relative endpoint into an absolute one for web3.js', () => {
    expect(absoluteUrl('/api/rpc', 'https://ballpark.example')).toBe('https://ballpark.example/api/rpc');
    expect(absoluteUrl('https://rpc.example')).toBe('https://rpc.example');
  });
});
