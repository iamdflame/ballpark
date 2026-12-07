use anchor_lang::prelude::*;

#[event]
pub struct MarketCreated {
    pub market: Pubkey,
    pub id: u64,
    pub num_buckets: u8,
    pub buckets_set: u8,
    pub cap: u64,
    pub close_ts: i64,
    pub settle_deadline: i64,
    pub ts: i64,
}

#[event]
pub struct BucketsAdded {
    pub market: Pubkey,
    pub start: u8,
    pub count: u8,
    pub complete: bool,
    pub ts: i64,
}

#[event]
pub struct Bought {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub lo: u8,
    pub hi: u8,
    pub shares: u64,
    /// USDC base units paid.
    pub amount: u64,
    pub price_ppm: u64,
    pub quote_ts: i64,
    pub ts: i64,
}

#[event]
pub struct Sold {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub lo: u8,
    pub hi: u8,
    pub shares: u64,
    /// USDC base units received.
    pub amount: u64,
    pub price_ppm: u64,
    pub quote_ts: i64,
    pub ts: i64,
}

#[event]
pub struct Settled {
    pub market: Pubkey,
    pub winner: u8,
    pub result: Pubkey,
    /// What the vault now owes the winning positions in total.
    pub owed: u64,
    pub ts: i64,
}

#[event]
pub struct Voided {
    pub market: Pubkey,
    /// Jupiter's outcome code (2 split, 3 refund), or 255 when voided after the deadline.
    pub reason: u8,
    /// What the vault now owes, in total, as cost-basis refunds.
    pub owed: u64,
    pub ts: i64,
}

#[event]
pub struct Redeemed {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub lo: u8,
    pub hi: u8,
    pub shares: u64,
    /// USDC base units paid out (0 for a losing range).
    pub amount: u64,
    pub ts: i64,
}

#[event]
pub struct PoolDeposit {
    pub amount: u64,
    pub vault_balance: u64,
    pub locked: u64,
    pub ts: i64,
}

#[event]
pub struct PoolWithdraw {
    pub amount: u64,
    pub vault_balance: u64,
    pub locked: u64,
    pub ts: i64,
}

#[event]
pub struct MarketToppedUp {
    pub market: Pubkey,
    /// USDC base units moved from free vault funds into the market's cap.
    pub amount: u64,
    /// The market's cap after the top-up.
    pub cap: u64,
    /// config.locked after the top-up.
    pub locked: u64,
    pub ts: i64,
}

#[event]
pub struct MarketClosed {
    pub market: Pubkey,
    pub id: u64,
    /// Lamports of rent returned to the admin.
    pub rent: u64,
    pub ts: i64,
}
