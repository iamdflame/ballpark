'use client';
// The trading screen: the question, the field you drag across, and the ticket that answers on the same frame. The home
// page and every market page are this component, with more or less around it.
import { PublicKey } from '@solana/web3.js';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { usd as usdUnits } from '../core/errors.ts';
import type { ChangeReason, RangeIdx } from '../field/field.js';
import type { Intent, Receipt } from '../core/trade.ts';
import { Field } from './Field.tsx';
import { Roll } from './Roll.tsx';
import { StakePicker, stakeText } from './StakePicker.tsx';
import { type LiveMarket, useLiveMarket } from './live.ts';
import { MarketPicture } from './MarketPicture.tsx';
import { type Ticket, type UiMarket, fieldMarket, likeliestRange, rangePrice, rangeWithNoun, ticketFor } from './model.ts';
import { cents, glue, percent, rangeText, timeLeft, times, usd, utc, volume } from './numbers.ts';
import { TradeSheet } from './trade.tsx';

const useIsoLayout = typeof window === 'undefined' ? useEffect : useLayoutEffect;
const FLAT = (n: number): number[] => Array.from({ length: n }, (_, k) => (k === 0 ? 1_000_000 - Math.floor(1_000_000 / n) * (n - 1) : Math.floor(1_000_000 / n)));

/** "Dec 15", in New York, where the source markets keep their clock. */
export const closeDay = (closeTs: number): string => new Date(closeTs * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' });

function readHash(n: number): RangeIdx | null {
  const m = typeof location === 'undefined' ? null : location.hash.match(/r=(\d+)-(\d+)/);
  if (!m) return null;
  const at = (x: string) => Math.max(0, Math.min(n - 1, Number(x)));
  const [a, b] = [at(m[1]!), at(m[2]!)];
  return [Math.min(a, b), Math.max(a, b)];
}

export interface TradeDeskProps {
  market: UiMarket;
  /** Shown above the question: the promise on the home page, the way back on a market page. */
  head?: ReactNode;
  /** The question is the page's h1 on a market page, and an h2 under the promise on the home page. */
  questionAs?: 'h1' | 'h2';
  arrive?: boolean;
  /** Shown under the field, with the live market: positions, the result, what the pool holds. */
  children?: (live: LiveMarket) => ReactNode;
}

export function TradeDesk({ market, head, questionAs = 'h2', arrive = false, children }: TradeDeskProps) {
  const live = useLiveMarket(market);
  const n = market.labels.length;
  const probs = useMemo(() => live.probs ?? FLAT(n), [live.probs, n]);
  const [range, setRange] = useState<RangeIdx>(() => likeliestRange(market.probs ?? probs));
  const [stake, setStake] = useState<bigint>(25_000_000n);
  const fm = useMemo(() => fieldMarket(market, probs, live.fees, stake), [market, probs, live.fees, stake]);
  const [open, setOpen] = useState(false);
  const [intro, setIntro] = useState(false);
  const [dragged, setDragged] = useState(false);
  const [docked, setDocked] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  // Buy pressed before this page's code had arrived (see EARLY in layout.tsx): the press counts
  useEffect(() => {
    const w = window as { bpEarly?: string | null };
    if (w.bpEarly === 'buy') setOpen(true);
    w.bpEarly = null;
  }, []);

  // a range in the address opens on that range, without the arrival; decided before the first paint
  useIsoLayout(() => {
    const h = readHash(n);
    if (h) setRange(h);
    let seen = true;
    try {
      seen = sessionStorage.getItem('ballpark:arrived') === '1';
      sessionStorage.setItem('ballpark:arrived', '1');
    } catch {
      /* private mode: no arrival rather than one on every page */
    }
    setIntro(arrive && !h && !seen && !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }, [arrive, n]);

  const onChange = useCallback((v: RangeIdx, why: ChangeReason) => {
    if (why === 'price' || why === 'api') return; // the range came from here
    flushSync(() => {
      setRange(v); // the figures change on the same frame as the finger
      setDragged(true); // the hint has done its job
    });
  }, []);
  const onCommit = useCallback((v: RangeIdx) => {
    try {
      history.replaceState(history.state, '', `#r=${v[0]}-${v[1]}`);
    } catch {
      /* some in-app browsers refuse; the range still works */
    }
  }, []);
  const avoid = useCallback(() => [...(wrap.current?.parentElement?.querySelectorAll(':scope [data-avoid]') ?? [])], []);

  // on a phone the trade is docked; below the field it folds down to Buy, so the rest of the page has room
  useEffect(() => {
    if (!wrap.current || typeof IntersectionObserver === 'undefined') return;
    const o = new IntersectionObserver((e) => setDocked(!e[0]!.isIntersecting), { rootMargin: '0px 0px -25% 0px' });
    o.observe(wrap.current);
    return () => o.disconnect();
  }, []);

  const [i, j] = range;
  const text = rangeText(market.ladder, i, j);
  const rp = rangePrice(probs, i, j, live.fees);
  const ticket = live.probs ? ticketFor(probs, i, j, stake, live.fees) : null;
  const price = ticket ? Number(ticket.pricePpm) / 1e6 : rp.price;
  const trading = live.phase === 'open' && live.probs !== null;
  const why = whyNot(live, rp.sold, ticket);
  const Question = questionAs;

  // what a screen reader hears, once the hand has stopped
  const [said, setSaid] = useState('');
  const full = `${rangeWithNoun(market, i, j)}: ${percent(rp.chance)} chance, ${cents(price)} a share, pays ${times(ticket?.multiple ?? rp.multiple)}.${ticket ? ` ${usd(Number(stake) / 1e6, 0)} returns ${usd(ticket.payout)}.` : ''}`;
  useEffect(() => {
    const t = setTimeout(() => setSaid(full), 500);
    return () => clearTimeout(t);
  }, [full]);

  const fits = !!ticket && ticket.shares <= live.fees.maxTradeShares && ticket.shares >= live.fees.minTradeShares;
  const buyLabel = trading && rp.sold && fits ? `Buy ${text}` : why.label;
  const closes = live.now / 1000 < market.closeTs;

  return (
    <section className="hero" id="main" data-moved={dragged || undefined}>
      <div className="lede" data-avoid>
        {head}
        <div className="market">
          <figure className="market-art">
            <MarketPicture market={market} at="desk" hero width={320} height={240} />
          </figure>
          <div className="market-text">
            <Question className="market-q">{glue(market.title)}</Question>
            <p className="market-meta">
              {market.sourceVolumeUsd !== null && (
                <>
                  <span>{volume(market.sourceVolumeUsd)}</span> traded on Jupiter Prediction.{' '}
                </>
              )}
              <span className="nowrap" suppressHydrationWarning>
                {closes ? `Closes in ${timeLeft(market.closeTs * 1000, live.now)}` : 'Closed'}
              </span>
              , {closeDay(market.closeTs)}.
            </p>
          </div>
        </div>
      </div>

      <div className="field-wrap" ref={wrap}>
        <Field
          market={fm}
          range={range}
          label={`The crowd's chance for every bracket of ${market.short}. Drag the two stakes to pick your range.`}
          onChange={onChange}
          onCommit={onCommit}
          avoid={avoid}
          light={live.phase === 'open' || live.phase === 'settled' ? (live.old ? 0.5 : 1) : live.phase === 'soon' ? 1 : 0.4}
          landed={live.winner}
          intro={intro}
        />
        {live.phase !== 'settled' && !dragged && (
          <p className={`field-hint${i / n < 0.4 ? ' is-blocked' : ''}`}>
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M7 6 3 10l4 4M13 6l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>
              Drag the stakes<span className="hint-long"> to pick your range. Narrower pays more.</span>
            </span>
          </p>
        )}
        <div className="field-notes">
          <p>The crowd&rsquo;s chance for each bracket.</p>
          <PriceTime live={live} />
        </div>
      </div>

      <aside className="ticket" aria-label="Your range">
        <div className="ticket-read" data-avoid>
          <div className="ticket-pick">
            <p className="ticket-label">Your range</p>
            <p className={`ticket-range${text.length > 9 ? ' is-long' : ''}`}>
              <Roll text={text} />
              {market.noun && <span className="unit">{market.noun}</span>}
            </p>
          </div>
          <dl className="ticket-stats">
            <div>
              <dt>Chance</dt>
              <dd>
                <Roll text={percent(rp.chance)} />
              </dd>
            </div>
            <div>
              <dt>Per share</dt>
              <dd>
                <Roll text={cents(price)} />
              </dd>
            </div>
            <div>
              <dt>Pays</dt>
              <dd>
                <Roll text={times(ticket?.multiple ?? rp.multiple)} />
              </dd>
            </div>
          </dl>
        </div>
        <div className={`trade${docked ? ' is-compact' : ''}`} data-avoid>
          <div className="stake">
            <StakePicker value={stake} onChange={setStake} />
            <p className="ret">
              <span className="ret-k">{stakeText(stake)} returns</span>
              <Roll text={ticket ? usd(ticket.payout) : '–'} />
            </p>
          </div>
          <button type="button" className="buy" data-early="buy" disabled={!trading || !fits} onClick={() => setOpen(true)}>
            <span className="buy-label">{buyLabel}</span>
            <span className="buy-sub">{trading && fits ? `${cents(price)} a share, pays ${times(ticket.multiple)}` : why.brief}</span>
          </button>
          <p className="trust">{trading && fits ? glue(`Each share pays $1 if ${market.noun ? 'the count' : 'it'} lands in ${text}.`) : glue(why.text)}</p>
        </div>
      </aside>
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {said}
      </p>
      <BuySheet open={open} onClose={() => setOpen(false)} live={live} range={range} ticket={ticket} stake={stake} />
      {children && <div className="under">{children(live)}</div>}
    </section>
  );
}

/** Where the price on screen comes from, and when it was made. */
function PriceTime({ live }: { live: LiveMarket }) {
  if (!live.pricedAt || live.phase === 'settled' || live.phase === 'void') return null;
  return (
    <p suppressHydrationWarning>
      {live.old ? 'Prices from Jupiter Prediction paused at ' : 'Prices from Jupiter Prediction, '}
      <time dateTime={new Date(live.pricedAt).toISOString()} suppressHydrationWarning>
        {utc(live.pricedAt)}
      </time>
    </p>
  );
}

function whyNot(live: LiveMarket, sold: boolean, ticket: Ticket | null): { label: string; brief: string; text: string } {
  switch (live.phase) {
    case 'soon':
      return { label: 'Opens soon', brief: 'Live prices. No pool yet', text: "Trading opens when this market's pool is live on Solana. The curve and prices are real, from Jupiter Prediction." };
    case 'closing':
      return { label: 'Trading has stopped', brief: 'The count is about to end', text: 'Prices stop ten minutes before the count ends.' };
    case 'waiting':
      return { label: 'Waiting for the result', brief: 'The count is over', text: 'The count is over. This market settles when Jupiter Prediction writes the result on Solana.' };
    case 'settled':
      return { label: 'Settled', brief: 'See the result above', text: live.winner !== null ? `It landed in ${rangeText(live.market.ladder, live.winner, live.winner)}.` : 'This market has settled.' };
    case 'void':
      return { label: 'Void', brief: 'Everyone is refunded', text: 'This market was voided. Everyone gets back what they paid, fees included.' };
    case 'paused':
      return { label: 'Paused', brief: 'Collecting still works', text: 'Trading is paused on this market for now. Collecting winnings is never paused.' };
    default:
      if (!live.probs) return { label: 'Waiting for a price', brief: 'This clears by itself', text: "The source's prices aren't readable right now. This clears by itself." };
      if (!sold) return { label: 'Too likely to sell', brief: 'Narrow it a little', text: "That range is close to certain, and the pool doesn't sell above 99¢ a share. Narrow it a little." };
      if (!ticket) return { label: 'Pick an amount', brief: 'At least $1', text: 'Choose how much to put in.' };
      if (ticket.shares > live.fees.maxTradeShares) return { label: 'Too much for one trade', brief: `It can pay ${usdUnits(live.fees.maxTradeShares)} at most`, text: `One trade here can pay ${usdUnits(live.fees.maxTradeShares)} at most. Put in about ${usd(Math.floor((Number(live.fees.maxTradeShares) / 1e6) * (Number(ticket.cost) / Number(ticket.shares))), 0)} or less, or pick a wider range.` };
      if (ticket.shares < live.fees.minTradeShares) return { label: 'Too small to trade', brief: 'Put in a little more', text: `The smallest trade pays ${usdUnits(live.fees.minTradeShares)} or more. Put in a little more.` };
      return { label: '', brief: '', text: '' };
  }
}

function BuySheet({ open, onClose, live, range, ticket, stake }: { open: boolean; onClose: () => void; live: LiveMarket; range: RangeIdx; ticket: Ticket | null; stake: bigint }) {
  const { market } = live;
  const [i, j] = range;
  const text = rangeText(market.ladder, i, j);
  const named = rangeWithNoun(market, i, j);
  const intent = useCallback((): Intent | null => {
    if (!ticket || !market.market) return null;
    return { kind: 'buy', market: new PublicKey(market.market), lo: i, hi: j, shares: ticket.shares, expectedCost: ticket.cost, label: text };
  }, [ticket, market.market, i, j, text]);
  const done = useCallback(
    (r: Receipt) => {
      const shares = Number(r.shares) / 1e6;
      return {
        title: "You're in.",
        lede: glue(`${rangeText(market.ladder, r.lo, r.hi)} pays ${usd(shares)} if it lands there by ${closeDay(market.closeTs)}.`),
        rows: [
          { label: 'You paid', value: usdUnits(r.amount) },
          { label: 'Shares', value: shares.toFixed(2) },
          ...(r.pricePpm !== null ? [{ label: 'Price', value: `${cents(Number(r.pricePpm) / 1e6)} a share` }] : []),
          { label: `If it lands in ${rangeText(market.ladder, r.lo, r.hi)}`, value: usd(shares), strong: true },
        ],
      };
    },
    [market],
  );
  const cost = ticket ? ticket.cost : stake;
  return (
    <TradeSheet
      open={open}
      onClose={onClose}
      title={`Buy ${text}`}
      lede={glue(`${market.title} Each share pays $1 if it lands in ${named}.`)}
      rows={
        ticket
          ? [
              { label: 'You pay', value: usdUnits(ticket.cost) },
              { label: 'Price', value: `${cents(Number(ticket.pricePpm) / 1e6)} a share` },
              { label: 'Shares', value: (Number(ticket.shares) / 1e6).toFixed(2) },
              { label: "The crowd's chance", value: percent(ticket.chance) },
              { label: `If it lands in ${text}`, value: `${usd(ticket.payout)}, ${times(ticket.multiple)}`, strong: true },
            ]
          : [{ label: 'You pay', value: usdUnits(cost) }]
      }
      intent={intent}
      confirm={`Buy ${text}`}
      immediate
      note={`Your wallet shows the most this can cost: ${usdUnits((cost * 10_100n + 9_999n) / 10_000n)}. If the price moves past that, nothing is charged.`}
      done={done}
    />
  );
}
