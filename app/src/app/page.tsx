import { loadMarkets } from '@/server/markets';
import { HomeDesk } from '@/ui/HomeDesk';
import { MarketCards } from '@/ui/MarketCards';
import { art } from '@/ui/model';

// Rendered with live prices and refreshed in the background; the page itself then keeps them live.
export const revalidate = 10;

export default async function Home() {
  const { markets, at } = await loadMarkets();
  const [hero, ...rest] = markets;
  return (
    <>
      {hero ? (
        <HomeDesk market={hero} />
      ) : (
        <section className="hero" id="main">
          <h1 className="promise">Bet on the number, not yes&nbsp;or&nbsp;no.</h1>
          <p className="promise-sub">The source&rsquo;s prices can&rsquo;t be read right now, so there is nothing honest to show you. This page checks again every few seconds.</p>
        </section>
      )}
      {rest.length > 0 && (
        <section className="markets" id="markets" aria-labelledby="mkTitle">
          <div className="sec-head">
            <h2 id="mkTitle">More live markets</h2>
            <p className="sec-sub">Each curve is the crowd&rsquo;s chance for every bracket, from Jupiter Prediction.</p>
          </div>
          <MarketCards markets={rest} now={at} used={hero ? [art(hero).src] : []} />
        </section>
      )}
      <section className="how" id="how" aria-labelledby="howTitle">
        <h2 id="howTitle">How it works</h2>
        <div className="how-grid">
          <div className="how-item">
            <h3>Pick a range</h3>
            <p>Drag across the crowd&rsquo;s curve. Say &ldquo;about 300&rdquo; as 280–339, or go narrow on 300–319.</p>
          </div>
          <div className="how-item">
            <h3>Buy it in one trade</h3>
            <p>Your whole range is one position at one price, from one pool. No stack of brackets, no three spreads.</p>
          </div>
          <div className="how-item">
            <h3>Get paid if it lands</h3>
            <p>Each share pays $1 if the number lands in your range. Roughly right pays; precisely right pays more.</p>
          </div>
        </div>
      </section>
    </>
  );
}
