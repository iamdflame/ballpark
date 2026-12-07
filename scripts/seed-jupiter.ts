// Make sure Jupiter Prediction will write a result for every bracket of a ladder Ballpark lists.
// Jupiter writes a bracket's result account only if that bracket was traded on Jupiter (evidence/SETTLEMENT.md). For
// each bracket that no transaction has ever touched, this buys the $5 minimum of NO on Jupiter with the operator's
// wallet, waits for Jupiter to fill it, and sells it straight back (unless --hold). At most $5 is out at any moment.
//   npx tsx scripts/seed-jupiter.ts --event POLY-1509647 [--dry-run] [--hold] [--payer <keypair path>] [--rpc <url>]
//        [--max-brackets 40] [--catalogue data/catalogue.json]
// --dry-run sends nothing and needs no key: it lists the brackets that need a trade.
// The payer (--payer, else SEED_KEYPAIR, else ../.keys/deployer.json) must hold $5 of USDC and a little SOL; only its
// public key is printed. It must not be the price signer.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Connection, type Keypair, PublicKey, VersionedTransaction } from '@solana/web3.js';
import { deriveMarketResultAddress, type MarketDefinition, MIN_ORDER_MICRO_USD, requestJson, USDC_MINT } from '@ballpark/sdk';
import { CLUSTERS, KEYS_DIR, readKeypair } from './lib/solana.ts';

const { values: args } = parseArgs({
  options: {
    event: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    hold: { type: 'boolean', default: false },
    payer: { type: 'string' },
    rpc: { type: 'string', default: CLUSTERS.mainnet },
    'max-brackets': { type: 'string', default: '40' },
    catalogue: { type: 'string', default: 'data/catalogue.json' },
  },
});
const API = 'https://lite-api.jup.ag/prediction/v1';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type JupPosition = { pubkey: string; marketId: string; isYes: boolean; contracts: string; contractsMicro?: string };

async function positionsOf(owner: string): Promise<JupPosition[]> {
  const r = await requestJson<{ data?: JupPosition[] }>(`${API}/positions?${new URLSearchParams({ ownerPubkey: owner })}`, { timeoutMs: 15_000, retries: 2 });
  return r.data.data ?? [];
}

/** Sign Jupiter's unsigned transaction with the payer, send it, and wait for confirmation. */
async function signAndSend(connection: Connection, payer: Keypair, txBase64: string): Promise<string> {
  const tx = VersionedTransaction.deserialize(Buffer.from(txBase64, 'base64'));
  if (!tx.message.staticAccountKeys[0]!.equals(payer.publicKey)) throw new Error('Jupiter built a transaction whose fee payer is not our payer; refusing to sign');
  tx.sign([payer]);
  const sig = await connection.sendRawTransaction(tx.serialize(), { maxRetries: 3 });
  const bh = await connection.getLatestBlockhash('confirmed');
  const res = await connection.confirmTransaction({ signature: sig, ...bh }, 'confirmed');
  if (res.value.err) throw new Error(`transaction ${sig} failed: ${JSON.stringify(res.value.err)}`);
  return sig;
}

async function main(): Promise<number> {
  if (!args.event) {
    console.error('--event <eventId> is required');
    return 1;
  }
  const root = resolve(import.meta.dirname, '..');
  const cat = JSON.parse(readFileSync(resolve(root, args.catalogue!), 'utf8')) as { markets: MarketDefinition[] };
  const def = cat.markets.find((m) => m.eventId === args.event);
  if (!def) {
    console.error(`${args.event} is not in ${args.catalogue}`);
    return 1;
  }
  const connection = new Connection(args.rpc!, 'confirmed');

  // 1. Which brackets has nobody ever traded on Jupiter? (Jupiter's order instructions pass the result address.)
  const todo: { label: string; marketId: string; result: PublicKey }[] = [];
  for (const b of def.buckets) {
    if (!b.marketIdHash || !b.marketId) {
      console.log(`${b.label.padEnd(12)} no Jupiter market id in the catalogue: skipped`);
      continue;
    }
    const result = deriveMarketResultAddress(b.marketIdHash);
    const sigs = await connection.getSignaturesForAddress(result, { limit: 1 });
    console.log(`${b.label.padEnd(12)} ${sigs.length ? 'traded on Jupiter already' : 'never traded on Jupiter: needs one trade'}`);
    if (!sigs.length) todo.push({ label: b.label, marketId: b.marketId, result });
    await sleep(150);
  }
  console.log(`${def.eventId}: ${todo.length} of ${def.buckets.length} brackets need a trade`);
  if (args['dry-run'] || !todo.length) return 0;
  if (todo.length > Number(args['max-brackets'])) {
    console.error(`${todo.length} brackets is more than --max-brackets ${args['max-brackets']}; nothing sent`);
    return 1;
  }

  // 2. One bracket at a time: buy $5 of NO, wait for the fill, sell it all back.
  const payer = readKeypair(args.payer ?? process.env.SEED_KEYPAIR ?? resolve(KEYS_DIR, 'deployer.json'));
  const owner = payer.publicKey.toBase58();
  console.log(`payer ${owner}`);
  let failures = 0;
  for (const t of todo) {
    try {
      const buy = await requestJson<{ transaction?: string }>(`${API}/orders`, {
        method: 'POST',
        timeoutMs: 20_000,
        body: { ownerPubkey: owner, marketId: t.marketId, isYes: false, isBuy: true, depositAmount: MIN_ORDER_MICRO_USD, depositMint: USDC_MINT },
      });
      if (!buy.data.transaction) throw new Error('Jupiter returned no transaction for the buy');
      const buySig = await signAndSend(connection, payer, buy.data.transaction);
      let pos: JupPosition | undefined;
      for (let k = 0; k < 30 && !(pos && Number(pos.contracts) > 0); k++) {
        await sleep(2_000);
        pos = (await positionsOf(owner)).find((p) => p.marketId === t.marketId && !p.isYes);
      }
      if (!pos || !(Number(pos.contracts) > 0)) throw new Error(`bought (${buySig}) but no filled NO position appeared within 60 s`);
      const touched = (await connection.getSignaturesForAddress(t.result, { limit: 5 })).length;
      let sellSig = '';
      if (!args.hold) {
        const sell = await requestJson<{ transaction?: string }>(`${API}/orders`, {
          method: 'POST',
          timeoutMs: 20_000,
          body: { ownerPubkey: owner, positionPubkey: pos.pubkey, isBuy: false, contracts: pos.contractsMicro ?? pos.contracts },
        });
        if (!sell.data.transaction) throw new Error('Jupiter returned no transaction for the sell');
        sellSig = await signAndSend(connection, payer, sell.data.transaction);
      }
      console.log(`${t.label.padEnd(12)} bought NO ${buySig.slice(0, 12)}…${sellSig ? `, sold ${sellSig.slice(0, 12)}…` : ', held'}; result address now referenced by ${touched} transaction(s)`);
    } catch (e) {
      failures++;
      console.log(`${t.label.padEnd(12)} FAILED: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return failures ? 1 : 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  },
);
