'use client';
// One market's page: the trading screen, and under it everything about this market that a careful trader would ask. What
// you hold here, how it ended, how it settles, what the pool can take, who traded, and every account on Solana.
import { STATUS_OPEN, type MarketAccount, BALLPARK_PROGRAM_ID, JUPITER_PREDICTION_PROGRAM_ID, configPda, vaultPda } from '@ballpark/sdk/program/index';
import type { SettlementPlan } from '@ballpark/sdk/settlement';
import { useConnection } from '@solana/wallet-adapter-react';
import { PublicKey } from '@solana/web3.js';
import Link from 'next/link';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { explorerUrl } from '../core/env.ts';
import { usd as usdUnits } from '../core/errors.ts';
import type { Intent } from '../core/trade.ts';
import { useAppConfig, usePoll } from '../hooks/index.ts';
import type { Activity } from '../server/trades.ts';
import { type HoldingItem, readResults, useHoldings } from './holdings.ts';
import { TurfGrain } from './LitField.tsx';
import type { LiveMarket } from './live.ts';
import { type UiMarket, rangePrice } from './model.ts';
import { cents, glue, percent, rangeText, times, utc } from './numbers.ts';
import { PositionCard } from './Portfolio.tsx';
import { PositionSheets } from './PositionSheets.tsx';
import { settlementOf } from './positions.ts';
import { TradeDesk } from './TradeDesk.tsx';
import { TradeSheet, TxLink, useTradeDesk } from './trade.tsx';
import { shortKey } from './wallet.tsx';

export function MarketScreen({ market }: { market: UiMarket }) {
  return (
    <>
      <TurfGrain />
      <TradeDesk
        market={market}
        questionAs="h1"
        head={
          <Link className="back" href="/">
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M12 5 7 10l5 5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            All markets
          </Link>
        }
      >
        {(live) => <Under live={live} />}
      </TradeDesk>
    </>
  );
}

function Under({ live }: { live: LiveMarket }) {
  const { market } = live;
  const activity = useActivity(market.market);
  return (
    <>
      {market.market && <Yours live={live} />}
      {(live.phase === 'waiting' || live.phase === 'settled' || live.phase === 'void') && <Result live={live} activity={activity} />}
      <div className="mk-two">
        <Settles live={live} />
        <div>
          {live.account && <Pool account={live.account} />}
          {market.market && <Trades market={market} activity={activity} />}
        </div>
      </div>
      <Brackets live={live} />
      <OnSolana live={live} />
    </>
  );
}

function useActivity(market: string | null): Activity | null {
  const cfg = useAppConfig();
  const { landed } = useTradeDesk();
  const p = usePoll<Activity>(
    market
      ? async (signal) => {
          const r = await fetch(`${cfg.apiBase}/api/trades?market=${market}`, { signal });
          if (!r.ok) throw new Error(`trades: HTTP ${r.status}`);
          return (await r.json()) as Activity;
        }
      : null,
    15_000,
    [market],
  );
  const { refresh } = p;
  useEffect(() => {
    if (!landed) return;
    const t = setTimeout(refresh, 3_000);
    return () => clearTimeout(t);
  }, [landed, refresh]);
  return p.data;
}

export function Section({ id, title, sub, children }: { id: string; title: string; sub?: ReactNode; children: ReactNode }) {
  return (
    <section className="mk-sec" aria-labelledby={id}>
      <div className="sec-head">
        <h2 id={id}>{title}</h2>
        {sub && <p className="sec-sub">{sub}</p>}
      </div>
      {children}
    </section>
  );
}

export function Facts({ rows }: { rows: { k: ReactNode; v: ReactNode }[] }) {
  return (
    <dl className="facts">
      {rows.map((r, i) => (
        <div key={i}>
          <dt>{r.k}</dt>
          <dd>{r.v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Account({ id }: { id: string }) {
  const cfg = useAppConfig();
  return (
    <a href={explorerUrl(cfg, id, 'account')} target="_blank" rel="noreferrer">
      {shortKey(id)}
    </a>
  );
}

/** What the connected wallet holds on this market. Nothing at all when it holds nothing. */
function Yours({ live }: { live: LiveMarket }) {
  const h = useHoldings([live.market], live.now, live.market.market);
  const [acting, setActing] = useState<HoldingItem | null>(null);
  const find = useCallback((id: string) => h.items.find((i) => i.held.id === id), [h.items]);
  return (
    <>
      {h.items.length > 0 && (
        <Section id="mkYours" title="Your ranges here" sub="Read from Solana.">
          <ul className="pf-cards">
            {h.items.map((i) => (
              <li key={i.held.id}>
                <PositionCard item={i} slug={null} now={live.now} act={setActing} bare />
              </li>
            ))}
          </ul>
        </Section>
      )}
      <PositionSheets open={acting} live={find} onClose={() => setActing(null)} />
    </>
  );
}

/** What Jupiter's result accounts say about a market that has closed, by the program's own rules. */
function usePlan(account: MarketAccount | null, now: number): SettlementPlan | null {
  const { connection } = useConnection();
  const closed = !!account && account.status === STATUS_OPEN && now / 1000 >= Number(account.closeTs);
  const p = usePoll(closed ? async () => settlementOf(account!, await readResults(connection, account!), Math.floor(Date.now() / 1000)) : null, 15_000, [closed, connection]);
  return closed ? p.data : null;
}

function Result({ live, activity }: { live: LiveMarket; activity: Activity | null }) {
  const { market, account } = live;
  const cfg = useAppConfig();
  // on the test network our relay copies Jupiter's answer across; someone waiting on this page is a good reason to look
  usePoll(cfg.playMoney && live.phase === 'waiting' ? async (signal) => (await fetch(`${cfg.apiBase}/api/relay`, { signal, cache: 'no-store' })).json() : null, 60_000, [live.phase, market.market]);
  const plan = usePlan(account, live.now);
  const [open, setOpen] = useState(false);
  const refresh = live.refresh;
  const ready = plan?.action === 'settle' ? plan : null;
  const at = (k: number): string => rangeText(market.ladder, k, k);
  const intent = useCallback((): Intent | null => (ready && market.market ? { kind: 'settle', market: new PublicKey(market.market), bucket: ready.bucket, result: ready.result } : null), [ready, market.market]);
  const done = useCallback(
    () => {
      refresh();
      return { title: 'Settled.', lede: ready?.outcome === 'yes' ? glue(`It landed in ${rangeText(market.ladder, ready.bucket, ready.bucket)}. Everyone who held it can collect.`) : 'Everyone can take back what they paid.' };
    },
    [refresh, ready, market.ladder],
  );
  const end = activity?.end ?? null;

  if (live.phase === 'settled' && live.winner !== null)
    return (
      <Section id="mkResult" title={glue(`It landed in ${at(live.winner)}.`)} sub="Read from Jupiter Prediction's own result on Solana.">
        <Facts
          rows={[
            { k: 'The result that says so', v: <Account id={end?.result ?? account!.resultAccounts[live.winner]!.toBase58()} /> },
            ...(end ? [{ k: 'Settled here', v: <>{utc(end.at)}, <TxLink sig={end.tx}>see the transaction</TxLink></> }] : []),
            ...(market.sourceUrl ? [{ k: 'The question at its source', v: <a href={market.sourceUrl} target="_blank" rel="noreferrer">Polymarket</a> }] : []),
          ]}
        />
      </Section>
    );
  if (live.phase === 'void')
    return (
      <Section id="mkResult" title="This market was voided." sub="Nobody won and nobody lost.">
        <p className="mk-prose">
          {end?.reason === 255 ? 'No result arrived by its deadline.' : 'Jupiter Prediction resolved it as a split or a refund.'} Everyone who held a range gets back what they paid, fees included. If you held one, it is in <Link href="/portfolio">your portfolio</Link>.
        </p>
      </Section>
    );
  return (
    <Section id="mkResult" title={ready ? (ready.outcome === 'yes' ? glue(`The result is in: ${at(ready.bucket)}.`) : 'The result is in, with no single answer.') : 'Waiting for the result.'} sub={ready ? 'Nobody has settled this market yet. Anyone can.' : undefined}>
      {ready ? (
        <div className="mk-settle">
          <p className="mk-prose">
            Jupiter Prediction has written the result on Solana, in <Account id={ready.result.toBase58()} />. Settling points the program at it. The program checks the rest by itself, and it costs a fraction of a cent.
          </p>
          <button type="button" className="buy" onClick={() => setOpen(true)}>
            Settle this market
          </button>
        </div>
      ) : (
        <p className="mk-prose">
          The count ended {utc(market.closeTs * 1000)}. The question resolves at its source first; then Jupiter Prediction writes the result on Solana, and this market can settle.{' '}
          {account && `If no result settles it by ${utc(Number(account.settleDeadline) * 1000)}, everyone can take back what they paid, fees included.`}
        </p>
      )}
      <TradeSheet
        open={open}
        onClose={() => setOpen(false)}
        title="Settle this market"
        lede={market.title}
        rows={ready ? [{ label: 'It landed in', value: ready.outcome === 'yes' ? at(ready.bucket) : 'no single bracket', strong: true }, { label: 'Read from', value: <Account id={ready.result.toBase58()} /> }, { label: 'You pay', value: 'the network fee only' }] : []}
        intent={intent}
        confirm="Settle it"
        note="The program refuses any result that is not this market's own, so it cannot be settled wrongly."
        done={done}
      />
    </Section>
  );
}

function Settles({ live }: { live: LiveMarket }) {
  const { market } = live;
  const cfg = useAppConfig();
  return (
    <Section id="mkSettles" title="How this one settles">
      <p className="mk-prose">
        The answer is the one Jupiter Prediction writes on Solana for this question. Ballpark has no say in it: the program reads the winning bracket from Jupiter&rsquo;s own account and pays $1 for every share of a range that holds it.
      </p>
      {cfg.playMoney && (
        <p className="mk-prose">
          This is Solana&rsquo;s test network, where Jupiter Prediction does not exist. Here our relay copies its answer across from mainnet, and the program settles from the copy in the same way.
        </p>
      )}
      <Facts
        rows={[
          { k: 'The question at its source', v: market.sourceUrl ? <a href={market.sourceUrl} target="_blank" rel="noreferrer">{market.short}, on Polymarket</a> : market.short },
          { k: 'Trading stops', v: utc((market.closeTs - 600) * 1000) },
          { k: 'The count ends', v: utc(market.closeTs * 1000) },
          ...(live.account ? [{ k: 'Refunded if there is no result by', v: utc(Number(live.account.settleDeadline) * 1000) }] : []),
          { k: 'A share pays', v: '$1 if it lands in your range' },
        ]}
      />
    </Section>
  );
}

function Pool({ account }: { account: MarketAccount }) {
  const f = account.fees;
  return (
    <Section id="mkPool" title="The pool" sub="From the market's account.">
      <Facts
        rows={[
          { k: 'Money behind this market', v: usdUnits(account.cap + (account.netPremium > 0n ? account.netPremium : 0n)) },
          { k: 'Traded on Ballpark', v: `${usdUnits(account.volume)} in ${Number(account.trades)} trade${account.trades === 1n ? '' : 's'}` },
          { k: 'Most one trade can pay', v: usdUnits(f.maxTradeShares) },
          { k: 'The fee', v: `${f.baseFeeBps / 100}% of the fair price, plus ${f.narrowFeeBps / 100}% shared across your brackets` },
        ]}
      />
    </Section>
  );
}

function Trades({ market, activity }: { market: UiMarket; activity: Activity | null }) {
  return (
    <Section id="mkTrades" title="Recent trades" sub="From the program's own events.">
      {!activity ? (
        <p className="mk-prose">Reading them from Solana.</p>
      ) : activity.trades.length === 0 ? (
        <p className="mk-prose">None yet. The first one is yours to make.</p>
      ) : (
        <ol className="tape">
          {activity.trades.slice(0, 8).map((t, k) => (
            <li key={`${t.tx}-${k}`}>
              <span>{t.side === 'buy' ? 'Bought' : 'Sold'}</span>
              <span className="fig">{rangeText(market.ladder, t.lo, t.hi)}</span>
              <span>
                {usdUnits(BigInt(t.amount))} at {cents(t.pricePpm / 1e6)}
              </span>
              <TxLink sig={t.tx}>{utc(t.at)}</TxLink>
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}

/** Every bracket with its chance and what it pays alone: the whole ladder behind the curve. */
function Brackets({ live }: { live: LiveMarket }) {
  const { market, probs } = live;
  if (!probs) return null;
  const top = Math.max(...probs);
  return (
    <details className="mk-more">
      <summary>
        <h2>All {probs.length} brackets</h2>
        <span>The chance and the price of each one on its own</span>
      </summary>
      <div className="ladder-wrap">
        <table className="ladder">
          <thead>
            <tr>
              <th scope="col">Bracket</th>
              <th scope="col">Chance</th>
              <th scope="col" className="ladder-bar" aria-hidden="true" />
              <th scope="col">A share</th>
              <th scope="col">Pays</th>
              <th scope="col">Its result will be at</th>
            </tr>
          </thead>
          <tbody>
            {probs.map((p, k) => {
              const r = rangePrice(probs, k, k, live.fees);
              const id = live.account?.resultAccounts[k]?.toBase58() ?? market.resultAccounts[k];
              return (
                <tr key={k} className={live.winner === k ? 'is-won' : undefined}>
                  <th scope="row">{rangeText(market.ladder, k, k)}</th>
                  <td>{percent(p / 1e6)}</td>
                  <td className="ladder-bar" aria-hidden="true">
                    <i style={{ width: `${(p / top) * 100}%` }} />
                  </td>
                  <td>{cents(r.price)}</td>
                  <td>{times(r.multiple)}</td>
                  <td>{id ? <Account id={id} /> : '–'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function OnSolana({ live }: { live: LiveMarket }) {
  const { market } = live;
  const cfg = useAppConfig();
  return (
    <Section id="mkChain" title="On Solana" sub={market.market ? 'Open any of these in an explorer.' : undefined}>
      {market.market ? (
        <Facts
          rows={[
            { k: 'This market', v: <Account id={market.market} /> },
            { k: 'The vault that pays', v: <Account id={vaultPda().toBase58()} /> },
            { k: 'Ballpark’s settings', v: <Account id={configPda().toBase58()} /> },
            { k: 'The program', v: <Account id={BALLPARK_PROGRAM_ID.toBase58()} /> },
            { k: cfg.playMoney ? 'Where the copied results are' : 'Who decides the result', v: <>{cfg.playMoney ? '' : 'Jupiter Prediction, '}<Account id={JUPITER_PREDICTION_PROGRAM_ID.toBase58()} /></> },
          ]}
        />
      ) : (
        <p className="mk-prose">
          This market has no pool on Solana yet, so nothing here can be bought. Its curve and prices are real: they come from the same question on Jupiter Prediction, and they are what it will trade at when it opens.
        </p>
      )}
    </Section>
  );
}
