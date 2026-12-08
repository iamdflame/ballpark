// How a ladder's numbers read on screen: "280–339", "$34K–40K", "3.1–3.3%", "44.0–49.9", "under 20", "580 or more".
// The edges are the program's own half-open brackets [lower, upper), as integers scaled by 10^decimals. What the last
// number of a range is depends on what is being counted:
//   points             each bracket is one value (3.1%, 18°C, 7 earthquakes): a range ends on its last value
//   ranges-discrete    whole steps (280–299 posts, 44.0–46.9): a range ends one step below the next bracket
//   ranges-continuous  amounts (dollars, vote share): a range ends on the edge itself

export type LadderMode = 'points' | 'ranges-discrete' | 'ranges-continuous';

export interface LadderBucket {
  lower: number | null;
  upper: number | null;
}

export interface Ladder {
  unit: string | null;
  decimals: number;
  mode: LadderMode;
  buckets: readonly LadderBucket[];
}

/** One formatter for each number of decimals, made once: making one costs far more than using it. */
const formats = new Map<string, Intl.NumberFormat>();
function grouped(x: number, min: number, max: number): string {
  const key = `${min}:${max}`;
  let f = formats.get(key);
  if (!f) formats.set(key, (f = new Intl.NumberFormat('en-US', { minimumFractionDigits: min, maximumFractionDigits: max })));
  return f.format(x);
}

const MINUS = '\u2212';
const DASH = '\u2013';

/** The shortest form of `n` that loses nothing: 34000 → "34K", 1250000 → "1.25M", 1.375e12 → "1.375T", 450500 → "450,500". */
function compact(n: number): { text: string; mag: string } {
  const a = Math.abs(n);
  for (const [size, mag, places] of [[1e12, 'T', 3], [1e9, 'B', 2], [1e6, 'M', 2], [1e3, 'K', 2]] as const) {
    if (a < size || (mag === 'K' && a < 10_000)) continue;
    const x = Math.round((a / size) * 1e6) / 1e6;
    const s = String(x);
    if ((s.split('.')[1]?.length ?? 0) <= places) return { text: s, mag };
  }
  return { text: grouped(a, 0, 6), mag: '' };
}

/** One value without its unit: the number as it sits on an axis or inside a range. `v` is the scaled integer. */
function bare(l: Ladder, v: number): { text: string; mag: string; negative: boolean } {
  const x = v / 10 ** l.decimals;
  const negative = x < 0;
  if (l.unit === 'USD' || l.unit === 'GBP' || l.unit === 'EUR') {
    if (Math.abs(x) >= 10_000) return { ...compact(x), negative };
    const whole = Number.isInteger(x) && l.decimals === 0;
    return { text: grouped(Math.abs(x), whole ? 0 : 2, whole ? 3 : 2), mag: '', negative };
  }
  if (l.decimals >= 2) return { text: String(Math.round(Math.abs(x) * 10 ** l.decimals) / 10 ** l.decimals), mag: '', negative }; // 1.5, 1.25
  if (l.decimals === 1) return { text: Math.abs(x).toFixed(1), mag: '', negative };
  return Math.abs(x) >= 100_000 ? { ...compact(x), negative } : { text: grouped(Math.abs(x), 0, 3), mag: '', negative };
}

const PREFIX: Record<string, string> = { USD: '$', GBP: '£', EUR: '€' };
export const prefixOf = (l: Ladder): string => PREFIX[l.unit ?? ''] ?? '';
export const suffixOf = (l: Ladder): string => (l.unit === '%' || l.unit === '°C' || l.unit === '°F' ? l.unit : '');

/** One value with its unit: "$34K", "3.1%", "18°C", "280". */
export function valueText(l: Ladder, v: number): string {
  const b = bare(l, v);
  return `${b.negative ? MINUS : ''}${prefixOf(l)}${b.text}${b.mag}${suffixOf(l)}`;
}

/** The step between values of a points ladder (25 for a Fed rate in 0.25% steps), from its first closed bracket. */
export function stepOf(l: Ladder): number {
  const c = l.buckets.find((b) => b.lower !== null && b.upper !== null);
  return c ? c.upper! - c.lower! : 1;
}

/** The last value inside bracket `k`'s upper edge, as people say it. */
function lastValue(l: Ladder, k: number): number {
  const b = l.buckets[k]!;
  if (l.mode === 'points') return b.lower ?? b.upper! - stepOf(l);
  return l.mode === 'ranges-discrete' ? b.upper! - 1 : b.upper!;
}

/** The left edge of a range: "280", "$34K", or "under 20" when the range has no lower end. */
export function startText(l: Ladder, i: number): string {
  const b = l.buckets[i]!;
  if (b.lower !== null) return valueText(l, b.lower);
  return l.mode === 'points' ? `${valueText(l, b.upper! - stepOf(l))} or less` : `under ${valueText(l, b.upper!)}`;
}

/** The right edge of a range: "339", "$40K", or "580+" when the range has no upper end. */
export function endText(l: Ladder, j: number): string {
  const b = l.buckets[j]!;
  return b.upper === null ? `${valueText(l, b.lower!)}+` : valueText(l, lastValue(l, j));
}

/** A range of brackets in words, without its noun: the label on Buy. */
export function rangeText(l: Ladder, i: number, j: number): string {
  const A = l.buckets[i]!;
  const B = l.buckets[j]!;
  if (A.lower === null && B.upper === null) return 'any number';
  if (A.lower === null) return l.mode === 'points' ? `${valueText(l, lastValue(l, j))} or less` : `under ${valueText(l, B.upper!)}`;
  if (B.upper === null) return `${valueText(l, A.lower)} or more`;
  const from = A.lower;
  const to = lastValue(l, j);
  if (from === to) return valueText(l, from);
  if (from < 0 || to < 0) return `${valueText(l, from)} to ${valueText(l, to)}`;
  const a = bare(l, from);
  const b = bare(l, to);
  const pre = prefixOf(l);
  // "$34K–40K", but "$900K–$1.2M": the first number keeps its own magnitude when they differ
  if (a.mag !== b.mag) return `${pre}${a.text}${a.mag}${DASH}${pre}${b.text}${b.mag}${suffixOf(l)}`;
  return `${pre}${a.text}${pre ? a.mag : ''}${DASH}${b.text}${b.mag}${suffixOf(l)}`;
}

/** A range inside a sentence never breaks at its dash ("300–" at the end of a line, "359" on the next). */
export const glue = (s: string): string => s.replace(/–(?=\S)/g, '–⁠');

/** The crowd's centre, the 50/50 point of the curve, rounded to suit the brackets: "about 330", "over $400M". */
export function centreText(l: Ladder, p: readonly number[]): { how: 'about' | 'over' | 'under' | ''; value: string } {
  let c = 0;
  for (let k = 0; k < l.buckets.length; k++) {
    const b = l.buckets[k]!;
    const q = p[k] ?? 0;
    if (c + q >= 0.5 && q > 0) {
      if (b.upper === null) return { how: l.mode === 'points' ? 'about' : 'over', value: valueText(l, b.lower!) };
      if (b.lower === null) return { how: l.mode === 'points' ? 'about' : 'under', value: valueText(l, l.mode === 'points' ? b.upper! - stepOf(l) : b.upper!) };
      if (l.mode === 'points') return { how: 'about', value: valueText(l, b.lower) };
      const w = b.upper - b.lower;
      const v = b.lower + ((0.5 - c) / q) * w;
      const step = [1, 2, 5, 10, 20, 50, 100, 200, 500].map((s) => s * 10 ** Math.max(0, Math.floor(Math.log10(w)) - 1)).filter((s) => s <= w / 2).pop() ?? 1;
      return { how: 'about', value: valueText(l, Math.round(v / step) * step) };
    }
    c += q;
  }
  return { how: '', value: '' };
}

export function usd(x: number, dp?: number): string {
  const d = dp ?? (Math.abs(x) >= 1000 ? 0 : 2);
  return `$${grouped(x, d, d)}`;
}
export const cents = (p: number): string => `${p * 100 < 10 ? (p * 100).toFixed(1) : Math.round(p * 100)}¢`;
export const percent = (p: number): string => `${(p * 100).toFixed(p < 0.1 ? 1 : 0)}%`;
export const times = (x: number): string => `${x < 10 ? x.toFixed(2) : x.toFixed(1)}×`;
/** Traded volume as a reader says it: $73.9K, $566K, $1.2M. */
export function volume(x: number): string {
  if (x < 1_000) return usd(Math.round(x), 0);
  const [n, m] = x < 1e6 ? [x / 1e3, 'K'] : x < 1e9 ? [x / 1e6, 'M'] : [x / 1e9, 'B'];
  return `$${(n < 100 ? n.toFixed(1) : n.toFixed(0)).replace(/\.0$/, '')}${m}`;
}

/** "7 days", "5h 12m", "14 min", "closed". */
export function timeLeft(closeMs: number, nowMs: number): string {
  const ms = closeMs - nowMs;
  if (ms <= 0) return 'closed';
  const h = Math.floor(ms / 3_600_000);
  const d = Math.floor(h / 24);
  if (d >= 2) return `${d} days`;
  if (h >= 1) return `${h}h ${Math.floor((ms % 3_600_000) / 60_000)}m`;
  return `${Math.max(1, Math.floor(ms / 60_000))} min`;
}

/** A UTC time with its date: "7 Dec, 19:25 UTC". Computed the same on the server and in the browser. */
export function utc(ms: number): string {
  return `${new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC`;
}
