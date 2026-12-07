// An independent encoder for the quote message, written from SPEC.md's byte table (not from
// packages/sdk/src/quote.ts), so the tests check B2's encoder and the program against the spec
// rather than against each other. Also crafts the malformed and spoofed Ed25519 instructions
// the refusal tests need.
import { type Keypair, PublicKey, TransactionInstruction } from '@solana/web3.js';
import nacl from 'tweetnacl';
import type { SignedQuote } from '../../packages/sdk/src/quote.ts';
import { ED25519_PROGRAM_ID } from '../../packages/sdk/src/program/index.ts';

/** offset 0 magic "BPQ1" (4) | 4 market (32) | 36 ts i64 LE (8) | 44 n u8 (1) | 45 probs n x u32 LE ppm. */
export function encodeQuoteMessage(market: PublicKey, ts: bigint | number, probs: readonly number[], opts: { magic?: string; n?: number } = {}): Uint8Array {
  const n = probs.length;
  const out = new Uint8Array(45 + 4 * n);
  const dv = new DataView(out.buffer);
  out.set(new TextEncoder().encode(opts.magic ?? 'BPQ1'), 0);
  out.set(market.toBytes(), 4);
  dv.setBigInt64(36, BigInt(ts), true);
  dv.setUint8(44, opts.n ?? n);
  probs.forEach((p, i) => dv.setUint32(45 + 4 * i, p, true));
  return out;
}

export function sign(message: Uint8Array, signer: Keypair): Uint8Array {
  return nacl.sign.detached(message, signer.secretKey);
}

/** Native Ed25519 instruction data in the web3.js layout: header 16, pubkey @16, signature @48, message @112. */
export function ed25519Data(
  publicKey: PublicKey,
  signature: Uint8Array,
  message: Uint8Array,
  o: { numSignatures?: number; sigIx?: number; pkIx?: number; msgIx?: number; sigOff?: number; pkOff?: number; msgOff?: number; msgLen?: number } = {},
): Uint8Array {
  const out = new Uint8Array(112 + message.length);
  const dv = new DataView(out.buffer);
  dv.setUint8(0, o.numSignatures ?? 1);
  dv.setUint16(2, o.sigOff ?? 48, true);
  dv.setUint16(4, o.sigIx ?? 0xffff, true);
  dv.setUint16(6, o.pkOff ?? 16, true);
  dv.setUint16(8, o.pkIx ?? 0xffff, true);
  dv.setUint16(10, o.msgOff ?? 112, true);
  dv.setUint16(12, o.msgLen ?? message.length, true);
  dv.setUint16(14, o.msgIx ?? 0xffff, true);
  out.set(publicKey.toBytes(), 16);
  out.set(signature, 48);
  out.set(message, 112);
  return out;
}

export function ed25519Ix(data: Uint8Array): TransactionInstruction {
  return new TransactionInstruction({ programId: ED25519_PROGRAM_ID, keys: [], data: Buffer.from(data) });
}

/** A correctly signed quote as an Ed25519 instruction. */
export function quoteIx(signer: Keypair, market: PublicKey, ts: bigint | number, probs: readonly number[], opts: { magic?: string; n?: number } = {}): TransactionInstruction {
  const msg = encodeQuoteMessage(market, ts, probs, opts);
  return ed25519Ix(ed25519Data(signer.publicKey, sign(msg, signer), msg));
}

/** The same quote in the shape /api/quote returns (B2's SignedQuote), for the SDK's tradeInstructions. */
export function signedQuote(signer: Keypair, market: PublicKey, ts: bigint | number, probs: readonly number[]): SignedQuote {
  const msg = encodeQuoteMessage(market, ts, probs);
  return {
    market: market.toBase58(),
    ts: Number(ts),
    probs: [...probs],
    message_b64: Buffer.from(msg).toString('base64'),
    signature_b64: Buffer.from(sign(msg, signer)).toString('base64'),
    signer: signer.publicKey.toBase58(),
  };
}

/**
 * The offset-spoofing attack. Instruction B carries, in place at the usual offsets, the real
 * price signer's public key, a junk signature and a forged quote; but its offsets point into
 * instruction A (index `aIndex`), a valid Ed25519 instruction the attacker signed with their own
 * key, so the runtime's precompile check passes. A program that read B's bytes in place would
 * trust the forged quote.
 *   'all':     B's signature, public key and message all point into A (A signed junk).
 *   'pubkey':  B's signature and public key point into A (A signed the forged quote with the
 *              attacker's key); the message stays in place in B.
 * Returns [A, B]; the trade points quote_ix_index at B.
 */
export function spoofedQuoteIxs(attacker: Keypair, priceSigner: PublicKey, forged: Uint8Array, aIndex: number, mode: 'all' | 'pubkey' = 'all'): TransactionInstruction[] {
  if (mode === 'all') {
    const junk = new TextEncoder().encode('attacker-controlled bytes');
    const a = ed25519Data(attacker.publicKey, sign(junk, attacker), junk);
    const b = ed25519Data(priceSigner, new Uint8Array(64).fill(7), forged, { sigIx: aIndex, pkIx: aIndex, msgIx: aIndex, msgLen: junk.length });
    return [ed25519Ix(a), ed25519Ix(b)];
  }
  const a = ed25519Data(attacker.publicKey, sign(forged, attacker), forged);
  const b = ed25519Data(priceSigner, new Uint8Array(64).fill(7), forged, { sigIx: aIndex, pkIx: aIndex });
  return [ed25519Ix(a), ed25519Ix(b)];
}
