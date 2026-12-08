'use client';
// One trade at a time for the whole app. The provider owns the engine, its lock and the trade a reload interrupted, so
// two buttons on two screens can never send twice. TradeSheet shows any trade from review to outcome: what it is, where
// it has got to, and how it ended, in words.
import Link from 'next/link';
import { type ReactNode, createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useWallet } from '@solana/wallet-adapter-react';
import { explorerUrl } from '../core/env.ts';
import { type TradeError, sol, usd } from '../core/errors.ts';
import type { Intent, Receipt, Stage } from '../core/trade.ts';
import { refreshBalances, useAppConfig, useBalances, useTrade } from '../hooks/index.ts';
import { Rows, Sheet } from './Sheet.tsx';
import { PlayMoney, usePlay } from './PlayMoney.tsx';
import { OwnWallet, WalletChoices, shortKey } from './wallet.tsx';

type TradeApi = ReturnType<typeof useTrade> & {
  /** Counts up after every trade that landed, so screens re-read what the chain holds. */
  landed: number;
  /** How many trade sheets are on screen; the status line stays quiet while one is. */
  showing: (on: boolean) => void;
};
const Ctx = createContext<TradeApi | null>(null);
export function useTradeDesk(): TradeApi {
  const t = useContext(Ctx);
  if (!t) throw new Error('useTradeDesk needs TradeProvider');
  return t;
}

export function TradeProvider({ children }: { children: ReactNode }) {
  const t = useTrade();
  const [landed, setLanded] = useState(0);
  const [sheets, setSheets] = useState(0);
  const sig = t.receipt?.signature ?? null;
  useEffect(() => {
    if (!sig) return;
    setLanded((n) => n + 1);
    refreshBalances();
  }, [sig]);
  const showing = useCallback((on: boolean) => setSheets((n) => Math.max(0, n + (on ? 1 : -1))), []);
  return (
    <Ctx.Provider value={{ ...t, landed, showing }}>
      {children}
      {sheets === 0 && <TradeStatus t={t} />}
    </Ctx.Provider>
  );
}

const LAMPS: { label: string; stages: Stage[]; now: Partial<Record<Stage, string>> }[] = [
  { label: 'Price', stages: ['checking', 'quoting', 'simulating'], now: { checking: 'Reading the market on Solana', quoting: 'Getting a fresh signed price', simulating: 'Trying the trade out before you sign' } },
  { label: 'Your wallet', stages: ['signing'], now: { signing: 'Approve it in your wallet' } },
  { label: 'Last look', stages: ['countersigning'], now: { countersigning: 'Checking the price once more' } },
  { label: 'Solana', stages: ['sending', 'confirming'], now: { sending: 'Sending it to Solana', confirming: 'Waiting for Solana to confirm it' } },
];
const lampOf = (s: Stage | 'idle'): number => (s === 'confirmed' ? LAMPS.length : LAMPS.findIndex((l) => l.stages.includes(s as Stage)));
export const stageWords = (s: Stage | 'idle'): string => LAMPS[lampOf(s)]?.now[s as Stage] ?? '';

/** The four lamps that come on as a trade moves: price, wallet, last look, Solana. */
function Lamps({ stage, words = stageWords(stage) }: { stage: Stage | 'idle'; words?: string }) {
  const at = lampOf(stage);
  return (
    <div className="lamps-wrap">
      <ol className="lamps">
        {LAMPS.map((l, k) => (
          <li key={l.label} className={k < at ? 'is-done' : k === at ? 'is-now' : undefined} aria-current={k === at ? 'step' : undefined}>
            <span className="lamp" aria-hidden="true" />
            {l.label}
          </li>
        ))}
      </ol>
      <p className="lamps-now" role="status">
        {words}
      </p>
    </div>
  );
}

export interface SheetRow {
  label: ReactNode;
  value: ReactNode;
  strong?: boolean;
}
export interface Outcome {
  title: string;
  lede: ReactNode;
  rows?: SheetRow[];
}

export interface TradeSheetProps {
  open: boolean;
  onClose: () => void;
  /** "Buy 280–339" */
  title: string;
  lede?: ReactNode;
  rows: SheetRow[];
  /** Read when the trade starts, so it carries the latest range, size and price. Null: nothing to trade yet. */
  intent: () => Intent | null;
  confirm: string;
  /** Start as soon as the sheet opens with a wallet connected (the wallet's own prompt is the review). */
  immediate?: boolean;
  /** A line under the confirm button: what the trader should know before signing. */
  note?: ReactNode;
  done: (r: Receipt) => Outcome;
}

export function TradeSheet({ open, onClose, title, lede, rows, intent, confirm, immediate = false, note, done }: TradeSheetProps) {
  const t = useTradeDesk();
  const { connected } = useWallet();
  const cfg = useAppConfig();
  // what this sheet started; another screen's trade never shows here
  const mine = useRef(false);
  const auto = useRef(false);

  const { showing, run, reset } = t;
  useEffect(() => {
    if (!open) return;
    showing(true);
    return () => showing(false);
  }, [open, showing]);

  const go = useCallback(() => {
    const i = intent();
    if (!i) return;
    mine.current = true;
    void run(i);
  }, [intent, run]);

  // Only a sheet that opened with a wallet already connected starts by itself. After connecting here, the trader
  // presses the button: they have just seen the price for the first time with a wallet attached.
  useEffect(() => {
    if (!open) {
      auto.current = false;
      mine.current = false;
      return;
    }
    if (auto.current) return;
    auto.current = true;
    if (immediate && connected && !t.busy) go();
  }, [open, immediate, connected, t.busy, go]);

  // On the test network, someone with no wallet buys in one tap: a test wallet, $500 in it, and then this trade.
  const play = usePlay();
  const [opening, setOpening] = useState<'no' | 'paying' | 'paid'>('no');
  const playThenGo = () => {
    setOpening('paying');
    void play.start().then((ok) => setOpening(ok ? 'paid' : 'no'));
  };
  useEffect(() => {
    if (opening !== 'paid' || !connected || t.busy) return;
    setOpening('no');
    if (open) go();
  }, [opening, connected, t.busy, open, go]);

  const close = useCallback(() => {
    if (!t.busy) reset();
    onClose();
  }, [t.busy, reset, onClose]);

  const show = mine.current ? t : { busy: false, error: null, receipt: null, stage: 'idle' as const, signature: null };
  const out = show.receipt ? done(show.receipt) : null;

  return (
    <Sheet open={open} onClose={close} title={out ? out.title : show.error ? show.error.title : title} className={out ? 'is-landed' : undefined}>
      {out ? (
        <>
          <p className="sheet-lede">{out.lede}</p>
          <Rows rows={[...(out.rows ?? []), { label: 'On Solana', value: <TxLink sig={show.receipt!.signature} /> }]} />
          <div className="sheet-actions">
            <button type="button" className="buy" onClick={close}>
              Done
            </button>
            <Link href="/portfolio" className="btn-ghost" onClick={close}>
              See your ranges
            </Link>
          </div>
        </>
      ) : show.error ? (
        <Problem error={show.error} again={go} back={close} confirm={confirm} />
      ) : (
        <>
          {lede && <p className="sheet-lede">{lede}</p>}
          <Rows rows={rows} />
          {show.busy ? (
            <>
              <Lamps stage={show.stage} />
              {show.signature && (
                <p className="sheet-note">
                  Signed and on its way: <a href={explorerUrl(cfg, show.signature, 'tx')} target="_blank" rel="noreferrer">{shortKey(show.signature)}</a>. You can close this; it keeps going.
                </p>
              )}
            </>
          ) : opening !== 'no' ? (
            <Lamps stage="idle" words="Putting $500 of play money in a test wallet" />
          ) : connected ? (
            <>
              <button type="button" className="buy" onClick={go} disabled={t.busy}>
                {t.busy ? 'Your last trade is still on its way' : confirm}
              </button>
              {note && <p className="sheet-note">{note}</p>}
            </>
          ) : play.on ? (
            <>
              <button type="button" className="buy" onClick={playThenGo}>
                {confirm} with play money
              </button>
              {play.state === 'no' ? (
                <p className="sheet-note" role="status">
                  {play.why}
                </p>
              ) : (
                <p className="sheet-note">No wallet needed. You get $500 of play USDC in a test wallet made in this browser, and the trade goes to Solana&rsquo;s test network for real.</p>
              )}
              <OwnWallet />
            </>
          ) : (
            <>
              <p className="sheet-step">Connect a Solana wallet to place it.</p>
              <WalletChoices />
            </>
          )}
        </>
      )}
    </Sheet>
  );
}

export function TxLink({ sig, children }: { sig: string; children?: ReactNode }) {
  const cfg = useAppConfig();
  return (
    <a href={explorerUrl(cfg, sig, 'tx')} target="_blank" rel="noreferrer">
      {children ?? shortKey(sig)}
    </a>
  );
}

/** What went wrong, whether money moved, and the next thing to do. */
function Problem({ error, again, back, confirm }: { error: TradeError; again: () => void; back: () => void; confirm: string }) {
  const b = useBalances();
  const { publicKey } = useWallet();
  const key = publicKey?.toBase58() ?? '';
  const [copied, setCopied] = useState(false);
  const short = error.code === 'InsufficientUsdc' || error.code === 'InsufficientSol';
  const cfg = useAppConfig();
  return (
    <>
      {error.detail && <p className="sheet-lede">{error.detail}</p>}
      {short && cfg.playMoney ? (
        <PlayMoney then={again} />
      ) : short && (
        <Rows
          rows={[
            error.code === 'InsufficientUsdc' ? { label: 'USDC in this wallet', value: b.data ? usd(b.data.usdc) : '…', strong: true } : { label: 'SOL in this wallet', value: b.data ? sol(b.data.lamports) : '…', strong: true },
            {
              label: 'Send it to',
              value: (
                <button
                  type="button"
                  className="copy"
                  onClick={() => {
                    void navigator.clipboard?.writeText(key).then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1600);
                    });
                  }}
                >
                  {copied ? 'Copied' : `${shortKey(key)} · Copy`}
                </button>
              ),
            },
          ]}
        />
      )}
      <div className="sheet-actions">
        {(error.retryable || (short && !cfg.playMoney)) && (
          <button type="button" className="buy" onClick={again}>
            {error.code === 'PriceMoved' ? `${confirm} at the new price` : 'Try again'}
          </button>
        )}
        <button type="button" className={error.retryable || short ? 'btn-ghost' : 'buy'} onClick={back}>
          Back to your range
        </button>
      </div>
    </>
  );
}

/** A trade that is running, or that a reload found, while no sheet is open. */
function TradeStatus({ t }: { t: ReturnType<typeof useTrade> }) {
  const r = t.resumed;
  const [gone, setGone] = useState<string | null>(null);
  const key = r ? `${r.status}:${r.pending.signature ?? r.pending.createdAt}` : null;
  let text: ReactNode = null;
  if (t.busy) text = <>Your trade is still going. {stageWords(t.stage)}.</>;
  else if (r && key !== gone) {
    const what = r.pending.kind === 'buy' ? 'buy' : r.pending.kind === 'sell' ? 'sale' : r.pending.kind === 'redeem' ? 'collection' : 'settlement';
    if (r.status === 'landed') text = <>Your {what} from before the reload went through. <TxLink sig={r.receipt.signature}>See it on Solana</TxLink>.</>;
    else if (r.status === 'failed') text = <>Your {what} from before the reload didn&rsquo;t go through. {r.error.title} {r.error.detail}</>;
    else if (r.status === 'expired') text = <>Your {what} from before the reload never reached Solana. Nothing was charged.</>;
    else text = <>Your {what} from before the reload is still on its way.</>;
  }
  if (!text) return null;
  return (
    <div className="status-line" role="status">
      <span className="lamp is-now" aria-hidden="true" />
      <p>{text}</p>
      {!t.busy && (
        <button type="button" className="copy" onClick={() => setGone(key)}>
          OK
        </button>
      )}
    </div>
  );
}
