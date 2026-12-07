// Exact mirror of programs/ballpark/src/pricing.rs, so the app can show the cost or proceeds
// the program will compute before the trader signs (and set max_cost / min_proceeds from it).
import { BPS, MAX_PRICE_PPM, PPM, type FeeParams } from './constants.ts';

export class PriceTooHighError extends Error {
  constructor(pricePpm: bigint) {
    super(`PriceTooHigh: ${pricePpm} ppm is above ${MAX_PRICE_PPM}; the pool does not sell this range`);
    this.name = 'PriceTooHighError';
  }
}

const ceilDiv = (n: bigint, d: bigint) => (n + d - 1n) / d;

/** Sum of probs[lo..=hi] in ppm. */
export function rangeProbPpm(probs: readonly number[], lo: number, hi: number): bigint {
  if (lo < 0 || hi >= probs.length || lo > hi) throw new RangeError(`range ${lo}..${hi} outside ${probs.length} buckets`);
  let p = 0n;
  for (let i = lo; i <= hi; i++) p += BigInt(probs[i]);
  return p;
}

/** base + narrow / width (integer division). */
export function feeBps(fees: Pick<FeeParams, 'baseFeeBps' | 'narrowFeeBps'>, width: number): bigint {
  return BigInt(fees.baseFeeBps) + BigInt(fees.narrowFeeBps) / BigInt(Math.max(width, 1));
}

/** shares * impact_bps_per_k / 1e9 (bps per $1,000 of payout). */
export function impactBps(shares: bigint, impactBpsPerK: number): bigint {
  return (shares * BigInt(impactBpsPerK)) / 1_000_000_000n;
}

export interface Priced {
  pricePpm: bigint;
  /** Buy: cost. Sell: proceeds. USDC base units. */
  amount: bigint;
}

/** Buy: price = max(ceil(p*(1e4+fee+impact)/1e4), minPrice), refused above 990_000; cost = ceil(shares*price/1e6). */
export function priceBuy(pPpm: bigint, fee: bigint, impact: bigint, minPricePpm: number, shares: bigint): Priced {
  const raw = ceilDiv(pPpm * (BPS + fee + impact), BPS);
  const price = raw > BigInt(minPricePpm) ? raw : BigInt(minPricePpm);
  if (price > MAX_PRICE_PPM) throw new PriceTooHighError(price);
  return { pricePpm: price, amount: ceilDiv(shares * price, PPM) };
}

/** Sell: price = min(floor(p*max(1e4-fee-impact,0)/1e4), 990_000); proceeds = floor(shares*price/1e6). */
export function priceSell(pPpm: bigint, fee: bigint, impact: bigint, shares: bigint): Priced {
  const mult = BPS > fee + impact ? BPS - fee - impact : 0n;
  let price = (pPpm * mult) / BPS;
  if (price > MAX_PRICE_PPM) price = MAX_PRICE_PPM;
  return { pricePpm: price, amount: (shares * price) / PPM };
}

export interface TradePreview extends Priced {
  probPpm: bigint;
  feeBps: bigint;
  impactBps: bigint;
}

/** What `buy(lo, hi, shares)` will cost against this curve and these market fees. */
export function previewBuy(fees: FeeParams, probs: readonly number[], lo: number, hi: number, shares: bigint): TradePreview {
  const probPpm = rangeProbPpm(probs, lo, hi);
  const f = feeBps(fees, hi - lo + 1);
  const i = impactBps(shares, fees.impactBpsPerK);
  return { probPpm, feeBps: f, impactBps: i, ...priceBuy(probPpm, f, i, fees.minPricePpm, shares) };
}

/** What `sell(lo, hi, shares)` will pay against this curve and these market fees. */
export function previewSell(fees: FeeParams, probs: readonly number[], lo: number, hi: number, shares: bigint): TradePreview {
  const probPpm = rangeProbPpm(probs, lo, hi);
  const f = feeBps(fees, hi - lo + 1);
  const i = impactBps(shares, fees.impactBpsPerK);
  return { probPpm, feeBps: f, impactBps: i, ...priceSell(probPpm, f, i, shares) };
}
