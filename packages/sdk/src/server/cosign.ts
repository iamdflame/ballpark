// The last look. Every buy and sell carries two signatures: the trader's, and the price signer's over the whole
// transaction (the program takes `price_signer` as a Signer on Buy and Sell). The trader's wallet signs first. This
// module then reads that signed transaction, checks that it is exactly a Ballpark trade at a price the pool still
// stands behind, and only then returns the price signer's signature. It never broadcasts, so a transaction it
// declines cannot land: nothing is charged.
//
// Why: a signed quote stays valid on chain for quote_max_age_secs. Without this step a trader could hold a quote and
// send it only if the price moved their way in the meantime (SECURITY-READ.md H1). With it, the price is checked again
// after the wallet has signed, right before the transaction goes out.
//
// Refusals carry an HTTP status and a code the app turns into plain words:
//   400 BadTransaction         unreadable; address lookup tables; not exactly two signers (the trader as fee payer, and
//                              the price signer as the one read-only signer); the price signer used anywhere but a
//                              Ballpark buy or sell; any other Ballpark instruction; not exactly one quote; a leg whose
//                              trader is not the fee payer or whose market is not the quote's; no valid trader signature
//   403 WrongSigner            the quote inside was signed by another key
//   410 QuoteExpired           the quote is too old to land before the program's own limit
//   409 PriceMoved             at the live fair price the pool would now lose on this trade
//   (the price service adds 404 UnknownMarket, 409 MarketClosing and 503 PriceCheckUnavailable)

import { PublicKey, VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { MAX_PRICE_PPM, type FeeParams } from '../program/constants.ts';
import { BALLPARK_IDL } from '../program/idl/idl.ts';
import { feeBps, impactBps, priceSell, rangeProbPpm } from '../program/pricing.ts';
import { ED25519_PROGRAM_ID, type QuoteFields, decodeQuoteMessage, parseEd25519InstructionData, verifyQuoteSignature } from '../quote.ts';

/** The co-signature must leave this many seconds of the quote's life for the transaction to land. */
export const COSIGN_LAND_MARGIN_SECS = 4;
/** A quote stamped this far ahead of the server clock is still accepted (the program allows 5 s). */
export const COSIGN_FUTURE_TOLERANCE_SECS = 5;
/** Legs that may share one quote in one transaction. */
export const COSIGN_MAX_LEGS = 4;
/** Solana's packet limit. */
export const MAX_TRANSACTION_BYTES = 1232;

export class CosignError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.name = 'CosignError';
  }
}

function bad(message: string): never {
  throw new CosignError(400, 'BadTransaction', message);
}

type IdlIx = { name: string; discriminator: readonly number[]; accounts: readonly { name: string }[] };

function idlInstruction(name: 'buy' | 'sell'): IdlIx {
  const def = (BALLPARK_IDL.instructions as unknown as readonly IdlIx[]).find((i) => i.name === name);
  if (!def) throw new Error(`IDL has no instruction ${name}`);
  return def;
}

const startsWith = (data: Uint8Array, prefix: readonly number[]) => data.length >= prefix.length && prefix.every((b, i) => data[i] === b);

export interface CosignLeg {
  side: 'buy' | 'sell';
  lo: number;
  hi: number;
  shares: bigint;
  /** max_cost (buy) or min_proceeds (sell), USDC base units */
  limit: bigint;
  quoteIxIndex: number;
  /** position of this instruction in the transaction */
  ixIndex: number;
}

export interface TradeForCosign {
  tx: VersionedTransaction;
  /** the exact bytes both signatures cover */
  message: Uint8Array;
  payer: PublicKey;
  /** the trader's signature, base58: the transaction id */
  txSignature: string;
  market: PublicKey;
  quote: QuoteFields;
  quoteIxIndex: number;
  legs: CosignLeg[];
}

/**
 * Reads a wallet-signed transaction and checks its shape. Throws CosignError. Does not look at prices or the clock
 * (see lastLook) and does not sign (see cosignMessage).
 */
export function readTradeForCosign(bytes: Uint8Array, opts: { priceSigner: PublicKey; programId: PublicKey }): TradeForCosign {
  if (bytes.length === 0 || bytes.length > MAX_TRANSACTION_BYTES) bad(`transaction is ${bytes.length} bytes`);
  let tx: VersionedTransaction;
  try {
    tx = VersionedTransaction.deserialize(bytes);
  } catch {
    return bad('not a transaction this service can read');
  }
  const msg = tx.message;
  if ((msg.addressTableLookups ?? []).length > 0) bad('address lookup tables are not accepted');
  const keys = msg.staticAccountKeys;
  const h = msg.header;
  if (h.numRequiredSignatures !== 2 || h.numReadonlySignedAccounts !== 1) bad('a trade has exactly two signers: the trader, then the price signer');
  if (tx.signatures.length !== 2 || keys.length < 2) bad('a trade has exactly two signatures');
  const payer = keys[0]!;
  if (!keys[1]!.equals(opts.priceSigner)) bad('the second signer is not this price signer');
  if (payer.equals(opts.priceSigner)) bad('the price signer cannot pay for a trade');
  if (keys.slice(2).some((k) => k.equals(opts.priceSigner))) bad('the price signer appears twice');

  const message = msg.serialize();
  const payerSig = tx.signatures[0]!;
  if (payerSig.every((b) => b === 0) || !nacl.sign.detached.verify(message, payerSig, payer.toBytes())) bad("the trader's wallet signature is missing or does not match");

  const buy = idlInstruction('buy');
  const sell = idlInstruction('sell');
  const legs: CosignLeg[] = [];
  let market: PublicKey | null = null;
  let quoteIx: { index: number; data: Uint8Array } | null = null;
  let quoteIxCount = 0;

  for (const [index, ix] of msg.compiledInstructions.entries()) {
    if (ix.programIdIndex >= keys.length) bad(`instruction ${index} names a program outside the account list`);
    const programId = keys[ix.programIdIndex]!;
    if (ix.programIdIndex === 1) bad('the price signer is not a program');
    if (ix.accountKeyIndexes.some((k) => k >= keys.length)) bad(`instruction ${index} names an account outside the account list`);
    if (programId.equals(ED25519_PROGRAM_ID)) {
      quoteIxCount++;
      quoteIx = { index, data: ix.data };
      if (ix.accountKeyIndexes.includes(1)) bad('the price signer is passed to the Ed25519 program');
      continue;
    }
    if (!programId.equals(opts.programId)) {
      // Anything else (compute budget, creating the trader's USDC account, a wallet's own guard instructions) may stay,
      // as long as it cannot see the price signer: a program can only use a signature on an account it is given.
      if (ix.accountKeyIndexes.includes(1)) bad(`instruction ${index} (${programId.toBase58()}) is given the price signer`);
      continue;
    }
    const def = startsWith(ix.data, buy.discriminator) ? buy : startsWith(ix.data, sell.discriminator) ? sell : null;
    if (!def) bad(`instruction ${index} is a Ballpark instruction other than buy or sell`);
    const side = def === buy ? 'buy' : 'sell';
    if (ix.data.length !== 8 + 1 + 1 + 8 + 8 + 1) bad(`${side} data is ${ix.data.length} bytes`);
    const dv = new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
    const at = (name: string): PublicKey => {
      const k = def.accounts.findIndex((a) => a.name === name);
      if (k < 0) bad(`this program's ${side} takes no ${name} account`);
      if (k >= ix.accountKeyIndexes.length) bad(`${side} is missing its ${name} account`);
      return keys[ix.accountKeyIndexes[k]!]!;
    };
    if (!at('price_signer').equals(opts.priceSigner)) bad(`${side} names another price signer`);
    if (!at('trader').equals(payer)) bad(`${side}: the trader must be the fee payer`);
    const m = at('market');
    if (market && !market.equals(m)) bad('every leg must be on the same market');
    market = m;
    // Only the price_signer slot of this instruction may hold the price signer.
    const signerSlot = def.accounts.findIndex((a) => a.name === 'price_signer');
    ix.accountKeyIndexes.forEach((k, slot) => {
      if (k === 1 && slot !== signerSlot) bad(`${side} passes the price signer as another account`);
    });
    legs.push({
      side,
      lo: dv.getUint8(8),
      hi: dv.getUint8(9),
      shares: dv.getBigUint64(10, true),
      limit: dv.getBigUint64(18, true),
      quoteIxIndex: dv.getUint8(26),
      ixIndex: index,
    });
  }

  if (legs.length === 0) bad('no buy or sell in this transaction');
  if (legs.length > COSIGN_MAX_LEGS) bad(`${legs.length} legs; at most ${COSIGN_MAX_LEGS}`);
  if (quoteIxCount !== 1 || !quoteIx || !market) return bad(`a trade carries exactly one quote, this one has ${quoteIxCount}`);
  const qi: { index: number; data: Uint8Array } = quoteIx;
  let parts;
  try {
    parts = parseEd25519InstructionData(qi.data);
  } catch (e) {
    return bad(`the quote instruction is malformed: ${(e as Error).message}`);
  }
  if (!parts.publicKey.equals(opts.priceSigner)) throw new CosignError(403, 'WrongSigner', `the quote was signed by ${parts.publicKey.toBase58()}`);
  if (!verifyQuoteSignature(parts.message, parts.signature, parts.publicKey)) bad("the quote's signature does not verify");
  let quote: QuoteFields;
  try {
    quote = decodeQuoteMessage(parts.message);
  } catch (e) {
    return bad(`the quote message is malformed: ${(e as Error).message}`);
  }
  const mkt: PublicKey = market;
  if (!quote.market.equals(mkt)) bad('the quote is for another market');
  for (const leg of legs) {
    if (leg.quoteIxIndex !== qi.index) bad(`the ${leg.side} leg points at instruction ${leg.quoteIxIndex}, the quote is at ${qi.index}`);
    if (leg.lo > leg.hi || leg.hi >= quote.probs.length) bad(`range ${leg.lo}..${leg.hi} is outside ${quote.probs.length} buckets`);
    if (leg.shares <= 0n) bad('a leg trades no shares');
  }
  return { tx, message, payer, txSignature: bs58.encode(payerSig), market: mkt, quote, quoteIxIndex: qi.index, legs };
}

export interface LegCheck {
  side: 'buy' | 'sell';
  lo: number;
  hi: number;
  /** the price per share the program will charge or pay, from the quote inside the transaction (ppm) */
  quotedPricePpm: string;
  /** the fair probability of the range on the live curve now (ppm) */
  liveFairPpm: string;
  /** the quoted spread for this range and size, [what a seller gets, what a buyer pays] per share (ppm) */
  spreadPpm: [string, string];
}

export interface LastLook {
  ageSecs: number;
  legs: LegCheck[];
}

const BPS = 10_000n;
const ceilDiv = (n: bigint, d: bigint) => (n + d - 1n) / d;

/**
 * Both sides of the pool's price for one range and size against a curve, per share in ppm: what a seller gets (bid)
 * and what a buyer pays (ask). The ask follows priceBuy in program/pricing.ts but is not refused above 99 cents.
 */
export function quotedSpread(fees: FeeParams, probs: readonly number[], lo: number, hi: number, shares: bigint): { fair: bigint; bid: bigint; ask: bigint } {
  const fair = rangeProbPpm(probs, lo, hi);
  const f = feeBps(fees, hi - lo + 1);
  const i = impactBps(shares, fees.impactBpsPerK);
  const raw = ceilDiv(fair * (BPS + f + i), BPS);
  const floor = BigInt(fees.minPricePpm);
  return { fair, bid: priceSell(fair, f, i, shares).pricePpm, ask: raw > floor ? raw : floor };
}

/**
 * The price check, fair both ways. A trade goes ahead only while the live fair value of each range is still inside the
 * spread it was quoted at: at most what a buyer pays, at least what a seller gets.
 * - Outside it in the trader's favour, the pool would trade at a stale price it can no longer afford: refused.
 * - Outside it against the trader, they would pay more (or get less) than the same trade now: refused too, unless a
 *   new quote could not do better for them (a buy already at the minimum price, a sell already at 99 cents).
 * Every refusal is 409 PriceMoved and nothing is signed, so nothing is sent. Also throws 410 QuoteExpired,
 * 409 PriceTooHigh and 503 PriceCheckUnavailable (CosignError).
 */
export function lastLook(t: Pick<TradeForCosign, 'quote' | 'legs'>, ctx: { liveProbs: readonly number[]; fees: FeeParams; nowSecs: number; maxAgeSecs: number }): LastLook {
  const ageSecs = ctx.nowSecs - Number(t.quote.ts);
  if (ageSecs < -COSIGN_FUTURE_TOLERANCE_SECS) throw new CosignError(400, 'BadTransaction', `the quote is stamped ${-ageSecs}s in the future`);
  if (ageSecs > ctx.maxAgeSecs - COSIGN_LAND_MARGIN_SECS) {
    throw new CosignError(410, 'QuoteExpired', `the quote is ${ageSecs}s old; it must leave ${COSIGN_LAND_MARGIN_SECS}s of its ${ctx.maxAgeSecs}s to land`);
  }
  if (ctx.liveProbs.length !== t.quote.probs.length) throw new CosignError(503, 'PriceCheckUnavailable', `live curve has ${ctx.liveProbs.length} buckets, the quote ${t.quote.probs.length}`);
  const legs = t.legs.map((leg): LegCheck => {
    const q = quotedSpread(ctx.fees, t.quote.probs, leg.lo, leg.hi, leg.shares);
    const live = quotedSpread(ctx.fees, ctx.liveProbs, leg.lo, leg.hi, leg.shares);
    if (leg.side === 'buy' && q.ask > MAX_PRICE_PPM) {
      throw new CosignError(409, 'PriceTooHigh', `PriceTooHigh: ${q.ask} ppm is above ${MAX_PRICE_PPM}; the pool does not sell this range`);
    }
    const quoted = leg.side === 'buy' ? q.ask : q.bid;
    const poolLoses = leg.side === 'buy' ? live.fair > q.ask : live.fair < q.bid;
    const traderLoses = leg.side === 'buy' ? live.fair < q.bid && live.ask < q.ask : live.fair > q.ask && live.bid > q.bid;
    if (poolLoses || traderLoses) {
      throw new CosignError(
        409,
        'PriceMoved',
        `${leg.side} ${leg.lo}..${leg.hi}: live fair ${live.fair} ppm left the quoted spread ${q.bid}..${q.ask} ppm ${poolLoses ? "in the trader's favour" : 'against the trader'}`,
      );
    }
    return { side: leg.side, lo: leg.lo, hi: leg.hi, quotedPricePpm: quoted.toString(), liveFairPpm: live.fair.toString(), spreadPpm: [q.bid.toString(), q.ask.toString()] };
  });
  return { ageSecs, legs };
}

/** The price signer's signature over the transaction message (64 bytes). */
export function cosignMessage(message: Uint8Array, secretKey: Uint8Array): Uint8Array {
  if (secretKey.length !== 64) throw new Error('secret key must be 64 bytes (Solana keypair format)');
  return nacl.sign.detached(message, secretKey);
}
