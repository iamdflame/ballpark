// Program-derived addresses used by the Ballpark program (seeds as in programs/ballpark/src/constants.rs).
import { PublicKey } from '@solana/web3.js';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  BALLPARK_PROGRAM_ID,
  BPF_LOADER_UPGRADEABLE_PROGRAM_ID,
  JUPITER_PREDICTION_PROGRAM_ID,
  SEED_CONFIG,
  SEED_MARKET,
  SEED_MARKET_RESULT,
  SEED_POSITION,
  SEED_VAULT,
  TOKEN_PROGRAM_ID,
} from './constants.ts';

const utf8 = (s: string) => new TextEncoder().encode(s);

export function u64Le(v: bigint | number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(v), true);
  return b;
}

/** ["config"] */
export function configPda(programId: PublicKey = BALLPARK_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([utf8(SEED_CONFIG)], programId)[0];
}

/** ["vault"]: the USDC token account, authority = config PDA. */
export function vaultPda(programId: PublicKey = BALLPARK_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([utf8(SEED_VAULT)], programId)[0];
}

/** ["market", id u64 LE] */
export function marketPda(id: bigint | number, programId: PublicKey = BALLPARK_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([utf8(SEED_MARKET), u64Le(id)], programId)[0];
}

/** ["position", market, owner, [lo], [hi]] */
export function positionPda(market: PublicKey, owner: PublicKey, lo: number, hi: number, programId: PublicKey = BALLPARK_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([utf8(SEED_POSITION), market.toBytes(), owner.toBytes(), Uint8Array.of(lo), Uint8Array.of(hi)], programId)[0];
}

/** The upgradeable loader's ProgramData account (init_config checks its upgrade authority). */
export function programDataPda(programId: PublicKey = BALLPARK_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([programId.toBytes()], BPF_LOADER_UPGRADEABLE_PROGRAM_ID)[0];
}

/** Jupiter Prediction's MarketResult address for an on-chain market id (its `marketIdHash`). */
export function jupiterResultPda(marketIdHash: string): PublicKey {
  return PublicKey.findProgramAddressSync([utf8(SEED_MARKET_RESULT), utf8(marketIdHash)], JUPITER_PREDICTION_PROGRAM_ID)[0];
}

/** Associated token account of `owner` for `mint` (classic SPL Token). */
export function associatedTokenAddress(owner: PublicKey, mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([owner.toBytes(), TOKEN_PROGRAM_ID.toBytes(), mint.toBytes()], ASSOCIATED_TOKEN_PROGRAM_ID)[0];
}
