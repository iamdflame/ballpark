// A fetch for web3.js's Connection that survives a bad network: each JSON-RPC call is tried on the preferred
// endpoint, retried with backoff on timeouts, network errors, HTTP 429 and 5xx, and moved down the endpoint list,
// while a listener hears the state ("ok", "retrying", "down") for the screen. Pass it as
// new Connection(urls[0], { fetch: resilientFetch(urls), disableRetryOnRateLimit: true }).

export type NetState = 'ok' | 'retrying' | 'down';

export interface NetStatus {
  state: NetState;
  endpoint: string;
  /** A short reason: "timeout", "HTTP 429", "network". */
  reason?: string;
  attempt?: number;
  at: number;
}

export interface ResilientFetchOptions {
  /** Total attempts per call across all endpoints. */
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
  onStatus?: (s: NetStatus) => void;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export class NetworkError extends Error {
  readonly reason: string;
  readonly endpoint: string;
  readonly status?: number;
  constructor(reason: string, endpoint: string, status?: number) {
    super(`Solana RPC unreachable (${reason}) at ${endpoint}`);
    this.name = 'NetworkError';
    this.reason = reason;
    this.endpoint = endpoint;
    this.status = status;
  }
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function resilientFetch(urls: readonly string[], opts: ResilientFetchOptions = {}) {
  if (!urls.length) throw new Error('resilientFetch needs at least one endpoint');
  const maxAttempts = opts.maxAttempts ?? 6;
  const base = opts.baseDelayMs ?? 300;
  const maxDelay = opts.maxDelayMs ?? 4_000;
  const timeoutMs = opts.timeoutMs ?? 12_000;
  const doFetch = opts.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const sleep = opts.sleep ?? realSleep;
  const now = opts.now ?? Date.now;
  let preferred = 0; // sticky: after a failover, stay on the endpoint that answered
  let lastState: NetState = 'ok';
  const report = (s: Omit<NetStatus, 'at'>) => {
    if (s.state === lastState && s.state === 'ok') return;
    lastState = s.state;
    opts.onStatus?.({ ...s, at: now() });
  };

  return async function fetchWithFailover(_input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    let lastReason = 'network';
    let lastStatus: number | undefined;
    let endpoint = urls[preferred];
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const idx = (preferred + attempt) % urls.length;
      endpoint = urls[idx];
      const ctrl = new AbortController();
      const outer = init?.signal;
      const onAbort = () => ctrl.abort();
      outer?.addEventListener('abort', onAbort);
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await doFetch(endpoint, { ...init, signal: ctrl.signal });
        if (res.status === 429 || res.status >= 500) {
          lastReason = `HTTP ${res.status}`;
          lastStatus = res.status;
        } else {
          preferred = idx;
          report({ state: 'ok', endpoint });
          return res;
        }
      } catch (e) {
        if (outer?.aborted) throw e; // the caller cancelled: not a network problem
        lastReason = ctrl.signal.aborted ? 'timeout' : 'network';
        lastStatus = undefined;
      } finally {
        clearTimeout(timer);
        outer?.removeEventListener('abort', onAbort);
      }
      if (attempt < maxAttempts - 1) {
        report({ state: 'retrying', endpoint, reason: lastReason, attempt: attempt + 1 });
        const delay = Math.min(maxDelay, base * 2 ** attempt) * (0.75 + Math.random() * 0.5);
        await sleep(delay);
      }
    }
    report({ state: 'down', endpoint, reason: lastReason });
    throw new NetworkError(lastReason, endpoint, lastStatus);
  };
}
