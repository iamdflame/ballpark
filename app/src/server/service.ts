// The price service inside the app's serverless routes: one instance per server process, built on first use.
// Environment (server only; never NEXT_PUBLIC_):
//   PRICE_SIGNER_SECRET  the keeper's key (base58 or a JSON byte array). Absent: /api/quote answers 503 NoSigner.
//   SOLANA_RPC_URL       when set, every created market is checked against its on-chain account before signing.
//   BALLPARK_CLUSTER     mainnet | devnet | localnet (default mainnet): which registry entries are served.
//   BALLPARK_PROGRAM_ID  the program (default: the IDL's address).
//   ALLOW_PLANNED=1      also serve dry-run ("planned") entries; for local development only.
import { BALLPARK_PROGRAM_ID } from '@ballpark/sdk/program/index';
import {
  type CatalogueSnapshot,
  CurveService,
  JupiterClient,
  type ListedMarket,
  loadPriceSigner,
  OnchainMarkets,
  PriceService,
  createApi,
} from '@ballpark/sdk';
import catalogueJson from '../data/catalogue.json';
import registryJson from '../data/markets.json';

export const CLUSTER = (process.env.BALLPARK_CLUSTER ?? 'mainnet').trim();
export const PROGRAM_ID = (process.env.BALLPARK_PROGRAM_ID ?? BALLPARK_PROGRAM_ID.toBase58()).trim();

type Api = ReturnType<typeof createApi>;

interface State {
  api: Api;
  service: PriceService;
  signerError: string | null;
}

let state: State | null = null;

/** Registry entries for this deployment only: same cluster and program, never another cluster's markets. */
export function listedForDeployment(all: readonly ListedMarket[], cluster = CLUSTER, programId = PROGRAM_ID): ListedMarket[] {
  return all.filter((m) => (m.cluster ?? 'mainnet') === cluster && (m.programId ?? PROGRAM_ID) === programId);
}

function build(): State {
  let signerError: string | null = null;
  const signer = (() => {
    try {
      return loadPriceSigner().keypair;
    } catch (e) {
      signerError = (e as Error).message; // names the source only, never the secret
      return null;
    }
  })();
  const rpc = process.env.SOLANA_RPC_URL?.trim();
  const chain = rpc ? new OnchainMarkets({ rpcUrl: rpc, programId: PROGRAM_ID }) : undefined;
  const curves = new CurveService({ jupiter: new JupiterClient() });
  const markets = listedForDeployment((registryJson as { markets?: ListedMarket[] }).markets ?? []);
  const service = new PriceService({
    markets,
    curves,
    signer,
    chain,
    // the last look prices with each market's on-chain fees; without an RPC it prices with none (stricter)
    marketFees: chain ? (m) => chain.fees(m) : undefined,
    programId: PROGRAM_ID,
    allowPlanned: process.env.ALLOW_PLANNED === '1',
  });
  const catalogue = catalogueJson as unknown as CatalogueSnapshot;
  const api = createApi({ service, catalogue: () => catalogue, programId: PROGRAM_ID, cluster: CLUSTER });
  return { api, service, signerError };
}

export function priceApi(): State {
  state ??= build();
  return state;
}

/** The number questions at the source that are still open at `after` (unix seconds), the most traded first. */
export function openQuestions(after: number): string[] {
  const all = (catalogueJson as unknown as { markets: { eventId: string; title: string; closeTs: number; jupiterVolumeUsd: number | null }[] }).markets;
  return all
    .filter((m) => m.closeTs > after && !/^(high|low)est temperature|strike|deport/i.test(m.title)) // daily weather would bury the rest; war and deportations are not for play
    .sort((a, b) => (b.jupiterVolumeUsd ?? 0) - (a.jupiterVolumeUsd ?? 0))
    .slice(0, 48)
    .map((m) => m.eventId);
}

/** Adapts a handler result to a web Response. */
export function toResponse(r: { status: number; headers: Record<string, string>; body: unknown }, extra: Record<string, string> = {}): Response {
  const body = r.body === null ? null : JSON.stringify(r.body);
  return new Response(body, { status: r.status, headers: { ...r.headers, ...extra } });
}
