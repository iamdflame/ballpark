// Writes packages/sdk/test-vectors/quote.json from the deterministic generator.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildQuoteVectors } from './quote-vectors.ts';

const out = fileURLToPath(new URL('../test-vectors/quote.json', import.meta.url));
const v = buildQuoteVectors();
writeFileSync(out, JSON.stringify(v, null, 2) + '\n');
console.log(`wrote ${v.vectors.length} vectors to ${out}`);
