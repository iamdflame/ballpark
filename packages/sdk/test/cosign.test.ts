import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import nacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';
import type { CurveService, FairCurve } from '../src/curve.ts';
import { BALLPARK_PROGRAM_ID, DEFAULT_FEES, type FeeParams } from '../src/program/constants.ts';
import { redeemIx, tradeInstructions, type TradeLeg } from '../src/program/instructions.ts';
import { associatedTokenAddress, marketPda } from '../src/program/pda.ts';
import { previewBuy, previewSell } from '../src/program/pricing.ts';
import { ed25519InstructionFromSignedQuote, signQuote } from '../src/quote.ts';
import { CosignError, cosignMessage, lastLook, quotedSpread, readTradeForCosign } from '../src/server/cosign.ts';
import { PriceService, ServiceError } from '../src/server/price-service.ts';

const priceSigner = Keypair.generate();
const trader = Keypair.generate();
const market = marketPda(7);
const otherMarket = marketPda(8);
const usdc = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
const traderUsdc = associatedTokenAddress(trader.publicKey, usdc);
const NOW = 1_796_700_000;
const PROBS = [50_000, 100_000, 150_000, 200_000, 200_000, 150_000, 100_000, 50_000]; // 8 buckets, sum 1_000_000
const FEES: FeeParams = { ...DEFAULT_FEES, quoteMaxAgeSecs: 20 };
const ids = { priceSigner: priceSigner.publicKey, programId: BALLPARK_PROGRAM_ID };

function quote(o: { ts?: number; probs?: number[]; signer?: Keypair; market?: PublicKey } = {}) {
  return signQuote({ market: o.market ?? market, probs: o.probs ?? PROBS, signer: o.signer ?? priceSigner, ts: o.ts ?? NOW });
}

const pre = () => [ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 })];
const buy = (shares = 5_000_000n, lo = 2, hi = 4): TradeLeg => ({ side: 'buy', lo, hi, shares, maxCost: 10_000_000n });
const sell = (shares = 5_000_000n, lo = 2, hi = 4): TradeLeg => ({ side: 'sell', lo, hi, shares, minProceeds: 0n });

function tradeIxs(o: { legs?: TradeLeg[]; q?: ReturnType<typeof quote>; extra?: TransactionInstruction[] } = {}) {
  return [
    ...tradeInstructions({ trader: trader.publicKey, market, traderUsdc, quote: o.q ?? quote(), legs: o.legs ?? [buy()], preInstructions: pre(), priceSigner: priceSigner.publicKey }),
    ...(o.extra ?? []),
  ];
}

function signed(ixs: TransactionInstruction[], o: { payer?: Keypair; signers?: Keypair[]; alts?: AddressLookupTableAccount[] } = {}): VersionedTransaction {
  const payer = o.payer ?? trader;
  const msg = new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58(), instructions: ixs }).compileToV0Message(o.alts);
  const tx = new VersionedTransaction(msg);
  tx.sign(o.signers ?? [payer]);
  return tx;
}

function refused(fn: () => unknown): CosignError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(CosignError);
    return e as CosignError;
  }
  throw new Error('expected a refusal');
}

describe('readTradeForCosign: only a well-formed Ballpark trade is countersigned', () => {
  it('reads a wallet-signed buy: legs, market, quote, and a signature that completes the transaction', () => {
    const tx = signed(tradeIxs({ legs: [buy(5_000_000n, 2, 4)] }));
    const t = readTradeForCosign(tx.serialize(), ids);
    expect(t.market.equals(market)).toBe(true);
    expect(t.payer.equals(trader.publicKey)).toBe(true);
    expect(t.legs).toEqual([{ side: 'buy', lo: 2, hi: 4, shares: 5_000_000n, limit: 10_000_000n, quoteIxIndex: 2, ixIndex: 3 }]);
    expect(Number(t.quote.ts)).toBe(NOW);
    const sig = cosignMessage(t.message, priceSigner.secretKey);
    tx.addSignature(priceSigner.publicKey, sig);
    const m = tx.message.serialize();
    expect(nacl.sign.detached.verify(m, tx.signatures[0]!, trader.publicKey.toBytes())).toBe(true);
    expect(nacl.sign.detached.verify(m, tx.signatures[1]!, priceSigner.publicKey.toBytes())).toBe(true);
  });

  it('accepts several legs on one quote (move a range: sell one, buy another)', () => {
    const t = readTradeForCosign(signed(tradeIxs({ legs: [sell(1_000_000n, 1, 2), buy(1_000_000n, 3, 5)] })).serialize(), ids);
    expect(t.legs.map((l) => `${l.side} ${l.lo}-${l.hi}`)).toEqual(['sell 1-2', 'buy 3-5']);
  });

  it('accepts other programs that never see the price signer (a wallet guard, a memo)', () => {
    const memo = new TransactionInstruction({ programId: new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'), keys: [], data: Buffer.from('hi') });
    expect(readTradeForCosign(signed(tradeIxs({ extra: [memo] })).serialize(), ids).legs).toHaveLength(1);
  });

  it('refuses a transaction the trader has not signed, or signed differently', () => {
    const unsigned = new VersionedTransaction(signed(tradeIxs()).message);
    expect(refused(() => readTradeForCosign(unsigned.serialize(), ids)).message).toMatch(/wallet signature/);
    const tx = signed(tradeIxs());
    tx.signatures[0]![5] ^= 1;
    expect(refused(() => readTradeForCosign(tx.serialize(), ids)).code).toBe('BadTransaction');
  });

  it('refuses the price signer anywhere but the read-only co-signer of a buy or sell', () => {
    // given to another program, even read-only
    const peek = new TransactionInstruction({ programId: new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'), keys: [{ pubkey: priceSigner.publicKey, isSigner: true, isWritable: false }], data: Buffer.from('x') });
    expect(refused(() => readTradeForCosign(signed(tradeIxs({ extra: [peek] })).serialize(), ids)).message).toMatch(/given the price signer/);
    // a transfer out of it makes it writable
    const drain = SystemProgram.transfer({ fromPubkey: priceSigner.publicKey, toPubkey: trader.publicKey, lamports: 1 });
    expect(refused(() => readTradeForCosign(signed(tradeIxs({ extra: [drain] })).serialize(), ids)).message).toMatch(/two signers/);
    // as the fee payer
    const asPayer = signed(tradeIxs(), { payer: priceSigner, signers: [priceSigner] });
    expect(refused(() => readTradeForCosign(asPayer.serialize(), ids)).code).toBe('BadTransaction');
  });

  it('refuses a third signer, other Ballpark instructions, two quotes, a second market, lookup tables', () => {
    const third = Keypair.generate();
    const extraSigner = SystemProgram.transfer({ fromPubkey: third.publicKey, toPubkey: trader.publicKey, lamports: 1 });
    expect(refused(() => readTradeForCosign(signed(tradeIxs({ extra: [extraSigner] }), { signers: [trader, third] }).serialize(), ids)).message).toMatch(/two signers/);

    const redeem = redeemIx({ owner: trader.publicKey, market, lo: 0, hi: 0, ownerUsdc: traderUsdc });
    expect(refused(() => readTradeForCosign(signed(tradeIxs({ extra: [redeem] })).serialize(), ids)).message).toMatch(/other than buy or sell/);

    const second = ed25519InstructionFromSignedQuote(quote({ probs: [...PROBS].reverse() }));
    expect(refused(() => readTradeForCosign(signed(tradeIxs({ extra: [second] })).serialize(), ids)).message).toMatch(/exactly one quote/);

    const elsewhere = tradeInstructions({ trader: trader.publicKey, market: otherMarket, traderUsdc, quote: quote({ market: otherMarket }), legs: [buy()], priceSigner: priceSigner.publicKey }).slice(-1);
    expect(refused(() => readTradeForCosign(signed(tradeIxs({ extra: elsewhere })).serialize(), ids)).message).toMatch(/same market/);

    const vault = tradeIxs()[3]!.keys.find((k) => k.isWritable && !k.isSigner && !k.pubkey.equals(market))!.pubkey;
    const alt = new AddressLookupTableAccount({ key: Keypair.generate().publicKey, state: { deactivationSlot: BigInt('18446744073709551615'), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses: [vault] } });
    expect(refused(() => readTradeForCosign(signed(tradeIxs(), { alts: [alt] }).serialize(), ids)).message).toMatch(/lookup tables/);
  });

  it('refuses a quote signed by any other key (403)', () => {
    const e = refused(() => readTradeForCosign(signed(tradeIxs({ q: quote({ signer: Keypair.generate() }) })).serialize(), ids));
    expect([e.status, e.code]).toEqual([403, 'WrongSigner']);
  });

  it('refuses garbage and oversized input', () => {
    expect(refused(() => readTradeForCosign(new Uint8Array([1, 2, 3]), ids)).code).toBe('BadTransaction');
    expect(refused(() => readTradeForCosign(new Uint8Array(1300), ids)).code).toBe('BadTransaction');
  });
});

describe('lastLook: the pool countersigns only while the live price is still inside the quoted spread', () => {
  const t = (legs: TradeLeg[], ts = NOW) => readTradeForCosign(signed(tradeIxs({ legs, q: quote({ ts }) })).serialize(), ids);
  const shift = (probs: number[], i: number, d: number) => {
    // move d ppm into bucket i from the last bucket, keeping the sum at 1_000_000
    const p = [...probs];
    p[i]! += d;
    p[p.length - 1]! -= d;
    return p;
  };
  const base = { fees: FEES, nowSecs: NOW + 3, maxAgeSecs: 20 };

  it('passes when nothing moved, and reports what it compared', () => {
    const r = lastLook(t([buy()]), { ...base, liveProbs: PROBS });
    expect(r.ageSecs).toBe(3);
    const quoted = previewBuy(FEES, PROBS, 2, 4, 5_000_000n).pricePpm;
    const bid = previewSell(FEES, PROBS, 2, 4, 5_000_000n).pricePpm;
    expect(r.legs[0]).toEqual({ side: 'buy', lo: 2, hi: 4, quotedPricePpm: quoted.toString(), liveFairPpm: '550000', spreadPpm: [bid.toString(), quoted.toString()] });
  });

  it('a buy passes a move inside the fee and is refused one ppm past it', () => {
    const quoted = Number(previewBuy(FEES, PROBS, 2, 4, 5_000_000n).pricePpm); // 550_000 * (1 + 1% + 2%/3), rounded up
    const room = quoted - 550_000;
    expect(room).toBeGreaterThan(0);
    expect(() => lastLook(t([buy()]), { ...base, liveProbs: shift(PROBS, 3, room) })).not.toThrow();
    const e = refused(() => lastLook(t([buy()]), { ...base, liveProbs: shift(PROBS, 3, room + 1) }));
    expect([e.status, e.code]).toEqual([409, 'PriceMoved']);
  });

  it('a sell is refused when the live fair price fell below what the pool would pay', () => {
    const paid = Number(previewSell(FEES, PROBS, 2, 4, 5_000_000n).pricePpm);
    const room = 550_000 - paid;
    expect(() => lastLook(t([sell()]), { ...base, liveProbs: shift(PROBS, 3, -room) })).not.toThrow();
    expect(refused(() => lastLook(t([sell()]), { ...base, liveProbs: shift(PROBS, 3, -(room + 1)) })).code).toBe('PriceMoved');
  });

  it('is fair both ways: a move against the trader past the spread is refused too', () => {
    const ask = Number(previewBuy(FEES, PROBS, 2, 4, 5_000_000n).pricePpm);
    const bid = Number(previewSell(FEES, PROBS, 2, 4, 5_000_000n).pricePpm);
    // a buyer would now pay the old, higher price for a range worth less than the quoted bid
    expect(() => lastLook(t([buy()]), { ...base, liveProbs: shift(PROBS, 3, bid - 550_000) })).not.toThrow();
    const down = refused(() => lastLook(t([buy()]), { ...base, liveProbs: shift(PROBS, 3, bid - 550_000 - 1) }));
    expect([down.status, down.code]).toEqual([409, 'PriceMoved']);
    expect(down.message).toMatch(/against the trader/);
    // a seller would now get the old, lower price for a range worth more than the quoted ask
    expect(() => lastLook(t([sell()]), { ...base, liveProbs: shift(PROBS, 3, ask - 550_000) })).not.toThrow();
    expect(refused(() => lastLook(t([sell()]), { ...base, liveProbs: shift(PROBS, 3, ask - 550_000 + 1) })).message).toMatch(/against the trader/);
  });

  it('lets a trade through when a fresh quote could not do better for the trader', () => {
    // a buy at the minimum price (1 cent): bucket 0 is 4_000 ppm, so the quoted ask is the 10_000 ppm floor
    const thin = [4_000, ...PROBS.slice(1, -1), PROBS[PROBS.length - 1]! + PROBS[0]! - 4_000];
    const tt = (legs: TradeLeg[]) => readTradeForCosign(signed(tradeIxs({ legs, q: quote({ probs: thin }) })).serialize(), ids);
    expect(() => lastLook(tt([buy(1_000_000n, 0, 0)]), { ...base, liveProbs: shift(thin, 0, -3_000) })).not.toThrow();
    // ...but the same move on a range priced above the floor is refused for the buyer's sake
    expect(refused(() => lastLook(t([buy(1_000_000n, 1, 1)]), { ...base, liveProbs: shift(PROBS, 1, -10_000) })).message).toMatch(/against the trader/);
  });

  it('quotedSpread agrees with the program mirror on both sides', () => {
    for (const fees of [FEES, { ...FEES, baseFeeBps: 0, narrowFeeBps: 6_528, impactBpsPerK: 1_000, minPricePpm: 50_000 }]) {
      for (let lo = 0; lo < PROBS.length; lo++) {
        for (let hi = lo; hi < PROBS.length; hi++) {
          for (const shares of [1n, 999_999n, 5_000_000n, 250_000_000_000n]) {
            const s = quotedSpread(fees, PROBS, lo, hi, shares);
            expect(s.bid).toBe(previewSell(fees, PROBS, lo, hi, shares).pricePpm);
            if (s.ask <= 990_000n) expect(s.ask).toBe(previewBuy(fees, PROBS, lo, hi, shares).pricePpm);
            else expect(() => previewBuy(fees, PROBS, lo, hi, shares)).toThrow(/PriceTooHigh/);
          }
        }
      }
    }
  });

  it('every leg is checked: a fine buy does not carry a stale sell', () => {
    const legs = [buy(1_000_000n, 5, 6), sell(1_000_000n, 2, 3)];
    expect(refused(() => lastLook(t(legs), { ...base, liveProbs: shift(PROBS, 2, -60_000) })).code).toBe('PriceMoved');
  });

  it('refuses a quote too old to land, or stamped in the future', () => {
    expect(() => lastLook(t([buy()], NOW), { ...base, nowSecs: NOW + 16, liveProbs: PROBS })).not.toThrow();
    const e = refused(() => lastLook(t([buy()], NOW), { ...base, nowSecs: NOW + 17, liveProbs: PROBS }));
    expect([e.status, e.code]).toEqual([410, 'QuoteExpired']);
    expect(refused(() => lastLook(t([buy()], NOW + 10), { ...base, nowSecs: NOW, liveProbs: PROBS })).code).toBe('BadTransaction');
  });

  it('refuses when the live curve has another bucket count', () => {
    expect(refused(() => lastLook(t([buy()]), { ...base, liveProbs: PROBS.slice(1) })).status).toBe(503);
  });
});

describe('PriceService.cosign', () => {
  const listed = {
    market: market.toBase58(),
    eventId: 'POLY-1',
    status: 'created' as const,
    numBuckets: PROBS.length,
    closeTs: NOW + 86_400,
    buckets: PROBS.map((_, i) => ({ marketId: `POLY-${100 + i}` })),
  };
  const curve = (probs: number[] | null, reason?: string): FairCurve =>
    ({ eventId: 'POLY-1', sourceFetchedAt: NOW * 1000, computedAt: NOW * 1000, buckets: [], rawSum: 1, coverage: 1, ok: !!probs, reason, probs }) as FairCurve;
  const service = (live: FairCurve, o: { closeTs?: number; fees?: FeeParams | null } = {}) =>
    new PriceService({
      markets: [{ ...listed, closeTs: o.closeTs ?? listed.closeTs }],
      curves: { getCurve: async () => live } as unknown as CurveService,
      signer: priceSigner,
      marketFees: async () => (o.fees === undefined ? FEES : o.fees),
      now: () => (NOW + 2) * 1000,
    });
  const b64 = (tx: VersionedTransaction) => Buffer.from(tx.serialize()).toString('base64');

  it('returns the price signer signature for a fresh, fair trade', async () => {
    const tx = signed(tradeIxs());
    const r = await service(curve(PROBS)).cosign(b64(tx));
    expect(r.signer).toBe(priceSigner.publicKey.toBase58());
    expect(r.market).toBe(market.toBase58());
    expect(nacl.sign.detached.verify(tx.message.serialize(), Buffer.from(r.signature_b64, 'base64'), priceSigner.publicKey.toBytes())).toBe(true);
  });

  it('maps every refusal to a status', async () => {
    const tx = b64(signed(tradeIxs()));
    const status = async (p: Promise<unknown>) => {
      try {
        await p;
        return 200;
      } catch (e) {
        expect(e).toBeInstanceOf(ServiceError);
        return `${(e as ServiceError).status} ${(e as ServiceError).code}`;
      }
    };
    expect(await status(service(curve(null, 'resolved: "300-319" won')).cosign(tx))).toBe('503 PriceCheckUnavailable');
    expect(await status(service(curve(PROBS), { closeTs: NOW + 300 }).cosign(tx))).toBe('409 MarketClosing');
    expect(await status(service(curve(PROBS)).cosign('not base64!'))).toBe('400 BadTransaction');
    const unlisted = b64(signed(tradeInstructions({ trader: trader.publicKey, market: otherMarket, traderUsdc, quote: quote({ market: otherMarket }), legs: [buy()], preInstructions: pre(), priceSigner: priceSigner.publicKey })));
    expect(await status(service(curve(PROBS)).cosign(unlisted))).toBe('404 UnknownMarket');
    // without known fees the check prices with none: a move that the fee would have covered is refused
    const up = [...PROBS];
    up[3]! += 1_000;
    up[7]! -= 1_000;
    expect(await status(service(curve(up)).cosign(tx))).toBe(200);
    expect(await status(service(curve(up), { fees: null }).cosign(tx))).toBe('409 PriceMoved');
  });
});
