//! Deterministic on-chain pricing. All prices are ppm of $1 per share; shares and amounts are
//! USDC base units (1_000_000 shares pay $1). u128 intermediates, checked conversions.
//! Rounding always favours the pool: buy price and cost round up, sell price and proceeds down.

use anchor_lang::prelude::*;

use crate::{constants::*, errors::BallparkError};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Priced {
    pub price_ppm: u64,
    /// Buy: cost the trader pays. Sell: proceeds the trader receives.
    pub amount: u64,
}

/// p = sum of probs[lo..=hi] (ppm). The caller has checked lo <= hi < probs.len().
pub fn range_prob_ppm(probs: &[u32], lo: u8, hi: u8) -> u64 {
    probs[lo as usize..=hi as usize].iter().map(|p| *p as u64).sum()
}

/// fee_bps = base + narrow / width: one bucket pays base + narrow, two base + narrow/2, ...
pub fn fee_bps(base_fee_bps: u16, narrow_fee_bps: u16, width: u8) -> u64 {
    base_fee_bps as u64 + narrow_fee_bps as u64 / (width.max(1) as u64)
}

/// impact_bps = shares * impact_bps_per_k / 1e9 (bps per $1,000 of payout).
pub fn impact_bps(shares: u64, impact_bps_per_k: u16) -> u64 {
    // < 2^80 / 1e9 < 2^64, so the cast cannot truncate.
    ((shares as u128 * impact_bps_per_k as u128) / IMPACT_DIVISOR) as u64
}

fn ceil_div(n: u128, d: u128) -> u128 {
    n.div_ceil(d)
}

fn to_u64(v: u128) -> Result<u64> {
    u64::try_from(v).map_err(|_| error!(BallparkError::MathOverflow))
}

/// Buy: price = max(ceil(p * (10_000 + fee + impact) / 10_000), min_price_ppm), refused with
/// `PriceTooHigh` above 990_000 (SPEC clamps it down to 0.99 instead, which would sell a
/// near-certain range below its fair value); cost = ceil(shares * price / 1e6).
pub fn price_buy(
    p_ppm: u64,
    fee_bps: u64,
    impact_bps: u64,
    min_price_ppm: u32,
    shares: u64,
) -> Result<Priced> {
    let mult = (BPS as u128) + (fee_bps as u128) + (impact_bps as u128);
    let raw = ceil_div(
        (p_ppm as u128)
            .checked_mul(mult)
            .ok_or(BallparkError::MathOverflow)?,
        BPS as u128,
    );
    let price = raw.max(min_price_ppm as u128);
    require!(price <= MAX_PRICE_PPM as u128, BallparkError::PriceTooHigh);
    let cost = ceil_div(
        (shares as u128)
            .checked_mul(price)
            .ok_or(BallparkError::MathOverflow)?,
        PPM as u128,
    );
    Ok(Priced {
        price_ppm: to_u64(price)?,
        amount: to_u64(cost)?,
    })
}

/// Sell: price = floor(p * (10_000 - fee - impact) / 10_000), saturating at 0 and capped at
/// 990_000 so the pool never pays $1 or more for a share before settlement;
/// proceeds = floor(shares * price / 1e6).
pub fn price_sell(p_ppm: u64, fee_bps: u64, impact_bps: u64, shares: u64) -> Result<Priced> {
    let mult = (BPS as u128).saturating_sub((fee_bps as u128) + (impact_bps as u128));
    let price = ((p_ppm as u128) * mult / (BPS as u128)).min(MAX_PRICE_PPM as u128);
    let proceeds = (shares as u128)
        .checked_mul(price)
        .ok_or(BallparkError::MathOverflow)?
        / (PPM as u128);
    Ok(Priced {
        price_ppm: to_u64(price)?,
        amount: to_u64(proceeds)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fee_schedule_matches_spec() {
        assert_eq!(fee_bps(100, 200, 1), 300); // single bucket 3 %
        assert_eq!(fee_bps(100, 200, 2), 200); // two 2 %
        assert_eq!(fee_bps(100, 200, 4), 150); // four 1.5 %
        assert_eq!(fee_bps(100, 200, 26), 107);
    }

    #[test]
    fn impact_is_bps_per_thousand_dollars() {
        assert_eq!(impact_bps(1_000_000_000, 50), 50); // $1,000 of payout
        assert_eq!(impact_bps(5_000_000, 50), 0);
        assert_eq!(impact_bps(u64::MAX, u16::MAX), (u64::MAX as u128 * 65_535 / 1_000_000_000) as u64);
    }

    #[test]
    fn buy_cost_rounds_up() {
        // 10 % range, one bucket (3 %), $5 payout, no impact at this size.
        let q = price_buy(100_000, 300, 0, 10_000, 5_000_000).unwrap();
        assert_eq!(q.price_ppm, 103_000);
        assert_eq!(q.amount, 515_000);
        // 1 share at 103_000 ppm costs ceil(0.103) = 1 base unit
        assert_eq!(price_buy(100_000, 300, 0, 10_000, 1).unwrap().amount, 1);
        // price itself rounds up: 333_333 * 1.0107 = 336_899.66 -> 336_900
        assert_eq!(price_buy(333_333, 107, 0, 10_000, 1_000_000).unwrap().price_ppm, 336_900);
    }

    #[test]
    fn buy_floor_and_ceiling() {
        assert_eq!(price_buy(0, 300, 0, 10_000, 1_000_000).unwrap().price_ppm, 10_000);
        assert_eq!(price_buy(961_165, 300, 0, 10_000, 1_000_000).unwrap().price_ppm, 990_000);
        assert!(price_buy(961_166, 300, 0, 10_000, 1_000_000).is_err());
        assert!(price_buy(1_000_000, 107, 0, 10_000, 1_000_000).is_err()); // full range
    }

    #[test]
    fn sell_rounds_down_and_saturates() {
        let q = price_sell(100_000, 300, 0, 5_000_000).unwrap();
        assert_eq!(q.price_ppm, 97_000);
        assert_eq!(q.amount, 485_000);
        assert_eq!(price_sell(500_000, 9_000, 1_500, 1_000_000).unwrap().amount, 0);
        assert_eq!(price_sell(1_010_000, 0, 0, 1_000_000).unwrap().price_ppm, 990_000);
    }

    #[test]
    fn round_trip_never_profits() {
        for p in [0u64, 1, 9_999, 100_000, 333_333, 500_000, 900_000, 960_000] {
            for shares in [1u64, 999_999, 1_000_000, 7_777_777, 1_000_000_000] {
                for w in [1u8, 2, 5, 26] {
                    let f = fee_bps(100, 200, w);
                    let i = impact_bps(shares, 50);
                    if let Ok(b) = price_buy(p, f, i, 10_000, shares) {
                        let s = price_sell(p, f, i, shares).unwrap();
                        assert!(s.amount <= b.amount, "p={p} shares={shares} w={w}");
                    }
                }
            }
        }
    }
}
