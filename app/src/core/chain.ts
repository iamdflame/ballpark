// Reads of Ballpark's on-chain state for the app: the config (price signer, pause), markets, a wallet's positions
// and balances, and how much more of a range the pool can sell right now.
import {
  type ConfigAccount,
  type MarketAccount,
  type PositionAccount,
  SELL_RESERVE_BPS,
  associatedTokenAddress,
  configPda,
  decodeConfig,
  decodeMarket,
  decodePosition,
  decodeTokenAmount,
  positionPda,
} from '@ballpark/sdk/program/index';
import { type Connection, PublicKey } from '@solana/web3.js';

/** Position account size: discriminator 8 + owner 32 + market 32 + lo 1 + hi 1 + shares 8 + cost_basis 8 + bump 1. */
export const POSITION_SIZE = 91;
/** Byte offset of Position.owner and Position.market (after the discriminator). */
export const POSITION_OWNER_OFFSET = 8;
export const POSITION_MARKET_OFFSET = 40;

export async function fetchConfig(conn: Connection, programId: PublicKey): Promise<ConfigAccount | null> {
  const info = await conn.getAccountInfo(configPda(programId), 'confirmed');
  return info ? decodeConfig(info.data) : null;
}

export async function fetchMarket(conn: Connection, market: PublicKey): Promise<MarketAccount | null> {
  const info = await conn.getAccountInfo(market, 'confirmed');
  return info ? decodeMarket(info.data) : null;
}

export async function fetchMarkets(conn: Connection, markets: readonly PublicKey[]): Promise<(MarketAccount | null)[]> {
  const out: (MarketAccount | null)[] = [];
  for (let i = 0; i < markets.length; i += 100) {
    const infos = await conn.getMultipleAccountsInfo(markets.slice(i, i + 100) as PublicKey[], 'confirmed');
    for (const info of infos) out.push(info ? decodeMarket(info.data) : null);
  }
  return out;
}

export interface OwnedPosition {
  address: PublicKey;
  account: PositionAccount;
  /** What its account holds in SOL: the deposit that comes back to the owner when the position closes. */
  lamports: number;
}

/** Every open position a wallet holds in this program (positions close when sold out or redeemed). */
export async function fetchPositions(conn: Connection, owner: PublicKey, programId: PublicKey, market?: PublicKey): Promise<OwnedPosition[]> {
  const filters: ({ dataSize: number } | { memcmp: { offset: number; bytes: string } })[] = [
    { dataSize: POSITION_SIZE },
    { memcmp: { offset: POSITION_OWNER_OFFSET, bytes: owner.toBase58() } },
  ];
  if (market) filters.push({ memcmp: { offset: POSITION_MARKET_OFFSET, bytes: market.toBase58() } });
  const accounts = await conn.getProgramAccounts(programId, { commitment: 'confirmed', filters });
  return accounts.map((a) => ({ address: a.pubkey, account: decodePosition(a.account.data), lamports: a.account.lamports }));
}

/** Shares a wallet holds in one range (0 when the position account does not exist). */
export async function fetchPositionShares(conn: Connection, programId: PublicKey, market: PublicKey, owner: PublicKey, lo: number, hi: number): Promise<bigint> {
  const info = await conn.getAccountInfo(positionPda(market, owner, lo, hi, programId), 'confirmed');
  return info ? decodePosition(info.data).shares : 0n;
}

export interface Balances {
  lamports: bigint;
  usdc: bigint;
  usdcAccount: PublicKey;
  usdcAccountExists: boolean;
}

export async function fetchBalances(conn: Connection, owner: PublicKey, usdcMint: PublicKey): Promise<Balances> {
  const usdcAccount = associatedTokenAddress(owner, usdcMint);
  const [solInfo, tokenInfo] = await conn.getMultipleAccountsInfo([owner, usdcAccount], 'confirmed');
  return {
    lamports: BigInt(solInfo?.lamports ?? 0),
    usdc: tokenInfo ? decodeTokenAmount(tokenInfo.data) : 0n,
    usdcAccount,
    usdcAccountExists: !!tokenInfo,
  };
}

/**
 * The most shares of lo..=hi the pool can sell at `pricePpm` before its solvency check refuses. After buying s shares
 * at price p, each bucket i in the range owes liab_i + s and the backing grows by s·p, and a buy must leave the sell
 * reserve (cap × SELL_RESERVE_BPS / 10,000) unused so other holders can still sell. So for every i in the range
 *   liab_i + s + reserve <= backing + s·p   =>   s <= (backing - reserve - liab_i) / (1 - p).
 * Buckets outside the range only gain backing; the rare case where sells have already eaten into the reserve on one
 * of them is left to the simulation, which names it (CapExceeded, shown as the pool being full).
 */
export function rangeCapacity(m: Pick<MarketAccount, 'cap' | 'netPremium' | 'liab' | 'costBasisOpen'>, lo: number, hi: number, pricePpm: bigint): bigint {
  const PPM = 1_000_000n;
  if (pricePpm >= PPM) return 0n;
  const backing = m.cap + m.netPremium;
  const reserve = (m.cap * SELL_RESERVE_BPS) / 10_000n;
  if (m.costBasisOpen + reserve > backing) return 0n;
  let max: bigint | null = null;
  for (let i = lo; i <= hi; i++) {
    const room = backing - reserve - (m.liab[i] ?? 0n);
    if (room <= 0n) return 0n;
    const s = (room * PPM) / (PPM - pricePpm);
    if (max === null || s < max) max = s;
  }
  return max ?? 0n;
}
