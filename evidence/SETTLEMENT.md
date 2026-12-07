# Does Jupiter's result settle the market? Checked against every finished number market

Ballpark settles a market from the result account Jupiter Prediction writes on Solana for the winning bracket. There is no resolver of ours. This page checks that source against the outside answer: the winner Polymarket declared.

**Checked 7 December 2026, 09:51 UTC.** All 92 finished number markets in [`out/ladder_events_summary.json`](out/ladder_events_summary.json); 49 of them were listed on Jupiter.

| | Count |
|---|---|
| Jupiter's result agrees with Polymarket's winner | **49 of 49** |
| The winning bracket has a result account on Solana | **39 of 49** |
| Of those, owned by Jupiter's program, YES, claims enabled: Ballpark's `settle` accepts it | **39 of 39** |
| The winning bracket has no result account | **10 of 49** |

No result was wrong. The misses are results that do not exist: Jupiter's program, as published on-chain (IDL v0.10.0), has no instruction that closes a result account, so those 10 were never written. Jupiter writes result accounts for only some brackets of a market.

A Ballpark market whose winning bracket never gets a result is voided at its deadline, at least 7 days after close: everyone gets back what they paid, fees included ([FUNDS.md](../docs/FUNDS.md)). It is never settled on a wrong answer.

Re-run: `python -I evidence/settle_check.py evidence/out/ladder_events_summary.json evidence/out/settle_check.json` (public APIs and a public Solana RPC only). Raw output: [`out/settle_check.json`](out/settle_check.json), [`out/settle_check.log`](out/settle_check.log).

## When does Jupiter write a result?

Only for brackets that were traded on Jupiter. Two ladders show it on 7 December 2026:

- **Elon Musk # tweets, December 1–8.** Brackets 240–259, 260–279 and 280–299 all resolved NO in the same second, 09:22:55 UTC. The two that had been traded on Jupiter (11 and 23 transactions) got result accounts. 240–259, never traded on Jupiter, got none.
- **Elon Musk # tweets, December 5–7.** Bracket 90–114 was bought on Jupiter on 6 December and sold at 06:42 UTC on the 7th. Its result was still written at 10:00 UTC. Brackets <40, 40–64 and 65–89, never traded on Jupiter, resolved NO with no result.

**Then the rule was tested on a market that had not finished.** This page said "only for brackets that were traded on Jupiter" while the December 5–7 market was still open ([commit 718353a](https://github.com/iamdflame/ballpark/commit/718353a), 10:24 UTC on 7 December). By its close at 17:00 UTC, two of its nine live brackets had ever been traded on Jupiter: 90–114 and 115–139. The result, read from Solana at 19:29 UTC:

| Bracket | Traded on Jupiter | Outcome | Result account |
|---|---|---|---|
| 115–139, **the winner** | yes, 2 transactions before close | YES, resolved 19:10:10 UTC | [4BHgeWHn…](https://solscan.io/account/4BHgeWHn9Au5TrsjgvZPe9FvrEv2gG1ic7DLdKZECMes), written [one second later](https://solscan.io/tx/4FdQEEQLLHD4yU7v6DzKyfAF2sy5RXYPHs9KXjT8a25yvtbU1gd14v5J7s3Kci7PQsaKaB7JUFgJqRrJP6ee9bry) |
| 90–114 | yes, 5 transactions | NO | [3AQ6UEQw…](https://solscan.io/account/3AQ6UEQwdmgeSkoK72j8wiFUVYUDbzF9iCxArKitYYUu) |
| 40–64, 65–89, 140–164, 165–189, 190–214, 215–239, 240+ | never | NO | none |

The rule held for all nine: every traded bracket got a result, and no untraded one did. The winning result was on Solana 2 hours 10 minutes after the market closed, one second after Jupiter resolved it. Raw output: [`out/dec5-7/`](out/dec5-7).

"Traded" here means a transaction on Jupiter's program referenced the bracket's result address. Anyone can count them with `getSignaturesForAddress`.

So a bracket nobody has traded on Jupiter may never get a result, even when it wins. That explains the 10 misses above. It also matters for Ballpark's own listings. On 7 December, nobody had traded any of the 30 brackets of the December 8–15 ladder on Jupiter.

**What Ballpark will do about it (not live yet).** When it lists a market, Ballpark will trade every bracket on Jupiter once, at the $5 minimum, and sell it back. [`scripts/result-coverage.ts`](../scripts/result-coverage.ts) will check before close that every bracket has a result coming. This page will report how it went, misses included.

## Every market, misses first

| | Market | Polymarket winner | Jupiter result | Result account on Solana | Written |
|---|---|---|---|---|---|
| **no account** | Elon Musk # tweets February 3 - February 10, 2026 | 360-379 | YES on 360-379 | — |  |
| **no account** | Elon Musk # tweets January 30 - February 6, 2026 | 280-299 | YES on 280-299 | — |  |
| **no account** | Elon Musk # tweets March 24 - March 31, 2026 | 220-239 | YES on 220-239 | — |  |
| **no account** | Elon Musk musk # tweets in April 2026 | 1040-1079 | YES on 1040-1079 | — |  |
| **no account** | Elon Musk # tweets March 20 - March 27, 2026 | 260-279 | YES on 260-279 | — |  |
| **no account** | Elon Musk # tweets June 2 - June 9, 2026 | 220-239 | YES on 220-239 | — |  |
| **no account** | Elon Musk # tweets June 19 - June 26, 2026 | 240-259 | YES on 240-259 | — |  |
| **no account** | Elon Musk # tweets February 7 - February 9, 2026 | 115-139 | YES on 115-139 | — |  |
| **no account** | SOLV Energy IPO Closing Market Cap | 5.4B+ | YES on 5.4B+ | — |  |
| **no account** | Elon Musk # tweets June 30 - July 7, 2026 | 120-139 | YES on 120-139 | — |  |
| settles | Elon Musk # tweets February 24 - March 3, 2026 | 200-219 | YES on 200-219 | [6qgTqGkm…](https://solscan.io/account/6qgTqGkm53chzPUncANwmfJ95N6mCtiVceJVxBtN3DWa) | 2026-03-03 |
| settles | Elon Musk # tweets February 27 - March 6, 2026 | 200-219 | YES on 200-219 | [Gsq4JRb8…](https://solscan.io/account/Gsq4JRb8zHQD5VgLSv4AQhrwZ3TbT2KfHmkcphoKdY7K) | 2026-03-06 |
| settles | Elon Musk # tweets March 27 - April 3, 2026 | 260-279 | YES on 260-279 | [7gvG3hnf…](https://solscan.io/account/7gvG3hnfJ9qPJoiCBTQnGQXTiZ66oWRxmxSf8UMACxi2) | 2026-04-03 |
| settles | Elon Musk # tweets February 10 - February 17, 2026 | 240-259 | YES on 240-259 | [7Achzo8V…](https://solscan.io/account/7Achzo8V3wBN44QBX3JUuB8ZPNgPEwkUiQGRWvFYhy6j) | 2026-02-17 |
| settles | Elon Musk # tweets February 6 - February 13, 2026 | 360-379 | YES on 360-379 | [9m1i3Gmh…](https://solscan.io/account/9m1i3GmhB6YVDmrPj6Ge7D4vRxQBXtbXUsvZ8rRtaXNL) | 2026-02-13 |
| settles | Anthropic IPO Closing Market Cap | $1.25–$1.5T | YES on $1.25–$1.5T | [BxpjmWtA…](https://solscan.io/account/BxpjmWtADVxvxkJx2m88QnqHN7Uc6T6hE2esPKvMM7t9) | 2026-11-20 |
| settles | Elon Musk # tweets February 13 - February 20, 2026 | 300-319 | YES on 300-319 | [5Eb8B8qJ…](https://solscan.io/account/5Eb8B8qJbVop4QpoMfiF3Vz4nk6PWJk5ZFtB76y833Mu) | 2026-02-20 |
| settles | Elon Musk # tweets February 17 - February 24, 2026 | 360-379 | YES on 360-379 | [7NxeedXz…](https://solscan.io/account/7NxeedXzQVuyFxSyshsuZF9Ea794PCnUVouPEbxBu4YD) | 2026-02-24 |
| settles | Elon Musk # tweets May 15 - May 22, 2026 | 280-299 | YES on 280-299 | [51YYzpR7…](https://solscan.io/account/51YYzpR7k7CCwGQ1eXRzj5tLtAiCM5goqoQe7pnCUBn6) | 2026-05-22 |
| settles | Elon Musk # tweets May 12 - May 19, 2026 | 220-239 | YES on 220-239 | [HgUZ3uw1…](https://solscan.io/account/HgUZ3uw12Ufcqcr4qyfLZqimSJZe2NoHNcY8HtQjrnWN) | 2026-05-19 |
| settles | Elon Musk # tweets April 7 - April 14, 2026 | 280-299 | YES on 280-299 | [CFKAbEho…](https://solscan.io/account/CFKAbEho6tkkPBY31ZDXhpV7gtx2Z7dz5BuXNRe4ubqq) | 2026-04-14 |
| settles | Elon Musk # tweets February 20 - February 27, 2026 | 300-319 | YES on 300-319 | [4gXQfWbP…](https://solscan.io/account/4gXQfWbPKWVRmqhLDFKiuAwqnxKmgUpqdLqSeJu1wkiZ) | 2026-02-27 |
| settles | Elon Musk # tweets April 10 - April 17, 2026 | 300-319 | YES on 300-319 | [Gao9bmRe…](https://solscan.io/account/Gao9bmReqbaiEtVPAzzufMDu7enWMiKjaJZKXcjKukuR) | 2026-04-17 |
| settles | Elon Musk # tweets March 31 - April 7, 2026 | 260-279 | YES on 260-279 | [27VATuYk…](https://solscan.io/account/27VATuYkV9Ffv2oBau6EeNuj4XXgt8yknEM2hbwEHYiS) | 2026-04-07 |
| settles | Elon Musk # tweets May 8 - May 15, 2026 | 140-159 | YES on 140-159 | [BAq9vjtu…](https://solscan.io/account/BAq9vjtujSb2eJ52F8ufG6n8XTj7ZMDwuYBi7rABJWr3) | 2026-05-15 |
| settles | Elon Musk # tweets April 14 - April 21, 2026 | 220-239 | YES on 220-239 | [EQVujJr1…](https://solscan.io/account/EQVujJr1aiQM95xYdyKcuuTQyk6skgVvTe2wddfQiaBE) | 2026-04-21 |
| settles | Elon Musk # tweets April 17 - April 24, 2026 | 200-219 | YES on 200-219 | [4m15AV8Q…](https://solscan.io/account/4m15AV8QgmWJKVz67LJuHPEwW2EQ1JNJDH1PguppYvtt) | 2026-04-24 |
| settles | Elon Musk # tweets April 3 - April 10, 2026 | 240-259 | YES on 240-259 | [6nxy36fj…](https://solscan.io/account/6nxy36fjYy1MVXbe6hmNFCNjVKrnxJNHf58szexp7Sgb) | 2026-04-10 |
| settles | Elon Musk # tweets May 5 - May 12, 2026 | 100-119 | YES on 100-119 | [HSUbBvUC…](https://solscan.io/account/HSUbBvUCEWxdiRGmHtPHKsmoph3CXurHdkKjZf4ysrnc) | 2026-05-12 |
| settles | Elon Musk # tweets April 28 - May 5, 2026 | 140-159 | YES on 140-159 | [E8soouMd…](https://solscan.io/account/E8soouMd8mpPgv89edT546i1oDTn6gJZsyWdPHzKLzPa) | 2026-05-05 |
| settles | Elon Musk # tweets May 19 - May 26, 2026 | 260-279 | YES on 260-279 | [C6HbAuuJ…](https://solscan.io/account/C6HbAuuJsvDDeGHqex4FZxTLbgpHiVm995HegFcLRHFj) | 2026-05-26 |
| settles | Elon Musk # tweets April 21 - April 28, 2026 | 220-239 | YES on 220-239 | [BEELbrb5…](https://solscan.io/account/BEELbrb5ZWPST7bY4oQmoHhzv5ab2QZ8qnyZZVr2L1UB) | 2026-04-28 |
| settles | Elon Musk # tweets April 24 - May 1, 2026 | 180-199 | YES on 180-199 | [99mdzm5C…](https://solscan.io/account/99mdzm5CyvFWgVazjho4XvCgajpT2JRjCp4nNZFisXmp) | 2026-05-01 |
| settles | Elon Musk # tweets May 1 - May 8, 2026 | 160-179 | YES on 160-179 | [8wFm4twk…](https://solscan.io/account/8wFm4twknmm6GGxQky12QfM4QykgLDUjkYY71dxETUZL) | 2026-05-08 |
| settles | Elon Musk # tweets May 22 - May 29, 2026 | 180-199 | YES on 180-199 | [5XQsHMTF…](https://solscan.io/account/5XQsHMTFm5P8JnBRb45pgm3Dmt37E8sJQYSxGdm5LfhT) | 2026-05-29 |
| settles | Elon Musk # tweets May 26 - June 2, 2026 | 160-179 | YES on 160-179 | [3eDd8mrY…](https://solscan.io/account/3eDd8mrYdzyXZhMBv4V3oayKzei4QhkFCtumhrRBKc22) | 2026-06-02 |
| settles | Elon Musk # tweets June 5 - June 12, 2026 | 220-239 | YES on 220-239 | [G8UG4hCj…](https://solscan.io/account/G8UG4hCjwRewYobSLMD6sgA72RCcALEgDnEtPRQn6tv) | 2026-06-12 |
| settles | Elon Musk # tweets June 9 - June 16, 2026 | 200-219 | YES on 200-219 | [7Eysibv1…](https://solscan.io/account/7Eysibv1ZynyD6fwBw5bFYvq7Z5inKomgvvueFrK2rAN) | 2026-06-16 |
| settles | Elon Musk # tweets June 12 - June 19, 2026 | 180-199 | YES on 180-199 | [EZTce3F8…](https://solscan.io/account/EZTce3F84aDEyXXB32Ba6hQKRUrFrBL1CnZLjru3JhPz) | 2026-06-19 |
| settles | Elon Musk # tweets October 2 - October 9, 2026 | 320-339 | YES on 320-339 | [A3eFRB4H…](https://solscan.io/account/A3eFRB4HneSVuyFUWPt5pPA2ECnNfemrxLCHyDWhBXXn) | 2026-10-09 |
| settles | Elon Musk musk # tweets in May 2026 | 800-839 | YES on 800-839 | [65SH6nMX…](https://solscan.io/account/65SH6nMXCouTvtbRHh3cwxCjNREHDFw1SPhbTxCkH43f) | 2026-06-01 |
| settles | Elon Musk # tweets May 29 - June 5, 2026 | 180-199 | YES on 180-199 | [CDVBRJ6u…](https://solscan.io/account/CDVBRJ6uK2TBw77ERHP5jYnjoVuPY5ZZyWXQFMGPQTaQ) | 2026-06-05 |
| settles | Elon Musk # tweets June 23 - June 30, 2026 | 240-259 | YES on 240-259 | [5eFmHoL1…](https://solscan.io/account/5eFmHoL1QwVyA5YFfPsNjxNqxgN7yrCHW9DjmUfT5j4R) | 2026-06-30 |
| settles | Elon Musk # tweets August 14 - August 21, 2026 | 240-259 | YES on 240-259 | [GmM6ontD…](https://solscan.io/account/GmM6ontD2wET7i5BehRbEHpDVoZBX7i78haN9nV84yt5) | 2026-08-21 |
| settles | Elon Musk # tweets June 16 - June 23, 2026 | 200-219 | YES on 200-219 | [CTjHRyYs…](https://solscan.io/account/CTjHRyYsp3N7N7S5VpomSE3zbA5Vg5uWArQTARDXBqhv) | 2026-06-23 |
| settles | # of views on Bad Bunny halftime show (YouTube) in week 1 | 75-100M | YES on 75-100M | [8btMCMGb…](https://solscan.io/account/8btMCMGbhdrvTheygLH5cy1LvNCvQ7o5PWKmmDvXWakp) | 2026-02-16 |
| settles | Elon Musk # tweets July 3 - July 10, 2026 | 180-199 | YES on 180-199 | [C6Drv1F7…](https://solscan.io/account/C6Drv1F7SYgvN1EqbncSFVAkGjAEjVriXWY6cds18MLb) | 2026-07-10 |
| settles | Elon Musk # tweets August 18 - August 25, 2026 | 320-339 | YES on 320-339 | [7kv9NGod…](https://solscan.io/account/7kv9NGode2DGDfqfSJpHewTXqStZQExe7KJ3puUm2w11) | 2026-08-25 |
| settles | Elon Musk # tweets June 26 - July 3, 2026 | 180-199 | YES on 180-199 | [J2Wws4dg…](https://solscan.io/account/J2Wws4dgUZs4H4pqcixuJ9kPLmYhsdkNcn5PfWFqgYN2) | 2026-07-03 |
