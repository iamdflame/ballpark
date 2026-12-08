import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type Ladder, type LadderMode, centreText, endText, rangeText, startText, valueText, volume } from '../src/ui/numbers.ts';

const L = (unit: string | null, decimals: number, mode: LadderMode, edges: (number | null)[]): Ladder => ({
  unit, decimals, mode, buckets: edges.slice(1).map((upper, k) => ({ lower: edges[k]!, upper })),
});
const posts = L('posts', 0, 'ranges-discrete', [null, 20, 40, 60, 80, null]);
const film = L('USD', 0, 'ranges-continuous', [null, 260e6, 300e6, 340e6, 400e6, null]);
const btc = L('USD', 0, 'ranges-continuous', [null, 34_000, 36_000, 38_000, null]);
const pce = L('%', 1, 'points', [null, 31, 32, 33, 34, null]);
const fed = L('%', 2, 'points', [null, 125, 150, 175, 200, null]);
const mood = L(null, 1, 'ranges-discrete', [null, 440, 470, 500, null]);
const eggs = L('USD', 1, 'ranges-continuous', [null, 20, 21, 22, null]);
const quakes = L(null, 0, 'points', [null, 7, 8, 9, null]);
const cpi = L('%', 1, 'points', [null, -2, -1, 0, 1, null]);

describe('ranges in words', () => {
  it('counts end one below the next bracket', () => {
    expect(rangeText(posts, 1, 2)).toBe('20–59');
    expect(rangeText(posts, 0, 1)).toBe('under 40');
    expect(rangeText(posts, 3, 4)).toBe('60 or more');
    expect(rangeText(posts, 0, 4)).toBe('any number');
    expect([startText(posts, 0), endText(posts, 4), endText(posts, 2)]).toEqual(['under 20', '80+', '59']);
  });
  it('dollars end on the edge, and say the magnitude once', () => {
    expect(rangeText(film, 1, 2)).toBe('$260M–340M');
    expect(rangeText(btc, 1, 2)).toBe('$34K–38K');
    expect(rangeText(L('USD', 0, 'ranges-continuous', [null, 900_000, 1_200_000, null]), 1, 1)).toBe('$900K–$1.2M');
    expect(rangeText(eggs, 1, 2)).toBe('$2.00–2.20');
  });
  it('one-value brackets name their values', () => {
    expect(rangeText(pce, 1, 3)).toBe('3.1–3.3%');
    expect(rangeText(pce, 2, 2)).toBe('3.2%');
    expect(rangeText(pce, 0, 0)).toBe('3.0% or less');
    expect(rangeText(fed, 0, 1)).toBe('1.25% or less');
    expect(rangeText(fed, 1, 3)).toBe('1.25–1.75%');
    expect(rangeText(quakes, 1, 2)).toBe('7–8');
    expect(rangeText(quakes, 0, 0)).toBe('6 or less');
    expect(rangeText(cpi, 1, 4)).toBe('−0.2% or more');
    expect(rangeText(cpi, 1, 3)).toBe('−0.2% to 0.0%');
  });
  it('keeps decimals people read', () => {
    expect(rangeText(mood, 1, 2)).toBe('44.0–49.9');
    expect(valueText(mood, 590)).toBe('59.0');
  });
  it('rounds the centre to suit the brackets', () => {
    expect(centreText(posts, [0, 0.2, 0.6, 0.2, 0])).toEqual({ how: 'about', value: '50' });
    expect(centreText(film, [0, 0, 0, 0.3, 0.7])).toEqual({ how: 'over', value: '$400M' });
    expect(centreText(pce, [0, 0.1, 0.8, 0.1, 0])).toEqual({ how: 'about', value: '3.2%' });
  });
  it('writes trillions as people say them', () => {
    const l: Ladder = { unit: 'USD', decimals: 0, mode: 'ranges-continuous', buckets: [{ lower: 850e9, upper: 1e12 }, { lower: 1e12, upper: 1.375e12 }, { lower: 1.375e12, upper: 4.5e12 }, { lower: 4.5e12, upper: null }] };
    expect([0, 1, 2, 3].map((k) => rangeText(l, k, k))).toEqual(['$850B–$1T', '$1T–1.375T', '$1.375T–4.5T', '$4.5T or more']);
  });
  it('shortens volumes', () => {
    expect([volume(950), volume(73_908), volume(566_000), volume(1_200_000)]).toEqual(['$950', '$73.9K', '$566K', '$1.2M']);
  });
});

// The real check: on every live ladder, a single bracket's words must describe the same numbers as the source's label.
describe('against every ladder on Jupiter Prediction', () => {
  const cat = JSON.parse(readFileSync(new URL('../../data/catalogue.json', import.meta.url), 'utf8')) as {
    markets: { eventId: string; unit: string; decimals: number; ladderMode: LadderMode; buckets: { label: string; lower: number | null; upper: number | null }[] }[];
  };
  const scale: Record<string, number> = { K: 1e3, M: 1e6, B: 1e9, T: 1e12 };
  const nums = (s: string) => [...s.replace(/\u2212/g, '-').matchAll(/(?<![\d.])-?\d[\d,]*(?:\.\d+)?\s*([kKmMbBtT](?![a-zA-Z]))?/g)].map((m) => Number(m[0].replace(/[,\skKmMbBtT]/g, '')) * (m[1] ? scale[m[1].toUpperCase()]! : 1));
  it('every closed bracket starts at the number the source starts it at', () => {
    let checked = 0;
    const wrong: string[] = [];
    for (const m of cat.markets) {
      const l: Ladder = { unit: m.unit, decimals: m.decimals, mode: m.ladderMode, buckets: m.buckets };
      m.buckets.forEach((b, k) => {
        if (b.lower === null || b.upper === null) return;
        const theirs = nums(b.label)[0]!;
        const ours = nums(rangeText(l, k, k))[0]!;
        checked++;
        // "140-160M" writes the magnitude once, at the end, and so does our "9–12M"
        const same = (x: number, y: number) => Math.abs(x - y) <= 1e-6 * Math.abs(y);
        if (Math.abs(theirs - ours) > 1e-9 && ![1e3, 1e6, 1e9, 1e12].some((s) => same(theirs * s, ours) || same(ours * s, theirs))) wrong.push(`${m.eventId} "${b.label}" -> "${rangeText(l, k, k)}"`);
      });
    }
    expect(wrong).toEqual([]);
    expect(checked).toBeGreaterThan(1_000);
  });
});
