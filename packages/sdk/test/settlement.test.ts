import { Keypair, PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { JUPITER_PREDICTION_PROGRAM_ID } from '../src/jupiter.ts';
import { SPLIT_VOID_DELAY_SECS } from '../src/program/constants.ts';
import { planSettlement, type ResultRead, type SettlementMarket } from '../src/settlement.ts';

// Real MarketResult accounts read from mainnet on 2026-12-07 (POLY-831375, Elon tweets Aug 2026):
// YES at GmM6ont… (240-259, settlement_time 2026-08-21, claims enabled) and NO at 2vJuEW8….
const YES = { address: new PublicKey('GmM6ontD2wET7i5BehRbEHpDVoZBX7i78haN9nV84yt5'), data: Buffer.from('5HTA6n02RY4gAAAANjZiZWFiMzM1MDE3NjMxMmU5YjEzNjM2N2RhNmZiZjABb5OIagAAAAABbpOIagAAAAD/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', 'base64') };
const NO = { address: new PublicKey('2vJuEW8SH4wuo3PJAQtoUfQZcyL3XhmDMHXmbyPPoLfs'), data: Buffer.from('5HTA6n02RY4gAAAANWJhYTQ4MjExMmRjMjJmZTBlNzU3Y2RhZGZiNmM1MjEAbZOIagAAAAABbJOIagAAAAD/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', 'base64') };
const SETTLEMENT_TIME = Number(Buffer.from(YES.data).readBigInt64LE(8 + 4 + 32 + 1));
const jup = (data: Buffer): ResultRead => ({ owner: JUPITER_PREDICTION_PROGRAM_ID, data });
const absent: ResultRead = { owner: null, data: null };
const other = Keypair.generate().publicKey;

const market = (over: Partial<SettlementMarket> = {}): SettlementMarket => ({
  status: 0,
  numBuckets: 3,
  closeTs: BigInt(SETTLEMENT_TIME - 86_400),
  settleDeadline: BigInt(SETTLEMENT_TIME + 14 * 86_400),
  resultAccounts: [NO.address, YES.address, other],
  ...over,
});
const after = SETTLEMENT_TIME + 60;

describe('planSettlement (mirrors settle / void_expired)', () => {
  it('a final YES settles that bucket', () => {
    const p = planSettlement(market(), [jup(NO.data), jup(YES.data), absent], after);
    expect(p).toMatchObject({ action: 'settle', bucket: 1, outcome: 'yes' });
    if (p.action === 'settle') expect(p.result.equals(YES.address)).toBe(true);
    expect(p.buckets.map((b) => b.state)).toEqual(['no', 'yes', 'absent']);
  });
  it('nothing before close_ts, or once settled or voided, or before all buckets are added', () => {
    expect(planSettlement(market({ closeTs: BigInt(after + 1) }), [jup(NO.data), jup(YES.data), absent], after).action).toBe('none');
    expect(planSettlement(market({ status: 1 }), [], after)).toMatchObject({ action: 'none', reason: 'already settled' });
    expect(planSettlement(market({ status: 2 }), [], after)).toMatchObject({ action: 'none', reason: 'already voided' });
    expect(planSettlement(market({ numBuckets: 4 }), [], after)).toMatchObject({ action: 'none', reason: expect.stringMatching(/not all added/) });
  });
  it('YES before its settlement_time is pending, not final', () => {
    const p = planSettlement(market({ closeTs: BigInt(SETTLEMENT_TIME - 7 * 86_400) }), [jup(NO.data), jup(YES.data), absent], SETTLEMENT_TIME - 1);
    expect(p.action).toBe('none');
    expect(p.buckets[1]!.state).toBe('pending');
  });
  it('a result account not owned by Jupiter, or read at the wrong address, is never used', () => {
    expect(planSettlement(market(), [jup(NO.data), { owner: other, data: YES.data }, absent], after).buckets[1]!.state).toBe('invalid');
    // the YES data placed at bucket 2, whose recorded address is not the PDA of the stored market_id
    const p = planSettlement(market(), [jup(NO.data), absent, jup(YES.data)], after);
    expect(p.action).toBe('none');
    expect(p.buckets[2]).toMatchObject({ state: 'invalid' });
  });
  it('past the settlement deadline with no final YES: void_expired; a final YES still settles', () => {
    const late = SETTLEMENT_TIME + 15 * 86_400;
    expect(planSettlement(market(), [jup(NO.data), absent, absent], late).action).toBe('void_expired');
    expect(planSettlement(market(), [jup(NO.data), jup(YES.data), absent], late).action).toBe('settle');
  });
  it('two final YES results are an alert, not a settlement', () => {
    const p = planSettlement(market({ resultAccounts: [YES.address, YES.address, other] }), [jup(YES.data), jup(YES.data), absent], after);
    expect(p.action).toBe('alert');
  });
  it('Split or Refund voids through settle, but only 72 h after its settlement time', () => {
    const split = Buffer.from(YES.data);
    split[8 + 4 + 32] = 2;
    const final = SETTLEMENT_TIME + SPLIT_VOID_DELAY_SECS;
    const early = planSettlement(market(), [jup(NO.data), jup(split), absent], final - 1);
    expect(early.action).toBe('none');
    expect(early.buckets[1]).toMatchObject({ state: 'pending', detail: expect.stringMatching(/^split: voids from/) });
    expect(planSettlement(market(), [jup(NO.data), jup(split), absent], final)).toMatchObject({ action: 'settle', bucket: 1, outcome: 'split' });
  });
  it('inside the 72 h a YES on another bucket settles; once both are final, nothing is sent', () => {
    const refund = Buffer.from(YES.data);
    refund[8 + 4 + 32] = 3;
    const both = market({ resultAccounts: [YES.address, YES.address, other] });
    expect(planSettlement(both, [jup(refund), jup(YES.data), absent], after)).toMatchObject({ action: 'settle', bucket: 1, outcome: 'yes' });
    expect(planSettlement(both, [jup(refund), jup(YES.data), absent], SETTLEMENT_TIME + SPLIT_VOID_DELAY_SECS).action).toBe('alert');
  });
  it('a result created before the market is never used (the program refuses it)', () => {
    const created = BigInt(SETTLEMENT_TIME); // the real YES was created one second before its settlement time
    const p = planSettlement(market({ createdTs: created }), [jup(NO.data), jup(YES.data), absent], after);
    expect(p.action).toBe('none');
    expect(p.buckets[1]).toMatchObject({ state: 'invalid', detail: expect.stringMatching(/before the market/) });
    expect(planSettlement(market({ createdTs: created - 1n }), [jup(NO.data), jup(YES.data), absent], after)).toMatchObject({ action: 'settle', bucket: 1 });
  });
});
