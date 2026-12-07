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
    require_keys_eq!(signer, *price_signer, BallparkError::QuoteWrongSigner);
    let quote = parse_quote_message(message, market, num_buckets)?;
    check_quote_time(quote.ts, now, max_age_secs, last_quote_ts)?;
    Ok(quote)
}

fn read_u16(data: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([data[at], data[at + 1]])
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
                check_quote_time(q.ts, now, 30, 0)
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
        assert!(check_quote_time(100, 100, 30, 0).is_ok());
        assert!(check_quote_time(105, 100, 30, 0).is_ok());
        assert_eq!(
            check_quote_time(106, 100, 30, 0).unwrap_err(),
            error!(BallparkError::QuoteFromFuture)
        );
        assert!(check_quote_time(70, 100, 30, 0).is_ok());
        assert_eq!(
            check_quote_time(69, 100, 30, 0).unwrap_err(),
            error!(BallparkError::QuoteStale)
        );
        assert!(check_quote_time(90, 100, 30, 100).is_ok());
        assert_eq!(
            check_quote_time(89, 100, 30, 100).unwrap_err(),
            error!(BallparkError::QuoteOutOfOrder)
        );
        assert_eq!(
            check_quote_time(i64::MIN, 100, 30, 0).unwrap_err(),
            error!(BallparkError::QuoteStale)
        );
    }
}
