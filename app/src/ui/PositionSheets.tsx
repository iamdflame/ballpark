'use client';
// What an owner can do with a range: sell all or part of it while it trades, collect it once it has landed, take the
// refund of a void, close a losing one. Each is one transaction through TradeSheet, the same sheet and the same lock as
// a buy. The sheet keeps its own copy of the position, because a collected one is gone from the chain before the
// outcome has been read.
import { previewSell } from '@ballpark/sdk/program/index';
import { PublicKey } from '@solana/web3.js';
import { type ReactNode, useCallback, useRef, useState } from 'react';
import { sol, usd } from '../core/errors.ts';
import { DEFAULT_SLIPPAGE_BPS, type Intent, type Receipt, withSlippageDown } from '../core/trade.ts';
import type { HoldingItem } from './holdings.ts';
import { cents, rangeText } from './numbers.ts';
import { type Held, partOf } from './positions.ts';
import { type Outcome, TradeSheet } from './trade.tsx';

export const sharesText = (s: bigint): string => (Number(s) / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** "280–339", or the bracket numbers when nothing on this site knows the market. */
export const heldRange = (i: Pick<HoldingItem, 'held' | 'ui'>): string => (i.ui ? rangeText(i.ui.ladder, i.held.lo, i.held.hi) : i.held.lo === i.held.hi ? `bracket ${i.held.lo + 1}` : `brackets ${i.held.lo + 1}–${i.held.hi + 1}`);
/** The bracket where it landed, in words; null while nobody knows. */
export const landedText = (i: Pick<HoldingItem, 'held' | 'ui'>): string | null => (i.held.landed !== null && i.ui ? rangeText(i.ui.ladder, i.held.landed, i.held.landed) : null);

/** The label on the one button a position has, or null when there is nothing to do with it yet. */
export function actionOf(h: Held): string | null {
  switch (h.state) {
    case 'open':
      return 'Sell';
    case 'won':
      return `Collect ${usd(h.pays!)}`;
    case 'void':
      return `Refund ${usd(h.pays!)}`;
    case 'lost':
      return 'Close';
    default:
      return null;
  }
}

/**
 * One set of sheets for a whole page. `open` is the position being acted on, as it was when its button was pressed; that
 * fixes which sheet this is. `live` finds its latest reading, which the sheet follows until the position is gone.
 */
export function PositionSheets({ open, live, onClose }: { open: HoldingItem | null; live: (id: string) => HoldingItem | undefined; onClose: () => void }) {
  const shown = useRef<HoldingItem | null>(null);
  if (open) {
    const now = live(open.held.id);
    const before = shown.current?.held.id === open.held.id && shown.current.held.state === open.held.state ? shown.current : open;
    shown.current = now?.held.state === open.held.state ? now : before;
  }
  const item = shown.current;
  if (!item) return null;
  const Sheet = item.held.state === 'open' ? SellSheet : CollectSheet;
  return <Sheet key={`${item.held.state}-${item.held.id}`} open={open !== null} item={item} onClose={onClose} />;
}

const PARTS = [
  { label: 'A quarter', percent: 25 },
  { label: 'Half', percent: 50 },
  { label: 'All of it', percent: 100 },
] as const;

/** "12.5" shares to micro-shares; null when it is not a number of shares. */
export function parseShares(s: string): bigint | null {
  const m = s.trim().replace(/,/g, '').match(/^(\d{0,9})(?:\.(\d{0,6})\d*)?$/);
  if (!m || (!m[1] && !m[2])) return null;
  return BigInt(m[1] || '0') * 1_000_000n + BigInt((m[2] ?? '').padEnd(6, '0') || '0');
}

function SellSheet({ open, item, onClose }: { open: boolean; item: HoldingItem; onClose: () => void }) {
  const { held, account, curve, cannotSell } = item;
  const [percent, setPercent] = useState<number | null>(100);
  const [typed, setTyped] = useState('');
  const own = parseShares(typed);
  const shares = percent !== null ? partOf(held.shares, percent) : own === null ? 0n : own > held.shares ? held.shares : own;
  const whole = shares === held.shares;
  const price = account && curve && !cannotSell && shares > 0n ? previewSell(account.fees, curve.probs, held.lo, held.hi, shares) : null;
  const least = price ? withSlippageDown(price.amount, DEFAULT_SLIPPAGE_BPS) : null;
  const range = heldRange(item);
  const expected = price?.amount ?? null;
  // what was held when the sale started: once it lands, the position itself already shows what is left
  const before = useRef(held.shares);

  const intent = useCallback((): Intent | null => {
    if (expected === null || shares <= 0n) return null;
    before.current = held.shares;
    return { kind: 'sell', market: new PublicKey(held.market), lo: held.lo, hi: held.hi, shares, expectedProceeds: expected, label: range };
  }, [expected, shares, held, range]);

  const done = useCallback(
    (r: Receipt): Outcome => {
      const left = before.current > r.shares ? before.current - r.shares : 0n;
      return {
        title: 'Sold.',
        lede: `${usd(r.amount)} is in your wallet.`,
        rows: [
          { label: 'You sold', value: `${sharesText(r.shares)} shares` },
          ...(r.pricePpm !== null ? [{ label: 'Price', value: `${cents(Number(r.pricePpm) / 1e6)} a share` }] : []),
          { label: 'You got', value: usd(r.amount), strong: true },
          { label: 'You still hold', value: left > 0n ? `${sharesText(left)} shares of ${range}` : 'None of it' },
        ],
      };
    },
    [range],
  );

  return (
    <TradeSheet
      open={open}
      onClose={onClose}
      title={`Sell ${range}`}
      lede={
        <>
          {item.ui?.title} You hold {sharesText(held.shares)} shares. How many do you want to sell?
          <span className="chips sell-parts" role="group" aria-label="How much to sell">
            {PARTS.map((p) => (
              <button key={p.percent} type="button" className="chip" aria-pressed={percent === p.percent} onClick={() => setPercent(p.percent)}>
                {p.label}
              </button>
            ))}
            {percent !== null ? (
              <button type="button" className="chip" onClick={() => { setTyped(String(Number(shares) / 1e6)); setPercent(null); }}>
                Other
              </button>
            ) : (
              <label className="chip chip-input">
                <input autoFocus inputMode="decimal" enterKeyHint="done" aria-label="Shares to sell" value={typed} onFocus={(e) => e.currentTarget.select()} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} onChange={(e) => setTyped(e.target.value)} />
              </label>
            )}
          </span>
        </>
      }
      rows={[
        { label: 'You sell', value: `${sharesText(shares)} of ${sharesText(held.shares)} shares` },
        { label: 'Price now', value: price ? `${cents(Number(price.pricePpm) / 1e6)} a share` : 'None right now' },
        { label: 'You get', value: price ? usd(price.amount) : '–', strong: true },
        { label: 'The least you accept', value: least !== null ? usd(least) : '–' },
        ...(!whole && shares > 0n ? [{ label: 'You keep', value: `${sharesText(held.shares - shares)} shares` }] : []),
      ]}
      intent={intent}
      confirm={percent === 100 || whole ? `Sell ${range}` : percent === 50 ? `Sell half of ${range}` : percent === 25 ? `Sell a quarter of ${range}` : `Sell ${sharesText(shares)} shares`}
      note={cannotSell ?? (shares <= 0n ? 'Pick how many shares to sell.' : 'This is the pool’s price now. If it falls below the least you accept while you sign, nothing is sold.')}
      done={done}
    />
  );
}

function CollectSheet({ open, item, onClose }: { open: boolean; item: HoldingItem; onClose: () => void }) {
  const { held } = item;
  const range = heldRange(item);
  const landed = landedText(item);
  const pays = held.pays ?? 0n;
  const intent = useCallback(
    (): Intent => ({ kind: 'redeem', market: new PublicKey(held.market), lo: held.lo, hi: held.hi, ...(held.settleFirst ? { settleFirst: { bucket: held.settleFirst.bucket, result: new PublicKey(held.settleFirst.result) } } : {}) }),
    [held],
  );
  const words: Record<'won' | 'void' | 'lost', { title: string; lede: ReactNode; confirm: string; money: { label: string; value: string }; outcome: (r: Receipt) => Omit<Outcome, 'rows'> }> = {
    won: {
      title: `Collect ${usd(pays)}`,
      lede: `It landed in ${landed}, inside your ${range}. Each share pays $1.`,
      confirm: `Collect ${usd(pays)}`,
      money: { label: 'You get', value: usd(pays) },
      outcome: (r) => ({ title: `${usd(r.amount)} is yours.`, lede: `It landed in ${landed}. You were in the ballpark.` }),
    },
    void: {
      title: `Refund ${usd(pays)}`,
      lede: 'This market has no single answer, so everyone gets back what they paid, fees included.',
      confirm: `Refund ${usd(pays)}`,
      money: { label: 'You get back', value: usd(pays) },
      outcome: (r) => ({ title: `${usd(r.amount)} is back.`, lede: 'What you paid for this range is in your wallet, fees included.' }),
    },
    lost: {
      title: `Close ${range}`,
      lede: `It landed in ${landed}, outside ${range} this time. Closing it returns the deposit its account has held.`,
      confirm: `Close ${range}`,
      money: { label: 'You get back', value: sol(held.deposit) },
      outcome: () => ({ title: 'Closed.', lede: `Your ${sol(held.deposit)} deposit is back in your wallet.` }),
    },
  };
  const w = words[held.state === 'won' || held.state === 'void' ? held.state : 'lost'];
  const done = (r: Receipt): Outcome => ({
    ...w.outcome(r),
    rows: [
      { label: 'Range', value: range },
      { label: 'You paid', value: usd(held.paid) },
      { label: held.state === 'lost' ? 'Deposit returned' : 'In your wallet', value: held.state === 'lost' ? sol(held.deposit) : usd(r.amount), strong: true },
    ],
  });
  return (
    <TradeSheet
      open={open}
      onClose={onClose}
      title={w.title}
      lede={w.lede}
      rows={[
        { label: 'Shares', value: sharesText(held.shares) },
        { label: 'You paid', value: usd(held.paid) },
        ...(held.state === 'lost' ? [{ label: 'It pays', value: '$0.00' }] : []),
        { ...w.money, strong: true },
        ...(held.state === 'won' || held.state === 'void' ? [{ label: 'And your account deposit', value: sol(held.deposit) }] : []),
      ]}
      intent={intent}
      confirm={w.confirm}
      immediate
      note={held.settleFirst ? 'Nobody has settled this market yet. This settles it from Jupiter’s result and pays you in the same transaction.' : 'Only you can collect this, and only once.'}
      done={done}
    />
  );
}
