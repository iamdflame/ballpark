import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Crowd } from '@/ui/Crowd';
import { REPO } from '@/ui/Footer';

export const metadata: Metadata = {
  title: 'The research',
  description: 'One buyer in five on numeric prediction markets already builds a range by hand. What that costs them, whether a pool could sell it, and how to check every figure.',
};

const code = (path: string, text: ReactNode) => (
  <a href={`${REPO}/blob/main/${path}`} target="_blank" rel="noreferrer">
    {text}
  </a>
);

/** Volume on numeric ladders among the top 1,500 closed and top 1,500 open Polymarket events of 2026, in $ millions. */
const WHERE: { what: string; usd: number; text: string }[] = [
  { what: 'How often someone posts in a week', usd: 731, text: '$731M' },
  { what: 'Exact scores', usd: 476, text: '$476M' },
  { what: 'Company values and listings', usd: 29, text: '$29M' },
  { what: 'Films, views, GDP, launches, rents and the rest', usd: 14, text: '$14M' },
];

export default function Research() {
  const top = WHERE[0]!.usd;
  return (
    <>
      <section className="hero hw read" id="main">
        <div className="read-head">
          <h1 className="promise">The market people build by hand.</h1>
          <p className="promise-sub">Before writing a line of Ballpark, we read what people already do with numbers. We took 17 number questions on Polymarket and looked at who bought what, and when.</p>
        </div>
        <Crowd />
      </section>

      <section className="hw-sec" aria-labelledby="rHand">
        <h2 id="rHand">4,321 of 20,411 buyers made a range, the hard way</h2>
        <p className="mk-prose">
          They bought two to four neighbouring brackets within ten minutes of each other: one view of a number, placed as several orders. They did it 9,282 times. Tighten the window to one minute and it is still 17.7% of buyers, so this is not people wandering back later. They wanted a range, and the market sold them pieces.
        </p>
      </section>

      <section className="hw-sec" aria-labelledby="rWhere">
        <h2 id="rWhere">$1.25 billion is already bet on numbers</h2>
        <p className="mk-prose">Of the 3,000 biggest events of 2026, open and closed, 199 ask for a number and split it into brackets. This is where their volume sits.</p>
        <ul className="read-bars">
          {WHERE.map((w) => (
            <li key={w.what}>
              <span>{w.what}</span>
              <i style={{ width: `${Math.max(0.6, (w.usd / top) * 100)}%` }} />
              <b className="fig">{w.text}</b>
            </li>
          ))}
        </ul>
      </section>

      <section className="hw-sec" aria-labelledby="rCost">
        <h2 id="rCost">By hand, a range costs about twice as much</h2>
        <div className="read-two">
          <div>
            <p className="fig read-big">3.2%</p>
            <p>The median extra, over the fair price, to spread $100 across two to four neighbouring brackets on live order books. On the busiest questions it reached 9%. We measured 33 ranges in 12 open events.</p>
          </div>
          <div className="is-ours">
            <p className="fig read-big">1.5–2%</p>
            <p>Ballpark&rsquo;s fee on the same widths: 1%, plus 2% shared across the brackets you pick. It is one price, known before you sign, with nothing left half-filled.</p>
          </div>
        </div>
      </section>

      <section className="hw-sec" aria-labelledby="rPool">
        <h2 id="rPool">Could a pool sell those ranges and survive?</h2>
        <p className="mk-prose">
          We replayed the 7,645 hand-built ranges from the nine questions that had finished, against a pool that sold each one at the fair price of that moment plus 1%. The pool kept 10.1% of $854,015 in premium. It was not smooth: by question, the result ran from a 12% loss to a 23% gain, and without the largest question it was 2.0%.
        </p>
        <p className="mk-prose">
          Then we tried to break it. Single-bracket buyers trading against a price one minute old beat the same pool by 5.6%. That finding shaped the product: prices are signed fresh, every trade gets a last look, and the fee rises as a range narrows.
        </p>
      </section>

      <section className="hw-sec" aria-labelledby="rSettle">
        <h2 id="rSettle">The answers are already on Solana</h2>
        <p className="mk-prose">
          Jupiter Prediction lists these questions on Solana and writes results there. In 49 finished number markets the winning bracket had a result account in 39, and all 39 agreed with Polymarket&rsquo;s winner. The ten misses taught us the rule for when one is written. We published that rule, then watched a live question end. It held on all nine brackets. {code('evidence/SETTLEMENT.md', 'Read the record')}.
        </p>
      </section>

      <section className="hw-sec" id="next" aria-labelledby="rNext">
        <h2 id="rNext">Where this goes</h2>
        <ol className="read-next">
          <li>
            <h3>Today</h3>
            <p>The questions people already trade, as ranges, from one pool. This is what you can use on this site.</p>
          </li>
          <li>
            <h3>Next</h3>
            <p>Open the pool. Anyone can put money behind the curves and earn the fee on every trade, with the vault&rsquo;s promise checked on chain after each one.</p>
          </li>
          <li>
            <h3>Then</h3>
            <p>Ask your own question. A range over anything with a published answer: a city&rsquo;s rainfall, a game&rsquo;s opening week, your own company&rsquo;s signups.</p>
          </li>
          <li>
            <h3>After that</h3>
            <p>Draw the curve. A range is the simplest shape. The same pool can price any shape you can draw, and then a forecast is something you can own.</p>
          </li>
        </ol>
        <p className="mk-prose read-fine">Only the first of these exists. The rest is the plan.</p>
      </section>

      <section className="hw-sec" aria-labelledby="rCheck">
        <h2 id="rCheck">Run it yourself</h2>
        <p className="mk-prose">Every figure on this page comes from public data, read on 7 December 2026. The scripts need Python and nothing else, and our own outputs are in the repository.</p>
        <dl className="facts">
          {(
            [
              ['The number questions of 2026, and their volume', 'evidence/ladders.py'],
              ['Who bought neighbouring brackets, and how fast', 'evidence/reveal2.py'],
              ['What a $100 range costs on live order books', 'evidence/books.py'],
              ['The pool, replayed', 'evidence/pool_replay.py'],
            ] as const
          ).map(([what, path]) => (
            <div key={path}>
              <dt>{what}</dt>
              <dd>{code(path, path)}</dd>
            </div>
          ))}
        </dl>
        <Link href="/markets" className="buy hw-go">
          Pick a market
        </Link>
      </section>
    </>
  );
}
