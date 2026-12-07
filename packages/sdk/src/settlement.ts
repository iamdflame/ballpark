// What, if anything, settles a Ballpark market now. Pure: the crank reads the Market account and the result account
// recorded for every bucket (on the market's own cluster, where `settle` will read them) and sends exactly what this
// returns. It mirrors the program's checks in `settle` and `void_expired` (SPEC: settlement), so the crank never sends
// a transaction the program would refuse, and it refuses to act on results that contradict each other.

import { PublicKey } from '@solana/web3.js';
import { deriveMarketResultAddress, JUPITER_PREDICTION_PROGRAM_ID, type MarketResultAccount, parseMarketResult } from './jupiter.ts';
import { SPLIT_VOID_DELAY_SECS } from './program/constants.ts';

/** The fields of a Market account that settlement depends on (B1's decodeMarket returns all of them). */
export interface SettlementMarket {
  /** 0 open, 1 settled, 2 voided */
  status: number;
  numBuckets: number;
  closeTs: bigint;
  settleDeadline: bigint;
  resultAccounts: readonly PublicKey[];
  /** Market.created_ts. The program refuses a result created before the market; when given, such a result is judged invalid. */
  createdTs?: bigint;
}

/** One result account as read from chain; null data = the account does not exist (yet) on this cluster. */
export interface ResultRead {
  owner: PublicKey | null;
  data: Uint8Array | null;
}

export type BucketResultState = 'absent' | 'invalid' | 'pending' | 'no' | 'yes' | 'split' | 'refund';

export interface BucketResult {
  bucket: number;
  address: string;
  state: BucketResultState;
  detail?: string;
  result?: MarketResultAccount;
}

export type SettlementPlan =
  | { action: 'none'; reason: string; buckets: BucketResult[] }
  | { action: 'settle'; bucket: number; result: PublicKey; outcome: 'yes' | 'split' | 'refund'; buckets: BucketResult[] }
  | { action: 'void_expired'; reason: string; buckets: BucketResult[] }
  | { action: 'alert'; reason: string; buckets: BucketResult[] };

/**
 * Classify one bucket's result account the way the program will judge it at `nowSec`. With `marketCreatedTs`, a YES,
 * Split or Refund created before the market is invalid (the program refuses it); a Split or Refund stays pending until
 * SPLIT_VOID_DELAY_SECS after its settlement time (the program refuses to void before then, so a YES can land first).
 */
export function judgeResult(bucket: number, address: PublicKey, read: ResultRead | null, nowSec: number, marketCreatedTs?: bigint): BucketResult {
  const base = { bucket, address: address.toBase58() };
  if (!read || !read.data) return { ...base, state: 'absent' };
  if (!read.owner || !read.owner.equals(JUPITER_PREDICTION_PROGRAM_ID)) return { ...base, state: 'invalid', detail: `owner ${read.owner?.toBase58()} is not Jupiter Prediction` };
  let r: MarketResultAccount;
  try {
    r = parseMarketResult(read.data);
  } catch (e) {
    return { ...base, state: 'invalid', detail: (e as Error).message };
  }
  try {
    if (!deriveMarketResultAddress(r.marketId).equals(address)) return { ...base, state: 'invalid', detail: `stored market_id ${r.marketId} does not derive to this address`, result: r };
  } catch (e) {
    return { ...base, state: 'invalid', detail: (e as Error).message, result: r };
  }
  if (!r.claimsEnabled || BigInt(nowSec) < r.settlementTime) return { ...base, state: 'pending', detail: `claims ${r.claimsEnabled ? 'enabled' : 'not enabled'}, settlement time ${new Date(Number(r.settlementTime) * 1000).toISOString()}`, result: r };
  const state = (['no', 'yes', 'split', 'refund'] as const)[r.outcome];
  if (!state) return { ...base, state: 'invalid', detail: `unknown outcome ${r.outcome}`, result: r };
  if (state === 'no') return { ...base, state, result: r };
  const iso = (t: bigint) => new Date(Number(t) * 1000).toISOString();
  if (marketCreatedTs !== undefined && r.createdAt < marketCreatedTs) return { ...base, state: 'invalid', detail: `${state} result created ${iso(r.createdAt)}, before the market (${iso(marketCreatedTs)})`, result: r };
  if (state !== 'yes' && BigInt(nowSec) < r.settlementTime + BigInt(SPLIT_VOID_DELAY_SECS)) return { ...base, state: 'pending', detail: `${state}: voids from ${iso(r.settlementTime + BigInt(SPLIT_VOID_DELAY_SECS))} unless a YES settles first`, result: r };
  return { ...base, state, result: r };
}

/**
 * `reads[i]` is the account at `market.resultAccounts[i]`. Order of preference: a final YES settles (even past the
 * deadline: winners are better served than by a refund); a final Split/Refund (72 h past its settlement time) voids
 * through `settle`; otherwise, past the settlement deadline, `void_expired`. Two final YES results, or YES beside Split/Refund, is an alert: brackets of
 * one event are mutually exclusive, so that means the result accounts were mapped wrong and nothing is sent.
 */
export function planSettlement(market: SettlementMarket, reads: readonly (ResultRead | null)[], nowSec: number): SettlementPlan {
  if (market.status !== 0) return { action: 'none', reason: market.status === 1 ? 'already settled' : 'already voided', buckets: [] };
  if (market.resultAccounts.length !== market.numBuckets) return { action: 'none', reason: `buckets not all added (${market.resultAccounts.length}/${market.numBuckets})`, buckets: [] };
  if (BigInt(nowSec) < market.closeTs) return { action: 'none', reason: `trading until ${new Date(Number(market.closeTs) * 1000).toISOString()}`, buckets: [] };
  if (reads.length !== market.numBuckets) throw new Error(`expected ${market.numBuckets} result reads, got ${reads.length}`);
  const buckets = market.resultAccounts.map((a, i) => judgeResult(i, a, reads[i] ?? null, nowSec, market.createdTs));
  const yes = buckets.filter((b) => b.state === 'yes');
  const voids = buckets.filter((b) => b.state === 'split' || b.state === 'refund');
  if (yes.length > 1) return { action: 'alert', reason: `${yes.length} buckets have a final YES (${yes.map((b) => b.bucket).join(', ')}): result accounts mapped wrong?`, buckets };
  if (yes.length === 1 && voids.length) return { action: 'alert', reason: `bucket ${yes[0]!.bucket} is YES while bucket ${voids[0]!.bucket} is ${voids[0]!.state}`, buckets };
  if (yes.length === 1) return { action: 'settle', bucket: yes[0]!.bucket, result: market.resultAccounts[yes[0]!.bucket]!, outcome: 'yes', buckets };
  if (voids.length) return { action: 'settle', bucket: voids[0]!.bucket, result: market.resultAccounts[voids[0]!.bucket]!, outcome: voids[0]!.state as 'split' | 'refund', buckets };
  if (BigInt(nowSec) >= market.settleDeadline) return { action: 'void_expired', reason: `no final YES by the settlement deadline ${new Date(Number(market.settleDeadline) * 1000).toISOString()}`, buckets };
  const count = (s: BucketResultState) => buckets.filter((b) => b.state === s).length;
  return {
    action: 'none',
    reason: `awaiting a final result: ${count('no')} NO, ${count('pending')} pending, ${count('absent')} not on this cluster, ${count('invalid')} invalid`,
    buckets,
  };
}
