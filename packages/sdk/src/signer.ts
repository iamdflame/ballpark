// Loads the price signer's key. Production: env PRICE_SIGNER_SECRET (base58 secret key, or a JSON byte array as in a
// Solana keypair file). Local dev only (NODE_ENV !== 'production'): a keypair file, by default <workspace>/../.keys/keeper.json
// (override with PRICE_SIGNER_KEYPAIR). The secret is never printed, logged or written; errors name the source only.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@solana/web3.js';
import bs58 from 'bs58';

export interface LoadedSigner {
  keypair: Keypair;
  /** where it came from, for logs: "env PRICE_SIGNER_SECRET" or the file path */
  source: string;
}

/** ../.keys/keeper.json next to the repository (the repo lives at <root>/ballpark). */
export function defaultDevKeyPath(): string {
  const here = dirname(fileURLToPath(import.meta.url)); // <repo>/packages/sdk/src
  return resolve(here, '..', '..', '..', '..', '.keys', 'keeper.json');
}

function fromBytes(bytes: Uint8Array, source: string): Keypair {
  if (bytes.length === 64) {
    const kp = Keypair.fromSecretKey(bytes); // checks the embedded public key matches
    return kp;
  }
  if (bytes.length === 32) return Keypair.fromSeed(bytes);
  throw new Error(`${source}: expected a 64-byte secret key or a 32-byte seed, got ${bytes.length} bytes`);
}

/** Parse a secret from text without ever echoing it. Accepts a JSON array of bytes or base58. */
export function parseSecret(text: string, source: string): Keypair {
  const t = text.trim();
  let bytes: Uint8Array;
  if (t.startsWith('[')) {
    let arr: unknown;
    try {
      arr = JSON.parse(t);
    } catch {
      throw new Error(`${source}: not valid JSON`);
    }
    if (!Array.isArray(arr) || !arr.every((x) => Number.isInteger(x) && x >= 0 && x <= 255)) throw new Error(`${source}: JSON must be an array of bytes`);
    bytes = Uint8Array.from(arr as number[]);
  } else {
    try {
      bytes = bs58.decode(t);
    } catch {
      throw new Error(`${source}: not base58 and not a JSON byte array`);
    }
  }
  try {
    return fromBytes(bytes, source);
  } catch (e) {
    throw new Error(`${source}: invalid key (${(e as Error).message.replace(/[0-9a-zA-Z]{32,}/g, '…')})`);
  }
}

export function loadPriceSigner(env: Record<string, string | undefined> = process.env): LoadedSigner {
  const secret = env.PRICE_SIGNER_SECRET;
  if (secret && secret.trim()) return { keypair: parseSecret(secret, 'env PRICE_SIGNER_SECRET'), source: 'env PRICE_SIGNER_SECRET' };
  if (env.NODE_ENV === 'production') throw new Error('PRICE_SIGNER_SECRET is not set (keypair files are for local development only)');
  const path = env.PRICE_SIGNER_KEYPAIR || defaultDevKeyPath();
  if (!existsSync(/*turbopackIgnore: true*/ path)) throw new Error(`no price signer: set PRICE_SIGNER_SECRET, or put a keypair file at ${path} for local development`);
  return { keypair: parseSecret(readFileSync(/*turbopackIgnore: true*/ path, 'utf8'), path), source: path };
}
