use anchor_lang::prelude::*;

/// Every refusal the program makes, by name. The first 29 follow SPEC.md's list in order
/// (codes 6000..=6028); the rest are additions documented in the build report.
#[error_code]
pub enum BallparkError {
    #[msg("No Ed25519 quote instruction at quote_ix_index before this instruction")]
    QuoteMissing, // 6000
    #[msg("The quote instruction is not the native Ed25519 program")]
    QuoteBadProgram, // 6001
    #[msg("The Ed25519 instruction or the quote message does not have the required layout")]
    QuoteBadLayout, // 6002
    #[msg("The quote was not signed by the configured price signer")]
    QuoteWrongSigner, // 6003
    #[msg("The quote is for a different market")]
    QuoteWrongMarket, // 6004
    #[msg("The quote is older than this market's maximum quote age")]
    QuoteStale, // 6005
    #[msg("The quote is timestamped in the future")]
    QuoteFromFuture, // 6006
    #[msg("The quote is older than one this market already used")]
    QuoteOutOfOrder, // 6007
    #[msg("The quote's probabilities do not sum to 1,000,000 ppm within tolerance")]
    QuoteBadSum, // 6008
    #[msg("The quote's bucket count does not match the market")]
    QuoteBucketCount, // 6009
    #[msg("The range or bucket is outside the market")]
    RangeInvalid, // 6010
    #[msg("The cost is above the trader's maximum")]
    CostAboveMax, // 6011
    #[msg("The proceeds are below the trader's minimum")]
    ProceedsBelowMin, // 6012
    #[msg("The market has closed for trading")]
    MarketClosed, // 6013
    #[msg("The market is not open (settled, voided, or its buckets are not all set)")]
    MarketNotOpen, // 6014
    #[msg("Trading is paused")]
    Paused, // 6015
    #[msg("The trade would let the market's worst case exceed its cap (a buy must also leave the sell reserve)")]
    CapExceeded, // 6016
    #[msg("The trade is below the minimum size")]
    TradeTooSmall, // 6017
    #[msg("The trade is above the maximum size")]
    TradeTooLarge, // 6018
    #[msg("The result account is not owned by Jupiter Prediction")]
    ResultWrongOwner, // 6019
    #[msg("The result account is not the one recorded for this bucket")]
    ResultWrongAccount, // 6020
    #[msg("The result account does not hold a valid Jupiter MarketResult at its address")]
    ResultBadData, // 6021
    #[msg("The result for this bucket is NO")]
    ResultIsNo, // 6022
    #[msg("The result is not final (claims disabled or before its settlement time)")]
    ResultNotFinal, // 6023
    #[msg("The market has not closed yet")]
    NotClosedYet, // 6024
    #[msg("The market's settlement deadline has not passed")]
    DeadlineNotReached, // 6025
    #[msg("The signer is not authorized")]
    Unauthorized, // 6026
    #[msg("Not enough free funds in the vault")]
    InsufficientFreeFunds, // 6027
    #[msg("Math overflow")]
    MathOverflow, // 6028
    // ----------------------------------------------------------- additions
    #[msg("Invalid market or fee parameters")]
    InvalidParams, // 6029
    #[msg("This range would price above $0.99 per share; the pool does not sell it")]
    PriceTooHigh, // 6030
    #[msg("The market is not settled or voided yet")]
    NotSettled, // 6031
    #[msg("The position holds fewer shares than requested")]
    InsufficientShares, // 6032
    #[msg("Token account has the wrong mint")]
    WrongMint, // 6033
    #[msg("The transaction carries more than one Ed25519 instruction; a trade takes exactly one quote")]
    QuoteNotUnique, // 6034
    #[msg("The result account was created before this market")]
    ResultPredatesMarket, // 6035
    #[msg("The market still owes positions money; it can close once every payout is redeemed")]
    OwedOutstanding, // 6036
}
