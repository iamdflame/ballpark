// The foot of every page: one last question, every part of Ballpark and its proof, whether prices are fresh right now,
// and the name standing on the turf.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { explorerUrl, readConfig } from '../core/env.ts';
import { CopyId, HealthLine } from './FooterLive.tsx';

export const REPO = 'https://github.com/iamdflame/ballpark';

type Item = [text: string, href: string];
const COLUMNS: { title: string; items: Item[] }[] = [
  {
    title: 'Trade',
    items: [
      ['All markets', '/markets'],
      ['Your portfolio', '/portfolio'],
      ['How it works', '/how-it-works'],
      ['Questions, answered', '/questions'],
    ],
  },
  {
    title: 'Why numbers',
    items: [
      ['The research', '/research'],
      ['The film', '/pitch'],
      ['One range or three orders', '/how-it-works#main'],
      ['Where this goes', '/research#next'],
    ],
  },
  {
    title: 'Build',
    items: [
      ['Developers', '/developers'],
      ['How it is built, on film', '/walkthrough'],
      ['Code on GitHub', REPO],
      ['Live prices, as JSON', '/api/markets'],
    ],
  },
  {
    title: 'Trust',
    items: [
      ['Your money, in plain words', '/how-it-works#funds'],
      ['Security review', `${REPO}/blob/main/docs/SECURITY.md`],
      ['Settlement record', `${REPO}/blob/main/evidence/SETTLEMENT.md`],
      ['Report a problem', `${REPO}/security/advisories/new`],
    ],
  },
];

function To({ href, children }: { href: string; children: ReactNode }) {
  if (href.startsWith('http') || href.startsWith('/api/'))
    return (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    );
  return <Link href={href}>{children}</Link>;
}

export function Footer() {
  const cfg = readConfig();
  const id = cfg.programId.toBase58();
  return (
    <footer className="ground">
      <div className="ground-in">
        <div className="ground-call">
          <p className="ground-ask">What&rsquo;s your number?</p>
          <Link href="/markets" className="buy ground-go">
            Pick a market
          </Link>
        </div>
        <nav className="ground-cols" aria-label="All of Ballpark">
          {COLUMNS.map((c) => (
            <div key={c.title}>
              <h2>{c.title}</h2>
              <ul>
                {c.items.map(([text, href]) => (
                  <li key={text}>
                    <To href={href}>{text}</To>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <div className="ground-live">
          <HealthLine />
          <p>
            The program on Solana: <a href={explorerUrl(cfg, id, 'account')} target="_blank" rel="noreferrer"><code>{id}</code></a> <CopyId id={id} />
          </p>
        </div>
      </div>
      <div className="ground-scene" aria-hidden="true">
        <div className="ground-haze" />
        <div className="ground-turf" />
        <div className="ground-cast">Ballpark</div>
        <div className="ground-word">Ballpark</div>
      </div>
      <div className="ground-fine">
        <p>
          {cfg.playMoney ? 'This site runs on Solana’s test network, with play money. Nothing here takes real money.' : 'Trading can lose you what you put in. Only use money you can afford to lose.'} Ballpark is independent. It is not affiliated with Jupiter, Polymarket or anyone named in a question.
        </p>
        <p className="ground-legal">
          <span>© 2026 Ballpark</span>
          <Link href="/terms">Terms</Link>
          <Link href="/privacy">Privacy</Link>
        </p>
      </div>
    </footer>
  );
}
