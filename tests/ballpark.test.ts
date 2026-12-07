// Ballpark program integration tests (Linux, macOS or WSL: LiteSVM ships no Windows binary).
//   LiteSVM (default):  node --test tests/ballpark.test.ts
//   real validator:     tests/run-validator.sh  (BALLPARK_RUNTIME=validator; the four tests that
//                       need a settable clock or owner are skipped there, each saying why)
// After every transaction, success or failure, TestEnv.check asserts for every market
// max(max liab, cost_basis_open) <= cap + net_premium, vault >= config.locked, and
// config.locked == the sum of what each market requires.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ComputeBudgetProgram, Ed25519Program, Keypair, PublicKey, type TransactionInstruction } from '@solana/web3.js';
import * as bp from '../packages/sdk/src/program/index.ts';
import * as b2 from '../packages/sdk/src/quote.ts';
import { SHARES, TestEnv, USDC, type Trader } from './helpers/env.ts';
import { JUP_NO_280_299, JUP_YES_240_259, craftResult, poly831375 } from './helpers/jupiter.ts';
import { ed25519Data, ed25519Ix, encodeQuoteMessage, quoteIx, sign, signedQuote, spoofedQuoteIxs } from './helpers/quote.ts';
import { REPO_ROOT, createRuntime } from './helpers/runtime.ts';

const rt = createRuntime();
const env = new TestEnv(rt);
const ON_VALIDATOR = rt.kind === 'validator';
const LITESVM_ONLY = (why: string) => (ON_VALIDATOR ? `LiteSVM only: ${why}` : false);
const HOUR = 3_600n;
const DAY = 86_400n;
const TX_FEE = 5_000n;

/** A fair curve over POLY-831375's 26 buckets (ppm), peaking at 220-279; sums to exactly 1,000,000. */
const CURVE = [
  2_000, 2_000, 2_000, 3_000, 5_000, 10_000, 20_000, 40_000, 60_000, 90_000, 120_000, 150_000, 160_000, 130_000, 90_000, 50_000, 30_000, 15_000, 8_000,
  5_000, 3_000, 2_000, 1_000, 1_000, 500, 500,
];
const CURVE6 = [100_000, 200_000, 300_000, 200_000, 150_000, 50_000];
const ladder = poly831375();
const I = Object.fromEntries(ladder.buckets.map((b, i) => [b.label, i])) as Record<string, number>;

function polyDef(closeTs: bigint, cap = USDC(1_000)): bp.MarketDefinition {
  return {
    title: ladder.title,
    unit: 'posts',
    sourceEvent: ladder.eventId,
    decimals: 0,
    lower: ladder.buckets.map((b) => b.lower),
    resultAccounts: ladder.buckets.map((b) => b.resultAccount),
    cap,
    closeTs,
  };
}

const buy = (t: Trader, market: PublicKey, lo: number, hi: number, shares: bigint, maxCost: bigint, quoteIxIndex = 0) =>
  bp.buyIx({ trader: t.kp.publicKey, market, traderUsdc: t.usdc, lo, hi, shares, maxCost, quoteIxIndex });
const sell = (t: Trader, market: PublicKey, lo: number, hi: number, shares: bigint, minProceeds: bigint, quoteIxIndex = 0) =>
  bp.sellIx({ trader: t.kp.publicKey, market, traderUsdc: t.usdc, lo, hi, shares, minProceeds, quoteIxIndex });
const redeem = (t: Trader, market: PublicKey, lo: number, hi: number) => bp.redeemIx({ owner: t.kp.publicKey, market, lo, hi, ownerUsdc: t.usdc });

before(async () => {
  await env.setup(10_000);
});

after(async () => {
  const cu = [...env.cu.entries()].map(([k, v]) => `${k}=${v}`).join(' ');
  console.log(`# runtime=${rt.kind} invariant_checks=${env.checks} jupiter_accounts=${env.jupiter.map((j) => `${j.address.toBase58().slice(0, 7)}:${j.source}`).join(',')}`);
  console.log(`# max compute units: ${cu}`);
  await rt.close();
});

describe('quote bytes: SPEC encoder (tests/helpers) = B2 encoder = web3.js Ed25519 layout = B2 vectors', () => {
  const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

  it('the test encoder, B2 encoder and web3.js produce the same message and Ed25519 instruction', () => {
    const signer = Keypair.generate();
    const market = Keypair.generate().publicKey;
    const ts = 1_796_601_600n;
    const mine = encodeQuoteMessage(market, ts, CURVE);
    assert.equal(hex(mine), hex(b2.encodeQuoteMessage({ market, ts, probs: CURVE })));
    const sig = sign(mine, signer);
    const web3 = Ed25519Program.createInstructionWithPublicKey({ publicKey: signer.publicKey.toBytes(), message: mine, signature: sig });
    assert.equal(hex(ed25519Data(signer.publicKey, sig, mine)), hex(web3.data));
    assert.equal(hex(b2.encodeEd25519InstructionData(signer.publicKey, sig, mine)), hex(web3.data));
  });

  it('reproduces all 14 of B2 test vectors byte for byte (message, signature, instruction data)', () => {
    const vectors = JSON.parse(readFileSync(join(REPO_ROOT, 'packages', 'sdk', 'test-vectors', 'quote.json'), 'utf8')).vectors as {
      name: string;
      signer_seed_hex: string;
      signer_pubkey: string;
      market: string;
      ts: number;
      n: number;
      probs: number[];
      message_hex: string;
      signature_hex: string;
      ed25519_ix_data_hex: string;
    }[];
    assert.equal(vectors.length, 14);
    for (const v of vectors) {
      const kp = Keypair.fromSeed(Buffer.from(v.signer_seed_hex, 'hex'));
      assert.equal(kp.publicKey.toBase58(), v.signer_pubkey, v.name);
      const market = new PublicKey(v.market);
      const msg =
        v.name === 'bad_magic'
          ? encodeQuoteMessage(market, v.ts, v.probs, { magic: 'BPQ2' })
          : v.name === 'length_mismatch'
            ? encodeQuoteMessage(market, v.ts, v.probs.slice(0, v.n - 1), { n: v.n })
            : encodeQuoteMessage(market, v.ts, v.probs);
      assert.equal(hex(msg), v.message_hex, `${v.name}: message`);
      const sig = sign(msg, kp);
      assert.equal(hex(sig), v.signature_hex, `${v.name}: signature`);
      const o = v.name === 'offset_spoofed_indexes' ? { sigIx: 0, pkIx: 0, msgIx: 0 } : {};
      assert.equal(hex(ed25519Data(kp.publicKey, sig, msg, o)), v.ed25519_ix_data_hex, `${v.name}: instruction data`);
    }
  });
});

describe('happy path: POLY-831375 mirrored, bought, sold, settled from Jupiter, redeemed', () => {
  let market: PublicKey;
  let alice: Trader;
  let bob: Trader;
  let closeTs: bigint;
  const wide = { lo: I['220-239'], hi: I['260-279'] }; // contains 240-259
  const narrow = { lo: I['240-259'], hi: I['240-259'] };
  const bobRange = { lo: I['280-299'], hi: I['320-339'] };

  it('creates the 26-bucket market (two transactions); 240-259 -> GmM6ont, 280-299 -> 2vJuEW8; locks the cap', async () => {
    closeTs = (await rt.now()) + (ON_VALIDATOR ? 60n : HOUR);
    const before = await env.config();
    market = await env.createMarket(polyDef(closeTs));
    const m = await env.market(market);
    assert.equal(m.numBuckets, 26);
    assert.ok(m.resultAccounts[I['240-259']].equals(JUP_YES_240_259));
    assert.ok(m.resultAccounts[I['280-299']].equals(JUP_NO_280_299));
    assert.deepEqual(m.lower.slice(0, 3), [0n, 20n, 40n]);
    assert.equal(m.lower[25], 500n);
    assert.equal(m.status, bp.STATUS_OPEN);
    assert.equal(m.winner, bp.NO_WINNER);
    assert.equal(m.settleDeadline, closeTs + 14n * DAY);
    assert.deepEqual(m.fees, bp.DEFAULT_FEES);
    assert.equal(m.sourceEvent, 'POLY-831375');
    assert.equal((await env.config()).locked - before.locked, USDC(1_000));
    alice = await env.newTrader(100);
    bob = await env.newTrader(100);
  });

  it('Alice buys 220-279 and 240-259 in one transaction priced by one quote; liability rises by exactly the shares', async () => {
    const q = signedQuote(env.priceSigner, market, await rt.now(), CURVE);
    const m0 = await env.market(market);
    const p1 = bp.previewBuy(m0.fees, CURVE, wide.lo, wide.hi, SHARES(20));
    const p2 = bp.previewBuy(m0.fees, CURVE, narrow.lo, narrow.hi, SHARES(10));
    // 440,000 ppm range, fee 100 + 200/3 = 166 bps, impact 20e6*50/1e9 = 1 bp: ceil(440,000 * 1.0167) = 447,348 ppm
    assert.equal(p1.pricePpm, 447_348n);
    assert.equal(p1.amount, 8_946_960n);
    assert.equal(p2.amount, 1_648_000n); // 160,000 * 1.03 = 164,800 ppm x 10 shares
    const usdc0 = await env.usdc(alice.usdc);
    const res = await env.ok(
      'buy',
      bp.tradeInstructions({
        trader: alice.kp.publicKey,
        market,
        traderUsdc: alice.usdc,
        quote: q,
        legs: [
          { side: 'buy', ...wide, shares: SHARES(20), maxCost: p1.amount },
          { side: 'buy', ...narrow, shares: SHARES(10), maxCost: p2.amount },
        ],
      }),
      [alice.kp],
    );
    const m1 = await env.market(market);
    for (let i = 0; i < 26; i++) {
      const expected = (i >= wide.lo && i <= wide.hi ? SHARES(20) : 0n) + (i === narrow.lo ? SHARES(10) : 0n);
      assert.equal(m1.liab[i] - m0.liab[i], expected, `liab[${i}]`);
    }
    assert.equal(usdc0 - (await env.usdc(alice.usdc)), p1.amount + p2.amount);
    assert.equal(m1.netPremium, p1.amount + p2.amount);
    assert.equal(m1.costBasisOpen, p1.amount + p2.amount);
    assert.equal(m1.volume, p1.amount + p2.amount);
    assert.equal(m1.trades, 2n);
    assert.equal(m1.lastQuoteTs, BigInt(q.ts));
    const pw = await env.position(market, alice.kp.publicKey, wide.lo, wide.hi);
    assert.ok(pw && pw.owner.equals(alice.kp.publicKey));
    assert.equal(pw.shares, SHARES(20));
    assert.equal(pw.costBasis, p1.amount);
    const events = bp.parseEventsFromLogs(res.logs);
    assert.deepEqual(
      events.map((e) => [e.name, e.name === 'Bought' ? e.data.amount : 0n]),
      [
        ['Bought', p1.amount],
        ['Bought', p2.amount],
      ],
    );
  });

  it('Bob buys 280-339 at the previewed cost', async () => {
    const m0 = await env.market(market);
    const p = bp.previewBuy(m0.fees, CURVE, bobRange.lo, bobRange.hi, SHARES(15));
    const usdc0 = await env.usdc(bob.usdc);
    await env.ok('buy', [await env.quote(market, CURVE), buy(bob, market, bobRange.lo, bobRange.hi, SHARES(15), p.amount)], [bob.kp]);
    assert.equal(usdc0 - (await env.usdc(bob.usdc)), p.amount);
    const m1 = await env.market(market);
    assert.equal(m1.liab[I['300-319']] - m0.liab[I['300-319']], SHARES(15));
  });

  it('Alice sells 8 of her 20 shares of 220-279: paid the previewed proceeds; shares, liability and cost basis fall pro rata', async () => {
    const m0 = await env.market(market);
    const p0 = await env.position(market, alice.kp.publicKey, wide.lo, wide.hi);
    assert.ok(p0);
    const s = bp.previewSell(m0.fees, CURVE, wide.lo, wide.hi, SHARES(8));
    assert.equal(s.pricePpm, 432_696n); // floor(440,000 * (1 - 0.0166))
    const usdc0 = await env.usdc(alice.usdc);
    const res = await env.ok('sell', [await env.quote(market, CURVE), sell(alice, market, wide.lo, wide.hi, SHARES(8), s.amount)], [alice.kp]);
    assert.equal((await env.usdc(alice.usdc)) - usdc0, s.amount);
    const p1 = await env.position(market, alice.kp.publicKey, wide.lo, wide.hi);
    assert.ok(p1);
    const basisOut = (p0.costBasis * SHARES(8)) / SHARES(20);
    assert.equal(p1.shares, SHARES(12));
    assert.equal(p1.costBasis, p0.costBasis - basisOut);
    const m1 = await env.market(market);
    for (let i = wide.lo; i <= wide.hi; i++) assert.equal(m0.liab[i] - m1.liab[i], SHARES(8));
    assert.equal(m0.netPremium - m1.netPremium, s.amount);
    assert.equal(m0.costBasisOpen - m1.costBasisOpen, basisOut);
    assert.equal(bp.parseEventsFromLogs(res.logs)[0]?.name, 'Sold');
  });

  it('settling before close is refused (NotClosedYet)', async () => {
    const settler = await env.newTrader(0);
    await env.refused('settle', 'NotClosedYet', [bp.settleIx({ market, bucket: I['240-259'], result: JUP_YES_240_259 })], [settler.kp]);
  });

  it('after close, anyone settles from GmM6ont (Jupiter: YES): 240-259 wins; the vault keeps exactly what winners are owed', async () => {
    await rt.warpTo(closeTs);
    const settler = await env.newTrader(0);
    const m0 = await env.market(market);
    const cfg0 = await env.config();
    const res = await env.ok('settle', [bp.settleIx({ market, bucket: I['240-259'], result: JUP_YES_240_259 })], [settler.kp]);
    const m1 = await env.market(market);
    assert.equal(m1.status, bp.STATUS_SETTLED);
    assert.equal(m1.winner, I['240-259']);
    assert.equal(m1.owed, SHARES(12) + SHARES(10));
    const cfg1 = await env.config();
    assert.equal(cfg0.locked - cfg1.locked, m0.cap + m0.netPremium - m1.owed);
    const ev = bp.parseEventsFromLogs(res.logs)[0];
    assert.equal(ev?.name, 'Settled');
  });

  it('Alice redeems both winning positions: USDC equal to their shares; the accounts close', async () => {
    const usdc0 = await env.usdc(alice.usdc);
    await env.ok('redeem', [redeem(alice, market, wide.lo, wide.hi), redeem(alice, market, narrow.lo, narrow.hi)], [alice.kp]);
    assert.equal((await env.usdc(alice.usdc)) - usdc0, SHARES(12) + SHARES(10));
    assert.equal(await env.position(market, alice.kp.publicKey, wide.lo, wide.hi), null);
    assert.equal(await env.position(market, alice.kp.publicKey, narrow.lo, narrow.hi), null);
    assert.equal((await env.market(market)).owed, 0n);
  });

  it('Bob redeems his losing position for 0: the account closes and its rent comes back', async () => {
    const posKey = bp.positionPda(market, bob.kp.publicKey, bobRange.lo, bobRange.hi);
    const posAcc = await rt.getAccount(posKey);
    assert.ok(posAcc);
    const sol0 = (await rt.getAccount(bob.kp.publicKey))?.lamports ?? 0n;
    const usdc0 = await env.usdc(bob.usdc);
    await env.ok('redeem', [redeem(bob, market, bobRange.lo, bobRange.hi)], [bob.kp]);
    assert.equal(await env.usdc(bob.usdc), usdc0);
    assert.equal(await rt.getAccount(posKey), null);
    const sol1 = (await rt.getAccount(bob.kp.publicKey))?.lamports ?? 0n;
    assert.equal(sol1 - sol0, posAcc.lamports - TX_FEE);
  });

  it('a second redeem of either is refused (AccountNotInitialized: the position no longer exists)', async () => {
    await env.refused('redeem', 'AccountNotInitialized', [redeem(alice, market, wide.lo, wide.hi)], [alice.kp], [alice.usdc]);
    await env.refused('redeem', 'AccountNotInitialized', [redeem(bob, market, bobRange.lo, bobRange.hi)], [bob.kp], [bob.usdc]);
  });

  it('a settled market takes no trades and no second settlement (MarketNotOpen)', async () => {
    await env.refused('buy', 'MarketNotOpen', [await env.quote(market, CURVE), buy(bob, market, 0, 0, SHARES(1), USDC(1))], [bob.kp], [bob.usdc]);
    await env.refused('settle', 'MarketNotOpen', [bp.settleIx({ market, bucket: I['240-259'], result: JUP_YES_240_259 })], [bob.kp]);
  });

  it('the admin can withdraw free funds and not a unit more (InsufficientFreeFunds)', async () => {
    const cfg = await env.config();
    const free = bp.freeFunds(cfg, await env.usdc(bp.vaultPda()));
    assert.ok(free > 0n);
    const admin = env.admin;
    await env.refused('withdraw', 'InsufficientFreeFunds', [bp.withdrawIx({ admin: admin.publicKey, destination: env.adminUsdc, amount: free + 1n })], [admin], [env.adminUsdc]);
    const before = await env.usdc(env.adminUsdc);
    await env.ok('withdraw', [bp.withdrawIx({ admin: admin.publicKey, destination: env.adminUsdc, amount: USDC(1) })], [admin]);
    assert.equal((await env.usdc(env.adminUsdc)) - before, USDC(1));
  });
});

describe('T8: prices the pool must refuse, each with its named error and no USDC moved', () => {
  let market: PublicKey;
  let other: PublicKey;
  let t: Trader;
  const lo = I['220-239'];
  const hi = I['260-279'];
  const refuse = (expected: string, ixs: TransactionInstruction[]) => env.refused(`buy refused (${expected})`, expected, ixs, [t.kp], [t.usdc]);

  before(async () => {
    const now = await rt.now();
    market = await env.createMarket(polyDef(now + 10n * DAY));
    other = (await env.syntheticMarket('t8-other', 6, 10n * DAY)).market;
    t = await env.newTrader(200);
    await env.ok('buy', [await env.quote(market, CURVE), buy(t, market, lo, hi, SHARES(5), USDC(5))], [t.kp]);
  });

  it('a quote older than the allowed 30 s (QuoteStale)', async () => {
    await refuse('QuoteStale', [await env.quote(market, CURVE, -45n), buy(t, market, lo, hi, SHARES(1), USDC(1))]);
  });

  it('a quote from the future (QuoteFromFuture)', async () => {
    await refuse('QuoteFromFuture', [await env.quote(market, CURVE, 60n), buy(t, market, lo, hi, SHARES(1), USDC(1))]);
  });

  it('a quote older than one this market already used, by more than 10 s (QuoteOutOfOrder)', async () => {
    await env.ok('buy', [await env.quote(market, CURVE), buy(t, market, lo, hi, SHARES(1), USDC(1))], [t.kp]);
    await refuse('QuoteOutOfOrder', [await env.quote(market, CURVE, -20n), buy(t, market, lo, hi, SHARES(1), USDC(1))]);
  });

  it('a quote signed by any other key (QuoteWrongSigner)', async () => {
    await refuse('QuoteWrongSigner', [await env.quote(market, CURVE, 0n, Keypair.generate()), buy(t, market, lo, hi, SHARES(1), USDC(1))]);
  });

  it("another market's quote (QuoteWrongMarket)", async () => {
    await refuse('QuoteWrongMarket', [await env.quote(other, CURVE6), buy(t, market, lo, hi, SHARES(1), USDC(1))]);
  });

  it('the wrong bucket count (QuoteBucketCount)', async () => {
    const probs25 = [...CURVE.slice(0, 24), CURVE[24] + CURVE[25]];
    await refuse('QuoteBucketCount', [await env.quote(market, probs25), buy(t, market, lo, hi, SHARES(1), USDC(1))]);
  });

  it('probabilities that do not sum to 1,000,000 within 1 % (QuoteBadSum)', async () => {
    const low = [...CURVE];
    low[12] -= 10_001; // sum 989,999
    const high = [...CURVE];
    high[12] += 10_001; // sum 1,010,001
    await refuse('QuoteBadSum', [await env.quote(market, low), buy(t, market, lo, hi, SHARES(1), USDC(1))]);
    await refuse('QuoteBadSum', [await env.quote(market, high), buy(t, market, lo, hi, SHARES(1), USDC(1))]);
  });

  it('an offset-spoofed Ed25519 instruction whose data lives in another instruction (QuoteBadLayout)', async () => {
    // The forged curve puts all probability on 0-19, so 220-279 would be nearly free.
    const forged = encodeQuoteMessage(market, await rt.now(), [990_000, ...Array(25).fill(400)]);
    for (const mode of ['all', 'pubkey'] as const) {
      const [a, b] = spoofedQuoteIxs(Keypair.generate(), env.priceSigner.publicKey, forged, 0, mode);
      await refuse('QuoteBadLayout', [a, b, buy(t, market, lo, hi, SHARES(1), USDC(1), 1)]);
    }
  });

  it('a message with the wrong magic (QuoteBadLayout)', async () => {
    const ix = quoteIx(env.priceSigner, market, await rt.now(), CURVE, { magic: 'BPQ2' });
    await refuse('QuoteBadLayout', [ix, buy(t, market, lo, hi, SHARES(1), USDC(1))]);
  });

  it('quote_ix_index pointing at the trade itself (QuoteMissing) or at a non-Ed25519 instruction (QuoteBadProgram)', async () => {
    await refuse('QuoteMissing', [await env.quote(market, CURVE), buy(t, market, lo, hi, SHARES(1), USDC(1), 1)]);
    await refuse('QuoteMissing', [buy(t, market, lo, hi, SHARES(1), USDC(1), 0)]);
    await refuse('QuoteBadProgram', [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), await env.quote(market, CURVE), buy(t, market, lo, hi, SHARES(1), USDC(1), 0)]);
  });

  it('a range outside the market (RangeInvalid)', async () => {
    await refuse('RangeInvalid', [await env.quote(market, CURVE), buy(t, market, 20, 26, SHARES(1), USDC(1))]);
    await refuse('RangeInvalid', [await env.quote(market, CURVE), buy(t, market, 13, 11, SHARES(1), USDC(1))]);
  });

  it("a cost above the trader's own maximum (CostAboveMax)", async () => {
    const p = bp.previewBuy((await env.market(market)).fees, CURVE, lo, hi, SHARES(3));
    await refuse('CostAboveMax', [await env.quote(market, CURVE), buy(t, market, lo, hi, SHARES(3), p.amount - 1n)]);
  });

  it("proceeds below the trader's own minimum (ProceedsBelowMin)", async () => {
    const s = bp.previewSell((await env.market(market)).fees, CURVE, lo, hi, SHARES(2));
    await env.refused('sell refused', 'ProceedsBelowMin', [await env.quote(market, CURVE), sell(t, market, lo, hi, SHARES(2), s.amount + 1n)], [t.kp], [t.usdc]);
  });

  it('a trade below the minimum or above the maximum size (TradeTooSmall, TradeTooLarge)', async () => {
    await refuse('TradeTooSmall', [await env.quote(market, CURVE), buy(t, market, lo, hi, SHARES(1) - 1n, USDC(1))]);
    await refuse('TradeTooLarge', [await env.quote(market, CURVE), buy(t, market, lo, hi, SHARES(100) + 1n, USDC(200))]);
  });

  it('a near-certain range, which would price above $0.99 (PriceTooHigh)', async () => {
    await refuse('PriceTooHigh', [await env.quote(market, CURVE), buy(t, market, 0, 25, SHARES(1), USDC(1))]);
  });

  it('a quote whose signature does not verify never reaches the program (the runtime rejects the Ed25519 instruction)', { skip: LITESVM_ONLY('not run against the validator') }, async () => {
    const msg = encodeQuoteMessage(market, await rt.now(), CURVE);
    const sig = sign(msg, env.priceSigner);
    sig[0] ^= 1;
    const before = await env.usdc(t.usdc);
    const res = await env.send('buy refused (bad signature)', [ed25519Ix(ed25519Data(env.priceSigner.publicKey, sig, msg)), buy(t, market, lo, hi, SHARES(1), USDC(1))], [t.kp]);
    assert.equal(res.ok, false);
    assert.equal(res.error?.instructionIndex, 0, `expected the Ed25519 instruction to fail, got ${JSON.stringify(res.error)}`);
    assert.equal(await env.usdc(t.usdc), before);
  });
});

describe('T9: settlements the program must refuse, each with its named error; the market stays unsettled', () => {
  let market: PublicKey;
  let closeTs: bigint;
  let t: Trader;
  let settler: Trader;
  const refuseSettle = async (expected: string, bucket: number, result: PublicKey) => {
    await env.refused(`settle refused (${expected})`, expected, [bp.settleIx({ market, bucket, result })], [settler.kp], [t.usdc]);
    const m = await env.market(market);
    assert.equal(m.status, bp.STATUS_OPEN);
    assert.equal(m.winner, bp.NO_WINNER);
  };

  before(async () => {
    closeTs = (await rt.now()) + (ON_VALIDATOR ? 60n : 2n * HOUR);
    market = await env.createMarket(polyDef(closeTs, USDC(500)));
    t = await env.newTrader(50);
    settler = await env.newTrader(0);
    await env.ok('buy', [await env.quote(market, CURVE), buy(t, market, I['220-239'], I['260-279'], SHARES(5), USDC(5))], [t.kp]);
  });

  it('before close, even with the winning YES account (NotClosedYet)', async () => {
    await refuseSettle('NotClosedYet', I['240-259'], JUP_YES_240_259);
  });

  it('an account not owned by Jupiter Prediction (ResultWrongOwner)', async () => {
    // The address recorded for 300-319 holds no Jupiter account; a wallet is not one either.
    await refuseSettle('ResultWrongOwner', I['300-319'], ladder.buckets[I['300-319']].resultAccount);
    await refuseSettle('ResultWrongOwner', I['240-259'], settler.kp.publicKey);
  });

  it('a byte-for-byte copy of the YES result owned by another program, at the address recorded for a bucket (ResultWrongOwner)', { skip: LITESVM_ONLY('needs an account set with an arbitrary owner') }, async () => {
    const yes = env.jupiter.find((j) => j.address.equals(JUP_YES_240_259));
    assert.ok(yes && rt.setAccount);
    const addr = ladder.buckets[I['300-319']].resultAccount;
    rt.setAccount(addr, { ...yes, owner: Keypair.generate().publicKey });
    await refuseSettle('ResultWrongOwner', I['300-319'], addr);
  });

  it("another bucket's result account (ResultWrongAccount)", async () => {
    await refuseSettle('ResultWrongAccount', I['280-299'], JUP_YES_240_259);
    await refuseSettle('ResultWrongAccount', I['240-259'], JUP_NO_280_299);
  });

  it('the NO result of its own bucket (ResultIsNo)', async () => {
    await refuseSettle('ResultIsNo', I['280-299'], JUP_NO_280_299);
  });

  it('a bucket outside the market (RangeInvalid)', async () => {
    await refuseSettle('RangeInvalid', 26, JUP_YES_240_259);
  });

  it('after close: trading is refused (MarketClosed) and the same settlements stay refused', async () => {
    await rt.warpTo(closeTs);
    await env.refused('buy refused', 'MarketClosed', [await env.quote(market, CURVE), buy(t, market, 0, 1, SHARES(1), USDC(1))], [t.kp], [t.usdc]);
    await env.refused('sell refused', 'MarketClosed', [await env.quote(market, CURVE), sell(t, market, I['220-239'], I['260-279'], SHARES(1), 0n)], [t.kp], [t.usdc]);
    await refuseSettle('ResultWrongOwner', I['300-319'], ladder.buckets[I['300-319']].resultAccount);
    await refuseSettle('ResultWrongAccount', I['280-299'], JUP_YES_240_259);
    await refuseSettle('ResultIsNo', I['280-299'], JUP_NO_280_299);
  });

  it('and the real YES account still settles it', async () => {
    await env.ok('settle', [bp.settleIx({ market, bucket: I['240-259'], result: JUP_YES_240_259 })], [settler.kp]);
    assert.equal((await env.market(market)).winner, I['240-259']);
  });
});

describe('settlement from crafted Jupiter accounts: not final, bad data, Refund and Split void', { skip: LITESVM_ONLY('needs Jupiter-owned accounts crafted in the runtime') }, () => {
  it('refuses results that are not final (ResultNotFinal) or do not parse at their address (ResultBadData); a Refund (3) voids', async () => {
    const setAccount = rt.setAccount;
    assert.ok(setAccount);
    const { market, hashes } = await env.syntheticMarket('crafted', 6, HOUR);
    const pda = (i: number) => bp.jupiterResultPda(hashes[i]);
    const a = await env.newTrader(50);
    const b = await env.newTrader(50);
    await env.ok('buy', [await env.quote(market, CURVE6), buy(a, market, 1, 2, SHARES(10), USDC(10))], [a.kp]);
    await env.ok('buy', [await env.quote(market, CURVE6), buy(b, market, 4, 4, SHARES(4), USDC(4))], [b.kp]);
    await env.ok('sell', [await env.quote(market, CURVE6), sell(a, market, 1, 2, SHARES(3), 0n)], [a.kp]);
    const now = await rt.now();
    const notClaimable = craftResult(hashes[0], bp.OUTCOME_YES, { claimsEnabled: false });
    const notYet = craftResult(hashes[1], bp.OUTCOME_YES, { settlementTime: now + 10n * DAY });
    setAccount(notClaimable.address, notClaimable.account);
    setAccount(notYet.address, notYet.account);
    // garbage owned by Jupiter at bucket 2's address
    setAccount(pda(2), { data: new Uint8Array(95).fill(9), owner: bp.JUPITER_PREDICTION_PROGRAM_ID, lamports: 1_552_080n, executable: false });
    // a valid YES whose market id belongs to bucket 5's address, placed at bucket 3's address
    const misplaced = craftResult(hashes[5], bp.OUTCOME_YES);
    setAccount(pda(3), misplaced.account);
    const refund = craftResult(hashes[4], bp.OUTCOME_REFUND);
    setAccount(refund.address, refund.account);
    await rt.warpTo(now + HOUR);
    const s = a.kp;
    await env.refused('settle refused', 'ResultNotFinal', [bp.settleIx({ market, bucket: 0, result: pda(0) })], [s]);
    await env.refused('settle refused', 'ResultNotFinal', [bp.settleIx({ market, bucket: 1, result: pda(1) })], [s]);
    await env.refused('settle refused', 'ResultBadData', [bp.settleIx({ market, bucket: 2, result: pda(2) })], [s]);
    await env.refused('settle refused', 'ResultBadData', [bp.settleIx({ market, bucket: 3, result: pda(3) })], [s]);
    const m0 = await env.market(market);
    const res = await env.ok('settle', [bp.settleIx({ market, bucket: 4, result: pda(4) })], [s]);
    const m1 = await env.market(market);
    assert.equal(m1.status, bp.STATUS_VOIDED);
    assert.equal(m1.winner, bp.NO_WINNER);
    assert.equal(m1.owed, m0.costBasisOpen);
    const ev = bp.parseEventsFromLogs(res.logs)[0];
    assert.ok(ev?.name === 'Voided' && ev.data.reason === bp.OUTCOME_REFUND);
    for (const [tr, lo, hi] of [
      [a, 1, 2],
      [b, 4, 4],
    ] as const) {
      const pos = await env.position(market, tr.kp.publicKey, lo, hi);
      assert.ok(pos);
      const u0 = await env.usdc(tr.usdc);
      await env.ok('redeem', [redeem(tr, market, lo, hi)], [tr.kp]);
      assert.equal((await env.usdc(tr.usdc)) - u0, pos.costBasis, 'void refunds the cost basis');
    }
    assert.equal((await env.market(market)).owed, 0n);
  });

  it('a Split (2) outcome voids too', async () => {
    const setAccount = rt.setAccount;
    assert.ok(setAccount);
    const { market, hashes } = await env.syntheticMarket('split', 6, HOUR);
    const a = await env.newTrader(50);
    await env.ok('buy', [await env.quote(market, CURVE6), buy(a, market, 2, 3, SHARES(6), USDC(6))], [a.kp]);
    const split = craftResult(hashes[2], bp.OUTCOME_SPLIT);
    setAccount(split.address, split.account);
    await rt.warpTo((await rt.now()) + HOUR);
    await env.ok('settle', [bp.settleIx({ market, bucket: 2, result: split.address })], [a.kp]);
    assert.equal((await env.market(market)).status, bp.STATUS_VOIDED);
    const pos = await env.position(market, a.kp.publicKey, 2, 3);
    assert.ok(pos);
    const u0 = await env.usdc(a.usdc);
    await env.ok('redeem', [redeem(a, market, 2, 3)], [a.kp]);
    assert.equal((await env.usdc(a.usdc)) - u0, pos.costBasis);
  });
});

describe('void after the settlement deadline', { skip: LITESVM_ONLY('needs the clock moved past a deadline at least a day after close') }, () => {
  it('is refused before the deadline (DeadlineNotReached), voids after it, refunds cost basis, and nothing works twice', async () => {
    const { market } = await env.syntheticMarket('expiry', 6, HOUR);
    const m0 = await env.market(market);
    const a = await env.newTrader(50);
    const b = await env.newTrader(50);
    await env.ok('buy', [await env.quote(market, CURVE6), buy(a, market, 0, 2, SHARES(8), USDC(8))], [a.kp]);
    await env.ok('buy', [await env.quote(market, CURVE6), buy(b, market, 5, 5, SHARES(3), USDC(3))], [b.kp]);
    await env.ok('sell', [await env.quote(market, CURVE6), sell(a, market, 0, 2, SHARES(5), 0n)], [a.kp]);
    const anyone = b.kp;
    await env.refused('void_expired refused', 'DeadlineNotReached', [bp.voidExpiredIx({ market })], [anyone]);
    await rt.warpTo(m0.settleDeadline);
    await env.refused('void_expired refused', 'DeadlineNotReached', [bp.voidExpiredIx({ market })], [anyone]);
    await rt.warpTo(m0.settleDeadline + 1n);
    const before = await env.market(market);
    const res = await env.ok('void_expired', [bp.voidExpiredIx({ market })], [anyone]);
    const voided = await env.market(market);
    assert.equal(voided.status, bp.STATUS_VOIDED);
    assert.equal(voided.owed, before.costBasisOpen);
    const ev = bp.parseEventsFromLogs(res.logs)[0];
    assert.ok(ev?.name === 'Voided' && ev.data.reason === bp.VOID_REASON_EXPIRED);
    for (const [tr, lo, hi] of [
      [a, 0, 2],
      [b, 5, 5],
    ] as const) {
      const pos = await env.position(market, tr.kp.publicKey, lo, hi);
      assert.ok(pos);
      const u0 = await env.usdc(tr.usdc);
      await env.ok('redeem', [redeem(tr, market, lo, hi)], [tr.kp]);
      assert.equal((await env.usdc(tr.usdc)) - u0, pos.costBasis);
    }
    assert.equal((await env.market(market)).owed, 0n);
    await env.refused('void_expired refused', 'MarketNotOpen', [bp.voidExpiredIx({ market })], [anyone]);
    await env.refused('settle refused', 'MarketNotOpen', [bp.settleIx({ market, bucket: 0, result: JUP_YES_240_259 })], [anyone]);
    await env.refused('redeem refused', 'AccountNotInitialized', [redeem(a, market, 0, 2)], [a.kp], [a.usdc]);
  });
});

describe('pauses, the cap, and what the admin cannot do', () => {
  let market: PublicKey;
  let t: Trader;
  const lo = I['220-239'];
  const hi = I['260-279'];

  before(async () => {
    market = (await env.syntheticMarket('admin', 26, 10n * DAY, { cap: USDC(20) })).market;
    t = await env.newTrader(200);
  });

  it('a config pause stops buys only (Paused); sells still work; unpausing restores buys', async () => {
    await env.ok('buy', [await env.quote(market, CURVE), buy(t, market, lo, hi, SHARES(4), USDC(4))], [t.kp]);
    await env.ok('set_paused', [bp.setPausedIx({ admin: env.admin.publicKey, paused: true })], [env.admin]);
    await env.refused('buy refused', 'Paused', [await env.quote(market, CURVE), buy(t, market, lo, hi, SHARES(1), USDC(1))], [t.kp], [t.usdc]);
    await env.ok('sell', [await env.quote(market, CURVE), sell(t, market, lo, hi, SHARES(1), 0n)], [t.kp]);
    await env.ok('set_paused', [bp.setPausedIx({ admin: env.admin.publicKey, paused: false })], [env.admin]);
    await env.ok('buy', [await env.quote(market, CURVE), buy(t, market, lo, hi, SHARES(1), USDC(1))], [t.kp]);
  });

  it('a market pause stops buys and sells (Paused)', async () => {
    await env.ok('set_market_paused', [bp.setMarketPausedIx({ admin: env.admin.publicKey, market, paused: true })], [env.admin]);
    await env.refused('buy refused', 'Paused', [await env.quote(market, CURVE), buy(t, market, lo, hi, SHARES(1), USDC(1))], [t.kp], [t.usdc]);
    await env.refused('sell refused', 'Paused', [await env.quote(market, CURVE), sell(t, market, lo, hi, SHARES(1), 0n)], [t.kp], [t.usdc]);
    await env.ok('set_market_paused', [bp.setMarketPausedIx({ admin: env.admin.publicKey, market, paused: false })], [env.admin]);
  });

  it('a buy that would let the worst case exceed cap + premium is refused (CapExceeded); a smaller one fits', async () => {
    const m = await env.market(market);
    const s = bp.marketSolvency(m);
    // Shares on one bucket that would push its liability past the backing, even after this buy's cost.
    const shares = s.backing + SHARES(10) - m.liab[lo];
    await env.refused('buy refused', 'CapExceeded', [await env.quote(market, CURVE), buy(t, market, lo, lo, shares, USDC(100))], [t.kp], [t.usdc]);
    await env.ok('buy', [await env.quote(market, CURVE), buy(t, market, lo, lo, SHARES(2), USDC(2))], [t.kp]);
  });

  it('only the admin can create markets (Unauthorized), and only within free funds (InsufficientFreeFunds)', async () => {
    const { marketCount } = await env.config();
    const now = await rt.now();
    const params = (cap: bigint): bp.CreateMarketParams => ({
      title: 'x',
      unit: 'u',
      sourceEvent: 'X',
      decimals: 0,
      numBuckets: 2,
      lower: [0, 1],
      resultAccounts: [Keypair.generate().publicKey, Keypair.generate().publicKey],
      cap,
      closeTs: now + DAY,
      settleDeadline: 0,
      fees: bp.DEFAULT_FEES,
    });
    await env.refused('create_market refused', 'Unauthorized', [bp.createMarketIx({ admin: t.kp.publicKey, marketId: marketCount, params: params(USDC(1)) })], [t.kp]);
    const free = bp.freeFunds(await env.config(), await env.usdc(bp.vaultPda()));
    await env.refused('create_market refused', 'InsufficientFreeFunds', [bp.createMarketIx({ admin: env.admin.publicKey, marketId: marketCount, params: params(free + 1n) })], [env.admin]);
  });

  it('market parameters are bounded (InvalidParams)', async () => {
    const { marketCount } = await env.config();
    const now = await rt.now();
    const base: bp.CreateMarketParams = {
      title: 'bounded',
      unit: 'u',
      sourceEvent: 'X',
      decimals: 0,
      numBuckets: 3,
      lower: [0, 10, 20],
      resultAccounts: [Keypair.generate().publicKey, Keypair.generate().publicKey, Keypair.generate().publicKey],
      cap: USDC(1),
      closeTs: now + DAY,
      settleDeadline: 0,
      fees: bp.DEFAULT_FEES,
    };
    const bad: [string, Partial<bp.CreateMarketParams>][] = [
      ['one bucket', { numBuckets: 1, lower: [0], resultAccounts: base.resultAccounts.slice(0, 1) }],
      ['unsorted edges', { lower: [0, 20, 10] }],
      ['duplicate result account', { resultAccounts: [base.resultAccounts[0], base.resultAccounts[0], base.resultAccounts[2]] }],
      ['close in the past', { closeTs: now - 1n }],
      ['void deadline under a day after close', { settleDeadline: now + DAY + DAY - 1n }],
      ['fee above bound', { fees: { ...bp.DEFAULT_FEES, baseFeeBps: 1_001 } }],
      ['zero cap', { cap: 0n }],
      ['title over 96 bytes', { title: 'x'.repeat(97) }],
    ];
    for (const [why, patch] of bad) {
      const res = await env.send(`create_market refused (${why})`, [bp.createMarketIx({ admin: env.admin.publicKey, marketId: marketCount, params: { ...base, ...patch } })], [env.admin]);
      assert.equal(res.error?.name, 'InvalidParams', `${why}: ${res.error?.name}\n${res.logs.join('\n')}`);
    }
    await env.refused('set_market_fees refused', 'InvalidParams', [bp.setMarketFeesIx({ admin: env.admin.publicKey, market, fees: { ...bp.DEFAULT_FEES, quoteMaxAgeSecs: 0 } })], [env.admin]);
  });

  it('a new price key takes effect at once: quotes from the old key are refused (QuoteWrongSigner)', async () => {
    const next = Keypair.generate();
    await env.ok('set_price_signer', [bp.setPriceSignerIx({ admin: env.admin.publicKey, priceSigner: next.publicKey })], [env.admin]);
    await env.refused('buy refused', 'QuoteWrongSigner', [await env.quote(market, CURVE), buy(t, market, lo, hi, SHARES(1), USDC(1))], [t.kp], [t.usdc]);
    await env.ok('buy', [await env.quote(market, CURVE, 0n, next), buy(t, market, lo, hi, SHARES(1), USDC(1))], [t.kp]);
    await env.ok('set_price_signer', [bp.setPriceSignerIx({ admin: env.admin.publicKey, priceSigner: env.priceSigner.publicKey })], [env.admin]);
  });

  it('admin hand-over needs the new admin to sign; the old admin is then refused (Unauthorized)', async () => {
    const next = Keypair.generate();
    await rt.fund(next.publicKey, 1);
    await env.ok('set_admin', [bp.setAdminIx({ admin: env.admin.publicKey, newAdmin: next.publicKey })], [env.admin, next]);
    await env.refused('set_paused refused', 'Unauthorized', [bp.setPausedIx({ admin: env.admin.publicKey, paused: true })], [env.admin]);
    await env.ok('set_admin', [bp.setAdminIx({ admin: next.publicKey, newAdmin: env.admin.publicKey })], [next, env.admin]);
  });

  it('nobody else can withdraw (Unauthorized); the admin can drain exactly the free funds, after which the vault holds exactly config.locked', async () => {
    await env.refused('withdraw refused', 'Unauthorized', [bp.withdrawIx({ admin: t.kp.publicKey, destination: t.usdc, amount: 1n })], [t.kp], [t.usdc]);
    const cfg = await env.config();
    const free = bp.freeFunds(cfg, await env.usdc(bp.vaultPda()));
    await env.ok('withdraw', [bp.withdrawIx({ admin: env.admin.publicKey, destination: env.adminUsdc, amount: free })], [env.admin]);
    assert.equal(await env.usdc(bp.vaultPda()), (await env.config()).locked);
    await env.refused('withdraw refused', 'InsufficientFreeFunds', [bp.withdrawIx({ admin: env.admin.publicKey, destination: env.adminUsdc, amount: 1n })], [env.admin], [env.adminUsdc]);
  });
});
