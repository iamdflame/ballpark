use anchor_lang::prelude::*;

use crate::{constants::*, errors::BallparkError, pricing::fee_bps};

/// PDA ["config"]. One per program.
#[account]
#[derive(InitSpace)]
pub struct Config {
    /// Signs every admin instruction.
    pub admin: Pubkey,
    /// The only key whose Ed25519-signed quotes buys and sells accept.
    pub price_signer: Pubkey,
    pub usdc_mint: Pubkey,
    /// Token account PDA ["vault"], authority = this config PDA.
    pub vault: Pubkey,
    /// Stops buys on every market. Sells, settlement, voids and redeems stay open.
    pub paused: bool,
    /// What the vault must keep for all markets: cap + net_premium per open market,
    /// owed per settled or voided market.
    pub locked: u64,
    pub market_count: u64,
    pub bump: u8,
    pub vault_bump: u8,
}

/// Per-market trading parameters (admin-set; `set_market_fees` affects future trades only).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub struct FeeParams {
    pub base_fee_bps: u16,
    pub narrow_fee_bps: u16,
    pub impact_bps_per_k: u16,
    pub min_price_ppm: u32,
    pub min_trade_shares: u64,
    pub max_trade_shares: u64,
    pub quote_max_age_secs: u32,
}

impl FeeParams {
    pub fn validate(&self) -> Result<()> {
        require!(self.base_fee_bps <= MAX_BASE_FEE_BPS, BallparkError::InvalidParams);
        require!(self.narrow_fee_bps <= MAX_NARROW_FEE_BPS, BallparkError::InvalidParams);
        require!(self.impact_bps_per_k <= MAX_IMPACT_BPS_PER_K, BallparkError::InvalidParams);
        require!(
            self.min_price_ppm >= 1 && self.min_price_ppm <= MAX_MIN_PRICE_PPM,
            BallparkError::InvalidParams
        );
        require!(
            self.min_trade_shares >= 1 && self.min_trade_shares <= self.max_trade_shares,
            BallparkError::InvalidParams
        );
        require!(
            self.quote_max_age_secs >= 1 && self.quote_max_age_secs <= MAX_QUOTE_MAX_AGE_SECS,
            BallparkError::InvalidParams
        );
        // The widest range pays the lowest fee; it must still cover the 1 % the quote sum may
        // fall short of 1,000,000 ppm.
        require!(
            fee_bps(self.base_fee_bps, self.narrow_fee_bps, MAX_BUCKETS as u8)
                >= MIN_WIDEST_RANGE_FEE_BPS,
            BallparkError::InvalidParams
        );
        Ok(())
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct CreateMarketParams {
    pub title: String,
    pub unit: String,
    /// e.g. "POLY-1471365"
    pub source_event: String,
    /// Scale of `lower` (a lower edge of 125 with decimals 1 reads 12.5).
    pub decimals: u8,
    pub num_buckets: u8,
    /// The first buckets (possibly all of them). The rest are appended with `add_buckets`,
    /// because 26+ buckets do not fit one 1,232-byte transaction. Trading opens only when
    /// all `num_buckets` are set.
    pub lower: Vec<i64>,
    /// Expected Jupiter `MarketResult` address of each bucket, same length as `lower`.
    pub result_accounts: Vec<Pubkey>,
    /// Pool money reserved for this market: its worst case can never exceed cap + net premium.
    pub cap: u64,
    pub close_ts: i64,
    /// 0 = close_ts + 14 days.
    pub settle_deadline: i64,
    pub fees: FeeParams,
}

/// PDA ["market", id u64 LE]. Fixed-size fields first so their offsets are stable for filters.
#[account]
pub struct Market {
    pub id: u64,
    pub num_buckets: u8,
    pub decimals: u8,
    /// 0 open, 1 settled, 2 voided.
    pub status: u8,
    /// Winning bucket once settled; 255 otherwise.
    pub winner: u8,
    pub paused: bool,
    pub bump: u8,
    pub close_ts: i64,
    pub settle_deadline: i64,
    pub created_ts: i64,
    /// Newest quote timestamp any trade on this market used.
    pub last_quote_ts: i64,
    pub cap: u64,
    /// Buy costs minus sell proceeds (USDC base units).
    pub net_premium: i64,
    /// Sum of the cost basis of all open positions: what a void refunds.
    pub cost_basis_open: u64,
    /// After settle/void: what the vault still owes this market's positions.
    pub owed: u64,
    /// Buy costs plus sell proceeds (USDC base units).
    pub volume: u64,
    pub trades: u64,
    pub fees: FeeParams,
    pub title: String,
    pub unit: String,
    pub source_event: String,
    /// Bucket i covers [lower[i], lower[i+1]); the first may read "below lower[1]",
    /// the last is open-ended.
    pub lower: Vec<i64>,
    pub result_accounts: Vec<Pubkey>,
    /// Shares that pay if bucket i wins (length num_buckets from creation).
    pub liab: Vec<u64>,
}

impl Market {
    /// Account size for `n` buckets, with strings at their maximum length.
    pub const fn space(n: usize) -> usize {
        8 // discriminator
            + 8 + 1 + 1 + 1 + 1 + 1 + 1 // id .. bump
            + 8 * 4 // close_ts, settle_deadline, created_ts, last_quote_ts
            + 8 * 6 // cap, net_premium, cost_basis_open, owed, volume, trades
            + FeeParams::INIT_SPACE
            + (4 + MAX_TITLE_LEN)
            + (4 + MAX_UNIT_LEN)
            + (4 + MAX_SOURCE_EVENT_LEN)
            + (4 + 8 * n) // lower
            + (4 + 32 * n) // result_accounts
            + (4 + 8 * n) // liab
    }

    pub fn is_complete(&self) -> bool {
        self.lower.len() == self.num_buckets as usize
            && self.result_accounts.len() == self.num_buckets as usize
    }

    /// Status open, all buckets set, before close, not paused.
    pub fn require_tradable(&self, now: i64) -> Result<()> {
        require!(
            self.status == STATUS_OPEN && self.is_complete(),
            BallparkError::MarketNotOpen
        );
        require!(now < self.close_ts, BallparkError::MarketClosed);
        require!(!self.paused, BallparkError::Paused);
        Ok(())
    }

    pub fn require_range(&self, lo: u8, hi: u8) -> Result<()> {
        require!(lo <= hi && hi < self.num_buckets, BallparkError::RangeInvalid);
        Ok(())
    }

    pub fn max_liab(&self) -> u64 {
        self.liab.iter().copied().max().unwrap_or(0)
    }

    /// cap + net_premium: what backs this market while it is open. Never negative while the
    /// solvency invariant holds.
    pub fn backing(&self) -> Result<u64> {
        let b = (self.cap as i128)
            .checked_add(self.net_premium as i128)
            .ok_or(BallparkError::MathOverflow)?;
        u64::try_from(b).map_err(|_| error!(BallparkError::MathOverflow))
    }

    /// cap * SELL_RESERVE_BPS / 10_000 (rounded down): backing a buy may not use.
    pub fn sell_reserve(&self) -> u64 {
        // cap <= i64::MAX, so the product fits u128 and the quotient fits u64.
        ((self.cap as u128) * (SELL_RESERVE_BPS as u128) / (BPS as u128)) as u64
    }

    /// The solvency invariant, checked after every sell (and, with the reserve, every buy):
    /// max(max_i liab[i], cost_basis_open) <= cap + net_premium.
    /// The left side covers both paying the winner and refunding everyone on a void.
    pub fn assert_solvent(&self) -> Result<()> {
        self.assert_backing_covers(0)
    }

    /// Checked after every buy: the invariant with the sell reserve kept free,
    /// max(max_i liab[i], cost_basis_open) + sell_reserve <= cap + net_premium. A sell pays out of
    /// the backing that covers every bucket, so without this a buyer could fill the market and
    /// leave every other holder's sell refused.
    pub fn assert_solvent_after_buy(&self) -> Result<()> {
        self.assert_backing_covers(self.sell_reserve())
    }

    fn assert_backing_covers(&self, reserve: u64) -> Result<()> {
        let worst = self.max_liab().max(self.cost_basis_open) as i128;
        let backing = (self.cap as i128) + (self.net_premium as i128);
        require!(worst + reserve as i128 <= backing, BallparkError::CapExceeded);
        Ok(())
    }

    /// Appends buckets starting at index `start` (must equal the number already set).
    /// Lower edges must keep strictly increasing and result accounts must be distinct and
    /// non-default, so no two buckets can be settled by the same account.
    pub fn append_buckets(&mut self, start: u8, lower: &[i64], results: &[Pubkey]) -> Result<()> {
        require!(
            start as usize == self.lower.len() && self.lower.len() == self.result_accounts.len(),
            BallparkError::InvalidParams
        );
        require!(lower.len() == results.len(), BallparkError::InvalidParams);
        require!(
            self.lower.len() + lower.len() <= self.num_buckets as usize,
            BallparkError::InvalidParams
        );
        for (l, r) in lower.iter().zip(results.iter()) {
            if let Some(prev) = self.lower.last() {
                require!(*l > *prev, BallparkError::InvalidParams);
            }
            require!(*r != Pubkey::default(), BallparkError::InvalidParams);
            require!(!self.result_accounts.contains(r), BallparkError::InvalidParams);
            self.lower.push(*l);
            self.result_accounts.push(*r);
        }
        Ok(())
    }
}

/// PDA ["position", market, owner, [lo], [hi]]. Buying the same range again adds to it.
#[account]
#[derive(InitSpace)]
pub struct Position {
    pub owner: Pubkey,
    pub market: Pubkey,
    pub lo: u8,
    pub hi: u8,
    /// Shares in USDC base units of payout: 1_000_000 shares pay $1 if the range wins.
    pub shares: u64,
    /// USDC base units paid for the shares still held (pro-rata reduced on sells).
    pub cost_basis: u64,
    pub bump: u8,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn market(n: u8) -> Market {
        Market {
            id: 0,
            num_buckets: n,
            decimals: 0,
            status: STATUS_OPEN,
            winner: NO_WINNER,
            paused: false,
            bump: 255,
            close_ts: 100,
            settle_deadline: 200,
            created_ts: 0,
            last_quote_ts: 0,
            cap: 1_000,
            net_premium: 0,
            cost_basis_open: 0,
            owed: 0,
            volume: 0,
            trades: 0,
            fees: FeeParams {
                base_fee_bps: 100,
                narrow_fee_bps: 200,
                impact_bps_per_k: 50,
                min_price_ppm: 10_000,
                min_trade_shares: 1,
                max_trade_shares: 10,
                quote_max_age_secs: 20,
            },
            title: String::new(),
            unit: String::new(),
            source_event: String::new(),
            lower: vec![],
            result_accounts: vec![],
            liab: vec![0; n as usize],
        }
    }

    #[test]
    fn space_matches_serialized_size_at_max_lengths() {
        let mut m = market(64);
        m.title = "t".repeat(MAX_TITLE_LEN);
        m.unit = "u".repeat(MAX_UNIT_LEN);
        m.source_event = "s".repeat(MAX_SOURCE_EVENT_LEN);
        m.lower = (0..64).collect();
        m.result_accounts = (0..64u8).map(|i| Pubkey::new_from_array([i + 1; 32])).collect();
        let mut buf = Vec::new();
        m.try_serialize(&mut buf).unwrap();
        assert_eq!(buf.len(), Market::space(64));
    }

    #[test]
    fn invariant_counts_both_liability_and_refunds() {
        let mut m = market(3);
        m.liab = vec![1_000, 0, 0];
        assert!(m.assert_solvent().is_ok());
        m.liab = vec![1_001, 0, 0];
        assert!(m.assert_solvent().is_err());
        m.liab = vec![0, 0, 0];
        m.net_premium = -10;
        m.cost_basis_open = 990;
        assert!(m.assert_solvent().is_ok());
        m.cost_basis_open = 991;
        assert!(m.assert_solvent().is_err());
    }

    #[test]
    fn buys_must_leave_the_sell_reserve_and_sells_need_not() {
        let mut m = market(3); // cap 1_000: reserve 100
        assert_eq!(m.sell_reserve(), 100);
        m.liab = vec![900, 0, 0];
        assert!(m.assert_solvent_after_buy().is_ok());
        assert!(m.assert_solvent().is_ok());
        m.liab = vec![901, 0, 0];
        assert!(m.assert_solvent_after_buy().is_err());
        assert!(m.assert_solvent().is_ok());
        m.liab = vec![0, 0, 0];
        m.cost_basis_open = 901;
        assert!(m.assert_solvent_after_buy().is_err());
        m.net_premium = 1;
        assert!(m.assert_solvent_after_buy().is_ok());
        m.cap = 9; // reserve rounds down to 0
        assert_eq!(m.sell_reserve(), 0);
        m.cap = i64::MAX as u64;
        assert_eq!(m.sell_reserve(), (i64::MAX as u64) / 10);
    }

    #[test]
    fn fee_floor_ties_the_widest_range_fee_to_the_quote_sum_band() {
        let f = market(2).fees; // base 100 + 200 / 64 = 103 bps
        assert!(f.validate().is_ok());
        let with = |base: u16, narrow: u16| FeeParams {
            base_fee_bps: base,
            narrow_fee_bps: narrow,
            ..f
        };
        assert!(with(102, 0).validate().is_ok());
        assert!(with(101, 63).validate().is_err()); // 101 + 0
        assert!(with(101, 64).validate().is_ok()); // 101 + 1
        assert!(with(70, 2_000).validate().is_err()); // 70 + 31
        assert!(with(71, 2_000).validate().is_ok()); // 71 + 31
        assert!(with(0, 2_000).validate().is_err());
        // The cheapest cover of a full 64-bucket ladder at the lowest accepted quote sum costs more
        // than the $1 it pays.
        let cost = (PROB_SUM_MIN as u128) * (BPS as u128 + MIN_WIDEST_RANGE_FEE_BPS as u128);
        assert!(cost > (PPM as u128) * (BPS as u128));
    }

    #[test]
    fn quote_age_is_bounded_at_sixty_seconds() {
        let f = market(2).fees;
        assert!(FeeParams { quote_max_age_secs: 60, ..f }.validate().is_ok());
        assert!(FeeParams { quote_max_age_secs: 61, ..f }.validate().is_err());
        assert!(FeeParams { quote_max_age_secs: 0, ..f }.validate().is_err());
    }

    #[test]
    fn buckets_must_increase_and_be_distinct() {
        let mut m = market(4);
        let a = Pubkey::new_from_array([1; 32]);
        let b = Pubkey::new_from_array([2; 32]);
        let c = Pubkey::new_from_array([3; 32]);
        assert!(m.append_buckets(0, &[0, 10], &[a, b]).is_ok());
        assert!(m.append_buckets(1, &[20], &[c]).is_err()); // wrong start
        assert!(m.append_buckets(2, &[10], &[c]).is_err()); // not increasing
        assert!(m.append_buckets(2, &[20], &[a]).is_err()); // duplicate account
        assert!(m.append_buckets(2, &[20], &[Pubkey::default()]).is_err());
        assert!(m.append_buckets(2, &[20, 30], &[c, Pubkey::new_from_array([4; 32])]).is_ok());
        assert!(m.is_complete());
        assert!(m.append_buckets(4, &[40], &[Pubkey::new_from_array([5; 32])]).is_err());
    }
}
