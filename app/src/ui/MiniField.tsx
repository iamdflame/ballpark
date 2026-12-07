// The small curve on a card, lit where `range` is. No script: it renders on the server, and inside any screen.
import type { CSSProperties } from 'react';
import { FloodlightField, type RangeIdx } from '../field/field.js';
import type { FieldMarket } from './model.ts';

export function MiniField({ market, range, width = 168, height = 44, landed = null, state = 'open', style }: {
  market: Pick<FieldMarket, 'slug' | 'buckets'>;
  range: RangeIdx;
  width?: number;
  height?: number;
  landed?: number | null;
  state?: 'open' | 'waiting' | 'won' | 'lost' | 'void';
  style?: CSSProperties;
}) {
  const c = FloodlightField.curve(market, width, height, 3);
  const id = `mini-${market.slug}-${range.join('-')}-${state}`;
  return (
    <svg className={`mini mini-${state}`} viewBox={`0 0 ${width} ${height}`} width={width} height={height} aria-hidden="true" style={style}>
      <defs>
        <clipPath id={id}>
          <path d={c.area} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${id})`}>
        <rect className="mini-turf" width={width} height={height} />
        <g className="mini-stripe">{market.buckets.map((_, k) => (k % 2 ? null : <rect key={k} x={c.L[k]} y={0} width={c.R[k]! - c.L[k]!} height={height} />))}</g>
        <rect className="mini-lit" x={c.L[range[0]]} width={c.R[range[1]]! - c.L[range[0]]!} height={height} />
        {landed !== null && <rect className="mini-landed" x={c.L[landed]} width={Math.max(c.R[landed]! - c.L[landed]!, 2)} height={height} />}
      </g>
      <path className="mini-edge" d={c.edge} />
      <rect className="mini-base" y={c.base} width={width} height={1} />
    </svg>
  );
}
