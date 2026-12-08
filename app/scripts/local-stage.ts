// A whole Ballpark on this machine: the real program on a local validator, markets in every state, a funded test wallet,
// and the settings that point the web app at them. For working on the screens, and for driving them with a test wallet.
//
//   node app/scripts/local-stage.ts prepare <dir>     keys, and Jupiter's two real result accounts as validator files
//   (start the validator with what it prints; on Windows run that part in WSL, the rest here)
//   node app/scripts/local-stage.ts open <dir>        config, pool, markets, positions; writes app/src/data/markets.json
//                                                     and <dir>/app.env for `next dev`
//
// Markets it opens: six live ladders from data/catalogue.json, priced live like on mainnet; then the finished
// "Elon Musk # tweets August 14 - August 21" ladder three times, each with a winning and a losing position of the test
// wallet: one settled, one whose result is on chain but nobody has settled it, one whose result never comes.
// Keys are throwaway, stay in <dir>, and are never printed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keypair, PublicKey } from '@solana/web3.js';
import type { MarketDefinition } from '../../packages/sdk/src/catalogue.ts';
import * as bp from '../../packages/sdk/src/program/index.ts';
import { signQuote } from '../../packages/sdk/src/quote.ts';
import { type ListedMarket, listedFromDefinition } from '../../packages/sdk/src/server/registry.ts';
import { JUP_NO_280_299, JUP_YES_240_259, loadMainnetAccount, poly831375 } from '../../tests/helpers/jupiter.ts';
import { createValidatorRuntime } from '../../tests/helpers/runtime.ts';
import { createMint, fundUsdc } from '../../tests/helpers/token.ts';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const [step, dirArg, url = 'http://127.0.0.1:8899'] = process.argv.slice(2);
if (!dirArg || (step !== 'prepare' && step !== 'open')) {
  console.error('usage: node app/scripts/local-stage.ts prepare|open <dir> [rpc url]');
  process.exit(2);
}
const dir = resolve(dirArg);
const keyFile = (n: string) => join(dir, `${n}.json`);
const key = (n: string): Keypair => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keyFile(n), 'utf8')) as number[]));
const I64_MIN = -(2n ** 63n);

if (step === 'prepare') {
  mkdirSync(dir, { recursive: true });
  for (const n of ['admin', 'price', 'mint', 'trader']) if (!existsSync(keyFile(n))) writeFileSync(keyFile(n), JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 });
  for (const pk of [JUP_YES_240_259, JUP_NO_280_299]) {
    const a = await loadMainnetAccount(pk);
    const data = Buffer.from(a.data);
    // The program refuses a result created before its market. These were written in August, so the YES result's
    // created_at moves to a day from now; every other byte is as on mainnet.
    if (pk.equals(JUP_YES_240_259)) data.writeBigInt64LE(BigInt(Math.floor(Date.now() / 1000) + 86_400), 12 + data.readUInt32LE(8) + 10);
    writeFileSync(join(dir, `${pk.toBase58()}.json`), JSON.stringify({ pubkey: pk.toBase58(), account: { lamports: Number(a.lamports), data: [data.toString('base64'), 'base64'], owner: a.owner.toBase58(), executable: false, rentEpoch: 0, space: data.length } }));
  }
  console.log(`admin ${key('admin').publicKey.toBase58()}`);
  console.log(`program ${bp.BALLPARK_PROGRAM_ID.toBase58()}`);
  console.log(`accounts ${[JUP_YES_240_259, JUP_NO_280_299].map((p) => p.toBase58()).join(' ')}`);
} else {
  const rt = createValidatorRuntime(url, keyFile('admin'));
  const [price, mint, trader] = ['price', 'mint', 'trader'].map(key) as [Keypair, Keypair, Keypair];
  const send = async (label: string, ixs: Parameters<typeof rt.send>[0], signers: Keypair[] = [rt.admin]) => {
    const r = await rt.send(ixs, signers);
    if (!r.ok) throw new Error(`${label}: ${r.error?.name}\n${r.logs.join('\n')}`);
  };

  await createMint(rt, rt.admin, mint, 6, rt.admin.publicKey);
  const adminUsdc = await fundUsdc(rt, mint.publicKey, rt.admin, rt.admin.publicKey, 100_000_000_000n);
  await send('init_config', [bp.initConfigIx({ admin: rt.admin.publicKey, usdcMint: mint.publicKey, priceSigner: price.publicKey })]);
  await send('deposit', [bp.depositIx({ admin: rt.admin.publicKey, adminUsdc, amount: 80_000_000_000n })]);
  await rt.fund(trader.publicKey, 10);
  const traderUsdc = await fundUsdc(rt, mint.publicKey, rt.admin, trader.publicKey, 500_000_000n);

  const entries: ListedMarket[] = [];
  const create = async (def: MarketDefinition, closeTs: number): Promise<PublicKey> => {
    const { marketCount } = bp.decodeConfig((await rt.getAccount(bp.configPda()))!.data);
    const market = bp.marketPda(marketCount);
    const txs = bp.createMarketTransactions({
      admin: rt.admin.publicKey,
      marketId: marketCount,
      def: {
        title: def.chainTitle, unit: def.unit, sourceEvent: def.eventId, decimals: def.decimals,
        lower: def.buckets.map((b) => (b.lower === null ? I64_MIN : BigInt(b.lower))),
        resultAccounts: def.buckets.map((b) => new PublicKey(b.resultAccount!)),
        cap: 5_000_000_000n, closeTs: BigInt(closeTs), fees: { quoteMaxAgeSecs: 30, maxTradeShares: 5_000_000_000n },
      },
    });
    for (const ixs of txs) await send(`create ${def.eventId}`, ixs);
    entries.push(listedFromDefinition(def, market.toBase58(), { id: Number(marketCount), status: 'created', cluster: 'localnet', programId: bp.BALLPARK_PROGRAM_ID.toBase58(), closeTs, createdAt: new Date().toISOString() }));
    return market;
  };

  // ---------------------------------------------------------------- live ladders, priced by the app's own price service
  const cat = JSON.parse(readFileSync(join(repo, 'data', 'catalogue.json'), 'utf8')) as { markets: MarketDefinition[] };
  const want = ['POLY-1509647', 'POLY-1512237', 'POLY-1285841', 'POLY-1460891', 'POLY-1509645', 'POLY-1506513', 'POLY-1376034', 'POLY-1487974'];
  const soon = Date.now() / 1000 + 7_200;
  const open = want.map((id) => cat.markets.find((m) => m.eventId === id)).filter((m): m is MarketDefinition => !!m && m.hashesComplete && m.closeTs > soon).slice(0, 7);
  for (const def of open) console.log(`open     ${(await create(def, def.closeTs)).toBase58()}  ${def.title}`);

  // ---------------------------------------------------------------- the finished ladder, three ways
  const past = poly831375();
  const ladder = (marketIds: string, result: (k: number) => string): MarketDefinition => ({
    eventId: past.eventId, title: past.title, chainTitle: past.title, kind: 'posts', unit: 'posts', decimals: 0, closeTime: '', closeTs: 0,
    buckets: past.buckets.map((b, k) => ({ label: b.label, lower: k === 0 && /^</.test(b.label) ? null : b.lower, upper: past.buckets[k + 1]?.lower ?? null, marketId: `${marketIds}${b.marketId}`, marketIdHash: null, resultAccount: result(k), status: 'open' as const, clobTokenId: null })),
    source: 'jupiter', category: 'posts', ladderMode: 'ranges-discrete', step: null, jupiterVolumeUsd: 0, jupiterVolume24hUsd: 0, hashesComplete: true, droppedResolved: { below: [], above: [] },
    discoveryPrices: { rawSum: 1, coverage: 1 }, warnings: [], polymarketUrl: 'https://polymarket.com/event/elon-musk-of-tweets-august-14-august-21', jupiterApiUrl: `https://lite-api.jup.ag/prediction/v1/events/${past.eventId}`, discoveredAt: '',
  });
  const real = (k: number) => past.buckets[k]!.resultAccount.toBase58();
  const never = past.buckets.map(() => Keypair.generate().publicKey.toBase58());
  const win = past.buckets.findIndex((b) => b.label === '240-259');
  const closeTs = Number(await rt.now()) + 75;
  const settled = await create(ladder('', real), closeTs);
  const ready = await create(ladder('', real), closeTs);
  const waiting = await create(ladder('', (k) => never[k]!), closeTs);

  // a curve with its weight on 240-259, signed by the stage's price key, and the test wallet's two ranges on each market
  const weights = past.buckets.map((_, i) => Math.exp(-((i - win) ** 2) / 18));
  const total = weights.reduce((a, b) => a + b, 0);
  const probs = weights.map((w) => Math.max(1, Math.round((w / total) * 1e6)));
  probs[win]! += 1_000_000 - probs.reduce((a, b) => a + b, 0);
  for (const market of [settled, ready, waiting]) {
    for (const [lo, hi, shares] of [[win - 1, win + 1, 30_000_000n], [win + 3, win + 5, 12_000_000n]] as const) {
      const quote = signQuote({ market, probs, signer: price, ts: Number(await rt.now()) });
      const ixs = bp.tradeInstructions({ trader: trader.publicKey, priceSigner: price.publicKey, market, traderUsdc, quote, legs: [{ side: 'buy', lo, hi, shares, maxCost: shares }] });
      await send(`buy ${lo}-${hi}`, ixs, [trader, price]);
    }
  }
  process.stdout.write('waiting for the finished ladder to close… ');
  await rt.warpTo(BigInt(closeTs) + 1n);
  console.log('closed');
  await send('settle', [bp.settleIx({ market: settled, bucket: win, result: JUP_YES_240_259 })]);
  console.log(`settled  ${settled.toBase58()}  ${past.title}`);
  console.log(`ready    ${ready.toBase58()}  (Jupiter's result is on chain; nobody has settled it)`);
  console.log(`waiting  ${waiting.toBase58()}  (no result will come)`);

  mkdirSync(join(repo, 'app', 'src', 'data'), { recursive: true });
  writeFileSync(join(repo, 'app', 'src', 'data', 'markets.json'), JSON.stringify({ updatedAt: new Date().toISOString(), markets: entries }, null, 1) + '\n');
  writeFileSync(
    join(dir, 'app.env'),
    [`NEXT_PUBLIC_CLUSTER=localnet`, `NEXT_PUBLIC_USDC_MINT=${mint.publicKey.toBase58()}`, `BALLPARK_CLUSTER=localnet`, `SOLANA_RPC_URL=${url}`, `PRICE_SIGNER_SECRET=${JSON.stringify([...price.secretKey])}`, ''].join('\n'),
    { mode: 0o600 },
  );
  console.log(`test wallet ${trader.publicKey.toBase58()} (keypair ${keyFile('trader')})`);
}
