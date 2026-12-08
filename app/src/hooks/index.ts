'use client';
// React glue between the engine (src/core) and the screens (src/ui). No markup here.
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { WalletReadyState, type WalletName } from '@solana/wallet-adapter-base';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { type MarketAccount } from '@ballpark/sdk/program/index';
import { PublicKey } from '@solana/web3.js';
import { type Balances, type OwnedPosition, fetchBalances, fetchMarket, fetchPositions } from '../core/chain.ts';
import { type AppConfig, readConfig } from '../core/env.ts';
import { TradeError, fromRpcError } from '../core/errors.ts';
import type { NetStatus } from '../core/net.ts';
import { netBus } from '../core/netbus.ts';
import { sessionStore } from '../core/pending.ts';
import { requestCosign } from '../core/cosign.ts';
import { type QuoteResponse, fetchQuote } from '../core/quotes.ts';
import { type Intent, type Receipt, type Resumed, type Stage, type TradeSigner, TradeEngine } from '../core/trade.ts';
import { TEST_WALLET } from '../wallet/testWallet.ts';
import { PREFERRED_WALLETS, type PageEnvironment, detectEnvironment, phantomBrowseLink, solflareBrowseLink, walletForBrowser } from '../core/walletenv.ts';

let configSingleton: AppConfig | null = null;
export function useAppConfig(): AppConfig {
  configSingleton ??= readConfig();
  return configSingleton;
}

export function useNetStatus(): NetStatus {
  return useSyncExternalStore(netBus.subscribe, netBus.get, netBus.get);
}

/** True while the tab is visible (polls pause in the background). */
export function useVisible(): boolean {
  const subscribe = useCallback((cb: () => void) => {
    document.addEventListener('visibilitychange', cb);
    return () => document.removeEventListener('visibilitychange', cb);
  }, []);
  return useSyncExternalStore(
    subscribe,
    () => document.visibilityState !== 'hidden',
    () => true,
  );
}

/** A ticking clock (ms) for countdowns. */
export function useNow(everyMs = 1_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

export interface Polled<T> {
  data: T | null;
  error: Error | null;
  loading: boolean;
  updatedAt: number | null;
  refresh: () => void;
}

/** Runs `fn` now and every `ms` while the tab is visible; keeps the last good data through errors. */
export function usePoll<T>(fn: ((signal: AbortSignal) => Promise<T>) | null, ms: number, deps: readonly unknown[], initial: T | null = null): Polled<T> {
  const visible = useVisible();
  const [data, setData] = useState<T | null>(initial);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(fn !== null && initial === null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(initial === null ? null : Date.now());
  const [tick, setTick] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    if (!fnRef.current || !visible) return;
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const run = async () => {
      const f = fnRef.current;
      if (!f) return;
      try {
        const v = await f(ctrl.signal);
        if (stopped) return;
        setData(v);
        setError(null);
        setUpdatedAt(Date.now());
      } catch (e) {
        if (stopped || ctrl.signal.aborted) return;
        setError(e as Error);
      } finally {
        if (!stopped) {
          setLoading(false);
          timer = setTimeout(run, ms);
        }
      }
    };
    void run();
    return () => {
      stopped = true;
      ctrl.abort();
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, ms, tick, ...deps]);
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading, updatedAt, refresh };
}

export interface MarketsResponse {
  generatedAt: string;
  scope: string;
  signer: string | null;
  markets: Record<string, unknown>[];
}

/** Market definitions with live fair curves (display only), every 5 s. Pass the server-rendered list as `initial`. */
export function useMarkets(q: { scope?: 'listed' | 'catalogue'; kind?: string; limit?: number; events?: string } | null = {}, initial: MarketsResponse | null = null): Polled<MarketsResponse> {
  const cfg = useAppConfig();
  const qs = q ? new URLSearchParams({ scope: q.scope ?? 'listed', ...(q.kind ? { kind: q.kind } : {}), ...(q.limit ? { limit: String(q.limit) } : {}), ...(q.events ? { events: q.events } : {}) }).toString() : null;
  return usePoll(
    qs === null ? null : async (signal) => {
      const r = await fetch(`${cfg.apiBase}/api/markets?${qs}`, { signal, cache: 'no-store' });
      if (!r.ok) throw new Error(`markets: HTTP ${r.status}`);
      return (await r.json()) as MarketsResponse;
    },
    5_000,
    [qs],
    initial,
  );
}

/** The latest signed curve for a tradable market, verified in the browser, every 2 s while visible. */
export function useLiveQuote(market: string | null, opts: { expectedSigner?: string; buckets?: number; everyMs?: number } = {}): Polled<QuoteResponse> {
  const cfg = useAppConfig();
  return usePoll(
    market ? (signal) => fetchQuote(market, { apiBase: cfg.apiBase, expectedSigner: opts.expectedSigner, expectedBuckets: opts.buckets, signal }) : null,
    opts.everyMs ?? 2_000,
    [market, opts.expectedSigner, opts.buckets],
  );
}

/** The market's own account on Solana: its fees, its pool, what it owes, and its result. */
export function useMarketAccount(market: string | null, everyMs = 12_000): Polled<MarketAccount> {
  const { connection } = useConnection();
  return usePoll(
    market
      ? async () => {
          const m = await fetchMarket(connection, new PublicKey(market));
          if (!m) throw new Error('market account not found');
          return m;
        }
      : null,
    everyMs,
    [market, connection],
  );
}

// Every balance on screen is read again at once when money has moved: a trade landed, or play money arrived.
let moved = 0;
const movedFor = new Set<() => void>();
export function refreshBalances(): void {
  moved++;
  for (const f of movedFor) f();
}
const onMoved = (f: () => void) => {
  movedFor.add(f);
  return () => void movedFor.delete(f);
};

export function useBalances(): Polled<Balances> {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const cfg = useAppConfig();
  const at = useSyncExternalStore(
    onMoved,
    () => moved,
    () => 0,
  );
  return usePoll(publicKey ? () => fetchBalances(connection, publicKey, cfg.usdcMint) : null, 10_000, [publicKey?.toBase58(), connection, at]);
}

export function usePositions(market?: PublicKey): Polled<OwnedPosition[]> {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const cfg = useAppConfig();
  return usePoll(publicKey ? () => fetchPositions(connection, publicKey, cfg.programId, market) : null, 15_000, [publicKey?.toBase58(), market?.toBase58(), connection]);
}

export function useTradeEngine(): TradeEngine {
  const { connection } = useConnection();
  const cfg = useAppConfig();
  return useMemo(
    () =>
      new TradeEngine({
        connection,
        programId: cfg.programId,
        usdcMint: cfg.usdcMint,
        getQuote: (m, exp) => fetchQuote(m.toBase58(), { apiBase: cfg.apiBase, expectedSigner: exp.signer, expectedBuckets: exp.buckets }),
        cosign: (tx, expectedSigner) => requestCosign(tx, expectedSigner, { apiBase: cfg.apiBase }),
        store: sessionStore(),
      }),
    [connection, cfg],
  );
}

export interface TradeState {
  stage: Stage | 'idle';
  busy: boolean;
  error: TradeError | null;
  receipt: Receipt | null;
  signature: string | null;
  /** What a reload's resume found, for one message on screen. */
  resumed: Resumed | null;
}

const IDLE: TradeState = { stage: 'idle', busy: false, error: null, receipt: null, signature: null, resumed: null };

/**
 * One trade at a time per page: `run` locks synchronously on the first tap (a second tap in the same frame is
 * ignored), reports every stage, and ends with a receipt or a TradeError in plain words. On connect it resumes a trade
 * that a reload interrupted.
 */
export function useTrade() {
  const engine = useTradeEngine();
  const wallet = useWallet();
  const [state, setState] = useState<TradeState>(IDLE);
  const lock = useRef(false);
  /** Looking for a trade a reload interrupted, which happens once when a wallet connects. */
  const looking = useRef<Promise<void> | null>(null);

  const signer = useMemo<TradeSigner>(
    () => ({
      publicKey: wallet.publicKey,
      signTransaction: wallet.signTransaction as TradeSigner['signTransaction'],
      sendTransaction: wallet.signTransaction ? undefined : (tx, conn) => wallet.sendTransaction(tx, conn),
    }),
    [wallet],
  );

  const onStage = useCallback((stage: Stage, info?: { signature?: string }) => {
    setState((s) => ({ ...s, stage, signature: info?.signature ?? s.signature }));
  }, []);

  const run = useCallback(
    async (intent: Intent): Promise<Receipt | null> => {
      if (looking.current) {
        // a tap in that moment waits for it instead of being lost
        setState((s) => ({ ...IDLE, resumed: s.resumed, stage: 'checking', busy: true }));
        await looking.current;
      }
      if (lock.current) return null;
      lock.current = true;
      setState((s) => ({ ...IDLE, resumed: s.resumed, stage: 'checking', busy: true }));
      try {
        const receipt = await engine.execute(intent, signer, onStage);
        setState((s) => ({ ...s, stage: 'confirmed', busy: false, receipt, error: null }));
        return receipt;
      } catch (e) {
        const error = e instanceof TradeError ? e : fromRpcError(e);
        setState((s) => ({ ...s, stage: 'idle', busy: false, error }));
        return null;
      } finally {
        lock.current = false;
      }
    },
    [engine, signer, onStage],
  );

  const reset = useCallback(() => {
    if (!lock.current) setState(IDLE);
  }, []);

  const key = wallet.publicKey?.toBase58();
  useEffect(() => {
    if (!key || lock.current) return;
    let cancelled = false;
    lock.current = true;
    looking.current = engine
      .resume(signer, onStage)
      .then((r) => {
        if (cancelled || !r) return;
        setState((s) => ({
          ...s,
          stage: r.status === 'landed' ? 'confirmed' : 'idle',
          receipt: r.status === 'landed' ? r.receipt : s.receipt,
          error: r.status === 'failed' ? r.error : null,
          resumed: r,
        }));
      })
      .catch(() => {})
      .finally(() => {
        lock.current = false;
        looking.current = null;
        if (!cancelled) setState((s) => ({ ...s, busy: false, stage: s.stage === 'confirming' ? 'idle' : s.stage }));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, engine]);

  return { ...state, run, reset };
}

export interface WalletChoice {
  name: string;
  icon: string | null;
  /** Detected in this browser (extension or in-app). */
  installed: boolean;
  /** What tapping it does: connect here, open this page in the wallet's own browser, or go get the wallet. */
  action: 'connect' | 'open-in-wallet' | 'get-wallet';
  href: string | null;
}

const GET_WALLET: Record<string, string> = {
  Solflare: 'https://solflare.com/download',
  Phantom: 'https://phantom.com/download',
  Backpack: 'https://backpack.app/download',
};

/** The wallet sheet's choices for this browser, and connecting to one. Inside a wallet's own browser, picks it. */
export function useWalletChoices() {
  const w = useWallet();
  const [env, setEnv] = useState<PageEnvironment>({ walletBrowser: null, mobile: false, ios: false, android: false });
  useEffect(() => setEnv(detectEnvironment()), []);

  const choices = useMemo<WalletChoice[]>(() => {
    const here = typeof window === 'undefined' ? '' : window.location.href;
    const ready = (s: WalletReadyState) => s === WalletReadyState.Installed || s === WalletReadyState.Loadable;
    const out: WalletChoice[] = PREFERRED_WALLETS.map((name) => {
      const found = w.wallets.find((x) => x.adapter.name === name);
      const installed = !!found && ready(found.readyState);
      const deep = name === 'Solflare' ? solflareBrowseLink(here || 'https://ballpark.trade') : name === 'Phantom' ? phantomBrowseLink(here || 'https://ballpark.trade') : null;
      const action: WalletChoice['action'] = installed ? 'connect' : env.mobile && deep ? 'open-in-wallet' : 'get-wallet';
      return { name, icon: found?.adapter.icon ?? null, installed, action, href: action === 'open-in-wallet' ? deep : action === 'get-wallet' ? GET_WALLET[name] : null };
    });
    for (const x of w.wallets) {
      if ((PREFERRED_WALLETS as readonly string[]).includes(x.adapter.name) || x.adapter.name === TEST_WALLET || !ready(x.readyState)) continue;
      out.push({ name: x.adapter.name, icon: x.adapter.icon, installed: true, action: 'connect', href: null });
    }
    return out;
  }, [w.wallets, env.mobile]);

  // Inside Solflare's (or Phantom's, Backpack's) browser: select it, so connecting is one approval.
  useEffect(() => {
    const name = walletForBrowser(env.walletBrowser);
    if (name && !w.wallet && w.wallets.some((x) => x.adapter.name === name)) w.select(name as WalletName);
  }, [env.walletBrowser, w]);

  const connectTo = useCallback(
    async (name: string) => {
      const choice = choices.find((c) => c.name === name);
      if (!choice) return;
      if (choice.action !== 'connect') {
        if (choice.href) window.location.href = choice.href;
        return;
      }
      if (w.wallet?.adapter.name === name) {
        if (!w.connected) await w.connect().catch(() => {});
        return;
      }
      w.select(name as WalletName); // autoConnect connects once selected
    },
    [choices, w],
  );

  return { env, choices, connectTo, connected: w.connected, connecting: w.connecting, publicKey: w.publicKey, disconnect: w.disconnect, walletName: w.wallet?.adapter.name ?? null };
}
