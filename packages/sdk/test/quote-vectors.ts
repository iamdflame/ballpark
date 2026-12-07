// Deterministic quote test vectors shared with the Rust program (B1). Regenerate test-vectors/quote.json with
//   npx tsx packages/sdk/test/write-quote-vectors.ts
// quote.test.ts fails if the committed JSON and this generator ever disagree.
import { createHash } from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import nacl from 'tweetnacl';
import { encodeEd25519InstructionData, encodeQuoteMessage, signQuoteMessage } from '../src/quote.ts';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const seed = (from: number) => Uint8Array.from({ length: 32 }, (_, i) => from + i);
const sha = (s: string) => new Uint8Array(createHash('sha256').update(s).digest());

export const SIGNER_A_SEED = seed(1); // 0x01..0x20
export const SIGNER_B_SEED = seed(0x21); // 0x21..0x40, the "other key"
export const MARKET_1 = new PublicKey(sha('ballpark/test-vector/market-1'));
export const MARKET_2 = new PublicKey(sha('ballpark/test-vector/market-2'));
export const TS = 1796601600; // 2026-12-07T00:00:00Z

function bell(n: number, centre: number, width: number): number[] {
  const w = Array.from({ length: n }, (_, i) => Math.exp(-((i - centre) ** 2) / (2 * width * width)));
  const total = w.reduce((a, b) => a + b, 0);
  const p = w.map((x) => Math.max(1, Math.round((x / total) * 1_000_000)));
  const diff = 1_000_000 - p.reduce((a, b) => a + b, 0);
  const top = p.indexOf(Math.max(...p));
  p[top] += diff;
  return p;
}

export interface QuoteVector {
  name: string;
  description: string;
  signer_seed_hex: string;
  signer_pubkey: string;
  /** The key the program's config would hold as price_signer for this case. */
  config_price_signer: string;
  market: string;
  market_hex: string;
  market_num_buckets: number;
  ts: number;
  n: number;
  probs: number[];
  sum: number;
  message_hex: string;
  signature_hex: string;
  ed25519_ix_data_hex: string;
  /** "ok", or the program error B2 expects (B1 owns the final names). */
  expect: string;
}

export function buildQuoteVectors(): { about: string; layout: string; vectors: QuoteVector[] } {
  const a = nacl.sign.keyPair.fromSeed(SIGNER_A_SEED);
  const b = nacl.sign.keyPair.fromSeed(SIGNER_B_SEED);
  const aPub = new PublicKey(a.publicKey).toBase58();
  const vectors: QuoteVector[] = [];

  const add = (v: {
    name: string;
    description: string;
    probs: number[];
    market?: PublicKey;
    ts?: number;
    signer?: nacl.SignKeyPair;
    marketBuckets?: number;
    expect: string;
    mutateMessage?: (m: Uint8Array) => Uint8Array;
    mutateIx?: (d: Uint8Array) => Uint8Array;
  }) => {
    const signer = v.signer ?? a;
    const market = v.market ?? MARKET_1;
    const ts = v.ts ?? TS;
    let message = encodeQuoteMessage({ market, ts: BigInt(ts), probs: v.probs });
    if (v.mutateMessage) message = v.mutateMessage(message);
    const signature = signQuoteMessage(message, signer.secretKey);
    let ix = encodeEd25519InstructionData(signer.publicKey, signature, message);
    if (v.mutateIx) ix = v.mutateIx(ix);
    vectors.push({
      name: v.name,
      description: v.description,
      signer_seed_hex: hex(signer === a ? SIGNER_A_SEED : SIGNER_B_SEED),
      signer_pubkey: new PublicKey(signer.publicKey).toBase58(),
      config_price_signer: aPub,
      market: market.toBase58(),
      market_hex: hex(market.toBytes()),
      market_num_buckets: v.marketBuckets ?? v.probs.length,
      ts,
      n: v.probs.length,
      probs: v.probs,
      sum: v.probs.reduce((x, y) => x + y, 0),
      message_hex: hex(message),
      signature_hex: hex(signature),
      ed25519_ix_data_hex: hex(ix),
      expect: v.expect,
    });
  };

  add({ name: 'two_buckets', description: 'Smallest market: 40% / 60%.', probs: [400_000, 600_000], expect: 'ok' });
  add({ name: 'six_buckets', description: 'Six buckets summing to exactly 1_000_000.', probs: [12_345, 250_000, 400_000, 200_000, 87_655, 50_000], expect: 'ok' });
  add({ name: 'twenty_six_buckets', description: 'A 26-bucket bell curve (the POLY-831375 shape), 1 ppm floor in the tails.', probs: bell(26, 12, 2.5), market: MARKET_2, expect: 'ok' });
  add({ name: 'sixty_four_buckets', description: 'Largest market: 64 x 15_625.', probs: Array(64).fill(15_625), expect: 'ok' });
  add({ name: 'sum_low_edge', description: 'Sum exactly 990_000: accepted.', probs: [240_000, 250_000, 250_000, 250_000], expect: 'ok' });
  add({ name: 'sum_high_edge', description: 'Sum exactly 1_010_000: accepted.', probs: [260_000, 250_000, 250_000, 250_000], expect: 'ok' });
  add({ name: 'sum_too_low', description: 'Sum 989_999: one below the accepted range.', probs: [239_999, 250_000, 250_000, 250_000], expect: 'QuoteBadSum' });
  add({ name: 'sum_too_high', description: 'Sum 1_010_001: one above the accepted range.', probs: [260_001, 250_000, 250_000, 250_000], expect: 'QuoteBadSum' });
  add({
    name: 'ts_byte_order',
    description: 'ts = 0x0001020304050607 to pin the i64 little-endian order (bytes 07 06 .. 00). Layout is valid; a live program refuses it as QuoteFromFuture.',
    probs: [500_000, 500_000],
    ts: 0x0001020304050607,
    expect: 'QuoteFromFuture',
  });
  add({ name: 'wrong_signer', description: 'six_buckets signed by key B while config.price_signer is key A.', probs: [12_345, 250_000, 400_000, 200_000, 87_655, 50_000], signer: b, expect: 'QuoteWrongSigner' });
  add({
    name: 'bucket_count_mismatch',
    description: 'Five probabilities for a market with six buckets.',
    probs: [200_000, 200_000, 200_000, 200_000, 200_000],
    marketBuckets: 6,
    expect: 'QuoteBucketCount',
  });
  add({
    name: 'bad_magic',
    description: 'Magic "BPQ2" instead of "BPQ1" (signature is valid over these bytes).',
    probs: [400_000, 600_000],
    mutateMessage: (m) => {
      const c = m.slice();
      c[3] = 0x32;
      return c;
    },
    expect: 'QuoteBadLayout',
  });
  add({
    name: 'length_mismatch',
    description: 'n says 6 but the message ends after 5 probabilities (signature is valid over these bytes).',
    probs: [12_345, 250_000, 400_000, 200_000, 87_655, 50_000],
    mutateMessage: (m) => m.slice(0, m.length - 4),
    expect: 'QuoteBadLayout',
  });
  // The offset-spoofing case: indexes point at another instruction. Built by hand; signature still valid over the bytes inside.
  add({
    name: 'offset_spoofed_indexes',
    description: 'signature/public key/message instruction indexes = 0 instead of u16::MAX: must be refused (the data could come from another instruction).',
    probs: [400_000, 600_000],
    mutateIx: (d) => {
      const c = d.slice();
      const dv = new DataView(c.buffer);
      dv.setUint16(4, 0, true);
      dv.setUint16(8, 0, true);
      dv.setUint16(14, 0, true);
      return c;
    },
    expect: 'QuoteBadLayout',
  });

  return {
    about:
      'Ballpark quote message test vectors (SPEC.md "The quote message"). Ed25519 (RFC 8032) is deterministic: same seed + same message => same signature. ' +
      'Signer seeds are 32-byte Ed25519 seeds (tweetnacl/ed25519-dalek SigningKey::from_bytes). ed25519_ix_data_hex is the full data of the native ' +
      'Ed25519SigVerify instruction (offsets 16/48/112, all instruction indexes u16::MAX unless the vector says otherwise), byte-identical to ' +
      '@solana/web3.js Ed25519Program.createInstructionWithPublicKey. "expect" is the error B2 expects from the program; B1 owns the final names.',
    layout: 'magic "BPQ1" (4) | market pubkey (32) | ts i64 LE (8) | n u8 (1) | probs n x u32 LE ppm (4n); total 45 + 4n',
    vectors,
  };
}
