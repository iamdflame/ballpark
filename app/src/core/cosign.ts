// The last look, from the browser: after the wallet signs a buy or sell, the transaction goes to /api/cosign, which
// checks it against the live price and returns the price signer's signature. Without that signature the transaction
// cannot land, so every refusal here means nothing was sent and nothing was charged.
import { verifyQuoteSignature as verifyEd25519 } from '@ballpark/sdk/quote';
import { PublicKey, type VersionedTransaction } from '@solana/web3.js';
import { TradeError } from './errors.ts';

export interface Cosigned {
  signer: PublicKey;
  signature: Uint8Array;
}

export interface CosignOptions {
  apiBase?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const unsent = 'Nothing was sent or charged.';

/** Plain words for each refusal of /api/cosign (codes from packages/sdk/src/server/cosign.ts and price-service.ts). */
export function cosignRefusal(status: number, code: string | undefined): TradeError {
  switch (code) {
    case 'PriceMoved':
      return new TradeError('PriceMoved', { title: 'The price moved while your wallet was open.', detail: `${unsent} Check the new price and try again.`, retryable: true, nothingCharged: true, data: { code } });
    case 'QuoteExpired':
      return new TradeError('Expired', { title: 'That price expired while your wallet was open.', detail: `${unsent} Approve a little faster and it will go through.`, retryable: true, nothingCharged: true, data: { code } });
    case 'MarketClosing':
      return new TradeError('MarketClosed', { title: 'Trading on this market has just closed.', detail: `${unsent} It settles when the result is in.`, nothingCharged: true, data: { code } });
    case 'PriceTooHigh':
      return new TradeError('PriceTooHigh', { title: 'That range is close to certain.', detail: "The pool doesn't sell above 99¢ a share. Narrow it a little.", nothingCharged: true, data: { code } });
    case 'PriceCheckUnavailable':
    case 'NoSigner':
      return new TradeError('QuoteUnavailable', { title: "We couldn't check the latest price, so we didn't send your trade.", detail: `${unsent} Try again in a few seconds.`, retryable: true, nothingCharged: true, data: { code } });
    case 'RateLimited':
      return new TradeError('RateLimited', { title: 'Too many trades at once from this connection.', detail: `${unsent} Wait a few seconds and try again.`, retryable: true, nothingCharged: true, data: { code } });
    default:
      return new TradeError(status >= 500 ? 'QuoteUnavailable' : 'ProgramError', {
        title: status >= 500 ? "We couldn't check the latest price, so we didn't send your trade." : "Ballpark couldn't accept that trade as signed.",
        detail: `${unsent} Try again.`,
        retryable: true,
        nothingCharged: true,
        data: { code: code ?? `HTTP ${status}`, status },
      });
  }
}

/**
 * Sends the wallet-signed transaction for the last look. Returns the price signer's key and signature after checking
 * that the signature is really that key's over this exact message. Throws TradeError.
 */
export async function requestCosign(tx: VersionedTransaction, expectedSigner: PublicKey, opts: CosignOptions = {}): Promise<Cosigned> {
  const doFetch = opts.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 10_000);
  let res: Response;
  try {
    res = await doFetch(`${opts.apiBase ?? ''}/api/cosign`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ transaction: Buffer.from(tx.serialize()).toString('base64') }),
      cache: 'no-store',
      signal: ctrl.signal,
    });
  } catch (e) {
    throw new TradeError('NetworkDown', {
      title: "Couldn't reach Ballpark to check the price.",
      detail: `${unsent} Check your connection and try again.`,
      retryable: true,
      nothingCharged: true,
      cause: e,
    });
  } finally {
    clearTimeout(timer);
  }
  type Body = { error?: string; signer?: string; signature_b64?: string } | null;
  let body: Body = null;
  try {
    body = (await res.json()) as Body;
  } catch {
    body = null;
  }
  if (!res.ok) throw cosignRefusal(res.status, body?.error);
  let signer: PublicKey;
  let signature: Uint8Array;
  try {
    signer = new PublicKey(body?.signer ?? '');
    signature = Uint8Array.from(Buffer.from(body?.signature_b64 ?? '', 'base64'));
  } catch {
    throw cosignRefusal(502, 'BadResponse');
  }
  if (!signer.equals(expectedSigner) || !verifyEd25519(tx.message.serialize(), signature, signer)) {
    throw new TradeError('QuoteRefused', { title: "The price check came back with a signature that didn't match, so we didn't send your trade.", detail: unsent, retryable: true, nothingCharged: true });
  }
  return { signer, signature };
}
