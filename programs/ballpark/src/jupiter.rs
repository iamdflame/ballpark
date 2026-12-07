//! Reading Jupiter Prediction's `MarketResult` accounts (program 3ZZuTbw…, IDL v0.10.0).
//! Layout after the 8-byte discriminator, borsh: market_id: string (u32 LE length + ASCII),
//! outcome: u8 (0 No, 1 Yes, 2 Split, 3 Refund), settlement_time: i64, claims_enabled: bool,
//! created_at: i64, bump: u8. Real accounts are allocated larger than the data (95 bytes for a
//! 32-char id), so trailing bytes are ignored.

use anchor_lang::prelude::*;

use crate::{constants::*, errors::BallparkError};

#[derive(Debug, PartialEq, Eq)]
pub struct MarketResultData<'a> {
    pub market_id: &'a [u8],
    pub outcome: u8,
    pub settlement_time: i64,
    pub claims_enabled: bool,
    pub created_at: i64,
    pub bump: u8,
}

fn read_i64(data: &[u8], at: usize) -> i64 {
    let mut b = [0u8; 8];
    b.copy_from_slice(&data[at..at + 8]);
    i64::from_le_bytes(b)
}

pub fn parse_market_result(data: &[u8]) -> Result<MarketResultData<'_>> {
    let bad = || error!(BallparkError::ResultBadData);
    if data.len() < 12 || data[..8] != MARKET_RESULT_DISCRIMINATOR {
        return Err(bad());
    }
    let len = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as usize;
    // The id is a PDA seed, so it is at most 32 bytes.
    if len == 0 || len > 32 {
        return Err(bad());
    }
    let id_end = 12 + len;
    if data.len() < id_end + 1 + 8 + 1 + 8 + 1 {
        return Err(bad());
    }
    let outcome = data[id_end];
    if outcome > OUTCOME_REFUND {
        return Err(bad());
    }
    let settlement_time = read_i64(data, id_end + 1);
    let claims_enabled = match data[id_end + 9] {
        0 => false,
        1 => true,
        _ => return Err(bad()),
    };
    let created_at = read_i64(data, id_end + 10);
    let bump = data[id_end + 18];
    Ok(MarketResultData {
        market_id: &data[12..id_end],
        outcome,
        settlement_time,
        claims_enabled,
        created_at,
        bump,
    })
}

/// The account must sit at PDA(["market_result", market_id], Jupiter) with its stored bump,
/// so the data cannot describe a different Jupiter market than the address it lives at.
pub fn verify_result_address(r: &MarketResultData, key: &Pubkey) -> Result<()> {
    let derived = Pubkey::create_program_address(
        &[MARKET_RESULT_SEED, r.market_id, &[r.bump]],
        &JUPITER_PREDICTION_PROGRAM_ID,
    )
    .map_err(|_| error!(BallparkError::ResultBadData))?;
    require_keys_eq!(derived, *key, BallparkError::ResultBadData);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(s: &str) -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    // Mainnet account GmM6ontD2wET7i5BehRbEHpDVoZBX7i78haN9nV84yt5 (240-259 of POLY-831375), read 2026-12-07.
    const YES_240_259: &str = "e474c0ea7d36458e200000003636626561623333353031373633313265396231333633363764613666626630016f93886a00000000016e93886a00000000ff0000000000000000000000000000000000000000000000000000000000000000";
    // Mainnet account 2vJuEW8SH4wuo3PJAQtoUfQZcyL3XhmDMHXmbyPPoLfs (280-299 of POLY-831375).
    const NO_280_299: &str = "e474c0ea7d36458e200000003562616134383231313264633232666530653735376364616466623663353231006d93886a00000000016c93886a00000000ff0000000000000000000000000000000000000000000000000000000000000000";

    #[test]
    fn parses_real_yes_and_no_accounts() {
        let yes = hex(YES_240_259);
        let r = parse_market_result(&yes).unwrap();
        assert_eq!(r.market_id, b"66beab3350176312e9b136367da6fbf0");
        assert_eq!(r.outcome, OUTCOME_YES);
        assert_eq!(r.settlement_time, 1_787_335_535);
        assert!(r.claims_enabled);
        assert_eq!(r.bump, 255);
        let no = hex(NO_280_299);
        let r = parse_market_result(&no).unwrap();
        assert_eq!(r.market_id, b"5baa482112dc22fe0e757cdadfb6c521");
        assert_eq!(r.outcome, OUTCOME_NO);
    }

    #[test]
    fn rejects_malformed_data() {
        let good = hex(YES_240_259);
        let mut d = good.clone();
        d[0] ^= 1; // discriminator
        assert!(parse_market_result(&d).is_err());
        let mut d = good.clone();
        d[8] = 33; // id longer than a seed
        assert!(parse_market_result(&d).is_err());
        assert!(parse_market_result(&good[..62]).is_err()); // truncated before bump
        let mut d = good.clone();
        d[44] = 4; // unknown outcome
        assert!(parse_market_result(&d).is_err());
        let mut d = good.clone();
        d[53] = 2; // bool that is neither 0 nor 1
        assert!(parse_market_result(&d).is_err());
    }
}
