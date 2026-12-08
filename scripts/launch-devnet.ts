// Ballpark on Solana's public test network, in one re-runnable command: both programs, play money, the pool and the
// markets. Run it again after a failure, or to add markets: it only does what is missing.
//   npx tsx scripts/launch-devnet.ts --events POLY-1509647,POLY-1512237 [--cluster devnet|localnet] [--rpc <url>]
//        [--cap 5000] [--max-trade 5000] [--registry data/markets.json] [--plan]
//
// The test network differs from mainnet in two ways, and only two:
//   - USDC is play money: a mint of our own, free to anyone from the site (app/src/server/testnet.ts).
//   - Jupiter Prediction is not there. programs/results-relay holds copies of its mainnet results, and the Ballpark build
//     with the `devnet` feature reads those instead.
//
// Build first (Linux, the Solana toolchain):
//   cargo build-sbf --manifest-path programs/results-relay/Cargo.toml --sbf-out-dir target/devnet
//   cargo build-sbf --manifest-path programs/ballpark/Cargo.toml --features devnet --sbf-out-dir target/devnet
//
// Keys are read from <root>/.keys (deployer, keeper, relay, and the two program keys) and never printed.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ASSOCIATED_TOKEN_PROGRAM_ID, BALLPARK_PROGRAM_ID, TOKEN_PROGRAM_ID, associatedTokenAddress, configPda, decodeConfig, decodeTokenAmount, depositIx, initConfigIx, vaultPda } from '@ballpark/sdk/program/index';
import { readRegistry } from '@ballpark/sdk';
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, TransactionInstruction, Transaction, sendAndConfirmTransaction } from '@solana/web3.js';
import { KEYS_DIR, readKeypair, rpcUrl, sendIxs } from './lib/solana.ts';

const { values: args } = parseArgs({
  options: {
    cluster: { type: 'string', default: 'devnet' },
    rpc: { type: 'string' },
    events: { type: 'string', default: '' },
    cap: { type: 'string', default: '5000' },
    'max-trade': { type: 'string', default: '5000' },
    'relay-sol': { type: 'string' },
    registry: { type: 'string', default: 'data/markets.json' },
    plan: { type: 'boolean', default: false },
  },
});
const cluster = args.cluster!;
if (cluster !== 'devnet' && cluster !== 'localnet') throw new Error('this script is for devnet and localnet; mainnet is scripts/launch.ts');
const url = args.rpc ?? rpcUrl(cluster);
const conn = new Connection(url, 'confirmed');
const root = resolve(import.meta.dirname, '..');
const key = (n: string): Keypair => {
  const p = join(KEYS_DIR, `${n}.json`);
  if (!existsSync(p)) writeFileSync(p, JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 });
  return readKeypair(p);
};
const sol = (x: number) => `${(x / LAMPORTS_PER_SOL).toFixed(3)} SOL`;
const win = join(homedir(), '.local', 'share', 'solana', 'releases', 'v4.3.0', 'solana-release', 'bin', process.platform === 'win32' ? 'solana.exe' : 'solana');
const cli = existsSync(win) ? win : 'solana';
const LOADER = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');

const admin = readKeypair(join(KEYS_DIR, 'deployer.json'));
const keeper = readKeypair(join(KEYS_DIR, 'keeper.json'));
const relay = key('relay');
const mint = key('test-usdc-mint');
const programs = [
  { name: 'ballpark', so: 'ballpark.so', key: 'ballpark-program' },
  { name: 'results relay', so: 'results_relay.so', key: 'results-relay-program' },
].map((p) => ({ ...p, path: resolve(root, 'target', 'devnet', p.so), id: readKeypair(join(KEYS_DIR, `${p.key}.json`)).publicKey }));
const RESULTS_PROGRAM = programs[1]!.id.toBase58();

const programData = (id: PublicKey) => PublicKey.findProgramAddressSync([id.toBuffer()], LOADER)[0];
/** The program is on chain with exactly these bytes (the account may be padded with zeros). */
async function deployed(id: PublicKey, so: Buffer): Promise<boolean> {
  const d = await conn.getAccountInfo(programData(id));
  return !!d && Buffer.from(d.data).subarray(45, 45 + so.length).equals(so);
}

async function main(): Promise<void> {
  const events = args.events!.split(',').map((s) => s.trim()).filter(Boolean);
  const registry = resolve(root, args.registry!);
  const have = readRegistry(registry).markets.filter((m) => m.cluster === cluster && m.status === 'created').map((m) => m.eventId);
  const todo = events.filter((e) => !have.includes(e));
  console.log(`Ballpark on ${cluster} (${url})`);
  console.log(`admin ${admin.publicKey.toBase58()} · price signer ${keeper.publicKey.toBase58()} · relay ${relay.publicKey.toBase58()} · play USDC ${mint.publicKey.toBase58()}`);

  let need = 0.03 * LAMPORTS_PER_SOL + todo.length * 0.03 * LAMPORTS_PER_SOL;
  const missing: typeof programs = [];
  for (const p of programs) {
    const so = readFileSync(p.path);
    if (await deployed(p.id, so)) continue;
    missing.push(p);
    need += (await conn.getMinimumBalanceForRentExemption(45 + so.length)) + 0.01 * LAMPORTS_PER_SOL;
  }
  const balance = await conn.getBalance(admin.publicKey);
  const relayHas = await conn.getBalance(relay.publicKey);
  console.log(`programs to deploy: ${missing.map((p) => p.name).join(', ') || 'none'} · markets to open: ${todo.length} of ${events.length}`);
  console.log(`admin has ${sol(balance)}, needs about ${sol(need)}; what is left over funds the play-money wallet (it has ${sol(relayHas)})`);
  if (args.plan) return;
  if (balance < need) throw new Error(`send ${sol(need - balance)} more of ${cluster} SOL to ${admin.publicKey.toBase58()}`);

  for (const p of missing) {
    console.log(`deploying ${p.name} ${p.id.toBase58()}`);
    key(`${p.key}-buffer`); // a buffer key of our own, so a deploy that is cut off resumes where it stopped
    // straight to the validators: devnet's public server refuses most of a program's 450 writes
    const r = spawnSync(cli, ['program', 'deploy', p.path, '--program-id', join(KEYS_DIR, `${p.key}.json`), '--buffer', join(KEYS_DIR, `${p.key}-buffer.json`), '--keypair', join(KEYS_DIR, 'deployer.json'), '--upgrade-authority', join(KEYS_DIR, 'deployer.json'), '--url', url, ...(cluster === 'localnet' ? ['--use-rpc'] : []), '--max-sign-attempts', '60'], { stdio: 'inherit' });
    if (r.status !== 0) throw new Error(`deploying ${p.name} failed; run this again to resume on the same buffer`);
  }

  // ------------------------------------------------------------ play money: the relay key mints it, for everyone
  const rent = await conn.getMinimumBalanceForRentExemption(82);
  if (!(await conn.getAccountInfo(mint.publicKey))) {
    const init = new TransactionInstruction({ programId: TOKEN_PROGRAM_ID, keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }], data: Buffer.concat([Buffer.from([20, 6]), relay.publicKey.toBuffer(), Buffer.from([0])]) });
    await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.createAccount({ fromPubkey: admin.publicKey, newAccountPubkey: mint.publicKey, lamports: rent, space: 82, programId: TOKEN_PROGRAM_ID }), init), [admin, mint], { commitment: 'confirmed' });
    console.log('made the play-money mint');
  }
  const ok = async (label: string, ixs: TransactionInstruction[], signers: Keypair[] = []) => {
    if (signers.length) await sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [admin, ...signers], { commitment: 'confirmed' });
    else {
      const r = await sendIxs(conn, ixs, admin);
      if (!r.ok) throw new Error(`${label}: ${r.error}`);
    }
    console.log(label);
  };
  if (!(await conn.getAccountInfo(configPda()))) await ok('config created', [initConfigIx({ admin: admin.publicKey, usdcMint: mint.publicKey, priceSigner: keeper.publicKey })]);
  const config = decodeConfig((await conn.getAccountInfo(configPda()))!.data);
  if (!config.usdcMint.equals(mint.publicKey)) throw new Error(`the config uses another mint (${config.usdcMint.toBase58()})`);

  // ------------------------------------------------------------ the pool: enough for every market, plus ten more
  const cap = BigInt(Math.round(Number(args.cap) * 1e6));
  const target = cap * BigInt(have.length + todo.length + 10);
  const vault = await conn.getAccountInfo(vaultPda());
  const inVault = vault ? decodeTokenAmount(vault.data) : 0n;
  if (inVault < target) {
    const amount = target - inVault;
    const ata = associatedTokenAddress(admin.publicKey, mint.publicKey);
    const mintTo = Buffer.alloc(9);
    mintTo[0] = 7;
    mintTo.writeBigUInt64LE(amount, 1);
    await ok(
      `pool: deposited $${(Number(amount) / 1e6).toLocaleString('en-US')} of play money`,
      [
        new TransactionInstruction({
          programId: ASSOCIATED_TOKEN_PROGRAM_ID,
          keys: [
            { pubkey: admin.publicKey, isSigner: true, isWritable: true },
            { pubkey: ata, isSigner: false, isWritable: true },
            { pubkey: admin.publicKey, isSigner: false, isWritable: false },
            { pubkey: mint.publicKey, isSigner: false, isWritable: false },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          ],
          data: Buffer.from([1]),
        }),
        new TransactionInstruction({ programId: TOKEN_PROGRAM_ID, keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }, { pubkey: ata, isSigner: false, isWritable: true }, { pubkey: relay.publicKey, isSigner: true, isWritable: false }], data: mintTo }),
        depositIx({ admin: admin.publicKey, adminUsdc: ata, amount }),
      ],
      [relay],
    );
  }

  // ------------------------------------------------------------ the markets
  let failed = 0;
  for (const ev of todo) {
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/create-market.ts', '--event', ev, '--cluster', cluster, '--rpc', url, '--cap', args.cap!, '--max-trade', args['max-trade']!, '--registry', args.registry!], { cwd: root, stdio: 'inherit', env: { ...process.env, NEXT_PUBLIC_RESULTS_PROGRAM: RESULTS_PROGRAM } });
    if (r.status !== 0) failed++;
  }

  // ------------------------------------------------------------ the play-money wallet gets what is left
  const left = await conn.getBalance(admin.publicKey);
  const give = args['relay-sol'] ? Math.round(Number(args['relay-sol']) * LAMPORTS_PER_SOL) : Math.max(0, left - Math.round(0.35 * LAMPORTS_PER_SOL));
  if (give > 0.05 * LAMPORTS_PER_SOL && (await conn.getBalance(relay.publicKey)) < 0.5 * LAMPORTS_PER_SOL) await ok(`play-money wallet: ${sol(give)}`, [SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: relay.publicKey, lamports: give })]);

  console.log(`\n${failed ? `${failed} market(s) failed; run this again` : 'done'}. The app needs:`);
  console.log(`  NEXT_PUBLIC_CLUSTER=${cluster}  BALLPARK_CLUSTER=${cluster}\n  NEXT_PUBLIC_USDC_MINT=${mint.publicKey.toBase58()}\n  NEXT_PUBLIC_RESULTS_PROGRAM=${RESULTS_PROGRAM}\n  SOLANA_RPC_URL=${url}\n  TESTNET_KEY=<the relay key, .keys/relay.json>  PRICE_SIGNER_SECRET=<the price key, .keys/keeper.json>`);
  if (failed) process.exitCode = 1;
}

main().catch((e: Error) => {
  console.error(`stopped: ${e.message}`);
  process.exitCode = 1;
});
