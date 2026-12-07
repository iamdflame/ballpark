// Local price service: node:http around the framework-agnostic handlers.
//   npm run dev:api            (from the repo root; = tsx packages/sdk/src/server/dev-server.ts)
// env: PORT (8787), CATALOGUE (data/catalogue.json), REGISTRY (data/markets.json), ALLOW_PLANNED (1 = serve dry-run
//      "planned" markets, default 1 here), REFRESH_SEC (15: re-sign every listed market so /api/health stays fresh),
//      PRICE_SIGNER_SECRET or PRICE_SIGNER_KEYPAIR (see signer.ts), BALLPARK_PROGRAM_ID, CLUSTER,
//      SOLANA_RPC (when set, every "created" market is checked against its on-chain Market account before signing).
//      WARM_TOP (24: the busiest catalogue markets whose curves each refresh keeps warm for /api/markets).
// Prints the signer's public key only.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CurveService } from '../curve.ts';
import { JupiterClient } from '../jupiter.ts';
import { mapLimit } from '../http.ts';
import { loadPriceSigner } from '../signer.ts';
import { type CatalogueSnapshot, createApi } from './handlers.ts';
import { BALLPARK_PROGRAM_ID } from '../program/index.ts';
import { OnchainMarkets } from './chain.ts';
import { PriceService } from './price-service.ts';
import { readRegistry } from './registry.ts';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const env = process.env;
const PORT = Number(env.PORT ?? 8787);
const CATALOGUE = resolve(repo, env.CATALOGUE ?? 'data/catalogue.json');
const REGISTRY = resolve(repo, env.REGISTRY ?? 'data/markets.json');
const ALLOW_PLANNED = (env.ALLOW_PLANNED ?? '1') === '1';
const REFRESH_SEC = Number(env.REFRESH_SEC ?? 15);
const WARM_TOP = Number(env.WARM_TOP ?? 24);
const PROGRAM_ID = env.BALLPARK_PROGRAM_ID ?? BALLPARK_PROGRAM_ID.toBase58();
const chain = env.SOLANA_RPC ? new OnchainMarkets({ rpcUrl: env.SOLANA_RPC, programId: PROGRAM_ID }) : undefined;

const signer = (() => {
  try {
    const s = loadPriceSigner();
    console.log(`price signer ${s.keypair.publicKey.toBase58()} (from ${s.source})`);
    return s.keypair;
  } catch (e) {
    console.log(`no price signer: ${(e as Error).message}; /api/quote will answer 503`);
    return null;
  }
})();

let catalogue: CatalogueSnapshot | null = null;
let catalogueMtime = 0;
function loadCatalogue() {
  if (!existsSync(CATALOGUE)) return;
  const m = statSync(CATALOGUE).mtimeMs;
  if (m === catalogueMtime) return;
  const j = JSON.parse(readFileSync(CATALOGUE, 'utf8'));
  catalogue = { generatedAt: j.generatedAt, markets: j.markets ?? [] };
  catalogueMtime = m;
  console.log(`catalogue: ${catalogue.markets.length} markets (generated ${catalogue.generatedAt})`);
}

const curves = new CurveService({ jupiter: new JupiterClient() });
let service: PriceService;
let registryMtime = -1;
function loadRegistry() {
  const m = existsSync(REGISTRY) ? statSync(REGISTRY).mtimeMs : 0;
  if (m === registryMtime) return;
  registryMtime = m;
  const reg = readRegistry(REGISTRY);
  service = new PriceService({ markets: reg.markets, curves, signer, chain, marketFees: chain ? (m) => chain.fees(m) : undefined, programId: PROGRAM_ID, allowPlanned: ALLOW_PLANNED });
  console.log(`registry: ${service.listMarkets().length} listed markets${service.invalid.length ? `, ${service.invalid.length} refused: ${JSON.stringify(service.invalid)}` : ''}`);
  if (!chain && reg.markets.some((m) => m.status === 'created')) console.log('  SOLANA_RPC not set: created markets are signed for without the on-chain cross-check');
}

loadCatalogue();
loadRegistry();
const api = () =>
  createApi({ service, catalogue: () => catalogue, programId: PROGRAM_ID, cluster: env.CLUSTER ?? null });

/** A small JSON body (the cosign request is under 2 KB); anything larger or unparsable is null. */
async function readJson(req: import('node:http').IncomingMessage): Promise<unknown> {
  if (req.method !== 'POST') return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 8_192) return null;
    chunks.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
}

const server = createServer(async (req, res) => {
  const t0 = performance.now();
  try {
    const r = await api().handle(req.method ?? 'GET', req.url ?? '/', await readJson(req));
    const body = r.body === null ? '' : JSON.stringify(r.body, null, 1);
    res.writeHead(r.status, { ...r.headers, 'server-timing': `total;dur=${(performance.now() - t0).toFixed(1)}` });
    res.end(body);
  } catch (e) {
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Internal', message: (e as Error).message }));
  }
  if (env.LOG_REQUESTS !== '0') console.log(`${req.method} ${req.url} ${res.statusCode} ${(performance.now() - t0).toFixed(1)}ms`);
});

async function refreshLoop() {
  loadCatalogue();
  loadRegistry();
  const r = await service.refreshAll();
  if (r.failed) console.log(`refresh: ${r.ok} signed, ${r.failed} refused (see /api/health)`);
  // Display only: keep the busiest catalogue curves warm so /api/markets?scope=catalogue answers from memory.
  if (catalogue && WARM_TOP > 0) await mapLimit(catalogue.markets.slice(0, WARM_TOP), 6, (d) => curves.getCurve(d).catch(() => null));
}

server.listen(PORT, () => {
  console.log(`Ballpark price service on http://localhost:${PORT}  (/api/markets, /api/quote?market=, /api/health)`);
  void refreshLoop();
  const t = setInterval(() => void refreshLoop().catch((e) => console.log(`refresh failed: ${(e as Error).message}`)), REFRESH_SEC * 1000);
  t.unref();
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => server.close(() => process.exit(0)));
