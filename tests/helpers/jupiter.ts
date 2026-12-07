// Jupiter Prediction result accounts for the tests: the two real mainnet accounts of event
// POLY-831375 (fetched with getAccountInfo and set in the runtime with their real owner), and
// crafted ones for outcomes mainnet does not give us (Refund/Split, not final, bad data).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { PublicKey } from '@solana/web3.js';
import { JUPITER_PREDICTION_PROGRAM_ID, MARKET_RESULT_DISCRIMINATOR, OUTCOME_YES, jupiterResultPda } from '../../packages/sdk/src/program/index.ts';
import { REPO_ROOT, type AccountData } from './runtime.ts';

export const MAINNET_RPC = process.env.MAINNET_RPC_URL ?? 'https://api.mainnet-beta.solana.com';
/** 240-259 of "Elon Musk # tweets August 14 - August 21, 2026?": outcome YES. */
export const JUP_YES_240_259 = new PublicKey('GmM6ontD2wET7i5BehRbEHpDVoZBX7i78haN9nV84yt5');
/** 280-299 of the same event: outcome NO. */
export const JUP_NO_280_299 = new PublicKey('2vJuEW8SH4wuo3PJAQtoUfQZcyL3XhmDMHXmbyPPoLfs');

const FIXTURES = join(REPO_ROOT, 'tests', 'fixtures');

export interface LoadedAccount extends AccountData {
  address: PublicKey;
  source: 'mainnet' | 'cache';
}

/**
 * getAccountInfo on mainnet; the answer is cached under tests/fixtures/jupiter/ so the suite
 * also runs offline (it says which source it used).
 */
export async function loadMainnetAccount(address: PublicKey): Promise<LoadedAccount> {
  const cache = join(FIXTURES, 'jupiter', `${address.toBase58()}.json`);
  try {
    const res = await fetch(MAINNET_RPC, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getAccountInfo', params: [address.toBase58(), { encoding: 'base64', commitment: 'finalized' }] }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json()) as { result?: { value: { data: [string, string]; owner: string; lamports: number } | null } };
    const v = body.result?.value;
    if (!v) throw new Error(`no account ${address.toBase58()} on mainnet`);
    mkdirSync(join(FIXTURES, 'jupiter'), { recursive: true });
    writeFileSync(
      cache,
      JSON.stringify({ pubkey: address.toBase58(), owner: v.owner, lamports: v.lamports, data_base64: v.data[0], fetched_from: MAINNET_RPC, fetched_at: new Date().toISOString() }, null, 2) + '\n',
    );
    return { address, data: Buffer.from(v.data[0], 'base64'), owner: new PublicKey(v.owner), lamports: BigInt(v.lamports), executable: false, source: 'mainnet' };
  } catch (e) {
    if (!existsSync(cache)) throw new Error(`cannot fetch ${address.toBase58()} from mainnet (${(e as Error).message}) and no cache`);
    const c = JSON.parse(readFileSync(cache, 'utf8')) as { owner: string; lamports: number; data_base64: string };
    return { address, data: Buffer.from(c.data_base64, 'base64'), owner: new PublicKey(c.owner), lamports: BigInt(c.lamports), executable: false, source: 'cache' };
  }
}

/** A MarketResult laid out exactly like Jupiter's (95 bytes for a 32-char id, zero padded). */
export function encodeMarketResult(r: { marketIdHash: string; outcome: number; settlementTime: bigint; claimsEnabled: boolean; createdAt: bigint; bump: number }): Uint8Array {
  const id = new TextEncoder().encode(r.marketIdHash);
  const out = new Uint8Array(Math.max(95, 8 + 4 + id.length + 19));
  const dv = new DataView(out.buffer);
  out.set(MARKET_RESULT_DISCRIMINATOR, 0);
  dv.setUint32(8, id.length, true);
  out.set(id, 12);
  let o = 12 + id.length;
  out[o] = r.outcome;
  dv.setBigInt64(o + 1, r.settlementTime, true);
  out[o + 9] = r.claimsEnabled ? 1 : 0;
  dv.setBigInt64(o + 10, r.createdAt, true);
  out[o + 18] = r.bump;
  o += 19;
  return out;
}

/** The real YES account's settlement_time and created_at (2026-08-21; Jupiter settles one second after creating). */
export const REAL_SETTLEMENT_TIME = 1_787_335_535n;
export const REAL_CREATED_AT = 1_787_335_534n;

/**
 * A Jupiter-owned result account at its real PDA, as only a test runtime can create it. Times default to the real
 * account's; createdAt defaults to one second before settlementTime, as Jupiter writes them.
 */
export function craftResult(
  marketIdHash: string,
  outcome: number,
  opts: { settlementTime?: bigint; claimsEnabled?: boolean; createdAt?: bigint } = {},
): { address: PublicKey; account: AccountData } {
  const [address, bump] = PublicKey.findProgramAddressSync([Buffer.from('market_result'), Buffer.from(marketIdHash)], JUPITER_PREDICTION_PROGRAM_ID);
  const settlementTime = opts.settlementTime ?? REAL_SETTLEMENT_TIME;
  const data = encodeMarketResult({
    marketIdHash,
    outcome,
    settlementTime,
    claimsEnabled: opts.claimsEnabled ?? true,
    createdAt: opts.createdAt ?? settlementTime - 1n,
    bump,
  });
  return { address, account: { data, owner: JUPITER_PREDICTION_PROGRAM_ID, lamports: 1_552_080n, executable: false } };
}

/** Byte offset of created_at in a MarketResult (after discriminator, id string, outcome, settlement_time, claims_enabled). */
function createdAtOffset(data: Uint8Array): number {
  const idLen = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(8, true);
  return 12 + idLen + 1 + 8 + 1;
}

export function resultCreatedAt(data: Uint8Array): bigint {
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigInt64(createdAtOffset(data), true);
}

/**
 * A copy of a real result account with only created_at changed. A market created today cannot settle from a result
 * written in August (the program refuses results older than the market), so the validator suite loads the real YES
 * account with created_at moved forward; owner, address, market id, outcome, settlement time and bump stay mainnet's.
 */
export function withCreatedAt(data: Uint8Array, createdAt: bigint): Uint8Array {
  const out = Uint8Array.from(data);
  new DataView(out.buffer).setBigInt64(createdAtOffset(out), createdAt, true);
  return out;
}

/** True when two result accounts are byte-identical except for created_at. */
export function sameExceptCreatedAt(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  const o = createdAtOffset(a);
  return a.every((x, i) => (i >= o && i < o + 8) || x === b[i]);
}

/**
 * The stale YES the T9 suite maps to POLY-831375's last bucket ("500+", whose address is a synthetic PDA): a final YES
 * created 30 days before `nowSec`, so before any market the suite creates (the reviewer's run E).
 */
export function staleYesFor500Plus(nowSec: bigint): { address: PublicKey; account: AccountData; createdAt: bigint } {
  const last = poly831375().buckets.at(-1)!;
  const createdAt = nowSec - 30n * 86_400n;
  const r = craftResult(syntheticMarketIdHash(last.marketId), OUTCOME_YES, { createdAt, settlementTime: createdAt + 1n });
  if (!r.address.equals(last.resultAccount)) throw new Error('500+ result address mismatch');
  return { ...r, createdAt };
}

/** A deterministic 32-hex-char stand-in for a Jupiter marketIdHash we do not know. */
export function syntheticMarketIdHash(label: string): string {
  return createHash('sha256').update(`ballpark-test:${label}`).digest('hex').slice(0, 32);
}

export interface LadderBucket {
  label: string;
  lower: number;
  marketId: string;
  result: string;
  resultAccount: PublicKey;
  /** true when the address is Jupiter's real marketResultPubkey; false for a synthetic stand-in. */
  real: boolean;
}

/** The 26 buckets of POLY-831375, with Jupiter's real result address where it published one. */
export function poly831375(): { title: string; eventId: string; buckets: LadderBucket[] } {
  const f = JSON.parse(readFileSync(join(FIXTURES, 'poly-831375.json'), 'utf8')) as {
    title: string;
    eventId: string;
    buckets: { label: string; lower: number; marketId: string; result: string; marketResultPubkey: string | null }[];
  };
  return {
    title: f.title,
    eventId: f.eventId,
    buckets: f.buckets.map((b) => ({
      label: b.label,
      lower: b.lower,
      marketId: b.marketId,
      result: b.result,
      resultAccount: b.marketResultPubkey ? new PublicKey(b.marketResultPubkey) : jupiterResultPda(syntheticMarketIdHash(b.marketId)),
      real: b.marketResultPubkey !== null,
    })),
  };
}
