use anchor_lang::prelude::*;

// ---------------------------------------------------------------- PDA seeds
pub const CONFIG_SEED: &[u8] = b"config";
pub const VAULT_SEED: &[u8] = b"vault";
pub const MARKET_SEED: &[u8] = b"market";
pub const POSITION_SEED: &[u8] = b"position";

// ---------------------------------------------------- Jupiter Prediction
/// Jupiter Prediction Market program on mainnet. Hard-coded on purpose: no
/// instruction can change which program's result accounts settle a market.
#[cfg(not(feature = "devnet"))]
pub const JUPITER_PREDICTION_PROGRAM_ID: Pubkey =
    pubkey!("3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp");
/// The devnet build only: programs/results-relay, which holds copies of Jupiter's mainnet results.
#[cfg(feature = "devnet")]
pub const JUPITER_PREDICTION_PROGRAM_ID: Pubkey =
    pubkey!("2jxZC6fPmVwQVWAD7FkRcx7xdFfNKaHkiSqPFQLbUrgX");
/// sha256("account:MarketResult")[0..8]
pub const MARKET_RESULT_DISCRIMINATOR: [u8; 8] = [0xe4, 0x74, 0xc0, 0xea, 0x7d, 0x36, 0x45, 0x8e];
pub const MARKET_RESULT_SEED: &[u8] = b"market_result";
pub const OUTCOME_NO: u8 = 0;
pub const OUTCOME_YES: u8 = 1;
pub const OUTCOME_SPLIT: u8 = 2;
pub const OUTCOME_REFUND: u8 = 3;

// ------------------------------------------------------------------ quotes
/// Native Ed25519 signature-verification program.
pub const ED25519_PROGRAM_ID: Pubkey = pubkey!("Ed25519SigVerify111111111111111111111111111");
pub const QUOTE_MAGIC: [u8; 4] = *b"BPQ1";
/// magic(4) + market(32) + ts(8) + n(1); then n x u32 ppm.
pub const QUOTE_HEADER_LEN: usize = 45;
pub const PROB_SUM_MIN: u64 = 990_000;
pub const PROB_SUM_MAX: u64 = 1_010_000;
/// A quote may be at most this many seconds ahead of the cluster clock.
pub const QUOTE_FUTURE_TOLERANCE_SECS: i64 = 5;
/// A quote may be at most this many seconds older than the newest one the market already used.
pub const QUOTE_REORDER_TOLERANCE_SECS: i64 = 10;

// ----------------------------------------------------------------- pricing
pub const PPM: u64 = 1_000_000;
pub const BPS: u64 = 10_000;
/// The pool never sells a share for more than $0.99 (a buy priced above this is refused).
pub const MAX_PRICE_PPM: u64 = 990_000;
/// impact_bps = shares * impact_bps_per_k / 1e9 (shares are 1e6 base units per $1 of payout,
/// so impact_bps_per_k is "bps per $1,000 of payout").
pub const IMPACT_DIVISOR: u128 = 1_000_000_000;

// ----------------------------------------------------------------- markets
pub const MIN_BUCKETS: usize = 2;
pub const MAX_BUCKETS: usize = 64;
pub const MAX_TITLE_LEN: usize = 96;
pub const MAX_UNIT_LEN: usize = 16;
pub const MAX_SOURCE_EVENT_LEN: usize = 32;
pub const MAX_DECIMALS: u8 = 18;
pub const DEFAULT_SETTLE_WINDOW_SECS: i64 = 14 * 24 * 60 * 60;
/// A market's void deadline must leave the source at least a week to publish (and a crank to
/// submit) its result, so a slow or disputed resolution is not beaten by `void_expired`.
pub const MIN_SETTLE_WINDOW_SECS: i64 = 7 * 24 * 60 * 60;
pub const MAX_SETTLE_WINDOW_SECS: i64 = 60 * 24 * 60 * 60;

// Bounds on the per-market parameters the admin sets.
pub const MAX_BASE_FEE_BPS: u16 = 1_000;
pub const MAX_NARROW_FEE_BPS: u16 = 2_000;
pub const MAX_IMPACT_BPS_PER_K: u16 = 1_000;
pub const MAX_MIN_PRICE_PPM: u32 = 100_000;
pub const MAX_QUOTE_MAX_AGE_SECS: u32 = 60;
/// Floor on the fee of the widest range a market can have: base_fee_bps + narrow_fee_bps / 64
/// (`pricing::fee_bps` at MAX_BUCKETS). A cover of every bucket then costs at least
/// PROB_SUM_MIN x 1.0102 = $1.000098 per $1 of payout, so no quote the program accepts sells a
/// sure thing below $1.
pub const MIN_WIDEST_RANGE_FEE_BPS: u64 = 102;

// ---------------------------------------------------------------- solvency
/// Buys must leave this share of the market's cap unused: worst + cap * SELL_RESERVE_BPS / 10_000
/// <= cap + net_premium. Sells only need worst <= cap + net_premium, so a buyer cannot fill a
/// market to the last dollar and leave every other holder unable to sell.
pub const SELL_RESERVE_BPS: u64 = 1_000;

// -------------------------------------------------------------- settlement
/// A Split (2) or Refund (3) result voids the market only this long after its settlement time,
/// so a YES on another bucket of the same event can settle first.
pub const SPLIT_VOID_DELAY_SECS: i64 = 72 * 60 * 60;

pub const STATUS_OPEN: u8 = 0;
pub const STATUS_SETTLED: u8 = 1;
pub const STATUS_VOIDED: u8 = 2;
pub const NO_WINNER: u8 = 255;
/// `Voided.reason` when the market was voided by `void_expired` (otherwise it is Jupiter's outcome code).
pub const VOID_REASON_EXPIRED: u8 = 255;
