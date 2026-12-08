'use client';
// On Solana's test network: $500 of play money in one tap, in the wallet you connected or in a test wallet made in this
// browser. Any screen asks through usePlay(); there is one request at a time for the whole app.
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { type ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { fetchBalances } from '../core/chain.ts';
import { usd } from '../core/errors.ts';
import { refreshBalances, useAppConfig, useBalances } from '../hooks/index.ts';
import { TEST_WALLET, testKeypair } from '../wallet/testWallet.ts';

export interface Play {
  /** This site is on the test network: the money is free. */
  on: boolean;
  state: 'idle' | 'asking' | 'done' | 'no';
  /** Why it said no, in words. */
  why: string | null;
  /** The connected wallet is the one made in this browser. */
  own: boolean;
  /** Puts $500 in the connected wallet, making a test wallet first when there is none. True once the money is there. */
  start: () => Promise<boolean>;
}
const OFF: Play = { on: false, state: 'idle', why: null, own: false, start: async () => false };
const Ctx = createContext<Play>(OFF);
export const usePlay = (): Play => useContext(Ctx);

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function PlayProvider({ children }: { children: ReactNode }) {
  const cfg = useAppConfig();
  const { connection } = useConnection();
  const { publicKey, select, wallet } = useWallet();
  const [got, setGot] = useState<{ state: Play['state']; why: string | null }>({ state: 'idle', why: null });
  const lock = useRef(false);

  const start = useCallback(async () => {
    if (!cfg.playMoney || lock.current) return false;
    lock.current = true;
    setGot({ state: 'asking', why: null });
    const no = (why: string) => {
      setGot({ state: 'no', why });
      return false;
    };
    try {
      const to = publicKey ?? testKeypair().publicKey;
      const r = await fetch(`${cfg.apiBase}/api/faucet`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wallet: to.toBase58() }) });
      const j = (await r.json().catch(() => ({}))) as { message?: string };
      // 409: this wallet already has enough. Fine for someone coming back to their test wallet, and said to everyone else.
      if (!r.ok && !(r.status === 409 && !publicKey)) return no(j.message ?? 'That did not work. Try again in a moment.');
      // Solana has confirmed it; wait until the page can see it too, or the trade that follows would look unpaid for
      for (let i = 0; i < 14; i++) {
        const b = await fetchBalances(connection, to, cfg.usdcMint).catch(() => null);
        if (b && b.usdc > 0n && b.lamports > 0n) break;
        await pause(500);
      }
      if (!publicKey) select(TEST_WALLET); // only now: a wallet with nothing in it would be a dead end
      refreshBalances();
      setGot({ state: 'done', why: null });
      return true;
    } catch {
      return no("Couldn't reach the site. Check your connection and try again.");
    } finally {
      lock.current = false;
    }
  }, [cfg, connection, publicKey, select]);

  // the good news stays up for a few seconds
  useEffect(() => {
    if (got.state !== 'done') return;
    const t = setTimeout(() => setGot({ state: 'idle', why: null }), 7_000);
    return () => clearTimeout(t);
  }, [got.state]);

  const api = useMemo<Play>(() => (cfg.playMoney ? { on: true, ...got, own: !!publicKey && wallet?.adapter.name === TEST_WALLET, start } : OFF), [cfg.playMoney, got, publicKey, wallet, start]);
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

/** Inside a sheet, when a trade needs money the wallet does not have. Carries on with the trade once it arrives. */
export function PlayMoney({ then }: { then?: () => void }) {
  const p = usePlay();
  return (
    <div className="play">
      <p className="sheet-lede">This is Solana&rsquo;s test network, so the money is free. One tap puts $500 of play USDC in your wallet, with a little test SOL for fees.</p>
      <button type="button" className="buy" onClick={() => void p.start().then((ok) => ok && then?.())} disabled={p.state === 'asking' || p.state === 'done'}>
        {p.state === 'asking' ? 'Sending it…' : p.state === 'done' ? 'It is yours' : 'Get $500 to play with'}
      </button>
      {p.state === 'no' && <p className="sheet-note" role="status">{p.why}</p>}
    </div>
  );
}

/** Under the navigation on every page of the test network. */
export function PlayRibbon() {
  const p = usePlay();
  const { publicKey } = useWallet();
  const b = useBalances();
  if (!p.on) return null;
  const usdc = publicKey ? (b.data?.usdc ?? null) : null;
  const short = !publicKey || (usdc !== null && usdc < 100_000_000n);
  const say = p.state === 'asking' ? 'Sending you $500…' : p.state === 'done' ? (usdc ? `You have ${usd(usdc)}` : '$500 is yours') : p.state === 'no' ? p.why : 'Get $500 to play with';
  return (
    <p className="ribbon" role="status">
      <span>
        <b>Play money.</b> <span className="long">Real questions and live prices, on Solana&rsquo;s test network.</span>
      </span>
      {(short || p.state !== 'idle') && (
        <button type="button" onClick={() => void p.start()} disabled={p.state === 'asking' || p.state === 'done'}>
          {say}
        </button>
      )}
    </p>
  );
}
