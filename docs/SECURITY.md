# Security

## The independent read

Before any mainnet deploy, a reviewer who had not built Ballpark read all of it:
- the whole program, 2,113 lines;
- the price service, as far as it decides what gets signed.

Each finding was reproduced on the built program in LiteSVM. After every one of those 120 transactions, the reviewer checked the solvency rule: the vault holds at least what the markets need, and that equals the sum of what each market needs. All 120 checks passed.

No finding let anyone take money owed to a position. There were 2 High, 4 Medium, 4 Low and 6 Info findings. Each one, and what changed, is below.

## Findings and what changed

| | Finding | Now |
|---|---|---|
| **H1** | A signed price could be used by anyone for 30 seconds. When prices moved, a trader could put two quotes in one transaction, buy on the old one and sell on the new one, at no risk. In the reproduction this took $99.97 of a market's $100 pool. | **Fixed.** Every buy and sell needs a second signature from the price service, added only after it checks the live price ([`trade.rs`](../programs/ballpark/src/instructions/trade.rs), `require_cosigned`; [`cosign.ts`](../packages/sdk/src/server/cosign.ts)). A transaction may carry only one quote ([`quote.rs`](../programs/ballpark/src/quote.rs)). Each market sets how long a price lasts, 60 seconds at most; Ballpark's markets use 30. The program alone would still accept the same trade split across two transactions; the price check after you sign is what refuses it (below). |
| **H2** | One key is both the upgrade key and the admin. Whoever holds it can replace the program. | **Open, and said plainly** in [FUNDS.md](FUNDS.md). |
| **M1** | When one bucket's payout used up a market's whole pool, other holders could not sell. | **Fixed for buys, reduced for sells.** Buys must leave 10% of the pool unused. Sells may use that reserve, so a run of large sells can use it up; the admin can then add money to the market's pool (`top_up_market`). |
| **M2** | A Split or Refund result on any bucket could void the market ahead of a YES on another. | **Fixed.** A Split or Refund can void a market only 72 hours after its settlement time; a YES settles at once. |
| **M3** | A result account that existed before the market could settle it. | **Fixed.** Refused with `ResultPredatesMarket`. |
| **M4** | A stolen price-service key can take a market's free pool money. | **Limited by design.** The loss is capped at each market's pool (in the reproduction, $79.16 of a $100 pool), and money owed to positions is out of reach. The admin can replace the key (`set_price_signer`) or pause. |
| **L1** | After a one-day deadline, a void could beat a final YES that nobody had submitted. | **Fixed.** The deadline is at least 7 days after close. |
| **L2** | With very low fees, a quote summing to 0.99 could sell a whole ladder for less than $1. | **Fixed.** The program requires a fee floor (`MIN_WIDEST_RANGE_FEE_BPS`) under which no cover of every bucket costs less than $1. |
| **L3** | The admin could freeze exits by shrinking the maximum trade size. | **Fixed for sizes.** Selling a whole position ignores size limits. Fee changes still apply at once; [FUNDS.md](FUNDS.md) says so. |
| **L4** | The price service could sign a price for a bracket that had stopped trading, however old. | **Fixed.** A bracket's last price stands in for 60 seconds at most. After that, the bracket counts as unknown, and a market with an unknown bracket is not quoted at all ([`curve.ts`](../packages/sdk/src/curve.ts)). Our own check of this fix found that a bracket with no price used to be sold at the 1-cent minimum; that is fixed too. |
| **I1** | Jupiter does not write a result account for every bracket. | **Measured and said plainly.** In 49 finished number markets Jupiter listed, the winner had a result in 39 and none in 10 ([evidence](../evidence/SETTLEMENT.md)). [FUNDS.md](FUNDS.md) says what happens then: the market voids at its deadline. |
| **I2** | Size limits apply per trade, not per position. | **By design.** Each market's pool cap is the bound. |
| **I3** | Jupiter results are final once written, and USDC can be frozen by Circle. | **Said plainly** in [FUNDS.md](FUNDS.md). |
| **I4** | No instruction closed a finished market's account. | **Fixed.** `close_market` closes it once nothing is owed. |
| **I5** | A quote stops working 10 seconds after a newer one is used, so a slow wallet approval can fail. | **Handled in the app.** It fetches the price right before asking the wallet, and explains a refusal in plain words. Nothing is charged. |
| **I6** | The settlement crank paid its fees with the price-service key. | **Fixed.** The crank refuses to run with the price-service key as its payer. |

## The price check after you sign

The price service adds its signature only when the live price of every range in the trade is still inside the spread it was quoted at. That works both ways:
- if the live price moved past the quoted price in the trader's favour, the pool would sell at a stale price, so the trade is refused;
- if it moved past the spread against the trader, they would pay more, or receive less, than the same trade now, so it is refused too.

The second refusal is skipped only when a new quote could not do better for the trader, for example a buy already at the 1-cent minimum. Either way the trade never lands and nothing is charged. The service never changes a price; it can only decline to sign ([`cosign.ts`](../packages/sdk/src/server/cosign.ts), `lastLook`).

## How it was checked

Run again on 7 December 2026, on the program as it is in this repository:

- **The build.** `anchor build` gives the same program byte for byte: 457,200 bytes, sha256 `a89350a1e0e3281f95d23656b52e31aaa1b4ba4fcb7393cbdfe1f536f083b5bc`.
- **Rust unit tests.** 20 passed (`cargo test -p ballpark`).
- **LiteSVM suite.** 65 tests passed. After every transaction it checks the solvency rule (`node --test tests/ballpark.test.ts`).
- **On a real validator.** The same suite against `solana-test-validator` 4.4.2, with Jupiter's real result accounts cloned from mainnet: 56 passed, 0 failed, 2 skipped because they need a clock the validator cannot set (they run on LiteSVM). 142 solvency checks (`tests/run-validator.sh`).
- **The app's trade path, end to end, on that validator.** 28 of 28 checks: buy, sell, a double tap, a refused price signer, the price check after you sign in both directions, a trade missing the price service's signature, settlement from Jupiter's real YES account inside the winner's one-tap collect, and the loser's redeem (`app/scripts/e2e-localnet.sh`).
- **The reviewer's attacks, re-run on the fixed program.** 174 solvency checks passed; [output](../evidence/security/repro-after-fixes.txt).
- **TypeScript.** 81 SDK tests and 122 app tests pass (8 December).

Nothing on this page has run on mainnet yet.

## The test network

Jupiter Prediction does not exist on Solana's devnet, so the devnet build differs from mainnet's in one constant: whose result accounts settle a market ([`constants.rs`](../programs/ballpark/src/constants.rs), the `devnet` feature). There it is [`programs/results-relay`](../programs/results-relay/src/lib.rs), which holds copies of Jupiter's mainnet results in the same layout and at the same seeds. One key may write a copy, each copy is written once, and that key has no power over the vault, the prices or a position. It is still a key of ours deciding results, which is why it exists only where the money is play money.

**Adding it did not change the mainnet program.** Built with the same toolchain (cargo-build-sbf 4.5.0) from the commit before the switch and from the commit after it, without the feature, the program is the same byte for byte: sha256 `ac6023ce429bb0abe1b84828f8e2f7953ed98293a446b80c53016f29e424ac5f`. (It is not the `a89350a1…` above because that one was built with an earlier toolchain.)

[`app/scripts/rehearse-testnet.ts`](../app/scripts/rehearse-testnet.ts) runs the relay and the play-money faucet against a local chain. The finished question it uses settled on the bracket Jupiter names.

## Still open

- **The upgrade key (H2).** One key can replace the program.
- **The price service is part of the defence.** The program refuses two quotes in one transaction; the same trade split across two transactions is refused only by the price check after you sign.
- **A stolen price-service key** can lose up to each market's pool (M4).
- **Fee changes apply at once** (L3).
- **Two YES results on one market.** If Jupiter ever wrote two, the first one submitted settles the market.
- **Jupiter's coverage** (I1): a market whose winning bracket never gets a result is voided, not paid.

## Reporting a problem

Please report anything that could cost a user money privately, through this repository's **Security** tab: "Report a vulnerability". Do not open a public issue.
