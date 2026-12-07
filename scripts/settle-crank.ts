// Settle Ballpark markets from Jupiter Prediction results. Idempotent and safe on a timer: it sends only what
// planSettlement (packages/sdk/src/settlement.ts, a mirror of the program's settle / void_expired checks) says the
// program will accept, and a market already settled or voided is skipped.
//   npx tsx scripts/settle-crank.ts [--cluster localnet|devnet|mainnet|<rpc url>] [--program <id>] [--market <pubkey> ...]
//        [--dry-run] [--payer <fee payer keypair path>] [--result-rpc <url>]
//   npx tsx scripts/settle-crank.ts --check-event POLY-831375
//        read-only: what the crank would do for one Jupiter event, using its real result accounts on mainnet, as if a
//        Ballpark market followed it (no Ballpark market or key needed).
// For each open, complete Market past close_ts:
//   1. Jupiter's API names the source event's resolved bracket (result "yes"); it is mapped to a bucket through the
//      result account recorded on the market (Jupiter's marketResultPubkey, or the PDA of the bracket's marketIdHash).
//   2. Every bucket's result account is read on the market's own cluster, where `settle` reads it, and judged as the
//      program will: owner Jupiter Prediction, address re-derives from the stored market_id, claims enabled,
//      settlement time passed. Final YES -> settle(bucket); Split/Refund -> settle(bucket) (voids); NO -> nothing.
//      If the API's YES bracket and the chain's disagree, nothing is sent.
//   3. Still open past settle_deadline with no final YES -> void_expired.
// Jupiter writes results on mainnet only: for a market on devnet or localnet the result accounts must be cloned from
// mainnet first. The crank then says so (it reads them from --result-rpc to show their state) and sends nothing.
// The fee payer (--payer <path>, else CRANK_KEYPAIR, else ../.keys/deployer.json; --keypair is an alias of --payer) signs
// only these permissionless instructions; only its public key is printed. It must not be the price signer: that key
// stays on the price server alone, so the crank refuses to send with config.price_signer as its fee payer.

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { type AccountInfo, Connection, type Keypair, PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import { buildLadder, deriveMarketResultAddress, type JupEvent, JupiterClient, planSettlement, readRegistry, type ResultRead, type SettlementPlan } from '@ballpark/sdk';
import { BALLPARK_PROGRAM_ID, configPda, decodeConfig, decodeMarket, MARKET_DISCRIMINATOR, MARKET_OFFSETS, type MarketAccount, settleIx, STATUS_OPEN, voidExpiredIx } from '@ballpark/sdk/program/index';
import { CLUSTERS, KEYS_DIR, readKeypair, rpcUrl, sendIxs } from './lib/solana.ts';

const { values: args } = parseArgs({
  options: {
    cluster: { type: 'string', default: 'devnet' },
    program: { type: 'string' },
    market: { type: 'string', multiple: true },
    'dry-run': { type: 'boolean', default: false },
    payer: { type: 'string' },
    keypair: { type: 'string' },
    'result-rpc': { type: 'string', default: CLUSTERS.mainnet },
    registry: { type: 'string', default: 'data/markets.json' },
    'check-event': { type: 'string' },
  },
});
const root = resolve(import.meta.dirname, '..');
const cluster = args.cluster!;
const now = Math.floor(Date.now() / 1000);
const jupiter = new JupiterClient();
const resultConn = new Connection(args['result-rpc']!, 'confirmed');
const hashCachePath = resolve(root, 'data/hash-cache.json');
const hashCache: Record<string, string> = existsSync(hashCachePath) ? JSON.parse(readFileSync(hashCachePath, 'utf8')) : {};
const toRead = (a: AccountInfo<Buffer> | null): ResultRead | null => (a ? { owner: a.owner, data: a.data } : null);
const fmtTs = (s: bigint | number) => new Date(Number(s) * 1000).toISOString().slice(0, 16).replace('T', ' ');

/** The event's YES brackets, as result account addresses (Jupiter's own, else the PDA of a known marketIdHash). */
function apiYes(ev: JupEvent): { marketId: string; label: string; address: string | null }[] {
  return (ev.markets ?? [])
    .filter((m) => m.result === 'yes')
    .map((m) => {
      const hash = hashCache[m.marketId];
      return { marketId: m.marketId, label: m.title, address: m.marketResultPubkey ?? (hash ? deriveMarketResultAddress(hash).toBase58() : null) };
    });
}

function printPlan(plan: SettlementPlan, labels?: string[]) {
  const name = (i: number) => (labels?.[i] ? `${i} "${labels[i]}"` : String(i));
  const states = plan.buckets.reduce<Record<string, number>>((a, b) => ((a[b.state] = (a[b.state] ?? 0) + 1), a), {});
  if (plan.buckets.length) console.log(`    result accounts: ${JSON.stringify(states)}`);
  for (const b of plan.buckets.filter((x) => x.state !== 'no' && x.state !== 'absent')) console.log(`      bucket ${name(b.bucket)} ${b.address}: ${b.state}${b.detail ? ` (${b.detail})` : ''}`);
  if (plan.action === 'settle') console.log(`    -> settle(bucket ${name(plan.bucket)}) with result ${plan.result.toBase58()} (${plan.outcome === 'yes' ? 'settles: that bucket wins' : `${plan.outcome}: voids, refunds at cost basis`})`);
  else console.log(`    -> ${plan.action === 'none' ? 'nothing to do' : plan.action}: ${plan.reason}`);
}

// ------------------------------------------------------------------ read-only check of one Jupiter event
async function checkEvent(eventId: string): Promise<number> {
  const ev = await jupiter.getEvent(eventId);
  const markets = ev.markets ?? [];
  let order = markets.map((_, i) => i);
  try {
    order = buildLadder(markets.map((m) => m.title), { title: ev.metadata?.title }).buckets.map((b) => b.index);
  } catch (e) {
    console.log(`  labels do not form a ladder (${(e as Error).message}); keeping Jupiter's order`);
  }
  const ms = order.map((i) => markets[i]!);
  const addrs = ms.map((m) => m.marketResultPubkey ?? (hashCache[m.marketId] ? deriveMarketResultAddress(hashCache[m.marketId]!).toBase58() : null));
  console.log(`${ev.eventId} "${ev.metadata?.title}": ${ms.length} brackets, ${addrs.filter(Boolean).length} with a known result account; reading them on ${args['result-rpc']}`);
  if (addrs.some((a) => !a)) console.log(`  unknown result account for: ${ms.filter((_, i) => !addrs[i]).map((m) => m.title).join(', ')} (run discover to cache their hashes)`);
  const known = addrs.map((a) => (a ? new PublicKey(a) : PublicKey.default));
  const infos = await resultConn.getMultipleAccountsInfo(known);
  const closeTs = Math.min(...ms.map((m) => m.closeTime ?? Infinity).filter(Number.isFinite), now);
  const plan = planSettlement(
    { status: STATUS_OPEN, numBuckets: ms.length, closeTs: BigInt(closeTs), settleDeadline: BigInt(closeTs + 14 * 86_400), resultAccounts: known },
    infos.map((a, i) => (addrs[i] ? toRead(a) : null)),
    now,
  );
  const yes = apiYes(ev);
  console.log(`  Jupiter API: ${yes.length ? yes.map((y) => `"${y.label}" (${y.marketId}) resolved YES, result ${y.address}`).join('; ') : 'no bracket resolved YES yet'}`);
  printPlan(plan, ms.map((m) => m.title));
  const agree = plan.action !== 'settle' || plan.outcome !== 'yes' || yes.some((y) => y.address === plan.result.toBase58());
  console.log(`  API and chain agree: ${agree}`);
  return agree ? 0 : 1;
}

// ------------------------------------------------------------------ the crank
async function crank(): Promise<number> {
  const programId = new PublicKey(args.program ?? BALLPARK_PROGRAM_ID);
  const connection = new Connection(rpcUrl(cluster), 'confirmed');
  const dry = args['dry-run']!;
  let payer: Keypair | null = null;
  if (!dry) {
    const path = resolve(args.payer ?? args.keypair ?? process.env.CRANK_KEYPAIR ?? resolve(KEYS_DIR, 'deployer.json'));
    payer = readKeypair(path);
    console.log(`fee payer ${payer.publicKey.toBase58()} (keypair read from ${path}; only the public key is printed)`);
  }

  async function openMarkets(): Promise<{ address: PublicKey; m: MarketAccount }[]> {
    let keys: PublicKey[] | null = args.market?.map((x) => new PublicKey(x)) ?? null;
    if (!keys) {
      try {
        const accs = await connection.getProgramAccounts(programId, {
          filters: [{ memcmp: { offset: 0, bytes: bs58.encode(MARKET_DISCRIMINATOR) } }, { memcmp: { offset: MARKET_OFFSETS.status, bytes: bs58.encode([STATUS_OPEN]) } }],
        });
        return accs.map((a) => ({ address: a.pubkey, m: decodeMarket(a.account.data) }));
      } catch (e) {
        console.log(`getProgramAccounts failed on ${cluster} (${(e as Error).message}); using the registry's created markets`);
        keys = readRegistry(resolve(root, args.registry!)).markets.filter((x) => x.status === 'created' && x.cluster === cluster && (!x.programId || x.programId === programId.toBase58())).map((x) => new PublicKey(x.market));
      }
    }
    const infos = keys.length ? await connection.getMultipleAccountsInfo(keys) : [];
    return infos.flatMap((info, i) => {
      if (!info || !info.owner.equals(programId)) {
        console.log(`  ${keys![i]!.toBase58()}: not a Ballpark market on ${cluster}`);
        return [];
      }
      return [{ address: keys![i]!, m: decodeMarket(info.data) }];
    });
  }

  const programInfo = await connection.getAccountInfo(programId);
  if (!programInfo) {
    console.log(`program ${programId.toBase58()} is not deployed on ${cluster}: nothing to settle`);
    return 0;
  }
  const configInfo = await connection.getAccountInfo(configPda(programId));
  if (payer && configInfo && decodeConfig(configInfo.data).priceSigner.equals(payer.publicKey)) {
    console.log(`the fee payer ${payer.publicKey.toBase58()} is the price signer (config.price_signer): give the crank its own key with --payer`);
    return 1;
  }
  const markets = await openMarkets();
  console.log(`${markets.length} market(s) to look at on ${cluster} (program ${programId.toBase58()}), now ${fmtTs(now)} UTC${dry ? ', dry run' : ''}`);
  let sent = 0;
  let alerts = 0;
  for (const { address, m } of markets) {
    console.log(`  #${m.id} ${address.toBase58()} ${m.sourceEvent} "${m.title}"`);
    if (m.status !== STATUS_OPEN) {
      console.log(`    already ${m.status === 1 ? 'settled' : 'voided'}`);
      continue;
    }
    if (m.resultAccounts.length !== m.numBuckets) {
      console.log(`    buckets not all added (${m.resultAccounts.length}/${m.numBuckets}): create-market --resume ${m.id}`);
      continue;
    }
    if (BigInt(now) < m.closeTs) {
      console.log(`    trading until ${fmtTs(m.closeTs)} UTC`);
      continue;
    }
    const reads = (await connection.getMultipleAccountsInfo(m.resultAccounts)).map(toRead);
    let plan = planSettlement(m, reads, now);
    let ev: JupEvent | null = null;
    try {
      ev = await jupiter.getEvent(m.sourceEvent);
    } catch (e) {
      console.log(`    Jupiter API unavailable (${(e as Error).message}); deciding from chain data alone`);
    }
    const yes = ev ? apiYes(ev) : [];
    if (ev) console.log(`    Jupiter API: ${yes.length ? yes.map((y) => `"${y.label}" resolved YES`).join('; ') : 'no bracket resolved YES yet'}`);
    if (ev && plan.action === 'settle' && plan.outcome === 'yes') {
      const { bucket, result, buckets } = plan;
      if (!yes.some((y) => y.address === result.toBase58()))
        plan = { action: 'alert', reason: `chain says bucket ${bucket} is YES but the API's YES bracket is ${yes.map((y) => y.label).join(', ') || 'none'}`, buckets };
    }
    printPlan(plan);
    const absent = plan.buckets.filter((b) => b.state === 'absent');
    if (plan.action === 'none' && absent.length && cluster !== 'mainnet') {
      // Results live on mainnet: show their state there, so the operator knows whether cloning them would settle.
      const main = planSettlement(m, (await resultConn.getMultipleAccountsInfo(m.resultAccounts)).map(toRead), now);
      if (main.action === 'settle') console.log(`    on mainnet the result is final (bucket ${main.bucket}, ${main.outcome}): clone ${main.result.toBase58()} to ${cluster} to settle here`);
    }
    if (plan.action === 'alert') alerts++;
    if (plan.action !== 'settle' && plan.action !== 'void_expired') continue;
    const ix = plan.action === 'settle' ? settleIx({ market: address, bucket: plan.bucket, result: plan.result, programId }) : voidExpiredIx({ market: address, programId });
    if (dry) {
      console.log(`    dry run: would send ${plan.action}`);
      continue;
    }
    const r = await sendIxs(connection, [ix], payer!);
    if (r.ok) {
      sent++;
      console.log(`    sent ${plan.action}: ${r.signature}`);
    } else if (r.name === 'MarketNotOpen') console.log('    already settled by someone else (MarketNotOpen)');
    else console.log(`    ${plan.action} failed: ${r.error}`);
  }
  console.log(`done: ${sent} sent, ${alerts} alert(s)`);
  return alerts ? 2 : 0;
}

// No process.exit: on Windows it can trip a libuv assertion while fetch sockets are closing.
(args['check-event'] ? checkEvent(args['check-event']) : crank()).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    console.error(e);
    process.exitCode = 1;
  },
);
