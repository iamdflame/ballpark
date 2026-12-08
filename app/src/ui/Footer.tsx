// The foot of every page: where results come from, the program, the code, what Ballpark can do with your money, and
// whether prices are fresh right now.
import Link from 'next/link';
import { explorerUrl, readConfig } from '../core/env.ts';
import { CopyId, HealthLine } from './FooterLive.tsx';
import { Mark } from './Shell.tsx';

export const REPO = 'https://github.com/iamdflame/ballpark';

export function Footer() {
  const cfg = readConfig();
  const id = cfg.programId.toBase58();
  return (
    <footer className="foot">
      <div className="foot-main">
        <Mark />
        <p>
          Settles from Jupiter Prediction&rsquo;s results on Solana.{' '}
          <span className="prog">
            Program <a href={explorerUrl(cfg, id, 'account')} target="_blank" rel="noreferrer"><code>{id}</code></a>
          </span>{' '}
          <CopyId id={id} />
        </p>
      </div>
      <p className="foot-links">
        <Link href="/how-it-works#funds">What Ballpark can do with your money</Link>
        <a href={REPO} target="_blank" rel="noreferrer">Code on GitHub</a>
        <a href={`${REPO}/blob/main/evidence/SETTLEMENT.md`} target="_blank" rel="noreferrer">Settlement record</a>
        <HealthLine />
      </p>
    </footer>
  );
}
