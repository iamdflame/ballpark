//! For Solana's public test network only.
//!
//! Ballpark settles from the result accounts Jupiter Prediction writes on mainnet. Jupiter Prediction does not exist on
//! devnet, so this program stands in for it there: it holds copies of Jupiter's results, byte for byte in the same layout
//! and at the same seeds (`["market_result", market_id]`), so Ballpark's settlement code is the same on both networks.
//!
//! One key may write, and each result can be written once and never changed. On mainnet nothing of ours decides a
//! result: Ballpark's mainnet build reads Jupiter's own program and does not know this one.

use anchor_lang::prelude::*;
use anchor_lang::system_program::{create_account, CreateAccount};

declare_id!("2jxZC6fPmVwQVWAD7FkRcx7xdFfNKaHkiSqPFQLbUrgX");

/// The relay's key. It copies results; it has no power over Ballpark's money.
pub const WRITER: Pubkey = pubkey!("13aXmv5EZQZcgyEVNLMXQKmY8LTiczuM9uz6FnH8y3QU");
/// sha256("account:MarketResult")[0..8], as Jupiter's program writes it.
pub const DISCRIMINATOR: [u8; 8] = [0xe4, 0x74, 0xc0, 0xea, 0x7d, 0x36, 0x45, 0x8e];
pub const SEED: &[u8] = b"market_result";

#[program]
pub mod results_relay {
    use super::*;

    /// Writes one result. `data` is the mainnet account's bytes: discriminator, market_id (u32 length and ASCII),
    /// outcome u8, settlement_time i64, claims_enabled bool, created_at i64, bump u8. Only the bump differs here.
    pub fn write(ctx: Context<Write>, data: Vec<u8>) -> Result<()> {
        require_keys_eq!(ctx.accounts.writer.key(), WRITER, RelayError::NotTheWriter);
        require!(data.len() >= 12 && data.len() <= 256 && data[..8] == DISCRIMINATOR, RelayError::BadData);
        let len = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as usize;
        require!(len > 0 && len <= 32 && data.len() >= 12 + len + 19, RelayError::BadData);
        let id = &data[12..12 + len];
        let (expected, bump) = Pubkey::find_program_address(&[SEED, id], &crate::ID);
        let result = &ctx.accounts.result;
        require_keys_eq!(result.key(), expected, RelayError::WrongAddress);
        require!(result.data_is_empty(), RelayError::AlreadyWritten);

        create_account(
            CpiContext::new_with_signer(
                system_program::ID,
                CreateAccount { from: ctx.accounts.writer.to_account_info(), to: result.to_account_info() },
                &[&[SEED, id, &[bump]]],
            ),
            Rent::get()?.minimum_balance(data.len()),
            data.len() as u64,
            &crate::ID,
        )?;
        let mut out = result.try_borrow_mut_data()?;
        out.copy_from_slice(&data);
        out[12 + len + 18] = bump;
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Write<'info> {
    #[account(mut)]
    pub writer: Signer<'info>,
    /// CHECK: its address is derived from the result's own market_id, and it must not exist yet.
    #[account(mut)]
    pub result: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[error_code]
pub enum RelayError {
    #[msg("only the relay's key writes results")]
    NotTheWriter,
    #[msg("not a MarketResult in Jupiter's layout")]
    BadData,
    #[msg("a result lives at the address derived from its market_id")]
    WrongAddress,
    #[msg("a result is written once")]
    AlreadyWritten,
}
