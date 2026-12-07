'use client';
// One market, kept live: its signed price every 2 seconds and its own account on Solana, or, before it has a pool, the
// source's curve. Screens ask this for the phase a market is in and never work it out for themselves.
import { DEFAULT_FEES, type FeeParams, type MarketAccount, STATUS_SETTLED, STATUS_VOIDED } from '@ballpark/sdk/program/index';
import { useMemo } from 'react';
import { useLiveQuote, useMarketAccount, useMarkets, useNow } from '../hooks/index.ts';
import { type ApiMarket, type UiMarket, toUiMarket } from './model.ts';

/** Prices stop ten minutes before the source closes (the price service's rule). */
export const STOP_BEFORE_CLOSE_SECS = 600;
/** A price older than this is called old on screen; the program itself refuses one older than the market's limit. */
export const OLD_PRICE_MS = 30_000;

export type Phase =
  /** A real ladder Ballpark will list next: live curve, no pool yet. */
  | 'soon'
  | 'open'
  /** The last ten minutes: prices have stopped, the result is not in. */
  | 'closing'
  /** Closed at the source; waiting for Jupiter to write the result on Solana. */
  | 'waiting'
  | 'settled'
  | 'void'
  | 'paused';

export interface LiveMarket {
  market: UiMarket;
  /** Chances in ppm, the latest we have; null when the source has never had a readable price for this ladder. */
  probs: number[] | null;
  fees: FeeParams;
  phase: Phase;
  /** When the price on screen was made, in ms. */
  pricedAt: number | null;
  /** True when the price is older than it should be, or could not be fetched just now. */
  old: boolean;
  account: MarketAccount | null;
  /** The bracket where the number landed. */
  winner: number | null;
  now: number;
  refresh: () => void;
}

export function useLiveMarket(initial: UiMarket): LiveMarket {
  const now = useNow(1_000);
  const onChain = initial.market;
  const closed = now / 1000 >= initial.closeTs - STOP_BEFORE_CLOSE_SECS;
  const quote = useLiveQuote(closed ? null : onChain, { buckets: initial.labels.length });
  const account = useMarketAccount(onChain);
  const preview = useMarkets(onChain || closed ? null : { scope: 'catalogue', events: initial.eventId, limit: 1 });

  const fresh = useMemo(() => {
    const m = (preview.data?.markets as unknown as ApiMarket[] | undefined)?.[0];
    return m ? toUiMarket(m) : null;
  }, [preview.data]);

  // keep one array per distinct curve, so a price that has not moved does not redraw the field
  const probsKey = (quote.data?.probs ?? fresh?.probs ?? initial.probs)?.join(',') ?? '';
  const probs = useMemo(() => (probsKey ? probsKey.split(',').map(Number) : null), [probsKey]);
  const pricedAt = quote.data ? quote.data.ts * 1000 : (fresh?.pricedAt ?? initial.pricedAt);
  const acc = account.data;

  const phase: Phase = !onChain
    ? 'soon'
    : acc?.status === STATUS_SETTLED
      ? 'settled'
      : acc?.status === STATUS_VOIDED
        ? 'void'
        : now / 1000 >= initial.closeTs
          ? 'waiting'
          : closed
            ? 'closing'
            : acc?.paused
              ? 'paused'
              : 'open';

  return {
    market: initial,
    probs,
    fees: acc?.fees ?? DEFAULT_FEES,
    phase,
    pricedAt,
    old: (phase === 'open' || phase === 'soon') && pricedAt !== null && now - pricedAt > OLD_PRICE_MS,
    account: acc,
    winner: phase === 'settled' && acc && acc.winner !== 255 ? acc.winner : null,
    now,
    refresh: () => {
      quote.refresh();
      account.refresh();
    },
  };
}
