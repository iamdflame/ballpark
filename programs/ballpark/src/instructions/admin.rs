//! Admin instructions. None of them can touch a trader's position or a settled market's owed
//! money: `withdraw` is limited to vault funds above `config.locked`, and there is no admin void.

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};

use crate::{
    constants::*,
    errors::BallparkError,
    events::{PoolDeposit, PoolWithdraw},
    program::Ballpark,
    state::Config,
};

/// Creates the config and the USDC vault. Only the program's upgrade authority can call it,
/// so nobody can front-run the deploy and make themselves admin.
#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    pub usdc_mint: Account<'info, Mint>,
    #[account(
        init,
        payer = admin,
        seeds = [VAULT_SEED],
        bump,
        token::mint = usdc_mint,
        token::authority = config,
        token::token_program = token_program,
    )]
    pub vault: Account<'info, TokenAccount>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()) @ BallparkError::Unauthorized)]
    pub program: Program<'info, Ballpark>,
    #[account(constraint = program_data.upgrade_authority_address == Some(admin.key()) @ BallparkError::Unauthorized)]
    pub program_data: Account<'info, ProgramData>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn handle_init_config(ctx: Context<InitConfig>, price_signer: Pubkey) -> Result<()> {
    require!(price_signer != Pubkey::default(), BallparkError::InvalidParams);
    let config = &mut ctx.accounts.config;
    config.admin = ctx.accounts.admin.key();
    config.price_signer = price_signer;
    config.usdc_mint = ctx.accounts.usdc_mint.key();
    config.vault = ctx.accounts.vault.key();
    config.paused = false;
    config.locked = 0;
    config.market_count = 0;
    config.bump = ctx.bumps.config;
    config.vault_bump = ctx.bumps.vault;
    Ok(())
}

#[derive(Accounts)]
pub struct AdminConfig<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ BallparkError::Unauthorized)]
    pub config: Account<'info, Config>,
}

/// The new admin co-signs, so the admin key can never be set to a key nobody holds.
#[derive(Accounts)]
pub struct SetAdmin<'info> {
    pub admin: Signer<'info>,
    pub new_admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ BallparkError::Unauthorized)]
    pub config: Account<'info, Config>,
}

pub fn handle_set_admin(ctx: Context<SetAdmin>) -> Result<()> {
    ctx.accounts.config.admin = ctx.accounts.new_admin.key();
    Ok(())
}

pub fn handle_set_price_signer(ctx: Context<AdminConfig>, price_signer: Pubkey) -> Result<()> {
    require!(price_signer != Pubkey::default(), BallparkError::InvalidParams);
    ctx.accounts.config.price_signer = price_signer;
    Ok(())
}

pub fn handle_set_paused(ctx: Context<AdminConfig>, paused: bool) -> Result<()> {
    ctx.accounts.config.paused = paused;
    Ok(())
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ BallparkError::Unauthorized, has_one = vault)]
    pub config: Account<'info, Config>,
    #[account(mut, constraint = admin_usdc.mint == config.usdc_mint @ BallparkError::WrongMint)]
    pub admin_usdc: Account<'info, TokenAccount>,
    #[account(mut)]
    pub vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

pub fn handle_deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
    require!(amount > 0, BallparkError::InvalidParams);
    token::transfer(
        CpiContext::new(
            ctx.accounts.token_program.key(),
            Transfer {
                from: ctx.accounts.admin_usdc.to_account_info(),
                to: ctx.accounts.vault.to_account_info(),
                authority: ctx.accounts.admin.to_account_info(),
            },
        ),
        amount,
    )?;
    ctx.accounts.vault.reload()?;
    emit!(PoolDeposit {
        amount,
        vault_balance: ctx.accounts.vault.amount,
        locked: ctx.accounts.config.locked,
        ts: Clock::get()?.unix_timestamp,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ BallparkError::Unauthorized, has_one = vault)]
    pub config: Account<'info, Config>,
    #[account(mut)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, constraint = destination.mint == config.usdc_mint @ BallparkError::WrongMint)]
    pub destination: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

/// Free funds only: amount <= vault balance - locked.
pub fn handle_withdraw(ctx: Context<Withdraw>, amount: u64) -> Result<()> {
    require!(amount > 0, BallparkError::InvalidParams);
    let free = ctx
        .accounts
        .vault
        .amount
        .checked_sub(ctx.accounts.config.locked)
        .ok_or(BallparkError::InsufficientFreeFunds)?;
    require!(amount <= free, BallparkError::InsufficientFreeFunds);
    let bump = [ctx.accounts.config.bump];
    let seeds: &[&[u8]] = &[CONFIG_SEED, &bump];
    token::transfer(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            Transfer {
                from: ctx.accounts.vault.to_account_info(),
                to: ctx.accounts.destination.to_account_info(),
                authority: ctx.accounts.config.to_account_info(),
            },
            &[seeds],
        ),
        amount,
    )?;
    ctx.accounts.vault.reload()?;
    require!(
        ctx.accounts.vault.amount >= ctx.accounts.config.locked,
        BallparkError::InsufficientFreeFunds
    );
    emit!(PoolWithdraw {
        amount,
        vault_balance: ctx.accounts.vault.amount,
        locked: ctx.accounts.config.locked,
        ts: Clock::get()?.unix_timestamp,
    });
    Ok(())
}
