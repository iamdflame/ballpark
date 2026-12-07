//! Signed fair-curve quotes, carried by a native Ed25519SigVerify instruction earlier in the
//! same transaction and read here through the instructions sysvar.
//!
//! Quote message (SPEC.md, exact bytes):
//!   0  4   magic "BPQ1"
//!   4  32  market pubkey
//!   36 8   ts: i64 LE, unix seconds when signed
//!   44 1   n: u8, number of buckets
//!   45 4n  probs: n x u32 LE, parts per million
//!
//! The runtime verifies every Ed25519 instruction before the transaction runs. What this module
//! must make sure of is that the bytes it reads are the bytes that were verified: exactly one
//! signature, and every offset pointing into the Ed25519 instruction itself (instruction
//! indexes u16::MAX). Otherwise a transaction could have the precompile verify one message
//! while this program reads another (the classic offset-spoofing bug).
//!
//! A transaction may carry only one Ed25519 instruction. With two honest quotes signed seconds
//! apart, one transaction could buy at the older price and sell at the newer one, atomically and
//! with no capital at risk; with one quote, stacked legs all trade at the same price.

use anchor_lang::prelude::*;
use solana_instructions_sysvar::{load_current_index_checked, load_instruction_at_checked};

use crate::{constants::*, errors::BallparkError};

/// Ed25519 instruction data: num_signatures u8, padding u8, then one 14-byte offsets record.
const ED25519_OFFSETS_START: usize = 2;
const ED25519_HEADER_LEN: usize = ED25519_OFFSETS_START + 14;
const PUBKEY_LEN: usize = 32;
const SIGNATURE_LEN: usize = 64;
const THIS_INSTRUCTION: u16 = u16::MAX;

#[derive(Debug, PartialEq, Eq)]
pub struct Quote {
    pub ts: i64,
    pub probs: Vec<u32>,
}

/// Everything a trade needs checked about its quote, in the order the checks run.
#[allow(clippy::too_many_arguments)]
pub fn verify_quote(
    instructions_sysvar: &AccountInfo,
    quote_ix_index: u8,
    price_signer: &Pubkey,
    market: &Pubkey,
    num_buckets: u8,
    now: i64,
    max_age_secs: i64,
    last_quote_ts: i64,
) -> Result<Quote> {
    let current = load_current_index_checked(instructions_sysvar)
        .map_err(|_| error!(BallparkError::QuoteMissing))?;
    require!(
        (quote_ix_index as u16) < current,
        BallparkError::QuoteMissing
    );
    let ix = load_instruction_at_checked(quote_ix_index as usize, instructions_sysvar)
        .map_err(|_| error!(BallparkError::QuoteMissing))?;
    require_keys_eq!(ix.program_id, ED25519_PROGRAM_ID, BallparkError::QuoteBadProgram);

    let (signer, message) = parse_ed25519_instruction(&ix.data)?;
    let quotes = {
        let data = instructions_sysvar.try_borrow_data()?;
        count_program_instructions(&data, &ED25519_PROGRAM_ID)
            .ok_or_else(|| error!(BallparkError::QuoteBadLayout))?
    };
    require!(quotes == 1, BallparkError::QuoteNotUnique);
    require_keys_eq!(signer, *price_signer, BallparkError::QuoteWrongSigner);
    let quote = parse_quote_message(message, market, num_buckets)?;
    check_quote_time(quote.ts, now, max_age_secs, last_quote_ts)?;
    Ok(quote)
}

fn read_u16(data: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([data[at], data[at + 1]])
}

fn read_u16_checked(data: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(data.get(at..at.checked_add(2)?)?.try_into().ok()?))
}

/// How many of the transaction's instructions call `program`, read straight from the
/// instructions sysvar's serialized form (the layout `load_instruction_at_checked` parses:
/// u16 count, u16 offset per instruction, then at each offset u16 account count, 33 bytes per
/// account, the 32-byte program id). Reads ids only, so it allocates nothing. None if the data
/// is malformed, which the runtime's own sysvar never is.
pub fn count_program_instructions(sysvar_data: &[u8], program: &Pubkey) -> Option<usize> {
    let n = read_u16_checked(sysvar_data, 0)? as usize;
    let mut count = 0;
    for i in 0..n {
        let start = read_u16_checked(sysvar_data, 2 + 2 * i)? as usize;
        let accounts = read_u16_checked(sysvar_data, start)? as usize;
        let id_at = start + 2 + accounts * 33;
        if sysvar_data.get(id_at..id_at + 32)? == program.as_ref() {
            count += 1;
        }
    }
    Some(count)
}

/// Returns (public key, message) of a single-signature Ed25519 instruction whose data lives
/// entirely in that instruction.
pub fn parse_ed25519_instruction(data: &[u8]) -> Result<(Pubkey, &[u8])> {
    let bad = || error!(BallparkError::QuoteBadLayout);
    if data.len() < ED25519_HEADER_LEN || data[0] != 1 {
        return Err(bad());
    }
    let o = ED25519_OFFSETS_START;
    let signature_offset = read_u16(data, o) as usize;
    let signature_ix = read_u16(data, o + 2);
    let public_key_offset = read_u16(data, o + 4) as usize;
    let public_key_ix = read_u16(data, o + 6);
    let message_offset = read_u16(data, o + 8) as usize;
    let message_size = read_u16(data, o + 10) as usize;
    let message_ix = read_u16(data, o + 12);
    if signature_ix != THIS_INSTRUCTION
        || public_key_ix != THIS_INSTRUCTION
        || message_ix != THIS_INSTRUCTION
    {
        return Err(bad());
    }
    data.get(signature_offset..signature_offset + SIGNATURE_LEN)
        .ok_or_else(bad)?;
    let pk = data
        .get(public_key_offset..public_key_offset + PUBKEY_LEN)
        .ok_or_else(bad)?;
    let message = data
        .get(message_offset..message_offset + message_size)
        .ok_or_else(bad)?;
    let mut key = [0u8; 32];
    key.copy_from_slice(pk);
    Ok((Pubkey::new_from_array(key), message))
}

pub fn parse_quote_message(msg: &[u8], market: &Pubkey, num_buckets: u8) -> Result<Quote> {
    require!(
        msg.len() >= QUOTE_HEADER_LEN && msg[0..4] == QUOTE_MAGIC,
        BallparkError::QuoteBadLayout
    );
    require!(msg[4..36] == market.to_bytes(), BallparkError::QuoteWrongMarket);
    let mut ts = [0u8; 8];
    ts.copy_from_slice(&msg[36..44]);
    let ts = i64::from_le_bytes(ts);
    let n = msg[44];
    require!(n == num_buckets, BallparkError::QuoteBucketCount);
    require!(
        msg.len() == QUOTE_HEADER_LEN + 4 * n as usize,
        BallparkError::QuoteBadLayout
    );
    let mut probs = Vec::with_capacity(n as usize);
    let mut sum: u64 = 0;
    for c in msg[QUOTE_HEADER_LEN..].chunks_exact(4) {
        let p = u32::from_le_bytes([c[0], c[1], c[2], c[3]]);
        sum += p as u64;
        probs.push(p);
    }
    require!(
        (PROB_SUM_MIN..=PROB_SUM_MAX).contains(&sum),
        BallparkError::QuoteBadSum
    );
    Ok(Quote { ts, probs })
}

/// ts <= now + 5; now - ts <= max age; ts + 10 >= the newest quote this market already used.
pub fn check_quote_time(ts: i64, now: i64, max_age_secs: i64, last_quote_ts: i64) -> Result<()> {
    require!(
        ts <= now.saturating_add(QUOTE_FUTURE_TOLERANCE_SECS),
        BallparkError::QuoteFromFuture
    );
    require!(
        now.saturating_sub(ts) <= max_age_secs,
        BallparkError::QuoteStale
    );
    require!(
        ts.saturating_add(QUOTE_REORDER_TOLERANCE_SECS) >= last_quote_ts,
        BallparkError::QuoteOutOfOrder
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(market: &Pubkey, ts: i64, probs: &[u32]) -> Vec<u8> {
        let mut m = Vec::new();
        m.extend_from_slice(b"BPQ1");
        m.extend_from_slice(market.as_ref());
        m.extend_from_slice(&ts.to_le_bytes());
        m.push(probs.len() as u8);
        for p in probs {
            m.extend_from_slice(&p.to_le_bytes());
        }
        m
    }

    /// The layout web3.js `Ed25519Program.createInstructionWithPublicKey` produces.
    fn ed25519_data(pk: &Pubkey, msg: &[u8], indexes: u16) -> Vec<u8> {
        let mut d = vec![1u8, 0];
        let pk_off = 16u16;
        let sig_off = 48u16;
        let msg_off = 112u16;
        for v in [sig_off, indexes, pk_off, indexes, msg_off, msg.len() as u16, indexes] {
            d.extend_from_slice(&v.to_le_bytes());
        }
        d.extend_from_slice(pk.as_ref());
        d.extend_from_slice(&[7u8; 64]);
        d.extend_from_slice(msg);
        d
    }

    #[test]
    fn reads_in_place_instruction() {
        let market = Pubkey::new_from_array([9; 32]);
        let signer = Pubkey::new_from_array([3; 32]);
        let msg = message(&market, 1_000, &[500_000, 500_000]);
        let data = ed25519_data(&signer, &msg, u16::MAX);
        let (pk, m) = parse_ed25519_instruction(&data).unwrap();
        assert_eq!(pk, signer);
        assert_eq!(m, &msg[..]);
        let q = parse_quote_message(m, &market, 2).unwrap();
        assert_eq!(q, Quote { ts: 1_000, probs: vec![500_000, 500_000] });
    }

    #[test]
    fn refuses_offsets_into_other_instructions() {
        let market = Pubkey::new_from_array([9; 32]);
        let msg = message(&market, 1_000, &[500_000, 500_000]);
        for idx in [0u16, 1, 2, 7] {
            let data = ed25519_data(&Pubkey::new_from_array([3; 32]), &msg, idx);
            assert_eq!(
                parse_ed25519_instruction(&data).unwrap_err(),
                error!(BallparkError::QuoteBadLayout)
            );
        }
        let mut two = ed25519_data(&Pubkey::new_from_array([3; 32]), &msg, u16::MAX);
        two[0] = 2;
        assert!(parse_ed25519_instruction(&two).is_err());
    }

    #[test]
    fn message_checks_are_named() {
        let market = Pubkey::new_from_array([9; 32]);
        let other = Pubkey::new_from_array([8; 32]);
        let msg = message(&market, 1_000, &[500_000, 500_000]);
        assert_eq!(
            parse_quote_message(&msg, &other, 2).unwrap_err(),
            error!(BallparkError::QuoteWrongMarket)
        );
        assert_eq!(
            parse_quote_message(&msg, &market, 3).unwrap_err(),
            error!(BallparkError::QuoteBucketCount)
        );
        let bad_sum = message(&market, 1_000, &[500_000, 489_999]);
        assert_eq!(
            parse_quote_message(&bad_sum, &market, 2).unwrap_err(),
            error!(BallparkError::QuoteBadSum)
        );
        let edge = message(&market, 1_000, &[500_000, 490_000]);
        assert!(parse_quote_message(&edge, &market, 2).is_ok());
        let mut magic = msg.clone();
        magic[0] = b'X';
        assert_eq!(
            parse_quote_message(&magic, &market, 2).unwrap_err(),
            error!(BallparkError::QuoteBadLayout)
        );
        let mut long = msg.clone();
        long.push(0);
        assert_eq!(
            parse_quote_message(&long, &market, 2).unwrap_err(),
            error!(BallparkError::QuoteBadLayout)
        );
    }

    /// B2's shared vectors (packages/sdk/test-vectors/quote.json): the same bytes the price
    /// service produces, run through this program's parser, must give the error each names.
    #[test]
    fn price_service_test_vectors() {
        use std::str::FromStr;
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/sdk/test-vectors/quote.json");
        let Ok(text) = std::fs::read_to_string(path) else {
            eprintln!("skipped: no vectors at {path}");
            return;
        };
        let doc: serde_json::Value = serde_json::from_str(&text).unwrap();
        let hex = |s: &str| -> Vec<u8> {
            (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
        };
        let mut checked = 0;
        for v in doc["vectors"].as_array().unwrap() {
            let name = v["name"].as_str().unwrap();
            let expect = v["expect"].as_str().unwrap();
            let data = hex(v["ed25519_ix_data_hex"].as_str().unwrap());
            let market = Pubkey::from_str(v["market"].as_str().unwrap()).unwrap();
            let signer = Pubkey::from_str(v["config_price_signer"].as_str().unwrap()).unwrap();
            let n = v["market_num_buckets"].as_u64().unwrap() as u8;
            let now = 1_796_601_600; // the vectors' signing time
            let got = (|| -> Result<()> {
                let (pk, msg) = parse_ed25519_instruction(&data)?;
                require_keys_eq!(pk, signer, BallparkError::QuoteWrongSigner);
                let q = parse_quote_message(msg, &market, n)?;
                check_quote_time(q.ts, now, 20, 0) // the default quote_max_age_secs
            })();
            let got = match got {
                Ok(()) => "ok".to_string(),
                Err(anchor_lang::error::Error::AnchorError(e)) => e.error_name.clone(),
                Err(e) => format!("{e:?}"),
            };
            assert_eq!(got, expect, "vector {name}");
            checked += 1;
        }
        assert!(checked >= 10, "only {checked} vectors");
    }

    #[test]
    fn time_window() {
        assert!(check_quote_time(100, 100, 20, 0).is_ok());
        assert!(check_quote_time(105, 100, 20, 0).is_ok());
        assert_eq!(
            check_quote_time(106, 100, 20, 0).unwrap_err(),
            error!(BallparkError::QuoteFromFuture)
        );
        assert!(check_quote_time(80, 100, 20, 0).is_ok());
        assert_eq!(
            check_quote_time(79, 100, 20, 0).unwrap_err(),
            error!(BallparkError::QuoteStale)
        );
        assert!(check_quote_time(90, 100, 20, 100).is_ok());
        assert_eq!(
            check_quote_time(89, 100, 20, 100).unwrap_err(),
            error!(BallparkError::QuoteOutOfOrder)
        );
        assert_eq!(
            check_quote_time(i64::MIN, 100, 20, 0).unwrap_err(),
            error!(BallparkError::QuoteStale)
        );
    }

    /// The counter against the runtime's own serializer for the instructions sysvar.
    #[test]
    fn counts_ed25519_instructions_in_the_sysvar_layout() {
        use anchor_lang::solana_program::sysvar::instructions::{
            construct_instructions_data, BorrowedAccountMeta, BorrowedInstruction,
        };
        fn ix<'a>(program_id: &'a Pubkey, keys: &'a [Pubkey], data: &'a [u8]) -> BorrowedInstruction<'a> {
            BorrowedInstruction {
                program_id,
                accounts: keys
                    .iter()
                    .enumerate()
                    .map(|(i, k)| BorrowedAccountMeta { pubkey: k, is_signer: i == 0, is_writable: i % 2 == 0 })
                    .collect(),
                data,
            }
        }
        let ed = ED25519_PROGRAM_ID;
        let me = Pubkey::new_from_array([5; 32]);
        let keys: Vec<Pubkey> = (1..=12u8).map(|i| Pubkey::new_from_array([i; 32])).collect();
        let none: [Pubkey; 0] = [];
        let budget = [0u8; 9];
        let quote = [1u8; 120];
        let trade = [2u8; 27];
        let one = construct_instructions_data(&[
            ix(&me, &keys[..2], &budget), // e.g. a compute-budget instruction
            ix(&ed, &none, &quote),
            ix(&me, &keys, &trade),
            ix(&me, &keys, &trade),
        ]);
        assert_eq!(count_program_instructions(&one, &ed), Some(1));
        assert_eq!(count_program_instructions(&one, &me), Some(3));
        let two = construct_instructions_data(&[
            ix(&ed, &none, &quote),
            ix(&ed, &none, &quote),
            ix(&me, &keys, &trade),
            ix(&me, &keys, &trade),
        ]);
        assert_eq!(count_program_instructions(&two, &ed), Some(2));
        // A second quote after the trade counts too.
        let after = construct_instructions_data(&[
            ix(&ed, &none, &quote),
            ix(&me, &keys, &trade),
            ix(&ed, &none, &quote),
        ]);
        assert_eq!(count_program_instructions(&after, &ed), Some(2));
        assert_eq!(count_program_instructions(&one[..40], &ed), None);
        assert_eq!(count_program_instructions(&[], &ed), None);
    }
}
