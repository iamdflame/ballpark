// End-to-end on a local validator running the real program: the app's trade engine (the same code the browser runs)
// buys, sells, takes a double tap, is refused a bad quote before any signature, settles from Jupiter's real
// MarketResult account (cloned from mainnet), redeems a winner and a loser, and finds nothing left to redeem twice.
//   bash app/scripts/e2e-localnet.sh        (Linux/WSL, from the repo root; starts and stops its own validator)
import { Connection, Keypair, type PublicKey, type VersionedTransaction } from '@solana/web3.js';
import * as bp from '../../packages/sdk/src/program/index.ts';
import { signQuote } from '../../packages/sdk/src/quote.ts';
import { CosignError, cosignMessage, lastLook, readTradeForCosign } from '../../packages/sdk/src/server/cosign.ts';
import { JUP_NO_280_299, JUP_YES_240_259, poly831375 } from '../../tests/helpers/jupiter.ts';
import { createValidatorRuntime } from '../../tests/helpers/runtime.ts';
import { createMint, fundUsdc, tokenBalance } from '../../tests/helpers/token.ts';
import { fetchMarket, fetchPositions } from '../src/core/chain.ts';
import { cosignRefusal } from '../src/core/cosign.ts';
import { TradeError } from '../src/core/errors.ts';
import { memoryStore } from '../src/core/pending.ts';
import type { QuoteResponse } from '../src/core/quotes.ts';
import { type Intent, type Receipt, TradeEngine } from '../src/core/trade.ts';

const [adminPath, url = 'http://127.0.0.1:8899'] = process.argv.slice(2);
const rt = createValidatorRuntime(url, adminPath);
const conn = new Connection(url, 'confirmed');
let failures = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`);
};
const usd = (u: bigint) => `$${(Number(u) / 1e6).toFixed(2)}`;

// ------------------------------------------------------------------ setup (admin side, not the app's code)
const priceKey = Keypair.generate();
const mint = Keypair.generate();
await createMint(rt, rt.admin, mint, 6, rt.admin.publicKey);
const adminUsdc = await fundUsdc(rt, mint.publicKey, rt.admin, rt.admin.publicKey, 10_000_000_000n);
const send = async (label: string, ixs: Parameters<typeof rt.send>[0]) => {
  const r = await rt.send(ixs, [rt.admin]);
  if (!r.ok) throw new Error(`${label}: ${r.error?.name}\n${r.logs.join('\n')}`);
};
await send('init_config', [bp.initConfigIx({ admin: rt.admin.publicKey, usdcMint: mint.publicKey, priceSigner: priceKey.publicKey })]);
await send('deposit', [bp.depositIx({ admin: rt.admin.publicKey, adminUsdc, amount: 5_000_000_000n })]);
const ladder = poly831375();
const BUCKET_240 = ladder.buckets.findIndex((b) => b.label === '240-259');
const BUCKET_280 = ladder.buckets.findIndex((b) => b.label === '280-299');
async function createMarket(closeTs: bigint): Promise<PublicKey> {
  const { marketCount } = bp.decodeConfig((await rt.getAccount(bp.configPda()))!.data);
  const def = {
    title: ladder.title,
    unit: 'posts',
    sourceEvent: ladder.eventId,
    decimals: 0,
    lower: ladder.buckets.map((b) => b.lower),
    resultAccounts: ladder.buckets.map((b) => b.resultAccount),
    cap: 1_000_000_000n,
    closeTs,
  };
  for (const ixs of bp.createMarketTransactions({ admin: rt.admin.publicKey, marketId: marketCount, def })) await send('create_market', ixs);
  return bp.marketPda(marketCount);
}
const chainNow = await rt.now();
const A = await createMarket(chainNow + 86_400n);
const B = await createMarket(chainNow + 45n);
const trader = Keypair.generate();
await rt.fund(trader.publicKey, 1);
const traderUsdc = await fundUsdc(rt, mint.publicKey, rt.admin, trader.publicKey, 100_000_000n);
console.log(`setup: markets A ${A.toBase58()} (closes in a day), B ${B.toBase58()} (closes in 45 s); trader holds ${usd(await tokenBalance(rt, traderUsdc))}; 240-259 is bucket ${BUCKET_240}`);

// ------------------------------------------------------------------ the app's engine, as the browser wires it
// A curve with its weight around 240-259, as the price service would sign it.
const n = ladder.buckets.length;
const weights = Array.from({ length: n }, (_, i) => Math.exp(-((i - BUCKET_240) ** 2) / 18));
const total = weights.reduce((a, b) => a + b, 0);
const probs = weights.map((w) => Math.max(1, Math.round((w / total) * 1_000_000)));
probs[BUCKET_240] += 1_000_000 - probs.reduce((a, b) => a + b, 0);
let quoteKey = priceKey;
const getQuote = async (market: PublicKey): Promise<QuoteResponse> => ({
  ...signQuote({ market, probs, signer: quoteKey, ts: Number(await rt.now()) }),
  eventId: ladder.eventId,
  closeTs: 0,
  labels: ladder.buckets.map((b) => b.label),
  curve: { coverage: 1, rawSum: 1, sourceFetchedAt: new Date().toISOString(), sourceAgeMs: 0 },
});
// The last look, in process: the same code /api/cosign runs (packages/sdk/src/server/cosign.ts), with the local price
// key. `live` is what the price service would read now; by default the curve did not move.
let live: number[] | null = null;
let cosigns = 0;
const cosign = async (tx: VersionedTransaction, expected: PublicKey) => {
  cosigns++;
  try {
    const t = readTradeForCosign(tx.serialize(), { priceSigner: expected, programId: bp.BALLPARK_PROGRAM_ID });
    const fees = (await fetchMarket(conn, t.market))!.fees;
    lastLook(t, { liveProbs: live ?? probs, fees, nowSecs: Number(await rt.now()), maxAgeSecs: fees.quoteMaxAgeSecs });
    return { signer: priceKey.publicKey, signature: cosignMessage(t.message, priceKey.secretKey) };
  } catch (e) {
    if (e instanceof CosignError) throw cosignRefusal(e.status, e.code);
    throw e;
  }
};
const store = memoryStore();
const engine = new TradeEngine({ connection: conn, programId: bp.BALLPARK_PROGRAM_ID, usdcMint: mint.publicKey, getQuote, cosign, store, pollMs: 400, rebroadcastMs: 1_500 });
let prompts = 0;
const wallet = {
  publicKey: trader.publicKey,
  async signTransaction<T extends VersionedTransaction>(tx: T): Promise<T> {
    prompts++;
    tx.sign([trader]);
    return tx;
  },
};
const run = async (intent: Intent): Promise<Receipt | TradeError> => engine.execute(intent, wallet).catch((e) => e as TradeError);
const liabOf = async (m: PublicKey) => (await fetchMarket(conn, m))!.liab;
const sharesOf = async (m: PublicKey, lo: number, hi: number) => (await fetchPositions(conn, trader.publicKey, bp.BALLPARK_PROGRAM_ID, m)).find((p) => p.account.lo === lo && p.account.hi === hi)?.account.shares ?? 0n;

// 1. Buy a range on A.
{
  const lo = BUCKET_240 - 2;
  const hi = BUCKET_240 + 2;
  const shares = 5_000_000n;
  const fees = (await fetchMarket(conn, A))!.fees;
  const seen = bp.previewBuy(fees, probs, lo, hi, shares).amount;
  const before = await tokenBalance(rt, traderUsdc);
  const liabBefore = await liabOf(A);
  const r = await run({ kind: 'buy', market: A, lo, hi, shares, expectedCost: seen });
  check(!(r instanceof TradeError), `buy ${ladder.buckets[lo].label}..${ladder.buckets[hi].label} for a $5 payout${r instanceof TradeError ? `: ${r.message}` : `: paid ${usd(r.amount)}, tx ${r.signature.slice(0, 12)}…`}`);
  if (!(r instanceof TradeError)) {
    const after = await tokenBalance(rt, traderUsdc);
    check(before - after === r.amount, `wallet USDC fell by exactly the receipt (${usd(before - after)})`);
    check(r.amount === seen, `receipt from the program's Bought event equals the price shown (${usd(seen)})`);
    check((await sharesOf(A, lo, hi)) === shares, 'position holds 5,000,000 shares ($5 payout)');
    const liab = await liabOf(A);
    check(liab.every((v, i) => v === liabBefore[i] + (i >= lo && i <= hi ? shares : 0n)), 'pool liability rose by $5 on exactly those buckets');
  }
}

// 2. Sell half of it.
{
  const lo = BUCKET_240 - 2;
  const hi = BUCKET_240 + 2;
  const before = await tokenBalance(rt, traderUsdc);
  const fees = (await fetchMarket(conn, A))!.fees;
  const seen = bp.previewSell(fees, probs, lo, hi, 2_500_000n).amount;
  const r = await run({ kind: 'sell', market: A, lo, hi, shares: 2_500_000n, expectedProceeds: seen });
  check(!(r instanceof TradeError), `sell half${r instanceof TradeError ? `: ${r.message}` : `: received ${usd(r.amount)}`}`);
  if (!(r instanceof TradeError)) {
    check((await tokenBalance(rt, traderUsdc)) - before === r.amount && r.amount >= (seen * 9_900n) / 10_000n, 'USDC rose by the receipt, at least the minimum shown');
    check((await sharesOf(A, lo, hi)) === 2_500_000n, 'position now holds 2,500,000 shares');
  }
}

// 3. A double tap: two buys at once from the same wallet.
{
  const p0 = prompts;
  const intent: Intent = { kind: 'buy', market: A, lo: BUCKET_240, hi: BUCKET_240, shares: 2_000_000n };
  const [x, y] = await Promise.all([run(intent), run(intent)]);
  const busy = [x, y].filter((r) => r instanceof TradeError && r.code === 'Busy').length;
  const done = [x, y].filter((r) => !(r instanceof TradeError)).length;
  check(busy === 1 && done === 1 && prompts - p0 === 1, `double tap: one trade, one refused as Busy, one wallet prompt (prompts ${prompts - p0})`);
  check((await sharesOf(A, BUCKET_240, BUCKET_240)) === 2_000_000n, 'and the chain holds one position of 2,000,000 shares, not two');
}

// 4. A quote signed by the wrong key is refused by the program in simulation, before any signature.
{
  quoteKey = Keypair.generate();
  const p0 = prompts;
  const r = await run({ kind: 'buy', market: A, lo: 0, hi: 3, shares: 2_000_000n });
  quoteKey = priceKey;
  check(r instanceof TradeError && r.nothingCharged && prompts === p0, `wrong price signer: refused before the wallet (${r instanceof TradeError ? `${r.code}: ${r.title}` : 'no error'})`);
}

// 4b. The last look: the curve moved 8 points onto the range while the wallet was open. The price service declines to
// countersign, nothing is sent, no USDC moves. Then the same trade at the unmoved price goes through.
{
  const lo = BUCKET_240 - 1;
  const hi = BUCKET_240 + 1;
  const before = await tokenBalance(rt, traderUsdc);
  live = probs.map((p, i) => (i === lo ? p + 80_000 : i === 0 ? Math.max(0, p - 80_000) : p));
  const s = live.reduce((a, b) => a + b, 0);
  live[n - 1] -= s - 1_000_000; // keep the moved curve summing to 1,000,000
  const p0 = prompts;
  const c0 = cosigns;
  const r = await run({ kind: 'buy', market: A, lo, hi, shares: 2_000_000n });
  live = null;
  check(r instanceof TradeError && r.code === 'PriceMoved' && r.nothingCharged, `last look: a price that moved 8 points while the wallet was open is refused (${r instanceof TradeError ? `${r.code}: ${r.title}` : 'went through'})`);
  check(prompts - p0 === 1 && cosigns - c0 === 1 && (await tokenBalance(rt, traderUsdc)) === before, 'one wallet prompt, one price check, and no USDC moved');
}

// 4b'. Fair both ways: the curve fell away from the range while the wallet was open, so the buyer would pay the old,
// higher price. The price service declines that too; nothing is sent.
{
  const lo = BUCKET_240 - 1;
  const hi = BUCKET_240 + 1;
  const before = await tokenBalance(rt, traderUsdc);
  live = [...probs];
  let moved = 0;
  for (let i = lo; i <= hi; i++) {
    const d = Math.floor(live[i]! / 2);
    live[i]! -= d;
    moved += d;
  }
  live[0]! += moved; // the range loses half its probability; the curve still sums to 1,000,000
  const c0 = cosigns;
  const r = await run({ kind: 'buy', market: A, lo, hi, shares: 2_000_000n });
  live = null;
  check(
    r instanceof TradeError && r.code === 'PriceMoved' && r.nothingCharged && cosigns - c0 === 1 && (await tokenBalance(rt, traderUsdc)) === before,
    `last look, the other way: a range that fell to half its price while the wallet was open is refused, nothing moved (${r instanceof TradeError ? `${r.code}: ${r.title}` : 'went through'})`,
  );
}

// 4c. A trade signed only by the trader never reaches the program: the network drops it for the missing signature.
{
  const q = await getQuote(A);
  const before = await tokenBalance(rt, traderUsdc);
  const ixs = bp.tradeInstructions({ trader: trader.publicKey, priceSigner: priceKey.publicKey, market: A, traderUsdc, quote: q, legs: [{ side: 'buy', lo: BUCKET_240, hi: BUCKET_240, shares: 1_000_000n, maxCost: 1_000_000n }] });
  const { blockhash } = await conn.getLatestBlockhash('confirmed');
  const { TransactionMessage, VersionedTransaction: VT } = await import('@solana/web3.js');
  const tx = new VT(new TransactionMessage({ payerKey: trader.publicKey, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message());
  tx.sign([trader]);
  let refusedWith = '';
  try {
    await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false });
  } catch (e) {
    // web3.js puts "Simulation failed." on the first line and the validator's reason on the next one.
    refusedWith = (e as Error).message.replace(/\s+/g, ' ').trim();
  }
  check(/signature verification/i.test(refusedWith), `without the price signer's countersignature the transaction is refused (${refusedWith.slice(0, 90) || 'sent?'})`);
  // and countersigned by a key that is not config.price_signer, the program refuses it
  const impostor = Keypair.generate();
  const ixs2 = bp.tradeInstructions({ trader: trader.publicKey, priceSigner: impostor.publicKey, market: A, traderUsdc, quote: q, legs: [{ side: 'buy', lo: BUCKET_240, hi: BUCKET_240, shares: 1_000_000n, maxCost: 1_000_000n }] });
  const tx2 = new VT(new TransactionMessage({ payerKey: trader.publicKey, recentBlockhash: blockhash, instructions: ixs2 }).compileToV0Message());
  tx2.sign([trader, impostor]);
  const sim = await conn.simulateTransaction(tx2, { sigVerify: true });
  const named = (sim.value.logs ?? []).find((l) => l.includes('Error Code:'))?.match(/Error Code: (\w+)/)?.[1] ?? JSON.stringify(sim.value.err);
  check(named === 'QuoteWrongSigner', `countersigned by another key, the program refuses it (${named})`);
  check((await tokenBalance(rt, traderUsdc)) === before, 'and no USDC moved');
}

// 5. Not enough USDC: the shortfall, exactly.
{
  const r = await run({ kind: 'buy', market: A, lo: 0, hi: n - 3, shares: 100_000_000n });
  check(r instanceof TradeError && (r.code === 'InsufficientUsdc' || r.code === 'PriceTooHigh'), `a $100 near-certain range: ${r instanceof TradeError ? `${r.code}: ${r.title} ${r.detail}` : 'went through?'}`);
}

// 6. Market B: a winning range and a losing range, then settlement from Jupiter's real result account.
const win = { lo: BUCKET_240 - 1, hi: BUCKET_240 + 1 };
const lose = { lo: 0, hi: 5 };
{
  const r1 = await run({ kind: 'buy', market: B, ...win, shares: 3_000_000n });
  const r2 = await run({ kind: 'buy', market: B, ...lose, shares: 2_000_000n });
  check(!(r1 instanceof TradeError) && !(r2 instanceof TradeError), `market B: bought ${ladder.buckets[win.lo].label}..${ladder.buckets[win.hi].label} ($3) and ${ladder.buckets[lose.lo].label}..${ladder.buckets[lose.hi].label} ($2)`);
  const closeTs = (await fetchMarket(conn, B))!.closeTs;
  const early = await run({ kind: 'settle', market: B, bucket: BUCKET_240, result: JUP_YES_240_259 });
  check(early instanceof TradeError && early.data.name === 'NotClosedYet', `settle before close is refused (${early instanceof TradeError ? early.data.name ?? early.code : 'went through'})`);
  process.stdout.write(`waiting for market B to close (chain clock to ${closeTs})… `);
  await rt.warpTo(closeTs + 1n);
  console.log('closed');
  const wrong = await run({ kind: 'settle', market: B, bucket: BUCKET_240, result: JUP_NO_280_299 });
  check(wrong instanceof TradeError && wrong.data.name === 'ResultWrongAccount', `settle with another bracket's result account is refused (${wrong instanceof TradeError ? wrong.data.name : 'went through'})`);
  const no = await run({ kind: 'settle', market: B, bucket: BUCKET_280, result: JUP_NO_280_299 });
  check(no instanceof TradeError && no.data.name === 'ResultIsNo', `settle on a bracket Jupiter resolved NO is refused (${no instanceof TradeError ? no.data.name : 'went through'})`);
}

// 7. Collect. Nobody has settled market B, so the winner's one tap settles it from Jupiter's result and redeems in the
// same transaction: shares x $1. The loser then gets $0 and its account closes; nothing is left to redeem twice.
{
  const before = await tokenBalance(rt, traderUsdc);
  const p0 = prompts;
  const r = await run({ kind: 'redeem', market: B, ...win, settleFirst: { bucket: BUCKET_240, result: JUP_YES_240_259 } });
  const m = await fetchMarket(conn, B);
  check(!(r instanceof TradeError) && m!.status === bp.STATUS_SETTLED && m!.winner === BUCKET_240, `settled from Jupiter's MarketResult GmM6ont… (owner 3ZZuTbw…) inside the winner's collect: winner ${m?.winner} = ${ladder.buckets[m?.winner ?? 0]?.label}`);
  check(!(r instanceof TradeError) && r.amount === 3_000_000n && (await tokenBalance(rt, traderUsdc)) - before === 3_000_000n && prompts - p0 === 1, `winner collected ${r instanceof TradeError ? r.message : usd(r.amount)} for 3,000,000 shares with one wallet prompt`);
  const l = await run({ kind: 'redeem', market: B, ...lose });
  check(!(l instanceof TradeError) && l.amount === 0n, `loser redeemed: ${l instanceof TradeError ? l.message : usd(l.amount)}, position closed`);
  check((await fetchPositions(conn, trader.publicKey, bp.BALLPARK_PROGRAM_ID, B)).length === 0, 'no positions left on market B');
  const again = await run({ kind: 'redeem', market: B, ...win });
  check(again instanceof TradeError, `a second redeem is refused (${again instanceof TradeError ? again.title : 'paid twice!'})`);
}

const final = await fetchMarket(conn, B);
check(final!.owed === 0n, `market B owes nothing after both redeems (owed ${final!.owed})`);
console.log(failures ? `\n${failures} FAILED` : '\nall checks passed');
process.exit(failures ? 1 : 0);
