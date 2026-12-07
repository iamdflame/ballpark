'use client';
// How much to put in: three amounts, or your own. The return, the shares and Buy follow on the same frame.
import { useRef, useState } from 'react';
import { usd } from './numbers.ts';

const AMOUNTS = [10, 25, 100] as const;

/** "12.5" to USDC units; null when it is not an amount. */
export function parseStake(s: string): bigint | null {
  const m = s.trim().replace(/^\$/, '').replace(/,/g, '').match(/^(\d{0,7})(?:\.(\d{0,2})\d*)?$/);
  if (!m || (!m[1] && !m[2])) return null;
  return BigInt(m[1] || '0') * 1_000_000n + BigInt((m[2] ?? '').padEnd(2, '0') || '0') * 10_000n;
}

/** $25, or $12.50 when there are cents. */
export const stakeText = (v: bigint): string => usd(Number(v) / 1e6, v % 1_000_000n === 0n ? 0 : 2);

export function StakePicker({ value, onChange }: { value: bigint; onChange: (v: bigint) => void }) {
  const [own, setOwn] = useState<bigint | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const before = useRef(value);
  const custom = useRef<HTMLInputElement>(null);
  const isOwn = own !== null && own === value;

  const start = () => {
    if (draft !== null) return;
    before.current = value;
    setDraft(own === null ? '' : String(Number(own) / 1e6));
  };
  const finish = (keep: boolean) => {
    if (draft === null) return;
    const v = parseStake(draft);
    if (keep && v) {
      setOwn(v);
      onChange(v);
    } else onChange(before.current); // nothing typed, or Escape: back to the last amount
    setDraft(null);
    custom.current?.focus({ preventScroll: true });
  };

  return (
    <fieldset className="chips">
      <legend className="sr-only">How much to put in</legend>
      {AMOUNTS.map((a) => {
        const v = BigInt(a) * 1_000_000n;
        return (
          <label key={a} className="chip">
            <input type="radio" name="stake" value={a} checked={draft === null && !isOwn && value === v} onChange={() => { setOwn(null); onChange(v); }} />
            <span>${a}</span>
          </label>
        );
      })}
      <span className="chip-own">
        <label className="chip">
          <input
            ref={custom}
            type="radio"
            name="stake"
            value="custom"
            checked={draft !== null || isOwn}
            onChange={start}
            onClick={start}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                start();
              }
            }}
          />
          <span>{isOwn ? stakeText(own) : 'Custom'}</span>
        </label>
        {draft !== null && (
          <span className="chip-edit">
            $
            <input
              type="text"
              autoFocus
              inputMode="decimal"
              enterKeyHint="done"
              autoComplete="off"
              maxLength={9}
              aria-label="Your own amount, in dollars"
              value={draft}
              onFocus={(e) => e.currentTarget.select()}
              onBlur={() => finish(true)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === 'Escape') {
                  e.preventDefault();
                  finish(e.key === 'Enter');
                }
              }}
              onChange={(e) => {
                const t = e.target.value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1').replace(/(\.\d\d)\d+/, '$1');
                setDraft(t);
                const v = parseStake(t);
                if (v) onChange(v);
              }}
            />
          </span>
        )}
      </span>
    </fieldset>
  );
}
