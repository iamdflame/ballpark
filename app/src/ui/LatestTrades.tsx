'use client';
// The newest trades on one question, read from the program's own events on Solana, each with its transaction.
import { usd as usdUnits } from '../core/errors.ts';
import { useAppConfig, useNow, usePoll } from '../hooks/index.ts';
import { type Activity, fetchActivity } from '../core/activity.ts';
import { explorerUrl } from '../core/env.ts';
import type { UiMarket } from './model.ts';
import { rangeText } from './numbers.ts';

const ago = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 45) return 'just now';
  if (s < 3_600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86_400) return `${Math.round(s / 3_600)} h ago`;
  return `${Math.round(s / 86_400)} days ago`;
};

export function LatestTrades({ market }: { market: UiMarket }) {
  const cfg = useAppConfig();
  const now = useNow(15_000);
  const p = usePoll<Activity>(
    market.market ? (signal) => fetchActivity(cfg, market.market!, market.closeTs, signal) : null,
    20_000,
    [market.market],
  );
  if (!market.market) return null;
  const trades = p.data?.trades.slice(0, 4) ?? [];
  return (
    <section className="latest" aria-label="Latest trades on this question">
      {trades.length > 0 && (
        <>
          <p>Latest trades</p>
          <ul>
            {trades.map((t, k) => (
              <li key={`${t.tx}-${k}`}>
                <a href={explorerUrl(cfg, t.tx, 'tx')} target="_blank" rel="noreferrer">
                  <span>
                    {t.side === 'buy' ? 'Bought' : 'Sold'} <b className="fig">{rangeText(market.ladder, t.lo, t.hi)}</b>
                  </span>
                  <span>
                    {usdUnits(BigInt(t.amount))}, {ago(now - t.at)}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
