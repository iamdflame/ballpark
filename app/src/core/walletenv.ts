// Where the page is running: inside a wallet's own browser (Solflare, Phantom, Backpack), on a phone's browser, or on a
// desktop. Inside a wallet browser the injected wallet connects with one approval; on a phone's own browser the page
// offers to reopen itself inside Solflare or Phantom.

export type WalletBrowser = 'solflare' | 'phantom' | 'backpack' | null;

export interface PageEnvironment {
  walletBrowser: WalletBrowser;
  mobile: boolean;
  ios: boolean;
  android: boolean;
}

interface WalletWindow {
  solflare?: { isSolflare?: boolean };
  phantom?: { solana?: { isPhantom?: boolean } };
  backpack?: unknown;
  xnft?: unknown;
  navigator?: { userAgent?: string; maxTouchPoints?: number };
}

export function detectEnvironment(w: WalletWindow | undefined = typeof window === 'undefined' ? undefined : (window as unknown as WalletWindow)): PageEnvironment {
  if (!w) return { walletBrowser: null, mobile: false, ios: false, android: false };
  const ua = w.navigator?.userAgent ?? '';
  const ios = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && (w.navigator?.maxTouchPoints ?? 0) > 1);
  const android = /Android/i.test(ua);
  const mobile = ios || android || /Mobile/i.test(ua);
  let walletBrowser: WalletBrowser = null;
  if (/Solflare/i.test(ua) || (mobile && w.solflare?.isSolflare)) walletBrowser = 'solflare';
  else if (/Phantom/i.test(ua) || (mobile && w.phantom?.solana?.isPhantom)) walletBrowser = 'phantom';
  else if (/Backpack/i.test(ua) || (mobile && (w.backpack || w.xnft))) walletBrowser = 'backpack';
  return { walletBrowser, mobile, ios, android };
}

/** Opens `url` inside Solflare's in-app browser (Solflare universal link). */
export function solflareBrowseLink(url: string, ref: string = new URL(url).origin): string {
  return `https://solflare.com/ul/v1/browse/${encodeURIComponent(url)}?ref=${encodeURIComponent(ref)}`;
}

/** Opens `url` inside Phantom's in-app browser (Phantom universal link). */
export function phantomBrowseLink(url: string, ref: string = new URL(url).origin): string {
  return `https://phantom.app/ul/browse/${encodeURIComponent(url)}?ref=${encodeURIComponent(ref)}`;
}

/** Wallet names as Wallet Standard reports them, in the order the wallet sheet lists them. */
export const PREFERRED_WALLETS = ['Solflare', 'Phantom', 'Backpack'] as const;

/** The wallet to select automatically when the page runs inside that wallet's browser. */
export function walletForBrowser(b: WalletBrowser): (typeof PREFERRED_WALLETS)[number] | null {
  return b === 'solflare' ? 'Solflare' : b === 'phantom' ? 'Phantom' : b === 'backpack' ? 'Backpack' : null;
}
