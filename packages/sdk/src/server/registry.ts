// Which Ballpark markets the price service may sign for, and which Jupiter bracket each bucket follows.
// The bucket order here is the on-chain bucket order: probs[i] in a quote prices bucket i of that market. Entries are
// written by scripts/create-market.ts (status "created" once the transaction confirmed, "planned" for a dry run).

import { existsSync, readFileSync } from 'node:fs';
import { PublicKey } from '@solana/web3.js';
import type { MarketDefinition } from '../catalogue.ts';
import { deriveMarketResultAddress } from '../jupiter.ts';
import type { LadderMode } from '../labels.ts';

export interface ListedBucket {
  marketId: string;
  label?: string;
  marketIdHash?: string | null;
  resultAccount?: string | null;
  /** the bracket's edges x 10^decimals; null = open on that side */
  lower?: number | null;
  upper?: number | null;
}

export interface ListedMarket {
  /** Ballpark Market account (base58) */
  market: string;
  /** numeric market id (PDA seed) */
  id?: number;
  eventId: string;
  status: 'planned' | 'created';
  cluster?: string;
  programId?: string;
  title?: string;
  numBuckets: number;
  closeTs: number;
  buckets: ListedBucket[];
  createdAt?: string;
  signature?: string;
  // What the market is about, kept from the day it opened: the live catalogue drops a question once it closes, and a
  // closed or settled market must still say what it was.
  kind?: string;
  unit?: string;
  decimals?: number;
  ladderMode?: LadderMode;
  polymarketUrl?: string | null;
  jupiterApiUrl?: string;
}

export interface RegistryFile {
  updatedAt?: string;
  markets: ListedMarket[];
}

export function readRegistry(path: string): RegistryFile {
  if (!existsSync(/*turbopackIgnore: true*/ path)) return { markets: [] };
  const j = JSON.parse(readFileSync(/*turbopackIgnore: true*/ path, 'utf8')) as RegistryFile;
  return { updatedAt: j.updatedAt, markets: Array.isArray(j.markets) ? j.markets : [] };
}

/** Problems that make an entry unsafe to sign for. Empty = fine. */
export function validateListedMarket(m: ListedMarket): string[] {
  const errs: string[] = [];
  try {
    new PublicKey(m.market);
  } catch {
    errs.push('market is not a public key');
  }
  if (!/^[A-Z]+-\d+$/.test(m.eventId)) errs.push(`eventId "${m.eventId}" looks wrong`);
  if (!Array.isArray(m.buckets) || m.buckets.length !== m.numBuckets) errs.push(`numBuckets ${m.numBuckets} != ${m.buckets?.length} buckets`);
  if (m.numBuckets < 2 || m.numBuckets > 64) errs.push(`numBuckets ${m.numBuckets} outside 2..=64`);
  const ids = new Set(m.buckets.map((b) => b.marketId));
  if (ids.size !== m.buckets.length) errs.push('duplicate bracket in buckets');
  for (const b of m.buckets) {
    if (b.marketIdHash && b.resultAccount) {
      const d = deriveMarketResultAddress(b.marketIdHash).toBase58();
      if (d !== b.resultAccount) errs.push(`bucket ${b.marketId}: result account ${b.resultAccount} != PDA of its hash ${d}`);
    }
  }
  if (!Number.isInteger(m.closeTs) || m.closeTs <= 0) errs.push('closeTs missing');
  return errs;
}

/** A registry entry from a catalogue definition (create-market writes these). */
export function listedFromDefinition(def: MarketDefinition, market: string, extra: Partial<ListedMarket> = {}): ListedMarket {
  return {
    market,
    eventId: def.eventId,
    status: 'planned',
    title: def.title,
    numBuckets: def.buckets.length,
    closeTs: def.closeTs,
    buckets: def.buckets.map((b) => ({ marketId: b.marketId, label: b.label, marketIdHash: b.marketIdHash, resultAccount: b.resultAccount, lower: b.lower, upper: b.upper })),
    kind: def.kind,
    unit: def.unit,
    decimals: def.decimals,
    ladderMode: def.ladderMode,
    polymarketUrl: def.polymarketUrl,
    jupiterApiUrl: def.jupiterApiUrl,
    ...extra,
  };
}
