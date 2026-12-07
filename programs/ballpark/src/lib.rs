//! Ballpark: a market for numbers. A market is one numeric question split into N adjacent
//! buckets; a trader buys any range of them from one pool in one transaction, priced from a
//! fair curve the price signer signs off-chain and the trade carries in an Ed25519 instruction.
//! Each market's worst case is capped on-chain, and markets settle permissionlessly from
//! Jupiter Prediction's on-chain `MarketResult` accounts, whose addresses are fixed per bucket
//! when the market is created. There is no admin void and no admin path to a trader's position
//! or to money a settled market owes. Every trade is also co-signed by the price signer, whose
//! server re-checks the live price before it signs.

use anchor_lang::prelude::*;

pub mod constants;
pub mod errors;
pub mod events;
pub mod instructions;
pub mod jupiter;
pub mod pricing;
pub mod quote;
pub mod state;

pub use constants::*;
pub use instructions::*;
pub use state::{CreateMarketParams, FeeParams};

declare_id!("6zzBQ6pizm1kEPXsvHUFALbLNAFQWnGRPfufCAgbbcQ3");

#[program]
pub mod ballpark {
    use super::*;

    // ------------------------------------------------------------------ admin

    pub fn init_config(ctx: Context<InitConfig>, price_signer: Pubkey) -> Result<()> {
        instructions::admin::handle_init_config(ctx, price_signer)
    }

    pub fn set_admin(ctx: Context<SetAdmin>) -> Result<()> {
        instructions::admin::handle_set_admin(ctx)
    }

    pub fn set_price_signer(ctx: Context<AdminConfig>, price_signer: Pubkey) -> Result<()> {
        instructions::admin::handle_set_price_signer(ctx, price_signer)
    }

    pub fn set_paused(ctx: Context<AdminConfig>, paused: bool) -> Result<()> {
        instructions::admin::handle_set_paused(ctx, paused)
    }

    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        instructions::admin::handle_deposit(ctx, amount)
    }

    pub fn withdraw(ctx: Context<Withdraw>, amount: u64) -> Result<()> {
        instructions::admin::handle_withdraw(ctx, amount)
    }

    pub fn create_market(ctx: Context<CreateMarket>, params: CreateMarketParams) -> Result<()> {
        instructions::market::handle_create_market(ctx, params)
    }

    pub fn add_buckets(
        ctx: Context<AdminMarket>,
        start: u8,
        lower: Vec<i64>,
        result_accounts: Vec<Pubkey>,
    ) -> Result<()> {
        instructions::market::handle_add_buckets(ctx, start, lower, result_accounts)
    }

    pub fn set_market_paused(ctx: Context<AdminMarket>, paused: bool) -> Result<()> {
        instructions::market::handle_set_market_paused(ctx, paused)
    }

    pub fn set_market_fees(ctx: Context<AdminMarket>, fees: FeeParams) -> Result<()> {
        instructions::market::handle_set_market_fees(ctx, fees)
    }

    pub fn top_up_market(ctx: Context<TopUpMarket>, amount: u64) -> Result<()> {
        instructions::market::handle_top_up_market(ctx, amount)
    }

    pub fn close_market(ctx: Context<CloseMarket>) -> Result<()> {
        instructions::market::handle_close_market(ctx)
    }

    // ----------------------------------------------------------------- trader

    pub fn buy(
        ctx: Context<Buy>,
        lo: u8,
        hi: u8,
        shares: u64,
        max_cost: u64,
        quote_ix_index: u8,
    ) -> Result<()> {
        instructions::trade::handle_buy(ctx, lo, hi, shares, max_cost, quote_ix_index)
    }

    pub fn sell(
        ctx: Context<Sell>,
        lo: u8,
        hi: u8,
        shares: u64,
        min_proceeds: u64,
        quote_ix_index: u8,
    ) -> Result<()> {
        instructions::trade::handle_sell(ctx, lo, hi, shares, min_proceeds, quote_ix_index)
    }

    pub fn redeem(ctx: Context<Redeem>) -> Result<()> {
        instructions::redeem::handle_redeem(ctx)
    }

    // ----------------------------------------------------------------- anyone

    pub fn settle(ctx: Context<Settle>, bucket: u8) -> Result<()> {
        instructions::settle::handle_settle(ctx, bucket)
    }

    pub fn void_expired(ctx: Context<VoidExpired>) -> Result<()> {
        instructions::settle::handle_void_expired(ctx)
    }
}
