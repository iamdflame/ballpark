import { createHash, createPrivateKey, sign as nodeSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Ed25519Program, Keypair, PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import {
  checkQuoteProbs,
  decodeQuoteMessage,
  encodeQuoteMessage,
  ed25519InstructionFromSignedQuote,
  parseEd25519InstructionData,
  QuoteError,
  signQuote,
  verifyQuoteSignature,
  verifySignedQuote,
} from '../src/quote.ts';
import { buildQuoteVectors, SIGNER_A_SEED } from './quote-vectors.ts';

const fromHex = (h: string) => Uint8Array.from(Buffer.from(h, 'hex'));
const committed = JSON.parse(readFileSync(new URL('../test-vectors/quote.json', import.meta.url), 'utf8'));
const generated = buildQuoteVectors();
const byName = (n: string) => generated.vectors.find((v) => v.name === n)!;

/** Independent Ed25519 (OpenSSL via node:crypto), from a 32-byte seed. */
function opensslSign(seed: Uint8Array, message: Uint8Array): string {
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(seed)]);
  const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  return nodeSign(null, Buffer.from(message), key).toString('hex');
}

describe('quote message bytes', () => {
  it('committed test-vectors/quote.json matches the generator', () => {
    expect(committed).toEqual(JSON.parse(JSON.stringify(generated)));
  });

  it('two_buckets matches a hand-written byte string', () => {
    const marketHex = createHash('sha256').update('ballpark/test-vector/market-1').digest('hex');
    const want =
      '42505131' + // "BPQ1"
      marketHex +
      '00f7156b00000000' + // ts 1796601600 = 0x6B15F700, i64 LE
      '02' + // n
      '801a0600' + // 400000 u32 LE
      'c0270900'; // 600000 u32 LE
    expect(byName('two_buckets').message_hex).toBe(want);
    expect(want.length / 2).toBe(45 + 4 * 2);
  });

  it('ts is little-endian i64', () => {
    const v = byName('ts_byte_order');
    expect(v.ts).toBe(283686952306183);
    expect(v.message_hex.slice(72, 88)).toBe('0706050403020100');
  });

  it('every vector decodes back to its fields (or fails for the layout cases)', () => {
    for (const v of generated.vectors) {
      const bytes = fromHex(v.message_hex);
      if (v.expect === 'QuoteBadLayout' && v.name !== 'offset_spoofed_indexes') {
        expect(() => decodeQuoteMessage(bytes), v.name).toThrow(QuoteError);
        continue;
      }
      const f = decodeQuoteMessage(bytes);
      expect(f.market.toBase58()).toBe(v.market);
      expect(f.ts).toBe(BigInt(v.ts));
      expect(f.probs).toEqual(v.probs);
      expect(bytes.length).toBe(45 + 4 * v.n);
    }
  });

  it('sum and bucket-count rules match the expected outcomes', () => {
    for (const v of generated.vectors) {
      if (v.expect === 'QuoteBadSum') expect(() => checkQuoteProbs(v.probs, v.market_num_buckets), v.name).toThrow(/QuoteBadSum/);
      else if (v.expect === 'QuoteBucketCount') expect(() => checkQuoteProbs(v.probs, v.market_num_buckets), v.name).toThrow(/QuoteBucketCount/);
      else if (v.expect === 'ok') expect(() => checkQuoteProbs(v.probs, v.market_num_buckets), v.name).not.toThrow();
    }
  });

  it('refuses probabilities that are not u32 and counts outside 2..=64', () => {
    expect(() => encodeQuoteMessage({ market: PublicKey.default, ts: 0n, probs: [-1, 2] })).toThrow(/QuoteBadLayout/);
    expect(() => encodeQuoteMessage({ market: PublicKey.default, ts: 0n, probs: [1.5, 2] })).toThrow(/QuoteBadLayout/);
    expect(() => checkQuoteProbs([1_000_000])).toThrow(/QuoteBucketCount/);
    expect(() => checkQuoteProbs(Array(65).fill(15_385))).toThrow(/QuoteBucketCount/);
  });
});

describe('signatures and the Ed25519 instruction', () => {
  it('tweetnacl signatures equal OpenSSL Ed25519 for signer A (deterministic, independent implementation)', () => {
    for (const v of generated.vectors.filter((x) => x.signer_seed_hex === Buffer.from(SIGNER_A_SEED).toString('hex'))) {
      expect(v.signature_hex, v.name).toBe(opensslSign(SIGNER_A_SEED, fromHex(v.message_hex)));
    }
  });

  it('every signature verifies with its own signer, and wrong_signer does not verify with key A', () => {
    for (const v of generated.vectors) {
      expect(verifyQuoteSignature(fromHex(v.message_hex), fromHex(v.signature_hex), v.signer_pubkey), v.name).toBe(true);
    }
    const w = byName('wrong_signer');
    expect(w.signer_pubkey).not.toBe(w.config_price_signer);
    expect(verifyQuoteSignature(fromHex(w.message_hex), fromHex(w.signature_hex), w.config_price_signer)).toBe(false);
  });

  it('instruction data is byte-identical to web3.js Ed25519Program.createInstructionWithPublicKey', () => {
    for (const v of generated.vectors.filter((x) => x.name !== 'offset_spoofed_indexes')) {
      const ix = Ed25519Program.createInstructionWithPublicKey({
        publicKey: new PublicKey(v.signer_pubkey).toBytes(),
        message: fromHex(v.message_hex),
        signature: fromHex(v.signature_hex),
      });
      expect(Buffer.from(ix.data).toString('hex'), v.name).toBe(v.ed25519_ix_data_hex);
    }
  });

  it('the parser accepts self-indexed data and refuses the offset-spoofed instruction', () => {
    const ok = parseEd25519InstructionData(fromHex(byName('six_buckets').ed25519_ix_data_hex));
    expect(ok.publicKey.toBase58()).toBe(byName('six_buckets').signer_pubkey);
    expect(Buffer.from(ok.message).toString('hex')).toBe(byName('six_buckets').message_hex);
    expect(() => parseEd25519InstructionData(fromHex(byName('offset_spoofed_indexes').ed25519_ix_data_hex))).toThrow(/u16::MAX/);
  });

  it('signQuote -> verifySignedQuote round trip; tampering and wrong keys are caught', () => {
    const signer = Keypair.fromSeed(SIGNER_A_SEED);
    const other = Keypair.fromSeed(Uint8Array.from({ length: 32 }, (_, i) => 0x21 + i));
    const market = new PublicKey(createHash('sha256').update('ballpark/test-vector/market-1').digest());
    const q = signQuote({ market, probs: [400_000, 600_000], signer, ts: 1796601600 });
    expect(q.message_b64).toBe(Buffer.from(byName('two_buckets').message_hex, 'hex').toString('base64'));
    expect(Buffer.from(q.signature_b64, 'base64').toString('hex')).toBe(byName('two_buckets').signature_hex);
    expect(verifySignedQuote(q, { expectedSigner: signer.publicKey.toBase58(), expectedMarket: market.toBase58(), expectedBuckets: 2 }).ok).toBe(true);
    expect(verifySignedQuote(q, { expectedSigner: other.publicKey.toBase58() }).ok).toBe(false);
    expect(verifySignedQuote({ ...q, probs: [600_000, 400_000] }).ok).toBe(false);
    const tampered = Buffer.from(q.message_b64, 'base64');
    tampered[45] ^= 1;
    expect(verifySignedQuote({ ...q, message_b64: tampered.toString('base64') }).ok).toBe(false);
    expect(() => signQuote({ market, probs: [400_000, 500_000], signer })).toThrow(/QuoteBadSum/);
    const ix = ed25519InstructionFromSignedQuote(q);
    expect(ix.programId.toBase58()).toBe('Ed25519SigVerify111111111111111111111111111');
    expect(Buffer.from(ix.data).toString('hex')).toBe(byName('two_buckets').ed25519_ix_data_hex);
  });
});
