// POST /api/faucet {"wallet": "<address>"}: free play money on Solana's test network. Not on mainnet: 404.
import { PublicKey } from '@solana/web3.js';
import { RateLimiter, clientIp } from '@/server/ratelimit';
import { playMoney, testnetKey } from '@/server/testnet';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 45;

const perIp = new RateLimiter({ limit: 6, windowMs: 3_600_000 });
const perWallet = new RateLimiter({ limit: 3, windowMs: 3_600_000 });
const reply = (status: number, body: unknown) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export async function POST(req: Request): Promise<Response> {
  if (!testnetKey()) return reply(404, { error: 'NotHere', message: 'There is no play money on this network.' });
  let wallet: PublicKey;
  try {
    wallet = new PublicKey(String(((await req.json()) as { wallet?: unknown }).wallet));
    if (!PublicKey.isOnCurve(wallet.toBytes())) throw new Error('not a wallet');
  } catch {
    return reply(400, { error: 'BadWallet', message: 'That is not a wallet address.' });
  }
  if (perIp.hit(clientIp(req)) > 0 || perWallet.hit(wallet.toBase58()) > 0) return reply(429, { error: 'TooMany', message: 'That is enough play money for now. Try again in an hour.' });
  try {
    const r = await playMoney(wallet);
    return r.ok ? reply(200, r) : reply(409, { error: 'Enough', message: r.why });
  } catch (e) {
    console.log(`faucet 502 ${(e as Error).message}`);
    return reply(502, { error: 'NoAnswer', message: "The test network isn't answering right now. Try again in a moment." });
  }
}
