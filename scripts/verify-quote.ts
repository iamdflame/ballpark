// Fetch a quote from the price service and verify it as the program would: Ed25519 signature by the published price
// key over the exact bytes, layout, market, bucket count, sum, freshness; and the Ed25519 instruction bytes.
//   npx tsx scripts/verify-quote.ts --market <Market pubkey> [--url http://localhost:8787] [--signer <pubkey>] [--n 20]

import { parseArgs } from 'node:util';
import { Ed25519Program } from '@solana/web3.js';
import { decodeQuoteMessage, ed25519InstructionFromSignedQuote, median, parseEd25519InstructionData, type SignedQuote, verifySignedQuote } from '@ballpark/sdk';

const { values: args } = parseArgs({
  options: {
    market: { type: 'string' },
    url: { type: 'string', default: 'http://localhost:8787' },
    signer: { type: 'string' },
    n: { type: 'string', default: '20' },
  },
});
if (!args.market) throw new Error('--market <Market pubkey> is required');

const timings: number[] = [];
let q: (SignedQuote & { eventId?: string; labels?: string[]; curve?: unknown; numBuckets?: number }) | null = null;
for (let i = 0; i < Number(args.n); i++) {
  const t0 = performance.now();
  const r = await fetch(`${args.url}/api/quote?market=${args.market}`);
  const body = await r.json();
  timings.push(performance.now() - t0);
  if (r.status !== 200) throw new Error(`/api/quote answered ${r.status}: ${JSON.stringify(body)}`);
  q = body;
}
const quote = q!;
const health = await (await fetch(`${args.url}/api/health`)).json();
const expectedSigner = args.signer ?? health.signer;
const v = verifySignedQuote(quote, { expectedSigner, expectedMarket: args.market, expectedBuckets: quote.probs.length });
const fields = decodeQuoteMessage(Buffer.from(quote.message_b64, 'base64'));
const ix = ed25519InstructionFromSignedQuote(quote);
const parsed = parseEd25519InstructionData(ix.data);
const ref = Ed25519Program.createInstructionWithPublicKey({
  publicKey: parsed.publicKey.toBytes(),
  message: Buffer.from(quote.message_b64, 'base64'),
  signature: Buffer.from(quote.signature_b64, 'base64'),
});
const age = Math.floor(Date.now() / 1000) - Number(fields.ts);
const sorted = [...timings].sort((a, b) => a - b);

console.log(`market     ${quote.market}  (${quote.eventId})`);
console.log(`signer     ${quote.signer}  expected ${expectedSigner}`);
console.log(`ts         ${fields.ts} (${age}s old)   n=${fields.probs.length}   sum=${fields.probs.reduce((a, b) => a + b, 0)}`);
console.log(`curve      ${quote.labels?.map((l, i) => `${l}:${(quote.probs[i]! / 1e4).toFixed(2)}%`).join('  ')}`);
console.log(`message    ${Buffer.from(quote.message_b64, 'base64').length} bytes (45 + 4x${fields.probs.length})   signature ${Buffer.from(quote.signature_b64, 'base64').toString('hex').slice(0, 32)}…`);
console.log(`verify     ${v.ok ? 'OK: signature valid over the exact bytes; market, bucket count and sum check out' : `FAILED: ${v.reason}`}`);
console.log(`ed25519 ix ${ix.data.length} bytes, indexes u16::MAX: ${parsed.signatureInstructionIndex === 0xffff && parsed.publicKeyInstructionIndex === 0xffff && parsed.messageInstructionIndex === 0xffff}, identical to web3.js Ed25519Program: ${Buffer.from(ix.data).equals(Buffer.from(ref.data))}`);
console.log(`latency    /api/quote x${timings.length}: first ${timings[0]!.toFixed(0)}ms, median ${median(timings)!.toFixed(1)}ms, p95 ${sorted[Math.floor(sorted.length * 0.95) - 1 >= 0 ? Math.floor(sorted.length * 0.95) - 1 : 0]!.toFixed(1)}ms, max ${sorted.at(-1)!.toFixed(1)}ms`);
if (!v.ok || age > 30) process.exitCode = 1;
