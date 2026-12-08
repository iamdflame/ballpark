import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Privacy', description: 'What Ballpark knows about you: almost nothing.' };

export default function Privacy() {
  return (
    <section className="hero hw plain" id="main">
      <div className="read-head">
        <h1 className="promise">Privacy</h1>
        <p className="promise-sub">There is no account, no tracking and no advertising here.</p>
      </div>
      <div className="plain-text">
        <h2>What we don&rsquo;t do</h2>
        <p>Ballpark sets no tracking cookies, runs no analytics and loads nothing from advertisers. Fonts, pictures and films come from this site.</p>
        <h2>What stays in your browser</h2>
        <p>The wallet you last connected, a trade that is on its way so a reload can find it, and, if you use one, the test wallet this site made for you. They are in your browser&rsquo;s own storage. Clear this site&rsquo;s data and they are gone.</p>
        <h2>What our servers see</h2>
        <p>Like any website, the server that hosts this one sees your internet address and the pages you ask for. We use the address, briefly, to stop anyone flooding the price service. Your reads of Solana go through this site to a public Solana server.</p>
        <h2>What everyone can see</h2>
        <p>Solana is public. Your wallet&rsquo;s address, its trades and what it holds can be read by anyone, for ever. That is how you can check that Ballpark keeps its word, and it is true of everything on Solana.</p>
      </div>
    </section>
  );
}
