// One interface over two runtimes: LiteSVM (in-process, clock can be warped, any account can be
// set with any owner) and a real solana-test-validator over RPC (time passes for real).
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  Transaction,
  type TransactionInstruction,
} from '@solana/web3.js';
import bs58 from 'bs58';
import { BALLPARK_PROGRAM_ID, BPF_LOADER_UPGRADEABLE_PROGRAM_ID, parseProgramError, programDataPda, type ParsedProgramError } from '../../packages/sdk/src/program/index.ts';

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PROGRAM_SO = join(REPO_ROOT, 'target', 'deploy', 'ballpark.so');
/**
 * Where LiteSVM's clock starts: 2026-08-10T00:00:00Z, eleven days before Jupiter wrote the real
 * POLY-831375 results (created 2026-08-21). The program refuses a result created before the market
 * it settles, so the first market the suite creates must predate them, as a real one would.
 */
export const LITESVM_START_TS = 1_786_320_000n;

export interface AccountData {
  data: Uint8Array;
  owner: PublicKey;
  lamports: bigint;
  executable: boolean;
}

export interface SendResult {
  ok: boolean;
  signature: string;
  logs: string[];
  /** Named program error (or runtime error) when the transaction failed. */
  error: ParsedProgramError | null;
  computeUnits?: bigint;
}

export interface Runtime {
  kind: 'litesvm' | 'validator';
  /** Upgrade authority of the program, fee payer, and the protocol admin. */
  admin: Keypair;
  /** Sends one transaction; signers[0] pays the fee. Never throws on a program error. */
  send(ixs: TransactionInstruction[], signers: Keypair[]): Promise<SendResult>;
  getAccount(pubkey: PublicKey): Promise<AccountData | null>;
  /** The cluster clock's unix timestamp. */
  now(): Promise<bigint>;
  /** Moves the cluster clock to >= ts (LiteSVM sets it; a validator waits). */
  warpTo(ts: bigint): Promise<void>;
  rent(size: number): Promise<bigint>;
  fund(pubkey: PublicKey, sol: number): Promise<void>;
  /** LiteSVM only: set any account with any owner. */
  setAccount?(pubkey: PublicKey, account: AccountData): void;
  close(): Promise<void>;
}

const require = createRequire(import.meta.url);

/** UpgradeableLoaderState::ProgramData = u32 tag (3) | u64 slot | Option<Pubkey> authority. */
function setUpgradeAuthority(data: Uint8Array, authority: PublicKey): Uint8Array {
  const out = Uint8Array.from(data);
  if (new DataView(out.buffer).getUint32(0, true) !== 3) throw new Error('not a ProgramData account');
  out[12] = 1;
  out.set(authority.toBytes(), 13);
  return out;
}

/**
 * LiteSVM 1.x (Agave 4.3 runtime, so it runs the SBPF v3 binary `anchor build` produces; LiteSVM
 * 0.8 cannot load it). Its API speaks @solana/kit, so transactions built with web3.js are passed
 * as their wire bytes, decoded by the same kit copy LiteSVM uses.
 */
export function createLiteSvmRuntime(): Runtime {
  const { LiteSVM } = require('litesvm') as typeof import('litesvm');
  const kit = createRequire(require.resolve('litesvm'))('@solana/kit') as typeof import('@solana/kit');
  const addr = (pk: PublicKey) => kit.address(pk.toBase58());
  const svm = new LiteSVM();
  const admin = Keypair.generate();
  if (!existsSync(PROGRAM_SO)) throw new Error(`build the program first: ${PROGRAM_SO} is missing`);
  svm.addProgramFromFile(addr(BALLPARK_PROGRAM_ID), PROGRAM_SO);
  // LiteSVM deploys with no upgrade authority; make `admin` the upgrade authority, as a deploy would.
  const pd = svm.getAccount(addr(programDataPda()));
  if (!pd.exists || pd.programAddress !== BPF_LOADER_UPGRADEABLE_PROGRAM_ID.toBase58()) throw new Error('program data account missing');
  svm.setAccount({ ...pd, data: setUpgradeAuthority(pd.data, admin.publicKey) });
  svm.airdrop(addr(admin.publicKey), kit.lamports(BigInt(1_000 * LAMPORTS_PER_SOL)));
  // Start the clock before Jupiter's real results were written (see LITESVM_START_TS); tests warp it forward.
  const clock = svm.getClock();
  clock.unixTimestamp = LITESVM_START_TS;
  svm.setClock(clock);

  return {
    kind: 'litesvm',
    admin,
    async send(ixs, signers) {
      const tx = new Transaction();
      tx.recentBlockhash = svm.latestBlockhash();
      tx.feePayer = signers[0].publicKey;
      tx.add(...ixs);
      tx.sign(...signers);
      const res = svm.sendTransaction(kit.getTransactionDecoder().decode(tx.serialize()));
      svm.expireBlockhash(); // every later transaction gets a new blockhash, so retries are never "AlreadyProcessed"
      const signature = bs58.encode(tx.signature ?? new Uint8Array(64));
      if ('err' in res && typeof res.err === 'function') {
        const meta = res.meta();
        const logs = meta.logs();
        const e = res.err() as { index?: number; err?: () => unknown } | number;
        let err: unknown = e;
        if (typeof e === 'object' && e !== null && typeof e.index === 'number' && typeof e.err === 'function') {
          const inner = e.err() as { code?: number } | number;
          err = { InstructionError: [e.index, typeof inner === 'object' && inner !== null && typeof inner.code === 'number' ? { Custom: inner.code } : String(inner)] };
        } else if (typeof e === 'number') {
          err = `TransactionError(${e})`;
        }
        return { ok: false, signature, logs, error: parseProgramError({ logs, err }) ?? { name: String(err) }, computeUnits: meta.computeUnitsConsumed() };
      }
      const ok = res as import('litesvm').TransactionMetadata;
      return { ok: true, signature, logs: ok.logs(), error: null, computeUnits: ok.computeUnitsConsumed() };
    },
    async getAccount(pubkey) {
      const a = svm.getAccount(addr(pubkey));
      if (!a.exists || a.lamports === 0n) return null;
      return { data: Uint8Array.from(a.data), owner: new PublicKey(a.programAddress), lamports: BigInt(a.lamports), executable: a.executable };
    },
    async now() {
      return svm.getClock().unixTimestamp;
    },
    async warpTo(ts) {
      const c = svm.getClock();
      if (c.unixTimestamp < ts) {
        c.unixTimestamp = ts;
        c.slot = c.slot + 1n;
        svm.setClock(c);
      }
    },
    async rent(size) {
      return svm.minimumBalanceForRentExemption(BigInt(size));
    },
    async fund(pubkey, sol) {
      svm.airdrop(addr(pubkey), kit.lamports(BigInt(Math.round(sol * LAMPORTS_PER_SOL))));
    },
    setAccount(pubkey, account) {
      svm.setAccount({
        address: addr(pubkey),
        data: account.data,
        programAddress: addr(account.owner),
        lamports: kit.lamports(account.lamports),
        executable: account.executable,
        space: BigInt(account.data.length),
      });
    },
    async close() {},
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function loadKeypair(path: string): Keypair {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, 'utf8')) as number[]));
}

/**
 * A balance read exactly. JSON-RPC returns lamports as JSON numbers, which lose precision above 2^53; the validator's
 * genesis mint (the suite's admin, ~5e17 lamports) is above it, so its balance is re-read and parsed as an integer.
 */
async function exactLamports(url: string, pubkey: PublicKey): Promise<bigint> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getBalance', params: [pubkey.toBase58(), { commitment: 'confirmed' }] }),
  });
  const m = /"value"\s*:\s*(\d+)/.exec(await res.text());
  if (!m) throw new Error(`getBalance ${pubkey.toBase58()}: no value`);
  return BigInt(m[1]!);
}

/** A running solana-test-validator with the program deployed by `admin` (see tests/run-validator.sh). */
export function createValidatorRuntime(url: string, adminKeypairPath: string): Runtime {
  const conn = new Connection(url, 'confirmed');
  const admin = loadKeypair(adminKeypairPath);
  let lastBlockhash = '';

  async function freshBlockhash() {
    // A retried identical transaction would be deduplicated; always use a new blockhash.
    for (let i = 0; i < 50; i++) {
      const bh = await conn.getLatestBlockhash('confirmed');
      if (bh.blockhash !== lastBlockhash) {
        lastBlockhash = bh.blockhash;
        return bh;
      }
      await sleep(150);
    }
    throw new Error('blockhash did not advance');
  }

  return {
    kind: 'validator',
    admin,
    async send(ixs, signers) {
      const bh = await freshBlockhash();
      const tx = new Transaction({ feePayer: signers[0].publicKey, blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight });
      tx.add(...ixs);
      tx.sign(...signers);
      const signature = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true });
      await conn.confirmTransaction({ signature, blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight }, 'confirmed');
      let t = await conn.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
      for (let i = 0; !t && i < 20; i++) {
        await sleep(250);
        t = await conn.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
      }
      const logs = t?.meta?.logMessages ?? [];
      const err = t?.meta?.err ?? null;
      const computeUnits = t?.meta?.computeUnitsConsumed !== undefined ? BigInt(t.meta.computeUnitsConsumed) : undefined;
      if (err) return { ok: false, signature, logs, error: parseProgramError({ logs, err }) ?? { name: JSON.stringify(err) }, computeUnits };
      return { ok: true, signature, logs, error: null, computeUnits };
    },
    async getAccount(pubkey) {
      const a = await conn.getAccountInfo(pubkey, 'confirmed');
      if (!a) return null;
      const lamports = Number.isSafeInteger(a.lamports) ? BigInt(a.lamports) : await exactLamports(url, pubkey);
      return { data: Uint8Array.from(a.data), owner: a.owner, lamports, executable: a.executable };
    },
    async now() {
      const a = await conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY, 'confirmed');
      if (!a) throw new Error('no clock sysvar');
      return Buffer.from(a.data).readBigInt64LE(32);
    },
    async warpTo(ts) {
      for (;;) {
        const now = await this.now();
        if (now >= ts) return;
        await sleep(Math.min(2_000, Number(ts - now) * 500 + 200));
      }
    },
    async rent(size) {
      return BigInt(await conn.getMinimumBalanceForRentExemption(size));
    },
    async fund(pubkey, sol) {
      const res = await this.send([SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: pubkey, lamports: Math.round(sol * LAMPORTS_PER_SOL) })], [admin]);
      if (!res.ok) throw new Error(`fund failed: ${res.error?.name}`);
    },
    async close() {},
  };
}

export function createRuntime(): Runtime {
  const kind = process.env.BALLPARK_RUNTIME ?? 'litesvm';
  if (kind === 'validator') {
    const keypath = process.env.BALLPARK_ADMIN_KEYPAIR;
    if (!keypath) throw new Error('BALLPARK_ADMIN_KEYPAIR (the program upgrade authority) is required for the validator runtime');
    return createValidatorRuntime(process.env.BALLPARK_RPC_URL ?? 'http://127.0.0.1:8899', keypath);
  }
  return createLiteSvmRuntime();
}

export { PublicKey };
