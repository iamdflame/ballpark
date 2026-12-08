// The trades reader against what the built program really writes (test/fixtures/program-logs.json).
import { readFileSync } from 'node:fs';
import { previewBuy, previewSell, DEFAULT_FEES } from '@ballpark/sdk/program/index';
import { describe, expect, it } from 'vitest';
import { MAX_TRADES, type RawTransaction, type SignatureInfo, type TradeReads, curveIn, linesOf, readActivity, readTransaction } from '../src/server/trades.ts';

interface Recorded {
  name: string;
  signature: string;
  blockTime: number;
  logs: string[];
  transaction: string;
}
const recorded = JSON.parse(readFileSync(new URL('./fixtures/program-logs.json', import.meta.url), 'utf8')) as { market: string; closeTs: number; transactions: Recorded[] };
const { market, closeTs } = recorded;
const PROGRAM = '6zzBQ6pizm1kEPXsvHUFALbLNAFQWnGRPfufCAgbbcQ3';
const tx = (name: string): Recorded => recorded.transactions.find((t) => t.name === name)!;
const raw = (t: Recorded): RawTransaction => ({ logs: t.logs, err: null, wire: t.transaction });

/** A chain that holds the recorded transactions, newest first as Solana lists them, and counts what is opened. */
function chainOf(txs: Recorded[]): TradeReads & { opened: string[] } {
  const opened: string[] = [];
  return {
    opened,
    signatures: async (): Promise<SignatureInfo[]> => txs.toReversed().map((t) => ({ signature: t.signature, err: null, blockTime: t.blockTime })),
    transactions: async (sigs) => {
      opened.push(...sigs);
      return sigs.map((s) => raw(txs.find((t) => t.signature === s)!));
    },
  };
}

describe('one transaction', () => {
  it('reads a buy and a sale exactly as the program priced them', () => {
    const buy = readTransaction('buy-sig', raw(tx('buy')), market, PROGRAM);
    const [b] = buy.trades;
    expect(b).toMatchObject({ tx: 'buy-sig', side: 'buy', lo: 1, hi: 3, shares: '10000000', at: tx('buy').blockTime * 1000 });
    const before = [50_000, 200_000, 400_000, 250_000, 80_000, 20_000];
    expect(BigInt(b!.amount)).toBe(previewBuy(DEFAULT_FEES, before, 1, 3, 10_000_000n).amount);
    const [s] = readTransaction('sell-sig', raw(tx('sell')), market, PROGRAM).trades;
    expect(s).toMatchObject({ side: 'sell', shares: '4000000' });
    expect(BigInt(s!.amount)).toBe(previewSell(DEFAULT_FEES, before, 1, 3, 4_000_000n).amount);
    expect(buy.curve).toEqual({ probs: before, at: tx('buy').blockTime * 1000, tx: 'buy-sig' });
  });
  it('reads a settlement: the winning bracket and the Jupiter account that named it', () => {
    const { end, trades } = readTransaction('settle-sig', raw(tx('settle')), market, PROGRAM);
    expect(end).toMatchObject({ how: 'settled', winner: 2, tx: 'settle-sig', at: tx('settle').blockTime * 1000 });
    expect(end!.result).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    expect(trades).toEqual([]);
  });
  it('is not a trade to collect', () => {
    expect(readTransaction('x', raw(tx('redeem')), market, PROGRAM)).toEqual({ trades: [], end: null, curve: null });
  });
  it('counts nothing from a transaction that failed, or for another market', () => {
    expect(readTransaction('x', { ...raw(tx('buy')), err: { InstructionError: [2, { Custom: 6010 }] } }, market, PROGRAM).trades).toEqual([]);
    expect(readTransaction('x', raw(tx('buy')), 'So11111111111111111111111111111111111111112', PROGRAM).trades).toEqual([]);
    expect(curveIn(tx('buy').transaction, 'So11111111111111111111111111111111111111112')).toBeNull();
  });
  it('ignores a line another program printed to look like one of our events', () => {
    const line = tx('buy').logs.find((l) => l.startsWith('Program data: '))!;
    const impostor = 'Fake1111111111111111111111111111111111111111';
    const logs = [`Program ${impostor} invoke [1]`, line, `Program ${impostor} success`];
    expect(linesOf(logs, PROGRAM)).toEqual([]);
    expect(readTransaction('x', { logs, err: null, wire: '' }, market, PROGRAM).trades).toEqual([]);
    // and inside a call our program makes to another one
    const nested = [`Program ${PROGRAM} invoke [1]`, `Program ${impostor} invoke [2]`, line, `Program ${impostor} success`, 'Program log: ours', `Program ${PROGRAM} success`];
    expect(linesOf(nested, PROGRAM)).toEqual(['Program log: ours']);
  });
});

describe('a market', () => {
  it('lists its trades newest first, with how it ended and the last signed curve', async () => {
    const a = await readActivity(market, closeTs, chainOf(recorded.transactions), new Map(), { programId: PROGRAM, now: () => 5 });
    expect(a.trades.map((t) => [t.side, t.lo, t.hi])).toEqual([['buy', 0, 0], ['sell', 1, 3], ['buy', 1, 3]]);
    expect(a.end).toMatchObject({ how: 'settled', winner: 2, tx: tx('settle').signature });
    expect(a.curve).toEqual({ probs: [40_000, 180_000, 420_000, 260_000, 80_000, 20_000], at: tx('buy-loser').blockTime * 1000, tx: tx('buy-loser').signature });
    expect(a).toMatchObject({ market, readAt: 5 });
  });
  it('opens a transaction once: what it did never changes', async () => {
    const chain = chainOf(recorded.transactions);
    const cache = new Map();
    await readActivity(market, closeTs, chain, cache, { programId: PROGRAM });
    const first = chain.opened.length;
    await readActivity(market, closeTs, chain, cache, { programId: PROGRAM });
    expect(chain.opened.length).toBe(first);
    expect(new Set(chain.opened).size).toBe(first);
  });
  it('finds the settlement behind hundreds of collected winnings, and stops at 25 trades', async () => {
    const many = [
      ...Array.from({ length: 80 }, (_, i) => ({ ...tx('buy'), signature: `buy-${i}`, blockTime: closeTs - 1_000 + i })),
      tx('settle'),
      ...Array.from({ length: 400 }, (_, i) => ({ ...tx('redeem'), signature: `redeem-${i}`, blockTime: tx('settle').blockTime + 1 + i })),
    ];
    const chain = chainOf(many);
    const a = await readActivity(market, closeTs, chain, new Map(), { programId: PROGRAM });
    expect(a.trades).toHaveLength(MAX_TRADES);
    expect(a.trades[0]!.tx).toBe('buy-79');
    expect(a.end?.tx).toBe(tx('settle').signature);
    expect(chain.opened.length).toBeLessThanOrEqual(40);
  });
  it('has no trades and no end before anything happened', async () => {
    expect(await readActivity(market, closeTs, chainOf([]), new Map(), { programId: PROGRAM, now: () => 1 })).toEqual({ market, readAt: 1, trades: [], end: null, curve: null });
  });
});
