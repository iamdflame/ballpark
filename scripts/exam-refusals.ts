// Examiner script for ACCEPTANCE T8 and T9. Sends, with skipPreflight, each transaction the Ballpark
// program must refuse, then prints each signature with the program error it got.
//
//   node scripts/exam-refusals.ts --cluster mainnet|devnet|localnet --market <market pubkey>
//     [--wallet <keypair.json>]       fee payer (default: a throwaway; on mainnet it waits to be funded)
//     [--quote-url <price service>]   e.g. https://<host> : genuine quotes from GET /api/quote?market=
//     [--price-signer <keypair.json>] localnet/devnet only: sign genuine quotes locally instead
//     [--rpc <url>] [--priority-fee <micro-lamports per CU>] [--refund-to <pubkey>]
//
// Every buy is co-signed, as the program requires, by a throwaway key standing in for the price
// signer's co-signature: the program checks the co-signer after the quote and the cost, so each case
// is refused by its own check. One more case leaves the co-signature off (AccountNotSigner).
// Nothing here can move USDC:
//   - every buy carries max_cost = 0, and no buy costs 0 (price >= min_price_ppm > 0), so a buy that
//     passed every other check would still be refused (CostAboveMax), and by the throwaway co-signer
//     after that (QuoteWrongSigner);
//   - no settle passes a YES result: only a wallet, another bracket's result, or a NO result;
//   - no sell is sent.
// The wallet needs SOL for fees (failed transactions still pay them) and, once, an empty USDC token
// account (created if missing; it holds 0 USDC). Cases that need a genuine quote run only with
// --quote-url or --price-signer. Exit code 1 if any case got another error than expected or if
// any USDC balance changed.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';
import * as bp from '../packages/sdk/src/program/index.ts';
import { buildQuoteEd25519Instruction, encodeQuoteMessage, signQuoteMessage, type SignedQuote } from '../packages/sdk/src/quote.ts';

const CLUSTERS: Record<string, string> = {
  mainnet: 'https://api.mainnet-beta.solana.com',
  devnet: 'https://api.devnet.solana.com',
  localnet: 'http://127.0.0.1:8899',
};

const { values: args } = parseArgs({
  options: {
    cluster: { type: 'string' },
    market: { type: 'string' },
    wallet: { type: 'string' },
    'quote-url': { type: 'string' },
    'price-signer': { type: 'string' },
    rpc: { type: 'string' },
    'priority-fee': { type: 'string' },
    'refund-to': { type: 'string' },
  },
});

function usage(msg: string): never {
  console.error(`${msg}\nusage: node scripts/exam-refusals.ts --cluster mainnet|devnet|localnet --market <pubkey> [--wallet <keypair.json>] [--quote-url <url>] [--price-signer <keypair.json>] [--rpc <url>] [--priority-fee <n>] [--refund-to <pubkey>]`);
  process.exit(2);
}

const cluster = args.cluster ?? usage('--cluster is required');
if (!(cluster in CLUSTERS)) usage(`unknown cluster ${cluster}`);
if (!args.market) usage('--market is required');
const marketPk = new PublicKey(args.market);
if (args['price-signer'] && cluster === 'mainnet') usage('--price-signer is for localnet/devnet; on mainnet use --quote-url');
const rpc = args.rpc ?? CLUSTERS[cluster];
const conn = new Connection(rpc, 'confirmed');
const priorityFee = BigInt(args['priority-fee'] ?? (cluster === 'mainnet' ? '20000' : '0'));
const readKeypair = (path: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, 'utf8')) as number[]));
const explorer = (sig: string) =>
  `https://explorer.solana.com/tx/${sig}${cluster === 'mainnet' ? '' : cluster === 'devnet' ? '?cluster=devnet' : `?cluster=custom&customUrl=${encodeURIComponent(rpc)}`}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function clusterNow(): Promise<number> {
  const a = await conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
  if (!a) throw new Error('no clock sysvar');
  return Number(Buffer.from(a.data).readBigInt64LE(32));
}

async function usdcBalance(account: PublicKey): Promise<bigint | null> {
  const a = await conn.getAccountInfo(account);
  return a ? bp.decodeTokenAmount(a.data) : null;
}

/** ATA program CreateIdempotent: [payer, ata, owner, mint, system, token]. */
function createAtaIdempotentIx(payer: PublicKey, owner: PublicKey, mint: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: bp.ASSOCIATED_TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: bp.associatedTokenAddress(owner, mint), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: bp.TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

/** Ed25519 instruction data (web3.js layout) with chosen instruction indexes, for the offset-spoofing case. */
function ed25519Data(pk: PublicKey, sig: Uint8Array, msg: Uint8Array, o: { ix?: number; msgLen?: number } = {}): Buffer {
  const out = Buffer.alloc(112 + msg.length);
  const ix = o.ix ?? 0xffff;
  out.writeUInt8(1, 0);
  out.writeUInt16LE(48, 2);
  out.writeUInt16LE(ix, 4);
  out.writeUInt16LE(16, 6);
  out.writeUInt16LE(ix, 8);
  out.writeUInt16LE(112, 10);
  out.writeUInt16LE(o.msgLen ?? msg.length, 12);
  out.writeUInt16LE(ix, 14);
  out.set(pk.toBytes(), 16);
  out.set(sig, 48);
  out.set(msg, 112);
  return out;
}

const ed25519Ix = (data: Buffer) => new TransactionInstruction({ programId: bp.ED25519_PROGRAM_ID, keys: [], data });

function localQuoteIx(signer: Keypair, market: PublicKey, ts: number, probs: readonly number[]): TransactionInstruction {
  const message = encodeQuoteMessage({ market, ts: BigInt(ts), probs });
  return buildQuoteEd25519Instruction({ publicKey: signer.publicKey, signature: signQuoteMessage(message, signer.secretKey), message });
}

/** Sends one transaction without preflight (payer first, then any co-signers), waits for it, and names the error it failed with. */
async function send(ixs: TransactionInstruction[], payer: Keypair, cosigners: Keypair[] = []): Promise<{ signature: string; ok: boolean; error: string; logs: string[] }> {
  const pre = priorityFee > 0n ? [ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priorityFee })] : [];
  const bh = await conn.getLatestBlockhash('confirmed');
  const tx = new Transaction({ feePayer: payer.publicKey, blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight }).add(...pre, ...ixs);
  const needed = cosigners.filter((c) => ixs.some((ix) => ix.keys.some((k) => k.isSigner && k.pubkey.equals(c.publicKey))));
  tx.sign(payer, ...needed);
  const signature = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
  await conn.confirmTransaction({ signature, blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight }, 'confirmed');
  let t = await conn.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
  for (let i = 0; !t && i < 20; i++) {
    await sleep(500);
    t = await conn.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
  }
  const logs = t?.meta?.logMessages ?? [];
  const err = t?.meta?.err ?? null;
  if (!err) return { signature, ok: true, error: '(succeeded)', logs };
  return { signature, ok: false, error: bp.parseProgramError({ logs, err })?.name ?? JSON.stringify(err), logs };
}

/** Index of the first instruction after the optional compute-budget pair that send() prepends. */
const firstIx = priorityFee > 0n ? 2 : 0;

async function main() {
  const throwaway = !args.wallet;
  const wallet = args.wallet ? readKeypair(args.wallet) : Keypair.generate();
  const priceSignerKp = args['price-signer'] ? readKeypair(args['price-signer']) : null;
  console.log(`cluster ${cluster} (${rpc}), program ${bp.BALLPARK_PROGRAM_ID.toBase58()}, market ${marketPk.toBase58()}`);
  console.log(`wallet ${wallet.publicKey.toBase58()}${throwaway ? ' (throwaway)' : ''}`);

  const cfgAcc = await conn.getAccountInfo(bp.configPda());
  if (!cfgAcc) throw new Error('no Ballpark config on this cluster');
  const config = bp.decodeConfig(cfgAcc.data);
  const mAcc = await conn.getAccountInfo(marketPk);
  if (!mAcc || !mAcc.owner.equals(bp.BALLPARK_PROGRAM_ID)) throw new Error('not a Ballpark market');
  const market = bp.decodeMarket(mAcc.data);
  const n = market.numBuckets;
  console.log(`market ${market.id} "${market.title}": ${n} buckets, status ${['open', 'settled', 'voided'][market.status]}, closes ${new Date(Number(market.closeTs) * 1000).toISOString()}`);
  console.log(`published price key ${config.priceSigner.toBase58()}`);
  if (priceSignerKp && !priceSignerKp.publicKey.equals(config.priceSigner)) throw new Error('--price-signer is not the configured price key');

  // Fees (and, once, an empty USDC account): fund a throwaway.
  const need = 0.01 * LAMPORTS_PER_SOL;
  if (throwaway && cluster !== 'mainnet') {
    await conn.confirmTransaction(await conn.requestAirdrop(wallet.publicKey, cluster === 'localnet' ? LAMPORTS_PER_SOL : need), 'confirmed');
  }
  for (let waited = 0; (await conn.getBalance(wallet.publicKey)) < need; waited += 5) {
    if (waited === 0) console.log(`waiting for ${need / LAMPORTS_PER_SOL} SOL at ${wallet.publicKey.toBase58()} (fees only; no USDC is needed)`);
    if (waited > 900) throw new Error('wallet not funded');
    await sleep(5_000);
  }

  const traderUsdc = bp.associatedTokenAddress(wallet.publicKey, config.usdcMint);
  let createdAta = false;
  if (!(await conn.getAccountInfo(traderUsdc))) {
    const r = await send([createAtaIdempotentIx(wallet.publicKey, wallet.publicKey, config.usdcMint)], wallet);
    if (!r.ok) throw new Error(`could not create the USDC account: ${r.error}`);
    createdAta = true;
    console.log(`setup: created an empty USDC account ${traderUsdc.toBase58()} (0 USDC) ${r.signature}`);
  }
  const vault = bp.vaultPda();
  const before = { wallet: await usdcBalance(traderUsdc), vault: await usdcBalance(vault) };

  // Genuine quotes: from the price service, or signed locally with the configured key (localnet/devnet).
  const quoteUrl = args['quote-url'] ? (args['quote-url'].includes('/api/quote') ? args['quote-url'] : `${args['quote-url'].replace(/\/$/, '')}/api/quote`) : null;
  async function genuineQuote(): Promise<{ ix: TransactionInstruction; ts: number; probs: number[] } | null> {
    if (priceSignerKp) {
      const probs = Array.from({ length: n }, (_, i) => Math.floor(1_000_000 / n) + (i === n - 1 ? 1_000_000 % n : 0));
      const ts = await clusterNow();
      return { ix: localQuoteIx(priceSignerKp, marketPk, ts, probs), ts, probs };
    }
    if (!quoteUrl) return null;
    const res = await fetch(`${quoteUrl}?market=${marketPk.toBase58()}`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`quote service answered ${res.status}: ${await res.text()}`);
    const q = (await res.json()) as SignedQuote;
    if (q.market !== marketPk.toBase58()) throw new Error(`quote service returned a quote for ${q.market}`);
    if (q.signer !== config.priceSigner.toBase58()) throw new Error(`quote service signs with ${q.signer}, not the published key`);
    return { ix: bp.quoteInstruction(q), ts: q.ts, probs: q.probs };
  }
  const plainProbs = (k: number) => Array.from({ length: k }, (_, i) => Math.floor(1_000_000 / k) + (i === k - 1 ? 1_000_000 % k : 0));
  // Stands in for the price signer's co-signature (a throwaway key: the program checks it last).
  const cosigner = Keypair.generate();
  console.log(`co-signer stand-in ${cosigner.publicKey.toBase58()} (throwaway; the configured price key is ${config.priceSigner.toBase58()})`);
  const buyIx = (lo: number, hi: number, quoteIxIndex: number, priceSigner = cosigner.publicKey) =>
    bp.buyIx({ trader: wallet.publicKey, priceSigner, market: marketPk, traderUsdc, lo, hi, shares: market.fees.minTradeShares, maxCost: 0n, quoteIxIndex });

  type Case = { group: 'T8' | 'T9'; what: string; expected: string; build: () => Promise<TransactionInstruction[] | string> };
  const cases: Case[] = [];
  const tradable = market.status === bp.STATUS_OPEN && !market.paused && !config.paused && (await clusterNow()) < Number(market.closeTs);
  if (!tradable) console.log('T8 skipped: the market is not open for trading (closed, settled, voided or paused); T8 needs a live market');
  else {
    cases.push(
      {
        group: 'T8',
        what: 'a quote signed by a key other than the published price key',
        expected: 'QuoteWrongSigner',
        build: async () => [localQuoteIx(Keypair.generate(), marketPk, await clusterNow(), plainProbs(n)), buyIx(0, 0, firstIx)],
      },
      {
        group: 'T8',
        what: `a range outside the market (buckets 0..${n}, the market has 0..${n - 1})`,
        expected: 'RangeInvalid',
        build: async () => [localQuoteIx(Keypair.generate(), marketPk, await clusterNow(), plainProbs(n)), buyIx(0, n, firstIx)],
      },
      {
        group: 'T8',
        what: 'an offset-spoofed Ed25519 instruction (its key, signature and message point into another instruction)',
        expected: 'QuoteBadLayout',
        build: async () => {
          const attacker = Keypair.generate();
          const junk = new TextEncoder().encode('attacker-controlled bytes');
          const forged = encodeQuoteMessage({ market: marketPk, ts: BigInt(await clusterNow()), probs: [990_000, ...Array(n - 1).fill(Math.floor(10_000 / (n - 1)))] });
          const a = ed25519Ix(ed25519Data(attacker.publicKey, signQuoteMessage(junk, attacker.secretKey), junk));
          const b = ed25519Ix(ed25519Data(config.priceSigner, new Uint8Array(64).fill(7), forged, { ix: firstIx, msgLen: junk.length }));
          return [a, b, buyIx(0, 0, firstIx + 1)];
        },
      },
      {
        group: 'T8',
        what: "a genuine quote with a cost above the trader's own maximum (max_cost = 0)",
        expected: 'CostAboveMax',
        build: async () => {
          const q = await genuineQuote();
          if (!q) return 'needs a genuine quote: pass --quote-url (or --price-signer on localnet/devnet)';
          // a single bucket whose price stays under $0.99, so the cost check is the one that refuses
          const b = q.probs.findIndex((_, i) => {
            try {
              bp.previewBuy(market.fees, q.probs, i, i, market.fees.minTradeShares);
              return true;
            } catch {
              return false;
            }
          });
          return [q.ix, buyIx(b, b, firstIx)];
        },
      },
      {
        group: 'T8',
        what: `a genuine quote older than the allowed ${market.fees.quoteMaxAgeSecs} s`,
        expected: 'QuoteStale',
        build: async () => {
          if (priceSignerKp) return [localQuoteIx(priceSignerKp, marketPk, (await clusterNow()) - market.fees.quoteMaxAgeSecs - 15, plainProbs(n)), buyIx(0, 0, firstIx)];
          const q = await genuineQuote();
          if (!q) return 'needs a genuine quote: pass --quote-url';
          console.log(`  (holding a genuine quote signed at ${q.ts} until it is older than ${market.fees.quoteMaxAgeSecs} s on the cluster clock)`);
          while ((await clusterNow()) - q.ts <= market.fees.quoteMaxAgeSecs + 2) await sleep(2_000);
          return [q.ix, buyIx(0, 0, firstIx)];
        },
      },
    );
    cases.push({
      group: 'T8',
      what: "a trade without the price signer's co-signature (its account named, its signature missing)",
      expected: 'AccountNotSigner',
      build: async () => {
        const ix = buyIx(0, 0, firstIx, config.priceSigner);
        ix.keys = ix.keys.map((k) => (k.pubkey.equals(config.priceSigner) ? { ...k, isSigner: false } : k));
        return [localQuoteIx(Keypair.generate(), marketPk, await clusterNow(), plainProbs(n)), ix];
      },
    });
    if (priceSignerKp) {
      cases.push(
        {
          group: 'T8',
          what: 'a genuine quote from the future (+60 s)',
          expected: 'QuoteFromFuture',
          build: async () => [localQuoteIx(priceSignerKp, marketPk, (await clusterNow()) + 60, plainProbs(n)), buyIx(0, 0, firstIx)],
        },
        {
          group: 'T8',
          what: 'a genuine quote for another market',
          expected: 'QuoteWrongMarket',
          build: async () => [localQuoteIx(priceSignerKp, Keypair.generate().publicKey, await clusterNow(), plainProbs(n)), buyIx(0, 0, firstIx)],
        },
        {
          group: 'T8',
          what: 'a genuine quote with the wrong bucket count',
          expected: 'QuoteBucketCount',
          build: async () => [localQuoteIx(priceSignerKp, marketPk, await clusterNow(), plainProbs(n + 1)), buyIx(0, 0, firstIx)],
        },
        {
          group: 'T8',
          what: 'a genuine quote whose probabilities sum to 1,020,000',
          expected: 'QuoteBadSum',
          build: async () => [localQuoteIx(priceSignerKp, marketPk, await clusterNow(), plainProbs(n).map((p, i) => (i === 0 ? p + 20_000 : p))), buyIx(0, 0, firstIx)],
        },
      );
    }
  }

  // T9: read every recorded result account; never send a YES one.
  const results = await conn.getMultipleAccountsInfo(market.resultAccounts);
  const parsed = results.map((a) => {
    if (!a || !a.owner.equals(bp.JUPITER_PREDICTION_PROGRAM_ID)) return null;
    const d = Buffer.from(a.data);
    if (!d.subarray(0, 8).equals(Buffer.from(bp.MARKET_RESULT_DISCRIMINATOR))) return null;
    const len = d.readUInt32LE(8);
    const o = 12 + len;
    return { outcome: d[o], settlementTime: Number(d.readBigInt64LE(o + 1)), claimsEnabled: d[o + 9] === 1 };
  });
  if (market.status !== bp.STATUS_OPEN) console.log('T9 skipped: the market is already settled or voided');
  else {
    cases.push({
      group: 'T9',
      what: 'settle with an account not owned by Jupiter Prediction (the wallet itself)',
      expected: 'ResultWrongOwner',
      build: async () => [bp.settleIx({ market: marketPk, bucket: 0, result: wallet.publicKey })],
    });
    const j = parsed.findIndex((p) => p !== null);
    cases.push({
      group: 'T9',
      what: j < 0 ? 'settle with the result account of a different bracket' : `settle bucket ${(j + 1) % n} with bucket ${j}'s Jupiter result account`,
      expected: 'ResultWrongAccount',
      build: async () => (j < 0 ? 'no recorded result account exists on this cluster yet' : [bp.settleIx({ market: marketPk, bucket: (j + 1) % n, result: market.resultAccounts[j] })]),
    });
    const now = await clusterNow();
    const no = parsed.findIndex((p) => p !== null && p.outcome === bp.OUTCOME_NO && p.claimsEnabled && now >= p.settlementTime);
    cases.push({
      group: 'T9',
      what: no < 0 ? 'settle with a result that says NO' : `settle bucket ${no} with its own Jupiter result, which says NO`,
      expected: 'ResultIsNo',
      build: async () => (no < 0 ? 'no final NO result is recorded for this market yet' : [bp.settleIx({ market: marketPk, bucket: no, result: market.resultAccounts[no] })]),
    });
  }

  let mismatches = 0;
  let sent = 0;
  for (const c of cases) {
    const built = await c.build();
    if (typeof built === 'string') {
      console.log(`${c.group}  ${c.what}\n    skipped: ${built}`);
      continue;
    }
    const r = await send(built, wallet, [cosigner]);
    sent++;
    const good = !r.ok && r.error === c.expected;
    if (!good) mismatches++;
    console.log(`${c.group}  ${c.what}\n    expected ${c.expected}, got ${r.error}  ${good ? 'ok' : 'MISMATCH'}\n    ${r.signature}\n    ${explorer(r.signature)}`);
  }

  const after = { wallet: await usdcBalance(traderUsdc), vault: await usdcBalance(vault) };
  const m2 = bp.decodeMarket((await conn.getAccountInfo(marketPk))!.data);
  const usdcMoved = after.wallet !== before.wallet || after.vault !== before.vault;
  console.log(`\nUSDC: wallet ${before.wallet} -> ${after.wallet}, vault ${before.vault} -> ${after.vault} (base units)${usdcMoved ? '  MOVED' : '  unchanged'}`);
  console.log(`market status ${market.status} -> ${m2.status}, winner ${market.winner} -> ${m2.winner} (255 = none)`);
  console.log(`${sent - mismatches}/${sent} refused with the expected named error`);
  if (m2.status !== market.status || usdcMoved) mismatches++;

  // Optionally hand back what the throwaway holds (the empty USDC account's rent, then the SOL).
  if (args['refund-to']) {
    const to = new PublicKey(args['refund-to']);
    if (createdAta) {
      const close = new TransactionInstruction({
        programId: bp.TOKEN_PROGRAM_ID,
        keys: [
          { pubkey: traderUsdc, isSigner: false, isWritable: true },
          { pubkey: to, isSigner: false, isWritable: true },
          { pubkey: wallet.publicKey, isSigner: true, isWritable: false },
        ],
        data: Buffer.from([9]),
      });
      const r = await send([close], wallet);
      console.log(`closed the empty USDC account: ${r.ok ? 'ok' : r.error} ${r.signature}`);
    }
    if (throwaway) {
      // leave exactly 0: base fee + ceil(cu_limit * cu_price / 1e6) when a priority fee is set
      const fee = 5_000 + (priorityFee > 0n ? Number((priorityFee * 200_000n + 999_999n) / 1_000_000n) : 0);
      const lamports = (await conn.getBalance(wallet.publicKey)) - fee;
      if (lamports > 0) {
        const r = await send([SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: to, lamports })], wallet);
        console.log(`returned ${lamports / LAMPORTS_PER_SOL} SOL to ${to.toBase58()}: ${r.ok ? 'ok' : r.error} ${r.signature}`);
      }
      console.log(`throwaway wallet now holds ${(await conn.getBalance(wallet.publicKey)) / LAMPORTS_PER_SOL} SOL`);
    }
  }
  process.exit(mismatches === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
