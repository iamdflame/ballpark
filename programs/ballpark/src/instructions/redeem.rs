//! Redeem a position after settlement or void. The position account closes (rent back to the
//! owner), so a second redeem of the same position cannot succeed.

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Token, TokenAccount, Transfer};

use crate::{
    constants::*,
    errors::BallparkError,
    events::Redeemed,
    state::{Config, Market, Position},
};

#[derive(Accounts)]
pub struct Redeem<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = vault)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [MARKET_SEED, &market.id.to_le_bytes()], bump = market.bump)]
    pub market: Account<'info, Market>,
    #[account(
        mut,
        close = owner,
        seeds = [POSITION_SEED, market.key().as_ref(), owner.key().as_ref(), &[position.lo], &[position.hi]],
        bump = position.bump,
        has_one = owner @ BallparkError::Unauthorized,
        has_one = market,
    )]
    pub position: Account<'info, Position>,
    #[account(mut, constraint = owner_usdc.mint == config.usdc_mint @ BallparkError::WrongMint)]
    pub owner_usdc: Account<'info, TokenAccount>,
    #[account(mut)]
    pub vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

pub fn handle_redeem(ctx: Context<Redeem>) -> Result<()> {
    let config = &mut ctx.accounts.config;
    let market = &mut ctx.accounts.market;
    let position = &ctx.accounts.position;
    let payout = match market.status {
        STATUS_SETTLED => {
            if position.lo <= market.winner && market.winner <= position.hi {
                position.shares
            } else {
                0
            }
        }
        STATUS_VOIDED => position.cost_basis,
        _ => return err!(BallparkError::NotSettled),
    };
    market.owed = market
        .owed
        .checked_sub(payout)
        .ok_or(BallparkError::MathOverflow)?;
    config.locked = config
        .locked
        .checked_sub(payout)
        .ok_or(BallparkError::MathOverflow)?;

    if payout > 0 {
        let bump = [config.bump];
        let seeds: &[&[u8]] = &[CONFIG_SEED, &bump];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.vault.to_account_info(),
                    to: ctx.accounts.owner_usdc.to_account_info(),
                    authority: config.to_account_info(),
                },
                &[seeds],
            ),
            payout,
        )?;
    }

    emit!(Redeemed {
        market: market.key(),
        owner: ctx.accounts.owner.key(),
        lo: position.lo,
        hi: position.hi,
        shares: position.shares,
        amount: payout,
        ts: Clock::get()?.unix_timestamp,
    });
    Ok(())
}
