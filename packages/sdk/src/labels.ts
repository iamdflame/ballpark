// Parse bracket labels of a numeric ladder ("<20", "20-39", "580+", "$2.30-2.40", "≤3.3%", "18°C", "400m+", "1025-1075T",
// "more than 13", "0.5% to 0.6%", ...) into exact half-open intervals, and check that they tile the number line with no
// gap and no overlap. Everything is exact integer arithmetic at the ladder's own decimal scale. Anything that does not
// parse cleanly is refused with a reason: a wrong edge would mislabel a market, so we never guess.

/** A decimal number: value = int / 10^scale. */
interface Dec {
  int: bigint;
  scale: number;
}

export type LabelShape = 'range' | 'point' | 'below' | 'above';

export interface ParsedLabel {
  label: string;
  shape: LabelShape;
  /** range/point/above: the low number; below: undefined */
  a?: Dec;
  /** range: the high number; below: the threshold; point: same as a */
  b?: Dec;
  /** below/above: is the threshold itself included ("≤", "or more", "+") */
  inclusive?: boolean;
  /** "", "%", "°C", "°F", "USD", "GBP", "EUR", "mm", "s", "bps" or a trailing word unit ("Green Days") */
  unit: string;
  /** used a bare "m"/"M" million suffix */
  usedMillionSuffix: boolean;
}

export class LabelError extends Error {
  readonly label: string;
  constructor(label: string, why: string) {
    super(`"${label}": ${why}`);
    this.label = label;
    this.name = 'LabelError';
  }
}

const MAGNITUDE: Record<string, number> = { k: 3, K: 3, m: 6, M: 6, b: 9, B: 9, bn: 9, t: 12, T: 12 };
const CURRENCY: Record<string, string> = { $: 'USD', '£': 'GBP', '€': 'EUR' };

// One number: optional sign, optional currency, digits (thousands commas allowed), optional fraction,
// optional magnitude suffix (k/m/b/bn/t not followed by another letter), optional unit.
const NUM_SRC =
  String.raw`(?<sign>[-+])?\s*(?<cur>[$£€])?\s*(?<sign2>[-+])?(?<digits>\d{1,3}(?:,\d{3})+|\d+)(?:\.(?<frac>\d+))?\s*` +
  String.raw`(?<mag>bn|[kKmMbBtT](?![a-zA-Z]))?\s*(?<unit>%|°\s*[CF]|°|mm|bps|bp|s(?![a-zA-Z])|[A-Za-z][A-Za-z ]*[A-Za-z]|[A-Za-z])?`;

function parseNumber(src: string, label: string): { dec: Dec | null; cur?: string; mag?: string; unit: string; hasDigits: boolean } {
  const m = new RegExp(`^${NUM_SRC}$`).exec(src.trim());
  if (!m || !m.groups) throw new LabelError(label, `cannot read a number from "${src.trim()}"`);
  const g = m.groups;
  if (g.sign && g.sign2) throw new LabelError(label, 'two signs');
  const sign = (g.sign ?? g.sign2) === '-' ? -1n : 1n;
  const digits = (g.digits ?? '').replace(/,/g, '');
  const frac = g.frac ?? '';
  let int = BigInt(digits + frac) * sign;
  let scale = frac.length;
  let unit = (g.unit ?? '').replace(/\s+/g, ' ').trim();
  if (/^°\s*[CF]$/.test(unit)) unit = '°' + unit.slice(-1);
  if (unit === 'bp') unit = 'bps';
  if (unit === '°') throw new LabelError(label, 'degree sign without C or F');
  const mag = g.mag;
  if (mag) {
    const k = MAGNITUDE[mag];
    if (k === undefined) throw new LabelError(label, `unknown suffix ${mag}`);
    if (k >= scale) {
      int *= 10n ** BigInt(k - scale);
      scale = 0;
    } else scale -= k;
  }
  return { dec: { int, scale }, cur: g.cur ? CURRENCY[g.cur] : undefined, mag, unit, hasDigits: true };
}

function strip(d: Dec): Dec {
  let { int, scale } = d;
  while (scale > 0 && int % 10n === 0n) {
    int /= 10n;
    scale -= 1;
  }
  return { int, scale };
}

const BELOW_PREFIX: [RegExp, boolean][] = [
  [/^<=/, true],
  [/^</, false],
  [/^(less than|fewer than|under|below)\b/i, false],
  [/^(at most|up to)\b/i, true],
];
const BELOW_SUFFIX: [RegExp, boolean][] = [[/\b(or below|or less|or lower|or fewer|or under)$/i, true]];
const ABOVE_PREFIX: [RegExp, boolean][] = [
  [/^>=/, true],
  [/^>/, false],
  [/^(more than|greater than|over|above)\b/i, false],
  [/^at least\b/i, true],
];
const ABOVE_SUFFIX: [RegExp, boolean][] = [
  [/\+$/, true],
  [/\b(or more|or higher|or above|or greater|or over)$/i, true],
];

function normalise(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[−‐‑‒]/g, '-') // minus and hyphens
    .replace(/\s*[–—]\s*/g, ' - ') // en/em dash as range separator
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Parse one label. Throws LabelError when it is not a clean number, range or open end. */
export function parseLabel(raw: string): ParsedLabel {
  const label = raw;
  const t = normalise(raw);
  if (!/\d/.test(t)) throw new LabelError(label, 'no number');
  if (/[↑↓]/.test(t)) throw new LabelError(label, 'direction arrow (a "hit" threshold, not a bracket)');

  const one = (s: string) => {
    const p = parseNumber(s, label);
    return p;
  };
  const finish = (shape: LabelShape, parts: ReturnType<typeof one>[], extra: Partial<ParsedLabel>): ParsedLabel => {
    const curs = new Set(parts.map((p) => p.cur).filter(Boolean));
    const units = new Set(parts.map((p) => p.unit).filter(Boolean));
    if (curs.size > 1 || units.size > 1) throw new LabelError(label, 'mixed units inside one label');
    const cur = [...curs][0];
    const u = [...units][0];
    if (cur && u) throw new LabelError(label, `currency and unit together (${cur} ${u})`);
    return {
      label,
      shape,
      unit: (cur ?? u ?? '') as string,
      usedMillionSuffix: parts.some((p) => p.mag === 'm' || p.mag === 'M'),
      ...extra,
    };
  };

  // Open below / above, prefix or suffix forms.
  for (const [re, inclusive] of BELOW_PREFIX) {
    if (re.test(t)) {
      const p = one(t.replace(re, ''));
      return finish('below', [p], { b: p.dec!, inclusive });
    }
  }
  for (const [re, inclusive] of BELOW_SUFFIX) {
    if (re.test(t)) {
      const p = one(t.replace(re, ''));
      return finish('below', [p], { b: p.dec!, inclusive });
    }
  }
  for (const [re, inclusive] of ABOVE_PREFIX) {
    if (re.test(t)) {
      const p = one(t.replace(re, ''));
      return finish('above', [p], { a: p.dec!, inclusive });
    }
  }
  for (const [re, inclusive] of ABOVE_SUFFIX) {
    if (re.test(t)) {
      const p = one(t.replace(re, ''));
      return finish('above', [p], { a: p.dec!, inclusive });
    }
  }

  // Range "a - b" / "a to b". The separator is " - ", "-" between two numbers, or " to ".
  const rangeRe = new RegExp(`^(?<x>.+?)\\s*(?:\\bto\\b|(?<=[\\d%a-zA-Z°$£€])\\s*-\\s*(?=[-+$£€]?\\s*\\d))\\s*(?<y>.+)$`);
  const rm = rangeRe.exec(t);
  if (rm?.groups) {
    const x = one(rm.groups.x!);
    const y = one(rm.groups.y!);
    // "100-120M", "$2.30-2.40", "60-65%", "4-6mm": a missing suffix/currency/unit on one side comes from the other.
    if (!x.mag && y.mag) {
      const k = MAGNITUDE[y.mag]!;
      const d = x.dec!;
      x.dec = k >= d.scale ? { int: d.int * 10n ** BigInt(k - d.scale), scale: 0 } : { int: d.int, scale: d.scale - k };
      x.mag = y.mag;
    } else if (x.mag && !y.mag) {
      throw new LabelError(label, 'magnitude suffix only on the lower number');
    }
    if (!x.cur && y.cur) x.cur = y.cur;
    if (x.cur && !y.cur) y.cur = x.cur;
    if (!x.unit && y.unit) x.unit = y.unit;
    if (x.unit && !y.unit) y.unit = x.unit;
    if (cmp(x.dec!, y.dec!) >= 0) throw new LabelError(label, 'range low is not below range high');
    return finish('range', [x, y], { a: x.dec!, b: y.dec! });
  }

  const p = one(t);
  return finish('point', [p], { a: p.dec!, b: p.dec! });
}

function cmp(a: Dec, b: Dec): number {
  const s = Math.max(a.scale, b.scale);
  const x = a.int * 10n ** BigInt(s - a.scale);
  const y = b.int * 10n ** BigInt(s - b.scale);
  return x < y ? -1 : x > y ? 1 : 0;
}

function at(raw: Dec, scale: number): bigint {
  const d = strip(raw);
  if (d.scale > scale) throw new Error('internal: scale too small');
  return d.int * 10n ** BigInt(scale - d.scale);
}

export type LadderMode = 'points' | 'ranges-discrete' | 'ranges-continuous';

export interface LadderBucket {
  /** index into the input labels */
  index: number;
  label: string;
  /** inclusive lower edge at `decimals`; null = open below (first bucket only) */
  lower: bigint | null;
  /** exclusive upper edge at `decimals`; null = open above (last bucket only) */
  upper: bigint | null;
}

export interface Ladder {
  mode: LadderMode;
  /** grid step at `decimals` (points: spacing of the points; discrete ranges: 1) */
  step: bigint | null;
  unit: string;
  decimals: number;
  buckets: LadderBucket[];
  warnings: string[];
}

export class LadderError extends Error {
  readonly reason: string;
  constructor(reason: string, detail: string) {
    super(`${reason}: ${detail}`);
    this.reason = reason;
    this.name = 'LadderError';
  }
}

/**
 * Turn the labels of one event into an ordered ladder of adjacent, non-overlapping buckets, or throw LadderError.
 * `title` is used only to refuse an ambiguous "m" suffix (million vs minutes/meters).
 */
export function buildLadder(labels: readonly string[], opts: { title?: string } = {}): Ladder {
  const parsed: ParsedLabel[] = [];
  for (const l of labels) {
    try {
      parsed.push(parseLabel(l));
    } catch (e) {
      if (e instanceof LabelError) throw new LadderError('unparseable-label', e.message);
      throw e;
    }
  }
  const warnings: string[] = [];
  const below = parsed.filter((p) => p.shape === 'below');
  const above = parsed.filter((p) => p.shape === 'above');
  if (above.length > 1) throw new LadderError('cumulative-thresholds', `${above.length} open-above labels (${above.slice(0, 3).map((p) => p.label).join(', ')}…): "at least X" thresholds overlap`);
  if (below.length > 1) throw new LadderError('cumulative-thresholds', `${below.length} open-below labels (${below.slice(0, 3).map((p) => p.label).join(', ')}…)`);

  if (parsed.some((p) => p.usedMillionSuffix) && opts.title && /\b(minutes?|mins?|meters?|metres?|distance|length|height|duration|how long)\b/i.test(opts.title)) {
    throw new LadderError('ambiguous-unit', `"m" could mean million or minutes/meters in "${opts.title}"`);
  }

  const units = new Set(parsed.map((p) => p.unit).filter((u) => u !== ''));
  if (units.size > 1) throw new LadderError('mixed-units', [...units].join(' vs '));
  const unit = [...units][0] ?? '';
  const unitless = parsed.filter((p) => p.unit === '');
  if (unit && unitless.length) warnings.push(`${unitless.map((p) => `"${p.label}"`).join(', ')} carried no unit; read as ${unit} like the other ${parsed.length - unitless.length} labels`);

  const nums: Dec[] = [];
  for (const p of parsed) for (const d of [p.a, p.b]) if (d) nums.push(strip(d));
  const decimals = Math.max(0, ...nums.map((d) => d.scale));
  if (decimals > 9) throw new LadderError('too-precise', `${decimals} decimals`);

  const closed = parsed.filter((p) => p.shape === 'range' || p.shape === 'point');
  const allPoints = closed.length > 0 && closed.every((p) => p.shape === 'point');
  const modes: LadderMode[] = allPoints ? ['points', 'ranges-discrete'] : ['ranges-discrete', 'ranges-continuous'];
  const failures: string[] = [];
  for (const mode of modes) {
    const r = tryMode(mode, parsed, decimals);
    if (typeof r === 'string') {
      failures.push(`${mode}: ${r}`);
      continue;
    }
    const SAFE = 2n ** 53n - 1n;
    for (const b of r.buckets) for (const e of [b.lower, b.upper]) if (e !== null && (e > SAFE || e < -SAFE)) throw new LadderError('too-large', `edge ${e} beyond 2^53`);
    if (r.buckets[0]!.lower !== null && r.buckets.at(-1)!.upper !== null) warnings.push('bounded ladder (no open end): values outside it are taken as impossible by the source');
    return { mode, step: r.step, unit, decimals, buckets: r.buckets, warnings };
  }
  throw new LadderError('not-adjacent', failures.join(' | '));
}

function tryMode(mode: LadderMode, parsed: ParsedLabel[], D: number): { buckets: LadderBucket[]; step: bigint | null } | string {
  const NEG = null;
  let step: bigint;
  if (mode === 'points') {
    const pts = [...new Set(parsed.filter((p) => p.shape === 'point').map((p) => at(p.a!, D)))].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    if (pts.length < 2) return 'fewer than two points';
    step = pts[1]! - pts[0]!;
    for (let i = 2; i < pts.length; i++) if (pts[i]! - pts[i - 1]! !== step) return `uneven spacing ${pts[i - 1]}→${pts[i]} vs step ${step}`;
  } else {
    step = 1n; // one unit of the last decimal
  }
  const iv = parsed.map((p, index) => {
    let lo: bigint | null;
    let hi: bigint | null;
    switch (p.shape) {
      case 'point': {
        if (mode === 'ranges-continuous') return null;
        const x = at(p.a!, D);
        lo = x;
        hi = x + step;
        break;
      }
      case 'range': {
        if (mode === 'points') return null;
        lo = at(p.a!, D);
        hi = at(p.b!, D) + (mode === 'ranges-discrete' ? step : 0n);
        break;
      }
      case 'below': {
        const x = at(p.b!, D);
        lo = NEG;
        hi = p.inclusive && mode !== 'ranges-continuous' ? x + step : x;
        break;
      }
      case 'above': {
        const x = at(p.a!, D);
        lo = !p.inclusive && mode !== 'ranges-continuous' ? x + step : x;
        hi = null;
        break;
      }
    }
    return { index, label: p.label, lower: lo, upper: hi };
  });
  if (iv.some((x) => x === null)) return `labels of the wrong shape for ${mode}`;
  const b = iv as LadderBucket[];
  b.sort((x, y) => {
    const xl = x.lower ?? -(2n ** 200n);
    const yl = y.lower ?? -(2n ** 200n);
    return xl < yl ? -1 : xl > yl ? 1 : 0;
  });
  for (let i = 0; i < b.length; i++) {
    const cur = b[i]!;
    if (cur.lower === null && i !== 0) return `open-below label "${cur.label}" is not first`;
    if (cur.upper === null && i !== b.length - 1) return `open-above label "${cur.label}" is not last`;
    if (cur.lower !== null && cur.upper !== null && cur.lower >= cur.upper) return `empty bucket "${cur.label}"`;
    if (i > 0) {
      const prev = b[i - 1]!;
      if (prev.upper !== cur.lower) {
        const gap = prev.upper !== null && cur.lower !== null ? cur.lower - prev.upper : null;
        return `${gap !== null && gap > 0n ? 'gap' : 'overlap'} between "${prev.label}" and "${cur.label}"`;
      }
    }
  }
  return { buckets: b, step: mode === 'ranges-continuous' ? null : step };
}

/** Format a scaled integer edge for logs ("1500000000" at 0 decimals, "3.7" at 1). */
export function formatEdge(v: bigint | number | null, decimals: number): string {
  if (v === null) return '∞';
  const x = BigInt(v);
  if (decimals === 0) return x.toString();
  const neg = x < 0n;
  const s = (neg ? -x : x).toString().padStart(decimals + 1, '0');
  return `${neg ? '-' : ''}${s.slice(0, -decimals)}.${s.slice(-decimals)}`;
}
