import { Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import nacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';
import { requestCosign } from '../src/core/cosign.ts';
import { TradeError } from '../src/core/errors.ts';

const trader = Keypair.generate();
const priceSigner = Keypair.generate();
const program = new PublicKey('6zzBQ6pizm1kEPXsvHUFALbLNAFQWnGRPfufCAgbbcQ3');

/** A wallet-signed transaction with the price signer as its second, read-only signer. */
function walletSigned(): VersionedTransaction {
  const ix = new TransactionInstruction({
    programId: program,
    keys: [
      { pubkey: trader.publicKey, isSigner: true, isWritable: true },
      { pubkey: priceSigner.publicKey, isSigner: true, isWritable: false },
    ],
    data: Buffer.from([1, 2, 3]),
  });
  const msg = new TransactionMessage({ payerKey: trader.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58(), instructions: [ix] }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  tx.sign([trader]);
  return tx;
}

type Answer = { status: number; body?: unknown } | Error;
function server(answer: (req: { url: string; body: { transaction: string } }) => Answer) {
  const calls: { url: string; body: { transaction: string } }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const req = { url, body: JSON.parse(String(init.body)) as { transaction: string } };
    calls.push(req);
    const a = answer(req);
    if (a instanceof Error) throw a;
    return new Response(a.body === undefined ? null : JSON.stringify(a.body), { status: a.status });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

/** What a correct /api/cosign answers: the price signer's signature over the message it was sent. */
const honest = (req: { body: { transaction: string } }): Answer => {
  const tx = VersionedTransaction.deserialize(Buffer.from(req.body.transaction, 'base64'));
  const sig = nacl.sign.detached(tx.message.serialize(), priceSigner.secretKey);
  return { status: 200, body: { signer: priceSigner.publicKey.toBase58(), signature_b64: Buffer.from(sig).toString('base64') } };
};

async function refusal(p: Promise<unknown>): Promise<TradeError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(TradeError);
    return e as TradeError;
  }
  throw new Error('expected a refusal');
}

describe('requestCosign (the last look, from the browser)', () => {
  it('sends the wallet-signed bytes and returns a signature that completes the transaction', async () => {
    const tx = walletSigned();
    const s = server(honest);
    const co = await requestCosign(tx, priceSigner.publicKey, { fetchImpl: s.fetchImpl, apiBase: 'https://x' });
    expect(s.calls[0]!.url).toBe('https://x/api/cosign');
    expect(Buffer.from(s.calls[0]!.body.transaction, 'base64').equals(Buffer.from(tx.serialize()))).toBe(true);
    tx.addSignature(co.signer, co.signature);
    // both signatures verify over the same message: the transaction is now complete
    const m = tx.message.serialize();
    expect(nacl.sign.detached.verify(m, tx.signatures[0]!, trader.publicKey.toBytes())).toBe(true);
    expect(nacl.sign.detached.verify(m, tx.signatures[1]!, priceSigner.publicKey.toBytes())).toBe(true);
  });

  it('refuses a signature from another key, or over another message', async () => {
    const other = Keypair.generate();
    const wrongKey = server((req) => {
      const tx = VersionedTransaction.deserialize(Buffer.from(req.body.transaction, 'base64'));
      return { status: 200, body: { signer: other.publicKey.toBase58(), signature_b64: Buffer.from(nacl.sign.detached(tx.message.serialize(), other.secretKey)).toString('base64') } };
    });
    expect((await refusal(requestCosign(walletSigned(), priceSigner.publicKey, { fetchImpl: wrongKey.fetchImpl }))).code).toBe('QuoteRefused');
    const wrongMessage = server(() => ({
      status: 200,
      body: { signer: priceSigner.publicKey.toBase58(), signature_b64: Buffer.from(nacl.sign.detached(Buffer.from('something else'), priceSigner.secretKey)).toString('base64') },
    }));
    const e = await refusal(requestCosign(walletSigned(), priceSigner.publicKey, { fetchImpl: wrongMessage.fetchImpl }));
    expect(e.code).toBe('QuoteRefused');
    expect(e.nothingCharged).toBe(true);
  });

  it('turns every refusal into plain words that say nothing was sent', async () => {
    const cases: [Answer, string][] = [
      [{ status: 409, body: { error: 'PriceMoved' } }, 'PriceMoved'],
      [{ status: 410, body: { error: 'QuoteExpired' } }, 'Expired'],
      [{ status: 409, body: { error: 'MarketClosing' } }, 'MarketClosed'],
      [{ status: 503, body: { error: 'PriceCheckUnavailable' } }, 'QuoteUnavailable'],
      [{ status: 429, body: { error: 'RateLimited' } }, 'RateLimited'],
      [{ status: 400, body: { error: 'BadTransaction' } }, 'ProgramError'],
      [{ status: 502 }, 'QuoteUnavailable'],
      [new TypeError('fetch failed'), 'NetworkDown'],
    ];
    for (const [answer, code] of cases) {
      const e = await refusal(requestCosign(walletSigned(), priceSigner.publicKey, { fetchImpl: server(() => answer).fetchImpl }));
      expect(e.code, JSON.stringify(answer instanceof Error ? answer.message : answer)).toBe(code);
      expect(e.nothingCharged).toBe(true);
      expect(`${e.title} ${e.detail}`).not.toMatch(/undefined|null|\[object/);
    }
    const moved = await refusal(requestCosign(walletSigned(), priceSigner.publicKey, { fetchImpl: server(() => ({ status: 409, body: { error: 'PriceMoved' } })).fetchImpl }));
    expect(moved.retryable).toBe(true);
    expect(moved.detail).toContain('Nothing was sent or charged.');
  });
});
