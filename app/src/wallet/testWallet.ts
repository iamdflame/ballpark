// Solana's test network only: a wallet made in this browser, so anyone can play without installing one. Its key is
// created here, kept in this browser's storage and never sent anywhere; it signs when you press a button on this site.
// It only ever holds play money, and Providers.tsx does not offer it on mainnet.
import { BaseSignerWalletAdapter, type WalletName, WalletNotConnectedError, WalletReadyState } from '@solana/wallet-adapter-base';
import { Keypair, type PublicKey, type Transaction, type TransactionVersion, VersionedTransaction } from '@solana/web3.js';

export const TEST_WALLET = 'Test wallet' as WalletName<'Test wallet'>;
const STORE = 'ballpark:test-wallet';

let held: Keypair | null = null;

/** The key this browser plays with: the one it made before, or a new one. */
export function testKeypair(): Keypair {
  if (held) return held;
  try {
    const saved = localStorage.getItem(STORE);
    if (saved) held = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(saved) as number[]));
  } catch {
    /* storage is off, or holds something else: make a new key */
  }
  if (!held) {
    held = Keypair.generate();
    try {
      localStorage.setItem(STORE, JSON.stringify([...held.secretKey]));
    } catch {
      /* private mode: this wallet lasts until the page closes */
    }
  }
  return held;
}

/** For tests: read the stored key again, as a new page would. */
export function forgetHeldKey(): void {
  held = null;
}

export class TestWalletAdapter extends BaseSignerWalletAdapter<'Test wallet'> {
  name = TEST_WALLET;
  url = 'https://ballpark-ecru.vercel.app/how-it-works';
  icon = '/icon.svg';
  supportedTransactionVersions: ReadonlySet<TransactionVersion> = new Set<TransactionVersion>(['legacy', 0]);
  // "Loadable", not "Installed": an installed wallet would stop Android's own wallet connection from being offered
  readyState = WalletReadyState.Loadable;
  connecting = false;
  publicKey: PublicKey | null = null;

  async connect(): Promise<void> {
    // said every time, even when already connected: a provider that mounts again starts out knowing nothing
    this.publicKey = testKeypair().publicKey;
    this.emit('connect', this.publicKey);
  }

  async disconnect(): Promise<void> {
    if (!this.publicKey) return;
    this.publicKey = null;
    this.emit('disconnect');
  }

  async signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T> {
    if (!this.publicKey) throw new WalletNotConnectedError();
    if (tx instanceof VersionedTransaction) tx.sign([testKeypair()]);
    else tx.partialSign(testKeypair());
    return tx;
  }
}
