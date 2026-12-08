'use client';
// On Solana's test network: a line that says the money is not real, and a button that hands some out.
import { useWallet } from '@solana/wallet-adapter-react';
import { useState } from 'react';
import { usd } from '../core/errors.ts';
import { useAppConfig, useBalances } from '../hooks/index.ts';
import { useWalletUi } from './wallet.tsx';

type Got = { state: 'idle' | 'asking' | 'done' } | { state: 'no'; why: string };

function usePlayMoney(then?: () => void) {
  const cfg = useAppConfig();
  const { publicKey } = useWallet();
  const b = useBalances();
  const [got, setGot] = useState<Got>({ state: 'idle' });
  const ask = async () => {
    if (!publicKey || got.state === 'asking') return;
    setGot({ state: 'asking' });
    try {
      const r = await fetch(`${cfg.apiBase}/api/faucet`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wallet: publicKey.toBase58() }) });
      const j = (await r.json()) as { message?: string };
      if (!r.ok) return setGot({ state: 'no', why: j.message ?? 'That did not work. Try again in a moment.' });
      b.refresh();
      setGot({ state: 'done' });
      setTimeout(() => {
        b.refresh();
        then?.();
      }, 1_200);
    } catch {
      setGot({ state: 'no', why: "Couldn't reach the site. Check your connection and try again." });
    }
  };
  return { got, ask, usdc: b.data?.usdc ?? null, connected: !!publicKey };
}

/** Inside a sheet, when a trade needs money the wallet does not have. Carries on with the trade once it arrives. */
export function PlayMoney({ then }: { then?: () => void }) {
  const p = usePlayMoney(then);
  return (
    <div className="play">
      <p className="sheet-lede">This is Solana&rsquo;s test network, so the money is free. One tap puts $500 of play USDC in your wallet, with a little test SOL for fees.</p>
      <button type="button" className="buy" onClick={() => void p.ask()} disabled={p.got.state === 'asking' || p.got.state === 'done'}>
        {p.got.state === 'asking' ? 'Sending it…' : p.got.state === 'done' ? 'It is yours' : 'Get $500 to play with'}
      </button>
      {p.got.state === 'no' && <p className="sheet-note" role="status">{p.got.why}</p>}
    </div>
  );
}

/** Under the navigation on every page of the test network. */
export function PlayRibbon() {
  const cfg = useAppConfig();
  const p = usePlayMoney();
  const { open } = useWalletUi();
  if (!cfg.playMoney) return null;
  const short = p.connected && p.usdc !== null && p.usdc < 100_000_000n;
  return (
    <p className="ribbon" role="status">
      <span>
        <b>Play money.</b> <span className="long">Real questions and live prices, on Solana&rsquo;s test network.</span>
      </span>
      {!p.connected ? (
        <button type="button" onClick={open}>
          Connect, get $500 free
        </button>
      ) : short || p.got.state !== 'idle' ? (
        <button type="button" onClick={() => void p.ask()} disabled={p.got.state === 'asking' || p.got.state === 'done'}>
          {p.got.state === 'asking' ? 'Sending it…' : p.got.state === 'done' ? `$500 sent${p.usdc !== null ? `: you have ${usd(p.usdc)}` : ''}` : p.got.state === 'no' ? p.got.why : 'Get $500 to play with'}
        </button>
      ) : null}
    </p>
  );
}
