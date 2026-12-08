'use client';
// Everything a wallet holds, by what it needs from its owner: money to collect, what is still trading, what waits for a
// result, what is finished. The first of them gets the stage: the same composition as the trading screen, with the range
// you hold in the light. All figures come from Solana and from signed prices; a figure we do not have is a dash and a
// reason, never a guess.
import Link from 'next/link';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { sol, usd } from '../core/errors.ts';
import { useNow } from '../hooks/index.ts';
import { Field } from './Field.tsx';
import { LitField, type LitState, TurfGrain } from './LitField.tsx';
import { usePlay } from './PlayMoney.tsx';
import { PositionSheets, actionOf, heldRange, landedText, sharesText } from './PositionSheets.tsx';
import { closeDay } from './TradeDesk.tsx';
import { artFor } from './editorial.ts';
import { type HoldingItem, type Holdings, useComingBack, useHoldings } from './holdings.ts';
import { type FieldMarket, type UiMarket, fieldMarket } from './model.ts';
import { glue, timeLeft, times, utc } from './numbers.ts';
import { type Need, NEEDS, type Totals, groupByNeed, totalsOf } from './positions.ts';
import { useWalletUi } from './wallet.tsx';

const flat = (n: number): number[] => Array.from({ length: n }, () => Math.floor(1e6 / n));
/** The field a position is drawn on: its market's latest curve, or, if none was ever signed, an even one. */
export function fieldOf(i: HoldingItem): FieldMarket | null {
  return i.ui ? fieldMarket(i.ui, i.curve?.probs ?? flat(i.ui.ladder.buckets.length), i.account?.fees) : null;
}
export const litState = (i: HoldingItem): LitState => (i.held.state === 'gone' ? 'dark' : i.held.state);

/** What has happened to a range, in one sentence. */
export function stateLine(i: HoldingItem, now: number): string {
  const range = heldRange(i);
  switch (i.held.state) {
    case 'open':
      return i.closeTs !== null ? `Closes in ${timeLeft(i.closeTs * 1000, now)}, ${closeDay(i.closeTs)}.` : '';
    case 'waiting':
      return 'The count is over. This waits for Jupiter Prediction to write the result on Solana.';
    case 'won':
      return `It landed in ${landedText(i)}. You were in the ballpark.`;
    case 'lost':
      return `It landed in ${landedText(i)}, outside ${range} this time.`;
    case 'void':
      return 'This market was voided. You get back what you paid, fees included.';
    case 'gone':
      return 'This market has finished and its account is closed. It owed nothing more, so this range did not pay.';
  }
}

export function Portfolio({ markets, stage, children }: { markets: UiMarket[]; /** The market whose field stands in while nobody is connected. */ stage: UiMarket | null; children: ReactNode }) {
  const now = useNow(1_000);
  const h = useHoldings(markets, now);
  const back = useComingBack();
  const { open: connect } = useWalletUi();
  const [acting, setActing] = useState<HoldingItem | null>(null);
  const groups = useMemo(() => groupByNeed(h.items), [h.items]);
  const totals = useMemo(() => totalsOf(h.items), [h.items]);
  const live = useCallback((id: string) => h.items.find((i) => i.held.id === id), [h.items]);
  const order = NEEDS.flatMap((n) => groups[n]);
  const [first, ...rest] = order;
  const slugOf = (i: HoldingItem): string | null => markets.find((m) => m.market === i.held.market)?.slug ?? null;
  const status = h.status === 'away' && back ? 'reading' : h.status;

  return (
    <>
      <TurfGrain />
      <section className={`hero pf pf-${status}`} id="main">
        {status !== 'ready' || !first ? (
          <Quiet status={status === 'ready' ? 'none' : status} stage={stage} connect={connect} retry={h.refresh} />
        ) : (
          <Spot item={first} slug={slugOf(first)} now={now} act={setActing} head={<Head h={h} totals={totals} groups={groups} now={now} />} />
        )}
        {status === 'ready' && rest.length > 0 && (
          <div className="pf-groups">
            {NEEDS.map((need) => {
              const items = groups[need].filter((i) => i !== first);
              return items.length > 0 && <Group key={need} need={need} all={groups[need]} items={items} totals={totals} now={now} act={setActing} slugOf={slugOf} />;
            })}
          </div>
        )}
      </section>
      {(status === 'away' || (status === 'ready' && !first)) && children}
      <PositionSheets open={acting} live={live} onClose={() => setActing(null)} />
    </>
  );
}

/** The page's headline is the state of the wallet, in words. */
function Head({ h, totals, groups, now }: { h: Holdings; totals: Totals; groups: Record<Need, HoldingItem[]>; now: number }) {
  const n = h.items.length;
  const ranges = (k: number) => `${k} range${k === 1 ? '' : 's'}`;
  const F = ({ children }: { children: ReactNode }) => <span className="pf-money">{children}</span>;
  const worthLine = totals.priced > 0 && (
    <>
      {ranges(totals.priced)} still open, worth <b>{usd(totals.worth)}</b> at the pool&rsquo;s price now.
    </>
  );
  const unpriced = totals.unpriced > 0 && ` ${totals.unpriced === 1 ? 'One open range has' : `${totals.unpriced} open ranges have`} no fresh price right now.`;
  let title: ReactNode;
  let sub: ReactNode;
  if (totals.ready > 0n) {
    title = <><F>{usd(totals.ready)}</F> is ready to collect.</>;
    sub = <>{worthLine || (groups.waiting.length > 0 ? `${ranges(groups.waiting.length)} still waiting for a result.` : 'It stays yours until you do.')}{unpriced}</>;
  } else if (groups.open.length > 0 && totals.priced > 0) {
    title = <>Worth <F>{usd(totals.worth)}</F> now.</>;
    sub = <>{ranges(totals.priced)} at the pool&rsquo;s price now. You paid {usd(totals.worthPaid)}.{unpriced}</>;
  } else if (groups.open.length > 0) {
    title = <>You hold {ranges(groups.open.length)}.</>;
    sub = 'The pool has no fresh price right now, so there is no honest figure for what they are worth. This clears by itself.';
  } else if (groups.waiting.length > 0) {
    title = 'Waiting for the result.';
    sub = `The count is over on ${ranges(groups.waiting.length)}. They settle when Jupiter Prediction writes the result on Solana.`;
  } else {
    title = 'Not this time.';
    sub = totals.deposits > 0 ? `Close finished ranges to get their deposits back: ${sol(totals.deposits)} in all.` : `${ranges(n)}, all finished.`;
  }
  return (
    <div className="pf-head" data-avoid>
      <h1 className="promise">{title}</h1>
      <p className="promise-sub">{sub}</p>
      <p className="pf-at" suppressHydrationWarning>
        {h.behind ? `Can’t reach Solana just now. This is what it held at ${utc(h.at!)}.` : `Read from Solana ${Math.max(0, Math.round((now - h.at!) / 1000)) < 5 ? 'just now' : `${Math.round((now - h.at!) / 1000)} seconds ago`}.`}
      </p>
    </div>
  );
}

/** Nothing to show yet: nobody connected, still reading, unreadable, or a wallet with no ranges. */
function Quiet({ status, stage, connect, retry }: { status: 'away' | 'reading' | 'failed' | 'none'; stage: UiMarket | null; connect: () => void; retry: () => void }) {
  const { on } = usePlay();
  const words = {
    away: { title: 'See your ranges in the light.', sub: 'Connect the wallet you trade with. Ballpark reads what it holds straight from Solana: what you paid, what it pays, and what it is worth now. There is no account to make.' },
    reading: { title: 'Reading your ranges.', sub: 'Straight from Solana. This takes a second or two.' },
    failed: { title: 'Solana isn’t answering.', sub: 'Your ranges are safe there; we just can’t read them right now. This page keeps trying by itself.' },
    none: { title: 'No ranges yet.', sub: 'Drag across any field to pick your first.' },
  }[status];
  const probs = stage?.probs;
  return (
    <div className="pf-quiet">
      <div className="pf-head">
        <h1 className="promise">{words.title}</h1>
        <p className="promise-sub">{words.sub}</p>
        {status === 'away' && (
          <button type="button" className="buy pf-connect" onClick={connect}>
            {on ? 'Start with $500, free' : 'Connect a wallet'}
          </button>
        )}
        {status === 'failed' && (
          <button type="button" className="btn-ghost pf-retry" onClick={retry}>
            Try again now
          </button>
        )}
        {status === 'none' && stage && (
          <Link href="/" className="buy pf-connect">
            Pick a range
          </Link>
        )}
      </div>
      {stage && probs && (
        <figure className="pf-dark">
          <LitField market={fieldMarket(stage, probs)} range={null} state="dark" head={40} rise={190} />
          <figcaption suppressHydrationWarning>
            {status === 'reading' ? 'The lamps are coming up.' : `${stage.short}: the crowd’s curve, ${utc(stage.pricedAt ?? 0)}.`}
          </figcaption>
        </figure>
      )}
    </div>
  );
}

const money = (x: bigint | null): string => (x === null ? '–' : usd(x));

/** The four figures of a position. The last one is what it comes to. */
export function figures(i: HoldingItem): { k: string; v: string }[] {
  const { held } = i;
  const base = [{ k: 'Shares', v: sharesText(held.shares) }, { k: 'You paid', v: usd(held.paid) }];
  switch (held.state) {
    case 'open':
      return [...base, { k: 'Worth now', v: money(i.worth) }, { k: 'If it lands', v: usd(held.shares) }];
    case 'waiting':
      return [...base, { k: 'If it landed there', v: usd(held.shares) }];
    case 'won':
      return [...base, { k: 'It pays', v: money(held.pays) }];
    case 'void':
      return [...base, { k: 'You get back', v: money(held.pays) }];
    default:
      return [...base, { k: 'It pays', v: '$0.00' }];
  }
}

const floatFor = (i: HoldingItem): { k: string; v: string } | null => {
  const landed = landedText(i);
  if (landed) return { k: 'landed in', v: landed };
  return i.held.state === 'open' && i.held.paid > 0n ? { k: 'pays', v: times(Number(i.held.shares) / Number(i.held.paid)) } : null;
};

/** The position with the stage: the trading screen's own composition, holding what you hold. */
function Spot({ item, slug, now, head, act }: { item: HoldingItem; slug: string | null; now: number; head: ReactNode; act: (i: HoldingItem) => void }) {
  const { held, ui } = item;
  const field = useMemo(() => {
    const f = fieldOf(item);
    // the figure in the light is this position's own: what it pays over what it cost
    const multiple = held.paid > 0n ? Number(held.shares) / Number(held.paid) : 1;
    return f && { ...f, priceRange: (i: number, j: number) => ({ ...f.priceRange(i, j), multiple }) };
  }, [item.curve, item.ui, item.account?.fees, held.shares, held.paid]); // eslint-disable-line react-hooks/exhaustive-deps
  const range = heldRange(item);
  const a = artFor(ui?.art ?? 'runway');
  const bright = held.state === 'won' || held.state === 'void';
  const label = actionOf(held);
  const [i, j] = [held.lo, held.hi];
  return (
    <div className="pf-spot">
      <div className="lede" data-avoid>
        {head}
        <div className="market">
          <figure className="market-art">
            <img src={a.hero ?? a.src} alt={a.alt} width={320} height={240} decoding="async" />
          </figure>
          <div className="market-text">
            <h2 className="market-q">{slug ? <Link href={`/m/${slug}`}>{ui!.title}</Link> : (ui?.title ?? 'A market that has closed')}</h2>
            <p className="market-meta" suppressHydrationWarning>
              {stateLine(item, now)}
            </p>
          </div>
        </div>
      </div>
      {field && (
        <div className="field-wrap">
          <div inert>
            <Field market={field} range={[i, j]} label={`You hold ${range}`} light={held.state === 'waiting' ? 0.4 : held.state === 'void' || held.state === 'gone' ? 0.3 : 1} landed={held.landed} />
          </div>
        </div>
      )}
      <aside className="ticket" aria-label={`You hold ${range}`}>
        <div className="ticket-read" data-avoid>
          <div className="ticket-pick">
            <p className="ticket-label">{held.state === 'open' || held.state === 'waiting' ? 'You hold' : 'You held'}</p>
            <p className={`ticket-range${range.length > 9 ? ' is-long' : ''}`}>
              <span className="fig">{range}</span>
              {ui?.noun && <span className="unit">{ui.noun}</span>}
            </p>
          </div>
          <dl className="ticket-stats">
            {figures(item).map((f) => (
              <div key={f.k}>
                <dt>{f.k}</dt>
                <dd>{f.v}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="trade pf-trade" data-avoid>
          {label && (
            <button type="button" className={bright ? 'buy' : 'btn-ghost pf-act'} onClick={() => act(item)}>
              {label}
            </button>
          )}
          <p className="trust">{glue(ruleLine(item))}</p>
        </div>
      </aside>
    </div>
  );
}

/** Where the figure beside it comes from, or what stands between its owner and their money. */
function ruleLine(i: HoldingItem): string {
  switch (i.held.state) {
    case 'open':
      return i.cannotSell ?? `Worth is what the pool pays for it now, priced ${utc(i.curve!.at)}. Each share pays $1 if it lands in ${heldRange(i)}.`;
    case 'waiting':
      return `Each share pays $1 if it landed in ${heldRange(i)}.`;
    case 'won':
      return i.held.settleFirst ? 'The result is on Solana and nobody has settled this market yet. Collecting settles it too, in one transaction.' : 'Each share pays $1. It stays yours until you collect it.';
    case 'void':
      return 'Nobody won and nobody lost.';
    case 'lost':
      return `Closing it returns the ${sol(i.held.deposit)} its account has held.`;
    case 'gone':
      return `Its deposit, ${sol(i.held.deposit)}, can no longer be returned.`;
  }
}

const TITLES: Record<Need, string> = { collect: 'Ready to collect', open: 'Open', waiting: 'Waiting for the result', finished: 'Finished' };

function Group({ need, all, items, totals, now, act, slugOf }: { need: Need; all: HoldingItem[]; items: HoldingItem[]; totals: Totals; now: number; act: (i: HoldingItem) => void; slugOf: (i: HoldingItem) => string | null }) {
  const note = {
    collect: `${usd(totals.ready)} in all. It stays yours until you collect it.`,
    open: totals.priced > 0 ? 'Worth is what the pool would pay now, from its latest signed price.' : 'The pool has no fresh price right now.',
    waiting: 'These settle when Jupiter Prediction writes the result on Solana.',
    finished: 'Closing one returns the small deposit its account has held.',
  }[need];
  return (
    <section className="pf-group" aria-labelledby={`pf-${need}`}>
      <div className="sec-head">
        <h2 id={`pf-${need}`}>{all.length > items.length ? `${TITLES[need]}, too` : TITLES[need]}</h2>
        <p className="sec-sub">{note}</p>
      </div>
      <ul className="pf-cards">
        {items.map((i) => (
          <li key={i.held.id}>
            <PositionCard item={i} slug={slugOf(i)} now={now} act={act} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** `bare`: on the market's own page, where the picture and the question are already on screen. */
export function PositionCard({ item, slug, now, act, bare = false }: { item: HoldingItem; slug: string | null; now: number; act: (i: HoldingItem) => void; bare?: boolean }) {
  const { held, ui } = item;
  const field = fieldOf(item);
  const a = artFor(ui?.art ?? 'runway');
  const range = heldRange(item);
  const label = actionOf(held);
  const title = ui?.title ?? 'A market that has closed';
  return (
    <article className={`pc pc-${held.state}`}>
      {bare ? (
        <p className="pc-line" suppressHydrationWarning>
          {stateLine(item, now)}
        </p>
      ) : (
        <div className="pc-head">
          <img src={a.src} alt="" width={144} height={108} loading="lazy" decoding="async" />
          <div>
            <h3 className="pc-q">{slug ? <Link href={`/m/${slug}`}>{title}</Link> : title}</h3>
            <p className="pc-line" suppressHydrationWarning>
              {stateLine(item, now)}
            </p>
          </div>
        </div>
      )}
      {field && <LitField market={field} range={[held.lo, held.hi]} state={litState(item)} landed={held.landed} float={floatFor(item)} head={66} rise={96} />}
      <div className="pc-row">
        <p className="pc-range">
          <span className="fig">{range}</span>
          {ui?.noun && <span className="unit">{ui.noun}</span>}
        </p>
        {label && (
          <button type="button" className={held.state === 'won' || held.state === 'void' ? 'buy pc-act' : 'btn-ghost pc-act'} onClick={() => act(item)} aria-label={held.state === 'open' || held.state === 'lost' ? `${label} ${range}` : undefined}>
            {label}
          </button>
        )}
      </div>
      <dl className="pc-stats">
        {figures(item).map((f) => (
          <div key={f.k}>
            <dt>{f.k}</dt>
            <dd>{f.v}</dd>
          </div>
        ))}
      </dl>
    </article>
  );
}
