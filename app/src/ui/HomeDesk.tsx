'use client';
import { TradeDesk } from './TradeDesk.tsx';
import type { UiMarket } from './model.ts';

export function HomeDesk({ market }: { market: UiMarket }) {
  return (
    <TradeDesk
      market={market}
      arrive
      head={
        <>
          <h1 className="promise">Bet on the number, not yes&nbsp;or&nbsp;no.</h1>
          <p className="promise-sub">Pick any range. One trade, one price, settled on Solana.</p>
        </>
      }
    />
  );
}
