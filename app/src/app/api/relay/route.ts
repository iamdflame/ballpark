// GET /api/relay: copies the results of markets that have ended to Solana's test network and settles them, and says what
// it did. Anyone may call it; it looks at most once a minute. Not on mainnet, where Jupiter writes the results: 404.
import { relayResults, testnetKey } from '@/server/testnet';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function GET(): Promise<Response> {
  const headers = { 'cache-control': 'no-store' };
  if (!testnetKey()) return Response.json({ error: 'NotHere', message: 'On this network, Jupiter Prediction writes the results itself.' }, { status: 404, headers });
  try {
    const { at, rows } = await relayResults();
    return Response.json({ checkedAt: new Date(at).toISOString(), markets: rows }, { headers });
  } catch (e) {
    console.log(`relay 502 ${(e as Error).message}`);
    return Response.json({ error: 'NoAnswer', message: (e as Error).message.slice(0, 200) }, { status: 502, headers });
  }
}
