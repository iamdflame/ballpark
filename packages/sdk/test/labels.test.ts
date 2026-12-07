// Every label set below was copied from a live Jupiter/Polymarket event on 2026-12-07 (in the order the API returned it).
import { describe, expect, it } from 'vitest';
import { buildLadder, formatEdge, LadderError, parseLabel } from '../src/labels.ts';

const edges = (labels: string[], title?: string) => {
  const l = buildLadder(labels, { title });
  return {
    mode: l.mode,
    unit: l.unit,
    decimals: l.decimals,
    order: l.buckets.map((b) => b.label),
    lower: l.buckets.map((b) => (b.lower === null ? null : formatEdge(b.lower, l.decimals))),
    upper: l.buckets.map((b) => (b.upper === null ? null : formatEdge(b.upper, l.decimals))),
    warnings: l.warnings,
  };
};
const reason = (labels: string[], title?: string) => {
  try {
    buildLadder(labels, { title });
    return 'accepted';
  } catch (e) {
    if (e instanceof LadderError) return e.reason;
    throw e;
  }
};

describe('accepted ladders', () => {
  it('tweets: "<20", "20-39" … "580+" (discrete integer ranges)', () => {
    const labels = ['340-359', '320-339', '360-379', '380-399', '300-319', '400-419', '420-439', '440-459', '460-479', '280-299', '480-499', '260-279', '240-259', '500-519', '520-539', '580+', '560-579', '540-559', '220-239', '200-219', '140-159', '180-199', '160-179', '100-119', '120-139', '80-99', '60-79', '<20', '20-39', '40-59'];
    const e = edges(labels);
    expect(e.mode).toBe('ranges-discrete');
    expect(e.order.slice(0, 3)).toEqual(['<20', '20-39', '40-59']);
    expect(e.order.at(-1)).toBe('580+');
    expect(e.lower.slice(0, 3)).toEqual([null, '20', '40']);
    expect(e.upper.slice(0, 2)).toEqual(['20', '40']);
    expect(e.lower.at(-1)).toBe('580');
    expect(e.upper.at(-1)).toBe(null);
  });

  it('temperature points with open ends: "10°C or below", "11°C" … "20°C or higher"', () => {
    const e = edges(['18°C', '19°C', '15°C', '14°C', '10°C or below', '12°C', '13°C', '11°C', '17°C', '16°C', '20°C or higher']);
    expect(e.unit).toBe('°C');
    expect(e.order).toEqual(['10°C or below', '11°C', '12°C', '13°C', '14°C', '15°C', '16°C', '17°C', '18°C', '19°C', '20°C or higher']);
    expect(e.lower).toEqual([null, '11', '12', '13', '14', '15', '16', '17', '18', '19', '20']);
  });

  it('inflation points "≤3.3%" … "≥4.4%" (step 0.1)', () => {
    const e = edges(['3.7%', '3.6%', '3.8%', '3.5%', '3.9%', '3.4%', '4.0%', '≤3.3%', '4.1%', '≥4.4%', '4.2%', '4.3%']);
    expect(e.mode).toBe('points');
    expect(e.decimals).toBe(1);
    expect(e.lower).toEqual([null, '3.4', '3.5', '3.6', '3.7', '3.8', '3.9', '4.0', '4.1', '4.2', '4.3', '4.4']);
    expect(e.upper[0]).toBe('3.4');
  });

  it('negative CPI points "≤-0.3%", "-0.2%" … "≥0.6%"', () => {
    const e = edges(['-0.1%', '-0.2%', '0.0%', '≤-0.3%', '0.1%', '0.2%', '0.3%', '0.5%', '≥0.6%', '0.4%']);
    expect(e.lower).toEqual([null, '-0.2', '-0.1', '0.0', '0.1', '0.2', '0.3', '0.4', '0.5', '0.6']);
    expect(e.upper[0]).toBe('-0.2');
  });

  it('Fed rate on a 0.25 grid, with one label missing its "%" (accepted with a warning)', () => {
    const e = edges(['4.25%', '≥ 4.5%', '4.0%', '3.75%', '1.25', '≤1.0%', '2.0%', '3.0%', '3.5%', '2.5%', '1.75%', '1.5%', '2.25%', '3.25%', '2.75%']);
    expect(e.mode).toBe('points');
    expect(e.decimals).toBe(2);
    expect(e.unit).toBe('%');
    expect(e.order[0]).toBe('≤1.0%');
    expect(e.order[1]).toBe('1.25');
    expect(e.upper[0]).toBe('1.25');
    expect(e.lower.at(-1)).toBe('4.50');
    expect(e.warnings.join()).toMatch(/"1.25" carried no unit/);
  });

  it('"0.5% to 0.6%" discrete ranges with "≤0.4%" and "1.1%+"', () => {
    const e = edges(['0.5% to 0.6%', '≤0.4%', '0.7% to 0.8%', '0.9% to 1.0%', '1.1%+']);
    expect(e.mode).toBe('ranges-discrete');
    expect(e.lower).toEqual([null, '0.5', '0.7', '0.9', '1.1']);
  });

  it('negative continuous ranges "<-4.5%", "-4.5% to -3%" … "1.5%+"', () => {
    const e = edges(['-1.5% to 0%', '-3% to -1.5%', '0% to 1.5%', '1.5%+', '-4.5% to -3%', '<-4.5%']);
    expect(e.mode).toBe('ranges-continuous');
    expect(e.lower).toEqual([null, '-4.5', '-3.0', '-1.5', '0.0', '1.5']);
  });

  it('box office "<260m" … "400m+" in dollars', () => {
    const e = edges(['400m+', '360m-400m', '340m-360m', '300m-340m', '<260m', '260m-300m'], '"Avengers: Doomsday" Opening Weekend Box Office');
    expect(e.mode).toBe('ranges-continuous');
    expect(e.lower).toEqual([null, '260000000', '300000000', '340000000', '360000000', '400000000']);
  });

  it('"100-120M" carries the suffix to both ends; "1025-1075T"; "£7.5m-£10m"; "$10k-$15k"', () => {
    expect(edges(['<100M', '100-120M', '120-140M', '140-160M', '160-180M', '180-200M', '200M+']).lower[1]).toBe('100000000');
    expect(edges(['1075T+', '1025-1075T', '975-1025T', '<925T', '925-975T']).lower).toEqual([null, '925000000000000', '975000000000000', '1025000000000000', '1075000000000000']);
    const gbp = edges(['£7.5m-£10m', '<£7.5m', '£10m-£12.5m', '£12.5m-£15m', '£15m+']);
    expect(gbp.unit).toBe('GBP');
    expect(gbp.lower).toEqual([null, '7500000', '10000000', '12500000', '15000000']);
    expect(edges(['$10k-$15k', '<$10k', '$15k-$20k', '$20k+']).lower).toEqual([null, '10000', '15000', '20000']);
  });

  it('eggs "$2.30-2.40" … "Less than $2.00" / "$2.80 or more"', () => {
    const e = edges(['$2.30-2.40', '$2.40-2.50', '$2.50-2.60', '$2.20-2.30', '$2.10-2.20', '$2.60-2.70', '$2.00-2.10', '$2.70-2.80', '$2.80 or more', 'Less than $2.00']);
    expect(e.unit).toBe('USD');
    expect(e.order[0]).toBe('Less than $2.00');
    expect(e.lower).toEqual([null, '2.0', '2.1', '2.2', '2.3', '2.4', '2.5', '2.6', '2.7', '2.8']);
  });

  it('crypto price ranges with commas and ">68,000"', () => {
    const e = edges(['<50,000', '50,000-52,000', '52,000-54,000', '54,000-56,000', '56,000-58,000', '58,000-60,000', '60,000-62,000', '62,000-64,000', '64,000-66,000', '>68,000', '66,000-68,000']);
    expect(e.lower.at(-1)).toBe('68000');
    expect(e.order.at(-1)).toBe('>68,000');
    const xrp = edges(['0.70-0.80', '0.80-0.90', '0.60-0.70', '1.10-1.20', '0.50-0.60', '1.00-1.10', '<0.50', '0.90-1.00', '1.20-1.30', '>1.40', '1.30-1.40']);
    expect(xrp.decimals).toBe(1);
    expect(xrp.lower[1]).toBe('0.5');
  });

  it('count points "≤6", "7" … "more than 13"; "0" … "4+"; words "Under 10" / "60 or more"', () => {
    expect(edges(['≤6', 'more than 13', '8', '9', '10', '7', '12', '13', '11']).lower).toEqual([null, '7', '8', '9', '10', '11', '12', '13', '14']);
    expect(edges(['0', '1', '2', '3', '4+']).lower).toEqual(['0', '1', '2', '3', '4']);
    expect(edges(['10 - 24', '25 - 39', '60 or more', 'Under 10', '40 - 59']).lower).toEqual([null, '10', '25', '40', '60']);
  });

  it('en-dash ranges, decimals, bounded ladders and word units', () => {
    const fg = edges(['56–65', '0–24', '76–100', '45–55', '66–75', '25–34', '35–44']);
    expect(fg.lower).toEqual(['0', '25', '35', '45', '56', '66', '76']);
    expect(fg.upper.at(-1)).toBe('101');
    expect(fg.warnings.join()).toMatch(/bounded/);
    expect(edges(['38.0–38.4', '38.5–38.9', '37.5–37.9', '<37.5', '39.0–39.4', '39.5+']).lower).toEqual([null, '37.5', '38.0', '38.5', '39.0', '39.5']);
    expect(edges(['53.0 to 55.9', '56.0 to 58.9', '<44.0', '50.0 to 52.9', '47.0 to 49.9', '44.0 to 46.9', '59.0+']).lower[1]).toBe('44.0');
    const gd = edges(['1 Green Days', '3 Green Days', '4 Green Days', '5 Green Days', '6 Green Days', '7 Green Days', '2 Green Days', '0 Green Days']);
    expect(gd.unit).toBe('Green Days');
    expect(edges(['10mm+', '4-6mm', '6-8mm', '8-10mm', '<2mm', '2-4mm']).unit).toBe('mm');
  });
});

describe('refused ladders', () => {
  it('cumulative "X+" thresholds are not brackets', () => {
    expect(reason(['65+', '70+', '75+', '80+', '85+', '90+', '95+'])).toBe('cumulative-thresholds');
    expect(reason(['175+', '180+', '185+', '190+', '195+', '200+'])).toBe('cumulative-thresholds');
  });

  it('arrows, names, dates and mixed outcomes do not parse', () => {
    expect(reason(['↓ $45', '↓ $44', '↑ $48'])).toBe('unparseable-label');
    expect(reason(['Miguez (R) 12-16%', 'Banks (D) 4%+'])).toBe('unparseable-label');
    expect(reason(['December 18', 'December 4'])).toBe('unparseable-label');
    expect(reason(['6–10s', '10–15s', '15s+', '2–6s', 'Photographed only', '<2s', 'No Handshake'])).toBe('unparseable-label');
    expect(reason(['Down 3-7%', 'Down >7%', 'Down 0-3%', 'Up 3-7%', 'Up >7%', 'Up 0-3%'])).toBe('unparseable-label');
    expect(reason(['25 bps increase', 'No change', '50+ bps increase'])).toBe('unparseable-label');
  });

  it('gaps, overlaps and uneven grids are refused', () => {
    expect(reason(['<20', '20-39', '60-79', '80+'])).toBe('not-adjacent');
    expect(reason(['<20', '20-39', '35-59', '60+'])).toBe('not-adjacent');
    expect(reason(['270M', '260M', '255M', '250M'])).toBe('not-adjacent');
  });

  it('"m" is refused when the title is about time or distance', () => {
    expect(reason(['<10m', '10m-20m', '20m+'], 'How long will the speech last?')).toBe('ambiguous-unit');
  });

  it('a units clash is refused', () => {
    expect(reason(['<10%', '10-20', '20°C+'])).toBe('mixed-units');
  });

  it('parseLabel reads the pieces', () => {
    expect(parseLabel('≥ 4.5%')).toMatchObject({ shape: 'above', inclusive: true, unit: '%' });
    expect(parseLabel('more than 13')).toMatchObject({ shape: 'above', inclusive: false });
    expect(parseLabel('Less than $2.00')).toMatchObject({ shape: 'below', inclusive: false, unit: 'USD' });
    expect(parseLabel('10°C or below')).toMatchObject({ shape: 'below', inclusive: true, unit: '°C' });
  });
});
