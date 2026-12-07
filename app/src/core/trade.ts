// The trade path, from the tap to a confirmed transaction, with every way it can go wrong handled:
//  - one trade per wallet at a time (a second tap while one is in flight is refused as Busy, not sent twice);
//  - a fresh signed quote fetched and verified right before signing, priced with the program's own rule;
//  - the user's limit (max cost / min proceeds) taken from the price they saw, plus their slippage;
//  - balances, pool capacity and market state checked, then the whole transaction simulated, before the wallet is
//    asked: anything the program would refuse is explained with no signature requested;
//  - the last look: after the wallet signs a buy or sell, the price service checks the live price once more and
//    countersigns (the program requires its signature), so a price that moved while the wallet was open is refused
//    before anything is sent;
//  - the trade recorded in session storage before the wallet prompt and again with both signatures and the signed
//    bytes, so a reload resumes watching it (and rebroadcasting it) instead of offering a second buy;
//  - sent with our own rebroadcast loop until it confirms or its blockhash expires ("Nothing was charged");
//  - the receipt read from the program's own event in the transaction's logs.
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  type ConfigAccount,
  type MarketAccount,
  PriceTooHighError,
  STATUS_OPEN,
  TOKEN_PROGRAM_ID,
  associatedTokenAddress,
  decodeConfig,
  decodeMarket,
  decodePosition,
  decodeTokenAmount,
  configPda,
  isMarketComplete,
  parseEventsFromLogs,
  positionPda,
  previewBuy,
  previewSell,
  redeemIx,
  settleIx,
  tradeInstructions,
  vaultPda,
} from '@ballpark/sdk/program/index';
import {
  ComputeBudgetProgram,
  type Connection,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import { verifyQuoteSignature as verifyEd25519 } from '@ballpark/sdk/quote';
import bs58 from 'bs58';
import { rangeCapacity } from './chain.ts';
import { TradeError, fromRpcError, fromTransactionError, fromWalletError, sol, usd } from './errors.ts';
import type { PendingStore, PendingTrade, TradeKind } from './pending.ts';
import type { QuoteResponse } from './quotes.ts';

export type Intent =
  | { kind: 'buy'; market: PublicKey; lo: number; hi: number; shares: bigint; expectedCost?: bigint; slippageBps?: number; label?: string }
  | { kind: 'sell'; market: PublicKey; lo: number; hi: number; shares: bigint; expectedProceeds?: bigint; slippageBps?: number; label?: string }
  /**
   * Collect a position after settlement. While the market is still open past its close, `settleFirst` names the
   * bucket whose Jupiter result is final: settle and redeem then go in one transaction, so a winner needs one tap even
   * when nobody has settled yet. The program does every settlement check itself.
   */
  | { kind: 'redeem'; market: PublicKey; lo: number; hi: number; settleFirst?: { bucket: number; result: PublicKey } }
  | { kind: 'settle'; market: PublicKey; bucket: number; result: PublicKey };

export type Stage = 'checking' | 'quoting' | 'simulating' | 'signing' | 'countersigning' | 'sending' | 'confirming' | 'confirmed';
export type StageListener = (stage: Stage, info?: { signature?: string }) => void;

/** The wallet as the engine needs it (wallet-adapter's useWallet() satisfies this). */
export interface TradeSigner {
  publicKey: PublicKey | null;
  signTransaction?: <T extends VersionedTransaction>(tx: T) => Promise<T>;
  /** Used only when the wallet cannot sign without sending. */
  sendTransaction?: (tx: VersionedTransaction, connection: Connection) => Promise<string>;
}

export interface Receipt {
  kind: TradeKind;
  signature: string;
  slot: number | null;
  market: string;
  lo: number;
  hi: number;
  shares: bigint;
  /** USDC base units: paid (buy), received (sell), paid out (redeem); 0 for settle. */
  amount: bigint;
  pricePpm: bigint | null;
  quoteTs: number | null;
  /** True when the trade was confirmed by the position changing, without its logs (a reload lost the signature). */
  inferred?: boolean;
}

export type Resumed =
  | { status: 'landed'; receipt: Receipt; pending: PendingTrade }
  | { status: 'failed'; error: TradeError; pending: PendingTrade }
  | { status: 'expired'; pending: PendingTrade }
  | { status: 'waiting'; pending: PendingTrade };

export interface EngineDeps {
  connection: Connection;
  programId: PublicKey;
  usdcMint: PublicKey;
  getQuote: (market: PublicKey, expected: { signer: string; buckets: number }) => Promise<QuoteResponse>;
  /** The last look (core/cosign.ts requestCosign): the price signer's signature on a wallet-signed buy or sell. */
  cosign: (tx: VersionedTransaction, expectedSigner: PublicKey) => Promise<{ signer: PublicKey; signature: Uint8Array }>;
  store: PendingStore;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  rebroadcastMs?: number;
  /** Give up waiting (keeping the record, so a reload resumes) after this long. */
  maxConfirmMs?: number;
}

export const DEFAULT_SLIPPAGE_BPS = 100;
const MAX_CU = 1_400_000;
/** SOL a buy needs beyond the network fee when it opens a new position (rent for 91 bytes is about 0.00152 SOL). */
export const POSITION_RENT_LAMPORTS = 1_524_240n;
export const ATA_RENT_LAMPORTS = 2_039_280n;
const FEE_HEADROOM_LAMPORTS = 200_000n;

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createAtaIdempotentIx(payer: PublicKey, ata: PublicKey, owner: PublicKey, mint: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

/** ceil(x * (10000 + bps) / 10000) */
export function withSlippageUp(x: bigint, bps: number): bigint {
  return (x * BigInt(10_000 + bps) + 9_999n) / 10_000n;
}
/** floor(x * (10000 - bps) / 10000) */
export function withSlippageDown(x: bigint, bps: number): bigint {
  return (x * BigInt(Math.max(0, 10_000 - bps))) / 10_000n;
}

/** Percentile of recent priority fees on the accounts this trade writes, clamped to a sane band (micro-lamports/CU). */
async function priorityFee(conn: Connection, accounts: PublicKey[]): Promise<number> {
  try {
    const fees = await conn.getRecentPrioritizationFees({ lockedWritableAccounts: accounts });
    const xs = fees.map((f) => f.prioritizationFee).filter((x) => x > 0).sort((a, b) => a - b);
    const p75 = xs.length ? xs[Math.min(xs.length - 1, Math.floor(xs.length * 0.75))] : 0;
    return Math.min(2_000_000, Math.max(20_000, p75));
  } catch {
    return 50_000;
  }
}

function rangeText(intent: Intent): string | undefined {
  return intent.kind === 'buy' || intent.kind === 'sell' ? intent.label : undefined;
}

export class TradeEngine {
  private readonly d: Required<Omit<EngineDeps, 'getQuote' | 'cosign' | 'store' | 'connection' | 'programId' | 'usdcMint'>> & EngineDeps;
  private readonly inflight = new Set<string>();

  constructor(deps: EngineDeps) {
    this.d = { now: Date.now, sleep: realSleep, pollMs: 1_200, rebroadcastMs: 2_000, maxConfirmMs: 120_000, ...deps };
  }

  /** True while this wallet has a trade between the tap and its outcome. */
  busy(wallet: PublicKey | string): boolean {
    return this.inflight.has(typeof wallet === 'string' ? wallet : wallet.toBase58());
  }

  private get conn(): Connection {
    return this.d.connection;
  }

  private async accounts(market: PublicKey, owner: PublicKey, lo: number, hi: number) {
    const usdcAta = associatedTokenAddress(owner, this.d.usdcMint);
    const keys = [configPda(this.d.programId), market, owner, usdcAta, positionPda(market, owner, lo, hi, this.d.programId)];
    let infos;
    try {
      infos = await this.conn.getMultipleAccountsInfo(keys, 'confirmed');
    } catch (e) {
      throw fromRpcError(e);
    }
    const [configInfo, marketInfo, ownerInfo, ataInfo, posInfo] = infos;
    if (!configInfo) throw new TradeError('MarketNotOpen', { title: "Ballpark isn't live on this network yet.", nothingCharged: true });
    if (!marketInfo) throw new TradeError('MarketNotOpen', { title: "This market doesn't exist on chain.", nothingCharged: true });
    const config: ConfigAccount = decodeConfig(configInfo.data);
    const m: MarketAccount = decodeMarket(marketInfo.data);
    return {
      config,
      market: m,
      lamports: BigInt(ownerInfo?.lamports ?? 0),
      usdcAta,
      usdcAtaExists: !!ataInfo,
      usdc: ataInfo ? decodeTokenAmount(ataInfo.data) : 0n,
      positionShares: posInfo ? decodePosition(posInfo.data).shares : 0n,
      positionExists: !!posInfo,
    };
  }

  private compile(ixs: TransactionInstruction[], payer: PublicKey, blockhash: string): VersionedTransaction {
    return new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message());
  }

  /** Runs a trade end to end. Throws TradeError (with plain words) on every failure. */
  async execute(intent: Intent, signer: TradeSigner, onStage: StageListener = () => {}): Promise<Receipt> {
    const owner = signer.publicKey;
    if (!owner) throw new TradeError('WalletNotConnected', { title: 'Connect a wallet to trade.', nothingCharged: true });
    if (!signer.signTransaction && !signer.sendTransaction) {
      throw new TradeError('WalletCannotSign', { title: "This wallet can't sign transactions here.", detail: 'Try Solflare, Phantom or Backpack.', nothingCharged: true });
    }
    if ((intent.kind === 'buy' || intent.kind === 'sell') && !signer.signTransaction) {
      throw new TradeError('WalletCannotSign', {
        title: "This wallet can send but not sign, and a trade needs both.",
        detail: 'Ballpark checks the price once more after you sign. Solflare, Phantom and Backpack all support it.',
        nothingCharged: true,
      });
    }
    const key = owner.toBase58();
    if (this.inflight.has(key)) throw new TradeError('Busy', { title: 'Your trade is already on its way.', nothingCharged: true });
    this.inflight.add(key);
    try {
      // An earlier trade from this wallet (a reload, another tap) is resolved before a new one can start.
      if (this.d.store.get(key)) {
        const r = await this.resumeInner(signer, () => {}, { waitForExpiry: true });
        if (r?.status === 'waiting') {
          throw new TradeError('Busy', { title: 'Your last trade is still on its way.', detail: "We'll show it here the moment it lands.", nothingCharged: true });
        }
      }
      onStage('checking');
      const lo = intent.kind === 'settle' ? intent.bucket : intent.lo;
      const hi = intent.kind === 'settle' ? intent.bucket : intent.hi;
      const s = await this.accounts(intent.market, owner, lo, hi);
      const m = s.market;
      const range = rangeText(intent);
      // Simulate at the ceiling so a wide range never fails for compute; the real limit is set from what it used.
      const pre: TransactionInstruction[] = [ComputeBudgetProgram.setComputeUnitLimit({ units: MAX_CU })];
      const fee = await priorityFee(this.conn, [intent.market, vaultPda(this.d.programId), configPda(this.d.programId)]);
      pre.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: fee }));
      let ixs: TransactionInstruction[];
      let limit = 0n;
      let shares = 0n;
      let neededLamports = FEE_HEADROOM_LAMPORTS;

      if (intent.kind === 'buy' || intent.kind === 'sell') {
        if (m.status !== STATUS_OPEN || !isMarketComplete(m)) throw new TradeError('MarketNotOpen', { title: 'This market is no longer open.', detail: 'If it has settled, you can collect from your positions.', nothingCharged: true });
        if (BigInt(Math.floor(this.d.now() / 1000)) >= m.closeTs) throw new TradeError('MarketClosed', { title: 'Trading on this market has closed.', detail: 'It settles when the result is in.', nothingCharged: true });
        if (intent.lo < 0 || intent.hi >= m.numBuckets || intent.lo > intent.hi) throw new TradeError('ProgramError', { title: "That range isn't on this market.", nothingCharged: true });
        // A market pause stops buys and sells there; the global pause stops buys only (programs/ballpark/src).
        if (m.paused) throw new TradeError('MarketPaused', { title: 'Trading is paused on this market for now.', detail: 'Nothing was charged. Collecting winnings is never paused.', nothingCharged: true });
        if (intent.kind === 'buy' && s.config.paused) throw new TradeError('MarketPaused', { title: 'Buying is paused for now.', detail: 'Nothing was charged. Selling still works.', nothingCharged: true });
        shares = intent.shares;
        if (intent.kind === 'sell' && shares > s.positionShares) {
          throw new TradeError('NotEnoughShares', { title: `You hold ${usd(s.positionShares)} of payout in this range.`, detail: 'Sell that much or less.', nothingCharged: true });
        }
        if (shares < m.fees.minTradeShares && !(intent.kind === 'sell' && shares === s.positionShares)) {
          throw new TradeError('TooSmall', { title: `The smallest trade here pays ${usd(m.fees.minTradeShares)}.`, nothingCharged: true });
        }
        if (shares > m.fees.maxTradeShares) {
          throw new TradeError('TooLarge', { title: `The largest trade here pays ${usd(m.fees.maxTradeShares)}.`, detail: 'Split it, or pick a smaller amount.', nothingCharged: true });
        }

        onStage('quoting');
        const quote = await this.d.getQuote(intent.market, { signer: s.config.priceSigner.toBase58(), buckets: m.numBuckets });
        const slip = intent.slippageBps ?? DEFAULT_SLIPPAGE_BPS;
        if (intent.kind === 'buy') {
          let p;
          try {
            p = previewBuy(m.fees, quote.probs, intent.lo, intent.hi, shares);
          } catch (e) {
            if (e instanceof PriceTooHighError) throw new TradeError('PriceTooHigh', { title: 'That range is close to certain.', detail: "The pool doesn't sell above 99¢ a share. Narrow it a little.", nothingCharged: true });
            throw e;
          }
          limit = withSlippageUp(intent.expectedCost ?? p.amount, slip);
          if (p.amount > limit) {
            throw new TradeError('PriceMoved', { title: 'The price moved since you looked.', detail: `It costs ${usd(p.amount, true)} now. Nothing was charged.`, retryable: true, nothingCharged: true, data: { cost: p.amount } });
          }
          if (s.usdc < p.amount) {
            const short = p.amount - s.usdc;
            throw new TradeError('InsufficientUsdc', {
              title: `You need ${usd(short, true)} more USDC for this.`,
              detail: `It costs ${usd(p.amount, true)}; your wallet has ${usd(s.usdc)}.`,
              nothingCharged: true,
              data: { shortfall: short, cost: p.amount, balance: s.usdc },
            });
          }
          if (limit > s.usdc) limit = s.usdc; // the program can never take more than the wallet holds anyway
          const cap = rangeCapacity(m, intent.lo, intent.hi, p.pricePpm);
          if (shares > cap) {
            throw new TradeError('PoolFull', {
              title: `The pool can't take that much on ${range ?? 'this range'} right now.`,
              detail: cap >= m.fees.minTradeShares ? `It can sell up to ${usd(cap)} of payout here. Try that, or a wider range.` : 'Try a wider range, or another market.',
              nothingCharged: true,
              data: { capacity: cap },
            });
          }
          if (!s.positionExists) neededLamports += POSITION_RENT_LAMPORTS;
        } else {
          const p = previewSell(m.fees, quote.probs, intent.lo, intent.hi, shares);
          limit = withSlippageDown(intent.expectedProceeds ?? p.amount, slip);
          if (p.amount < limit) {
            throw new TradeError('PriceMoved', { title: 'The price moved since you looked.', detail: `It pays ${usd(p.amount)} now. Nothing was sold.`, retryable: true, nothingCharged: true, data: { proceeds: p.amount } });
          }
          if (!s.usdcAtaExists) {
            pre.push(createAtaIdempotentIx(owner, s.usdcAta, owner, this.d.usdcMint));
            neededLamports += ATA_RENT_LAMPORTS;
          }
        }
        const legs =
          intent.kind === 'buy'
            ? [{ side: 'buy' as const, lo: intent.lo, hi: intent.hi, shares, maxCost: limit }]
            : [{ side: 'sell' as const, lo: intent.lo, hi: intent.hi, shares, minProceeds: limit }];
        ixs = tradeInstructions({ trader: owner, priceSigner: s.config.priceSigner, market: intent.market, traderUsdc: s.usdcAta, quote, legs, preInstructions: pre, programId: this.d.programId });
      } else if (intent.kind === 'redeem') {
        const settleNow = m.status === STATUS_OPEN ? intent.settleFirst : undefined;
        if (m.status === STATUS_OPEN && !settleNow) throw new TradeError('NotSettled', { title: "This market hasn't settled yet.", nothingCharged: true });
        if (settleNow && BigInt(Math.floor(this.d.now() / 1000)) < m.closeTs) {
          throw new TradeError('NotSettled', { title: "This market hasn't closed yet.", detail: 'You can collect once it closes and the result is in.', nothingCharged: true });
        }
        if (!s.positionExists) throw new TradeError('ProgramError', { title: 'This position was already collected.', nothingCharged: true });
        if (!s.usdcAtaExists) {
          pre.push(createAtaIdempotentIx(owner, s.usdcAta, owner, this.d.usdcMint));
          neededLamports += ATA_RENT_LAMPORTS;
        }
        ixs = [
          ...pre,
          ...(settleNow ? [settleIx({ market: intent.market, bucket: settleNow.bucket, result: settleNow.result, programId: this.d.programId })] : []),
          redeemIx({ owner, market: intent.market, lo: intent.lo, hi: intent.hi, ownerUsdc: s.usdcAta, programId: this.d.programId }),
        ];
      } else {
        if (m.status !== STATUS_OPEN) throw new TradeError('MarketNotOpen', { title: 'This market has already settled.', nothingCharged: true });
        ixs = [...pre, settleIx({ market: intent.market, bucket: intent.bucket, result: intent.result, programId: this.d.programId })];
      }

      if (s.lamports < neededLamports) {
        throw new TradeError('InsufficientSol', {
          title: 'Your wallet needs a little SOL for network fees.',
          detail: `About ${sol(neededLamports)} covers this${intent.kind === 'buy' && !s.positionExists ? ', including a refundable deposit for your position' : ''}; it has ${sol(s.lamports)}.`,
          nothingCharged: true,
          data: { needed: neededLamports, balance: s.lamports },
        });
      }

      let bh: { blockhash: string; lastValidBlockHeight: number };
      try {
        bh = await this.conn.getLatestBlockhash('confirmed');
      } catch (e) {
        throw fromRpcError(e);
      }
      onStage('simulating');
      let tx = this.compile(ixs, owner, bh.blockhash);
      let sim;
      try {
        sim = await this.conn.simulateTransaction(tx, { sigVerify: false, commitment: 'confirmed' });
      } catch (e) {
        throw fromRpcError(e);
      }
      if (sim.value.err) throw fromTransactionError(sim.value.err, sim.value.logs, { range });
      const units = sim.value.unitsConsumed ?? 200_000;
      // headroom for what the program uses on a busier slot and for guard instructions some wallets append
      ixs[0] = ComputeBudgetProgram.setComputeUnitLimit({ units: Math.min(MAX_CU, Math.ceil(units * 1.2) + 20_000) });
      tx = this.compile(ixs, owner, bh.blockhash);

      const record: PendingTrade = {
        v: 1,
        wallet: key,
        kind: intent.kind,
        market: intent.market.toBase58(),
        lo,
        hi,
        shares: shares.toString(),
        limit: limit.toString(),
        blockhash: bh.blockhash,
        lastValidBlockHeight: bh.lastValidBlockHeight,
        sharesBefore: intent.kind === 'settle' ? null : s.positionShares.toString(),
        createdAt: this.d.now(),
      };
      this.d.store.set(record);

      onStage('signing');
      const isTrade = intent.kind === 'buy' || intent.kind === 'sell';
      let signature: string;
      let raw: Uint8Array | undefined;
      let signed: VersionedTransaction | null = null;
      try {
        if (signer.signTransaction) {
          signed = await signer.signTransaction(tx);
          const sig = signed.signatures[0];
          if (!sig || sig.every((b) => b === 0)) throw new Error('wallet returned an unsigned transaction');
          signature = bs58.encode(sig);
        } else {
          signature = await signer.sendTransaction!(tx, this.conn);
        }
      } catch (e) {
        this.d.store.clear(key);
        throw fromWalletError(e);
      }
      if (signed && isTrade) {
        // Without this signature the transaction cannot land, so every refusal here means nothing was sent.
        onStage('countersigning', { signature });
        try {
          const co = await this.d.cosign(signed, s.config.priceSigner);
          if (!co.signer.equals(s.config.priceSigner) || !verifyEd25519(signed.message.serialize(), co.signature, co.signer)) {
            throw new TradeError('QuoteRefused', { title: "The price check came back with a signature that didn't match, so we didn't send your trade.", detail: 'Nothing was sent or charged. Try again.', retryable: true, nothingCharged: true });
          }
          signed.addSignature(co.signer, co.signature);
        } catch (e) {
          this.d.store.clear(key);
          throw e instanceof TradeError ? e : new TradeError('Unknown', { title: "We couldn't confirm the price, so we didn't send your trade.", detail: 'Nothing was sent or charged. Try again.', retryable: true, nothingCharged: true, cause: e });
        }
      }
      if (signed) raw = signed.serialize();
      this.d.store.set({ ...record, signature, raw: raw ? Buffer.from(raw).toString('base64') : undefined });

      onStage('sending', { signature });
      if (raw) await this.sendRaw(raw); // failures here are not final: the confirm loop rebroadcasts
      onStage('confirming', { signature });
      const outcome = await this.confirm(signature, raw, bh.lastValidBlockHeight);
      return this.finish(outcome, { ...record, signature }, onStage);
    } finally {
      this.inflight.delete(key);
    }
  }

  private async sendRaw(raw: Uint8Array): Promise<boolean> {
    try {
      await this.conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 });
      return true;
    } catch {
      return false;
    }
  }

  private async logsOf(signature: string): Promise<{ logs: string[] | null; slot: number | null }> {
    for (let i = 0; i < 4; i++) {
      try {
        const t = await this.conn.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
        if (t) return { logs: t.meta?.logMessages ?? null, slot: t.slot };
      } catch {
        /* retry */
      }
      await this.d.sleep(600);
    }
    return { logs: null, slot: null };
  }

  /** Polls until the signature is confirmed or failed, its blockhash expires, or maxConfirmMs passes. */
  private async confirm(
    signature: string,
    raw: Uint8Array | undefined,
    lastValidBlockHeight: number,
  ): Promise<{ kind: 'confirmed'; logs: string[] | null; slot: number | null } | { kind: 'failed'; err: unknown; logs: string[] | null } | { kind: 'expired' } | { kind: 'unknown' }> {
    const start = this.d.now();
    let lastSend = start;
    let round = 0;
    for (;;) {
      let status = null;
      try {
        status = (await this.conn.getSignatureStatuses([signature], { searchTransactionHistory: round % 5 === 4 })).value[0];
      } catch {
        status = null; // the network listener shows the outage; keep trying
      }
      if (status && (status.confirmationStatus === 'confirmed' || status.confirmationStatus === 'finalized')) {
        const { logs, slot } = await this.logsOf(signature);
        if (status.err) return { kind: 'failed', err: status.err, logs };
        return { kind: 'confirmed', logs, slot: slot ?? status.slot };
      }
      if (raw && this.d.now() - lastSend >= this.d.rebroadcastMs) {
        void this.sendRaw(raw);
        lastSend = this.d.now();
      }
      if (round % 2 === 1) {
        let height: number | null = null;
        try {
          height = await this.conn.getBlockHeight('confirmed');
        } catch {
          height = null;
        }
        if (height !== null && height > lastValidBlockHeight) {
          // One last look through history before calling it expired.
          try {
            const fin = (await this.conn.getSignatureStatuses([signature], { searchTransactionHistory: true })).value[0];
            if (fin && fin.confirmationStatus) {
              const { logs, slot } = await this.logsOf(signature);
              return fin.err ? { kind: 'failed', err: fin.err, logs } : { kind: 'confirmed', logs, slot: slot ?? fin.slot };
            }
            return { kind: 'expired' };
          } catch {
            /* could not check: keep going until maxConfirmMs */
          }
        }
      }
      if (this.d.now() - start > this.d.maxConfirmMs) return { kind: 'unknown' };
      round++;
      await this.d.sleep(this.d.pollMs);
    }
  }

  private finish(
    outcome: Awaited<ReturnType<TradeEngine['confirm']>>,
    p: PendingTrade & { signature: string },
    onStage: StageListener,
  ): Receipt {
    if (outcome.kind === 'unknown') {
      throw new TradeError('NetworkDown', {
        title: 'Still waiting for the network to confirm your trade.',
        detail: "It may land in a moment. We'll keep watching; reloading the page is safe.",
        retryable: false,
        data: { signature: p.signature },
      });
    }
    this.d.store.clear(p.wallet);
    if (outcome.kind === 'expired') {
      throw new TradeError('Expired', { title: 'That price expired before it reached the network.', detail: 'Nothing was charged.', retryable: true, nothingCharged: true, data: { signature: p.signature } });
    }
    if (outcome.kind === 'failed') {
      const e = fromTransactionError(outcome.err, outcome.logs);
      throw new TradeError(e.code, { title: e.title, detail: 'No USDC moved; only the network fee (well under a cent) was spent.', retryable: e.retryable, data: { ...e.data, signature: p.signature } });
    }
    onStage('confirmed', { signature: p.signature });
    return receiptFrom(p, outcome.logs, outcome.slot);
  }

  /** On page load (and before any new trade): resolve a trade a reload interrupted. */
  async resume(signer: TradeSigner, onStage: StageListener = () => {}): Promise<Resumed | null> {
    const owner = signer.publicKey;
    if (!owner) return null;
    const key = owner.toBase58();
    if (this.inflight.has(key)) return null;
    this.inflight.add(key);
    try {
      return await this.resumeInner(signer, onStage, { waitForExpiry: true });
    } finally {
      this.inflight.delete(key);
    }
  }

  private async resumeInner(signer: TradeSigner, onStage: StageListener, opts: { waitForExpiry: boolean }): Promise<Resumed | null> {
    const key = signer.publicKey!.toBase58();
    const p = this.d.store.get(key);
    if (!p) return null;
    if (p.signature) {
      onStage('confirming', { signature: p.signature });
      const raw = p.raw ? Uint8Array.from(Buffer.from(p.raw, 'base64')) : undefined;
      const outcome = await this.confirm(p.signature, raw, p.lastValidBlockHeight);
      if (outcome.kind === 'unknown') return { status: 'waiting', pending: p };
      try {
        const receipt = this.finish(outcome, { ...p, signature: p.signature }, onStage);
        return { status: 'landed', receipt, pending: p };
      } catch (e) {
        if (e instanceof TradeError && e.code === 'Expired') return { status: 'expired', pending: p };
        return { status: 'failed', error: e as TradeError, pending: p };
      }
    }
    // No signature recorded: the page went away while the wallet was open. The transaction can only land before its
    // blockhash expires, so wait that out, then look at what changed on chain.
    onStage('confirming');
    for (;;) {
      let height: number | null = null;
      try {
        height = await this.conn.getBlockHeight('confirmed');
      } catch {
        height = null;
      }
      if (height !== null && height > p.lastValidBlockHeight) break;
      if (!opts.waitForExpiry) return { status: 'waiting', pending: p };
      await this.d.sleep(2_000);
    }
    const landed = await this.changedOnChain(p);
    this.d.store.clear(key);
    if (landed === null) return { status: 'waiting', pending: p };
    if (!landed) return { status: 'expired', pending: p };
    return {
      status: 'landed',
      pending: p,
      receipt: { kind: p.kind, signature: '', slot: null, market: p.market, lo: p.lo, hi: p.hi, shares: BigInt(p.shares), amount: 0n, pricePpm: null, quoteTs: null, inferred: true },
    };
  }

  /** Did the recorded trade change the chain? null when the chain could not be read. */
  private async changedOnChain(p: PendingTrade): Promise<boolean | null> {
    try {
      const market = new PublicKey(p.market);
      if (p.kind === 'settle') {
        const info = await this.conn.getAccountInfo(market, 'confirmed');
        return info ? decodeMarket(info.data).status !== STATUS_OPEN : null;
      }
      const owner = new PublicKey(p.wallet);
      const info = await this.conn.getAccountInfo(positionPda(market, owner, p.lo, p.hi, this.d.programId), 'confirmed');
      const now = info ? decodePosition(info.data).shares : 0n;
      return p.sharesBefore === null ? null : now !== BigInt(p.sharesBefore);
    } catch {
      return null;
    }
  }
}

/** The receipt from the program's own event in the logs; falls back to the recorded intent when logs are missing. */
export function receiptFrom(p: PendingTrade & { signature: string }, logs: string[] | null, slot: number | null): Receipt {
  const base: Receipt = { kind: p.kind, signature: p.signature, slot, market: p.market, lo: p.lo, hi: p.hi, shares: BigInt(p.shares), amount: 0n, pricePpm: null, quoteTs: null };
  for (const ev of parseEventsFromLogs(logs ?? [])) {
    if ((ev.name === 'Bought' && p.kind === 'buy') || (ev.name === 'Sold' && p.kind === 'sell')) {
      return { ...base, shares: ev.data.shares, amount: ev.data.amount, pricePpm: ev.data.pricePpm, quoteTs: Number(ev.data.quoteTs) };
    }
    if (ev.name === 'Redeemed' && p.kind === 'redeem') return { ...base, shares: ev.data.shares, amount: ev.data.amount };
    if ((ev.name === 'Settled' || ev.name === 'Voided') && p.kind === 'settle') return base;
  }
  return base;
}
