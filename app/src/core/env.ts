// Public configuration, read from NEXT_PUBLIC_* at build time. Server-only settings live in src/server.
import { PublicKey } from '@solana/web3.js';

export type Cluster = 'mainnet' | 'devnet' | 'localnet';

export interface AppConfig {
  cluster: Cluster;
  /** RPC endpoints in order of preference; the app fails over down the list. */
  rpcUrls: string[];
  programId: PublicKey;
  usdcMint: PublicKey;
  /** Origin of /api/*; '' means the same origin as the page. */
  apiBase: string;
  /** Not mainnet: the USDC is play money, and results are copies made by our relay. */
  playMoney: boolean;
}

const USDC_MAINNET = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const DEFAULT_PROGRAM = '6zzBQ6pizm1kEPXsvHUFALbLNAFQWnGRPfufCAgbbcQ3';
const PUBLIC_RPC: Record<Cluster, string> = {
  mainnet: 'https://api.mainnet-beta.solana.com',
  devnet: 'https://api.devnet.solana.com',
  localnet: 'http://127.0.0.1:8899',
};
// What a browser can reach directly, last in the list. Mainnet's public RPC refuses every request with an Origin
// (HTTP 403), so the page's mainnet fallback is an endpoint that allows browsers; it refuses getProgramAccounts, which
// only the app's own endpoint serves.
const BROWSER_FALLBACK: Record<Cluster, string> = {
  mainnet: 'https://solana-rpc.publicnode.com',
  devnet: PUBLIC_RPC.devnet,
  localnet: PUBLIC_RPC.localnet,
};

function list(v: string | undefined): string[] {
  return (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function readConfig(env: Record<string, string | undefined> = {
  NEXT_PUBLIC_CLUSTER: process.env.NEXT_PUBLIC_CLUSTER,
  NEXT_PUBLIC_RPC_URLS: process.env.NEXT_PUBLIC_RPC_URLS,
  NEXT_PUBLIC_PROGRAM_ID: process.env.NEXT_PUBLIC_PROGRAM_ID,
  NEXT_PUBLIC_USDC_MINT: process.env.NEXT_PUBLIC_USDC_MINT,
  NEXT_PUBLIC_API_BASE: process.env.NEXT_PUBLIC_API_BASE,
}): AppConfig {
  const c = (env.NEXT_PUBLIC_CLUSTER ?? 'mainnet').trim() as Cluster;
  const cluster: Cluster = c === 'devnet' || c === 'localnet' ? c : 'mainnet';
  const apiBase = (env.NEXT_PUBLIC_API_BASE ?? '').trim().replace(/\/$/, '');
  // Unless NEXT_PUBLIC_RPC_URLS says otherwise, the page talks to the app's own endpoint (/api/rpc), which forwards
  // to the server's RPC (src/server/rpcproxy.ts); the browser-reachable public endpoint is the last resort. Wallets
  // read the network out of the endpoint's address and take anything else for mainnet, so the test network's says so.
  // On the test network it is the other way round: its public server lets browsers in and limits each address, and the
  // site's own address is shared with strangers.
  const rpcUrls = list(env.NEXT_PUBLIC_RPC_URLS);
  if (!rpcUrls.length) rpcUrls.push(...(cluster === 'devnet' ? [BROWSER_FALLBACK.devnet, `${apiBase}/api/rpc?devnet`] : [`${apiBase}/api/rpc`]));
  if (!rpcUrls.includes(BROWSER_FALLBACK[cluster])) rpcUrls.push(BROWSER_FALLBACK[cluster]);
  return {
    cluster,
    rpcUrls,
    programId: new PublicKey((env.NEXT_PUBLIC_PROGRAM_ID ?? DEFAULT_PROGRAM).trim()),
    usdcMint: new PublicKey((env.NEXT_PUBLIC_USDC_MINT ?? USDC_MAINNET).trim()),
    apiBase,
    playMoney: cluster !== 'mainnet',
  };
}

/** web3.js's Connection needs an absolute URL; the app's own endpoint is a path on the page's origin. */
export function absoluteUrl(u: string, origin: string = typeof window === 'undefined' ? 'http://localhost' : window.location.origin): string {
  return /^https?:\/\//.test(u) ? u : `${origin}${u.startsWith('/') ? '' : '/'}${u}`;
}

/** Explorer link for a transaction or an account on this cluster. */
export function explorerUrl(cfg: Pick<AppConfig, 'cluster' | 'rpcUrls'>, id: string, kind: 'tx' | 'account'): string {
  if (cfg.cluster === 'mainnet') return `https://solscan.io/${kind === 'tx' ? 'tx' : 'account'}/${id}`;
  const path = kind === 'tx' ? 'tx' : 'address';
  if (cfg.cluster === 'devnet') return `https://solscan.io/${kind === 'tx' ? 'tx' : 'account'}/${id}?cluster=devnet`;
  const local = cfg.rpcUrls.find((u) => /127\.0\.0\.1|localhost/.test(u)) ?? PUBLIC_RPC.localnet;
  return `https://explorer.solana.com/${path}/${id}?cluster=custom&customUrl=${encodeURIComponent(local)}`;
}
