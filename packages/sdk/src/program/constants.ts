// Constants mirrored from programs/ballpark/src/constants.rs. The program id comes from the IDL
// that `anchor build` produced, so it cannot drift from declare_id!.
import { PublicKey } from '@solana/web3.js';
import { BALLPARK_IDL } from './idl/idl.ts';

export const BALLPARK_PROGRAM_ID = new PublicKey(BALLPARK_IDL.address);

/** Jupiter Prediction Market program (mainnet). The program hard-codes it as the only owner it accepts for results. */
/**
 * Whose result accounts settle a market. Mainnet: Jupiter Prediction's own program. On Solana's test network Jupiter does
 * not exist, and NEXT_PUBLIC_RESULTS_PROGRAM names programs/results-relay, which holds copies of its results.
 */
export const JUPITER_PREDICTION_PROGRAM_ID = new PublicKey(process.env.NEXT_PUBLIC_RESULTS_PROGRAM || '3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp');
/** sha256("account:MarketResult")[0..8] */
export const MARKET_RESULT_DISCRIMINATOR = Uint8Array.from([0xe4, 0x74, 0xc0, 0xea, 0x7d, 0x36, 0x45, 0x8e]);

export const TOKEN_PROGRAM_ID = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
export const BPF_LOADER_UPGRADEABLE_PROGRAM_ID = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
export const ED25519_PROGRAM_ID = new PublicKey('Ed25519SigVerify111111111111111111111111111');
export const USDC_MINT_MAINNET = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');

export const SEED_CONFIG = 'config';
export const SEED_VAULT = 'vault';
export const SEED_MARKET = 'market';
export const SEED_POSITION = 'position';
export const SEED_MARKET_RESULT = 'market_result';

export const STATUS_OPEN = 0;
export const STATUS_SETTLED = 1;
export const STATUS_VOIDED = 2;
export const NO_WINNER = 255;
/** `Voided.reason` when voided by void_expired (otherwise Jupiter's outcome code 2 or 3). */
export const VOID_REASON_EXPIRED = 255;

export const OUTCOME_NO = 0;
export const OUTCOME_YES = 1;
export const OUTCOME_SPLIT = 2;
export const OUTCOME_REFUND = 3;

export const PPM = 1_000_000n;
export const BPS = 10_000n;
/** The pool never sells a share above $0.99 (buys priced above are refused with PriceTooHigh) and never buys one back above it. */
export const MAX_PRICE_PPM = 990_000n;
/** 1 share pays 1 USDC base unit; 1_000_000 shares pay $1. */
export const SHARES_PER_USDC = 1_000_000n;

export const MIN_BUCKETS = 2;
export const MAX_BUCKETS = 64;
export const MAX_TITLE_LEN = 96;
export const MAX_UNIT_LEN = 16;
export const MAX_SOURCE_EVENT_LEN = 32;
export const MAX_DECIMALS = 18;
export const DEFAULT_SETTLE_WINDOW_SECS = 14 * 24 * 60 * 60;
/** A market's void deadline is at least a week after close. */
export const MIN_SETTLE_WINDOW_SECS = 7 * 24 * 60 * 60;
export const MAX_SETTLE_WINDOW_SECS = 60 * 24 * 60 * 60;
/** Buys must leave cap * SELL_RESERVE_BPS / 10_000 of a market's backing unused, so other holders can sell. */
export const SELL_RESERVE_BPS = 1_000n;
/** A Split or Refund result voids a market only this long after its settlement time (a YES settles at once). */
export const SPLIT_VOID_DELAY_SECS = 72 * 60 * 60;
/** The longest a market may let a signed price live (constants.rs MAX_QUOTE_MAX_AGE_SECS). */
export const MAX_QUOTE_MAX_AGE_SECS = 60;
export const QUOTE_FUTURE_TOLERANCE_SECS = 5;
export const QUOTE_REORDER_TOLERANCE_SECS = 10;
export const PROB_SUM_MIN = 990_000;
export const PROB_SUM_MAX = 1_010_000;

/** Bounds the program enforces on FeeParams. */
export const FEE_LIMITS = {
  maxBaseFeeBps: 1_000,
  maxNarrowFeeBps: 2_000,
  maxImpactBpsPerK: 1_000,
  maxMinPricePpm: 100_000,
  maxQuoteMaxAgeSecs: 60,
  /** baseFeeBps + floor(narrowFeeBps / 64) must be at least this (the widest range's fee covers a 0.99 quote sum). */
  minWidestRangeFeeBps: 102,
} as const;

export interface FeeParams {
  baseFeeBps: number;
  narrowFeeBps: number;
  /** bps of price impact per $1,000 of payout. */
  impactBpsPerK: number;
  minPricePpm: number;
  minTradeShares: bigint;
  maxTradeShares: bigint;
  quoteMaxAgeSecs: number;
}

/** SPEC.md defaults. maxTradeShares is per market; 100_000_000 = a $100 payout (MONEY.md "recommended"). */
export const DEFAULT_FEES: Readonly<FeeParams> = Object.freeze({
  baseFeeBps: 100,
  narrowFeeBps: 200,
  impactBpsPerK: 50,
  minPricePpm: 10_000,
  minTradeShares: 1_000_000n,
  maxTradeShares: 100_000_000n,
  quoteMaxAgeSecs: 20,
});

/** Byte offsets of Market's fixed-size fields (after the 8-byte discriminator), for getProgramAccounts filters. */
export const MARKET_OFFSETS = { id: 8, numBuckets: 16, decimals: 17, status: 18, winner: 19, paused: 20 } as const;
