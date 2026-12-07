// Which brackets of a ladder will Jupiter Prediction write a result for?
// Jupiter writes a bracket's result account when it owes someone a payout there (evidence/SETTLEMENT.md), so a bracket
// that nobody holds YES in on Jupiter may never get a YES result, and a Ballpark market whose winning bracket has none
// is voided at its deadline. Read-only: for every bracket of one catalogue event this reports the result account (if
// Jupiter has written it) and the open Jupiter positions in that bracket, read straight from Solana mainnet.
//   npx tsx scripts/result-coverage.ts --event POLY-1509647 [--catalogue data/catalogue.json] [--rpc <url>] [--json <out.json>]

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Connection, type PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import { deriveMarketResultAddress, JUPITER_PREDICTION_PROGRAM_ID, type MarketDefinition, parseMarketResult } from '@ballpark/sdk';
import { CLUSTERS } from './lib/solana.ts';

const { values: args } = parseArgs({
  options: {
    event: { type: 'string' },
    catalogue: { type: 'string', default: 'data/catalogue.json' },
    rpc: { type: 'string', default: CLUSTERS.mainnet },
    json: { type: 'string' },
  },
});

// Jupiter's Position account (IDL v0.10.0): discriminator, owner (32), market_id (u32 length + 32 ASCII), is_yes (bool),
// payout_claimed (bool), payout_claimed_usd (u64), opened_at (i64), contracts (u64), ...
const POSITION_DISC = createHash('sha256').update('account:Position').digest().subarray(0, 8);
const MARKET_ID_AT = 44;
const IS_YES_AT = 76;
const CONTRACTS_AT = 94;
const OUTCOME = ['NO', 'YES', 'SPLIT', 'REFUND'];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<number> {
  if (!args.event) {
    console.error('--event <eventId> is required (see data/catalogue.txt)');
    return 1;
  }
  const root = resolve(import.meta.dirname, '..');
  const cat = JSON.parse(readFileSync(resolve(root, args.catalogue!), 'utf8')) as { generatedAt: string; markets: MarketDefinition[] };
  const def = cat.markets.find((m) => m.eventId === args.event);
  if (!def) {
    console.error(`${args.event} is not in ${args.catalogue} (generated ${cat.generatedAt})`);
    return 1;
  }
  const connection = new Connection(args.rpc!, 'confirmed');
  const buckets = def.buckets.map((b) => ({ label: b.label, hash: b.marketIdHash ?? null, address: b.marketIdHash ? deriveMarketResultAddress(b.marketIdHash) : null }));
  const known = buckets.filter((b): b is { label: string; hash: string; address: PublicKey } => b.address !== null);
  const infos = await connection.getMultipleAccountsInfo(known.map((b) => b.address));

  const rows = [];
  for (const [i, b] of buckets.entries()) {
    const row = { bracket: b.label, resultAccount: b.address?.toBase58() ?? null, result: null as string | null, yesHolders: 0, yesContracts: 0n, noHolders: 0 };
    if (b.hash && b.address) {
      const info = infos[known.findIndex((k) => k.hash === b.hash)];
      if (info) {
        const r = parseMarketResult(info.data);
        row.result = info.owner.equals(JUPITER_PREDICTION_PROGRAM_ID) && r ? (OUTCOME[r.outcome] ?? `outcome ${r.outcome}`) : 'not a Jupiter result';
      }
      const positions = await connection.getProgramAccounts(JUPITER_PREDICTION_PROGRAM_ID, {
        dataSlice: { offset: IS_YES_AT, length: CONTRACTS_AT + 8 - IS_YES_AT },
        filters: [{ memcmp: { offset: 0, bytes: bs58.encode(POSITION_DISC) } }, { memcmp: { offset: MARKET_ID_AT, bytes: bs58.encode(Buffer.from(b.hash, 'ascii')) } }],
      });
      for (const p of positions) {
        const contracts = p.account.data.readBigUInt64LE(CONTRACTS_AT - IS_YES_AT);
        if (contracts === 0n) continue;
        if (p.account.data[0] === 1) {
          row.yesHolders++;
          row.yesContracts += contracts;
        } else row.noHolders++;
      }
      await sleep(250);
    }
    rows.push(row);
    console.log(
      `${String(i).padStart(2)} ${b.label.padEnd(12)} result ${(row.result ?? 'none written').padEnd(12)} YES holders ${String(row.yesHolders).padStart(3)}  NO holders ${String(row.noHolders).padStart(3)}${row.yesHolders === 0 ? '   <- no YES holder: no result guaranteed' : ''}`,
    );
  }
  const uncovered = rows.filter((r) => r.yesHolders === 0 && r.result === null).length;
  console.log(`${def.eventId} "${def.chainTitle}": ${rows.length} brackets, ${rows.filter((r) => r.result).length} with a result written, ${uncovered} open with no YES holder on Jupiter (${new Date().toISOString()})`);
  if (args.json) writeFileSync(args.json, JSON.stringify({ at: new Date().toISOString(), event: def.eventId, rows }, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 1));
  return 0;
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
