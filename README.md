# Ballpark

**Bet on the number, not yes or no.**

Ballpark is a market for numbers. Plenty of questions have a numeric answer: how many posts Elon Musk makes this week, a film's opening weekend, a company's value at its IPO. On Ballpark you pick the range you believe and buy it in one trade, at one price, from one pool. Markets settle from results already recorded on Solana.

> **Status, 7 December 2026.** Ballpark is being built for the Solana Foundation's Perps and Prediction Markets hackathon. This repository holds the research that chose it, the Solana program, the price service and the app's trade engine. They pass their tests on a local Solana validator, settling from real Jupiter result accounts copied from mainnet. Ballpark is not on mainnet yet, and nothing here takes money yet. [docs/FUNDS.md](docs/FUNDS.md) says what it can and cannot do with your money.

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

## Check it yourself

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

**What it is.**
- Its own market, with its own pool and its own prices.
- Polymarket's data above is the evidence that people want this. Ballpark does not route orders to Polymarket or to any other venue.
- Settlement reads the result accounts Jupiter Prediction already writes on Solana. There is no resolver of ours.

**What it is not yet.**
- Audited, or live on mainnet. An independent security read and what changed after it are in [docs/SECURITY.md](docs/SECURITY.md). This README will say plainly what runs, and on which network, as each part lands.

## License

MIT
