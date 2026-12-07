// A scripted stand-in for the parts of web3.js's Connection the trade engine uses. Accounts are real encoded bytes
// (the SDK's decoders read them), quotes are really signed, transactions are really signed by a test wallet, and
// events in the logs are encoded exactly as the program emits them. Tests script the network: sends that fail,
// confirmations that take N polls, simulations that refuse, block heights that run past a blockhash.
import nacl from 'tweetnacl';
import {
  BALLPARK_IDL,
  BorshWriter,
  CONFIG_DISCRIMINATOR,
  DEFAULT_FEES,
  type FeeParams,
  MARKET_DISCRIMINATOR,
  POSITION_DISCRIMINATOR,
  associatedTokenAddress,
  configPda,
  marketPda,
  positionPda,
  vaultPda,
} from '@ballpark/sdk/program/index';
import { signQuote } from '@ballpark/sdk/quote';
import { Keypair, PublicKey, type VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';

export const PROGRAM_ID = new PublicKey('6zzBQ6pizm1kEPXsvHUFALbLNAFQWnGRPfufCAgbbcQ3');
export const USDC = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
export const NOW_MS = 1_796_600_000_000;

export interface MarketSpec {
  id?: number;
  numBuckets?: number;
  status?: number;
  paused?: boolean;
  closeTs?: number;
  cap?: bigint;
  netPremium?: bigint;
  costBasisOpen?: bigint;
  liab?: bigint[];
  fees?: Partial<FeeParams>;
}

function feeParams(w: BorshWriter, f: FeeParams) {
  w.u16(f.baseFeeBps).u16(f.narrowFeeBps).u16(f.impactBpsPerK).u32(f.minPricePpm).u64(f.minTradeShares).u64(f.maxTradeShares).u32(f.quoteMaxAgeSecs);
}

export function encodeConfig(a: { admin: PublicKey; priceSigner: PublicKey; paused?: boolean }): Buffer {
  const w = new BorshWriter().bytes(CONFIG_DISCRIMINATOR);
  w.pubkey(a.admin).pubkey(a.priceSigner).pubkey(USDC).pubkey(vaultPda(PROGRAM_ID)).bool(a.paused ?? false).u64(0n).u64(1n).u8(255).u8(254);
  return Buffer.from(w.toBytes());
}

export function encodeMarket(s: MarketSpec): Buffer {
  const n = s.numBuckets ?? 6;
  const fees: FeeParams = { ...DEFAULT_FEES, ...s.fees };
  const w = new BorshWriter().bytes(MARKET_DISCRIMINATOR);
  w.u64(BigInt(s.id ?? 0)).u8(n).u8(0).u8(s.status ?? 0).u8(255).bool(s.paused ?? false).u8(253);
  const close = BigInt(s.closeTs ?? Math.floor(NOW_MS / 1000) + 86_400);
  w.i64(close).i64(close + 14n * 86_400n).i64(close - 7n * 86_400n).i64(0n);
  w.u64(s.cap ?? 500_000_000n).i64(s.netPremium ?? 0n).u64(s.costBasisOpen ?? 0n).u64(0n).u64(0n).u64(0n);
  feeParams(w, fees);
  w.string('Test market').string('posts').string('POLY-1');
  w.vec(
    Array.from({ length: n }, (_, i) => BigInt(i * 20)),
    (x, v) => x.i64(v),
  );
  w.vec(
    Array.from({ length: n }, () => Keypair.generate().publicKey),
    (x, k) => x.pubkey(k),
  );
  w.vec(s.liab ?? Array.from({ length: n }, () => 0n), (x, v) => x.u64(v));
  return Buffer.from(w.toBytes());
}

export function encodePosition(a: { owner: PublicKey; market: PublicKey; lo: number; hi: number; shares: bigint; costBasis: bigint }): Buffer {
  const w = new BorshWriter().bytes(POSITION_DISCRIMINATOR);
  w.pubkey(a.owner).pubkey(a.market).u8(a.lo).u8(a.hi).u64(a.shares).u64(a.costBasis).u8(255);
  return Buffer.from(w.toBytes());
}

export function tokenAccount(mint: PublicKey, owner: PublicKey, amount: bigint): Buffer {
  const b = Buffer.alloc(165);
  mint.toBuffer().copy(b, 0);
  owner.toBuffer().copy(b, 32);
  b.writeBigUInt64LE(amount, 64);
  b[108] = 1; // initialized
  return b;
}

function eventDisc(name: string): Uint8Array {
  const e = (BALLPARK_IDL.events as unknown as { name: string; discriminator: number[] }[]).find((x) => x.name === name)!;
  return Uint8Array.from(e.discriminator);
}

export function tradeEventLog(name: 'Bought' | 'Sold', a: { market: PublicKey; owner: PublicKey; lo: number; hi: number; shares: bigint; amount: bigint; pricePpm: bigint; quoteTs: number }): string {
  const w = new BorshWriter().bytes(eventDisc(name));
  w.pubkey(a.market).pubkey(a.owner).u8(a.lo).u8(a.hi).u64(a.shares).u64(a.amount).u64(a.pricePpm).i64(BigInt(a.quoteTs)).i64(BigInt(a.quoteTs + 1));
  return `Program data: ${Buffer.from(w.toBytes()).toString('base64')}`;
}

export function anchorErrorLog(name: string, code: number): string {
  return `Program log: AnchorError occurred. Error Code: ${name}. Error Number: ${code}. Error Message: test.`;
}

type Status = { slot: number; confirmations: number | null; err: unknown; confirmationStatus: 'processed' | 'confirmed' | 'finalized' };

export interface Script {
  /** simulateTransaction's answer */
  simulate?: (tx: VersionedTransaction) => { err: unknown; logs: string[] | null; unitsConsumed?: number };
  /** sendRawTransaction calls that throw before one succeeds */
  failSends?: number;
  /** polls of getSignatureStatuses before a sent transaction shows as confirmed; Infinity = never lands */
  landAfterPolls?: number;
  /** the landed transaction's error (InstructionError etc.), or null for success */
  landedErr?: unknown;
  /** logs of the landed transaction */
  landedLogs?: (tx: VersionedTransaction) => string[];
  /** block height grows by this much per getBlockHeight call */
  heightStep?: number;
  /** getRecentPrioritizationFees throws */
  feesFail?: boolean;
}

export class FakeChain {
  readonly accounts = new Map<string, { data: Buffer; lamports: number; owner: PublicKey }>();
  readonly statuses = new Map<string, Status>();
  readonly logs = new Map<string, string[]>();
  readonly sent: VersionedTransaction[] = [];
  /** transactions refused at the door for a missing or bad signature */
  readonly rejected: VersionedTransaction[] = [];
  readonly calls: string[] = [];
  height = 1_000;
  lastValid = 1_150;
  polls = 0;
  sendAttempts = 0;
  script: Script = {};
  private landedTx: VersionedTransaction | null = null;

  set(key: PublicKey, data: Buffer, lamports = 1_000_000, owner: PublicKey = PROGRAM_ID) {
    this.accounts.set(key.toBase58(), { data, lamports, owner });
  }

  connection() {
    const self = this;
    const info = (k: PublicKey) => {
      const a = self.accounts.get(k.toBase58());
      return a ? { data: a.data, lamports: a.lamports, owner: a.owner, executable: false, rentEpoch: 0 } : null;
    };
    return {
      async getMultipleAccountsInfo(keys: PublicKey[]) {
        self.calls.push('getMultipleAccountsInfo');
        return keys.map(info);
      },
      async getAccountInfo(k: PublicKey) {
        self.calls.push('getAccountInfo');
        return info(k);
      },
      async getRecentPrioritizationFees() {
        self.calls.push('getRecentPrioritizationFees');
        if (self.script.feesFail) throw new Error('fees unavailable');
        return [10, 30_000, 60_000, 90_000].map((f, i) => ({ slot: i, prioritizationFee: f }));
      },
      async getLatestBlockhash() {
        self.calls.push('getLatestBlockhash');
        return { blockhash: bs58.encode(Buffer.alloc(32, 7)), lastValidBlockHeight: self.lastValid };
      },
      async simulateTransaction(tx: VersionedTransaction) {
        self.calls.push('simulateTransaction');
        const r = self.script.simulate?.(tx) ?? { err: null, logs: ['Program log: ok'], unitsConsumed: 61_000 };
        return { context: { slot: 1 }, value: { err: r.err, logs: r.logs, unitsConsumed: r.unitsConsumed, accounts: null, returnData: null } };
      },
      async sendRawTransaction(raw: Uint8Array) {
        self.calls.push('sendRawTransaction');
        self.sendAttempts++;
        if (self.sendAttempts <= (self.script.failSends ?? 0)) throw new TypeError('fetch failed');
        const { VersionedTransaction: VT } = await import('@solana/web3.js');
        const tx = VT.deserialize(raw);
        // Like the network: every required signature must verify, or the transaction is dropped at the door.
        const msg = tx.message.serialize();
        const signers = tx.message.staticAccountKeys.slice(0, tx.message.header.numRequiredSignatures);
        if (signers.some((k, i) => !nacl.sign.detached.verify(msg, tx.signatures[i]!, k.toBytes()))) {
          self.rejected.push(tx);
          throw new Error('failed to send transaction: Transaction signature verification failure');
        }
        self.sent.push(tx);
        self.landedTx ??= tx;
        return bs58.encode(tx.signatures[0]);
      },
      async getSignatureStatuses(sigs: string[]) {
        self.calls.push('getSignatureStatuses');
        self.polls++;
        const sig = sigs[0];
        const known = self.statuses.get(sig);
        if (known) return { context: { slot: 1 }, value: [known] };
        if (self.landedTx && bs58.encode(self.landedTx.signatures[0]) === sig && self.polls > (self.script.landAfterPolls ?? 1)) {
          const st: Status = { slot: 4242, confirmations: 1, err: self.script.landedErr ?? null, confirmationStatus: 'confirmed' };
          self.statuses.set(sig, st);
          self.logs.set(sig, self.script.landedLogs?.(self.landedTx) ?? []);
          return { context: { slot: 1 }, value: [st] };
        }
        return { context: { slot: 1 }, value: [null] };
      },
      async getBlockHeight() {
        self.calls.push('getBlockHeight');
        self.height += self.script.heightStep ?? 0;
        return self.height;
      },
      async getTransaction(sig: string) {
        self.calls.push('getTransaction');
        const st = self.statuses.get(sig);
        if (!st) return null;
        return { slot: st.slot, meta: { logMessages: self.logs.get(sig) ?? [], err: st.err } };
      },
    };
  }
}

/** A ready market: config, market, a funded trader with a USDC account, and a quote signer. */
export function world(opts: { market?: MarketSpec; usdc?: bigint; lamports?: number; positionShares?: bigint; lo?: number; hi?: number } = {}) {
  const chain = new FakeChain();
  const admin = Keypair.generate();
  const priceSigner = Keypair.generate();
  const trader = Keypair.generate();
  const market = marketPda(opts.market?.id ?? 0, PROGRAM_ID);
  const numBuckets = opts.market?.numBuckets ?? 6;
  chain.set(configPda(PROGRAM_ID), encodeConfig({ admin: admin.publicKey, priceSigner: priceSigner.publicKey }));
  chain.set(market, encodeMarket({ numBuckets, ...opts.market }));
  chain.set(trader.publicKey, Buffer.alloc(0), opts.lamports ?? 50_000_000, new PublicKey('11111111111111111111111111111111'));
  const ata = associatedTokenAddress(trader.publicKey, USDC);
  if (opts.usdc !== undefined) chain.set(ata, tokenAccount(USDC, trader.publicKey, opts.usdc), 2_039_280, new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'));
  if (opts.positionShares) {
    const lo = opts.lo ?? 1;
    const hi = opts.hi ?? 3;
    chain.set(positionPda(market, trader.publicKey, lo, hi, PROGRAM_ID), encodePosition({ owner: trader.publicKey, market, lo, hi, shares: opts.positionShares, costBasis: opts.positionShares / 2n }));
  }
  const probs = [100_000, 200_000, 300_000, 200_000, 150_000, 50_000].slice(0, numBuckets);
  const quote = () => ({
    ...signQuote({ market, probs, signer: priceSigner, ts: Math.floor(NOW_MS / 1000) }),
    eventId: 'POLY-1',
    closeTs: Math.floor(NOW_MS / 1000) + 86_400,
    labels: probs.map((_, i) => `${i * 20}-${i * 20 + 19}`),
    curve: { coverage: 1, rawSum: 1, sourceFetchedAt: new Date(NOW_MS).toISOString(), sourceAgeMs: 100 },
  });
  return { chain, admin, priceSigner, trader, market, ata, quote, probs };
}

/** A wallet-adapter-like signer around a Keypair, with hooks to decline or to count prompts. */
export function walletFor(kp: Keypair, opts: { decline?: string } = {}) {
  let prompts = 0;
  return {
    get prompts() {
      return prompts;
    },
    publicKey: kp.publicKey,
    async signTransaction<T extends VersionedTransaction>(tx: T): Promise<T> {
      prompts++;
      if (opts.decline) throw Object.assign(new Error(opts.decline), { name: 'WalletSignTransactionError' });
      tx.sign([kp]);
      return tx;
    },
  };
}
