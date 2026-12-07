import { decodeConfig, previewBuy, previewSell, DEFAULT_FEES, configPda } from '@ballpark/sdk/program/index';
import { ComputeBudgetProgram, type Connection, PublicKey, type VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { describe, expect, it } from 'vitest';
import { TradeError } from '../src/core/errors.ts';
import { memoryStore } from '../src/core/pending.ts';
import { type Stage, TradeEngine } from '../src/core/trade.ts';
import { NOW_MS, PROGRAM_ID, USDC, anchorErrorLog, encodePosition, tradeEventLog, walletFor, world } from './fakechain.ts';

const ED25519 = 'Ed25519SigVerify111111111111111111111111111';

/** A clock that moves 5 ms per reading, so "give up after N ms" paths end. */
function clock() {
  let t = NOW_MS;
  return () => (t += 5);
}

function engineFor(w: ReturnType<typeof world>, extra: Partial<ConstructorParameters<typeof TradeEngine>[0]> = {}) {
  const store = memoryStore();
  let quotes = 0;
  const engine = new TradeEngine({
    connection: w.chain.connection() as unknown as Connection,
    programId: PROGRAM_ID,
    usdcMint: USDC,
    getQuote: async (_m, expected) => {
      quotes++;
      expect(expected.signer).toBe(w.priceSigner.publicKey.toBase58());
      return w.quote();
    },
    store,
    now: clock(),
    sleep: async () => {},
    pollMs: 1,
    rebroadcastMs: 0,
    maxConfirmMs: 5_000,
    ...extra,
  });
  return { engine, store, quotes: () => quotes };
}

const ixPrograms = (tx: VersionedTransaction) => tx.message.compiledInstructions.map((ix) => tx.message.staticAccountKeys[ix.programIdIndex].toBase58());

describe('buy', () => {
  it('quotes, checks, simulates, signs once, sends, confirms, and reads the receipt from the event', async () => {
    const w = world({ usdc: 100_000_000n });
    const shares = 10_000_000n; // a $10 payout
    const preview = previewBuy(DEFAULT_FEES, w.probs, 1, 3, shares);
    w.chain.script = {
      landAfterPolls: 2,
      landedLogs: () => [tradeEventLog('Bought', { market: w.market, owner: w.trader.publicKey, lo: 1, hi: 3, shares, amount: preview.amount, pricePpm: preview.pricePpm, quoteTs: 1 })],
    };
    const { engine, store } = engineFor(w);
    const wallet = walletFor(w.trader);
    const stages: Stage[] = [];
    const r = await engine.execute({ kind: 'buy', market: w.market, lo: 1, hi: 3, shares, expectedCost: preview.amount }, wallet, (s) => stages.push(s));

    expect(stages).toEqual(['checking', 'quoting', 'simulating', 'signing', 'sending', 'confirming', 'confirmed']);
    expect(wallet.prompts).toBe(1);
    expect(r.amount).toBe(preview.amount);
    expect(r.shares).toBe(shares);
    expect(r.signature).toBe(bs58.encode(w.chain.sent[0].signatures[0]));
    expect(store.get(w.trader.publicKey.toBase58())).toBeNull();

    // [compute limit, compute price, Ed25519 quote, buy] with quote_ix_index = 2 and max_cost = cost + 1 %
    const tx = w.chain.sent[0];
    const progs = ixPrograms(tx);
    expect(progs[0]).toBe(ComputeBudgetProgram.programId.toBase58());
    expect(progs[1]).toBe(ComputeBudgetProgram.programId.toBase58());
    expect(progs[2]).toBe(ED25519);
    expect(progs[3]).toBe(PROGRAM_ID.toBase58());
    const buyData = Buffer.from(tx.message.compiledInstructions[3].data);
    expect(buyData[8]).toBe(1); // lo
    expect(buyData[9]).toBe(3); // hi
    expect(buyData.readBigUInt64LE(10)).toBe(shares);
    expect(buyData.readBigUInt64LE(18)).toBe((preview.amount * 10_100n + 9_999n) / 10_000n); // ceil(cost x 1.01)
    expect(buyData.readBigUInt64LE(18) > preview.amount).toBe(true);
    expect(buyData[26]).toBe(2); // quote_ix_index
    // the compute limit was tightened from what the simulation used (61,000 -> 75,150)
    const cuData = Buffer.from(tx.message.compiledInstructions[0].data);
    expect(cuData.readUInt32LE(1)).toBe(Math.ceil(61_000 * 1.15) + 5_000);
  });

  it('a second tap while the first is in flight is refused, and the wallet is asked once', async () => {
    const w = world({ usdc: 100_000_000n });
    w.chain.script = { landAfterPolls: 3 };
    const { engine } = engineFor(w);
    const wallet = walletFor(w.trader);
    const intent = { kind: 'buy' as const, market: w.market, lo: 2, hi: 2, shares: 5_000_000n };
    const first = engine.execute(intent, wallet);
    await expect(engine.execute(intent, wallet)).rejects.toMatchObject({ code: 'Busy' });
    await first;
    expect(wallet.prompts).toBe(1);
    expect(w.chain.sent.length).toBeGreaterThanOrEqual(1);
    expect(new Set(w.chain.sent.map((t) => bs58.encode(t.signatures[0]))).size).toBe(1);
  });

  it('a declined signature sends nothing and leaves no pending trade', async () => {
    const w = world({ usdc: 100_000_000n });
    const { engine, store } = engineFor(w);
    const wallet = walletFor(w.trader, { decline: 'User rejected the request.' });
    const e = await engine.execute({ kind: 'buy', market: w.market, lo: 0, hi: 2, shares: 5_000_000n }, wallet).catch((x) => x);
    expect(e).toBeInstanceOf(TradeError);
    expect(e.code).toBe('WalletDeclined');
    expect(e.detail).toMatch(/Nothing was sent/);
    expect(w.chain.calls).not.toContain('sendRawTransaction');
    expect(store.get(w.trader.publicKey.toBase58())).toBeNull();
    expect(engine.busy(w.trader.publicKey)).toBe(false);
  });

  it('a refusal in simulation is explained before the wallet is asked', async () => {
    const w = world({ usdc: 100_000_000n });
    w.chain.script = { simulate: () => ({ err: { InstructionError: [3, { Custom: 6011 }] }, logs: [anchorErrorLog('CostAboveMax', 6011)] }) };
    const { engine } = engineFor(w);
    const wallet = walletFor(w.trader);
    const e = await engine.execute({ kind: 'buy', market: w.market, lo: 0, hi: 2, shares: 5_000_000n }, wallet).catch((x) => x);
    expect(e.code).toBe('PriceMoved');
    expect(e.nothingCharged).toBe(true);
    expect(wallet.prompts).toBe(0);
  });

  it('not enough USDC: the exact shortfall, no simulation, no prompt', async () => {
    const w = world({ usdc: 1_000_000n });
    const { engine } = engineFor(w);
    const wallet = walletFor(w.trader);
    const shares = 20_000_000n;
    const cost = previewBuy(DEFAULT_FEES, w.probs, 1, 3, shares).amount;
    const e = await engine.execute({ kind: 'buy', market: w.market, lo: 1, hi: 3, shares }, wallet).catch((x) => x);
    expect(e.code).toBe('InsufficientUsdc');
    expect(e.data.shortfall).toBe(cost - 1_000_000n);
    expect(e.title).toMatch(/^You need \$\d+\.\d\d more USDC/);
    expect(w.chain.calls).not.toContain('simulateTransaction');
    expect(wallet.prompts).toBe(0);
  });

  it('no USDC account at all reads as $0.00, not an error page', async () => {
    const w = world({});
    const { engine } = engineFor(w);
    const e = await engine.execute({ kind: 'buy', market: w.market, lo: 1, hi: 3, shares: 5_000_000n }, walletFor(w.trader)).catch((x) => x);
    expect(e.code).toBe('InsufficientUsdc');
    expect(e.detail).toMatch(/your wallet has \$0\.00/);
  });

  it('not enough SOL for the fee and the position deposit', async () => {
    const w = world({ usdc: 100_000_000n, lamports: 500_000 });
    const { engine } = engineFor(w);
    const e = await engine.execute({ kind: 'buy', market: w.market, lo: 1, hi: 3, shares: 5_000_000n }, walletFor(w.trader)).catch((x) => x);
    expect(e.code).toBe('InsufficientSol');
    expect(e.detail).toMatch(/refundable deposit/);
  });

  it('the pool capacity is checked before simulating', async () => {
    // backing 100, bucket 2 already owes 95: at ~33¢ a share only ~7.5 more shares fit
    const w = world({ usdc: 100_000_000n, market: { cap: 100_000_000n, liab: [0n, 0n, 95_000_000n, 0n, 0n, 0n] } });
    const { engine } = engineFor(w);
    const e = await engine.execute({ kind: 'buy', market: w.market, lo: 2, hi: 2, shares: 20_000_000n, label: '40–59' }, walletFor(w.trader)).catch((x) => x);
    expect(e.code).toBe('PoolFull');
    expect(e.title).toContain('40–59');
    expect((e.data.capacity as bigint) < 20_000_000n).toBe(true);
    expect(w.chain.calls).not.toContain('simulateTransaction');
  });

  it('the price moving past what the trader saw stops before the wallet', async () => {
    const w = world({ usdc: 100_000_000n });
    const { engine } = engineFor(w);
    const wallet = walletFor(w.trader);
    const shares = 10_000_000n;
    const real = previewBuy(DEFAULT_FEES, w.probs, 1, 3, shares).amount;
    const seen = (real * 95n) / 100n; // they saw 5 % less; slippage is 1 %
    const e = await engine.execute({ kind: 'buy', market: w.market, lo: 1, hi: 3, shares, expectedCost: seen }, wallet).catch((x) => x);
    expect(e.code).toBe('PriceMoved');
    expect(e.data.cost).toBe(real);
    expect(wallet.prompts).toBe(0);
  });

  it('a blockhash that expires unsent: "Nothing was charged", nothing pending', async () => {
    const w = world({ usdc: 100_000_000n });
    w.chain.script = { landAfterPolls: Infinity, heightStep: 40 };
    const { engine, store } = engineFor(w);
    const e = await engine.execute({ kind: 'buy', market: w.market, lo: 1, hi: 3, shares: 5_000_000n }, walletFor(w.trader)).catch((x) => x);
    expect(e.code).toBe('Expired');
    expect(e.title).toBe('That price expired before it reached the network.');
    expect(e.detail).toBe('Nothing was charged.');
    expect(e.retryable).toBe(true);
    expect(store.get(w.trader.publicKey.toBase58())).toBeNull();
  });

  it('a flaky network: failed sends are rebroadcast until it lands', async () => {
    const w = world({ usdc: 100_000_000n });
    w.chain.script = { failSends: 2, landAfterPolls: 4 };
    const { engine } = engineFor(w);
    const r = await engine.execute({ kind: 'buy', market: w.market, lo: 1, hi: 3, shares: 5_000_000n }, walletFor(w.trader));
    expect(w.chain.sendAttempts).toBeGreaterThanOrEqual(3);
    expect(r.signature).toBeTruthy();
  });

  it('a transaction that lands but fails says only the fee was spent', async () => {
    const w = world({ usdc: 100_000_000n });
    w.chain.script = { landAfterPolls: 1, landedErr: { InstructionError: [3, { Custom: 6016 }] }, landedLogs: () => [anchorErrorLog('CapExceeded', 6016)] };
    const { engine, store } = engineFor(w);
    const e = await engine.execute({ kind: 'buy', market: w.market, lo: 1, hi: 3, shares: 5_000_000n }, walletFor(w.trader)).catch((x) => x);
    expect(e.code).toBe('PoolFull');
    expect(e.detail).toMatch(/No USDC moved/);
    expect(store.get(w.trader.publicKey.toBase58())).toBeNull();
  });

  it('priority fees unavailable: the trade still goes, at a default fee', async () => {
    const w = world({ usdc: 100_000_000n });
    w.chain.script = { feesFail: true };
    const { engine } = engineFor(w);
    const r = await engine.execute({ kind: 'buy', market: w.market, lo: 1, hi: 3, shares: 5_000_000n }, walletFor(w.trader));
    expect(r.signature).toBeTruthy();
  });

  it('a closed market is refused before quoting', async () => {
    const w = world({ usdc: 100_000_000n, market: { closeTs: Math.floor(NOW_MS / 1000) - 1 } });
    const { engine, quotes } = engineFor(w);
    const e = await engine.execute({ kind: 'buy', market: w.market, lo: 1, hi: 3, shares: 5_000_000n }, walletFor(w.trader)).catch((x) => x);
    expect(e.code).toBe('MarketClosed');
    expect(quotes()).toBe(0);
  });
});

describe('sell', () => {
  it('sells part of a position with min_proceeds from what the trader saw', async () => {
    const w = world({ usdc: 0n, positionShares: 20_000_000n, lo: 1, hi: 3 });
    const shares = 10_000_000n;
    const p = previewSell(DEFAULT_FEES, w.probs, 1, 3, shares);
    w.chain.script = { landedLogs: () => [tradeEventLog('Sold', { market: w.market, owner: w.trader.publicKey, lo: 1, hi: 3, shares, amount: p.amount, pricePpm: p.pricePpm, quoteTs: 1 })] };
    const { engine } = engineFor(w);
    const r = await engine.execute({ kind: 'sell', market: w.market, lo: 1, hi: 3, shares, expectedProceeds: p.amount }, walletFor(w.trader));
    expect(r.amount).toBe(p.amount);
    const data = Buffer.from(w.chain.sent[0].message.compiledInstructions[3].data);
    expect(data.readBigUInt64LE(18)).toBe((p.amount * 9_900n) / 10_000n); // floor(proceeds x 0.99)
    expect(data.readBigUInt64LE(18) < p.amount).toBe(true);
  });

  it('cannot sell more than the position holds', async () => {
    const w = world({ usdc: 0n, positionShares: 3_000_000n, lo: 1, hi: 3 });
    const { engine } = engineFor(w);
    const e = await engine.execute({ kind: 'sell', market: w.market, lo: 1, hi: 3, shares: 5_000_000n }, walletFor(w.trader)).catch((x) => x);
    expect(e.code).toBe('NotEnoughShares');
  });

  it('a missing USDC account is created in the same transaction', async () => {
    const w = world({ positionShares: 20_000_000n, lo: 1, hi: 3 });
    const { engine } = engineFor(w);
    await engine.execute({ kind: 'sell', market: w.market, lo: 1, hi: 3, shares: 10_000_000n }, walletFor(w.trader));
    const progs = ixPrograms(w.chain.sent[0]);
    expect(progs).toContain('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
    expect(progs.indexOf(ED25519)).toBe(3);
    expect(Buffer.from(w.chain.sent[0].message.compiledInstructions[4].data)[26]).toBe(3); // quote_ix_index follows the extra instruction
  });
});

describe('resume after a reload', () => {
  it('a recorded signature that landed is reported as landed, with its receipt', async () => {
    const w = world({ usdc: 100_000_000n });
    w.chain.script = { landAfterPolls: Infinity };
    const first = engineFor(w, { maxConfirmMs: 0 });
    // The first page sends, then goes away before the network confirms.
    await first.engine.execute({ kind: 'buy', market: w.market, lo: 1, hi: 3, shares: 5_000_000n }, walletFor(w.trader)).catch(() => null);
    const pending = first.store.get(w.trader.publicKey.toBase58());
    expect(pending?.signature).toBeTruthy();
    expect(pending?.raw).toBeTruthy();
    // The reloaded page resumes with the same store; now the network confirms.
    w.chain.script = { landAfterPolls: 0, landedLogs: () => [tradeEventLog('Bought', { market: w.market, owner: w.trader.publicKey, lo: 1, hi: 3, shares: 5_000_000n, amount: 1_234_567n, pricePpm: 1n, quoteTs: 1 })] };
    const second = new TradeEngine({
      connection: w.chain.connection() as unknown as Connection,
      programId: PROGRAM_ID,
      usdcMint: USDC,
      getQuote: async () => w.quote(),
      store: first.store,
      now: clock(),
      sleep: async () => {},
      pollMs: 1,
      rebroadcastMs: 0,
    });
    const r = await second.resume(walletFor(w.trader));
    expect(r?.status).toBe('landed');
    if (r?.status === 'landed') expect(r.receipt.amount).toBe(1_234_567n);
    expect(first.store.get(w.trader.publicKey.toBase58())).toBeNull();
  });

  it('no signature recorded: after the blockhash expires, a changed position means it landed', async () => {
    const w = world({ usdc: 100_000_000n });
    w.chain.script = { heightStep: 100 };
    const { engine, store } = engineFor(w);
    const owner = w.trader.publicKey.toBase58();
    store.set({ v: 1, wallet: owner, kind: 'buy', market: w.market.toBase58(), lo: 1, hi: 3, shares: '5000000', limit: '9000000', blockhash: 'x', lastValidBlockHeight: 1_100, sharesBefore: '0', createdAt: NOW_MS });
    const { positionPda } = await import('@ballpark/sdk/program/index');
    w.chain.set(positionPda(w.market, w.trader.publicKey, 1, 3, PROGRAM_ID), encodePosition({ owner: w.trader.publicKey, market: w.market, lo: 1, hi: 3, shares: 5_000_000n, costBasis: 2_000_000n }));
    const r = await engine.resume(walletFor(w.trader));
    expect(r?.status).toBe('landed');
    if (r?.status === 'landed') expect(r.receipt.inferred).toBe(true);
    expect(store.get(owner)).toBeNull();
  });

  it('no signature recorded and nothing changed: expired, nothing charged', async () => {
    const w = world({ usdc: 100_000_000n });
    w.chain.script = { heightStep: 100 };
    const { engine, store } = engineFor(w);
    const owner = w.trader.publicKey.toBase58();
    store.set({ v: 1, wallet: owner, kind: 'buy', market: w.market.toBase58(), lo: 1, hi: 3, shares: '5000000', limit: '9000000', blockhash: 'x', lastValidBlockHeight: 1_100, sharesBefore: '0', createdAt: NOW_MS });
    const r = await engine.resume(walletFor(w.trader));
    expect(r?.status).toBe('expired');
    expect(store.get(owner)).toBeNull();
  });

  it('a new trade waits for an unresolved earlier one instead of buying twice', async () => {
    const w = world({ usdc: 100_000_000n });
    w.chain.script = { landAfterPolls: Infinity, heightStep: 0 };
    const { engine, store } = engineFor(w, { maxConfirmMs: 0 });
    const owner = w.trader.publicKey.toBase58();
    store.set({ v: 1, wallet: owner, kind: 'buy', market: w.market.toBase58(), lo: 1, hi: 3, shares: '5000000', limit: '9000000', blockhash: 'x', lastValidBlockHeight: 99_999, sharesBefore: '0', signature: bs58.encode(Buffer.alloc(64, 9)), createdAt: NOW_MS });
    const wallet = walletFor(w.trader);
    const e = await engine.execute({ kind: 'buy', market: w.market, lo: 1, hi: 3, shares: 5_000_000n }, wallet).catch((x) => x);
    expect(e.code).toBe('Busy');
    expect(e.title).toMatch(/still on its way/);
    expect(wallet.prompts).toBe(0);
    expect(store.get(owner)).not.toBeNull();
  });
});

describe('quote signer', () => {
  it('the engine asks for quotes from the signer configured on chain', async () => {
    const w = world({ usdc: 100_000_000n });
    const info = await (w.chain.connection() as unknown as Connection).getAccountInfo(configPda(PROGRAM_ID));
    expect(decodeConfig(info!.data).priceSigner.equals(w.priceSigner.publicKey)).toBe(true);
    expect(PublicKey.isOnCurve(w.priceSigner.publicKey.toBytes())).toBe(true);
  });
});
