//! Permissionless settlement from Jupiter Prediction's on-chain `MarketResult` accounts, and the
//! void that frees everyone's money if no result arrives before the deadline. Order of checks in
//! `settle`: market open, bucket in range, owner, recorded address, data at its own PDA, final,
//! not NO, created no earlier than the market, (Split/Refund only) 72 h past its settlement time,
//! market closed.

use anchor_lang::prelude::*;

use crate::{
    constants::*,
    errors::BallparkError,
    events::{Settled, Voided},
    jupiter::{parse_market_result, verify_result_address},
    state::{Config, Market},
};

#[derive(Accounts)]
pub struct Settle<'info> {
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [MARKET_SEED, &market.id.to_le_bytes()], bump = market.bump)]
    pub market: Account<'info, Market>,
    /// CHECK: checked in the handler: owner is Jupiter Prediction, address is the one recorded
    /// for `bucket` at creation, data is a final MarketResult at its own PDA.
    pub result: UncheckedAccount<'info>,
}

/// Moves an open market to settled (winner = bucket) or voided, releasing what the vault no
/// longer needs to keep for it: locked -= (cap + net_premium - owed).
fn finish(config: &mut Config, market: &mut Market, status: u8, winner: u8, owed: u64) -> Result<()> {
    let backing = market.backing()?;
    let release = backing
        .checked_sub(owed)
        .ok_or(BallparkError::MathOverflow)?;
    config.locked = config
        .locked
        .checked_sub(release)
        .ok_or(BallparkError::MathOverflow)?;
    market.status = status;
    market.winner = winner;
    market.owed = owed;
    Ok(())
}

pub fn handle_settle(ctx: Context<Settle>, bucket: u8) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let market = &mut ctx.accounts.market;
    let result = &ctx.accounts.result;
    require!(
        market.status == STATUS_OPEN && market.is_complete(),
        BallparkError::MarketNotOpen
    );
    require!(bucket < market.num_buckets, BallparkError::RangeInvalid);
    require_keys_eq!(
        *result.owner,
        JUPITER_PREDICTION_PROGRAM_ID,
        BallparkError::ResultWrongOwner
    );
    require_keys_eq!(
        result.key(),
        market.result_accounts[bucket as usize],
        BallparkError::ResultWrongAccount
    );
    let data = result.try_borrow_data()?;
    let r = parse_market_result(&data)?;
    verify_result_address(&r, &result.key())?;
    require!(
        r.claims_enabled && now >= r.settlement_time,
        BallparkError::ResultNotFinal
    );
    require!(r.outcome != OUTCOME_NO, BallparkError::ResultIsNo);
    // A result that already existed when the market was created cannot settle it: the mapping
    // recorded at creation must point at results still to come.
    require!(
        r.created_at >= market.created_ts,
        BallparkError::ResultPredatesMarket
    );
    // Split or Refund voids the market only once a YES on another bucket has had
    // SPLIT_VOID_DELAY_SECS to settle it first. A YES settles at once.
    require!(
        r.outcome == OUTCOME_YES
            || now >= r.settlement_time.saturating_add(SPLIT_VOID_DELAY_SECS),
        BallparkError::ResultNotFinal
    );
    require!(now >= market.close_ts, BallparkError::NotClosedYet);

    let config = &mut ctx.accounts.config;
    if r.outcome == OUTCOME_YES {
        let owed = market.liab[bucket as usize];
        finish(config, market, STATUS_SETTLED, bucket, owed)?;
        emit!(Settled {
            market: market.key(),
            winner: bucket,
            result: result.key(),
            owed,
            ts: now,
        });
    } else {
        // Split (2) or Refund (3): the question has no single answer; everyone gets their
        // cost basis back.
        let owed = market.cost_basis_open;
        finish(config, market, STATUS_VOIDED, NO_WINNER, owed)?;
        emit!(Voided {
            market: market.key(),
            reason: r.outcome,
            owed,
            ts: now,
        });
    }
    Ok(())
}

#[derive(Accounts)]
pub struct VoidExpired<'info> {
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [MARKET_SEED, &market.id.to_le_bytes()], bump = market.bump)]
    pub market: Account<'info, Market>,
}

/// Anyone, once the settlement deadline has passed with the market still open: refunds every
/// position at cost basis.
pub fn handle_void_expired(ctx: Context<VoidExpired>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let market = &mut ctx.accounts.market;
    require!(market.status == STATUS_OPEN, BallparkError::MarketNotOpen);
    require!(
        now > market.settle_deadline,
        BallparkError::DeadlineNotReached
    );
    let owed = market.cost_basis_open;
    finish(&mut ctx.accounts.config, market, STATUS_VOIDED, NO_WINNER, owed)?;
    emit!(Voided {
        market: market.key(),
        reason: VOID_REASON_EXPIRED,
        owed,
        ts: now,
    });
    Ok(())
}
