// Checks the test network's own two parts against a local chain set up by scripts/launch-devnet.ts --cluster localnet:
// play money reaches a new wallet once, and a finished question's answer is copied from Jupiter and settles its market.
//   (env as launch-devnet.ts prints it)  npx tsx app/scripts/rehearse-testnet.ts <registry.json>
// It opens one market on a question that has already finished at its source, closing in 40 seconds, and then runs the
// same code /api/faucet and /api/relay run.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Connection, Keypair, PublicKey } from '@solana/web3.js';
import { deriveMarketResultAddress, type ListedMarket } from '../../packages/sdk/src/index.ts';
import * as bp from '../../packages/sdk/src/program/index.ts';
import { KEYS_DIR, readKeypair, sendIxs } from '../../scripts/lib/solana.ts';

const here = dirname(fileURLToPath(import.meta.url));
const dataFile = resolve(here, '..', 'src', 'data', 'markets.json');
const kept = readFileSync(dataFile, 'utf8');
const conn = new Connection(process.env.SOLANA_RPC_URL!, 'confirmed');
const admin = readKeypair(join(KEYS_DIR, 'deployer.json'));
let failures = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`);
};

const EVENT = 'POLY-1501418'; // Elon Musk # tweets, 5 to 7 December: it landed in 115–139
const api = (await (await fetch(`https://lite-api.jup.ag/prediction/v1/events/${EVENT}`)).json()) as { data?: { markets: { marketId: string; title: string; result: string }[] }; markets?: { marketId: string; title: string; result: string }[] };
const rows = (api.data?.markets ?? api.markets!).map((m) => ({ ...m, low: /^</.test(m.title) ? null : Number(m.title.match(/\d+/)![0]) })).sort((a, b) => (a.low ?? -1) - (b.low ?? -1));
// ids no account exists for on mainnet, so this exercises the path where Jupiter wrote no account for the winner
const ids = rows.map((r) => createHash('md5').update(`rehearsal:${r.marketId}`).digest('hex'));
const config = bp.decodeConfig((await conn.getAccountInfo(bp.configPda()))!.data);
const closeTs = Math.floor(Date.now() / 1000) + 40;
const market = bp.marketPda(config.marketCount);
for (const ixs of bp.createMarketTransactions({
  admin: admin.publicKey,
  marketId: config.marketCount,
  def: { title: 'Rehearsal: Elon Musk posts, Dec 5-7', unit: 'posts', sourceEvent: EVENT, decimals: 0, lower: rows.map((r) => (r.low === null ? -(2n ** 63n) : BigInt(r.low))), resultAccounts: ids.map((h) => deriveMarketResultAddress(h)), cap: 5_000_000_000n, closeTs: BigInt(closeTs) },
})) {
  const r = await sendIxs(conn, ixs, admin);
  if (!r.ok) throw new Error(r.error);
}
const entry: ListedMarket = { market: market.toBase58(), id: Number(config.marketCount), eventId: EVENT, status: 'created', cluster: 'localnet', programId: bp.BALLPARK_PROGRAM_ID.toBase58(), title: 'rehearsal', numBuckets: rows.length, closeTs, buckets: rows.map((r, i) => ({ marketId: r.marketId, label: r.title, marketIdHash: ids[i], resultAccount: deriveMarketResultAddress(ids[i]!).toBase58() })) };
const reg = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as { markets: ListedMarket[] };
writeFileSync(dataFile, JSON.stringify({ markets: [...reg.markets, entry] }));
try {
  const { playMoney, relayResults } = await import('../src/server/testnet.ts');
  const newcomer = Keypair.generate().publicKey;
  const first = await playMoney(newcomer);
  const ata = bp.associatedTokenAddress(newcomer, config.usdcMint);
  const usdc = bp.decodeTokenAmount((await conn.getAccountInfo(ata))!.data);
  check(first.ok && usdc === 500_000_000n && (await conn.getBalance(newcomer)) === 20_000_000, `a new wallet gets $${Number(usdc) / 1e6} of play money and 0.02 SOL in one transaction`);
  const again = await playMoney(newcomer);
  check(!again.ok, `asking again is refused: ${again.ok ? 'it paid twice' : again.why}`);

  const wait = closeTs * 1000 + 3_000 - Date.now();
  console.log(`waiting ${Math.ceil(wait / 1000)} s for the market to close`);
  await new Promise((r) => setTimeout(r, Math.max(0, wait)));
  const { rows: out } = await relayResults();
  const mine = out.find((r) => r.market === market.toBase58())!;
  const acc = bp.decodeMarket((await conn.getAccountInfo(new PublicKey(market)))!.data);
  const winner = rows.findIndex((r) => r.result === 'yes');
  check(mine.status === 'settled now' && acc.status === bp.STATUS_SETTLED && acc.winner === winner, `settled on ${rows[acc.winner]?.title ?? '?'} (Jupiter says ${rows[winner]!.title}), from ${mine.from}: ${mine.note ?? mine.signature}`);
  check(out.filter((r) => r.status === 'trading').length === reg.markets.length, `left the ${reg.markets.length} open markets alone`);
} finally {
  writeFileSync(dataFile, kept);
}
console.log(failures ? `${failures} FAILED` : 'all checks passed');
process.exitCode = failures ? 1 : 0;
