// A range somebody holds, drawn on its market's own field and lit by what has happened to it: the same turf, stakes and
// light as the trading screen, still and without a script, so it renders on the server and inside any list. The state
// decides the light (the trading screen's chart follows the same rules):
//   open     your band is lit, your stakes planted and labelled
//   waiting  the lamps are down: a low wash over the whole field, your band in chalk
//   won      the beam stands on the bracket where it landed, inside your band, and the whole band is lit
//   lost     the beam stands on the bracket where it landed; your band is in chalk, unlit
//   void     house lights: an even, soft wash and no beam
//   dark     nobody's range: the curve alone
// The drawing is as wide as its box and exactly `head + rise + ground` pixels high; only x is stretched, so lines stay
// crisp at any width.
import { useId } from 'react';
import { FloodlightField, type RangeIdx } from '../field/field.js';
import type { FieldMarket } from './model.ts';

export type LitState = 'open' | 'waiting' | 'won' | 'lost' | 'void' | 'dark';
const W = 1000;
/** Pixels of turf in front of the curve: the labels are written on it. */
const GROUND = 38;

/**
 * The curve's height at x, from the paths FloodlightField.curve draws: cubic pieces whose handles sit at thirds, so x is
 * even in t. An open-ended bracket is a block beside the curve; `caps` are those blocks' edges and tops.
 */
export function edgeHeight(edge: string, caps: readonly { l: number; r: number; y: number }[] = []): (x: number) => number {
  const at = edge.indexOf('C');
  const start = edge.slice(0, at).split(/[ML]/).at(-1)!;
  let [x0, y0] = start.split(',').map(Number) as [number, number];
  const pieces = [...edge.matchAll(/C([-\d.,]+)/g)].map((m) => {
    const [, y1, , y2, x3, y3] = m[1]!.split(',').map(Number) as [number, number, number, number, number, number];
    const piece = { x0, y0, y1, y2, x3, y3 };
    [x0, y0] = [x3, y3];
    return piece;
  });
  return (x) => {
    const cap = caps.find((c) => x >= c.l - 1 && x <= c.r + 1);
    if (cap) return cap.y;
    const p = pieces.find((q) => x <= q.x3) ?? pieces.at(-1)!;
    const t = p.x3 === p.x0 ? 0 : Math.max(0, Math.min(1, (x - p.x0) / (p.x3 - p.x0)));
    const u = 1 - t;
    return u * u * u * p.y0 + 3 * u * u * t * p.y1 + 3 * u * t * t * p.y2 + t * t * t * p.y3;
  };
}

const pct = (x: number): string => `${((x / W) * 100).toFixed(3)}%`;
/** Keeps a label centred on x inside the box: near an edge it lines up with the edge instead. */
const anchor = (x: number): string => (x < 40 ? 'translateX(0)' : x > W - 40 ? 'translateX(-100%)' : 'translateX(-50%)');

export interface LitFieldProps {
  market: Pick<FieldMarket, 'buckets' | 'points' | 'startText' | 'endText' | 'rangeText'>;
  range: RangeIdx | null;
  state: LitState;
  landed?: number | null;
  /** A caption and a figure in the light: over the band, or over the bracket where it landed. */
  float?: { k: string; v: string } | null;
  /** Pixels above the curve, for the light and what floats in it. */
  head?: number;
  /** Pixels from the ground to the curve's highest point. */
  rise?: number;
  className?: string;
}

export function LitField({ market, range, state, landed = null, float = null, head = 64, rise = 96, className = '' }: LitFieldProps) {
  const id = `lf${useId().replace(/[^\w-]/g, '')}`;
  const c = FloodlightField.curve(market, W, rise + 1, 2);
  const { L, R } = c;
  const n = market.buckets.length;
  const base = head + c.base;
  const H = base + GROUND;
  const most = Math.max(1e-9, ...market.buckets.map((b) => b.p));
  const caps = market.buckets.flatMap((b, k) => (b.open && (k === 0 ? L[1]! - R[0]! : L[k]! - (R[k - 1] ?? 0)) > 0.01 ? [{ l: L[k]!, r: R[k]!, y: c.base - Math.max(1, (b.p / most) * (c.base - 2)) }] : []));
  const y = edgeHeight(c.edge, caps);
  const span = (a: number, b: number): [number, number] => [L[a]!, R[b]!];
  const band = range ? span(range[0], range[1]) : null;
  const spot = landed !== null && (state === 'won' || state === 'lost') ? span(landed, landed) : null;
  const lit = state === 'open' || state === 'won' ? band : null;
  const glow = spot ?? lit;
  const top = ([a, b]: [number, number]): number => head + Math.min(...Array.from({ length: 25 }, (_, k) => y(a + ((b - a) * k) / 24)));
  const floatOn = spot ?? band;
  const narrow = band !== null && band[1] - band[0] < W * 0.3;
  // one-value brackets (3.1%) are named at their centres, as on the big field
  const tagAt = (k: number, edge: number) => (market.points ? (L[k]! + R[k]!) / 2 : edge);
  const stripes = (cls: string, y0: number, h: number) => market.buckets.map((_, k) => <rect key={k} className={`${cls}-${k % 2 ? 'b' : 'a'}`} x={L[k]} y={y0} width={R[k]! - L[k]! + (k < n - 1 && L[k + 1] === R[k] ? 0.6 : 0)} height={h} />);
  // turf falls away into the night with distance from the light
  const centre = glow ? (glow[0] + glow[1]) / 2 / W : 0.5;

  const turf = (cls: string) => (
    <>
      <g clipPath={`url(#${id}a)`}>{stripes(cls, 0, base)}</g>
      <g mask={`url(#${id}g)`}>{stripes(cls, base, GROUND)}</g>
    </>
  );

  return (
    <div className={`lf lf-${state} ${className}`} aria-hidden="true" style={{ height: H }}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        <defs>
          <clipPath id={`${id}a`}>
            <path d={c.area} transform={`translate(0 ${head})`} />
          </clipPath>
          {lit && (
            <clipPath id={`${id}b`}>
              <rect x={lit[0]} width={lit[1] - lit[0]} height={H} />
            </clipPath>
          )}
          {spot && (
            <clipPath id={`${id}s`}>
              <rect x={spot[0]} width={spot[1] - spot[0]} height={H} />
            </clipPath>
          )}
          <linearGradient id={`${id}f`} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={base} y2={H}>
            <stop offset="0" stopColor="#fff" stopOpacity=".86" />
            <stop offset=".35" stopColor="#fff" stopOpacity=".5" />
            <stop offset="1" stopColor="#fff" stopOpacity="0" />
          </linearGradient>
          <mask id={`${id}g`} maskUnits="userSpaceOnUse" x="0" y={base} width={W} height={GROUND}>
            <rect x="0" y={base} width={W} height={GROUND} fill={`url(#${id}f)`} />
          </mask>
          <linearGradient id={`${id}d`} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={head} y2={base}>
            <stop className="lf-deep-0" offset=".2" />
            <stop className="lf-deep-1" offset="1" />
          </linearGradient>
          <linearGradient id={`${id}n`} x1="0" x2="1" y1="0" y2="0">
            {Array.from({ length: 11 }, (_, k) => {
              const d = Math.max(0, Math.abs(k / 10 - centre) - 0.06);
              return <stop key={k} className="lf-far" offset={k / 10} stopOpacity={(0.42 * Math.min(1, d / 0.46)).toFixed(3)} />;
            })}
          </linearGradient>
          <linearGradient id={`${id}l`} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={head - 8} y2={base}>
            <stop className="lf-warm-0" offset="0" />
            <stop className="lf-warm-1" offset=".32" />
            <stop className="lf-warm-2" offset="1" />
          </linearGradient>
          {spot && (
            <linearGradient id={`${id}c`} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0" y2={base}>
              <stop className="lf-beam-0" offset="0" />
              <stop className="lf-beam-1" offset={Math.max(0.1, top(spot) / base).toFixed(3)} />
              <stop className="lf-beam-2" offset="1" />
            </linearGradient>
          )}
        </defs>

        {spot && <Beam spot={spot} base={base} H={H} fill={`url(#${id}c)`} />}
        <g className="lf-turf">{turf('lf-shade')}</g>
        {glow && state !== 'waiting' && (
          <g clipPath={`url(#${id}a)`}>
            <rect width={W} height={base} fill={`url(#${id}n)`} />
          </g>
        )}
        {[lit && 'b', spot && 's'].map(
          (k) =>
            k && (
              <g key={k} clipPath={`url(#${id}${k})`}>
                {turf('lf-lit')}
                <rect clipPath={`url(#${id}a)`} width={W} height={base} fill={`url(#${id}l)`} />
              </g>
            ),
        )}
        <g clipPath={`url(#${id}a)`}>
          {(state === 'waiting' || state === 'void') && <rect className="lf-wash" width={W} height={base} />}
          <rect width={W} height={base} fill="url(#turf-grain)" />
          <rect width={W} height={base} fill={`url(#${id}d)`} />
        </g>
        <g transform={`translate(0 ${head})`} fill="none">
          <path className="lf-halo" d={c.edge} vectorEffect="non-scaling-stroke" />
          <path className="lf-edge" d={c.edge} vectorEffect="non-scaling-stroke" />
        </g>
        {[lit && 'b', spot && 's'].map(
          (k) =>
            k && (
              <g key={k} clipPath={`url(#${id}${k})`}>
                <g transform={`translate(0 ${head})`} fill="none">
                  <path className="lf-glow" d={c.edge} vectorEffect="non-scaling-stroke" />
                  <path className="lf-glow-2" d={c.edge} vectorEffect="non-scaling-stroke" />
                  <path className="lf-edge-lit" d={c.edge} vectorEffect="non-scaling-stroke" />
                </g>
              </g>
            ),
        )}
        <rect className="lf-base" y={base} width={W} height={1} />
        {band && !lit && <rect className="lf-chalk" x={band[0]} y={base - 0.5} width={band[1] - band[0]} height={2} />}
      </svg>
      {band?.map((x, k) => {
        const t = head + y(x) - 13;
        return (
          <span key={k} className="lf-stake" style={{ left: pct(x), top: t, height: base - t }}>
            <i />
          </span>
        );
      })}
      {spot && <span className="lf-ball" style={{ left: pct((spot[0] + spot[1]) / 2), top: base }} />}
      {float && floatOn && (
        <span className="lf-float" style={{ left: `clamp(56px, ${pct((floatOn[0] + floatOn[1]) / 2)}, calc(100% - 56px))`, bottom: H - Math.min(top(floatOn), ...(band && spot ? band.map((x) => head + y(x) - 13) : [])) + 20 }}>
          <span>{float.k}</span>
          <span className="fig">{float.v}</span>
        </span>
      )}
      {range && band && (
        <div className="lf-axis" style={{ top: base }}>
          {narrow ? (
            <Tag x={(band[0] + band[1]) / 2} text={market.rangeText(range[0], range[1])} />
          ) : (
            <>
              <Tag x={tagAt(range[0], band[0])} text={market.startText(range[0])} />
              <Tag x={tagAt(range[1], band[1])} text={market.endText(range[1])} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

const Tag = ({ x, text }: { x: number; text: string }) => (
  <span className="fig lf-tag" style={{ left: pct(x), transform: anchor(x) }}>
    {text}
  </span>
);

/** A cone from a lamp high above the box, standing on the bracket where the number landed. */
function Beam({ spot: [a, b], base, H, fill }: { spot: [number, number]; base: number; H: number; fill: string }) {
  const mid = (a + b) / 2;
  const lamp = mid + (W / 2 - mid) * 0.22;
  const y0 = -H * 1.35;
  const at = (x: number, from: number) => (from + (x - from) * (-y0 / (base - y0))).toFixed(1);
  return (
    <g className="lf-beam">
      {[30, 22, 15, 9, 4, 0].map((spread) => {
        const w = Math.max(8, (b - a) * 0.22) / 2 + spread * 0.3;
        // cut at the top of the box, where the light has faded to nothing
        return <polygon key={spread} fill={fill} points={`${at(a - spread, lamp - w)},0 ${at(b + spread, lamp + w)},0 ${(b + spread).toFixed(1)},${base} ${(a - spread).toFixed(1)},${base}`} />;
      })}
    </g>
  );
}

/**
 * The grain of mown turf, shared by every LitField on a page: short upright blades, some lighter and some darker. Put it
 * once anywhere on a page that draws them.
 */
export function TurfGrain() {
  let r = 11;
  const rnd = () => (r = (r * 16_807) % 2_147_483_647) / 2_147_483_647;
  const blades = Array.from({ length: 150 }, () => ({ x: rnd() * 150, y: rnd() * 110, h: 1.4 + rnd() * 3.6, light: rnd() > 0.55, o: rnd() }));
  return (
    <svg className="sr-only" aria-hidden="true" focusable="false" width="0" height="0">
      <defs>
        <pattern id="turf-grain" width="150" height="110" patternUnits="userSpaceOnUse">
          {blades.map((b, k) => (
            <rect key={k} className={b.light ? 'lf-blade' : 'lf-blade-dark'} x={b.x.toFixed(1)} y={b.y.toFixed(1)} width="1" height={b.h.toFixed(1)} opacity={(b.light ? 0.06 + b.o * 0.12 : 0.1 + b.o * 0.24).toFixed(2)} />
          ))}
        </pattern>
      </defs>
    </svg>
  );
}
