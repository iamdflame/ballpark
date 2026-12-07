// Decoders for the program's Anchor events (emitted as "Program data: <base64>" log lines), so the
// app can show real trades, volume and results from chain data.
import type { PublicKey } from '@solana/web3.js';
import { BorshReader, bytesEqual } from './codec.ts';
import { BALLPARK_IDL } from './idl/idl.ts';

export interface TradeEvent {
  market: PublicKey;
  owner: PublicKey;
  lo: number;
  hi: number;
  shares: bigint;
  /** USDC base units paid (Bought) or received (Sold). */
  amount: bigint;
  pricePpm: bigint;
  quoteTs: bigint;
  ts: bigint;
}

export type BallparkEvent =
  | { name: 'MarketCreated'; data: { market: PublicKey; id: bigint; numBuckets: number; bucketsSet: number; cap: bigint; closeTs: bigint; settleDeadline: bigint; ts: bigint } }
  | { name: 'BucketsAdded'; data: { market: PublicKey; start: number; count: number; complete: boolean; ts: bigint } }
  | { name: 'Bought'; data: TradeEvent }
  | { name: 'Sold'; data: TradeEvent }
  | { name: 'Settled'; data: { market: PublicKey; winner: number; result: PublicKey; owed: bigint; ts: bigint } }
  | { name: 'Voided'; data: { market: PublicKey; reason: number; owed: bigint; ts: bigint } }
  | { name: 'Redeemed'; data: { market: PublicKey; owner: PublicKey; lo: number; hi: number; shares: bigint; amount: bigint; ts: bigint } }
  | { name: 'PoolDeposit'; data: { amount: bigint; vaultBalance: bigint; locked: bigint; ts: bigint } }
  | { name: 'PoolWithdraw'; data: { amount: bigint; vaultBalance: bigint; locked: bigint; ts: bigint } }
  | { name: 'MarketToppedUp'; data: { market: PublicKey; amount: bigint; cap: bigint; locked: bigint; ts: bigint } }
  | { name: 'MarketClosed'; data: { market: PublicKey; id: bigint; rent: bigint; ts: bigint } };

type EventName = BallparkEvent['name'];

const trade = (r: BorshReader): TradeEvent => ({
  market: r.pubkey(),
  owner: r.pubkey(),
  lo: r.u8(),
  hi: r.u8(),
  shares: r.u64(),
  amount: r.u64(),
  pricePpm: r.u64(),
  quoteTs: r.i64(),
  ts: r.i64(),
});

const pool = (r: BorshReader) => ({ amount: r.u64(), vaultBalance: r.u64(), locked: r.u64(), ts: r.i64() });

const DECODERS: Record<EventName, (r: BorshReader) => BallparkEvent['data']> = {
  MarketCreated: (r) => ({
    market: r.pubkey(),
    id: r.u64(),
    numBuckets: r.u8(),
    bucketsSet: r.u8(),
    cap: r.u64(),
    closeTs: r.i64(),
    settleDeadline: r.i64(),
    ts: r.i64(),
  }),
  BucketsAdded: (r) => ({ market: r.pubkey(), start: r.u8(), count: r.u8(), complete: r.bool(), ts: r.i64() }),
  Bought: trade,
  Sold: trade,
  Settled: (r) => ({ market: r.pubkey(), winner: r.u8(), result: r.pubkey(), owed: r.u64(), ts: r.i64() }),
  Voided: (r) => ({ market: r.pubkey(), reason: r.u8(), owed: r.u64(), ts: r.i64() }),
  Redeemed: (r) => ({ market: r.pubkey(), owner: r.pubkey(), lo: r.u8(), hi: r.u8(), shares: r.u64(), amount: r.u64(), ts: r.i64() }),
  PoolDeposit: pool,
  PoolWithdraw: pool,
  MarketToppedUp: (r) => ({ market: r.pubkey(), amount: r.u64(), cap: r.u64(), locked: r.u64(), ts: r.i64() }),
  MarketClosed: (r) => ({ market: r.pubkey(), id: r.u64(), rent: r.u64(), ts: r.i64() }),
};

const EVENT_DISCRIMINATORS = (BALLPARK_IDL.events as unknown as readonly { name: EventName; discriminator: readonly number[] }[]).map((e) => ({
  name: e.name,
  disc: Uint8Array.from(e.discriminator),
}));

/** Decodes one event payload (8-byte discriminator + borsh fields); null if it is not a Ballpark event. */
export function decodeEvent(data: Uint8Array): BallparkEvent | null {
  if (data.length < 8) return null;
  const head = data.subarray(0, 8);
  const def = EVENT_DISCRIMINATORS.find((e) => bytesEqual(head, e.disc));
  if (!def) return null;
  return { name: def.name, data: DECODERS[def.name](new BorshReader(data, 8)) } as BallparkEvent;
}

/** Every Ballpark event in a transaction's logs, in order. */
export function parseEventsFromLogs(logs: readonly string[]): BallparkEvent[] {
  const out: BallparkEvent[] = [];
  for (const line of logs) {
    if (!line.startsWith('Program data: ')) continue;
    const ev = decodeEvent(Buffer.from(line.slice('Program data: '.length), 'base64'));
    if (ev) out.push(ev);
  }
  return out;
}
