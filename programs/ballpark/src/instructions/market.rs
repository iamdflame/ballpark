//! Market creation and per-market admin settings.

use anchor_lang::prelude::*;
use anchor_spl::token::TokenAccount;

use crate::{
    constants::*,
    errors::BallparkError,
    events::{BucketsAdded, MarketClosed, MarketCreated, MarketToppedUp},
    state::{Config, CreateMarketParams, FeeParams, Market},
};

#[derive(Accounts)]
#[instruction(params: CreateMarketParams)]
pub struct CreateMarket<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ BallparkError::Unauthorized, has_one = vault)]
    pub config: Account<'info, Config>,
    #[account(
        init,
        payer = admin,
        space = Market::space((params.num_buckets as usize).min(MAX_BUCKETS)),
        seeds = [MARKET_SEED, &config.market_count.to_le_bytes()],
        bump,
    )]
    pub market: Account<'info, Market>,
    pub vault: Account<'info, TokenAccount>,
    pub system_program: Program<'info, System>,
}

pub fn handle_create_market(ctx: Context<CreateMarket>, params: CreateMarketParams) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let n = params.num_buckets as usize;
    require!(
        (MIN_BUCKETS..=MAX_BUCKETS).contains(&n),
        BallparkError::InvalidParams
    );
    require!(
        !params.title.is_empty() && params.title.len() <= MAX_TITLE_LEN,
        BallparkError::InvalidParams
    );
    require!(params.unit.len() <= MAX_UNIT_LEN, BallparkError::InvalidParams);
    require!(
        params.source_event.len() <= MAX_SOURCE_EVENT_LEN,
        BallparkError::InvalidParams
    );
    require!(params.decimals <= MAX_DECIMALS, BallparkError::InvalidParams);
    require!(
        params.cap > 0 && params.cap <= i64::MAX as u64,
        BallparkError::InvalidParams
    );
    require!(params.close_ts > now, BallparkError::InvalidParams);
    let settle_deadline = if params.settle_deadline == 0 {
        params
            .close_ts
            .checked_add(DEFAULT_SETTLE_WINDOW_SECS)
            .ok_or(BallparkError::MathOverflow)?
    } else {
        params.settle_deadline
    };
    let window = settle_deadline
        .checked_sub(params.close_ts)
        .ok_or(BallparkError::MathOverflow)?;
    require!(
        (MIN_SETTLE_WINDOW_SECS..=MAX_SETTLE_WINDOW_SECS).contains(&window),
        BallparkError::InvalidParams
    );
    params.fees.validate()?;

    let config = &mut ctx.accounts.config;
    let free = ctx
        .accounts
        .vault
        .amount
        .checked_sub(config.locked)
        .ok_or(BallparkError::InsufficientFreeFunds)?;
    require!(free >= params.cap, BallparkError::InsufficientFreeFunds);

    let market = &mut ctx.accounts.market;
    market.id = config.market_count;
    market.num_buckets = params.num_buckets;
    market.decimals = params.decimals;
    market.status = STATUS_OPEN;
    market.winner = NO_WINNER;
    market.paused = false;
    market.bump = ctx.bumps.market;
    market.close_ts = params.close_ts;
    market.settle_deadline = settle_deadline;
    market.created_ts = now;
    market.last_quote_ts = 0;
    market.cap = params.cap;
    market.net_premium = 0;
    market.cost_basis_open = 0;
    market.owed = 0;
    market.volume = 0;
    market.trades = 0;
    market.fees = params.fees;
    market.title = params.title;
    market.unit = params.unit;
    market.source_event = params.source_event;
    market.lower = Vec::with_capacity(n);
    market.result_accounts = Vec::with_capacity(n);
    market.liab = vec![0; n];
    market.append_buckets(0, &params.lower, &params.result_accounts)?;

    config.locked = config
        .locked
        .checked_add(params.cap)
        .ok_or(BallparkError::MathOverflow)?;
    config.market_count = config
        .market_count
        .checked_add(1)
        .ok_or(BallparkError::MathOverflow)?;

    emit!(MarketCreated {
        market: market.key(),
        id: market.id,
        num_buckets: market.num_buckets,
        buckets_set: market.lower.len() as u8,
        cap: market.cap,
        close_ts: market.close_ts,
        settle_deadline: market.settle_deadline,
        ts: now,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct AdminMarket<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ BallparkError::Unauthorized)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [MARKET_SEED, &market.id.to_le_bytes()], bump = market.bump)]
    pub market: Account<'info, Market>,
}

/// Appends the next buckets of a market that is still being set up.
pub fn handle_add_buckets(
    ctx: Context<AdminMarket>,
    start: u8,
    lower: Vec<i64>,
    result_accounts: Vec<Pubkey>,
) -> Result<()> {
    let market = &mut ctx.accounts.market;
    require!(
        market.status == STATUS_OPEN && !market.is_complete(),
        BallparkError::InvalidParams
    );
    require!(!lower.is_empty(), BallparkError::InvalidParams);
    market.append_buckets(start, &lower, &result_accounts)?;
    emit!(BucketsAdded {
        market: market.key(),
        start,
        count: lower.len() as u8,
        complete: market.is_complete(),
        ts: Clock::get()?.unix_timestamp,
    });
    Ok(())
}

/// Stops buys and sells on one market. Settlement, voids and redeems are never pausable.
pub fn handle_set_market_paused(ctx: Context<AdminMarket>, paused: bool) -> Result<()> {
    ctx.accounts.market.paused = paused;
    Ok(())
}

/// Changes the parameters future trades are priced with. Traders' own bounds (max_cost,
/// min_proceeds) still hold on every trade.
pub fn handle_set_market_fees(ctx: Context<AdminMarket>, fees: FeeParams) -> Result<()> {
    require!(
        ctx.accounts.market.status == STATUS_OPEN,
        BallparkError::MarketNotOpen
    );
    fees.validate()?;
    ctx.accounts.market.fees = fees;
    Ok(())
}

#[derive(Accounts)]
pub struct TopUpMarket<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ BallparkError::Unauthorized, has_one = vault)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [MARKET_SEED, &market.id.to_le_bytes()], bump = market.bump)]
    pub market: Account<'info, Market>,
    pub vault: Account<'info, TokenAccount>,
}

/// Moves free vault funds into an open market's cap (and so into config.locked). A market whose
/// worst case has grown to its backing can take buys again, and its holders can sell.
pub fn handle_top_up_market(ctx: Context<TopUpMarket>, amount: u64) -> Result<()> {
    require!(amount > 0, BallparkError::InvalidParams);
    let config = &mut ctx.accounts.config;
    let market = &mut ctx.accounts.market;
    require!(market.status == STATUS_OPEN, BallparkError::MarketNotOpen);
    let free = ctx
        .accounts
        .vault
        .amount
        .checked_sub(config.locked)
        .ok_or(BallparkError::InsufficientFreeFunds)?;
    require!(amount <= free, BallparkError::InsufficientFreeFunds);
    let cap = market
        .cap
        .checked_add(amount)
        .ok_or(BallparkError::MathOverflow)?;
    require!(cap <= i64::MAX as u64, BallparkError::InvalidParams);
    market.cap = cap;
    config.locked = config
        .locked
        .checked_add(amount)
        .ok_or(BallparkError::MathOverflow)?;
    emit!(MarketToppedUp {
        market: market.key(),
        amount,
        cap,
        locked: config.locked,
        ts: Clock::get()?.unix_timestamp,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct CloseMarket<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ BallparkError::Unauthorized)]
    pub config: Account<'info, Config>,
    #[account(mut, close = admin, seeds = [MARKET_SEED, &market.id.to_le_bytes()], bump = market.bump)]
    pub market: Account<'info, Market>,
}

/// Closes a settled or voided market that owes nothing more (every payout redeemed); its rent
/// goes to the admin. A losing position not yet redeemed can no longer be (its payout is 0, and
/// only the position's rent stays locked), so close a market only after its holders have had
/// time to redeem.
pub fn handle_close_market(ctx: Context<CloseMarket>) -> Result<()> {
    let market = &ctx.accounts.market;
    require!(
        market.status == STATUS_SETTLED || market.status == STATUS_VOIDED,
        BallparkError::NotSettled
    );
    require!(market.owed == 0, BallparkError::OwedOutstanding);
    emit!(MarketClosed {
        market: market.key(),
        id: market.id,
        rent: market.to_account_info().lamports(),
        ts: Clock::get()?.unix_timestamp,
    });
    Ok(())
}
