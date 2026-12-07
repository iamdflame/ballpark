import { decodeConfig, previewBuy, previewSell, DEFAULT_FEES, configPda } from '@ballpark/sdk/program/index';
import { cosignMessage, CosignError, lastLook, readTradeForCosign } from '@ballpark/sdk/server/cosign';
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

/**
 * The server's last look, run for real (packages/sdk/src/server/cosign.ts) against the world's price key: it reads the
 * wallet-signed transaction exactly as /api/cosign does, checks the price against `live` (default: the quoted curve),
 * and signs. A refusal is turned into the same TradeError the browser client makes.
 */
function serverCosign(w: ReturnType<typeof world>, opts: { live?: () => number[]; calls?: VersionedTransaction[] } = {}) {
  return async (tx: VersionedTransaction, expected: PublicKey) => {
    opts.calls?.push(tx);
    expect(expected.equals(w.priceSigner.publicKey)).toBe(true);
    const { cosignRefusal } = await import('../src/core/cosign.ts');
    try {
      const t = readTradeForCosign(tx.serialize(), { priceSigner: w.priceSigner.publicKey, programId: PROGRAM_ID });
      lastLook(t, { liveProbs: opts.live?.() ?? w.probs, fees: DEFAULT_FEES, nowSecs: Math.floor(NOW_MS / 1000) + 2, maxAgeSecs: DEFAULT_FEES.quoteMaxAgeSecs });
      return { signer: w.priceSigner.publicKey, signature: cosignMessage(t.message, w.priceSigner.secretKey) };
    } catch (e) {
      if (e instanceof CosignError) throw cosignRefusal(e.status, e.code);
      throw e;
    }
  };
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
    cosign: serverCosign(w),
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

    expect(stages).toEqual(['checking', 'quoting', 'simulating', 'signing', 'countersigning', 'sending', 'confirming', 'confirmed']);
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
    // the compute limit is set from what the simulation used (61,000), with 20 % and 20,000 CU of headroom for wallet
    // guard instructions: 93,200 (changed on purpose from 1.15 x + 5,000 when the last look arrived)
    const cuData = Buffer.from(tx.message.compiledInstructions[0].data);
    expect(cuData.readUInt32LE(1)).toBe(Math.ceil(61_000 * 1.2) + 20_000);
    // two signatures, both valid: the trader's and the price signer's countersignature
    expect(tx.message.header.numRequiredSignatures).toBe(2);
    expect(tx.message.staticAccountKeys[1]!.equals(w.priceSigner.publicKey)).toBe(true);
    expect(w.chain.rejected).toHaveLength(0);
  });

  it('the last look: a price that moved past the fee while the wallet was open is refused, and nothing is sent', async () => {
    const w = world({ usdc: 100_000_000n });
    const calls: VersionedTransaction[] = [];
    // the live curve now puts 8 points more on bucket 2 than the quote did (taken from the last bucket)
    const live = () => w.probs.map((p, i, a) => (i === 2 ? p + 80_000 : i === a.length - 1 ? p - 80_000 : p));
    const { engine, store } = engineFor(w, { cosign: serverCosign(w, { live, calls }) });
    const wallet = walletFor(w.trader);
    const stages: Stage[] = [];
    const e = await engine.execute({ kind: 'buy', market: w.market, lo: 1, hi: 3, shares: 5_000_000n }, wallet, (s) => stages.push(s)).catch((x) => x);
    expect(e).toMatchObject({ code: 'PriceMoved', nothingCharged: true, retryable: true });
    expect(e.title).toBe('The price moved while your wallet was open.');
    expect(stages.at(-1)).toBe('countersigning');
    expect(calls).toHaveLength(1);
    expect(wallet.prompts).toBe(1);
    expect(w.chain.sent).toHaveLength(0);
    expect(w.chain.calls).not.toContain('sendRawTransaction');
    expect(store.get(w.trader.publicKey.toBase58())).toBeNull();
    // a move inside the fee goes through
    const w2 = world({ usdc: 100_000_000n });
    const small = () => w2.probs.map((p, i, a) => (i === 2 ? p + 1_000 : i === a.length - 1 ? p - 1_000 : p));
    w2.chain.script = { landAfterPolls: 1 };
    await expect(engineFor(w2, { cosign: serverCosign(w2, { live: small }) }).engine.execute({ kind: 'buy', market: w2.market, lo: 1, hi: 3, shares: 5_000_000n }, walletFor(w2.trader))).resolves.toMatchObject({ kind: 'buy' });
  });

  it('when the price check cannot be reached, nothing is sent, and the next tap works', async () => {
    const w = world({ usdc: 100_000_000n });
    let down = true;
    const real = serverCosign(w);
    const cosign = async (tx: VersionedTransaction, s: PublicKey) => {
      if (down) {
        const { TradeError: TE } = await import('../src/core/errors.ts');
        throw new TE('NetworkDown', { title: "Couldn't reach Ballpark to check the price.", detail: 'Nothing was sent or charged.', retryable: true, nothingCharged: true });
      }
      return real(tx, s);
    };
    w.chain.script = { landAfterPolls: 1 };
    const { engine } = engineFor(w, { cosign });
    const wallet = walletFor(w.trader);
    await expect(engine.execute({ kind: 'buy', market: w.market, lo: 1, hi: 3, shares: 5_000_000n }, wallet)).rejects.toMatchObject({ code: 'NetworkDown', nothingCharged: true });
    expect(w.chain.sent).toHaveLength(0);
    down = false;
    await expect(engine.execute({ kind: 'buy', market: w.market, lo: 1, hi: 3, shares: 5_000_000n }, wallet)).resolves.toMatchObject({ kind: 'buy' });
    expect(w.chain.sent.length).toBeGreaterThanOrEqual(1);
    expect(wallet.prompts).toBe(2);
  });

  it('a countersignature that does not verify stops the trade before it is sent', async () => {
    const w = world({ usdc: 100_000_000n });
    const forged = async () => ({ signer: w.priceSigner.publicKey, signature: new Uint8Array(64).fill(3) });
    const { engine, store } = engineFor(w, { cosign: forged });
    await expect(engine.execute({ kind: 'buy', market: w.market, lo: 1, hi: 3, shares: 5_000_000n }, walletFor(w.trader))).rejects.toMatchObject({ code: 'QuoteRefused', nothingCharged: true });
    expect(w.chain.calls).not.toContain('sendRawTransaction');
    expect(store.get(w.trader.publicKey.toBase58())).toBeNull();
    // and the stand-in network, like the real one, drops a trade that carries only the wallet's signature
    const { engine: e2 } = engineFor(w);
    let walletOnly: VersionedTransaction | null = null;
    const wallet = { ...walletFor(w.trader), async signTransaction<T extends VersionedTransaction>(tx: T): Promise<T> { tx.sign([w.trader]); walletOnly = tx; throw new Error('User rejected the request.'); } };
    await e2.execute({ kind: 'buy', market: w.market, lo: 1, hi: 3, shares: 5_000_000n }, wallet).catch(() => null);
    await expect(w.chain.connection().sendRawTransaction(walletOnly!.serialize())).rejects.toThrow(/signature verification failure/);
    expect(w.chain.rejected).toHaveLength(1);
  });

  it('a wallet that can only send (not sign) is told so before any prompt', async () => {
    const w = world({ usdc: 100_000_000n });
    const { engine } = engineFor(w);
    let prompts = 0;
    const sendOnly = { publicKey: w.trader.publicKey, sendTransaction: async () => (prompts++, 'x') };
    await expect(engine.execute({ kind: 'buy', market: w.market, lo: 1, hi: 3, shares: 5_000_000n }, sendOnly)).rejects.toMatchObject({ code: 'WalletCannotSign', nothingCharged: true });
    expect(prompts).toBe(0);
    expect(w.chain.calls).toHaveLength(0);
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
      cosign: serverCosign(w),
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
