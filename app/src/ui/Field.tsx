'use client';
// The design's chart (src/field/field.js) as a React component. The server draws the same curve as a plain SVG, so the
// field is on screen before any script runs; the live canvas then takes its place. React never touches what is inside
// the live field: it only passes new prices, ranges and light in, and hears changes back on the same frame.
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { FloodlightField, type ChangeReason, type RangeIdx } from '../field/field.js';
import type { FieldMarket } from './model.ts';

const useIsoLayout = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export interface FieldProps {
  market: FieldMarket;
  range: RangeIdx;
  label: string;
  onChange?: (range: RangeIdx, why: ChangeReason) => void;
  onCommit?: (range: RangeIdx) => void;
  /** Elements the floating multiple must not cover. */
  avoid?: () => (Element | null)[];
  /** Draw the beam from the lamps at the top of the page (the one big field of a screen). */
  beam?: boolean;
  /** 1 is full light; lower while waiting for a result or a price. */
  light?: number;
  /** The bracket where the number landed, once the market has settled. */
  landed?: number | null;
  /** Play the arrival once (home page, first visit). */
  intro?: boolean;
}

export function Field({ market, range, label, onChange, onCommit, avoid, beam = true, light = 1, landed = null, intro = false }: FieldProps) {
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<FloodlightField | null>(null);
  const live = useRef({ onChange, onCommit, avoid, market, range });
  live.current = { onChange, onCommit, avoid, market, range };
  const still = useMemo(() => <StillField market={market} range={range} />, [market.slug]); // eslint-disable-line react-hooks/exhaustive-deps

  useIsoLayout(() => {
    const el = root.current;
    if (!el) return;
    const host = document.createElement('div');
    let canvas: HTMLCanvasElement | null = null;
    if (beam) {
      canvas = document.createElement('canvas');
      canvas.className = 'beam';
      canvas.setAttribute('aria-hidden', 'true');
      document.body.insertBefore(canvas, document.querySelector('.nav'));
    }
    el.appendChild(host);
    const narrow = window.matchMedia('(max-width: 699px)');
    const f = new FloodlightField(host, {
      market: live.current.market,
      range: live.current.range,
      beam: canvas ? { canvas, source: (w) => (narrow.matches ? { x: w * 0.5, y: -90 } : { x: w * 0.5, y: 22 }) } : undefined,
      avoid: () => live.current.avoid?.() ?? [],
      onChange: (v, why) => live.current.onChange?.(v, why),
      onCommit: (v) => live.current.onCommit?.(v),
    });
    field.current = f;
    el.classList.add('is-live');
    return () => {
      f.destroy();
      host.remove();
      canvas?.remove();
      el.classList.remove('is-live');
      field.current = null;
    };
    // a different question is a different field; new prices for the same one are passed in below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [market.slug, beam]);

  useIsoLayout(() => {
    if (!intro || !field.current) return;
    document.body.classList.add('intro');
    field.current.playIntro();
    return () => document.body.classList.remove('intro');
  }, [intro]);

  useEffect(() => {
    const f = field.current;
    if (!f) return;
    f.updateMarket(market);
  }, [market]);

  useEffect(() => {
    const f = field.current;
    if (!f) return;
    const [a, b] = f.getRange();
    if (a !== range[0] || b !== range[1]) f.setRange(range);
  }, [range]);

  useEffect(() => field.current?.setDim(1 - light), [light, market.slug]);
  // a page that opens on a settled market shows where it landed at once; one that settles while open gets the sweep
  const opened = useRef(true);
  useEffect(() => {
    field.current?.setLanded(landed, { instant: opened.current });
    const t = setTimeout(() => (opened.current = false), 4_000);
    return () => clearTimeout(t);
  }, [landed, market.slug]);

  return (
    <div ref={root} className="field" role="group" aria-label={label}>
      {still}
    </div>
  );
}

/** The curve without a script: what the server sends, and what stays if scripts never run. */
function StillField({ market, range }: { market: FieldMarket; range: RangeIdx }) {
  const W = 1000;
  const H = 300;
  const c = FloodlightField.curve(market, W, H, 2);
  const id = `still-${market.slug}`;
  const x = (k: number) => c.L[k]!;
  return (
    <div className="field-still" aria-hidden="true">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        <defs>
          <clipPath id={id}>
            <path d={c.area} />
          </clipPath>
        </defs>
        <g clipPath={`url(#${id})`}>
          <rect className="mini-turf" width={W} height={H} />
          {market.buckets.map((_, k) => (k % 2 ? null : <rect key={k} className="still-stripe" x={x(k)} width={c.R[k]! - x(k)} height={H} />))}
          <rect className="mini-lit" x={x(range[0])} width={c.R[range[1]]! - x(range[0])} height={H} />
        </g>
        <path className="still-edge" d={c.edge} vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}
