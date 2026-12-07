// The foot of every page: where results come from, the program, the code, what Ballpark can do with your money, and
// whether prices are fresh right now.
import { BALLPARK_PROGRAM_ID } from '@ballpark/sdk/program/index';
import Link from 'next/link';
import { CopyId, HealthLine } from './FooterLive.tsx';
import { Mark } from './Shell.tsx';

export const REPO = 'https://github.com/iamdflame/ballpark';

export function Footer() {
  const id = BALLPARK_PROGRAM_ID.toBase58();
  return (
    <footer className="foot">
      <div className="foot-main">
        <Mark />
        <p>
          Settles from Jupiter Prediction&rsquo;s results on Solana.{' '}
          <span className="prog">
            Program <a href={`https://solscan.io/account/${id}`} target="_blank" rel="noreferrer"><code>{id}</code></a>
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
