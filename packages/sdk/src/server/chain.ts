// On-chain cross-check for the price service, using the program client (packages/sdk/src/program, B1).
// Before signing for a listed market: the Market account exists, is owned by the Ballpark program, follows the same
// source event, has the same bucket count, and records exactly the result accounts the registry expects, bucket by
// bucket. That pins quote bucket i to the Jupiter bracket whose result can settle bucket i.

import { Connection, PublicKey } from '@solana/web3.js';
import { type FeeParams, decodeMarket, type MarketAccount } from '../program/index.ts';
import type { ChainVerifier } from './price-service.ts';
import type { ListedMarket } from './registry.ts';

export interface OnchainMarketView {
  status: 'open' | 'settled' | 'voided' | string;
  winner: number | null;
  numBuckets: number;
  closeTs: number;
  cap: string;
  netPremium: string;
  volume: string;
  trades: string;
  liab: string[];
  lastQuoteTs: number;
}

export function marketView(m: MarketAccount): OnchainMarketView {
  return {
    status: ['open', 'settled', 'voided'][m.status] ?? String(m.status),
    winner: m.winner === 255 ? null : m.winner,
    numBuckets: m.numBuckets,
    closeTs: Number(m.closeTs),
    cap: m.cap.toString(),
    netPremium: m.netPremium.toString(),
    volume: m.volume.toString(),
    trades: m.trades.toString(),
    liab: m.liab.map((x) => x.toString()),
    lastQuoteTs: Number(m.lastQuoteTs),
  };
}

type ReadEntry = { at: number; account: MarketAccount | null; error?: string };

export class OnchainMarkets implements ChainVerifier {
  readonly connection: Connection;
  readonly programId: PublicKey;
  private readonly cache = new Map<string, ReadEntry>();
  private readonly inflight = new Map<string, Promise<ReadEntry>>();
  private readonly ttlMs: number;
  private readonly missTtlMs: number;
  /**
   * A market that read fine is re-read every `ttlMs` (default 60 s): its source event, bucket count and result accounts
   * cannot change after creation, and a settled or voided market refuses trades on chain anyway. A failed read is
   * retried after `missTtlMs` (default 10 s), so a market that has just been created starts quoting quickly.
   */
  constructor(opts: { rpcUrl: string; programId: string | PublicKey; ttlMs?: number; missTtlMs?: number }) {
    this.connection = new Connection(opts.rpcUrl, 'confirmed');
    this.programId = new PublicKey(opts.programId);
    this.ttlMs = opts.ttlMs ?? 60_000;
    this.missTtlMs = opts.missTtlMs ?? 10_000;
  }

  async read(market: string): Promise<ReadEntry> {
    const hit = this.cache.get(market);
    const complete = hit?.account && hit.account.resultAccounts.length === hit.account.numBuckets; // mapping now immutable
    if (hit && Date.now() - hit.at < (complete ? this.ttlMs : this.missTtlMs)) return hit;
    const pending = this.inflight.get(market);
    if (pending) return pending;
    const p = this.fetch(market).finally(() => this.inflight.delete(market));
    this.inflight.set(market, p);
    return p;
  }

  private async fetch(market: string): Promise<ReadEntry> {
    let entry: ReadEntry;
    const info = await this.connection.getAccountInfo(new PublicKey(market), 'confirmed');
    if (!info) entry = { at: Date.now(), account: null, error: 'Market account not found on chain' };
    else if (!info.owner.equals(this.programId)) entry = { at: Date.now(), account: null, error: `Market account owned by ${info.owner.toBase58()}, not the Ballpark program` };
    else {
      try {
        entry = { at: Date.now(), account: decodeMarket(info.data) };
      } catch (e) {
        entry = { at: Date.now(), account: null, error: (e as Error).message };
      }
    }
    this.cache.set(market, entry);
    return entry;
  }

  /** The market's fee parameters as stored on chain (what the program prices with), or null when unreadable. */
  async fees(market: string): Promise<FeeParams | null> {
    try {
      return (await this.read(market)).account?.fees ?? null;
    } catch {
      return null;
    }
  }

  async verify(m: ListedMarket): Promise<{ ok: boolean; reason?: string }> {
    if (m.status !== 'created') return { ok: true };
    const { account, error } = await this.read(m.market);
    if (!account) return { ok: false, reason: error };
    if (account.sourceEvent !== m.eventId) return { ok: false, reason: `on-chain source_event ${account.sourceEvent} != ${m.eventId}` };
    if (account.numBuckets !== m.numBuckets) return { ok: false, reason: `on-chain num_buckets ${account.numBuckets} != ${m.numBuckets}` };
    if (account.resultAccounts.length !== m.numBuckets) return { ok: false, reason: 'market buckets not all added yet' };
    for (let i = 0; i < m.numBuckets; i++) {
      const want = m.buckets[i]?.resultAccount;
      if (want && account.resultAccounts[i]!.toBase58() !== want) return { ok: false, reason: `bucket ${i}: on-chain result account ${account.resultAccounts[i]!.toBase58()} != ${want}` };
    }
    if (account.status !== 0) return { ok: false, reason: `market is ${marketView(account).status}` };
    return { ok: true };
  }
}
