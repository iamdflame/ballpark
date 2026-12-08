import type { Metadata } from 'next';
import { readConfig } from '@/core/env';
import { REPO } from '@/ui/Footer';

export const metadata: Metadata = { title: 'Terms', description: 'What you can expect from Ballpark, and what it expects from you.' };

export default function Terms() {
  const play = readConfig().playMoney;
  return (
    <section className="hero hw plain" id="main">
      <div className="read-head">
        <h1 className="promise">Terms</h1>
        <p className="promise-sub">Short, because there is little to say. Last changed on 8 December 2026.</p>
      </div>
      <div className="plain-text">
        {play && (
          <>
            <h2>Nothing here is worth money</h2>
            <p>This site runs on Solana&rsquo;s test network. The USDC you trade with is play money that Ballpark hands out for free. It cannot be bought, sold or turned into real money, and it may be reset or lost at any time, because test networks are.</p>
          </>
        )}
        <h2>What Ballpark is</h2>
        <p>Ballpark is software: a program on Solana, a service that signs prices, and this site. {play ? '' : 'Your range is held by your own wallet and paid by the program. Ballpark cannot reverse a trade once it is on Solana. '}It is new, and it has not had a professional audit. <a href={`${REPO}/blob/main/docs/FUNDS.md`} target="_blank" rel="noreferrer">What each key can do</a> is published rule by rule.</p>
        <h2>Prices and results</h2>
        <p>Prices come from Jupiter Prediction&rsquo;s markets and can be wrong or late. Results come from Jupiter Prediction&rsquo;s accounts on Solana and are final once a market settles, even if the source is corrected later. Nothing on this site is financial advice.</p>
        <h2>Use it fairly</h2>
        <p>Don&rsquo;t attack the site or other people&rsquo;s use of it. If you find a weakness, please <a href={`${REPO}/security/advisories/new`} target="_blank" rel="noreferrer">report it privately</a>. If the law where you live does not allow you to use a market like this one, don&rsquo;t.</p>
        <h2>No promises</h2>
        <p>Ballpark is provided as it is, without a warranty of any kind. The code is open under the <a href={`${REPO}/blob/main/LICENSE`} target="_blank" rel="noreferrer">MIT licence</a>.</p>
      </div>
    </section>
  );
}
