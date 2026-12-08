'use client';
// The frame around every page: the navigation over the lamps, the phone menu, and the line that says when the network
// is in trouble.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useNetStatus } from '../hooks/index.ts';
import { PlayRibbon } from './PlayMoney.tsx';
import { ConnectButton } from './wallet.tsx';

export function Mark({ className = 'mark' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 32 32" aria-hidden="true">
      <g stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" fill="none">
        <path d="M3.5 25h25" />
        <path d="M9 25V12" />
        <path d="M23 25V12" />
      </g>
      <g fill="currentColor">
        <circle cx="9" cy="9.2" r="3.1" />
        <circle cx="23" cy="9.2" r="3.1" />
        <circle cx="16" cy="19" r="2.7" />
      </g>
    </svg>
  );
}

const LINKS = [
  { href: '/markets', label: 'Markets', on: (p: string) => p === '/markets' || p.startsWith('/m/') },
  { href: '/portfolio', label: 'Portfolio', on: (p: string) => p.startsWith('/portfolio') },
  { href: '/how-it-works', label: 'How it works', on: (p: string) => p.startsWith('/how-it-works') },
];
const MORE = [
  { href: '/research', label: 'Research', on: (p: string) => p.startsWith('/research') },
  { href: '/developers', label: 'Developers', on: (p: string) => p.startsWith('/developers') },
];

export function Nav() {
  const path = usePathname() ?? '/';
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) {
        setOpen(false);
        if (e instanceof KeyboardEvent) button.current?.focus();
      }
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', away);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', away);
    };
  }, [open]);
  return (
    <>
      <header className="nav">
        <Link className="brand" href="/" aria-label="Ballpark, home">
          <Mark />
          <span className="wordmark">Ballpark</span>
        </Link>
        <nav className="nav-links" aria-label="Main">
          {LINKS.map((l) => (
            <Link key={l.href} href={l.href} aria-current={l.on(path) ? 'page' : undefined}>
              {l.label}
            </Link>
          ))}
        </nav>
        <div className="nav-more">
          {MORE.map((l) => (
            <Link key={l.href} href={l.href} aria-current={l.on(path) ? 'page' : undefined}>
              {l.label}
            </Link>
          ))}
        </div>
        <ConnectButton />
        <button ref={button} type="button" className="nav-menu" aria-label="Menu" aria-expanded={open} aria-controls="menu" onClick={() => setOpen((o) => !o)}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 8h16M4 16h16" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </button>
      </header>
      <nav ref={menu} className="menu" id="menu" aria-label="Menu" hidden={!open}>
        {[...LINKS, ...MORE].map((l) => (
          <Link key={l.href} href={l.href} aria-current={l.on(path) ? 'page' : undefined}>
            {l.label}
          </Link>
        ))}
      </nav>
      <PlayRibbon />
      <NetLine />
    </>
  );
}

/** Says when Solana can't be reached, and stays out of the way otherwise. */
function NetLine() {
  const net = useNetStatus();
  if (net.state === 'ok') return null;
  return (
    <p className="net-line" role="status">
      <span className="lamp" aria-hidden="true" />
      {net.state === 'down' ? "Can't reach Solana right now. Prices and your positions may be behind; trades wait." : 'Reaching Solana again…'}
    </p>
  );
}
