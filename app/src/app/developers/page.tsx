import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { explorerUrl, readConfig } from '@/core/env';
import { loadMarkets } from '@/server/markets';
import { REPO } from '@/ui/Footer';
import { likeliestRange } from '@/ui/model';
import { rangeText } from '@/ui/numbers';

export const metadata: Metadata = { title: 'Developers', description: 'Ballpark’s live curves are public and signed. Read them from anywhere, check the signature yourself, and put a range inside your own app.' };
export const revalidate = 20;

const SITE = 'https://ballpark-ecru.vercel.app';
const code = (path: string, text: ReactNode) => (
  <a href={`${REPO}/blob/main/${path}`} target="_blank" rel="noreferrer">
    {text}
  </a>
);

export default async function Developers() {
  const cfg = readConfig();
  const { markets } = await loadMarkets();
  const m = markets.find((x) => x.market && x.probs) ?? markets.find((x) => x.probs) ?? null;
  const [i, j] = m?.probs ? likeliestRange(m.probs) : [0, 0];
  const id = m?.market ?? '<market account>';
  const chance = m?.probs ? m.probs.slice(i, j + 1).reduce((a, b) => a + b, 0) / 1e4 : 0;
  return (
    <section className="hero hw dev" id="main">
      <div className="read-head">
        <h1 className="promise">Put a range in your own app.</h1>
        <p className="promise-sub">Ballpark&rsquo;s curves are public, live and signed. Read them from anywhere, check the signature yourself, and trade a range with one instruction. There are no keys and no sign-up.</p>
      </div>

      <div className="dev-block">
        <div>
          <h2>Read the crowd</h2>
          <p>Every market with its brackets and the crowd&rsquo;s chance of each, refreshed every few seconds. The chances add up to exactly 1,000,000.</p>
          {m && (
            <p className="dev-now">
              Right now, {m.short} has a {chance.toFixed(0)}% chance of landing in {rangeText(m.ladder, i, j)}.
            </p>
          )}
        </div>
        <pre>
          <code>{`curl ${SITE}/api/markets

{
  "markets": [{
    "market": "${id}",
    "title": "${m?.title.replace(/"/g, '\\"') ?? ''}",
    "buckets": [
      ${m?.probs ? m.probs.slice(i, i + 3).map((p, k) => `{ "label": "${m.labels[i + k]}", "prob": ${p} }`).join(',\n      ') : ''}
    ]
  }]
}`}</code>
        </pre>
      </div>

      <div className="dev-block">
        <div>
          <h2>Get a price nobody can forge</h2>
          <p>A quote is the whole curve with the price signer&rsquo;s signature, made for one market and good for seconds. The program on Solana checks the same signature before it lets a trade through.</p>
        </div>
        <pre>
          <code>{`import { verifySignedQuote } from '@ballpark/sdk';

const quote = await fetch(
  '${SITE}/api/quote?market=${id.slice(0, 16)}…'
).then((r) => r.json());

const check = verifySignedQuote(quote, {
  expectedSigner: priceSigner, // the key in the program's config
});
check.ok; // true, or don't trade on it`}</code>
        </pre>
      </div>

      <div className="dev-block">
        <div>
          <h2>Buy a range</h2>
          <p>One signed quote can price several ranges in one transaction. The trader signs, the price service takes its last look and countersigns, and anyone can send it.</p>
          <p>{code('app/src/core/trade.ts', 'The whole trade engine')} handles everything that can go wrong on the way, and you can lift it as it is.</p>
        </div>
        <pre>
          <code>{`import { tradeInstructions } from '@ballpark/sdk/program/index';

const instructions = tradeInstructions({
  trader, priceSigner, market, traderUsdc, quote,
  legs: [{
    side: 'buy',
    lo: ${i}, hi: ${j},          // ${m ? rangeText(m.ladder, i, j) : ''}
    shares: 50_000_000n,  // pays $50 if it lands there
    maxCost: 25_000_000n, // never more than $25
  }],
});`}</code>
        </pre>
      </div>

      <dl className="facts dev-facts">
        <div>
          <dt>The program</dt>
          <dd>
            <a href={explorerUrl(cfg, cfg.programId.toBase58(), 'account')} target="_blank" rel="noreferrer">
              {cfg.programId.toBase58()}
            </a>
          </dd>
        </div>
        <div>
          <dt>Every market and its live curve</dt>
          <dd>
            <a href="/api/markets" target="_blank">GET /api/markets</a>
          </dd>
        </div>
        <div>
          <dt>A signed quote</dt>
          <dd>GET /api/quote?market=…</dd>
        </div>
        <div>
          <dt>A market&rsquo;s trades and its result, from the chain</dt>
          <dd>GET /api/trades?market=…</dd>
        </div>
        <div>
          <dt>The last look</dt>
          <dd>POST /api/cosign</dd>
        </div>
        <div>
          <dt>How fresh every price is</dt>
          <dd>
            <a href="/api/health" target="_blank">GET /api/health</a>
          </dd>
        </div>
        <div>
          <dt>The SDK, in the repository for now</dt>
          <dd>{code('packages/sdk/src', 'packages/sdk')}</dd>
        </div>
        <div>
          <dt>The program&rsquo;s code</dt>
          <dd>{code('programs/ballpark/src', 'programs/ballpark')}</dd>
        </div>
      </dl>
      <Link href="/walkthrough" className="buy hw-go">
        Watch how it is built
      </Link>
    </section>
  );
}
