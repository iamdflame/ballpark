'use client';
// The connected wallet's ranges, kept true to the chain. One pass reads the positions, their markets' accounts and, for
// markets past their close, Jupiter's result accounts, so a screen never mixes two moments. It runs again every few
// seconds and after every trade; nothing is ever shown ahead of the chain. Prices come separately, as signed quotes.
import type { MarketAccount } from '@ballpark/sdk/program/index';
import { STATUS_OPEN } from '@ballpark/sdk/program/index';
import type { ResultRead, SettlementPlan } from '@ballpark/sdk/settlement';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { type Connection, PublicKey } from '@solana/web3.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import '../core/bytes.ts';
import { type OwnedPosition, fetchMarkets, fetchPositions } from '../core/chain.ts';
import { fetchQuote } from '../core/quotes.ts';
import { type Polled, useAppConfig, usePoll } from '../hooks/index.ts';
import { fetchActivity } from '../core/activity.ts';
import { OLD_PRICE_MS, STOP_BEFORE_CLOSE_SECS } from './live.ts';
import type { UiMarket } from './model.ts';
import { type Held, judge, marketFromChain, settlementOf, worthNow } from './positions.ts';
import { useTradeDesk } from './trade.tsx';

/** The result account of every bracket, as it is on chain now. */
export async function readResults(conn: Connection, m: Pick<MarketAccount, 'resultAccounts'>): Promise<(ResultRead | null)[]> {
  const infos = await conn.getMultipleAccountsInfo(m.resultAccounts, 'confirmed');
  return infos.map((a) => (a ? { owner: a.owner, data: a.data } : null));
}

interface Snapshot {
  /** Whose it is: a snapshot of another wallet is never shown. */
  owner: string;
  at: number;
  positions: OwnedPosition[];
  markets: Map<string, MarketAccount | null>;
  plans: Map<string, SettlementPlan>;
}

async function readWallet(conn: Connection, owner: PublicKey, programId: PublicKey, only: string | null): Promise<Snapshot> {
  const positions = await fetchPositions(conn, owner, programId, only ? new PublicKey(only) : undefined);
  const keys = [...new Set(positions.map((p) => p.account.market.toBase58()))];
  const accounts = await fetchMarkets(conn, keys.map((k) => new PublicKey(k)));
  const markets = new Map(keys.map((k, i) => [k, accounts[i]!]));
  const now = Math.floor(Date.now() / 1000);
  const plans = new Map<string, SettlementPlan>();
  await Promise.all(
    [...markets].map(async ([k, m]) => {
      if (m && m.status === STATUS_OPEN && BigInt(now) >= m.closeTs) plans.set(k, settlementOf(m, await readResults(conn, m), now));
    }),
  );
  return { owner: owner.toBase58(), at: Date.now(), positions, markets, plans };
}

export interface Priced {
  probs: number[];
  /** When it was signed, in ms. */
  at: number;
}

/** The latest signed curve of each market, every four seconds. A market that cannot be priced now keeps its last one. */
function useQuotes(markets: readonly { market: string; buckets: number }[]): Map<string, Priced> {
  const cfg = useAppConfig();
  const last = useRef(new Map<string, Priced>());
  const key = markets.map((m) => m.market).join(',');
  const q = usePoll(
    markets.length
      ? async (signal) => {
          const got = await Promise.allSettled(markets.map((m) => fetchQuote(m.market, { apiBase: cfg.apiBase, expectedBuckets: m.buckets, signal })));
          const next = new Map(last.current);
          got.forEach((r, i) => r.status === 'fulfilled' && next.set(markets[i]!.market, { probs: r.value.probs, at: r.value.ts * 1000 }));
          last.current = next;
          return next;
        }
      : null,
    4_000,
    [key],
  );
  return q.data ?? last.current;
}

/** The last curve a trade was signed at, for markets the source no longer prices: what the crowd thought at the end. */
function useLastCurves(markets: readonly string[], closes: Record<string, number>): Map<string, Priced> {
  const cfg = useAppConfig();
  const key = markets.join(',');
  const q = usePoll(
    markets.length
      ? async (signal) => {
          const got = await Promise.allSettled(markets.map((m) => fetchActivity(cfg, m, closes[m] ?? Infinity, signal)));
          const out = new Map<string, Priced>();
          got.forEach((r, i) => r.status === 'fulfilled' && r.value.curve && out.set(markets[i]!, { probs: r.value.curve.probs, at: r.value.curve.at }));
          return out;
        }
      : null,
    60_000,
    [key],
  );
  return useMemo(() => q.data ?? new Map<string, Priced>(), [q.data]);
}

export interface HoldingItem {
  held: Held;
  /** The market in words; null only when its account is gone and this build does not list it. */
  ui: UiMarket | null;
  account: MarketAccount | null;
  closeTs: number | null;
  /** The curve to draw it on: live while it trades, the last signed one after. */
  curve: Priced | null;
  /** What the pool pays for it now, from a live signed price; null when there is none. */
  worth: bigint | null;
  /** The price behind `worth` is older than it should be. */
  old: boolean;
  /** Why it cannot be sold right now, in words; null when it can. */
  cannotSell: string | null;
}

export interface Holdings {
  /** 'away': no wallet. 'reading': a wallet, and the chain has not answered yet. 'failed': it never has. */
  status: 'away' | 'reading' | 'ready' | 'failed';
  items: HoldingItem[];
  /** When the chain was last read, in ms. */
  at: number | null;
  /** The last read failed; what is shown is from `at`. */
  behind: boolean;
  refresh: () => void;
}

/** Everything the connected wallet holds, or only what it holds on one market. `words` are the markets this site lists. */
export function useHoldings(words: readonly UiMarket[], now: number, only: string | null = null): Holdings {
  const { connection } = useConnection();
  const { publicKey, connecting } = useWallet();
  const cfg = useAppConfig();
  const { landed } = useTradeDesk();
  const owner = publicKey?.toBase58() ?? null;
  const read: Polled<Snapshot> = usePoll(publicKey ? () => readWallet(connection, publicKey, cfg.programId, only) : null, 12_000, [owner, only, connection]);
  const { refresh } = read;

  // after a trade: at once, and again a moment later in case the endpoint that answers is a block behind
  useEffect(() => {
    if (!landed) return;
    refresh();
    const t = [2_000, 6_000].map((ms) => setTimeout(refresh, ms));
    return () => t.forEach(clearTimeout);
  }, [landed, refresh]);

  const snap = owner && read.data?.owner === owner ? read.data : null;
  const nowSecs = Math.floor(now / 1000);
  const held = useMemo(() => {
    if (!snap) return [];
    return snap.positions.map((p) => {
      const k = p.account.market.toBase58();
      const m = snap.markets.get(k) ?? null;
      return { m, h: judge(p.address.toBase58(), p.account, p.lamports, m, snap.plans.get(k) ?? null, nowSecs) };
    });
  }, [snap, nowSecs]);

  const listed = useMemo(() => new Map(words.filter((w) => w.market).map((w) => [w.market!, w])), [words]);
  const trading = (m: MarketAccount | null): boolean => !!m && m.status === STATUS_OPEN && nowSecs < Number(m.closeTs) - STOP_BEFORE_CLOSE_SECS;
  const toQuote = useMemo(() => [...new Map(held.filter((x) => listed.has(x.h.market) && trading(x.m)).map((x) => [x.h.market, { market: x.h.market, buckets: x.m!.numBuckets }])).values()], [held, listed]); // eslint-disable-line react-hooks/exhaustive-deps
  const quotes = useQuotes(toQuote);
  const toRecall = useMemo(() => [...new Set(held.filter((x) => listed.has(x.h.market) && !trading(x.m)).map((x) => x.h.market))], [held, listed]); // eslint-disable-line react-hooks/exhaustive-deps
  const lastCurves = useLastCurves(toRecall, Object.fromEntries(toRecall.map((m) => [m, listed.get(m)!.closeTs])));

  const items = held.map(({ h, m }): HoldingItem => {
    const ui = listed.get(h.market) ?? (m ? marketFromChain(h.market, m) : null);
    const quote = quotes.get(h.market) ?? null;
    const live = h.state === 'open' && trading(m) && quote ? quote : null;
    const old = live !== null && now - live.at > OLD_PRICE_MS;
    const curve = live ?? lastCurves.get(h.market) ?? (ui?.probs ? { probs: ui.probs, at: ui.pricedAt ?? 0 } : null);
    return {
      held: h,
      ui,
      account: m,
      closeTs: m ? Number(m.closeTs) : (ui?.closeTs ?? null),
      curve: curve && ui && curve.probs.length === ui.ladder.buckets.length ? curve : null,
      worth: m && live && !old ? worthNow(m.fees, live.probs, h) : null,
      old,
      cannotSell:
        h.state !== 'open' ? null
        : m?.paused ? 'Trading is paused on this market for now. Collecting winnings is never paused.'
        : !trading(m) ? 'Trading has stopped: the count ends in minutes.'
        : !live || old ? 'The pool has no fresh price right now. This clears by itself.'
        : null,
    };
  });

  const status: Holdings['status'] = !owner ? (connecting ? 'reading' : 'away') : snap ? 'ready' : read.error ? 'failed' : 'reading';
  return { status, items, at: snap?.at ?? null, behind: !!snap && !!read.error, refresh };
}

/**
 * True while a wallet used here before may still be reconnecting by itself, so a page for its owner does not first greet
 * them as a stranger.
 */
export function useComingBack(): boolean {
  const { connected } = useWallet();
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    let known = false;
    try {
      known = !!localStorage.getItem('ballpark:wallet');
    } catch {
      /* private mode: nobody is remembered */
    }
    if (!known) return;
    setWaiting(true);
    const t = setTimeout(() => setWaiting(false), 2_500);
    return () => clearTimeout(t);
  }, []);
  return waiting && !connected;
}
