// Instruction builders for every Ballpark instruction. Account order and signer/writable flags
// come from the IDL `anchor build` generated, so they cannot drift from the program.
import { PublicKey, TransactionInstruction } from '@solana/web3.js';
import { ed25519InstructionFromSignedQuote, type SignedQuote } from '../quote.ts';
import { BorshWriter } from './codec.ts';
import { BALLPARK_PROGRAM_ID, DEFAULT_FEES, type FeeParams } from './constants.ts';
import { BALLPARK_IDL } from './idl/idl.ts';
import { configPda, marketPda, positionPda, programDataPda, vaultPda } from './pda.ts';

type IdlAccount = { name: string; writable?: boolean; signer?: boolean; address?: string };
type IdlInstruction = { name: string; discriminator: readonly number[]; accounts: readonly IdlAccount[] };

const IDL_INSTRUCTIONS = BALLPARK_IDL.instructions as unknown as readonly IdlInstruction[];

export type BallparkInstructionName =
  | 'init_config'
  | 'set_admin'
  | 'set_price_signer'
  | 'set_paused'
  | 'deposit'
  | 'withdraw'
  | 'create_market'
  | 'add_buckets'
  | 'set_market_paused'
  | 'set_market_fees'
  | 'top_up_market'
  | 'close_market'
  | 'buy'
  | 'sell'
  | 'settle'
  | 'void_expired'
  | 'redeem';

/** Builds one instruction: IDL discriminator + borsh args, accounts in IDL order (fixed-address accounts filled from the IDL). */
export function buildInstruction(
  name: BallparkInstructionName,
  accounts: Record<string, PublicKey>,
  writeArgs: (w: BorshWriter) => void = () => {},
  programId: PublicKey = BALLPARK_PROGRAM_ID,
): TransactionInstruction {
  const def = IDL_INSTRUCTIONS.find((i) => i.name === name);
  if (!def) throw new Error(`IDL has no instruction ${name}`);
  const w = new BorshWriter().bytes(Uint8Array.from(def.discriminator));
  writeArgs(w);
  const keys = def.accounts.map((a) => {
    const pubkey = accounts[a.name] ?? (a.address ? new PublicKey(a.address) : undefined);
    if (!pubkey) throw new Error(`${name}: missing account ${a.name}`);
    return { pubkey, isSigner: a.signer === true, isWritable: a.writable === true };
  });
  return new TransactionInstruction({ programId, keys, data: Buffer.from(w.toBytes()) });
}

function writeFees(w: BorshWriter, f: FeeParams): void {
  w.u16(f.baseFeeBps).u16(f.narrowFeeBps).u16(f.impactBpsPerK).u32(f.minPricePpm).u64(f.minTradeShares).u64(f.maxTradeShares).u32(f.quoteMaxAgeSecs);
}

// ------------------------------------------------------------------------- admin

/** Only the program's upgrade authority can call it (it becomes `admin`). */
export function initConfigIx(a: { admin: PublicKey; usdcMint: PublicKey; priceSigner: PublicKey; programId?: PublicKey }): TransactionInstruction {
  const pid = a.programId ?? BALLPARK_PROGRAM_ID;
  return buildInstruction(
    'init_config',
    { admin: a.admin, config: configPda(pid), usdc_mint: a.usdcMint, vault: vaultPda(pid), program: pid, program_data: programDataPda(pid) },
    (w) => w.pubkey(a.priceSigner),
    pid,
  );
}

/** The new admin must co-sign. */
export function setAdminIx(a: { admin: PublicKey; newAdmin: PublicKey; programId?: PublicKey }): TransactionInstruction {
  const pid = a.programId ?? BALLPARK_PROGRAM_ID;
  return buildInstruction('set_admin', { admin: a.admin, new_admin: a.newAdmin, config: configPda(pid) }, undefined, pid);
}

export function setPriceSignerIx(a: { admin: PublicKey; priceSigner: PublicKey; programId?: PublicKey }): TransactionInstruction {
  const pid = a.programId ?? BALLPARK_PROGRAM_ID;
  return buildInstruction('set_price_signer', { admin: a.admin, config: configPda(pid) }, (w) => w.pubkey(a.priceSigner), pid);
}

/** Pauses buys on every market (sells, settlement and redeems stay open). */
export function setPausedIx(a: { admin: PublicKey; paused: boolean; programId?: PublicKey }): TransactionInstruction {
  const pid = a.programId ?? BALLPARK_PROGRAM_ID;
  return buildInstruction('set_paused', { admin: a.admin, config: configPda(pid) }, (w) => w.bool(a.paused), pid);
}

export function depositIx(a: { admin: PublicKey; adminUsdc: PublicKey; amount: bigint; programId?: PublicKey }): TransactionInstruction {
  const pid = a.programId ?? BALLPARK_PROGRAM_ID;
  return buildInstruction('deposit', { admin: a.admin, config: configPda(pid), admin_usdc: a.adminUsdc, vault: vaultPda(pid) }, (w) => w.u64(a.amount), pid);
}

/** Free funds only (vault balance - config.locked). */
export function withdrawIx(a: { admin: PublicKey; destination: PublicKey; amount: bigint; programId?: PublicKey }): TransactionInstruction {
  const pid = a.programId ?? BALLPARK_PROGRAM_ID;
  return buildInstruction('withdraw', { admin: a.admin, config: configPda(pid), vault: vaultPda(pid), destination: a.destination }, (w) => w.u64(a.amount), pid);
}

// ----------------------------------------------------------------------- markets

export interface CreateMarketParams {
  title: string;
  unit: string;
  sourceEvent: string;
  decimals: number;
  numBuckets: number;
  /** The first buckets set at creation (may be all of them; see createMarketTransactions). */
  lower: readonly (bigint | number)[];
  resultAccounts: readonly PublicKey[];
  cap: bigint;
  closeTs: bigint | number;
  /** 0 = closeTs + 14 days. */
  settleDeadline: bigint | number;
  fees: FeeParams;
}

/** `marketId` must equal config.marketCount (the market PDA is ["market", marketCount]). */
export function createMarketIx(a: { admin: PublicKey; marketId: bigint | number; params: CreateMarketParams; programId?: PublicKey }): TransactionInstruction {
  const pid = a.programId ?? BALLPARK_PROGRAM_ID;
  const p = a.params;
  return buildInstruction(
    'create_market',
    { admin: a.admin, config: configPda(pid), market: marketPda(a.marketId, pid), vault: vaultPda(pid) },
    (w) => {
      w.string(p.title).string(p.unit).string(p.sourceEvent).u8(p.decimals).u8(p.numBuckets);
      w.vec(p.lower, (x, v) => x.i64(v));
      w.vec(p.resultAccounts, (x, v) => x.pubkey(v));
      w.u64(p.cap).i64(p.closeTs).i64(p.settleDeadline);
      writeFees(w, p.fees);
    },
    pid,
  );
}

export function addBucketsIx(a: {
  admin: PublicKey;
  market: PublicKey;
  start: number;
  lower: readonly (bigint | number)[];
  resultAccounts: readonly PublicKey[];
  programId?: PublicKey;
}): TransactionInstruction {
  const pid = a.programId ?? BALLPARK_PROGRAM_ID;
  return buildInstruction(
    'add_buckets',
    { admin: a.admin, config: configPda(pid), market: a.market },
    (w) => {
      w.u8(a.start);
      w.vec(a.lower, (x, v) => x.i64(v));
      w.vec(a.resultAccounts, (x, v) => x.pubkey(v));
    },
    pid,
  );
}

export interface MarketDefinition {
  title: string;
  unit: string;
  sourceEvent: string;
  decimals: number;
  /** Lower edge of every bucket, strictly increasing. */
  lower: readonly (bigint | number)[];
  /** Expected Jupiter MarketResult address of every bucket. */
  resultAccounts: readonly PublicKey[];
  cap: bigint;
  closeTs: bigint | number;
  settleDeadline?: bigint | number;
  fees?: Partial<FeeParams>;
}

const TX_LIMIT = 1232;
const TX_MARGIN = 64; // room for a compute-budget instruction
const BYTES_PER_BUCKET = 40; // i64 lower edge + result pubkey

/**
 * All transactions needed to create a market, in order: create_market with as many buckets as
 * fit one transaction, then add_buckets for the rest. Trading opens when the last one lands.
 */
export function createMarketTransactions(a: { admin: PublicKey; marketId: bigint | number; def: MarketDefinition; programId?: PublicKey }): TransactionInstruction[][] {
  const d = a.def;
  const n = d.lower.length;
  if (d.resultAccounts.length !== n) throw new Error(`lower has ${n} buckets, resultAccounts ${d.resultAccounts.length}`);
  const pid = a.programId ?? BALLPARK_PROGRAM_ID;
  const len = (s: string) => new TextEncoder().encode(s).length;
  const createFixed = 387 + len(d.title) + len(d.unit) + len(d.sourceEvent);
  const first = Math.min(n, Math.floor((TX_LIMIT - TX_MARGIN - createFixed) / BYTES_PER_BUCKET));
  const perAdd = Math.floor((TX_LIMIT - TX_MARGIN - 254) / BYTES_PER_BUCKET);
  const market = marketPda(a.marketId, pid);
  const txs: TransactionInstruction[][] = [
    [
      createMarketIx({
        admin: a.admin,
        marketId: a.marketId,
        programId: pid,
        params: {
          title: d.title,
          unit: d.unit,
          sourceEvent: d.sourceEvent,
          decimals: d.decimals,
          numBuckets: n,
          lower: d.lower.slice(0, first),
          resultAccounts: d.resultAccounts.slice(0, first),
          cap: d.cap,
          closeTs: d.closeTs,
          settleDeadline: d.settleDeadline ?? 0,
          fees: { ...DEFAULT_FEES, ...d.fees },
        },
      }),
    ],
  ];
  for (let start = first; start < n; start += perAdd) {
    const end = Math.min(n, start + perAdd);
    txs.push([addBucketsIx({ admin: a.admin, market, start, lower: d.lower.slice(start, end), resultAccounts: d.resultAccounts.slice(start, end), programId: pid })]);
  }
  return txs;
}

/** Pauses buys and sells on one market. */
export function setMarketPausedIx(a: { admin: PublicKey; market: PublicKey; paused: boolean; programId?: PublicKey }): TransactionInstruction {
  const pid = a.programId ?? BALLPARK_PROGRAM_ID;
  return buildInstruction('set_market_paused', { admin: a.admin, config: configPda(pid), market: a.market }, (w) => w.bool(a.paused), pid);
}

export function setMarketFeesIx(a: { admin: PublicKey; market: PublicKey; fees: FeeParams; programId?: PublicKey }): TransactionInstruction {
  const pid = a.programId ?? BALLPARK_PROGRAM_ID;
  return buildInstruction('set_market_fees', { admin: a.admin, config: configPda(pid), market: a.market }, (w) => writeFees(w, a.fees), pid);
}

/** Moves `amount` of free vault funds into an open market's cap (config.locked rises by the same). */
export function topUpMarketIx(a: { admin: PublicKey; market: PublicKey; amount: bigint; programId?: PublicKey }): TransactionInstruction {
  const pid = a.programId ?? BALLPARK_PROGRAM_ID;
  return buildInstruction('top_up_market', { admin: a.admin, config: configPda(pid), market: a.market, vault: vaultPda(pid) }, (w) => w.u64(a.amount), pid);
}

/** Closes a settled or voided market that owes nothing more; the account's rent goes to the admin. */
export function closeMarketIx(a: { admin: PublicKey; market: PublicKey; programId?: PublicKey }): TransactionInstruction {
  const pid = a.programId ?? BALLPARK_PROGRAM_ID;
  return buildInstruction('close_market', { admin: a.admin, config: configPda(pid), market: a.market }, undefined, pid);
}

// ------------------------------------------------------------------------ trader

export interface TradeArgs {
  trader: PublicKey;
  /**
   * The price signer (config.price_signer). It co-signs every buy and sell: a read-only signer,
   * never the fee payer. Its server adds that signature after the trader's, once it has re-checked the live price.
   */
  priceSigner: PublicKey;
  market: PublicKey;
  /** The trader's USDC token account (usually its associated token account). */
  traderUsdc: PublicKey;
  lo: number;
  hi: number;
  shares: bigint;
  /** Index, in the same transaction, of the Ed25519 instruction carrying the signed quote. */
  quoteIxIndex: number;
  programId?: PublicKey;
}

/** Buys `shares` of buckets lo..=hi; refused unless cost <= maxCost. Creates the position if needed (trader pays rent). */
export function buyIx(a: TradeArgs & { maxCost: bigint }): TransactionInstruction {
  const pid = a.programId ?? BALLPARK_PROGRAM_ID;
  return buildInstruction(
    'buy',
    {
      trader: a.trader,
      config: configPda(pid),
      market: a.market,
      position: positionPda(a.market, a.trader, a.lo, a.hi, pid),
      trader_usdc: a.traderUsdc,
      vault: vaultPda(pid),
      price_signer: a.priceSigner,
    },
    (w) => w.u8(a.lo).u8(a.hi).u64(a.shares).u64(a.maxCost).u8(a.quoteIxIndex),
    pid,
  );
}

/** Sells `shares` of the lo..=hi position; refused unless proceeds >= minProceeds. Closes the position at zero shares. */
export function sellIx(a: TradeArgs & { minProceeds: bigint }): TransactionInstruction {
  const pid = a.programId ?? BALLPARK_PROGRAM_ID;
  return buildInstruction(
    'sell',
    {
      trader: a.trader,
      config: configPda(pid),
      market: a.market,
      position: positionPda(a.market, a.trader, a.lo, a.hi, pid),
      trader_usdc: a.traderUsdc,
      vault: vaultPda(pid),
      price_signer: a.priceSigner,
    },
    (w) => w.u8(a.lo).u8(a.hi).u64(a.shares).u64(a.minProceeds).u8(a.quoteIxIndex),
    pid,
  );
}

/** The native Ed25519 instruction that carries a signed quote (all instruction indexes u16::MAX). */
export function quoteInstruction(quote: SignedQuote): TransactionInstruction {
  return ed25519InstructionFromSignedQuote(quote);
}

export type TradeLeg = { side: 'buy'; lo: number; hi: number; shares: bigint; maxCost: bigint } | { side: 'sell'; lo: number; hi: number; shares: bigint; minProceeds: bigint };

/**
 * One transaction's instructions for one or more trades priced by one signed quote:
 * [...preInstructions, Ed25519(quote), leg 1, leg 2, ...]. quote_ix_index is set to the
 * Ed25519 instruction's position, so stacked ranges share one quote (the program refuses a
 * transaction with more than one Ed25519 instruction). Every leg names `priceSigner` as a
 * read-only signer: the transaction needs the trader's signature (fee payer) and the price
 * signer's co-signature.
 */
export function tradeInstructions(a: {
  trader: PublicKey;
  priceSigner: PublicKey;
  market: PublicKey;
  traderUsdc: PublicKey;
  quote: SignedQuote;
  legs: readonly TradeLeg[];
  preInstructions?: readonly TransactionInstruction[];
  programId?: PublicKey;
}): TransactionInstruction[] {
  if (a.quote.market !== a.market.toBase58()) throw new Error(`quote is for market ${a.quote.market}, not ${a.market.toBase58()}`);
  const pre = a.preInstructions ?? [];
  const quoteIxIndex = pre.length;
  const base = { trader: a.trader, priceSigner: a.priceSigner, market: a.market, traderUsdc: a.traderUsdc, quoteIxIndex, programId: a.programId };
  return [
    ...pre,
    quoteInstruction(a.quote),
    ...a.legs.map((leg) =>
      leg.side === 'buy'
        ? buyIx({ ...base, lo: leg.lo, hi: leg.hi, shares: leg.shares, maxCost: leg.maxCost })
        : sellIx({ ...base, lo: leg.lo, hi: leg.hi, shares: leg.shares, minProceeds: leg.minProceeds }),
    ),
  ];
}

/** After settle or void: pays the position (winning shares, 0, or cost basis on a void) and closes it. */
export function redeemIx(a: { owner: PublicKey; market: PublicKey; lo: number; hi: number; ownerUsdc: PublicKey; programId?: PublicKey }): TransactionInstruction {
  const pid = a.programId ?? BALLPARK_PROGRAM_ID;
  return buildInstruction(
    'redeem',
    {
      owner: a.owner,
      config: configPda(pid),
      market: a.market,
      position: positionPda(a.market, a.owner, a.lo, a.hi, pid),
      owner_usdc: a.ownerUsdc,
      vault: vaultPda(pid),
    },
    undefined,
    pid,
  );
}

// ------------------------------------------------------------------------ anyone

/** Settles from the Jupiter result account recorded for `bucket` (YES settles, Split/Refund voids, NO is refused). */
export function settleIx(a: { market: PublicKey; bucket: number; result: PublicKey; programId?: PublicKey }): TransactionInstruction {
  const pid = a.programId ?? BALLPARK_PROGRAM_ID;
  return buildInstruction('settle', { config: configPda(pid), market: a.market, result: a.result }, (w) => w.u8(a.bucket), pid);
}

/** After the settlement deadline, voids a market that is still open (refunds at cost basis). */
export function voidExpiredIx(a: { market: PublicKey; programId?: PublicKey }): TransactionInstruction {
  const pid = a.programId ?? BALLPARK_PROGRAM_ID;
  return buildInstruction('void_expired', { config: configPda(pid), market: a.market }, undefined, pid);
}
