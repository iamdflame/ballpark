// Does our fair curve agree with the source? For a sample of catalogue markets, read Jupiter's event (our curve) and
// Polymarket's CLOB book for each bracket within the same few seconds, and report the gap in percentage points.
//   npx tsx scripts/clob-check.ts [--markets 30] [--per-kind 6] [--pick all|top] [--top 3]
// Reads data/catalogue.json; writes data/clob-check.json.

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { type ClobComparison, compareWithClob, CurveService, JupiterClient, type MarketDefinition, median, PolymarketClient } from '@ballpark/sdk';

const { values: args } = parseArgs({
  options: {
    markets: { type: 'string', default: '30' },
    'per-kind': { type: 'string', default: '6' },
    pick: { type: 'string', default: 'all' },
    top: { type: 'string', default: '3' },
    catalogue: { type: 'string', default: 'data/catalogue.json' },
  },
});
const root = resolve(import.meta.dirname, '..');
const cat = JSON.parse(readFileSync(resolve(root, args.catalogue!), 'utf8')) as { generatedAt: string; markets: MarketDefinition[] };
const nowSec = Date.now() / 1000;

// Sample across kinds: the busiest few of each kind, round-robin, up to --markets.
const live = cat.markets.filter((m) => m.closeTs - nowSec > 600);
const byKind = new Map<string, MarketDefinition[]>();
for (const m of live) byKind.set(m.kind, [...(byKind.get(m.kind) ?? []), m]);
for (const l of byKind.values()) l.sort((a, b) => b.jupiterVolumeUsd - a.jupiterVolumeUsd);
const perKind = Number(args['per-kind']);
const sample: MarketDefinition[] = [];
for (let r = 0; r < perKind && sample.length < Number(args.markets); r++)
  for (const l of byKind.values()) if (l[r] && sample.length < Number(args.markets)) sample.push(l[r]!);

const curves = new CurveService({ jupiter: new JupiterClient(), cacheMs: 0 });
const poly = new PolymarketClient();
const rows: (ClobComparison & { kind: string; title: string })[] = [];
const refused: { eventId: string; reason: string }[] = [];
console.log(`CLOB agreement check: ${sample.length} markets (${[...byKind.keys()].join(', ')}), ${args.pick === 'top' ? `top ${args.top} brackets each` : 'every open bracket'}; catalogue of ${cat.generatedAt}`);
for (const m of sample) {
  const r = await compareWithClob(m, curves, poly, { pick: args.pick === 'top' ? 'top' : 'all', top: Number(args.top) });
  if (!r.curve.ok) {
    refused.push({ eventId: m.eventId, reason: r.curve.reason ?? '' });
    console.log(`  ${m.eventId} curve refused: ${r.curve.reason}`);
    continue;
  }
  const d = r.rows.map((x) => x.diffPp).filter((x): x is number => x !== null);
  console.log(`  ${m.eventId.padEnd(13)} ${m.kind.padEnd(12)} ${m.title.slice(0, 52).padEnd(52)} ${String(r.rows.length).padStart(2)} brackets  max ${Math.max(...d).toFixed(2)}pp  median ${median(d)!.toFixed(2)}pp`);
  rows.push(...r.rows.map((x) => ({ ...x, kind: m.kind, title: m.title })));
}

const stat = (label: string, xs: (typeof rows)[number][], f: (r: (typeof rows)[number]) => number | null) => {
  const v = xs.map(f).filter((x): x is number => x !== null && Number.isFinite(x));
  const within2 = v.filter((x) => x <= 2).length;
  return { label, n: v.length, maxPp: v.length ? Number(Math.max(...v).toFixed(3)) : null, medianPp: v.length ? Number(median(v)!.toFixed(3)) : null, within2pp: `${within2}/${v.length}` };
};
const tight = rows.filter((r) => !r.wideSpread);
const visible = rows.filter((r) => r.curve >= 0.05);
const summary = [
  stat('curve vs CLOB mid, all brackets', rows, (r) => r.diffPp),
  stat('curve vs CLOB mid, spread <= 10c', tight, (r) => r.diffPp),
  stat('curve vs CLOB mid, brackets the curve puts at >= 5%', visible, (r) => r.diffPp),
  stat('Jupiter raw mid vs CLOB mid, all brackets', rows, (r) => r.rawDiffPp),
  ...[...new Set(rows.map((r) => r.kind))].map((k) => stat(`curve vs CLOB mid, ${k}`, rows.filter((r) => r.kind === k), (r) => r.diffPp)),
];
const worst = [...rows].sort((a, b) => (b.diffPp ?? 0) - (a.diffPp ?? 0)).slice(0, 5);
console.log('\nsummary');
for (const s of summary) console.log(`  ${s.label.padEnd(58)} n=${String(s.n).padStart(4)}  max ${s.maxPp}pp  median ${s.medianPp}pp  within 2pp ${s.within2pp}`);
console.log('largest gaps');
for (const w of worst)
  console.log(`  ${w.eventId} "${w.label}": curve ${(w.curve * 100).toFixed(2)}%  CLOB bid/ask ${w.clobBid}/${w.clobAsk} mid ${w.clobMid !== null ? (w.clobMid * 100).toFixed(2) + '%' : '-'}  Jupiter mid ${w.jupiterMid !== null ? (w.jupiterMid * 100).toFixed(2) + '%' : '-'}  gap ${w.diffPp?.toFixed(2)}pp  read ${w.msApart}ms apart`);
const msApart = rows.map((r) => r.msApart).filter(Number.isFinite);
console.log(`reads apart: median ${median(msApart)}ms, max ${Math.max(...msApart)}ms; curves refused: ${refused.length}`);
writeFileSync(resolve(root, 'data/clob-check.json'), JSON.stringify({ at: new Date().toISOString(), summary, refused, rows }, null, 1) + '\n');
