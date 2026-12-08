# Ballpark

**Bet on the number, not yes or no.** Ballpark is a market for numbers on Solana: you pick any range of a number (how many times Elon Musk posts this week, a film's opening weekend, Bitcoin on Friday), buy it in one trade at one price, and get paid if the number lands in your range.

[![Ballpark: the crowd's curve for a live question, with the range 280 to 339 in the light](docs/media/home.jpg)](https://ballpark-ecru.vercel.app)

**[Open it and buy a range](https://ballpark-ecru.vercel.app)** · [the film, under two minutes](https://ballpark-ecru.vercel.app/pitch) · [the code, in two and a half minutes](https://ballpark-ecru.vercel.app/walkthrough) · [the research](https://ballpark-ecru.vercel.app/research) · [how it works](https://ballpark-ecru.vercel.app/how-it-works)

[![A stranger buys a range](https://github.com/iamdflame/ballpark/actions/workflows/stranger.yml/badge.svg)](https://github.com/iamdflame/ballpark/actions/workflows/stranger.yml) [![Settle and check](https://github.com/iamdflame/ballpark/actions/workflows/settle.yml/badge.svg)](https://github.com/iamdflame/ballpark/actions/workflows/settle.yml)

## What to look at first

1. **[Buy a range](https://ballpark-ecru.vercel.app).** Drag the two stakes, then press Buy. You need no wallet: one tap makes a test wallet in your browser, puts $500 of play money in it and places the trade on Solana's devnet. The price, the payout and the light follow your hand, from live prices.
2. **[The light rig](https://ballpark-ecru.vercel.app/#rig)**, further down the same page: every range of one question as a lamp, 465 of them, all sold from one pool.
3. **[Every market](https://ballpark-ecru.vercel.app/markets)**, from Nvidia's value to Santa's gifts, each with the crowd's curve right now.
4. **[A stranger buys a range](https://github.com/iamdflame/ballpark/actions/workflows/stranger.yml)**: twice a day, on GitHub's machines, a clean browser with no wallet buys on the live site, finds its range in the portfolio, sells half and buys again, in Chrome, Firefox and Safari's engine. Each run has its video and its transactions.
5. **[The settlement record](evidence/SETTLEMENT.md)**: we published a rule for which results Jupiter Prediction writes on Solana, waited for a live market to finish, and checked it. It held on all nine brackets, and the winning result was on chain one second after the question resolved.

<!-- status -->
## What is live, and what is not

| | |
|---|---|
| **Trading, on Solana's test network** | Live: https://ballpark-ecru.vercel.app. Real questions and live prices, play money. No wallet needed: press Buy, and one tap makes a test wallet with $500 in it and places the trade on devnet. Your own wallet works too, set to Devnet. |
| **The program** (buy, sell, settle, refund, collect) | On devnet: [`6zzBQ6pizm1kEPXsvHUFALbLNAFQWnGRPfufCAgbbcQ3`](https://explorer.solana.com/address/6zzBQ6pizm1kEPXsvHUFALbLNAFQWnGRPfufCAgbbcQ3?cluster=devnet). It is the mainnet program with one constant changed: Jupiter Prediction does not exist on devnet, so markets there settle from copies of its mainnet results ([`programs/results-relay`](programs/results-relay/src/lib.rs)). |
| **Results and settling** | By themselves: every ten minutes [a job](.github/workflows/settle.yml) asks the site to copy finished results from Jupiter on mainnet and settle those markets. Anyone can also press Settle. |
| **Real money on mainnet** | Not yet. Nothing here takes real money. |

The tag [`submission`](https://github.com/iamdflame/ballpark/tree/submission) is the last commit pushed before the hackathon closed. What came after it is in [the history](https://github.com/iamdflame/ballpark/compare/submission...main): opening the test network, the pages around the trading screen, and fixes.
<!-- /status -->

## How it works

**A range is one position.** The program prices any run of brackets from one pool. A share of a range costs the crowd's chance of it plus a fee (1%, and 2% shared across its brackets), and pays $1 if the number lands there.

**Prices ride inside the trade.** A price service reads the live brackets on Jupiter Prediction, scales them to 100%, and signs the curve. The trader's own transaction carries that signed curve, and the program checks it: the right signer, this market, not stale. After the trader signs, the service takes one last look at the live price, and countersigns only if it has not moved by more than the fee, in either direction. A stale price cannot be used against the pool, or against the trader.

**Nobody at Ballpark decides a result.** Jupiter Prediction writes a result account on Solana for the brackets people trade there. The program reads the account itself: the right owner, the right address, final, and written after the market opened. Anyone can press Settle, and a winner can settle and collect in one transaction. If no result ever comes, everyone gets back what they paid, fees included.

**The vault can always pay.** After every buy and sell, the program checks that the vault holds enough to pay whichever bracket wins, or to refund every position, and refuses any trade that would break that.

| Part | Where |
|---|---|
| The program | [`programs/ballpark`](programs/ballpark/src) |
| Prices, quotes, the last look, the market list | [`packages/sdk`](packages/sdk/src) |
| The web app: Next.js, the trade engine, every page | [`app`](app/src) |
| Launch, seeding, settling and checking | [`scripts`](scripts) |
| Test network only: copies of Jupiter's results, where Jupiter does not exist | [`programs/results-relay`](programs/results-relay/src/lib.rs) |
| What it can and cannot do with your money | [`docs/FUNDS.md`](docs/FUNDS.md) |
| The security read, finding by finding | [`docs/SECURITY.md`](docs/SECURITY.md) |

## Run it

Node 24.

```sh
npm ci
npm run test -w @ballpark/sdk                # prices, quotes, labels, settlement
npm run test -w @ballpark/app                # the trade engine, every number on screen, positions, trades
npm run dev  -w @ballpark/app                # the site on http://localhost:3000, with live prices
```

With the Solana toolchain (Linux), the program's own tests and the whole product on a local chain:

```sh
cargo build-sbf --manifest-path programs/ballpark/Cargo.toml
node --test tests/ballpark.test.ts           # LiteSVM: every instruction, every refusal, solvency after each transaction
bash app/scripts/e2e-localnet.sh             # the app's trade engine against a real validator, with Jupiter's real results
node app/scripts/local-stage.ts prepare stage   # then: a local chain with markets in every state, for the pages
```

## Why: traders already build ranges by hand

Prediction markets split every numeric question into separate yes/no brackets ("60–79 tweets", "80–99 tweets", …). Each bracket has its own order book and its own spread. All figures below come from Polymarket, read on 2026-12-07.

**Numeric questions are a big market.** Among the top 1,500 closed and top 1,500 open events of 2026, 199 are numeric bracket ladders. They hold **$1.25B** of volume:
- weekly tweet counts: $731M;
- exact scores: $476M;
- IPO and market caps: $29M;
- box office, views, GDP, launches, rents and others: the rest.

**One trader in five builds a range by hand.** In 17 of those events:
- **4,321 of 20,411 buyers (21.2%)** bought two to four *adjacent* brackets within ten minutes of each other;
- they did it **9,282 times**: one view, bought as a range;
- within 60 seconds, the figure is 17.7% of buyers.

**Doing it by hand is expensive.** Spreading $100 across 2–4 adjacent brackets on the live order books costs a **median 3.2% over the fair (mid) price**, and up to 9% on the busiest ladders. That is measured over 33 ranges in 12 open events.

**A pool could have sold those ranges.** We replayed the 7,645 hand-built ranges in the 9 resolved events against a pool that sells each range at the fair price of that moment plus 1%:
- the pool keeps **10.1% of $854,015** in premium;
- by event, the result runs from −12% to +23%;
- without the largest event (the Anthropic IPO market), it is +2.0%.

Range buyers were not the informed traders. Single-bracket buyers trading against a 60-second-old price were: against them the same pool loses 5.6%. This is why Ballpark's fee rises as a range narrows.

**The result is already on Solana.** For Polymarket markets it lists, Jupiter Prediction writes result accounts on Solana mainnet, and a program can read them. One example is `GmM6ontD2wET7i5BehRbEHpDVoZBX7i78haN9nV84yt5`, the 240–259 bracket of "Elon Musk # tweets August 14 – 21, 2026": it is owned by `3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp`, records YES, and is dated 2026-08-21. Jupiter does not write one for every bracket. In 49 finished number markets it listed, the winner had a result account in 39, and every one of those agreed with Polymarket's winner ([evidence/SETTLEMENT.md](evidence/SETTLEMENT.md)).

## Check the evidence yourself

Requirements: Python 3.12 and the standard library. No keys.

All data comes from public endpoints:
- Polymarket's gamma, data and CLOB APIs;
- Jupiter's prediction API;
- Solana mainnet RPC.

The outputs of our own run are in [`evidence/out/`](evidence/out/). A fresh run will move a little for events that are still open. Resolved events do not change.

```sh
cd evidence
python -I ladders.py data                    # every numeric ladder event of 2026 among the top 3,000
python -I select.py data                     # the 17 sample events
python -I fetch_trades.py data/sel.json data 80
python -I reveal.py data                     # buyers of adjacent brackets
python -I reveal2.py data 600                # ... within ten minutes (60 for one minute)
python -I pool_replay.py data 600 0.01 0     # pool at fair price + 1%, fresh prices (try 60 for stale)
python -I books.py                           # cost of a $100 range on today's books (reads data/)
python -I readres.py GmM6ontD2wET7i5BehRbEHpDVoZBX7i78haN9nV84yt5
```

## What it is, and what it is not

- **Its own market.** Its own pool and its own prices. Polymarket's data above is the evidence that people want this; Ballpark does not route orders to Polymarket or to any other venue.
- **Not audited.** One independent reviewer read the whole program and the part of the price service that decides what gets signed, before any launch. [docs/SECURITY.md](docs/SECURITY.md) has every finding and what changed.
- **One person holds the admin and upgrade keys today.** [docs/FUNDS.md](docs/FUNDS.md) says exactly what they can and cannot do.

Everything in this repository was made for the Solana Foundation's Perps and Prediction Markets hackathon.

## License

MIT
