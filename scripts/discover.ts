// Discover the live catalogue of numeric ladders on Jupiter Prediction and write data/catalogue.json.
//   npx tsx scripts/discover.ts [--hash-owner <pubkey>|trades-feed] [--no-hashes] [--days 21] [--event POLY-123 ...]
// env HASH_OWNER: same as --hash-owner. Default: Ballpark's deployer (BCKWw46…). Jupiter only reveals a bracket's
// marketIdHash when it builds an order for an owner holding >= $5 of USDC/JupUSD. The order is built UNSIGNED and is
// never signed and never sent: the script reads order.marketIdHash and throws the transaction away.
// Writes data/catalogue.json, data/rejected.json, data/hash-cache.json and data/catalogue.txt (the table below).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Connection } from '@solana/web3.js';
import {
  attachHashes,
  DEPLOYER_PUBKEY,
  discoverCatalogue,
  findFundedOwnerFromTrades,
  JupiterClient,
  JUPUSD_MINT,
  MARKET_KINDS,
  type MarketDefinition,
  USDC_MINT,
} from '@ballpark/sdk';

const { values: args } = parseArgs({
  options: {
    'hash-owner': { type: 'string' },
    'no-hashes': { type: 'boolean', default: false },
    days: { type: 'string', default: '21' },
    event: { type: 'string', multiple: true },
    out: { type: 'string', default: 'data' },
    rpc: { type: 'string' },
  },
});

const t0 = Date.now();
const outDir = resolve(import.meta.dirname, '..', args.out!);
mkdirSync(outDir, { recursive: true });
const log = (s: string) => console.log(s);
const jupiter = new JupiterClient();

log(`Ballpark catalogue discovery, ${new Date().toISOString()}`);
const result = await discoverCatalogue({ jupiter, maxDays: Number(args.days), eventIds: args.event, log });

// marketIdHash for every open bucket.
let hashInfo: Record<string, unknown> = { skipped: true };
if (!args['no-hashes'] && result.markets.length) {
  const want = args['hash-owner'] ?? process.env.HASH_OWNER ?? DEPLOYER_PUBKEY;
  let owner = want;
  let mints = [USDC_MINT, JUPUSD_MINT];
  let ownerSource = want === DEPLOYER_PUBKEY ? 'Ballpark deployer' : 'HASH_OWNER';
  if (want === 'trades-feed') {
    const rpc = args.rpc ?? process.env.SOLANA_RPC ?? 'https://api.mainnet-beta.solana.com';
    const found = await findFundedOwnerFromTrades(jupiter, new Connection(rpc, 'confirmed'));
    if (!found) throw new Error('no wallet in Jupiter\'s trades feed holds >= $5 of USDC or JupUSD right now; retry, or pass --hash-owner');
    owner = found.owner;
    mints = [found.depositMint];
    ownerSource = `a wallet from Jupiter's public trades feed holding ${found.balance.toFixed(2)} ${found.depositMint === USDC_MINT ? 'USDC' : 'JupUSD'}`;
  }
  log(`HASH_OWNER ${owner} (${ownerSource}).`);
  log('  It is used only so Jupiter will BUILD an unsigned $5 order and reveal order.marketIdHash. Nothing is signed. Nothing is sent.');
  const cachePath = resolve(outDir, 'hash-cache.json');
  const cache = new Map<string, string>(existsSync(cachePath) ? Object.entries(JSON.parse(readFileSync(cachePath, 'utf8'))) : []);
  const before = cache.size;
  const rep = await attachHashes(result.markets, { jupiter, owner, depositMints: mints, cache, log });
  writeFileSync(cachePath, JSON.stringify(Object.fromEntries([...cache.entries()].sort()), null, 1) + '\n');
  log(`hashes: ${rep.built} built from unsigned orders, ${cache.size - before} new in cache (${cache.size} total), ${rep.failures.length} failed${rep.fatal ? `; ${rep.fatal}` : ''}`);
  if (rep.hashNotInTx.length) log(`  WARNING: marketIdHash not found inside the built transaction for ${rep.hashNotInTx.join(', ')}`);
  for (const f of rep.failures.slice(0, 10)) log(`  failed ${f.marketId}: ${f.error}`);
  hashInfo = {
    ownerSource: want === 'trades-feed' ? 'trades-feed' : want === DEPLOYER_PUBKEY ? 'deployer' : 'HASH_OWNER',
    depositMint: rep.depositMint,
    built: rep.built,
    failures: rep.failures,
    fatal: rep.fatal ?? null,
    note: 'Unsigned order builds only; nothing was signed or sent.',
  };
}

// Write outputs.
const complete = result.markets.filter((m) => m.hashesComplete);
writeFileSync(
  resolve(outDir, 'catalogue.json'),
  JSON.stringify({ generatedAt: result.generatedAt, windowDays: result.windowDays, stats: result.stats, hashes: hashInfo, markets: result.markets }, null, 1) + '\n',
);
writeFileSync(resolve(outDir, 'rejected.json'), JSON.stringify({ generatedAt: result.generatedAt, byReason: result.stats.rejectedByReason, rejected: result.rejected }, null, 1) + '\n');

const pad = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s.padEnd(n));
const usd = (x: number) => (x >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `$${(x / 1e3).toFixed(1)}k` : `$${x.toFixed(0)}`);
const row = (m: MarketDefinition) => {
  const open = m.buckets.filter((b) => b.status === 'open');
  const hashed = open.filter((b) => b.marketIdHash && b.resultAccount).length;
  return [
    pad(m.eventId, 13),
    pad(m.title, 62),
    pad(m.kind, 12),
    String(m.buckets.length).padStart(3),
    pad(m.closeTime.slice(0, 16).replace('T', ' '), 16),
    usd(m.jupiterVolumeUsd).padStart(9),
    hashed === open.length ? 'yes' : `${hashed}/${open.length}`,
  ].join('  ');
};
const header = [pad('event', 13), pad('title', 62), pad('kind', 12), '  n', pad('closes (UTC)', 16), '   volume', 'every hash'].join('  ');
const lines = [header, '-'.repeat(header.length), ...result.markets.map(row)];
const byKind = Object.fromEntries(MARKET_KINDS.map((k) => [k, result.markets.filter((m) => m.kind === k).length]).filter(([, n]) => n));
const summary = [
  '',
  `accepted ${result.markets.length} live numeric ladders (of ${result.stats.listed} events listed, ${result.stats.inWindow} closing within ${result.windowDays} days, ${result.stats.fetched} fetched)`,
  `by kind: ${JSON.stringify(byKind)}`,
  `every bracket has its marketIdHash: ${complete.length} of ${result.markets.length}`,
  `rejected: ${result.rejected.length} ${JSON.stringify(result.stats.rejectedByReason)}`,
  `took ${((Date.now() - t0) / 1000).toFixed(0)} s; wrote ${relative(process.cwd(), resolve(outDir, 'catalogue.json')).split('\\').join('/')}`,
];
writeFileSync(resolve(outDir, 'catalogue.txt'), [...lines, ...summary].join('\n') + '\n');
console.log('\n' + [...lines, ...summary].join('\n'));
