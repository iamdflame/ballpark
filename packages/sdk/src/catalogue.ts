// The market catalogue: live numeric ladders on Jupiter Prediction (mirrored Polymarket events) that Ballpark can list.
// A ladder is accepted only if every check passes; everything else is logged with the reason it was refused.
//   1. open, closing more than 10 minutes and at most 21 days from now
//   2. every bracket label parses to a number range, and the ranges tile the line with no gap or overlap (labels.ts)
//   3. no bracket resolved YES, none cancelled or closed-without-result; brackets already resolved NO at either end are
//      dropped (the number can no longer land there); 6..=64 buckets remain
//   4. the source says the brackets are mutually exclusive (Polymarket negRisk) and Jupiter mirrors all of them
//   5. today's prices look like one distribution: >= 80 % of buckets priced, sum of mids within 0.85..1.15
// Then each open bucket gets its Jupiter marketIdHash (from an unsigned order build) and its result account address.

import { Connection, PublicKey } from '@solana/web3.js';
import { HttpError, mapLimit } from './http.ts';
import {
  deriveMarketResultAddress,
  JUPUSD_MINT,
  type JupEvent,
  JupiterClient,
  type JupMarket,
  USDC_MINT,
} from './jupiter.ts';
import { buildLadder, LadderError, type LadderMode } from './labels.ts';
import { type GammaEvent, PolymarketClient } from './polymarket.ts';
import { bucketMid, SUM_MAX, SUM_MIN, MIN_COVERAGE } from './curve.ts';

export const MARKET_KINDS = ['posts', 'box_office', 'market_cap', 'crypto_price', 'macro', 'sports_totals', 'weather', 'other'] as const;
export type MarketKind = (typeof MARKET_KINDS)[number];

export const DEPLOYER_PUBKEY = 'BCKWw46RaT4nsbrG3UhnHNqTj1MFNqu8zpGutTnooS9k';
export const MAX_TITLE_BYTES = 96;
export const MAX_UNIT_BYTES = 16;
export const MAX_SOURCE_EVENT_BYTES = 32;

export interface BucketDefinition {
  label: string;
  /** inclusive lower edge x 10^decimals; null = open below (first bucket only) */
  lower: number | null;
  /** exclusive upper edge x 10^decimals; null = open above (last bucket only) */
  upper: number | null;
  /** Jupiter market id, e.g. "POLY-7411779" */
  marketId: string;
  /** Jupiter's on-chain market id (32 hex chars), from an unsigned order build */
  marketIdHash: string | null;
  /** PDA(["market_result", marketIdHash], Jupiter Prediction): where this bracket's result will be written */
  resultAccount: string | null;
  status: 'open' | 'resolved-no';
  /** Polymarket CLOB YES token, for the agreement check */
  clobTokenId: string | null;
}

export interface MarketDefinition {
  eventId: string;
  title: string;
  /** title cut to the program's 96-byte limit */
  chainTitle: string;
  kind: MarketKind;
  unit: string;
  decimals: number;
  /** ISO time the source closes */
  closeTime: string;
  closeTs: number;
  buckets: BucketDefinition[];
  source: 'jupiter';
  category: string;
  ladderMode: LadderMode;
  /** grid step x 10^decimals (points ladders) */
  step: number | null;
  jupiterVolumeUsd: number;
  jupiterVolume24hUsd: number;
  /** every open bucket has its marketIdHash and result account */
  hashesComplete: boolean;
  /** brackets already resolved NO that were left out at each end */
  droppedResolved: { below: string[]; above: string[] };
  /** sum of bucket mids and the share of buckets with a live price, when discovered */
  discoveryPrices: { rawSum: number; coverage: number };
  warnings: string[];
  polymarketUrl: string | null;
  jupiterApiUrl: string;
  discoveredAt: string;
}

export type RejectStage = 'window' | 'shape' | 'status' | 'labels' | 'source' | 'prices' | 'fetch';

export interface Rejection {
  eventId: string;
  title: string;
  category: string;
  closeTime: string | null;
  stage: RejectStage;
  reason: string;
  detail?: string;
}

export interface CatalogueOptions {
  jupiter?: JupiterClient;
  polymarket?: PolymarketClient;
  /** ms since epoch; defaults to Date.now() */
  now?: number;
  maxDays?: number;
  minLeadSec?: number;
  minBuckets?: number;
  maxBuckets?: number;
  /** also fetch head-to-head sports games (their lines are cumulative over/unders, never brackets) */
  includeSportsGames?: boolean;
  /** only these events (for quick runs and tests) */
  eventIds?: string[];
  concurrency?: number;
  log?: (msg: string) => void;
}

export interface CatalogueResult {
  generatedAt: string;
  windowDays: number;
  markets: MarketDefinition[];
  rejected: Rejection[];
  stats: {
    listed: number;
    inWindow: number;
    skippedSportsGames: number;
    fetched: number;
    accepted: number;
    rejectedByReason: Record<string, number>;
  };
}

const SPORTS_GAME = /\bvs\.?\s|\bv\.?\s|\s@\s/i;

/** Classify what kind of number a ladder is about. */
export function classifyKind(ev: Pick<JupEvent, 'category' | 'tags'> & { title: string }): MarketKind {
  const t = ev.title.toLowerCase();
  const tags = (ev.tags ?? []).map((x) => x.toLowerCase());
  const cat = (ev.category ?? '').toLowerCase();
  if (tags.includes('tweets-markets') || /#\s*(of\s+)?(tweets|posts)|\btweets\b|\btruth social posts\b|\bposts\b/.test(t)) return 'posts';
  // "gross" alone is not enough: "Micron Q1 adjusted gross margin?" is an earnings number, not a film.
  if (/box office|opening weekend|(domestic|worldwide|global|international) gross/.test(t)) return 'box_office';
  if (/market cap|\bipo\b|\bfdv\b|valuation/.test(t)) return 'market_cap';
  if (cat === 'crypto' && /\bprice\b/.test(t)) return 'crypto_price';
  if (/\b(bitcoin|ethereum|solana|xrp|dogecoin|btc|eth|sol)\b.*\bprice\b/.test(t)) return 'crypto_price';
  if (cat === 'sports' || cat === 'esports') return 'sports_totals';
  if (/temperature|precipitation|rainfall|snowfall|tornado|hurricane|earthquake|weather/.test(t) || cat === 'weather' || cat === 'climate & science') return 'weather';
  if (cat === 'economics' || /inflation|\bcpi\b|\bpce\b|\bgdp\b|unemployment|payrolls|jobless|interest rate|fed rate|consumer sentiment|\beggs?\b|gas price/.test(t)) return 'macro';
  return 'other';
}

const KIND_DEFAULT_UNIT: Partial<Record<MarketKind, string>> = { box_office: 'USD', market_cap: 'USD', crypto_price: 'USD', posts: 'posts' };

function cutUtf8(s: string, maxBytes: number): string {
  if (Buffer.byteLength(s, 'utf8') <= maxBytes) return s;
  let out = '';
  for (const ch of s) {
    if (Buffer.byteLength(out + ch + '…', 'utf8') > maxBytes) break;
    out += ch;
  }
  return out.trimEnd() + '…';
}

function isResolvedNo(m: JupMarket): boolean {
  return m.status !== 'open' && m.result === 'no';
}

function closeTsOf(ev: JupEvent, markets: JupMarket[]): number | null {
  const fromMarkets = markets.filter((m) => m.status === 'open' && typeof m.closeTime === 'number').map((m) => m.closeTime as number);
  const meta = ev.metadata?.closeTime ? Math.floor(Date.parse(ev.metadata.closeTime) / 1000) : NaN;
  const all = [...fromMarkets, ...(Number.isFinite(meta) ? [meta] : [])];
  return all.length ? Math.min(...all) : null;
}

export interface LadderCheckContext {
  now: number;
  maxDays: number;
  minLeadSec: number;
  minBuckets: number;
  maxBuckets: number;
}

export type Verdict = { ok: true; def: MarketDefinition } | { ok: false; rejection: Rejection };

function reject(ev: JupEvent, stage: RejectStage, reason: string, detail?: string): { ok: false; rejection: Rejection } {
  return {
    ok: false,
    rejection: { eventId: ev.eventId, title: ev.metadata?.title ?? '', category: ev.category, closeTime: ev.metadata?.closeTime ?? null, stage, reason, detail },
  };
}

/** Steps 1, 2, 3 and 5 on one event (with its markets). Pure: no network. Source checks come after (verifySource). */
export function checkLadder(ev: JupEvent, ctx: LadderCheckContext): Verdict {
  const title = ev.metadata?.title ?? ev.eventId;
  const markets = ev.markets ?? [];
  if (markets.length < 2) return reject(ev, 'shape', 'not-a-ladder', `${markets.length} market(s)`);
  if (markets.some((m) => m.status === 'cancelled')) return reject(ev, 'status', 'cancelled-bracket');
  if (markets.some((m) => m.result === 'yes')) return reject(ev, 'status', 'already-resolved', markets.find((m) => m.result === 'yes')!.title);
  const limbo = markets.filter((m) => m.status !== 'open' && m.result !== 'no');
  if (limbo.length) return reject(ev, 'status', 'bracket-closed-without-result', limbo.map((m) => m.title).join(', '));

  let ladder;
  try {
    ladder = buildLadder(
      markets.map((m) => m.title),
      { title },
    );
  } catch (e) {
    if (e instanceof LadderError) return reject(ev, 'labels', e.reason, e.message);
    throw e;
  }

  // Bucket order from the ladder; drop resolved-NO brackets at both ends.
  const ordered = ladder.buckets.map((b) => ({ b, m: markets[b.index]! }));
  let lo = 0;
  let hi = ordered.length;
  while (lo < hi && isResolvedNo(ordered[lo]!.m)) lo++;
  while (hi > lo && isResolvedNo(ordered[hi - 1]!.m)) hi--;
  const kept = ordered.slice(lo, hi);
  if (kept.length < ctx.minBuckets) return reject(ev, 'shape', 'too-few-open-brackets', `${kept.length} open of ${ordered.length}`);
  if (kept.length > ctx.maxBuckets) return reject(ev, 'shape', 'too-many-brackets', `${kept.length} > ${ctx.maxBuckets}`);

  const closeTs = closeTsOf(ev, markets);
  if (closeTs === null) return reject(ev, 'window', 'no-close-time');
  const nowSec = Math.floor(ctx.now / 1000);
  if (closeTs - nowSec <= ctx.minLeadSec) return reject(ev, 'window', 'closes-too-soon', new Date(closeTs * 1000).toISOString());
  if (closeTs - nowSec > ctx.maxDays * 86400) return reject(ev, 'window', 'closes-too-late', new Date(closeTs * 1000).toISOString());

  // Step 5: today's prices must look like a single distribution over the kept buckets.
  let rawSum = 0;
  let live = 0;
  for (const { m } of kept) {
    const p = bucketMid(m);
    if (p.live) live++;
    rawSum += p.mid ?? 0;
  }
  const coverage = live / kept.length;
  if (coverage < MIN_COVERAGE) return reject(ev, 'prices', 'prices-missing', `${live}/${kept.length} buckets priced`);
  if (rawSum < SUM_MIN || rawSum > SUM_MAX) return reject(ev, 'prices', 'prices-not-a-distribution', `sum of mids ${rawSum.toFixed(3)}`);

  const kind = classifyKind({ category: ev.category, tags: ev.tags, title });
  const unit = ladder.unit || KIND_DEFAULT_UNIT[kind] || '';
  if (Buffer.byteLength(unit, 'utf8') > MAX_UNIT_BYTES) return reject(ev, 'labels', 'unit-too-long', unit);
  if (Buffer.byteLength(ev.eventId, 'utf8') > MAX_SOURCE_EVENT_BYTES) return reject(ev, 'shape', 'event-id-too-long', ev.eventId);
  const warnings = [...ladder.warnings];
  if (!ladder.unit && KIND_DEFAULT_UNIT[kind]) warnings.push(`labels carry no unit; ${kind} ladders are read in ${unit}`);

  const buckets: BucketDefinition[] = kept.map(({ b, m }) => ({
    label: m.title,
    // After dropping resolved brackets below, the first kept bucket starts at its own edge.
    lower: b.lower === null ? null : Number(b.lower),
    // After dropping resolved brackets above, the last kept bucket keeps its own upper edge.
    upper: b.upper === null ? null : Number(b.upper),
    marketId: m.marketId,
    marketIdHash: null,
    resultAccount: isResolvedNo(m) ? (m.marketResultPubkey ?? null) : null,
    status: isResolvedNo(m) ? 'resolved-no' : 'open',
    clobTokenId: m.clobTokenIds?.[0] ?? null,
  }));

  const slug = ev.metadata?.slug;
  return {
    ok: true,
    def: {
      eventId: ev.eventId,
      title,
      chainTitle: cutUtf8(title, MAX_TITLE_BYTES),
      kind,
      unit,
      decimals: ladder.decimals,
      closeTime: new Date(closeTs * 1000).toISOString(),
      closeTs,
      buckets,
      source: 'jupiter',
      category: ev.category,
      ladderMode: ladder.mode,
      step: ladder.step === null ? null : Number(ladder.step),
      jupiterVolumeUsd: Number(ev.volumeUsd ?? 0) / 1e6,
      jupiterVolume24hUsd: Number(ev.volume24hr ?? 0) / 1e6,
      hashesComplete: false,
      droppedResolved: { below: ordered.slice(0, lo).map((x) => x.m.title), above: ordered.slice(hi).map((x) => x.m.title) },
      discoveryPrices: { rawSum: Number(rawSum.toFixed(4)), coverage: Number(coverage.toFixed(3)) },
      warnings,
      polymarketUrl: slug && ev.eventId.startsWith('POLY-') ? `https://polymarket.com/event/${slug}` : null,
      jupiterApiUrl: `https://lite-api.jup.ag/prediction/v1/events/${ev.eventId}`,
      discoveredAt: new Date(ctx.now).toISOString(),
    },
  };
}

/** Step 4: the source must say the brackets are mutually exclusive, and Jupiter must mirror every one of them. */
export function verifySource(ev: JupEvent, def: MarketDefinition, gamma: GammaEvent | null): Verdict {
  if (/_{2,}/.test(def.title)) return reject(ev, 'source', 'threshold-question', 'title has a "___" blank: an "above X" family, not brackets');
  if (!gamma) return reject(ev, 'source', 'source-unverified', 'Polymarket event not readable');
  if (gamma.negRisk !== true) return reject(ev, 'source', 'not-mutually-exclusive', 'Polymarket negRisk is false: brackets can resolve YES together');
  const onJupiter = new Set((ev.markets ?? []).map((m) => m.conditionId).filter(Boolean));
  const missing = gamma.markets.filter((m) => m.conditionId && !onJupiter.has(m.conditionId) && m.active !== false && m.archived !== true);
  if (missing.length) return reject(ev, 'source', 'jupiter-missing-brackets', missing.map((m) => m.groupItemTitle ?? m.conditionId).join(', '));
  return { ok: true, def };
}

/** Run the whole catalogue: list, filter, fetch, check, verify. Hashes are attached separately (attachHashes). */
export async function discoverCatalogue(opts: CatalogueOptions = {}): Promise<CatalogueResult> {
  const jupiter = opts.jupiter ?? new JupiterClient();
  const poly = opts.polymarket ?? new PolymarketClient();
  const now = opts.now ?? Date.now();
  const ctx: LadderCheckContext = {
    now,
    maxDays: opts.maxDays ?? 21,
    minLeadSec: opts.minLeadSec ?? 600,
    minBuckets: opts.minBuckets ?? 6,
    maxBuckets: opts.maxBuckets ?? 64,
  };
  const log = opts.log ?? (() => {});
  const rejected: Rejection[] = [];

  let listed: JupEvent[];
  if (opts.eventIds?.length) {
    listed = opts.eventIds.map((eventId) => ({ eventId, isActive: true, isLive: false, category: '', metadata: { title: eventId }, volumeUsd: '0' }) as JupEvent);
  } else {
    listed = await jupiter.listAllEvents({ onPage: (p, n) => p % 20 === 0 && log(`  listed ${n} events…`) });
  }
  log(`listed ${listed.length} events`);

  const nowSec = Math.floor(now / 1000);
  const inWindow = opts.eventIds?.length
    ? listed
    : listed.filter((e) => {
        const c = e.metadata?.closeTime ? Math.floor(Date.parse(e.metadata.closeTime) / 1000) : NaN;
        return Number.isFinite(c) && c - nowSec > ctx.minLeadSec && c - nowSec <= ctx.maxDays * 86400;
      });
  let skippedSportsGames = 0;
  const toFetch = inWindow.filter((e) => {
    const sports = e.category === 'sports' || e.category === 'esports';
    if (sports && !opts.includeSportsGames && SPORTS_GAME.test(e.metadata?.title ?? '')) {
      skippedSportsGames++;
      rejected.push({
        eventId: e.eventId,
        title: e.metadata.title,
        category: e.category,
        closeTime: e.metadata.closeTime ?? null,
        stage: 'shape',
        reason: 'sports-game-lines',
        detail: 'head-to-head game: moneyline, spreads and over/under lines are cumulative, not brackets (not fetched)',
      });
      return false;
    }
    return true;
  });
  log(`${inWindow.length} close within ${ctx.maxDays} days; fetching ${toFetch.length} (skipped ${skippedSportsGames} head-to-head sports games)`);

  let done = 0;
  const passed: { ev: JupEvent; def: MarketDefinition }[] = [];
  await mapLimit(toFetch, opts.concurrency ?? 6, async (e) => {
    let ev: JupEvent;
    try {
      ev = await jupiter.getEvent(e.eventId);
    } catch (err) {
      rejected.push({ eventId: e.eventId, title: e.metadata?.title ?? '', category: e.category, closeTime: e.metadata?.closeTime ?? null, stage: 'fetch', reason: 'fetch-failed', detail: (err as Error).message });
      return;
    }
    if (++done % 100 === 0) log(`  fetched ${done}/${toFetch.length}`);
    const v = checkLadder(ev, ctx);
    if (!v.ok) {
      rejected.push(v.rejection);
      return;
    }
    passed.push({ ev, def: v.def });
  });
  log(`${passed.length} ladders pass the label, status, window and price checks; verifying with Polymarket`);

  const markets: MarketDefinition[] = [];
  await mapLimit(passed, 4, async ({ ev, def }) => {
    let gamma: GammaEvent | null = null;
    if (ev.eventId.startsWith('POLY-')) {
      try {
        gamma = await poly.getEvent(ev.eventId);
      } catch (err) {
        log(`  gamma ${ev.eventId}: ${(err as Error).message}`);
      }
    }
    const v = verifySource(ev, def, gamma);
    if (!v.ok) rejected.push(v.rejection);
    else markets.push(v.def);
  });
  markets.sort((a, b) => b.jupiterVolumeUsd - a.jupiterVolumeUsd);

  const rejectedByReason: Record<string, number> = {};
  for (const r of rejected) rejectedByReason[r.reason] = (rejectedByReason[r.reason] ?? 0) + 1;
  return {
    generatedAt: new Date(now).toISOString(),
    windowDays: ctx.maxDays,
    markets,
    rejected: rejected.sort((a, b) => a.reason.localeCompare(b.reason) || a.eventId.localeCompare(b.eventId)),
    stats: { listed: listed.length, inWindow: inWindow.length, skippedSportsGames, fetched: toFetch.length, accepted: markets.length, rejectedByReason },
  };
}

export interface HashOptions {
  jupiter?: JupiterClient;
  /** wallet whose balance lets Jupiter build the order; it never signs anything here */
  owner: string;
  /** deposit mint the owner holds >= $5 of; tried in order */
  depositMints?: string[];
  /** marketId -> marketIdHash, reused across runs (hashes never change) */
  cache?: Map<string, string>;
  concurrency?: number;
  log?: (msg: string) => void;
}

export interface HashReport {
  owner: string;
  depositMint: string | null;
  built: number;
  fromCache: number;
  hashNotInTx: string[];
  failures: { marketId: string; error: string }[];
  /** set when the owner cannot build orders at all (unfunded) */
  fatal?: string;
}

/**
 * Fill marketIdHash and resultAccount for every open bucket, by asking Jupiter to build (never sign, never send) a $5
 * order for `owner`. Updates the definitions in place and sets hashesComplete.
 */
export async function attachHashes(defs: MarketDefinition[], opts: HashOptions): Promise<HashReport> {
  const jupiter = opts.jupiter ?? new JupiterClient();
  const cache = opts.cache ?? new Map<string, string>();
  const log = opts.log ?? (() => {});
  const mints = opts.depositMints ?? [USDC_MINT, JUPUSD_MINT];
  const report: HashReport = { owner: opts.owner, depositMint: null, built: 0, fromCache: 0, hashNotInTx: [], failures: [] };

  const need = defs.flatMap((d) => d.buckets.filter((b) => b.status === 'open' && !b.marketIdHash && !cache.has(b.marketId)).map((b) => b.marketId));
  // Find a deposit mint the owner can build with.
  let mint: string | null = null;
  if (need.length) {
    for (const m of mints) {
      try {
        const r = await jupiter.buildUnsignedOrder({ marketId: need[0]!, owner: opts.owner, depositMint: m });
        cache.set(r.marketId, r.marketIdHash);
        if (!r.hashInTransaction) report.hashNotInTx.push(r.marketId);
        report.built++;
        mint = m;
        break;
      } catch (e) {
        const msg = e instanceof HttpError ? `${e.code ?? e.status}: ${e.message}` : (e as Error).message;
        log(`  order build with ${m === USDC_MINT ? 'USDC' : m === JUPUSD_MINT ? 'JupUSD' : m}: ${msg}`);
      }
    }
    if (!mint) report.fatal = `Jupiter would not build an order for ${opts.owner} with any deposit mint (it needs >= $5 of USDC or JupUSD)`;
  }
  report.depositMint = mint;

  if (mint) {
    const rest = need.filter((id) => !cache.has(id));
    let n = 0;
    await mapLimit(rest, opts.concurrency ?? 6, async (marketId) => {
      try {
        const r = await jupiter.buildUnsignedOrder({ marketId, owner: opts.owner, depositMint: mint! });
        cache.set(marketId, r.marketIdHash);
        if (!r.hashInTransaction) report.hashNotInTx.push(marketId);
        report.built++;
      } catch (e) {
        report.failures.push({ marketId, error: e instanceof HttpError ? `${e.code ?? e.status}: ${e.message}` : (e as Error).message });
      }
      if (++n % 100 === 0) log(`  built ${n}/${rest.length} unsigned orders`);
    });
  }

  const needed = new Set(need);
  for (const d of defs) {
    for (const b of d.buckets) {
      const h = b.marketIdHash ?? cache.get(b.marketId) ?? null;
      if (h && !b.marketIdHash) {
        b.marketIdHash = h;
        const derived = deriveMarketResultAddress(h).toBase58();
        // A resolved bracket may already show Jupiter's own result address: it must be the one we derive.
        if (b.resultAccount && b.resultAccount !== derived) report.failures.push({ marketId: b.marketId, error: `Jupiter result ${b.resultAccount} != derived ${derived}` });
        b.resultAccount = derived;
        if (!needed.has(b.marketId)) report.fromCache++;
      }
    }
    d.hashesComplete = d.buckets.every((b) => b.status !== 'open' || (!!b.marketIdHash && !!b.resultAccount));
  }
  return report;
}

/**
 * A wallet from Jupiter's public trades feed holding >= $5 of USDC or JupUSD, used ONLY as the owner of unsigned order
 * builds (to read marketIdHash). Nothing is ever signed or sent for it.
 */
export async function findFundedOwnerFromTrades(jupiter: JupiterClient, connection: Connection, opts: { minUsd?: number; maxWallets?: number } = {}): Promise<{ owner: string; depositMint: string; balance: number } | null> {
  const minUsd = opts.minUsd ?? 5;
  const trades = await jupiter.getTrades();
  const owners = [...new Set(trades.map((t) => t.ownerPubkey))].slice(0, opts.maxWallets ?? 20);
  for (const owner of owners) {
    for (const mint of [USDC_MINT, JUPUSD_MINT]) {
      try {
        const r = await connection.getParsedTokenAccountsByOwner(new PublicKey(owner), { mint: new PublicKey(mint) });
        const bal = r.value.reduce((s, a) => s + Number(a.account.data.parsed?.info?.tokenAmount?.uiAmount ?? 0), 0);
        if (bal >= minUsd) return { owner, depositMint: mint, balance: bal };
      } catch {
        /* rate limited or bad key: try the next */
      }
    }
  }
  return null;
}
