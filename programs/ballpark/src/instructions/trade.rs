//! Buy and sell a range of buckets against the pool, priced from a signed quote carried in the
//! same transaction. The price signer also co-signs every trade transaction: its server re-checks
//! the live price before it signs, so a quote held back until the market has moved is useless
//! without a fresh co-signature.

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Token, TokenAccount, Transfer};

use crate::{
    constants::*,
    errors::BallparkError,
    events::{Bought, Sold},
    pricing::{fee_bps, impact_bps, price_buy, price_sell, range_prob_ppm},
    quote::verify_quote,
    state::{Config, Market, Position},
};

#[derive(Accounts)]
#[instruction(lo: u8, hi: u8)]
pub struct Buy<'info> {
    #[account(mut)]
    pub trader: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = vault)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [MARKET_SEED, &market.id.to_le_bytes()], bump = market.bump)]
    pub market: Account<'info, Market>,
    #[account(
        init_if_needed,
        payer = trader,
        space = 8 + Position::INIT_SPACE,
        seeds = [POSITION_SEED, market.key().as_ref(), trader.key().as_ref(), &[lo], &[hi]],
        bump,
    )]
    pub position: Account<'info, Position>,
    #[account(mut, constraint = trader_usdc.mint == config.usdc_mint @ BallparkError::WrongMint)]
    pub trader_usdc: Account<'info, TokenAccount>,
    #[account(mut)]
    pub vault: Account<'info, TokenAccount>,
    /// CHECK: the instructions sysvar, address-checked.
    #[account(address = solana_instructions_sysvar::ID)]
    pub instructions: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    /// Co-signs the transaction (read-only, never the fee payer). Must be config.price_signer:
    /// checked in the handler after the quote and price checks, with QuoteWrongSigner.
    pub price_signer: Signer<'info>,
}

/// The co-signature must come from the configured price signer. Anchor has already refused a
/// transaction it did not sign (`Signer`); this runs after the quote and price checks, so a
/// trade co-signed by any other key still reports the specific refusal a bad quote earns.
fn require_cosigned(price_signer: &Signer, config: &Config) -> Result<()> {
    require_keys_eq!(
        price_signer.key(),
        config.price_signer,
        BallparkError::QuoteWrongSigner
    );
    Ok(())
}

pub fn handle_buy(
    ctx: Context<Buy>,
    lo: u8,
    hi: u8,
    shares: u64,
    max_cost: u64,
    quote_ix_index: u8,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let config = &mut ctx.accounts.config;
    let market = &mut ctx.accounts.market;
    require!(!config.paused, BallparkError::Paused);
    market.require_tradable(now)?;
    market.require_range(lo, hi)?;
    require!(
        shares >= market.fees.min_trade_shares,
        BallparkError::TradeTooSmall
    );
    require!(
        shares <= market.fees.max_trade_shares,
        BallparkError::TradeTooLarge
    );

    let quote = verify_quote(
        &ctx.accounts.instructions.to_account_info(),
        quote_ix_index,
        &config.price_signer,
        &market.key(),
        market.num_buckets,
        now,
        market.fees.quote_max_age_secs as i64,
        market.last_quote_ts,
    )?;
    let p = range_prob_ppm(&quote.probs, lo, hi);
    let fee = fee_bps(market.fees.base_fee_bps, market.fees.narrow_fee_bps, hi - lo + 1);
    let impact = impact_bps(shares, market.fees.impact_bps_per_k);
    let priced = price_buy(p, fee, impact, market.fees.min_price_ppm, shares)?;
    let cost = priced.amount;
    require!(cost <= max_cost, BallparkError::CostAboveMax);
    require_cosigned(&ctx.accounts.price_signer, config)?;
    let cost_i64 = i64::try_from(cost).map_err(|_| error!(BallparkError::MathOverflow))?;

    market.last_quote_ts = market.last_quote_ts.max(quote.ts);
    for i in lo as usize..=hi as usize {
        market.liab[i] = market.liab[i]
            .checked_add(shares)
            .ok_or(BallparkError::MathOverflow)?;
    }
    market.net_premium = market
        .net_premium
        .checked_add(cost_i64)
        .ok_or(BallparkError::MathOverflow)?;
    market.cost_basis_open = market
        .cost_basis_open
        .checked_add(cost)
        .ok_or(BallparkError::MathOverflow)?;
    market.volume = market
        .volume
        .checked_add(cost)
        .ok_or(BallparkError::MathOverflow)?;
    market.trades = market
        .trades
        .checked_add(1)
        .ok_or(BallparkError::MathOverflow)?;
    market.assert_solvent_after_buy()?;
    config.locked = config
        .locked
        .checked_add(cost)
        .ok_or(BallparkError::MathOverflow)?;

    let position = &mut ctx.accounts.position;
    if position.owner == Pubkey::default() {
        position.owner = ctx.accounts.trader.key();
        position.market = market.key();
        position.lo = lo;
        position.hi = hi;
        position.bump = ctx.bumps.position;
    }
    position.shares = position
        .shares
        .checked_add(shares)
        .ok_or(BallparkError::MathOverflow)?;
    position.cost_basis = position
        .cost_basis
        .checked_add(cost)
        .ok_or(BallparkError::MathOverflow)?;

    token::transfer(
        CpiContext::new(
            ctx.accounts.token_program.key(),
            Transfer {
                from: ctx.accounts.trader_usdc.to_account_info(),
                to: ctx.accounts.vault.to_account_info(),
                authority: ctx.accounts.trader.to_account_info(),
            },
        ),
        cost,
    )?;

    emit!(Bought {
        market: market.key(),
        owner: ctx.accounts.trader.key(),
        lo,
        hi,
        shares,
        amount: cost,
        price_ppm: priced.price_ppm,
        quote_ts: quote.ts,
        ts: now,
    });
    Ok(())
}

#[derive(Accounts)]
#[instruction(lo: u8, hi: u8)]
pub struct Sell<'info> {
    #[account(mut)]
    pub trader: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = vault)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [MARKET_SEED, &market.id.to_le_bytes()], bump = market.bump)]
    pub market: Account<'info, Market>,
    #[account(
        mut,
        seeds = [POSITION_SEED, market.key().as_ref(), trader.key().as_ref(), &[lo], &[hi]],
        bump = position.bump,
        constraint = position.owner == trader.key() @ BallparkError::Unauthorized,
    )]
    pub position: Account<'info, Position>,
    #[account(mut, constraint = trader_usdc.mint == config.usdc_mint @ BallparkError::WrongMint)]
    pub trader_usdc: Account<'info, TokenAccount>,
    #[account(mut)]
    pub vault: Account<'info, TokenAccount>,
    /// CHECK: the instructions sysvar, address-checked.
    #[account(address = solana_instructions_sysvar::ID)]
    pub instructions: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    /// Co-signs the transaction (read-only, never the fee payer). Must be config.price_signer:
    /// checked in the handler after the quote and price checks, with QuoteWrongSigner.
    pub price_signer: Signer<'info>,
}

pub fn handle_sell(
    ctx: Context<Sell>,
    lo: u8,
    hi: u8,
    shares: u64,
    min_proceeds: u64,
    quote_ix_index: u8,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let config = &mut ctx.accounts.config;
    let market = &mut ctx.accounts.market;
    let position = &mut ctx.accounts.position;
    // config.paused stops buys only. A sell still needs the market tradable and, after it, the
    // solvency invariant (without the sell reserve, which buys must leave for exactly this).
    market.require_tradable(now)?;
    market.require_range(lo, hi)?;
    require!(shares > 0, BallparkError::TradeTooSmall);
    require!(shares <= position.shares, BallparkError::InsufficientShares);
    // A sell that closes out the whole position is exempt from both size limits, so changing
    // them can never lock a holder in.
    let closing = shares == position.shares;
    require!(
        shares >= market.fees.min_trade_shares || closing,
        BallparkError::TradeTooSmall
    );
    require!(
        shares <= market.fees.max_trade_shares || closing,
        BallparkError::TradeTooLarge
    );

    let quote = verify_quote(
        &ctx.accounts.instructions.to_account_info(),
        quote_ix_index,
        &config.price_signer,
        &market.key(),
        market.num_buckets,
        now,
        market.fees.quote_max_age_secs as i64,
        market.last_quote_ts,
    )?;
    let p = range_prob_ppm(&quote.probs, lo, hi);
    let fee = fee_bps(market.fees.base_fee_bps, market.fees.narrow_fee_bps, hi - lo + 1);
    let impact = impact_bps(shares, market.fees.impact_bps_per_k);
    let priced = price_sell(p, fee, impact, shares)?;
    let proceeds = priced.amount;
    require!(proceeds >= min_proceeds, BallparkError::ProceedsBelowMin);
    require_cosigned(&ctx.accounts.price_signer, config)?;
    let proceeds_i64 = i64::try_from(proceeds).map_err(|_| error!(BallparkError::MathOverflow))?;

    // Pro-rata cost basis (rounded down; the whole basis when closing).
    let basis_out = if closing {
        position.cost_basis
    } else {
        u64::try_from((position.cost_basis as u128) * (shares as u128) / (position.shares as u128))
            .map_err(|_| error!(BallparkError::MathOverflow))?
    };

    market.last_quote_ts = market.last_quote_ts.max(quote.ts);
    for i in lo as usize..=hi as usize {
        market.liab[i] = market.liab[i]
            .checked_sub(shares)
            .ok_or(BallparkError::MathOverflow)?;
    }
    market.net_premium = market
        .net_premium
        .checked_sub(proceeds_i64)
        .ok_or(BallparkError::MathOverflow)?;
    market.cost_basis_open = market
        .cost_basis_open
        .checked_sub(basis_out)
        .ok_or(BallparkError::MathOverflow)?;
    market.volume = market
        .volume
        .checked_add(proceeds)
        .ok_or(BallparkError::MathOverflow)?;
    market.trades = market
        .trades
        .checked_add(1)
        .ok_or(BallparkError::MathOverflow)?;
    market.assert_solvent()?;
    config.locked = config
        .locked
        .checked_sub(proceeds)
        .ok_or(BallparkError::MathOverflow)?;

    position.shares -= shares;
    position.cost_basis -= basis_out;

    if proceeds > 0 {
        let bump = [config.bump];
        let seeds: &[&[u8]] = &[CONFIG_SEED, &bump];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.vault.to_account_info(),
                    to: ctx.accounts.trader_usdc.to_account_info(),
                    authority: config.to_account_info(),
                },
                &[seeds],
            ),
            proceeds,
        )?;
    }

    emit!(Sold {
        market: market.key(),
        owner: ctx.accounts.trader.key(),
        lo,
        hi,
        shares,
        amount: proceeds,
        price_ppm: priced.price_ppm,
        quote_ts: quote.ts,
        ts: now,
    });

    if position.shares == 0 {
        position.close(ctx.accounts.trader.to_account_info())?;
    }
    Ok(())
}
