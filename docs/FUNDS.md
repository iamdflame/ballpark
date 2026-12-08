# Your money on Ballpark

This page says what Ballpark can and cannot do with your USDC. Every rule on it is enforced by the code it links to. Where something can go wrong, it says so.

## Where your money goes

When you buy a range, your USDC goes into one vault. Only the Ballpark program can move money out of it ([`admin.rs`](../programs/ballpark/src/instructions/admin.rs), `InitConfig`). In return you hold shares in your range. Each share pays $1 if the result lands in your range and $0 if it does not.

## What keeps winners paid

For every open market, the vault always holds enough to pay whichever bucket wins, or to refund every position at cost. The program checks this after every buy and every sell, and refuses any trade that would break it ([`state.rs`](../programs/ballpark/src/state.rs), `assert_solvent`).

Buys must also leave 10% of a market's pool unused, so holders can still sell when a market is otherwise full ([`constants.rs`](../programs/ballpark/src/constants.rs), `SELL_RESERVE_BPS`). Sells may use that reserve, so a run of large sells can use it up. The admin can then add money to that market's pool (`top_up_market`).

The admin can withdraw only money that no market needs ([`admin.rs`](../programs/ballpark/src/instructions/admin.rs), `handle_withdraw`).

## On every trade

- **Your limit holds.** You never pay more than the maximum cost you sign, and never receive less than the minimum you sign ([`trade.rs`](../programs/ballpark/src/instructions/trade.rs)).
- **Checked again after you sign.** Each market sets how long a signed price lasts, 60 seconds at most; Ballpark's markets use 30. After you sign, Ballpark checks the live price once more. If it moved by more than the fee in either direction, Ballpark does not add its signature. The trade then cannot land, and nothing is charged. This check never changes your price ([`cosign.ts`](../packages/sdk/src/server/cosign.ts), `lastLook`).
- **Size limits never trap you.** Trade-size limits never block a sale of your entire position ([`trade.rs`](../programs/ballpark/src/instructions/trade.rs), `handle_sell`).

## How a market ends

- **Who settles it.** Each bucket is tied to one Jupiter Prediction result account, recorded when the market is created. Once a result is final, anyone can submit it, and the first valid submission settles the market ([`settle.rs`](../programs/ballpark/src/instructions/settle.rs)).
- **A YES settles at once.** A result created before the market existed is refused.
- **Split or Refund.** If a bucket comes back Split or Refund, the market can be voided 72 hours later. The delay lets a YES on another bucket settle first.
- **The deadline.** If nothing settles a market by its deadline, at least 7 days after close, anyone can void it.
- **What a void pays.** It refunds what you paid, fees included, for the shares you still hold.
- **Collecting.** Winnings and refunds are collected with Redeem. Only the position's owner can redeem it, and only once ([`redeem.rs`](../programs/ballpark/src/instructions/redeem.rs)).

## Who can do what

| Who | Can | Cannot |
|---|---|---|
| **Admin** (one key) | Create markets. Pause a market, which stops buys and sells there. Stop new buys everywhere. Change a market's fees and trade sizes at once, within limits written into the program. Add money to the vault, or to an open market's pool. Close a finished market once nothing is owed. Withdraw money no market needs. Replace the price-service key. Hand the admin role to another key. | Cancel or void a market. Change its result accounts or deadline. Move money owed to positions. Touch your position. |
| **Price service** (one key) | Set every price. Countersign every trade. | Make you pay more than your signed maximum. Cut what a position is owed. |
| **Jupiter Prediction** | Decide the winner, through its result accounts. | |
| **Upgrade key** | Replace the program, and with it every rule on this page. | |
| **Circle** (USDC's issuer) | Freeze USDC, including the vault's. | |

Settlement, voids and redeems ignore every pause ([`market.rs`](../programs/ballpark/src/instructions/market.rs), `handle_set_market_paused`).

## What can go wrong

- **The upgrade key can take everything.** The program can still be upgraded, and today that key is one key held by Ballpark's developer.
- **A stolen price-service key** can lose the pool's money, up to each market's cap, and block sells. It cannot reduce what positions are owed.
- **The admin can pause a market or raise its fees.** Either can stop you selling before settlement. Settlement and redeem keep working.
- **Jupiter may never write a result for the winning bracket.** It does not write one for every bracket. We checked 49 finished number markets that Jupiter listed: the winning bracket had a result in 39 and none in 10 ([evidence](../evidence/SETTLEMENT.md)). If the winning bracket has none, the market is voided at its deadline, and winners get back what they paid, not $1 a share.
- **A submitted result is final.** If Jupiter later corrects a result, the correction cannot reach a market that has already settled.
- **Losing positions should be closed.** If the admin closes a finished market before you redeem a losing position, that position's account deposit (about 0.001 SOL) stays locked. A market cannot close while it still owes anyone money.

## On the test network

On Solana's devnet the money is play money: a token of ours, free to anyone from the site, worth nothing. Everything on this page holds there too, with one difference. Jupiter Prediction does not exist on devnet, so a relay key of ours copies its mainnet results there ([`programs/results-relay`](../programs/results-relay/src/lib.rs)), and markets settle from the copies. On mainnet nothing of ours touches a result.

You can play there without a wallet. The site makes one in your browser ([`app/src/wallet/testWallet.ts`](../app/src/wallet/testWallet.ts)): its key is created in the page, kept in that browser's storage and never sent anywhere, and it signs when you press a button on the site. It holds play money only, and the site does not offer it on mainnet.

## Addresses

| | |
|---|---|
| Program | `6zzBQ6pizm1kEPXsvHUFALbLNAFQWnGRPfufCAgbbcQ3` |
| Admin and upgrade key | `BCKWw46RaT4nsbrG3UhnHNqTj1MFNqu8zpGutTnooS9k` |
| Price service | `4TgA3rPcjuXpKwuMKr9yFsViUhmDq2ZA2y1BcCy21d6b` |
| Jupiter Prediction (hard-coded) | `3ZZuTbwC6aJbvteyVxXUS7gtFYdf7AuXeitx6VyvjvUp` |

The README says which network these are live on.
