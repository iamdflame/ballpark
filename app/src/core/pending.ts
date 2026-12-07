// The one trade a wallet has in flight, kept in sessionStorage so a reload resumes watching it instead of offering a
// second buy. Written before the wallet is asked to sign (with the blockhash's last valid height and the position's
// shares beforehand), then updated with the signature and the signed bytes the moment the wallet returns them.

export type TradeKind = 'buy' | 'sell' | 'redeem' | 'settle';

export interface PendingTrade {
  v: 1;
  wallet: string;
  kind: TradeKind;
  market: string;
  lo: number;
  hi: number;
  /** shares bought or sold (decimal string); "0" for redeem and settle */
  shares: string;
  /** maxCost (buy) or minProceeds (sell), decimal string */
  limit: string;
  blockhash: string;
  lastValidBlockHeight: number;
  /** shares in this range's position before the trade; null when not known */
  sharesBefore: string | null;
  signature?: string;
  /** the signed transaction, base64, so a reload can rebroadcast it until it lands or expires */
  raw?: string;
  createdAt: number;
}

export interface PendingStore {
  get(wallet: string): PendingTrade | null;
  set(p: PendingTrade): void;
  clear(wallet: string): void;
}

const KEY = (wallet: string) => `ballpark:pending:${wallet}`;

export function memoryStore(): PendingStore {
  const m = new Map<string, PendingTrade>();
  return {
    get: (w) => m.get(w) ?? null,
    set: (p) => void m.set(p.wallet, p),
    clear: (w) => void m.delete(w),
  };
}

/** sessionStorage-backed store; falls back to memory where storage is unavailable (some in-app browsers). */
export function sessionStore(storage: Storage | undefined = typeof sessionStorage === 'undefined' ? undefined : sessionStorage): PendingStore {
  if (!storage) return memoryStore();
  const fallback = memoryStore();
  return {
    get(w) {
      try {
        const raw = storage.getItem(KEY(w));
        if (!raw) return fallback.get(w);
        const p = JSON.parse(raw) as PendingTrade;
        return p && p.v === 1 && p.wallet === w ? p : null;
      } catch {
        return fallback.get(w);
      }
    },
    set(p) {
      fallback.set(p);
      try {
        storage.setItem(KEY(p.wallet), JSON.stringify(p));
      } catch {
        /* quota or privacy mode: the in-memory copy still guards this page */
      }
    },
    clear(w) {
      fallback.clear(w);
      try {
        storage.removeItem(KEY(w));
      } catch {
        /* ignore */
      }
    },
  };
}
