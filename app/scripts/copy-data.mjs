// Copies the market data the server routes need from <repo>/data into app/src/data (generated, not committed):
//   catalogue.json  every live numeric ladder on Jupiter Prediction (scripts/discover.ts)
//   markets.json    the registry of Ballpark markets; each entry names its cluster and program (scripts/create-market.ts)
// Bundling them keeps the serverless routes free of file-system reads at request time.
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, '..', '..', 'data');
const out = resolve(here, '..', 'src', 'data');
mkdirSync(out, { recursive: true });

const empty = { 'catalogue.json': { generatedAt: null, markets: [] }, 'markets.json': { markets: [] } };
const done = [];
for (const [f, fallback] of Object.entries(empty)) {
  if (existsSync(resolve(src, f))) {
    copyFileSync(resolve(src, f), resolve(out, f));
    done.push(f);
  } else {
    writeFileSync(resolve(out, f), JSON.stringify(fallback) + '\n');
    done.push(`${f} (none in data/, wrote an empty one)`);
  }
}
console.log(`data: ${done.join(', ')}`);
