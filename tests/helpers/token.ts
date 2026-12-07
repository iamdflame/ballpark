// The few SPL Token / Associated Token instructions the tests need, built by hand (classic Token program).
import { type Keypair, PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, associatedTokenAddress, decodeTokenAmount } from '../../packages/sdk/src/program/index.ts';
import type { Runtime } from './runtime.ts';

export const MINT_SIZE = 82;

function u64(v: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return b;
}

export async function createMint(rt: Runtime, payer: Keypair, mint: Keypair, decimals: number, authority: PublicKey): Promise<void> {
  const lamports = await rt.rent(MINT_SIZE);
  const init = new TransactionInstruction({
    programId: TOKEN_PROGRAM_ID,
    keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }],
    // InitializeMint2: tag 20, decimals, mint authority, no freeze authority
    data: Buffer.from([20, decimals, ...authority.toBytes(), 0]),
  });
  const res = await rt.send(
    [SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: mint.publicKey, lamports: Number(lamports), space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }), init],
    [payer, mint],
  );
  if (!res.ok) throw new Error(`createMint failed: ${res.error?.name}\n${res.logs.join('\n')}`);
}

export function createAtaIdempotentIx(payer: PublicKey, owner: PublicKey, mint: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: associatedTokenAddress(owner, mint), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

export function mintToIx(mint: PublicKey, destination: PublicKey, authority: PublicKey, amount: bigint): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data: Buffer.from([7, ...u64(amount)]),
  });
}

/** Creates `owner`'s associated token account and mints `amount` into it. Returns the ATA. */
export async function fundUsdc(rt: Runtime, mint: PublicKey, mintAuthority: Keypair, owner: PublicKey, amount: bigint): Promise<PublicKey> {
  const ata = associatedTokenAddress(owner, mint);
  const ixs = [createAtaIdempotentIx(mintAuthority.publicKey, owner, mint)];
  if (amount > 0n) ixs.push(mintToIx(mint, ata, mintAuthority.publicKey, amount));
  const res = await rt.send(ixs, [mintAuthority]);
  if (!res.ok) throw new Error(`fundUsdc failed: ${res.error?.name}\n${res.logs.join('\n')}`);
  return ata;
}

export async function tokenBalance(rt: Runtime, account: PublicKey): Promise<bigint> {
  const a = await rt.getAccount(account);
  if (!a) throw new Error(`token account ${account.toBase58()} does not exist`);
  return decodeTokenAmount(a.data);
}
