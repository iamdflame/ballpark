import { describe, expect, it } from 'vitest';
import { fromProgramErrorName, fromTransactionError, fromWalletError, usd } from '../src/core/errors.ts';
import { NetworkError, type NetStatus, resilientFetch } from '../src/core/net.ts';
import { rangeCapacity } from '../src/core/chain.ts';
import { phantomBrowseLink, solflareBrowseLink, detectEnvironment } from '../src/core/walletenv.ts';

const ok = () => new Response('{"jsonrpc":"2.0","result":1,"id":1}', { status: 200 });

describe('resilientFetch', () => {
  it('moves down the endpoint list on 429, 5xx and network errors, and stays on the one that answered', async () => {
    const seen: string[] = [];
    const statuses: NetStatus[] = [];
    const plan: Record<string, (() => Response | never)[]> = {
      'https://a': [() => new Response('', { status: 429 }), () => ok()],
      'https://b': [() => {
        throw new TypeError('fetch failed');
      }],
      'https://c': [() => new Response('', { status: 503 })],
    };
    const f = resilientFetch(['https://a', 'https://b', 'https://c', 'https://d'], {
      fetchImpl: (async (url: string) => {
        seen.push(url);
        const next = plan[url]?.shift();
        return next ? next() : ok();
      }) as unknown as typeof fetch,
      sleep: async () => {},
      onStatus: (s) => statuses.push(s),
    });
    const r = await f('https://a', { method: 'POST', body: '{}' });
    expect(r.status).toBe(200);
    expect(seen).toEqual(['https://a', 'https://b', 'https://c', 'https://d']);
    expect(statuses.map((s) => s.state)).toEqual(['retrying', 'retrying', 'retrying', 'ok']);
    expect(statuses.map((s) => s.reason)).toEqual(['HTTP 429', 'network', 'HTTP 503', undefined]);
    // sticky: the next call starts at d
    await f('https://a', { method: 'POST', body: '{}' });
    expect(seen.at(-1)).toBe('https://d');
  });

  it('gives up with a NetworkError and reports "down"', async () => {
    const statuses: NetStatus[] = [];
    const f = resilientFetch(['https://a'], {
      maxAttempts: 3,
      fetchImpl: (async () => new Response('', { status: 429 })) as unknown as typeof fetch,
      sleep: async () => {},
      onStatus: (s) => statuses.push(s),
    });
    const e = await f('https://a').catch((x) => x);
    expect(e).toBeInstanceOf(NetworkError);
    expect(e.status).toBe(429);
    expect(statuses.at(-1)?.state).toBe('down');
  });

  it('times out a hung endpoint and tries the next', async () => {
    const f = resilientFetch(['https://slow', 'https://fast'], {
      timeoutMs: 20,
      fetchImpl: ((url: string, init: RequestInit) =>
        url === 'https://slow'
          ? new Promise((_, rej) => init.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))))
          : Promise.resolve(ok())) as unknown as typeof fetch,
      sleep: async () => {},
    });
    expect((await f('https://slow')).status).toBe(200);
  });
});

describe('plain words', () => {
  it('formats money without understating a shortfall', () => {
    expect(usd(25_000_000n)).toBe('$25.00');
    expect(usd(1_234_567n)).toBe('$1.23');
    expect(usd(1_234_567n, true)).toBe('$1.24');
    expect(usd(1_000_000_000_000n)).toBe('$1,000,000.00');
  });

  it('recognises a declined signature from each wallet', () => {
    for (const e of [
      { message: 'User rejected the request.' },
      { error: { code: 4001, message: 'x' } },
      { message: 'Transaction cancelled' },
      { message: 'The user declined' },
      { name: 'WalletSignTransactionError', message: 'Approval Denied' },
    ]) {
      expect(fromWalletError(e).code).toBe('WalletDeclined');
    }
    expect(fromWalletError({ message: 'Something odd' }).code).toBe('WalletError');
  });

  it('names every refusal the trader can cause', () => {
    expect(fromProgramErrorName('CostAboveMax').code).toBe('PriceMoved');
    expect(fromProgramErrorName('ProceedsBelowMin').code).toBe('PriceMoved');
    expect(fromProgramErrorName('CapExceeded', { range: '260–359' }).title).toContain('260–359');
    expect(fromProgramErrorName('QuoteStale').title).toBe('That price expired before it reached the network.');
    expect(fromProgramErrorName('MarketClosed').code).toBe('MarketClosed');
    expect(fromProgramErrorName('PriceTooHigh').code).toBe('PriceTooHigh');
    expect(fromProgramErrorName('SomethingNew').code).toBe('ProgramError');
  });

  it('reads the token program running short as missing USDC', () => {
    const e = fromTransactionError({ InstructionError: [3, { Custom: 1 }] }, ['Program log: Error: insufficient funds', 'Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA failed: custom program error: 0x1']);
    expect(e.code).toBe('InsufficientUsdc');
  });

  it('reads Anchor error lines and bare custom codes', () => {
    expect(fromTransactionError({ InstructionError: [3, { Custom: 6016 }] }, null).code).toBe('PoolFull');
    expect(fromTransactionError(null, ['Program log: AnchorError occurred. Error Code: TradeTooSmall. Error Number: 6017. Error Message: x.']).code).toBe('TooSmall');
  });
});

describe('pool capacity', () => {
  it('is the tightest bucket in the range at this price, leaving the sell reserve (10 % of the cap) unused', () => {
    // cap $100, so a buy must leave $10 of backing free for other holders' sells (SECURITY-READ.md M1)
    const m = { cap: 100_000_000n, netPremium: 0n, costBasisOpen: 0n, liab: [0n, 80_000_000n, 50_000_000n, 0n] };
    // bucket 1: 100 - 10 reserve - 80 owed = 10 of room; at 50¢ each share adds 1 of liability and 0.5 of backing: 20 fit
    expect(rangeCapacity(m, 1, 2, 500_000n)).toBe(20_000_000n);
    // bucket 2: 100 - 10 - 50 = 40 of room, so 80 shares; bucket 3 would take 180
    expect(rangeCapacity(m, 2, 3, 500_000n)).toBe(80_000_000n);
    // a bucket already owing 90 has no room once the reserve is kept, though the old rule saw 10
    expect(rangeCapacity({ ...m, liab: [0n, 90_000_000n, 0n, 0n] }, 0, 1, 500_000n)).toBe(0n);
    // refunds at cost already near the backing leave nothing either
    expect(rangeCapacity({ ...m, costBasisOpen: 95_000_000n }, 3, 3, 500_000n)).toBe(0n);
    expect(rangeCapacity(m, 0, 0, 1_000_000n)).toBe(0n);
  });
});

describe('wallet browsers', () => {
  it('detects Solflare and Phantom in-app browsers and builds their universal links', () => {
    expect(detectEnvironment({ navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Solflare/2.0' } }).walletBrowser).toBe('solflare');
    expect(detectEnvironment({ navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 15) Mobile' }, phantom: { solana: { isPhantom: true } } }).walletBrowser).toBe('phantom');
    expect(detectEnvironment({ navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0)' }, phantom: { solana: { isPhantom: true } } }).walletBrowser).toBe(null);
    expect(solflareBrowseLink('https://ballpark.trade/m/elon?r=1-3')).toBe('https://solflare.com/ul/v1/browse/https%3A%2F%2Fballpark.trade%2Fm%2Felon%3Fr%3D1-3?ref=https%3A%2F%2Fballpark.trade');
    expect(phantomBrowseLink('https://ballpark.trade/')).toBe('https://phantom.app/ul/browse/https%3A%2F%2Fballpark.trade%2F?ref=https%3A%2F%2Fballpark.trade');
  });
});
