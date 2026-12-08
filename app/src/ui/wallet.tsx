'use client';
// Connecting a wallet, and the connected wallet's own sheet. Any screen opens them through useWalletUi().
import { type ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { usd } from '../core/errors.ts';
import { type WalletChoice, useAppConfig, useBalances, useWalletChoices } from '../hooks/index.ts';
import { explorerUrl } from '../core/env.ts';
import { usePlay } from './PlayMoney.tsx';
import { Rows, Sheet } from './Sheet.tsx';

interface WalletUi {
  /** Opens the connect sheet, or the account sheet when a wallet is connected. */
  open: () => void;
}
const Ctx = createContext<WalletUi>({ open: () => {} });
export const useWalletUi = (): WalletUi => useContext(Ctx);

export const shortKey = (k: string): string => `${k.slice(0, 4)}…${k.slice(-4)}`;

export function WalletUiProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const w = useWalletChoices();
  const api = useMemo(() => ({ open: () => setOpen(true) }), []);
  const close = useCallback(() => setOpen(false), []);
  // the sheet has done its job once a wallet connects from it, and its play money has arrived
  const play = usePlay();
  const [asked, setAsked] = useState(false);
  const sending = play.state === 'asking';
  useEffect(() => {
    if (open && !w.connected) setAsked(true);
    if (!open) setAsked(false);
    else if (asked && w.connected && !sending) {
      setOpen(false);
      setAsked(false);
    }
  }, [open, asked, w.connected, sending]);
  return (
    <Ctx.Provider value={api}>
      {children}
      {w.connected && !asked ? (
        <AccountSheet open={open} onClose={close} again={() => setAsked(true)} />
      ) : play.on ? (
        <Sheet open={open} onClose={close} title="Play with $500, free">
          <p className="sheet-lede">This is Solana&rsquo;s test network: real questions, live prices and real trades on chain, with play money. You need no wallet.</p>
          <button type="button" className="buy" onClick={() => void play.start()} disabled={sending}>
            {sending ? 'Sending you $500…' : 'Give me $500'}
          </button>
          {play.state === 'no' ? (
            <p className="sheet-note" role="status">
              {play.why}
            </p>
          ) : (
            <p className="sheet-note">It goes into a test wallet made in this browser.</p>
          )}
          <OwnWallet />
        </Sheet>
      ) : (
        <Sheet open={open} onClose={close} title="Connect a wallet">
          <p className="sheet-lede">Connect a Solana wallet to buy ranges and see the ones you hold. Ballpark never holds your keys.</p>
          <WalletChoices />
        </Sheet>
      )}
    </Ctx.Provider>
  );
}

/** On the test network, under the offer of play money: the wallet someone already has. */
export function OwnWallet() {
  return (
    <details className="own">
      <summary>Use my own wallet</summary>
      <p className="sheet-note">Set it to Devnet first, so it can show you each trade.</p>
      <WalletChoices />
    </details>
  );
}

/** The three wallets people ask for, by their own icons (from their published wallet adapters), when not installed. */
const ICONS: Record<string, string> = { Solflare: '/wallets/solflare.svg', Phantom: '/wallets/phantom.svg', Backpack: '/wallets/backpack.png' };
const LABEL: Record<WalletChoice['action'], (c: WalletChoice) => string> = {
  connect: () => 'Connect',
  'open-in-wallet': (c) => `Open in ${c.name}`,
  'get-wallet': () => 'Get it',
};

/** The wallets this browser can use, as buttons. On a phone outside a wallet, they reopen this page inside the wallet. */
export function WalletChoices() {
  const w = useWalletChoices();
  const [tapped, setTapped] = useState<string | null>(null);
  const waiting = w.connecting && tapped;
  const phoneOutside = w.env.mobile && !w.env.walletBrowser && w.choices.every((c) => !c.installed);
  // what this browser already has comes first; with one of those, the others are a distraction
  const here = w.choices.filter((c) => c.installed);
  const list = here.length ? here : w.choices;
  return (
    <>
      <div className="wallets wallet-list">
        {list.map((c) => (
          <button
            key={c.name}
            type="button"
            className="wallet"
            disabled={!!waiting}
            onClick={() => {
              setTapped(c.name);
              void w.connectTo(c.name);
            }}
          >
            <img src={c.icon ?? ICONS[c.name] ?? '/icon.svg'} alt="" width={26} height={26} />
            <span className="wallet-name">{c.name}</span>
            <span className="wallet-do">{waiting && tapped === c.name ? 'Waiting…' : LABEL[c.action](c)}</span>
          </button>
        ))}
      </div>
      <p className="sheet-note" role="status">
        {waiting ? `Approve the connection in ${tapped}.` : phoneOutside ? 'On a phone, Ballpark runs inside your wallet. Pick one and this page reopens there, with your range where you left it.' : 'Your range stays here while you connect.'}
      </p>
    </>
  );
}

function AccountSheet({ open, onClose, again }: { open: boolean; onClose: () => void; again: () => void }) {
  const w = useWalletChoices();
  const cfg = useAppConfig();
  const b = useBalances();
  const key = w.publicKey?.toBase58() ?? '';
  const [copied, setCopied] = useState(false);
  const { own, on } = usePlay();
  return (
    <Sheet open={open} onClose={onClose} title={own ? 'Your test wallet' : w.walletName ? `${w.walletName}, connected` : 'Your wallet'}>
      {own && <p className="sheet-lede">Made in this browser, for play money only. It is here when you come back, until you clear this site&rsquo;s data.</p>}
      <Rows
        rows={[
          { label: 'Address', value: <a href={explorerUrl(cfg, key, 'account')} target="_blank" rel="noreferrer">{shortKey(key)}</a> },
          { label: on ? 'Play USDC' : 'USDC', value: b.data ? usd(b.data.usdc) : '…', strong: true },
          { label: 'SOL, for network fees', value: b.data ? (Number(b.data.lamports) / 1e9).toFixed(4) : '…' },
        ]}
      />
      <div className="sheet-actions">
        <button
          type="button"
          className="btn-ghost"
          onClick={() => {
            void navigator.clipboard?.writeText(key).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1600);
            });
          }}
        >
          {copied ? 'Copied' : 'Copy address'}
        </button>
        {own ? (
          <button type="button" className="btn-ghost" onClick={() => void w.disconnect().then(again)}>
            Use my own wallet
          </button>
        ) : (
          <button type="button" className="btn-ghost" onClick={() => void w.disconnect().then(onClose)}>
            Disconnect
          </button>
        )}
      </div>
    </Sheet>
  );
}

/** The wallet button in the navigation. */
export function ConnectButton() {
  const { open } = useWalletUi();
  const w = useWalletChoices();
  const b = useBalances();
  const key = w.publicKey?.toBase58();
  return (
    <button type="button" className="btn-ghost nav-connect" onClick={open} aria-label={key ? `Wallet ${shortKey(key)}` : undefined}>
      {key ? (
        <>
          {b.data && <span className="nav-bal">{usd(b.data.usdc)}</span>}
          <span className="nav-key">{shortKey(key)}</span>
        </>
      ) : w.connecting ? (
        'Connecting…'
      ) : (
        'Connect'
      )}
    </button>
  );
}
