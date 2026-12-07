// The Ballpark quote message: the exact bytes the price signer signs and the program parses.
// Layout (SPEC.md "The quote message"):
//   0   4   magic "BPQ1"
//   4   32  market account pubkey
//   36  8   ts: i64 LE, unix seconds when signed
//   44  1   n: u8, number of buckets
//   45  4n  probs: n x u32 LE, parts per million (the signer normalises to 1_000_000; the program accepts 990_000..=1_010_000)
// The message travels in a native Ed25519SigVerify instruction whose three instruction indexes are all u16::MAX
// (signature, public key and message live inside that same instruction).

import { PublicKey, TransactionInstruction } from '@solana/web3.js';
import nacl from 'tweetnacl';

export const QUOTE_MAGIC = Uint8Array.from([0x42, 0x50, 0x51, 0x31]); // "BPQ1"
export const QUOTE_HEADER_LEN = 45;
export const PPM = 1_000_000;
export const QUOTE_SUM_MIN = 990_000;
export const QUOTE_SUM_MAX = 1_010_000;
export const MIN_BUCKETS = 2;
export const MAX_BUCKETS = 64;
export const ED25519_PROGRAM_ID = new PublicKey('Ed25519SigVerify111111111111111111111111111');
export const ED25519_SELF_INDEX = 0xffff;
/** Offsets used by @solana/web3.js Ed25519Program.createInstructionWithPublicKey: header 16, pubkey 32, signature 64, then the message. */
export const ED25519_HEADER_LEN = 16;
export const ED25519_PUBKEY_OFFSET = 16;
export const ED25519_SIGNATURE_OFFSET = 48;
export const ED25519_MESSAGE_OFFSET = 112;

export type Bytes = Uint8Array;

export interface QuoteFields {
  /** Ballpark Market account (PDA ["market", id u64 LE]). */
  market: PublicKey;
  /** Unix seconds when signed. */
  ts: bigint;
  /** One probability per bucket, parts per million. */
  probs: number[];
}

/** What /api/quote returns. Field names follow SPEC.md. */
export interface SignedQuote {
  market: string;
  ts: number;
  probs: number[];
  message_b64: string;
  signature_b64: string;
  signer: string;
}

export type QuoteErrorCode = 'QuoteBadLayout' | 'QuoteBadSum' | 'QuoteBucketCount' | 'QuoteWrongSigner' | 'QuoteBadSignature';

export class QuoteError extends Error {
  readonly code: QuoteErrorCode;
  constructor(code: QuoteErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
    this.name = 'QuoteError';
  }
}

function toPublicKey(k: PublicKey | string | Bytes): PublicKey {
  return k instanceof PublicKey ? k : new PublicKey(k);
}

export function quoteMessageLength(n: number): number {
  return QUOTE_HEADER_LEN + 4 * n;
}

/**
 * Encode the quote message bytes. Validates only what the byte layout needs (n fits u8, every prob is a u32);
 * use `checkQuoteProbs` (or `signQuote`, which calls it) for the market-level rules.
 */
export function encodeQuoteMessage(q: { market: PublicKey | string | Bytes; ts: bigint | number; probs: readonly number[] }): Bytes {
  const n = q.probs.length;
  if (!Number.isInteger(n) || n < 0 || n > 255) throw new QuoteError('QuoteBucketCount', `n=${n} does not fit a u8`);
  const ts = typeof q.ts === 'bigint' ? q.ts : BigInt(q.ts);
  if (ts < -(1n << 63n) || ts >= 1n << 63n) throw new QuoteError('QuoteBadLayout', 'ts does not fit an i64');
  const out = new Uint8Array(quoteMessageLength(n));
  const dv = new DataView(out.buffer);
  out.set(QUOTE_MAGIC, 0);
  out.set(toPublicKey(q.market).toBytes(), 4);
  dv.setBigInt64(36, ts, true);
  dv.setUint8(44, n);
  q.probs.forEach((p, i) => {
    if (!Number.isInteger(p) || p < 0 || p > 0xffffffff) throw new QuoteError('QuoteBadLayout', `probs[${i}]=${p} is not a u32`);
    dv.setUint32(QUOTE_HEADER_LEN + 4 * i, p, true);
  });
  return out;
}

/** Decode and strictly check the layout: magic, exact length for n. Does not check the sum (see checkQuoteProbs). */
export function decodeQuoteMessage(bytes: Bytes): QuoteFields {
  if (bytes.length < QUOTE_HEADER_LEN) throw new QuoteError('QuoteBadLayout', `message is ${bytes.length} bytes, header needs ${QUOTE_HEADER_LEN}`);
  for (let i = 0; i < 4; i++) if (bytes[i] !== QUOTE_MAGIC[i]) throw new QuoteError('QuoteBadLayout', 'bad magic');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = dv.getUint8(44);
  if (bytes.length !== quoteMessageLength(n)) throw new QuoteError('QuoteBadLayout', `length ${bytes.length} != 45 + 4*${n}`);
  const probs: number[] = [];
  for (let i = 0; i < n; i++) probs.push(dv.getUint32(QUOTE_HEADER_LEN + 4 * i, true));
  return { market: new PublicKey(bytes.slice(4, 36)), ts: dv.getBigInt64(36, true), probs };
}

/** The program's rules on a curve: 2..=64 buckets (and == expected count when given), sum within 990_000..=1_010_000. */
export function checkQuoteProbs(probs: readonly number[], expectedBuckets?: number): void {
  const n = probs.length;
  if (n < MIN_BUCKETS || n > MAX_BUCKETS) throw new QuoteError('QuoteBucketCount', `n=${n} outside ${MIN_BUCKETS}..=${MAX_BUCKETS}`);
  if (expectedBuckets !== undefined && n !== expectedBuckets) throw new QuoteError('QuoteBucketCount', `n=${n}, market has ${expectedBuckets}`);
  let sum = 0;
  for (const p of probs) {
    if (!Number.isInteger(p) || p < 0 || p > 0xffffffff) throw new QuoteError('QuoteBadLayout', `prob ${p} is not a u32`);
    sum += p;
  }
  if (sum < QUOTE_SUM_MIN || sum > QUOTE_SUM_MAX) throw new QuoteError('QuoteBadSum', `sum ${sum} outside ${QUOTE_SUM_MIN}..=${QUOTE_SUM_MAX}`);
}

/** Ed25519 detached signature over the exact message bytes. `secretKey` is a 64-byte Solana secret key. */
export function signQuoteMessage(message: Bytes, secretKey: Bytes): Bytes {
  if (secretKey.length !== 64) throw new Error('secret key must be 64 bytes (Solana keypair format)');
  return nacl.sign.detached(message, secretKey);
}

export function verifyQuoteSignature(message: Bytes, signature: Bytes, publicKey: PublicKey | string | Bytes): boolean {
  if (signature.length !== 64) return false;
  return nacl.sign.detached.verify(message, signature, toPublicKey(publicKey).toBytes());
}

/**
 * Raw data of the native Ed25519 instruction carrying one signature, with every instruction index = u16::MAX
 * (data in this same instruction). Byte-identical to Ed25519Program.createInstructionWithPublicKey.
 */
export function encodeEd25519InstructionData(publicKey: PublicKey | string | Bytes, signature: Bytes, message: Bytes): Bytes {
  const pk = toPublicKey(publicKey).toBytes();
  if (signature.length !== 64) throw new Error('signature must be 64 bytes');
  if (message.length > 0xffff) throw new Error('message too long');
  const out = new Uint8Array(ED25519_MESSAGE_OFFSET + message.length);
  const dv = new DataView(out.buffer);
  dv.setUint8(0, 1); // num_signatures
  dv.setUint8(1, 0); // padding
  dv.setUint16(2, ED25519_SIGNATURE_OFFSET, true);
  dv.setUint16(4, ED25519_SELF_INDEX, true); // signature_instruction_index
  dv.setUint16(6, ED25519_PUBKEY_OFFSET, true);
  dv.setUint16(8, ED25519_SELF_INDEX, true); // public_key_instruction_index
  dv.setUint16(10, ED25519_MESSAGE_OFFSET, true);
  dv.setUint16(12, message.length, true);
  dv.setUint16(14, ED25519_SELF_INDEX, true); // message_instruction_index
  out.set(pk, ED25519_PUBKEY_OFFSET);
  out.set(signature, ED25519_SIGNATURE_OFFSET);
  out.set(message, ED25519_MESSAGE_OFFSET);
  return out;
}

export interface Ed25519InstructionParts {
  numSignatures: number;
  signatureOffset: number;
  signatureInstructionIndex: number;
  publicKeyOffset: number;
  publicKeyInstructionIndex: number;
  messageDataOffset: number;
  messageDataSize: number;
  messageInstructionIndex: number;
  publicKey: PublicKey;
  signature: Bytes;
  message: Bytes;
}

/** Parse the instruction data the way the program should: exactly one signature, all indexes u16::MAX, in-bounds offsets. */
export function parseEd25519InstructionData(data: Bytes, { requireSelfIndexes = true } = {}): Ed25519InstructionParts {
  if (data.length < ED25519_HEADER_LEN) throw new QuoteError('QuoteBadLayout', 'ed25519 instruction shorter than its header');
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const parts = {
    numSignatures: dv.getUint8(0),
    signatureOffset: dv.getUint16(2, true),
    signatureInstructionIndex: dv.getUint16(4, true),
    publicKeyOffset: dv.getUint16(6, true),
    publicKeyInstructionIndex: dv.getUint16(8, true),
    messageDataOffset: dv.getUint16(10, true),
    messageDataSize: dv.getUint16(12, true),
    messageInstructionIndex: dv.getUint16(14, true),
  };
  if (parts.numSignatures !== 1) throw new QuoteError('QuoteBadLayout', `num_signatures=${parts.numSignatures}`);
  if (
    requireSelfIndexes &&
    (parts.signatureInstructionIndex !== ED25519_SELF_INDEX || parts.publicKeyInstructionIndex !== ED25519_SELF_INDEX || parts.messageInstructionIndex !== ED25519_SELF_INDEX)
  ) {
    throw new QuoteError('QuoteBadLayout', 'instruction indexes must all be u16::MAX');
  }
  const slice = (off: number, len: number) => {
    if (off + len > data.length) throw new QuoteError('QuoteBadLayout', 'offset out of bounds');
    return data.slice(off, off + len);
  };
  return {
    ...parts,
    publicKey: new PublicKey(slice(parts.publicKeyOffset, 32)),
    signature: slice(parts.signatureOffset, 64),
    message: slice(parts.messageDataOffset, parts.messageDataSize),
  };
}

/** The Ed25519SigVerify instruction to place before buy/sell (pass its index as quote_ix_index). */
export function buildQuoteEd25519Instruction(args: { publicKey: PublicKey | string | Bytes; signature: Bytes; message: Bytes }): TransactionInstruction {
  return new TransactionInstruction({
    programId: ED25519_PROGRAM_ID,
    keys: [],
    data: Buffer.from(encodeEd25519InstructionData(args.publicKey, args.signature, args.message)),
  });
}

/** Same, from what /api/quote returned. */
export function ed25519InstructionFromSignedQuote(q: SignedQuote): TransactionInstruction {
  return buildQuoteEd25519Instruction({
    publicKey: q.signer,
    signature: Buffer.from(q.signature_b64, 'base64'),
    message: Buffer.from(q.message_b64, 'base64'),
  });
}

/** Minimal signer shape (a web3.js Keypair satisfies it). */
export interface QuoteSigner {
  publicKey: PublicKey;
  secretKey: Bytes;
}

/** Check the curve, encode, sign. `ts` defaults to now. */
export function signQuote(args: { market: PublicKey | string; probs: readonly number[]; signer: QuoteSigner; ts?: number; expectedBuckets?: number }): SignedQuote {
  checkQuoteProbs(args.probs, args.expectedBuckets);
  const ts = args.ts ?? Math.floor(Date.now() / 1000);
  const market = toPublicKey(args.market);
  const message = encodeQuoteMessage({ market, ts: BigInt(ts), probs: args.probs });
  const signature = signQuoteMessage(message, args.signer.secretKey);
  return {
    market: market.toBase58(),
    ts,
    probs: [...args.probs],
    message_b64: Buffer.from(message).toString('base64'),
    signature_b64: Buffer.from(signature).toString('base64'),
    signer: args.signer.publicKey.toBase58(),
  };
}

export interface VerifiedQuote {
  ok: boolean;
  reason?: string;
  fields?: QuoteFields;
}

/**
 * Verify a quote as the program would (minus the clock and market-account checks): signature by `expectedSigner`
 * (if given) over the exact bytes, layout, the JSON fields agree with the bytes, bucket count and sum.
 */
export function verifySignedQuote(q: SignedQuote, opts: { expectedSigner?: string; expectedMarket?: string; expectedBuckets?: number } = {}): VerifiedQuote {
  try {
    const message = Buffer.from(q.message_b64, 'base64');
    const signature = Buffer.from(q.signature_b64, 'base64');
    if (opts.expectedSigner && q.signer !== opts.expectedSigner) return { ok: false, reason: `signer ${q.signer} is not ${opts.expectedSigner}` };
    if (!verifyQuoteSignature(message, signature, q.signer)) return { ok: false, reason: 'bad signature' };
    const fields = decodeQuoteMessage(message);
    if (fields.market.toBase58() !== q.market) return { ok: false, reason: 'market in bytes differs from JSON' };
    if (opts.expectedMarket && q.market !== opts.expectedMarket) return { ok: false, reason: 'wrong market' };
    if (fields.ts !== BigInt(q.ts)) return { ok: false, reason: 'ts in bytes differs from JSON' };
    if (fields.probs.length !== q.probs.length || fields.probs.some((p, i) => p !== q.probs[i])) return { ok: false, reason: 'probs in bytes differ from JSON' };
    checkQuoteProbs(fields.probs, opts.expectedBuckets);
    return { ok: true, fields };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}
