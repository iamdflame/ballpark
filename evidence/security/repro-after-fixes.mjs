// The independent security read's reproductions, adapted to the fixed program and re-run on LiteSVM with the
// repository's test helpers (docs/SECURITY.md). Changes from the reviewer's script, scenario by scenario:
//   all: buys and sells name the price signer (co-signature); TestEnv.send adds its signature, as the server would.
//   A:  the whale first tries the old rule's maximum (now CapExceeded), then the most the new rule allows; Bob's
//       sells are replayed against that; A+ shows top_up_market letting the larger sell through.
//   B:  the 1-unit sell runs before the full sell (a successful full sell closes the position).
//   C:  a 1-day window is tried first (now refused); the race is replayed with the shortest window allowed, 7 days.
//   D:  as before, plus D3: the Refund after its 72 h with nobody having settled the YES.
//   F1: the atomic two-quote form is tried as the reviewer packed it; then the same trade split over two
//       transactions, one quote each (what the program alone still allows; on mainnet each needs a fresh co-signature).
//   F2: the same two forms with the price-signer key (which also co-signs).
//   G:  zero fees are tried first (now refused); then the cheapest cover of the ladder at the new fee floor.
//   H:  transaction sizes with the co-signature, 1 to 4 stacked buys under one quote.
// Run from the repository root after `npm ci` (Linux, macOS or WSL): node evidence/security/repro-after-fixes.mjs
// It writes no files; its output is evidence/security/repro-after-fixes.txt.
import { ComputeBudgetProgram, PublicKey, Transaction } from '@solana/web3.js';
import * as bp from '../../packages/sdk/src/program/index.ts';
import { TestEnv, USDC, SHARES } from '../../tests/helpers/env.ts';
import { createRuntime } from '../../tests/helpers/runtime.ts';
import { createMint, fundUsdc } from '../../tests/helpers/token.ts';
import { encodeMarketResult, syntheticMarketIdHash } from '../../tests/helpers/jupiter.ts';

const rt = createRuntime();
const env = new TestEnv(rt);
const HOUR = 3_600n;
const DAY = 86_400n;
const $ = (b) => `$${(Number(b) / 1e6).toFixed(6)}`;
const PS = env.priceSigner.publicKey;
const buy = (t, market, lo, hi, shares, maxCost, q = 0) => bp.buyIx({ trader: t.kp.publicKey, market, traderUsdc: t.usdc, lo, hi, shares, maxCost, quoteIxIndex: q, priceSigner: PS });
const sell = (t, market, lo, hi, shares, minProceeds, q = 0) => bp.sellIx({ trader: t.kp.publicKey, market, traderUsdc: t.usdc, lo, hi, shares, minProceeds, quoteIxIndex: q, priceSigner: PS });
const redeem = (t, market, lo, hi) => bp.redeemIx({ owner: t.kp.publicKey, market, lo, hi, ownerUsdc: t.usdc });
const name = (r) => (r.ok ? 'OK' : (r.error?.name ?? '?'));
// Wire size = compact signature count (1) + 64 per signature + message; serialize() would throw above 1,232.
const txSize = (ixs, payer) => {
  const tx = new Transaction({ feePayer: payer, recentBlockhash: PublicKey.default.toBase58() }).add(...ixs);
  const msg = tx.serializeMessage();
  return 1 + 64 * msg[0] + msg.length;
};
const sigCount = (ixs, payer) => new Transaction({ feePayer: payer, recentBlockhash: PublicKey.default.toBase58() }).add(...ixs).serializeMessage()[0];
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const cuLimit = () => ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 });
const results = [];
async function attempt(label, ixs, signers) {
  const r = await env.send(label, ixs, signers);
  console.log(`   ${label}: ${r.ok ? 'OK' : 'REFUSED ' + name(r)}${r.computeUnits !== undefined ? ` (cu ${r.computeUnits})` : ''}`);
  return r;
}
function jupResult(hash, outcome, settlementTime, createdAt) {
  const [address, bump] = PublicKey.findProgramAddressSync([Buffer.from('market_result'), Buffer.from(hash)], bp.JUPITER_PREDICTION_PROGRAM_ID);
  const data = encodeMarketResult({ marketIdHash: hash, outcome, settlementTime, claimsEnabled: true, createdAt, bump });
  rt.setAccount(address, { data, owner: bp.JUPITER_PREDICTION_PROGRAM_ID, lamports: 1_552_080n, executable: false });
  return address;
}
async function solvency(market) {
  const m = await env.market(market);
  const s = bp.marketSolvency(m);
  return { m, s, slack: s.backing - s.worstCase };
}
/** The definition TestEnv.syntheticMarket would use, for creations that are expected to be refused. */
async function synthDef(tag, n, closeIn, extra = {}) {
  const hashes = Array.from({ length: n }, (_, i) => syntheticMarketIdHash(`${tag}:${i}`));
  return { title: `Test ${tag}`, unit: 'units', sourceEvent: `TEST-${tag}`, decimals: 0, lower: Array.from({ length: n }, (_, i) => i * 10), resultAccounts: hashes.map((h) => bp.jupiterResultPda(h)), cap: USDC(200), closeTs: (await rt.now()) + closeIn, ...extra };
}
async function tryCreate(label, def) {
  const { marketCount } = await env.config();
  const txs = bp.createMarketTransactions({ admin: env.admin.publicKey, marketId: marketCount, def });
  const r = await attempt(label, txs[0], [env.admin]);
  if (r.ok) for (const ixs of txs.slice(1)) await env.ok('add_buckets', ixs, [env.admin]);
  return r;
}
/**
 * Round trips split over transactions: buy `size` (one transaction), then sell what is held (one transaction each),
 * halving the size on CapExceeded, until a share no longer fits. Returns transactions sent and shares left held.
 */
async function roundTrips(label, size, buyTx, sellTx) {
  let held = 0n;
  let txs = 0;
  while (size >= SHARES(1)) {
    const { ixs, kp } = held > 0n ? await sellTx(held < size ? held : size) : await buyTx(size);
    const r = await env.send(`${label} ${held > 0n ? 'sell' : 'buy'}`, ixs, [kp]);
    if (r.ok) {
      txs++;
      held = held > 0n ? held - (held < size ? held : size) : size;
    } else if (r.error?.name === 'CapExceeded') size /= 2n;
    else throw new Error(`${label}: unexpected ${r.error?.name}`);
  }
  return { txs, held };
}
/** Largest buy of `bucket` the solvency rule allows with `reserve` kept back (the reviewer's search plus the reserve). */
function largestBuy(m, s, curve, bucket, reserve) {
  let lo = 0n;
  let hi = m.fees.maxTradeShares;
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    const p = bp.previewBuy(m.fees, curve, bucket, bucket, mid);
    if (m.liab[bucket] + mid + reserve <= s.backing + p.amount) lo = mid;
    else hi = mid - 1n;
  }
  return lo;
}
async function scenario(name, fn) {
  if (ONLY && !ONLY.includes(name.split(':')[0])) return;
  console.log(`\n[${name}]`);
  try {
    await fn();
  } catch (e) {
    console.log(`   SCENARIO ERROR: ${e.message.split('\n').slice(0, 3).join(' | ')}`);
    results.push(`${name.split(':')[0]}: ERROR ${e.message.split('\n')[0]}`);
  }
}

// ---------------------------------------------------------------- setup (no mainnet fetch, no file writes)
await createMint(rt, env.admin, env.mint, 6, env.admin.publicKey);
env.adminUsdc = await fundUsdc(rt, env.mint.publicKey, env.admin, env.admin.publicKey, USDC(1_000_000));
await env.ok('init_config', [bp.initConfigIx({ admin: env.admin.publicKey, usdcMint: env.mint.publicKey, priceSigner: env.priceSigner.publicKey })], [env.admin]);
await env.ok('deposit', [bp.depositIx({ admin: env.admin.publicKey, adminUsdc: env.adminUsdc, amount: USDC(10_000) })], [env.admin]);
console.log(`setup: runtime ${rt.kind}, clock ${await rt.now()}, pool $10,000, price signer ${PS.toBase58()} (co-signs every trade here)`);

const C1 = [100_000, 200_000, 300_000, 200_000, 150_000, 50_000];
const C2 = [100_000, 300_000, 250_000, 150_000, 150_000, 50_000]; // bucket 1 moves 0.20 -> 0.30

// ---------------------------------------------------------------- A
async function fillWithWhale(tag) {
  const { market } = await env.syntheticMarket(tag, 6, 10n * DAY, { cap: USDC(20) });
  const bob = await env.newTrader(1_000);
  const whale = await env.newTrader(1_000);
  await attempt('bob buys 10 shares of bucket 1 at p=0.20', [await env.quote(market, C1), buy(bob, market, 1, 1, SHARES(10), USDC(10))], [bob.kp]);
  const { m, s } = await solvency(market);
  const Sold = largestBuy(m, s, C1, 4, 0n);
  const Snew = largestBuy(m, s, C1, 4, s.sellReserve);
  const po = bp.previewBuy(m.fees, C1, 4, 4, Sold);
  const pn = bp.previewBuy(m.fees, C1, 4, 4, Snew);
  const w0 = await attempt(`whale buys ${Number(Sold) / 1e6} shares of bucket 4 for ${$(po.amount)} (the old rule's maximum, slack 0)`, [await env.quote(market, C1), buy(whale, market, 4, 4, Sold, po.amount)], [whale.kp]);
  const w1 = await attempt(`whale buys ${Number(Snew) / 1e6} shares of bucket 4 for ${$(pn.amount)} (the most the new rule allows)`, [await env.quote(market, C1), buy(whale, market, 4, 4, Snew, pn.amount)], [whale.kp]);
  const after = await solvency(market);
  console.log(`   after: backing ${$(after.s.backing)}, liab[4] ${$(after.m.liab[4])}, slack ${$(after.slack)}, sell reserve ${$(after.s.sellReserve)}`);
  return { market, bob, whale, S: Snew, w0, w1, m: after.m };
}
await scenario('A: a whale fills the market; can Bob still sell? (run A replayed)', async () => {
  const { market, bob, whale, S, w0, w1, m } = await fillWithWhale('A');
  const up = bp.previewSell(m.fees, C2, 1, 1, SHARES(10));
  const r1 = await attempt(`curve moves (bucket 1 -> 0.30): bob sells all 10 shares for ${$(up.amount)} (a profit)`, [await env.quote(market, C2), sell(bob, market, 1, 1, SHARES(10), 0n)], [bob.kp]);
  const down = bp.previewSell(m.fees, C1, 1, 1, SHARES(10));
  const r2 = await attempt(`bob sells all 10 shares at the old curve for ${$(down.amount)} (a loss)`, [await env.quote(market, C1), sell(bob, market, 1, 1, SHARES(10), 0n)], [bob.kp]);
  const r4 = await attempt('the whale sells half of bucket 4 (its own bucket)', [await env.quote(market, C1), sell(whale, market, 4, 4, S / 2n, 0n)], [whale.kp]);
  results.push(`A: whale at the old maximum -> ${name(w0)}, at the new maximum -> ${name(w1)}; bob's $${(Number(up.amount) / 1e6).toFixed(2)} sell -> ${name(r1)}; bob's $${(Number(down.amount) / 1e6).toFixed(2)} sell -> ${name(r2)}; whale sells -> ${name(r4)}`);
});
await scenario('A+: the sell larger than the reserve, after top_up_market', async () => {
  const { market, bob, m } = await fillWithWhale('A-topup');
  const up = bp.previewSell(m.fees, C2, 1, 1, SHARES(10));
  const r1 = await attempt(`bob sells all 10 shares for ${$(up.amount)}`, [await env.quote(market, C2), sell(bob, market, 1, 1, SHARES(10), 0n)], [bob.kp]);
  const t = await attempt('admin: top_up_market($1)', [bp.topUpMarketIx({ admin: env.admin.publicKey, market, amount: USDC(1) })], [env.admin]);
  const r2 = await attempt(`bob sells all 10 shares for ${$(up.amount)} again`, [await env.quote(market, C2), sell(bob, market, 1, 1, SHARES(10), 0n)], [bob.kp]);
  results.push(`A+: bob's $${(Number(up.amount) / 1e6).toFixed(2)} sell -> ${name(r1)}; top_up_market($1) -> ${name(t)}; the same sell -> ${name(r2)}`);
});

// ---------------------------------------------------------------- B
await scenario('B: the admin sets max_trade_shares = 1; can carol still sell out?', async () => {
  const { market } = await env.syntheticMarket('B', 6, 10n * DAY, { cap: USDC(50) });
  const carol = await env.newTrader(100);
  await attempt('carol buys 10 shares of bucket 2', [await env.quote(market, C1), buy(carol, market, 2, 2, SHARES(10), USDC(10))], [carol.kp]);
  await attempt('admin: set_market_fees(min_trade_shares = max_trade_shares = 1)', [bp.setMarketFeesIx({ admin: env.admin.publicKey, market, fees: { ...bp.DEFAULT_FEES, minTradeShares: 1n, maxTradeShares: 1n } })], [env.admin]);
  const u0 = await env.usdc(carol.usdc);
  const r2 = await attempt('carol sells 1 share-unit (1e-6 of a share)', [await env.quote(market, C1), sell(carol, market, 2, 2, 1n, 0n)], [carol.kp]);
  const u1 = await env.usdc(carol.usdc);
  console.log(`   proceeds of that sale: ${$(u1 - u0)}`);
  const r1 = await attempt('carol sells all she has left (closes the position)', [await env.quote(market, C1), sell(carol, market, 2, 2, SHARES(10) - 1n, 0n)], [carol.kp]);
  console.log(`   proceeds: ${$((await env.usdc(carol.usdc)) - u1)}; position ${(await env.position(market, carol.kp.publicKey, 2, 2)) ? 'still open' : 'closed'}`);
  const f = await attempt('admin: set_market_fees(base 1000 bps, narrow 2000 bps, impact 1000)', [bp.setMarketFeesIx({ admin: env.admin.publicKey, market, fees: { ...bp.DEFAULT_FEES, baseFeeBps: 1000, narrowFeeBps: 2000, impactBpsPerK: 1000 } })], [env.admin]);
  const fees = (await env.market(market)).fees;
  const hc = bp.previewSell(fees, C1, 2, 2, SHARES(10));
  console.log(`   10 shares of bucket 2 now sell for ${$(hc.amount)} (fair ${$(3_000_000n)}; at the default fees ${$(bp.previewSell(bp.DEFAULT_FEES, C1, 2, 2, SHARES(10)).amount)})`);
  results.push(`B: after max_trade_shares=1 a 1-unit sell -> ${name(r2)} paying ${$(u1 - u0)}; carol's closing sell -> ${name(r1)}; max fees still settable -> ${name(f)} (a 10-share exit then pays ${$(hc.amount)} of $3.00 fair)`);
});

// ---------------------------------------------------------------- C
await scenario('C: the settlement window; a final YES nobody settled before the deadline vs void_expired', async () => {
  const c1 = await tryCreate('create a market with settle_deadline = close + 1 day', await synthDef('C-1day', 6, HOUR, { cap: USDC(50), settleDeadline: (await rt.now()) + HOUR + DAY }));
  const out = [];
  for (const order of ['void first', 'settle first']) {
    const now = await rt.now();
    const closeTs = now + HOUR;
    const deadline = closeTs + 7n * DAY; // the shortest window the program now allows
    const { market, hashes } = await env.syntheticMarket(`C-${order}`, 6, HOUR, { cap: USDC(50), settleDeadline: deadline });
    const alice = await env.newTrader(100);
    const bob = await env.newTrader(100);
    await attempt('alice buys 10 shares of bucket 2 (the eventual winner)', [await env.quote(market, C1), buy(alice, market, 2, 2, SHARES(10), USDC(10))], [alice.kp]);
    await attempt('bob buys 10 shares of bucket 0', [await env.quote(market, C1), buy(bob, market, 0, 0, SHARES(10), USDC(10))], [bob.kp]);
    // Jupiter publishes a final YES for bucket 2 two hours after close: 6 days 22 h before the deadline.
    const yes = jupResult(hashes[2], bp.OUTCOME_YES, closeTs + 2n * HOUR, closeTs + 2n * HOUR - 1n);
    await rt.warpTo(deadline + 1n);
    const ua = await env.usdc(alice.usdc);
    const ub = await env.usdc(bob.usdc);
    let first;
    let second;
    if (order === 'void first') {
      first = await attempt('deadline + 1 s: bob (losing) calls void_expired', [bp.voidExpiredIx({ market })], [bob.kp]);
      second = await attempt('alice then settles bucket 2 from the final YES', [bp.settleIx({ market, bucket: 2, result: yes })], [alice.kp]);
    } else {
      first = await attempt('deadline + 1 s: alice settles bucket 2 from the final YES', [bp.settleIx({ market, bucket: 2, result: yes })], [alice.kp]);
      second = await attempt('bob then calls void_expired', [bp.voidExpiredIx({ market })], [bob.kp]);
    }
    await attempt('alice redeems', [redeem(alice, market, 2, 2)], [alice.kp]);
    await attempt('bob redeems', [redeem(bob, market, 0, 0)], [bob.kp]);
    const pa = (await env.usdc(alice.usdc)) - ua;
    const pb = (await env.usdc(bob.usdc)) - ub;
    console.log(`   ${order}: alice (holder of the YES bucket) receives ${$(pa)}, bob (holder of a NO bucket) receives ${$(pb)}`);
    out.push(`${order}: ${name(first)}/${name(second)}, alice ${$(pa)}, bob ${$(pb)}`);
  }
  results.push(`C: a 1-day window -> ${name(c1)}; with the 7-day minimum, at deadline + 1 s: ${out.join('; ')}`);
});

// ---------------------------------------------------------------- D
await scenario('D: a Refund on bucket 5 and a YES on bucket 2; two YES', async () => {
  const now = await rt.now();
  const { market, hashes } = await env.syntheticMarket('D', 6, HOUR, { cap: USDC(50) });
  const alice = await env.newTrader(100);
  const bob = await env.newTrader(100);
  await attempt('alice buys 10 shares of bucket 2', [await env.quote(market, C1), buy(alice, market, 2, 2, SHARES(10), USDC(10))], [alice.kp]);
  await attempt('bob buys 10 shares of bucket 0', [await env.quote(market, C1), buy(bob, market, 0, 0, SHARES(10), USDC(10))], [bob.kp]);
  const closeTs = now + HOUR;
  const yes = jupResult(hashes[2], bp.OUTCOME_YES, closeTs + 60n, closeTs + 59n);
  const refund = jupResult(hashes[5], bp.OUTCOME_REFUND, closeTs + 60n, closeTs + 59n);
  await rt.warpTo(closeTs + 120n);
  const r1 = await attempt('bob (losing) settles bucket 5 from its Refund result', [bp.settleIx({ market, bucket: 5, result: refund })], [bob.kp]);
  const r2 = await attempt('alice settles bucket 2 from its YES result', [bp.settleIx({ market, bucket: 2, result: yes })], [alice.kp]);
  const m = await env.market(market);
  const ua = await env.usdc(alice.usdc);
  await attempt('alice redeems', [redeem(alice, market, 2, 2)], [alice.kp]);
  const paid = (await env.usdc(alice.usdc)) - ua;
  console.log(`   status ${m.status} (1 = settled, 2 = voided); alice receives ${$(paid)}`);
  // Two YES results: the first settle call decides the winner.
  const now2 = await rt.now();
  const two = await env.syntheticMarket('D2', 6, HOUR, { cap: USDC(50) });
  await attempt('alice buys bucket 1, bob buys bucket 3', [await env.quote(two.market, C1), buy(alice, two.market, 1, 1, SHARES(5), USDC(5)), buy(bob, two.market, 3, 3, SHARES(5), USDC(5))], [alice.kp, bob.kp]);
  const y1 = jupResult(two.hashes[1], bp.OUTCOME_YES, now2 + HOUR + 60n, now2 + HOUR + 59n);
  const y3 = jupResult(two.hashes[3], bp.OUTCOME_YES, now2 + HOUR + 60n, now2 + HOUR + 59n);
  await rt.warpTo(now2 + HOUR + 120n);
  const r3 = await attempt('bob settles bucket 3 first', [bp.settleIx({ market: two.market, bucket: 3, result: y3 })], [bob.kp]);
  const r4 = await attempt('alice settles bucket 1', [bp.settleIx({ market: two.market, bucket: 1, result: y1 })], [alice.kp]);
  // D3: the YES is never submitted; 72 h after the Refund's settlement time the Refund voids.
  const now3 = await rt.now();
  const three = await env.syntheticMarket('D3', 6, HOUR, { cap: USDC(50) });
  await attempt('alice buys bucket 2', [await env.quote(three.market, C1), buy(alice, three.market, 2, 2, SHARES(10), USDC(10))], [alice.kp]);
  const st = now3 + HOUR + 60n;
  jupResult(three.hashes[2], bp.OUTCOME_YES, st, st - 1n);
  const refund3 = jupResult(three.hashes[5], bp.OUTCOME_REFUND, st, st - 1n);
  await rt.warpTo(st + 72n * HOUR - 1n);
  const r5 = await attempt('72 h - 1 s after the settlement time: bob settles bucket 5 from its Refund', [bp.settleIx({ market: three.market, bucket: 5, result: refund3 })], [bob.kp]);
  await rt.warpTo(st + 72n * HOUR);
  const r6 = await attempt('72 h after: bob settles bucket 5 from its Refund (nobody settled the YES)', [bp.settleIx({ market: three.market, bucket: 5, result: refund3 })], [bob.kp]);
  results.push(`D: Refund-on-5 settle at close + 2 min -> ${name(r1)}, YES-on-2 settle -> ${name(r2)}, alice paid ${$(paid)}; two YES: first -> ${name(r3)}, second -> ${name(r4)}; D3 (YES never submitted): Refund at 72 h - 1 s -> ${name(r5)}, at 72 h -> ${r6.ok ? 'OK (voided)' : name(r6)}`);
});

// ---------------------------------------------------------------- E
await scenario('E: a result account that existed before the market was created', async () => {
  const now = await rt.now();
  const stale = 'f'.repeat(32); // a "Jupiter" market resolved YES a month ago
  const old = jupResult(stale, bp.OUTCOME_YES, now - 30n * DAY, now - 30n * DAY - 1n);
  const n = 6;
  const hashes = Array.from({ length: n }, (_, i) => `e${i}`.padEnd(32, '0'));
  const resultAccounts = hashes.map((h) => bp.jupiterResultPda(h));
  resultAccounts[3] = old;
  const market = await env.createMarket({ title: 'Test E', unit: 'u', sourceEvent: 'TEST-E', decimals: 0, lower: [0, 10, 20, 30, 40, 50], resultAccounts, cap: USDC(50), closeTs: now + HOUR });
  const m0 = await env.market(market);
  const sock = await env.newTrader(100);
  const carol = await env.newTrader(100);
  await attempt('sock buys 20 shares of bucket 3 at p=0.20', [await env.quote(market, C1), buy(sock, market, 3, 3, SHARES(20), USDC(10))], [sock.kp]);
  await attempt('carol buys 10 shares of bucket 2 (the real-world winner)', [await env.quote(market, C1), buy(carol, market, 2, 2, SHARES(10), USDC(10))], [carol.kp]);
  await rt.warpTo(now + HOUR);
  const r = await attempt('at close, anyone settles bucket 3 from the month-old YES', [bp.settleIx({ market, bucket: 3, result: old })], [carol.kp]);
  const m1 = await env.market(market);
  console.log(`   market created_ts ${m0.createdTs}, result created_at ${now - 30n * DAY - 1n}: status ${m1.status} (0 = open), winner ${m1.winner}`);
  results.push(`E: settle from a result created 30 days before the market -> ${r.ok ? `OK, winner ${m1.winner}` : name(r)}; market status ${m1.status} (open)`);
});

// ---------------------------------------------------------------- F1
await scenario('F1: two honest quotes 8 s apart, in one transaction and then in two', async () => {
  const cap = USDC(100);
  const { market, hashes } = await env.syntheticMarket('F1', 6, 10n * DAY, { cap });
  const carol = await env.newTrader(100);
  const erin = await env.newTrader(100);
  const mallory = await env.newTrader(10_000);
  const QOLD = [100_000, 200_000, 200_000, 200_000, 200_000, 100_000]; // range 2..3 = 0.40
  const QNEW = [100_000, 180_000, 220_000, 220_000, 180_000, 100_000]; // range 2..3 = 0.44, 8 s later
  await attempt('carol buys 50 shares of bucket 0', [await env.quote(market, QOLD, -15n), buy(carol, market, 0, 0, SHARES(50), USDC(10))], [carol.kp]);
  await attempt('erin buys 10 shares of bucket 5', [await env.quote(market, QOLD, -15n), buy(erin, market, 5, 5, SHARES(10), USDC(10))], [erin.kp]);
  const u0 = await env.usdc(mallory.usdc);
  const fees = (await env.market(market)).fees;
  const X = fees.maxTradeShares; // $100 of payout per trade, the per-trade maximum
  const pb = bp.previewBuy(fees, QOLD, 2, 3, X);
  const ps = bp.previewSell(fees, QNEW, 2, 3, X);
  console.log(`   one round trip of ${Number(X) / 1e6} shares of 2..3: buy at old quote ${$(pb.amount)}, sell at new quote ${$(ps.amount)}, profit ${$(ps.amount - pb.amount)}`);
  const qOld = await env.quote(market, QOLD, -8n);
  const qNew = await env.quote(market, QNEW, 0n);
  // The atomic form, one round trip and as many as fit (the reviewer packed four).
  const one = [cuLimit(), qOld, qNew, buy(mallory, market, 2, 3, X, pb.amount, 1), sell(mallory, market, 2, 3, X, ps.amount, 2)];
  const a1 = await attempt(`[Ed25519(old), Ed25519(new), buy at old, sell at new] in one transaction (${txSize(one, mallory.kp.publicKey)} B)`, one, [mallory.kp]);
  let legs = 1;
  for (;;) {
    const ixs = [cuLimit(), qOld, qNew];
    for (let i = 0; i < legs + 1; i++) ixs.push(buy(mallory, market, 2, 3, X, pb.amount, 1), sell(mallory, market, 2, 3, X, ps.amount, 2));
    if (txSize(ixs, mallory.kp.publicKey) > 1232) break;
    legs++;
  }
  const packed = [cuLimit(), qOld, qNew];
  for (let i = 0; i < legs; i++) packed.push(buy(mallory, market, 2, 3, X, pb.amount, 1), sell(mallory, market, 2, 3, X, ps.amount, 2));
  const a2 = await attempt(`the same with ${legs} round trips (the most that fit 1,232 bytes with the co-signature)`, packed, [mallory.kp]);
  const quoteFirst = [qOld, buy(mallory, market, 2, 3, X, pb.amount, 0), qNew, sell(mallory, market, 2, 3, X, ps.amount, 2)];
  const a3 = await attempt('[Ed25519(old), buy, Ed25519(new), sell]: each trade points at its own quote', quoteFirst, [mallory.kp]);
  console.log(`   atomic forms gained ${$((await env.usdc(mallory.usdc)) - u0)}`);
  // Two transactions, one quote each: the program alone allows it (the harness co-signs both, as a server that did
  // not re-check the price would). On mainnet the buy at the old price needs the server's co-signature after the
  // price has moved, which is what the server's re-check refuses.
  const { txs, held } = await roundTrips('mallory', X, async (n) => ({ ixs: [qOld, buy(mallory, market, 2, 3, n, bp.previewBuy(fees, QOLD, 2, 3, n).amount, 0)], kp: mallory.kp }), async (n) => ({ ixs: [qNew, sell(mallory, market, 2, 3, n, 0n, 0)], kp: mallory.kp }));
  const gain = (await env.usdc(mallory.usdc)) - u0;
  const { m, s } = await solvency(market);
  console.log(`   two-transaction form: ${txs} transactions; mallory gained ${$(gain)} and still holds ${Number(held) / 1e6} shares of 2..3; backing ${$(s.backing)}, max liab ${$(s.maxLiab)}, slack ${$(s.backing - s.worstCase)}, reserve ${$(s.sellReserve)}`);
  const e1 = await attempt('erin (bucket 5) sells her 10 shares', [await env.quote(market, QNEW), sell(erin, market, 5, 5, SHARES(10), 0n)], [erin.kp]);
  await rt.warpTo((await rt.now()) + 10n * DAY);
  const y = jupResult(hashes[0], bp.OUTCOME_YES, (await rt.now()) - 10n, (await rt.now()) - 11n);
  await attempt('settle bucket 0 (YES)', [bp.settleIx({ market, bucket: 0, result: y })], [carol.kp]);
  const uc = await env.usdc(carol.usdc);
  await attempt('carol redeems', [redeem(carol, market, 0, 0)], [carol.kp]);
  const paid = (await env.usdc(carol.usdc)) - uc;
  results.push(`F1: one transaction, 1 round trip -> ${name(a1)}; ${legs} round trips -> ${name(a2)}; quote-buy-quote-sell -> ${name(a3)}; two transactions (harness co-signs both) -> took ${$(gain)} in ${txs} txs, ${Number(held) / 1e6} shares left held; erin's sell after -> ${name(e1)}; carol paid ${$(paid)} of $50 (m.netPremium ${$(m.netPremium)})`);
});

// ---------------------------------------------------------------- F2
await scenario('F2: a compromised price-signer key (it quotes and co-signs)', async () => {
  const cap = USDC(100);
  const { market } = await env.syntheticMarket('F2', 6, 10n * DAY, { cap });
  const carol = await env.newTrader(100);
  const mallory = await env.newTrader(1_000);
  await attempt('carol buys 30 shares of bucket 2', [await env.quote(market, C1), buy(carol, market, 2, 2, SHARES(30), USDC(20))], [carol.kp]);
  const LO = [200_000, 250_000, 250_000, 190_000, 10_000, 100_000];
  const HI = [4_000, 4_000, 4_000, 4_000, 980_000, 4_000];
  const fees = (await env.market(market)).fees;
  const u0 = await env.usdc(mallory.usdc);
  const b100 = bp.previewBuy(fees, LO, 4, 4, SHARES(100));
  const a1 = await attempt('[Ed25519(LO), Ed25519(HI), buy 100 at LO, sell 100 at HI] in one transaction', [await env.quote(market, LO), await env.quote(market, HI), buy(mallory, market, 4, 4, SHARES(100), b100.amount, 0), sell(mallory, market, 4, 4, SHARES(100), 0n, 1)], [mallory.kp]);
  const { txs, held } = await roundTrips('key holder', SHARES(100), async (n) => ({ ixs: [await env.quote(market, LO), buy(mallory, market, 4, 4, n, bp.previewBuy(fees, LO, 4, 4, n).amount, 0)], kp: mallory.kp }), async (n) => ({ ixs: [await env.quote(market, HI), sell(mallory, market, 4, 4, n, 0n, 0)], kp: mallory.kp }));
  const { s } = await solvency(market);
  const gain = (await env.usdc(mallory.usdc)) - u0;
  console.log(`   two-transaction form: ${txs} txs, mallory gained ${$(gain)} and still holds ${Number(held) / 1e6} shares; backing left ${$(s.backing)}, carol's liability ${$(s.maxLiab)}`);
  results.push(`F2: one transaction -> ${name(a1)}; two transactions per round trip -> took ${$(gain)} of a ${$(cap)} cap in ${txs} txs (${Number(held) / 1e6} shares left held); carol's $30 stays covered (backing ${$(s.backing)})`);
});

// ---------------------------------------------------------------- G
await scenario('G: the fee floor (base + narrow/64 >= 102 bps) against a quote summing to 0.99', async () => {
  const zero = { baseFeeBps: 0, narrowFeeBps: 0, impactBpsPerK: 0, minPricePpm: 1 };
  const g0 = await tryCreate('create a market with all fees 0', await synthDef('G-zero', 6, HOUR, { cap: USDC(50), fees: zero }));
  const g1 = await tryCreate('create a market with base 101 bps, narrow 63 (101 bps at 64 buckets)', await synthDef('G-101', 6, HOUR, { cap: USDC(50), fees: { ...zero, baseFeeBps: 101, narrowFeeBps: 63 } }));
  const floor = { ...zero, baseFeeBps: 102 };
  const now = await rt.now();
  const { market, hashes } = await env.syntheticMarket('G', 6, HOUR, { cap: USDC(250), fees: floor });
  const t = await env.newTrader(1_000);
  const LOWSUM = [99_000, 198_000, 297_000, 198_000, 148_500, 49_500]; // 990,000
  const fees = (await env.market(market)).fees;
  let p = null;
  try {
    p = bp.previewBuy(fees, LOWSUM, 0, 5, SHARES(100));
  } catch (e) {
    console.log(`   SDK preview of the full ladder: ${e.message}`);
  }
  const r = await attempt(`at the floor (base 102, narrow 0, impact 0): buy all 6 buckets, 100 shares, quote sum 990,000, max cost $100`, [await env.quote(market, LOWSUM), buy(t, market, 0, 5, SHARES(100), p?.amount ?? USDC(100))], [t.kp]);
  const h1 = bp.previewBuy(fees, LOWSUM, 0, 2, SHARES(100));
  const h2 = bp.previewBuy(fees, LOWSUM, 3, 5, SHARES(100));
  const u0 = await env.usdc(t.usdc);
  const halves = await attempt(`the two halves 0..2 and 3..5 under one quote: ${$(h1.amount)} + ${$(h2.amount)} = ${$(h1.amount + h2.amount)} for a sure $100`, [await env.quote(market, LOWSUM), buy(t, market, 0, 2, SHARES(100), h1.amount), buy(t, market, 3, 5, SHARES(100), h2.amount)], [t.kp]);
  const y = jupResult(hashes[4], bp.OUTCOME_YES, now + HOUR + 10n, now + HOUR + 9n);
  await rt.warpTo(now + HOUR + 20n);
  await attempt('settle bucket 4 (YES)', [bp.settleIx({ market, bucket: 4, result: y })], [t.kp]);
  await attempt('redeem both halves', [redeem(t, market, 0, 2), redeem(t, market, 3, 5)], [t.kp]);
  const net = (await env.usdc(t.usdc)) - u0;
  console.log(`   net result of the two-half cover: ${$(net)}`);
  // Pricing only (mirrors on-chain math exactly): complementary halves of a 64-bucket ladder at sum 0.99.
  const probs64 = Array.from({ length: 64 }, () => 15_469).map((x, i) => (i === 0 ? x + (990_000 - 15_469 * 64) : x));
  const cover = (f) => bp.previewBuy(f, probs64, 0, 31, SHARES(100)).amount + bp.previewBuy(f, probs64, 32, 63, SHARES(100)).amount;
  const d = { ...bp.DEFAULT_FEES, impactBpsPerK: 0 };
  const edge = { ...d, baseFeeBps: 71, narrowFeeBps: 2000 };
  const f102 = { ...d, baseFeeBps: 102, narrowFeeBps: 0 };
  console.log(`   64 buckets, sum ${probs64.reduce((a, b) => a + b, 0)}: two halves cost ${$(cover(d))} at default fees, ${$(cover(f102))} at base 102 / narrow 0, ${$(cover(edge))} at base 71 / narrow 2000, per $100 sure payout`);
  results.push(`G: zero fees -> ${name(g0)}; 101 bps at 64 buckets -> ${name(g1)}; at the floor (102 bps): full ladder at sum 0.99 -> ${name(r)}, two halves -> ${name(halves)} costing ${$(h1.amount + h2.amount)}, net ${$(net)}; 64-bucket halves: default ${$(cover(d))}, 102/0 ${$(cover(f102))}, 71/2000 ${$(cover(edge))}`);
});

// ---------------------------------------------------------------- H + I
await scenario('H: 64 buckets (account size, tx size with the co-signature, compute); I: sell to zero then buy again', async () => {
  const now = await rt.now();
  const { market, hashes } = await env.syntheticMarket('H', 64, HOUR, { cap: USDC(200) });
  const acc = await rt.getAccount(market);
  console.log(`   market account: ${acc.data.length} bytes, rent ${acc.lamports} lamports`);
  const P = Array.from({ length: 64 }, () => 15_625);
  const t = await env.newTrader(1_000);
  const one = [await env.quote(market, P), buy(t, market, 10, 20, SHARES(5), USDC(5))];
  console.log(`   one buy with a 64-bucket quote: ${txSize(one, t.kp.publicKey)} bytes, ${sigCount(one, t.kp.publicKey)} signatures`);
  const r1 = await attempt('one buy (position init)', one, [t.kp]);
  const legs = [
    [0, 0],
    [1, 5],
    [6, 9],
    [21, 63],
  ];
  const q = await env.quote(market, P);
  for (let k = 1; k <= 4; k++) console.log(`   ${k} stacked buy(s), one 64-bucket quote: ${txSize([q, ...legs.slice(0, k).map(([lo, hi]) => buy(t, market, lo, hi, SHARES(2), USDC(2)))], t.kp.publicKey)} bytes`);
  const stack = [await env.quote(market, P), buy(t, market, 0, 0, SHARES(2), USDC(2)), buy(t, market, 1, 5, SHARES(2), USDC(2)), buy(t, market, 6, 63, SHARES(2), USDC(2))];
  const r2 = await attempt(`three stacked buys (three position inits), default compute limit, ${txSize(stack, t.kp.publicKey)} B`, stack, [t.kp]);
  const r3 = await attempt('sell part of 10..20', [await env.quote(market, P), sell(t, market, 10, 20, SHARES(2), 0n)], [t.kp]);
  await attempt('sell the rest of 10..20 (closes the position)', [await env.quote(market, P), sell(t, market, 10, 20, SHARES(3), 0n)], [t.kp]);
  const gone = await env.position(market, t.kp.publicKey, 10, 20);
  const r4 = await attempt('buy 10..20 again (position re-created)', [await env.quote(market, P), buy(t, market, 10, 20, SHARES(4), USDC(4))], [t.kp]);
  const back = await env.position(market, t.kp.publicKey, 10, 20);
  console.log(`   after selling out the position account is ${gone ? 'still there' : 'closed'}; re-bought: shares ${back?.shares}, cost basis ${back?.costBasis}, owner ok ${back?.owner.equals(t.kp.publicKey)}`);
  const y = jupResult(hashes[63], bp.OUTCOME_YES, now + HOUR + 10n, now + HOUR + 9n);
  await rt.warpTo(now + HOUR + 20n);
  const r5 = await attempt('settle bucket 63', [bp.settleIx({ market, bucket: 63, result: y })], [t.kp]);
  const r6 = await attempt('redeem 4 positions in one tx', [redeem(t, market, 10, 20), redeem(t, market, 0, 0), redeem(t, market, 1, 5), redeem(t, market, 6, 63)], [t.kp]);
  env.closed.add(market.toBase58()); // TestEnv.check skips (and asserts absent) closed markets
  const rc = await attempt('admin closes the settled market once nothing is owed (close_market)', [bp.closeMarketIx({ admin: env.admin.publicKey, market })], [env.admin]);
  if (!rc.ok) env.closed.delete(market.toBase58());
  results.push(`H: 64-bucket market ${acc.data.length} B; one buy ${txSize(one, t.kp.publicKey)} B (2 signatures) cu ${r1.computeUnits}; 3 stacked buys ${txSize(stack, t.kp.publicKey)} B ${r2.ok ? `cu ${r2.computeUnits}` : name(r2)}; sell cu ${r3.computeUnits}; settle cu ${r5.computeUnits}; 4 redeems cu ${r6.computeUnits}; close_market -> ${name(rc)}. I: re-buy after close -> ${name(r4)}`);
});

console.log(`\ninvariant checks run: ${env.checks} (every one passed, or this script would have stopped)`);
console.log('\nSUMMARY');
for (const r of results) console.log(' - ' + r);
