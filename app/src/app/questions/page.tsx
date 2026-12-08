import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { readConfig } from '@/core/env';
import { REPO } from '@/ui/Footer';

export const metadata: Metadata = { title: 'Questions, answered', description: 'What a range is, what you can lose, who sets the price, who decides the result, and what happens when something goes wrong.' };

const ext = (href: string, text: ReactNode) => (
  <a href={href} target="_blank" rel="noreferrer">
    {text}
  </a>
);

export default function Questions() {
  const play = readConfig().playMoney;
  const groups: { title: string; items: [string, ReactNode][] }[] = [
    {
      title: 'Trading',
      items: [
        ['What am I buying?', 'Shares of a range. If the number lands anywhere in your range, each share pays $1. If it lands outside, it pays nothing. A share costs about what the crowd thinks the chance is, so a range with a 34% chance costs about 35¢.'],
        ['Why does a narrow range pay more?', 'Because it is less likely. A wide range might pay 1.5 times what you put in, and a single bracket eight or twenty times. The payout on the screen is the real one for the amount you chose, with the fee already in it.'],
        ['Can I sell before it ends?', 'Yes. While a market trades you can sell all of a range or part of it back to the pool at the live price. Trading stops ten minutes before the count ends.'],
        ['What is the smallest trade?', 'One that can pay $1. The largest is set per market and shown before you buy.'],
        ['Why does a range sometimes say "too likely to sell"?', 'The pool does not sell anything above 99¢ a share, because there would be nothing left in it for you.'],
      ],
    },
    {
      title: 'Money',
      items: [
        ['What can I lose?', 'What you paid for the range, and never more than that. There is no borrowing and nothing to top up.'],
        ['Who holds my money?', <>A program on Solana. The money goes into one vault that only the program can move, and after every trade it checks that the vault can pay whichever bracket wins, or refund everyone. {' '}<Link href="/how-it-works#funds">What each key can and cannot do</Link>.</>],
        ['What does Ballpark charge?', '1% of the fair price, plus 2% shared across the brackets you picked. A range of four brackets pays 1.5% in all. Selling has the same fee. Collecting what you won is free, apart from Solana’s own fee of a fraction of a cent.'],
        ['What happens if no result ever comes?', 'The market is voided at its deadline and everyone gets back what they paid, fees included.'],
      ],
    },
    {
      title: 'Prices and results',
      items: [
        ['Who sets the price?', 'The crowd on Jupiter Prediction, where the same questions trade as separate brackets. Ballpark reads those prices every few seconds, scales them to add up to 100%, and signs the curve. The program accepts nothing else.'],
        ['What is the last look?', 'Prices can move while you are reading your wallet. After you sign, Ballpark checks the live price once more. If it moved by more than the fee, up or down, the trade is dropped and you pay nothing. It can never change your price.'],
        ['Who decides the result?', <>Jupiter Prediction writes it on Solana, and the program reads it there. Nobody at Ballpark can pick a winner. {ext(`${REPO}/blob/main/evidence/SETTLEMENT.md`, 'We tested this in public')}.</>],
        ['How do I collect?', 'Open your portfolio after the result is in and press Collect. If nobody has settled the market yet, your own transaction settles it first.'],
      ],
    },
    {
      title: play ? 'The test network' : 'Wallets',
      items: play
        ? [
            ['Is this real money?', 'No. This site runs on Solana’s test network with play money, free to anyone. The questions, the curves and the prices are real and live, and every trade is a real transaction on that network.'],
            ['Do I need a wallet?', 'No. Press Buy and the site makes a test wallet in your browser with $500 of play money in it. If you would rather use your own, set it to Devnet and connect it.'],
            ['Is it audited?', <>No. One reviewer who did not write it read the whole program, and {ext(`${REPO}/blob/main/docs/SECURITY.md`, 'every finding and what changed')} is public. It needs a professional audit before it takes real money, and it has not had one.</>],
          ]
        : [
            ['Which wallets work?', 'Any Solana wallet: Solflare, Phantom, Backpack and the others. On a phone, open Ballpark inside your wallet’s own browser.'],
            ['Is it audited?', <>No. One reviewer who did not write it read the whole program, and {ext(`${REPO}/blob/main/docs/SECURITY.md`, 'every finding and what changed')} is public.</>],
          ],
    },
  ];
  return (
    <section className="hero hw qa" id="main">
      <div className="read-head">
        <h1 className="promise">Questions, answered.</h1>
        <p className="promise-sub">If yours isn&rsquo;t here, {ext(`${REPO}/issues/new`, 'ask it here')}.</p>
      </div>
      {groups.map((g) => (
        <div key={g.title} className="qa-group">
          <h2>{g.title}</h2>
          <div>
            {g.items.map(([q, a], k) => (
              <details key={q} open={k === 0}>
                <summary>{q}</summary>
                <p>{a}</p>
              </details>
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}
