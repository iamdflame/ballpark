// Create a Ballpark market from one catalogue definition, with B1's program client (packages/sdk/src/program).
//   npx tsx scripts/create-market.ts --event POLY-1471365 [--cluster localnet|devnet|mainnet|<rpc url>] [--cap 100]
//        [--settle-days 14] [--quote-age 30] [--dry-run] [--admin <keypair path>] [--program <id>] [--resume <market id>]
//        [--rpc <url>]   (an RPC for the cluster, e.g. Helius; the registry still records the cluster name)
// --quote-age is how many seconds a signed price stays valid on this market (5..60; the program allows up to 60).
// --max-trade is the most one trade can pay, in USDC (the program's default is 100).
//   30 leaves a wallet time to approve; the price service's last look still refuses a price that moved meanwhile.
// The definition comes from data/catalogue.json (npm run discover). Bucket i on chain is bucket i of the definition
// (ascending lower edge, at `decimals`) with the result account Jupiter will write for that bracket. An open-below
// first bucket is stored as lower = i64::MIN (SPEC: the first bucket reads "below lower[1]").
// --dry-run reads no key and sends nothing: it builds every transaction, checks each fits in 1232 bytes, and records
//   the market as "planned" in data/markets.json so the local price service (npm run dev:api) can sign quotes for it.
// Otherwise it reads the admin keypair by path (default ../.keys/deployer.json; only the public key is printed),
//   sends create_market then add_buckets in order and records the market as "created". If it stops part way,
//   run again with --resume <market id> to add the remaining buckets.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Connection, type Keypair, PublicKey, Transaction, type TransactionInstruction } from '@solana/web3.js';
import { DEPLOYER_PUBKEY, deriveMarketResultAddress, listedFromDefinition, type MarketDefinition, readRegistry } from '@ballpark/sdk';
import {
  addBucketsIx,
  BALLPARK_PROGRAM_ID,
  type ConfigAccount,
  configPda,
  createMarketTransactions,
  decodeConfig,
  decodeMarket,
  decodeTokenAmount,
  MAX_BUCKETS,
  MAX_DECIMALS,
  MAX_QUOTE_MAX_AGE_SECS,
  MAX_SETTLE_WINDOW_SECS,
  MAX_SOURCE_EVENT_LEN,
  MAX_TITLE_LEN,
  MAX_UNIT_LEN,
  MIN_BUCKETS,
  MIN_SETTLE_WINDOW_SECS,
  marketPda,
  vaultPda,
} from '@ballpark/sdk/program/index';
import { KEYS_DIR, readKeypair, rpcUrl, sendIxs } from './lib/solana.ts';

const I64_MIN = -(2n ** 63n);
const TX_LIMIT = 1232;
const ADD_PER_TX = 20;
const MIN_LEAD_SEC = 3600;

const { values: args } = parseArgs({
  options: {
    event: { type: 'string' },
    cluster: { type: 'string', default: 'devnet' },
    rpc: { type: 'string' },
    cap: { type: 'string', default: '100' },
    'settle-days': { type: 'string', default: '14' },
    'quote-age': { type: 'string', default: '30' },
    'max-trade': { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    admin: { type: 'string' },
    program: { type: 'string' },
    resume: { type: 'string' },
    catalogue: { type: 'string', default: 'data/catalogue.json' },
    registry: { type: 'string', default: 'data/markets.json' },
  },
});
// Refusals end the run with a message and exit code 1. (No process.exit: on Windows it can trip a libuv assertion
// while fetch sockets are closing; the process ends on its own once idle.)
class Refusal extends Error {}
const fail = (msg: string): never => {
  throw new Refusal(msg);
};
async function main(): Promise<number> {
  const root = resolve(import.meta.dirname, '..');
  const dry = args['dry-run']!;
  const cluster = args.cluster!;
  if (!args.event) fail('--event <eventId> is required (see data/catalogue.txt)');

  // ---------------------------------------------------------------- definition -> program arguments
  const cat = JSON.parse(readFileSync(resolve(root, args.catalogue!), 'utf8')) as { generatedAt: string; markets: MarketDefinition[] };
  const listed = cat.markets.find((m) => m.eventId === args.event) ?? fail(`${args.event} is not in ${args.catalogue} (generated ${cat.generatedAt}); run npm run discover`);
  // The catalogue holds Jupiter's mainnet addresses. With NEXT_PUBLIC_RESULTS_PROGRAM set (devnet), each bracket points at
  // the address its copied result will have.
  const def: MarketDefinition = { ...listed, buckets: listed.buckets.map((b) => ({ ...b, resultAccount: b.marketIdHash ? deriveMarketResultAddress(b.marketIdHash).toBase58() : b.resultAccount })) };
  const now = Math.floor(Date.now() / 1000);
  const n = def.buckets.length;
  const bytes = (s: string) => Buffer.byteLength(s, 'utf8');
  const problems: string[] = [];
  if (n < MIN_BUCKETS || n > MAX_BUCKETS) problems.push(`${n} buckets; the program takes ${MIN_BUCKETS}..=${MAX_BUCKETS}`);
  if (!def.chainTitle || bytes(def.chainTitle) > MAX_TITLE_LEN) problems.push(`title is ${bytes(def.chainTitle ?? '')} bytes (1..=${MAX_TITLE_LEN})`);
  if (bytes(def.unit) > MAX_UNIT_LEN) problems.push(`unit "${def.unit}" is over ${MAX_UNIT_LEN} bytes`);
  if (bytes(def.eventId) > MAX_SOURCE_EVENT_LEN) problems.push(`source event is over ${MAX_SOURCE_EVENT_LEN} bytes`);
  if (def.decimals > MAX_DECIMALS) problems.push(`decimals ${def.decimals} > ${MAX_DECIMALS}`);
  const lower = def.buckets.map((b, i): bigint => {
    if (b.lower !== null) return BigInt(b.lower);
    if (i !== 0) problems.push(`bucket ${i} "${b.label}" has no lower edge`);
    return I64_MIN;
  });
  for (let i = 1; i < n; i++) if (!(lower[i]! > lower[i - 1]!)) problems.push(`lower edges not strictly increasing at bucket ${i} "${def.buckets[i]!.label}"`);
  const resultAccounts = def.buckets.map((b, i) => {
    if (!b.resultAccount) {
      problems.push(`bucket ${i} "${b.label}" has no result account (re-run discover with a funded --hash-owner)`);
      return PublicKey.default;
    }
    if (b.marketIdHash && deriveMarketResultAddress(b.marketIdHash).toBase58() !== b.resultAccount) problems.push(`bucket ${i} "${b.label}": result account is not the PDA of its marketIdHash`);
    return new PublicKey(b.resultAccount);
  });
  if (new Set(resultAccounts.map((a) => a.toBase58())).size !== n) problems.push('result accounts are not unique');
  if (def.closeTs - now < MIN_LEAD_SEC) problems.push(`closes ${def.closeTime}: less than ${MIN_LEAD_SEC / 60} minutes from now`);
  const settleWindow = Math.round(Number(args['settle-days']) * 86_400);
  if (!(settleWindow >= MIN_SETTLE_WINDOW_SECS && settleWindow <= MAX_SETTLE_WINDOW_SECS)) problems.push(`--settle-days must be within ${MIN_SETTLE_WINDOW_SECS / 86_400}..${MAX_SETTLE_WINDOW_SECS / 86_400}`);
  const quoteAge = Number(args['quote-age']);
  if (!(Number.isInteger(quoteAge) && quoteAge >= 5 && quoteAge <= MAX_QUOTE_MAX_AGE_SECS)) problems.push(`--quote-age must be a whole number of seconds within 5..${MAX_QUOTE_MAX_AGE_SECS}`);
  const cap = BigInt(Math.round(Number(args.cap) * 1e6));
  if (!(cap > 0n)) problems.push('--cap must be a positive USDC amount');
  if (problems.length) fail(`refusing ${def.eventId}:\n  ${problems.join('\n  ')}`);

  // ---------------------------------------------------------------- cluster state
  const programId = new PublicKey(args.program ?? BALLPARK_PROGRAM_ID);
  const connection = new Connection(args.rpc ?? rpcUrl(cluster), 'confirmed');
  let config: ConfigAccount | null = null;
  try {
    const info = await connection.getAccountInfo(configPda(programId));
    if (info) config = decodeConfig(info.data);
  } catch (e) {
    console.log(`could not read the Ballpark config on ${cluster}: ${(e as Error).message}`);
  }
  const regPath = resolve(root, args.registry!);
  const reg = readRegistry(regPath);
  const sameDeployment = (m: { cluster?: string; programId?: string }) => m.cluster === cluster && m.programId === programId.toBase58();

  let marketId: bigint;
  if (args.resume !== undefined) marketId = BigInt(args.resume);
  else if (!dry) marketId = config?.marketCount ?? fail(`no Ballpark config at ${configPda(programId).toBase58()} on ${cluster}: deploy the program and run init_config first`);
  else {
    // A plan only: the real id is config.market_count when the market is created. Keep one market key per event.
    const mine = reg.markets.find((m) => sameDeployment(m) && m.status === 'planned' && m.eventId === def.eventId && typeof m.id === 'number');
    let id = mine ? BigInt(mine.id!) : (config?.marketCount ?? 0n);
    const taken = new Set(reg.markets.filter((m) => sameDeployment(m) && m.eventId !== def.eventId).map((m) => m.market));
    while (taken.has(marketPda(id, programId).toBase58())) id++;
    marketId = id;
    if (!config) console.log(`no Ballpark config on ${cluster} (program not deployed or not initialised): planning as market id ${marketId}`);
  }
  const market = marketPda(marketId, programId);

  let adminKp: Keypair | null = null;
  let admin: PublicKey;
  if (dry) admin = config?.admin ?? new PublicKey(DEPLOYER_PUBKEY);
  else {
    const path = resolve(args.admin ?? process.env.ADMIN_KEYPAIR ?? resolve(KEYS_DIR, 'deployer.json'));
    adminKp = readKeypair(path);
    admin = adminKp.publicKey;
    console.log(`admin ${admin.toBase58()} (keypair read from ${path}; only the public key is printed)`);
  }

  // ---------------------------------------------------------------- transactions
  let txs: TransactionInstruction[][];
  let names: string[];
  if (args.resume !== undefined) {
    const info = (await connection.getAccountInfo(market)) ?? fail(`market ${marketId} (${market.toBase58()}) does not exist on ${cluster}`);
    const m = decodeMarket(info.data);
    if (m.sourceEvent !== def.eventId || m.numBuckets !== n) fail(`market ${marketId} is ${m.sourceEvent} with ${m.numBuckets} buckets, not ${def.eventId} with ${n}`);
    m.lower.forEach((l, i) => {
      if (l !== lower[i] || !m.resultAccounts[i]!.equals(resultAccounts[i]!)) fail(`bucket ${i} on chain differs from the definition`);
    });
    txs = [];
    names = [];
    for (let s = m.lower.length; s < n; s += ADD_PER_TX) {
      const e = Math.min(n, s + ADD_PER_TX);
      txs.push([addBucketsIx({ admin, market, start: s, lower: lower.slice(s, e), resultAccounts: resultAccounts.slice(s, e), programId })]);
      names.push(`add_buckets ${s}..${e - 1}`);
    }
    if (!txs.length) console.log(`market ${marketId} already has all ${n} buckets`);
  } else {
    txs = createMarketTransactions({
      admin,
      marketId,
      programId,
      def: {
        title: def.chainTitle,
        unit: def.unit,
        sourceEvent: def.eventId,
        decimals: def.decimals,
        lower,
        resultAccounts,
        cap,
        closeTs: BigInt(def.closeTs),
        settleDeadline: BigInt(def.closeTs + settleWindow),
        fees: { quoteMaxAgeSecs: quoteAge, ...(args['max-trade'] ? { maxTradeShares: BigInt(Math.round(Number(args['max-trade']) * 1e6)) } : {}) },
      },
    });
    names = txs.map((_, i) => (i === 0 ? 'create_market' : 'add_buckets'));
  }

  const edge = (b: (typeof def.buckets)[number], i: number) => (i === 0 && b.lower === null ? 'i64::MIN' : String(lower[i]));
  console.log(`${def.eventId} "${def.chainTitle}" (${def.kind})`);
  console.log(`  -> market id ${marketId} = ${market.toBase58()} on ${cluster}, program ${programId.toBase58()}`);
  console.log(`  ${n} buckets "${def.buckets[0]!.label}" .. "${def.buckets.at(-1)!.label}", lower edges ${edge(def.buckets[0]!, 0)}, ${lower.slice(1, 4).join(', ')}, ... ${lower.at(-1)} (x10^-${def.decimals} ${def.unit || 'units'})`);
  console.log(`  cap ${args.cap} USDC, close ${def.closeTime}, settle deadline close + ${settleWindow / 86_400} days, prices valid ${quoteAge} s, admin ${admin.toBase58()}`);
  for (const [i, ixs] of txs.entries()) {
    const size = new Transaction({ feePayer: admin, recentBlockhash: PublicKey.default.toBase58() }).add(...ixs).serialize({ requireAllSignatures: false, verifySignatures: false }).length;
    console.log(`  tx ${i + 1}/${txs.length} ${names[i]}: ${size} bytes${size > TX_LIMIT ? `  > ${TX_LIMIT}: TOO LARGE` : ''}`);
    if (size > TX_LIMIT) fail('a transaction does not fit; nothing was sent');
  }

  function record(status: 'planned' | 'created', signature?: string) {
    const entry = listedFromDefinition(def, market.toBase58(), { id: Number(marketId), status, cluster, programId: programId.toBase58(), createdAt: new Date().toISOString(), ...(signature ? { signature } : {}) });
    const markets = reg.markets.filter((m) => m.market !== entry.market && !(sameDeployment(m) && m.status === 'planned' && m.eventId === def.eventId));
    mkdirSync(dirname(regPath), { recursive: true });
    writeFileSync(regPath, JSON.stringify({ updatedAt: new Date().toISOString(), markets: [...markets, entry] }, null, 1) + '\n');
    console.log(`recorded ${status} market ${entry.market} (${def.eventId}) in ${regPath}`);
  }

  if (dry) {
    console.log('dry run: no key read, nothing signed, nothing sent');
    record('planned');
    return 0;
  }

  // ---------------------------------------------------------------- send
  if (!config) fail('no Ballpark config on this cluster');
  if (!config!.admin.equals(admin)) fail(`${admin.toBase58()} is not the Ballpark admin (${config!.admin.toBase58()})`);
  if (args.resume === undefined) {
    const vault = await connection.getAccountInfo(vaultPda(programId));
    const free = vault ? decodeTokenAmount(vault.data) - config!.locked : 0n;
    if (free < cap) fail(`the vault has ${Number(free) / 1e6} USDC free; a cap of ${args.cap} USDC needs that much (deposit first)`);
  }
  let first: string | undefined;
  for (const [i, ixs] of txs.entries()) {
    const r = await sendIxs(connection, ixs, adminKp!);
    if (!r.ok) {
      if (first) record('created', first);
      fail(`tx ${i + 1}/${txs.length} ${names[i]} failed: ${r.error}${first || args.resume !== undefined ? `\n  finish with: npx tsx scripts/create-market.ts --event ${def.eventId} --cluster ${cluster} --resume ${marketId}` : ''}`);
    }
    if (r.ok) {
      first ??= r.signature;
      console.log(`  sent tx ${i + 1}/${txs.length} ${names[i]}: ${r.signature}`);
    }
  }
  record('created', first);
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    console.error(e instanceof Refusal ? `create-market: ${e.message}` : e);
    process.exitCode = 1;
  },
);
