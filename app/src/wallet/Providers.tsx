'use client';
// Wallet and RPC context for the whole app. Wallet Standard finds Solflare, Phantom, Backpack and any other standard
// wallet on its own (and the Mobile Wallet Adapter on Android); no wallet-specific code ships. On the test network
// there is one more: a test wallet made in this browser, for anyone who has none (testWallet.ts). RPC calls fail over
// down the configured list (by default the app's own /api/rpc, then a public endpoint) and report the network's state
// to netBus.
import { ConnectionProvider, WalletProvider } from '@solana/wallet-adapter-react';
import type { WalletError } from '@solana/wallet-adapter-base';
import { type ConnectionConfig } from '@solana/web3.js';
import { type ReactNode, useCallback, useMemo } from 'react';
import { absoluteUrl, readConfig } from '../core/env.ts';
import { resilientFetch } from '../core/net.ts';
import { netBus } from '../core/netbus.ts';
import { TestWalletAdapter } from './testWallet.ts';

export function Providers({ children, onWalletError }: { children: ReactNode; onWalletError?: (e: WalletError) => void }) {
  const cfg = useMemo(() => readConfig(), []);
  const connectionConfig = useMemo<ConnectionConfig>(
    () => ({
      commitment: 'confirmed',
      disableRetryOnRateLimit: true,
      fetch: resilientFetch(cfg.rpcUrls.map((u) => absoluteUrl(u)), { onStatus: (s) => netBus.emit(s) }) as unknown as ConnectionConfig['fetch'],
    }),
    [cfg],
  );
  const wallets = useMemo(() => (cfg.playMoney ? [new TestWalletAdapter()] : []), [cfg]);
  const onError = useCallback((e: WalletError) => onWalletError?.(e), [onWalletError]);
  return (
    <ConnectionProvider endpoint={absoluteUrl(cfg.rpcUrls[0]!)} config={connectionConfig}>
      <WalletProvider wallets={wallets} autoConnect onError={onError} localStorageKey="ballpark:wallet">
        {children}
      </WalletProvider>
    </ConnectionProvider>
  );
}
