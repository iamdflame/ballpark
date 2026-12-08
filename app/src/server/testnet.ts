// Solana's public test network only: free play money for anyone who connects a wallet, and copies of Jupiter
// Prediction's results. Jupiter does not exist on the test network, so its answer is read from mainnet and written to
// programs/results-relay, in the same layout and at the same seeds; the program then settles from it exactly as it does
// from Jupiter's own account on mainnet. One key does both jobs. It can mint play money and copy results, and nothing
// else: it has no power over the vault, the prices or anyone's position.
//
//   TESTNET_KEY   that key (base58 or a JSON byte array); server only. Absent: /api/faucet and /api/relay answer 404.
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  STATUS_OPEN,
  TOKEN_PROGRAM_ID,
  type MarketAccount,
  associatedTokenAddress,
  decodeConfig,
  decodeMarket,
  decodeTokenAmount,
  configPda,
  settleIx,
} from '@ballpark/sdk/program/index';
import { JUPITER_MAINNET_PROGRAM_ID, JUPITER_PREDICTION_PROGRAM_ID, type ListedMarket, deriveMarketResultAddress, parseMarketResult, parseSecret } from '@ballpark/sdk';
import { Connection, type Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { createHash } from 'node:crypto';
import { rpcBatch } from './solana.ts';
import { upstreamsFor } from './rpcproxy.ts';
import { CLUSTER, priceApi } from './service.ts';

export const PLAY_USDC = 500_000_000n; // $500 of play money at a time
const ENOUGH_USDC = 500_000_000n; // a wallet with this much has enough to play with
const PLAY_SOL = 12_000_000; // 0.012 SOL: the fees and deposits of seven open ranges
const ENOUGH_SOL = 4_000_000; // two more
const KEPT_SOL = 150_000_000; // what the key keeps back to copy results and settle markets with

let key: Keypair | null | undefined;
export function testnetKey(): Keypair | null {
  if (key === undefined) {
    const text = process.env.TESTNET_KEY?.trim();
    key = CLUSTER !== 'mainnet' && text ? parseSecret(text, 'TESTNET_KEY') : null;
  }
  return key;
}

const connection = (): Connection => new Connection(upstreamsFor(CLUSTER)[0]!, 'confirmed');

async function send(conn: Connection, payer: Keypair, ixs: TransactionInstruction[]): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message());
  tx.sign([payer]);
  const raw = tx.serialize();
  const signature = await conn.sendRawTransaction(raw, { maxRetries: 5 });
  for (let i = 0; i < 40; i++) {
    const s = (await conn.getSignatureStatuses([signature])).value[0];
    if (s?.err) throw new Error(`transaction failed: ${JSON.stringify(s.err)}`);
    if (s?.confirmationStatus === 'confirmed' || s?.confirmationStatus === 'finalized') return signature;
    if (i % 8 === 7 && (await conn.getBlockHeight('confirmed')) > lastValidBlockHeight) throw new Error('the transaction expired before it landed');
    await new Promise((r) => setTimeout(r, 700));
  }
  throw new Error('the network did not confirm in time');
}

// ---------------------------------------------------------------- play money
let mintOf: PublicKey | null = null;
async function usdcMint(conn: Connection): Promise<PublicKey> {
  if (!mintOf) {
    const c = await conn.getAccountInfo(configPda());
    if (!c) throw new Error('Ballpark is not on this network');
    mintOf = decodeConfig(c.data).usdcMint;
  }
  return mintOf;
}

export type Played = { ok: true; signature: string; usdc: string } | { ok: false; why: string };

/** Tops a wallet up to play: $500 of test USDC, and a little SOL when it has none for fees. */
export async function playMoney(wallet: PublicKey): Promise<Played> {
  const payer = testnetKey()!;
  const conn = connection();
  const mint = await usdcMint(conn);
  const ata = associatedTokenAddress(wallet, mint);
  const [owner, token, till] = await conn.getMultipleAccountsInfo([wallet, ata, payer.publicKey], 'confirmed');
  const has = token ? decodeTokenAmount(token.data) : 0n;
  const lamports = owner?.lamports ?? 0;
  if (has >= ENOUGH_USDC && lamports >= ENOUGH_SOL) return { ok: false, why: `This wallet already has $${(Number(has) / 1e6).toFixed(2)} to play with.` };
  if (lamports < ENOUGH_SOL && (till?.lamports ?? 0) < KEPT_SOL) return { ok: false, why: 'The test network\u2019s SOL has run out here for now. A wallet that has its own can still get play money.' };
  const ixs: TransactionInstruction[] = [];
  if (lamports < ENOUGH_SOL) ixs.push(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: wallet, lamports: PLAY_SOL }));
  if (has < ENOUGH_USDC) {
    const amount = Buffer.alloc(9);
    amount[0] = 7; // MintTo
    amount.writeBigUInt64LE(PLAY_USDC, 1);
    ixs.push(
      new TransactionInstruction({
        programId: ASSOCIATED_TOKEN_PROGRAM_ID,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: ata, isSigner: false, isWritable: true },
          { pubkey: wallet, isSigner: false, isWritable: false },
          { pubkey: mint, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        ],
        data: Buffer.from([1]),
      }),
      new TransactionInstruction({
        programId: TOKEN_PROGRAM_ID,
        keys: [
          { pubkey: mint, isSigner: false, isWritable: true },
          { pubkey: ata, isSigner: false, isWritable: true },
          { pubkey: payer.publicKey, isSigner: true, isWritable: false },
        ],
        data: amount,
      }),
    );
  }
  return { ok: true, signature: await send(conn, payer, ixs), usdc: String(has < ENOUGH_USDC ? PLAY_USDC : 0n) };
}

// ---------------------------------------------------------------- copies of Jupiter's results
const DISC_WRITE = createHash('sha256').update('global:write').digest().subarray(0, 8);
const DISC_RESULT = Buffer.from([0xe4, 0x74, 0xc0, 0xea, 0x7d, 0x36, 0x45, 0x8e]);

/** A MarketResult in Jupiter's own layout, for a bracket Jupiter resolved but never wrote an account for. */
export function encodeResult(id: string, outcome: number, at: number): Buffer {
  const idBytes = Buffer.from(id, 'ascii');
  const b = Buffer.alloc(95);
  DISC_RESULT.copy(b);
  b.writeUInt32LE(idBytes.length, 8);
  idBytes.copy(b, 12);
  const o = 12 + idBytes.length;
  b[o] = outcome;
  b.writeBigInt64LE(BigInt(at), o + 1);
  b[o + 9] = 1; // claims enabled: final
  b.writeBigInt64LE(BigInt(at), o + 10);
  return b;
}

const writeIx = (writer: PublicKey, result: PublicKey, data: Buffer): TransactionInstruction => {
  const len = Buffer.alloc(4);
  len.writeUInt32LE(data.length);
  return new TransactionInstruction({
    programId: JUPITER_PREDICTION_PROGRAM_ID, // on this network, the relay program
    keys: [
      { pubkey: writer, isSigner: true, isWritable: true },
      { pubkey: result, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([DISC_WRITE, len, data]),
  });
};

export interface RelayRow {
  market: string;
  eventId: string;
  status: 'settled now' | 'already settled' | 'no result yet' | 'trading' | 'failed';
  bracket?: string;
  /** Where the copied answer came from. */
  from?: 'the account Jupiter wrote on mainnet' | "Jupiter's public API (it wrote no account for this bracket)";
  mainnet?: string;
  signature?: string;
  note?: string;
}

/** The bracket that won, from Jupiter's accounts on mainnet, or from its API when it wrote none for the winner. */
async function winnerOf(m: ListedMarket, onChain: MarketAccount): Promise<{ bucket: number; data: Buffer; from: RelayRow['from']; mainnet?: string } | null> {
  const ids = m.buckets.map((b) => b.marketIdHash ?? '');
  const addresses = ids.map((h) => deriveMarketResultAddress(h, JUPITER_MAINNET_PROGRAM_ID).toBase58());
  const r = (await rpcBatch([{ method: 'getMultipleAccounts', params: [addresses, { encoding: 'base64', commitment: 'confirmed' }] }], { upstreams: upstreamsFor('mainnet', {}) }))[0] as { value: ({ data: [string, string]; owner: string } | null)[] };
  for (let k = 0; k < addresses.length; k++) {
    const a = r.value[k];
    if (!a || a.owner !== JUPITER_MAINNET_PROGRAM_ID.toBase58()) continue;
    const data = Buffer.from(a.data[0], 'base64');
    const p = parseMarketResult(data);
    if (p && p.outcome === 1 && p.claimsEnabled) return { bucket: k, data, from: 'the account Jupiter wrote on mainnet', mainnet: addresses[k] };
  }
  const res = await fetch(`https://lite-api.jup.ag/prediction/v1/events/${m.eventId}`, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) return null;
  const j = (await res.json()) as { data?: { markets?: { marketId?: string; id?: string; result?: string | null }[] }; markets?: { marketId?: string; id?: string; result?: string | null }[] };
  const won = (j.data?.markets ?? j.markets ?? []).find((x) => x.result === 'yes');
  const k = won ? m.buckets.findIndex((b) => b.marketId === (won.marketId ?? won.id)) : -1;
  if (k < 0) return null;
  // the program refuses a result older than its market, and one that is not final yet
  const at = Math.max(Math.floor(Date.now() / 1000) - 5, Number(onChain.createdTs));
  return { bucket: k, data: encodeResult(ids[k]!, 1, at), from: "Jupiter's public API (it wrote no account for this bracket)" };
}

let last: { at: number; rows: RelayRow[] } | null = null;
let running: Promise<RelayRow[]> | null = null;

/** Copies the result of every market that has ended, and settles it. Safe to call often: it looks once a minute. */
export async function relayResults(): Promise<{ at: number; rows: RelayRow[] }> {
  if (last && Date.now() - last.at < 60_000) return last;
  running ??= run().finally(() => (running = null));
  const rows = await running;
  last = { at: Date.now(), rows };
  return last;
}

async function run(): Promise<RelayRow[]> {
  const payer = testnetKey()!;
  const conn = connection();
  const now = Math.floor(Date.now() / 1000);
  const listed = priceApi().service.listMarkets();
  const infos = await conn.getMultipleAccountsInfo(listed.map((m) => new PublicKey(m.market)), 'confirmed');
  const rows: RelayRow[] = [];
  for (const [i, m] of listed.entries()) {
    const base = { market: m.market, eventId: m.eventId };
    const info = infos[i];
    if (!info) continue;
    const acc = decodeMarket(info.data);
    if (acc.status !== STATUS_OPEN) {
      rows.push({ ...base, status: 'already settled' });
      continue;
    }
    if (now < Number(acc.closeTs)) {
      rows.push({ ...base, status: 'trading' });
      continue;
    }
    try {
      const w = await winnerOf(m, acc);
      if (!w) {
        rows.push({ ...base, status: 'no result yet' });
        continue;
      }
      const copy = acc.resultAccounts[w.bucket]!;
      const ixs: TransactionInstruction[] = [];
      if (!(await conn.getAccountInfo(copy, 'confirmed'))) ixs.push(writeIx(payer.publicKey, copy, w.data));
      ixs.push(settleIx({ market: new PublicKey(m.market), bucket: w.bucket, result: copy }));
      rows.push({ ...base, status: 'settled now', bracket: m.buckets[w.bucket]!.label, from: w.from, mainnet: w.mainnet, signature: await send(conn, payer, ixs) });
    } catch (e) {
      rows.push({ ...base, status: 'failed', note: (e as Error).message.slice(0, 200) });
    }
  }
  return rows;
}
