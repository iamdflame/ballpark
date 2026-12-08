// The wallet made in the browser for the test network: it keeps its key across page loads, signs what it is given and
// nothing while disconnected, and is never offered on mainnet.
import { SystemProgram, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { verifyQuoteSignature } from '@ballpark/sdk/quote';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readConfig } from '../src/core/env.ts';
import { TestWalletAdapter, forgetHeldKey, testKeypair } from '../src/wallet/testWallet.ts';

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  forgetHeldKey();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
});

const transfer = (from: TestWalletAdapter) => new VersionedTransaction(new TransactionMessage({ payerKey: from.publicKey!, recentBlockhash: '11111111111111111111111111111111', instructions: [SystemProgram.transfer({ fromPubkey: from.publicKey!, toPubkey: from.publicKey!, lamports: 1 })] }).compileToV0Message());

describe('the test wallet', () => {
  it('is the same wallet after a reload', () => {
    const first = testKeypair().publicKey.toBase58();
    forgetHeldKey();
    expect(testKeypair().publicKey.toBase58()).toBe(first);
  });

  it('makes a new key when the stored one is unreadable, and still works with storage off', () => {
    store.set('ballpark:test-wallet', 'not a key');
    const made = testKeypair().publicKey.toBase58();
    forgetHeldKey();
    expect(testKeypair().publicKey.toBase58()).toBe(made);
    forgetHeldKey();
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } });
    const a = testKeypair();
    expect(testKeypair()).toBe(a);
  });

  it('signs a transaction once connected, with a signature Solana accepts', async () => {
    const w = new TestWalletAdapter();
    const seen: string[] = [];
    w.on('connect', (k) => seen.push(k.toBase58()));
    await w.connect();
    await w.connect(); // a provider that mounts twice hears it twice, about the same wallet
    const me = testKeypair().publicKey.toBase58();
    expect(seen).toEqual([me, me]);
    const tx = await w.signTransaction(transfer(w));
    expect(verifyQuoteSignature(tx.message.serialize(), tx.signatures[0]!, w.publicKey!)).toBe(true);
    const one = transfer(w);
    await w.disconnect();
    expect(w.publicKey).toBeNull();
    await expect(w.signTransaction(one)).rejects.toThrow();
  });

  it('belongs to the test network: there is no play money on mainnet', () => {
    expect(readConfig({ NEXT_PUBLIC_CLUSTER: 'mainnet' }).playMoney).toBe(false);
    expect(readConfig({}).playMoney).toBe(false);
    const dev = readConfig({ NEXT_PUBLIC_CLUSTER: 'devnet' });
    expect(dev.playMoney).toBe(true);
    // wallets read the network out of the endpoint's address
    expect(dev.rpcUrls[0]).toMatch(/\bdevnet\b/);
  });
});
