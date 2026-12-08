import Link from 'next/link';
import { loadMarkets } from '@/server/markets';
import { Crowd } from '@/ui/Crowd';
import { REPO } from '@/ui/Footer';
import { HomeDesk } from '@/ui/HomeDesk';
import { LatestTrades } from '@/ui/LatestTrades';
import { MarketCards } from '@/ui/MarketCards';
import { Rig } from '@/ui/Rig';
import { art } from '@/ui/model';

// Rendered with live prices and refreshed in the background; the page itself then keeps them live.
export const revalidate = 10;

export default async function Home() {
  const { markets, at } = await loadMarkets();
  const [hero, ...rest] = markets;
  // the rig is at its best on the question with the most brackets
  const widest = markets.filter((m) => m.probs).sort((a, b) => b.labels.length - a.labels.length)[0] ?? null;
  return (
    <>
      {hero ? (
        <>
          <HomeDesk market={hero} />
          <LatestTrades market={hero} />
        </>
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
            <Link className="sec-all" href="/markets">
              See every market
            </Link>
          </div>
          <MarketCards markets={rest.slice(0, 6)} now={at} used={hero ? [art(hero).src] : []} />
        </section>
      )}

      {widest && <Rig market={widest} />}

      <section className="hand" aria-labelledby="handTitle">
        <div className="hand-say">
          <h2 id="handTitle">One buyer in five already builds ranges by hand.</h2>
        </div>
        <Crowd />
        <div className="hand-text">
          <p>
            Prediction markets cut a number into yes-or-no brackets. So people who think &ldquo;about 300&rdquo; buy the neighbours one by one. In 17 questions they did it <b className="fig">9,282</b> times. Spreading $100 over two to four brackets cost a median <b className="fig">3.2%</b> more than the fair price. Number questions hold <b className="fig">$1.25B</b> of this year&rsquo;s biggest events, and none of them sells you a range.
          </p>
          <Link href="/research" className="btn-ghost hand-go">
            Read the research
          </Link>
        </div>
      </section>

      <section className="press" aria-labelledby="pressTitle">
        <h2 id="pressTitle">What happens when you press Buy</h2>
        <ol className="press-steps">
          <li>
            <span className="press-lamp" aria-hidden="true" />
            <h3>A signed price</h3>
            <p>The crowd&rsquo;s live curve is signed and put inside your own transaction. The program checks the signature on Solana, so nobody can slip you another price.</p>
          </li>
          <li>
            <span className="press-lamp" aria-hidden="true" />
            <h3>Your signature</h3>
            <p>You sign once, for the whole range, with the most it can cost written in. The trade has already been tried out, so a doomed one never reaches your wallet.</p>
          </li>
          <li>
            <span className="press-lamp" aria-hidden="true" />
            <h3>A last look</h3>
            <p>If the crowd moved by more than the fee while you were signing, up or down, the trade is dropped and nothing is charged. It protects you and the pool alike.</p>
          </li>
          <li>
            <span className="press-lamp" aria-hidden="true" />
            <h3>Solana</h3>
            <p>The program checks the vault can still pay whoever wins, or refund everyone. Then the range is yours, held by your wallet and not by us.</p>
          </li>
        </ol>
      </section>

      <section className="decide" aria-labelledby="decideTitle">
        <div className="decide-say">
          <h2 id="decideTitle">Nobody at Ballpark decides who won.</h2>
          <p>
            Jupiter Prediction writes the result on Solana, and the program reads it there by itself. We published that rule, waited for a live question to end, and watched. It held on all nine brackets. <a href={`${REPO}/blob/main/evidence/SETTLEMENT.md`} target="_blank" rel="noreferrer">The whole record, misses first</a>.
          </p>
        </div>
        <ol className="hw-night">
          <li>
            <span className="fig">10:24</span>
            <p>7 December. We publish the rule for which results get written.</p>
          </li>
          <li>
            <span className="fig">17:00</span>
            <p>The count of Elon Musk&rsquo;s posts ends.</p>
          </li>
          <li>
            <span className="fig">19:10:10</span>
            <p>The question resolves. It landed in 115–139.</p>
          </li>
          <li className="is-lit">
            <span className="fig">19:10:11</span>
            <p>One second later, the answer is on Solana for any program to read.</p>
          </li>
        </ol>
      </section>

      <section className="film" aria-label="The film">
        <Link href="/pitch" className="film-hit">
          <img src="/video/film-still.jpg" alt="The crowd’s curve at night, with a range in the light" width={1920} height={1080} loading="lazy" decoding="async" />
          <span className="film-go">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M8 5.5v13l11-6.5z" fill="currentColor" />
            </svg>
            Watch the film
          </span>
        </Link>
      </section>
    </>
  );
}
