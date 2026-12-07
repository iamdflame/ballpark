// Helpers shared by create-market and settle-crank: cluster URLs, reading a keypair file by path (callers print only
// its public key), and sending one transaction with the program error named on failure (B1's parseProgramError).

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type Connection, type Keypair, SendTransactionError, sendAndConfirmTransaction, Transaction, type TransactionInstruction } from '@solana/web3.js';
import { parseSecret } from '@ballpark/sdk';
import { parseProgramError } from '@ballpark/sdk/program/index';

export const CLUSTERS: Record<string, string> = {
  localnet: 'http://127.0.0.1:8899',
  devnet: 'https://api.devnet.solana.com',
  mainnet: 'https://api.mainnet-beta.solana.com',
};
export const rpcUrl = (cluster: string): string => CLUSTERS[cluster] ?? cluster;

/** <root>/.keys next to the repository (the repo lives at <root>/ballpark). */
export const KEYS_DIR = resolve(import.meta.dirname, '..', '..', '..', '.keys');

/** Read a keypair file (JSON byte array or base58). The secret never leaves this process; print only `.publicKey`. */
export function readKeypair(path: string): Keypair {
  return parseSecret(readFileSync(path, 'utf8'), path);
}

export type SendResult = { ok: true; signature: string } | { ok: false; name?: string; error: string; logs?: string[] };

export async function sendIxs(connection: Connection, ixs: TransactionInstruction[], signer: Keypair): Promise<SendResult> {
  try {
    const signature = await sendAndConfirmTransaction(connection, new Transaction().add(...ixs), [signer], { commitment: 'confirmed' });
    return { ok: true, signature };
  } catch (e) {
    let logs: string[] | undefined;
    let err: unknown = null;
    if (e instanceof SendTransactionError) logs = e.logs ?? (await e.getLogs(connection).catch(() => undefined));
    // a failure seen only at confirmation: "Transaction <sig> failed ({"err":{...}})"
    const m = /failed \((\{.*\})\)/.exec((e as Error).message);
    if (m) {
      try {
        err = (JSON.parse(m[1]!) as { err?: unknown }).err ?? null;
      } catch {
        /* keep the message */
      }
    }
    const pe = parseProgramError({ logs, err });
    return { ok: false, name: pe?.name, error: pe ? `${pe.name}${pe.msg ? `: ${pe.msg}` : ''}` : (e as Error).message, logs };
  }
}
