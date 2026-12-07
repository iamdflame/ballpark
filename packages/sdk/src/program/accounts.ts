// Decoders for the program's accounts (layouts as in programs/ballpark/src/state.rs), plus the
// solvency arithmetic the program enforces, so clients and tests can check it from chain data.
import type { PublicKey } from '@solana/web3.js';
import { BorshReader, bytesEqual } from './codec.ts';
import { BPS, SELL_RESERVE_BPS, type FeeParams } from './constants.ts';
import { BALLPARK_IDL } from './idl/idl.ts';

function discriminator(name: string): Uint8Array {
  const acc = BALLPARK_IDL.accounts.find((a) => a.name === name);
  if (!acc) throw new Error(`IDL has no account ${name}`);
  return Uint8Array.from(acc.discriminator);
}

export const CONFIG_DISCRIMINATOR = discriminator('Config');
export const MARKET_DISCRIMINATOR = discriminator('Market');
export const POSITION_DISCRIMINATOR = discriminator('Position');

export interface ConfigAccount {
  admin: PublicKey;
  priceSigner: PublicKey;
  usdcMint: PublicKey;
  vault: PublicKey;
  paused: boolean;
  locked: bigint;
  marketCount: bigint;
  bump: number;
  vaultBump: number;
}

export interface MarketAccount {
  id: bigint;
  numBuckets: number;
  decimals: number;
  /** 0 open, 1 settled, 2 voided */
  status: number;
  /** 255 until settled */
  winner: number;
  paused: boolean;
  bump: number;
  closeTs: bigint;
  settleDeadline: bigint;
  createdTs: bigint;
  lastQuoteTs: bigint;
  cap: bigint;
  netPremium: bigint;
  costBasisOpen: bigint;
  owed: bigint;
  volume: bigint;
  trades: bigint;
  fees: FeeParams;
  title: string;
  unit: string;
  sourceEvent: string;
  lower: bigint[];
  resultAccounts: PublicKey[];
  liab: bigint[];
}

export interface PositionAccount {
  owner: PublicKey;
  market: PublicKey;
  lo: number;
  hi: number;
  shares: bigint;
  costBasis: bigint;
  bump: number;
}

function reader(data: Uint8Array, disc: Uint8Array, name: string): BorshReader {
  if (data.length < 8 || !bytesEqual(data.subarray(0, 8), disc)) throw new Error(`not a ${name} account (discriminator mismatch)`);
  return new BorshReader(data, 8);
}

export function decodeFeeParams(r: BorshReader): FeeParams {
  return {
    baseFeeBps: r.u16(),
    narrowFeeBps: r.u16(),
    impactBpsPerK: r.u16(),
    minPricePpm: r.u32(),
    minTradeShares: r.u64(),
    maxTradeShares: r.u64(),
    quoteMaxAgeSecs: r.u32(),
  };
}

export function decodeConfig(data: Uint8Array): ConfigAccount {
  const r = reader(data, CONFIG_DISCRIMINATOR, 'Config');
  return {
    admin: r.pubkey(),
    priceSigner: r.pubkey(),
    usdcMint: r.pubkey(),
    vault: r.pubkey(),
    paused: r.bool(),
    locked: r.u64(),
    marketCount: r.u64(),
    bump: r.u8(),
    vaultBump: r.u8(),
  };
}

export function decodeMarket(data: Uint8Array): MarketAccount {
  const r = reader(data, MARKET_DISCRIMINATOR, 'Market');
  return {
    id: r.u64(),
    numBuckets: r.u8(),
    decimals: r.u8(),
    status: r.u8(),
    winner: r.u8(),
    paused: r.bool(),
    bump: r.u8(),
    closeTs: r.i64(),
    settleDeadline: r.i64(),
    createdTs: r.i64(),
    lastQuoteTs: r.i64(),
    cap: r.u64(),
    netPremium: r.i64(),
    costBasisOpen: r.u64(),
    owed: r.u64(),
    volume: r.u64(),
    trades: r.u64(),
    fees: decodeFeeParams(r),
    title: r.string(),
    unit: r.string(),
    sourceEvent: r.string(),
    lower: r.vec((x) => x.i64()),
    resultAccounts: r.vec((x) => x.pubkey()),
    liab: r.vec((x) => x.u64()),
  };
}

export function decodePosition(data: Uint8Array): PositionAccount {
  const r = reader(data, POSITION_DISCRIMINATOR, 'Position');
  return {
    owner: r.pubkey(),
    market: r.pubkey(),
    lo: r.u8(),
    hi: r.u8(),
    shares: r.u64(),
    costBasis: r.u64(),
    bump: r.u8(),
  };
}

/** Amount (base units) of a classic SPL token account: bytes 64..72. */
export function decodeTokenAmount(data: Uint8Array): bigint {
  if (data.length < 72) throw new Error('not a token account');
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(64, true);
}

export function isMarketComplete(m: MarketAccount): boolean {
  return m.lower.length === m.numBuckets && m.resultAccounts.length === m.numBuckets;
}

export interface MarketSolvency {
  maxLiab: bigint;
  /** max(max liab, cost_basis_open): the most the market could owe (winner payout or full refund). */
  worstCase: bigint;
  /** cap + net_premium: what backs the market while it is open. */
  backing: bigint;
  /** backing - worstCase: room left for new liability, and what sells may pay out. */
  headroom: bigint;
  /** cap * SELL_RESERVE_BPS / 10_000 (rounded down): backing a buy may not use. */
  sellReserve: bigint;
  /** headroom - sellReserve: room a buy may use (negative when sells have eaten into the reserve). */
  buyHeadroom: bigint;
  ok: boolean;
  /** What config.locked holds for this market: backing while open, owed after settle/void. */
  lockedContribution: bigint;
}

/**
 * The invariant the program checks after every sell: max(max liab, cost_basis_open) <= cap + net_premium.
 * After every buy it also keeps the sell reserve free: worstCase + sellReserve <= backing (buyHeadroom >= 0).
 */
export function marketSolvency(m: MarketAccount): MarketSolvency {
  const maxLiab = m.liab.reduce((a, b) => (b > a ? b : a), 0n);
  const worstCase = maxLiab > m.costBasisOpen ? maxLiab : m.costBasisOpen;
  const backing = m.cap + m.netPremium;
  const sellReserve = (m.cap * SELL_RESERVE_BPS) / BPS;
  return {
    maxLiab,
    worstCase,
    backing,
    headroom: backing - worstCase,
    sellReserve,
    buyHeadroom: backing - worstCase - sellReserve,
    ok: worstCase <= backing,
    lockedContribution: m.status === 0 ? backing : m.owed,
  };
}

/** Vault funds the admin may withdraw or commit to a new market's cap. */
export function freeFunds(config: ConfigAccount, vaultAmount: bigint): bigint {
  return vaultAmount - config.locked;
}
