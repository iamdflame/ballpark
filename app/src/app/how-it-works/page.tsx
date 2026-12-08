import { BALLPARK_PROGRAM_ID } from '@ballpark/sdk/program/index';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { loadMarkets } from '@/server/markets';
import { REPO } from '@/ui/Footer';
import { explorerUrl, readConfig } from '@/core/env';
import { LitField, TurfGrain } from '@/ui/LitField';
import { type UiMarket, fieldMarket, likeliestRange, rangePrice, rangeWithNoun } from '@/ui/model';
import { cents, glue, rangeText, times, utc } from '@/ui/numbers';

export const metadata: Metadata = {
  title: 'How it works',
  description: 'Where the price comes from, how a market settles on Solana, and exactly what Ballpark can and cannot do with your money.',
};
export const revalidate = 10;

const code = (path: string, text: ReactNode) => (
  <a href={`${REPO}/blob/main/${path}`} target="_blank" rel="noreferrer">
    {text}
  </a>
);
const solscan = (kind: 'account' | 'tx', id: string, text: ReactNode) => (
  <a href={`https://solscan.io/${kind}/${id}`} target="_blank" rel="noreferrer">
    {text}
  </a>
);

/** One range, bought here in one trade, beside the same brackets bought one by one at the source, at live prices. */
function Compare({ m }: { m: UiMarket }) {
  const probs = m.probs!;
  const [i, j] = likeliestRange(probs);
  const ours = rangePrice(probs, i, j);
  const each = Array.from({ length: j - i + 1 }, (_, k) => ({ text: rangeText(m.ladder, i + k, i + k), ask: m.asks[i + k] ?? null }));
  const known = each.every((e) => e.ask !== null);
  const apart = each.reduce((s, e) => s + (e.ask ?? 0), 0);
  const gap = Math.round((apart - ours.price) * 1000) / 10;
  const text = rangeText(m.ladder, i, j);
  return (
    <div className="hw-stage">
      <LitField market={fieldMarket(m, probs)} range={[i, j]} state="open" float={{ k: 'pays', v: times(ours.multiple) }} head={150} rise={210} className="lf-big" />
      <div className="hw-compare">
        <div>
          <h2>As separate brackets</h2>
          <ul className="hw-each">
            {each.map((e) => (
              <li key={e.text}>
                <span>{e.text}</span>
                <span className="fig">{e.ask === null ? 'no seller' : cents(e.ask)}</span>
              </li>
            ))}
          </ul>
          <p className="hw-sum">
            <span>{each.length} orders on Jupiter Prediction</span>
            <span className="fig">{known ? cents(apart) : '–'}</span>
          </p>
        </div>
        <div className="is-ours">
          <h2>As one range</h2>
          <p className="hw-one fig">{text}</p>
          <p className="hw-sum">
            <span>One trade on Ballpark</span>
            <span className="fig">{cents(ours.price)}</span>
          </p>
        </div>
      </div>
      <p className="hw-fine">
        {glue(
          `Both pay $1 if ${m.short} lands in ${rangeWithNoun(m, i, j)}. ${known ? (gap >= 0.1 ? `Right now the single range costs ${gap.toFixed(1)}¢ less.` : gap <= -0.1 ? `Right now the separate brackets cost ${(-gap).toFixed(1)}¢ less, before three fees and three fills.` : 'Right now they cost the same, and one of them is a single tap.') : ''}`,
        )}{' '}
        Live prices, {utc(m.pricedAt ?? 0)}.
      </p>
    </div>
  );
}

const CAN: { who: string; can: string; cannot: string }[] = [
  {
    who: 'You',
    can: 'Buy, sell back to the pool while a market trades, and collect what you won. Settle any market whose result is in.',
    cannot: 'Pay more than the most you signed for, or receive less than the least you signed for.',
  },
  {
    who: 'The admin, one key',
    can: 'Create markets. Pause a market, which stops buys and sells there. Stop new buys everywhere. Change a market’s fees and trade sizes at once, within limits written into the program. Add money to the vault or to an open market. Close a finished market once nothing is owed. Withdraw money no market needs. Replace the price key. Hand the role to another key.',
    cannot: 'Cancel or void a market. Change its result accounts or its deadline. Move money owed to positions. Touch your position.',
  },
  { who: 'The price service, one key', can: 'Set every price. Countersign every trade, or decline to.', cannot: 'Make you pay more than your signed maximum. Cut what a position is owed.' },
  { who: 'Jupiter Prediction', can: 'Decide the winner, through its result accounts on Solana.', cannot: 'Reach the money.' },
  { who: 'The upgrade key', can: 'Replace the program, and with it every rule on this page. Today it is one key, held by Ballpark’s developer.', cannot: 'Act without leaving a public transaction.' },
  { who: 'Circle, who issues USDC', can: 'Freeze USDC, including the vault’s.', cannot: 'Decide a market.' },
];

export default async function HowItWorks() {
  const { markets } = await loadMarkets();
  const m = markets.find((x) => x.probs && x.asks.some((a) => a !== null)) ?? null;
  const id = BALLPARK_PROGRAM_ID.toBase58();
  const cfg = readConfig();
  return (
    <>
      <TurfGrain />
      <section className="hero hw" id="main">
        <div className="hw-head">
          <h1 className="promise">You think in ranges. Now you can trade one.</h1>
          <p className="promise-sub">Prediction markets cut a number into yes-or-no brackets, so &ldquo;about 300&rdquo; becomes three bets, three spreads and three chances to miss. Ballpark sells you the range itself.</p>
        </div>
        {m && <Compare m={m} />}
      </section>

      <section className="hw-sec" aria-labelledby="hwPrice">
        <h2 id="hwPrice">Where the price comes from</h2>
        <div className="hw-three">
          <div>
            <h3>The crowd</h3>
            <p>Every price starts from the live prices of the same question on Jupiter Prediction, read every few seconds and scaled to add up to 100%. A bracket with no readable price stops the whole market from quoting.</p>
          </div>
          <div>
            <h3>The fee</h3>
            <p>1% of the fair price, plus 2% shared across the brackets you picked. A wide range pays close to 1%. Large trades move the price a little, and you see the result before you sign.</p>
          </div>
          <div>
            <h3>The last look</h3>
            <p>A price lasts 30 seconds. After you sign, Ballpark checks the live price once more. If it moved by more than the fee, in either direction, the trade is dropped and nothing is charged. It never changes your price.</p>
          </div>
        </div>
      </section>

      <section className="hw-sec" aria-labelledby="hwSettle">
        <h2 id="hwSettle">How a market settles, and the night we watched one</h2>
        <p className="mk-prose">
          Nobody at Ballpark decides a result. Jupiter Prediction writes one on Solana, and the program reads that account by itself. Anyone can press Settle. On 7 December we published the rule for which results Jupiter writes, then waited for a live market to prove it or break it: how many times Elon Musk would post on X from 5 to 7 December.
        </p>
        <ol className="hw-night">
          <li>
            <span className="fig">10:24</span>
            <p>
              The rule goes public: Jupiter writes a bracket&rsquo;s result only if someone has traded it there. {solCommit()}
            </p>
          </li>
          <li>
            <span className="fig">17:00</span>
            <p>The count ends. Two of the nine live brackets had ever been traded.</p>
          </li>
          <li>
            <span className="fig">19:10:10</span>
            <p>The question resolves: it landed in 115–139.</p>
          </li>
          <li className="is-lit">
            <span className="fig">19:10:11</span>
            <p>
              One second later the result is on Solana, in {solscan('account', '4BHgeWHn9Au5TrsjgvZPe9FvrEv2gG1ic7DLdKZECMes', 'Jupiter’s own account')} ({solscan('tx', '4FdQEEQLLHD4yU7v6DzKyfAF2sy5RXYPHs9KXjT8a25yvtbU1gd14v5J7s3Kci7PQsaKaB7JUFgJqRrJP6ee9bry', 'the transaction')}). The rule held for all nine brackets.
            </p>
          </li>
        </ol>
        <p className="mk-prose">
          So when Ballpark opens a market, it trades every bracket on Jupiter once, to make sure each one gets a result. If a result still never comes, the market is voided at its deadline, at least seven days after it closes, and everyone gets back what they paid, fees included. {code('evidence/SETTLEMENT.md', 'The full record, misses first')}.
        </p>
      </section>

      {cfg.playMoney && (
        <section className="hw-sec" aria-labelledby="hwTest">
          <h2 id="hwTest">This site runs on Solana&rsquo;s test network</h2>
          <p className="mk-prose">
            The questions, the curves and the prices are real and live. The money is play money, free to anyone, so you can try every part of it. You need no wallet: the site can make a test wallet in your browser. Its key stays in this browser&rsquo;s storage, it signs when you press a button here, and it only ever holds play money. The program is the one built for mainnet, with one difference: Jupiter Prediction does not exist on the test network, so a small relay of ours copies its results there from mainnet, in the same layout, and the program settles from the copy. {code('programs/results-relay/src/lib.rs', 'The relay, in full')}. On mainnet nothing of ours touches a result.
          </p>
        </section>
      )}

      <section className="hw-sec" id="funds" aria-labelledby="hwFunds">
        <h2 id="hwFunds">What Ballpark can and cannot do with your money</h2>
        <p className="mk-prose">
          Your USDC goes into one vault that only the program can move. For every open market, that vault always holds enough to pay whichever bracket wins, or to refund every position at cost. The program checks this after every buy and every sell, and refuses any trade that would break it ({code('programs/ballpark/src/state.rs', 'the check')}).
        </p>
        <div className="hw-who">
          {CAN.map((c) => (
            <div key={c.who}>
              <h3>{c.who}</h3>
              <dl>
                <dt>Can</dt>
                <dd>{c.can}</dd>
                <dt>Cannot</dt>
                <dd>{c.cannot}</dd>
              </dl>
            </div>
          ))}
        </div>
        <p className="mk-prose">
          Settling, refunds and collecting ignore every pause. Only a position&rsquo;s owner can collect it, and only once. {code('docs/FUNDS.md', 'The whole statement, rule by rule, with the code behind each one')}.
        </p>
      </section>

      <section className="hw-sec" aria-labelledby="hwWrong">
        <h2 id="hwWrong">What can go wrong</h2>
        <div className="hw-three hw-wrong">
          <div>
            <h3>The upgrade key could take everything</h3>
            <p>The program can still be replaced, and one person holds that key today.</p>
          </div>
          <div>
            <h3>The price key could be stolen</h3>
            <p>A thief could lose the pool&rsquo;s money, up to each market&rsquo;s cap, and block sells. They could not reduce what positions are owed.</p>
          </div>
          <div>
            <h3>Selling can be stopped</h3>
            <p>The admin can pause a market or raise its fees, and a full pool can run out of room. Settling and collecting keep working.</p>
          </div>
          <div>
            <h3>No result may come</h3>
            <p>Of 49 finished number markets on Jupiter, the winning bracket had a result in 39. Without one, winners get back what they paid, not $1 a share.</p>
          </div>
          <div>
            <h3>A result is final</h3>
            <p>If Jupiter corrects a result later, the correction cannot reach a market that has already settled.</p>
          </div>
          <div>
            <h3>You can lose what you paid</h3>
            <p>If the number lands outside your range, your shares pay nothing. Only put in what you can afford to lose.</p>
          </div>
        </div>
      </section>

      <section className="hw-sec" aria-labelledby="hwProof">
        <h2 id="hwProof">Check it yourself</h2>
        <dl className="facts">
          <div>
            <dt>The program</dt>
            <dd>
              <a href={explorerUrl(cfg, id, 'account')} target="_blank" rel="noreferrer">
                {id}
              </a>
            </dd>
          </div>
          <div>
            <dt>The code, all of it</dt>
            <dd>
              <a href={REPO} target="_blank" rel="noreferrer">
                github.com/iamdflame/ballpark
              </a>
            </dd>
          </div>
          <div>
            <dt>The independent security read</dt>
            <dd>{code('docs/SECURITY.md', '2 high, 4 medium, 4 low findings, and what changed')}</dd>
          </div>
          <div>
            <dt>The size of one trade</dt>
            <dd>Each market sets its own, and shows it on its page</dd>
          </div>
        </dl>
        <Link href="/" className="buy hw-go">
          Pick a range
        </Link>
      </section>
    </>
  );
}

function solCommit(): ReactNode {
  return (
    <a href={`${REPO}/commit/718353a`} target="_blank" rel="noreferrer">
      See the commit
    </a>
  );
}
