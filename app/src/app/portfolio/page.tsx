import type { Metadata } from 'next';
import { loadMarkets } from '@/server/markets';
import { MarketCards } from '@/ui/MarketCards';
import { Portfolio } from '@/ui/Portfolio';

export const metadata: Metadata = { title: 'Your ranges', description: 'Every range you hold on Ballpark, read from Solana: what you paid, what it pays, and what it is worth now.' };
// The markets' words and the cards for a wallet with nothing yet; what the wallet holds is read in the browser.
export const revalidate = 10;

export default async function PortfolioPage() {
  const { markets, closed, at } = await loadMarkets();
  return (
    <Portfolio markets={[...markets, ...closed]} stage={markets[0] ?? null}>
      {markets.length > 0 && (
        <section className="markets" aria-labelledby="pfMarkets">
          <div className="sec-head">
            <h2 id="pfMarkets">Live right now</h2>
            <p className="sec-sub">Each curve is the crowd&rsquo;s chance for every bracket, from Jupiter Prediction.</p>
          </div>
          <MarketCards markets={markets.slice(0, 6)} now={at} />
        </section>
      )}
    </Portfolio>
  );
}
