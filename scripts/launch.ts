// Launch Ballpark on a cluster in one run. Every step checks what is already there and skips itself, so the script is
// safe to run again after a failure.
//   1. preflight: the program binary is the reproducible build, the keys are the expected ones (public keys printed
//      only), and the deploy wallet holds what the remaining steps need (it prints any shortfall and stops)
//   2. deploy the program with the Solana CLI, unless this exact binary is already deployed
//   3. init_config: admin = deploy wallet, price signer = keeper key, the USDC mint
//   4. deposit USDC into the pool's vault until it holds --pool
//   5. create each market (--events, through create-market.ts), then trade every never-traded bracket once on Jupiter
//      (seed-jupiter.ts, mainnet only) so Jupiter will write each bracket's result
//   6. verify: config, vault, every market account, registry entries
//   npx tsx scripts/launch.ts --cluster mainnet --pool 500 --events POLY-1,POLY-2 [--cap 80] [--settle-days 14]
//        [--rpc <url>] [--registry data/markets.json] [--solana <solana CLI path>] [--skip-seed] [--plan]
// --plan does steps 1 and 6 only and sends nothing.
// Localnet rehearsal: --cluster localnet --test-usdc makes a throwaway USDC-like mint and mints the pool to the wallet.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import { DEPLOYER_PUBKEY, readRegistry } from '@ballpark/sdk';
import { associatedTokenAddress, BALLPARK_PROGRAM_ID, configPda, decodeConfig, decodeTokenAmount, depositIx, initConfigIx, marketPda, vaultPda } from '@ballpark/sdk/program/index';
import { KEYS_DIR, readKeypair, rpcUrl, sendIxs } from './lib/solana.ts';

const { values: args } = parseArgs({
  options: {
    cluster: { type: 'string', default: 'mainnet' },
    rpc: { type: 'string' },
    pool: { type: 'string', default: '0' },
    events: { type: 'string', default: '' },
    cap: { type: 'string', default: '80' },
    'settle-days': { type: 'string', default: '14' },
    'quote-age': { type: 'string', default: '30' },
    registry: { type: 'string', default: 'data/markets.json' },
    solana: { type: 'string' },
    'skip-seed': { type: 'boolean', default: false },
    'test-usdc': { type: 'boolean', default: false },
    plan: { type: 'boolean', default: false },
  },
});

const EXPECTED_SO_SHA256 = 'a89350a1e0e3281f95d23656b52e31aaa1b4ba4fcb7393cbdfe1f536f083b5bc';
const USDC_MAINNET = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
const TOKEN_PROGRAM = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ATA_PROGRAM = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const LOADER_UPGRADEABLE = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
const SEED_USDC = 10_000_000n; // the Jupiter seeding trades keep $5 out at a time; $10 leaves room for fees
const root = resolve(import.meta.dirname, '..');
const cluster = args.cluster!;
const url = args.rpc ?? rpcUrl(cluster);
const connection = new Connection(url, 'confirmed');
const usd = (x: bigint) => `$${(Number(x) / 1e6).toFixed(2)}`;
const sol = (x: number) => `${(x / LAMPORTS_PER_SOL).toFixed(3)} SOL`;
const step = (n: number, s: string) => console.log(`\n[${n}] ${s}`);
// Refusals end the run with exit code 1 and no process.exit (on Windows that can trip a libuv assertion while fetch
// sockets close; the process ends on its own once idle).
class Stop extends Error {}
function stop(msg: string): never {
  throw new Stop(msg);
}

function solanaCli(): string {
  if (args.solana) return args.solana;
  const win = join(homedir(), '.local', 'share', 'solana', 'releases', 'v4.3.0', 'solana-release', 'bin', process.platform === 'win32' ? 'solana.exe' : 'solana');
  return existsSync(win) ? win : 'solana';
}

function ataCreateIdempotent(payer: PublicKey, owner: PublicKey, mint: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: ATA_PROGRAM,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: associatedTokenAddress(owner, mint), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

async function tokenBalance(account: PublicKey): Promise<bigint> {
  const info = await connection.getAccountInfo(account);
  return info ? decodeTokenAmount(info.data) : 0n;
}

/** Localnet only: a throwaway 6-decimal mint owned by the deploy wallet, with `amount` minted to the wallet. */
async function makeTestUsdc(admin: Keypair, amount: bigint): Promise<PublicKey> {
  const mint = Keypair.generate();
  const rent = await connection.getMinimumBalanceForRentExemption(82);
  const init = new TransactionInstruction({ programId: TOKEN_PROGRAM, keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }], data: Buffer.concat([Buffer.from([20, 6]), admin.publicKey.toBuffer(), Buffer.from([0])]) });
  const mintTo = new TransactionInstruction({
    programId: TOKEN_PROGRAM,
    keys: [
      { pubkey: mint.publicKey, isSigner: false, isWritable: true },
      { pubkey: associatedTokenAddress(admin.publicKey, mint.publicKey), isSigner: false, isWritable: true },
      { pubkey: admin.publicKey, isSigner: true, isWritable: false },
    ],
    data: (() => {
      const b = Buffer.alloc(9);
      b[0] = 7;
      b.writeBigUInt64LE(amount, 1);
      return b;
    })(),
  });
  const { sendAndConfirmTransaction, Transaction } = await import('@solana/web3.js');
  await sendAndConfirmTransaction(connection, new Transaction().add(SystemProgram.createAccount({ fromPubkey: admin.publicKey, newAccountPubkey: mint.publicKey, lamports: rent, space: 82, programId: TOKEN_PROGRAM }), init, ataCreateIdempotent(admin.publicKey, admin.publicKey, mint.publicKey), mintTo), [admin, mint], { commitment: 'confirmed' });
  return mint.publicKey;
}

// tsx through this node, with no shell in between
function runScript(script: string, scriptArgs: string[]): boolean {
  const r = spawnSync(process.execPath, ['--import', 'tsx', `scripts/${script}`, ...scriptArgs], { cwd: root, stdio: 'inherit' });
  return r.status === 0;
}

/** The deploy buffer's keypair lives in .keys/ (so the CLI prints no recovery phrase, and a failed deploy resumes on
 *  the same buffer). Only its public key is printed. */
function bufferKeyPath(): string {
  const p = resolve(KEYS_DIR, 'deploy-buffer.json');
  if (!existsSync(p)) writeFileSync(p, JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 });
  return p;
}

async function main(): Promise<void> {
  console.log(`Ballpark launch on ${cluster} (${url.replace(/api-key=[^&]+/, 'api-key=…')})${args.plan ? ', plan only: nothing will be sent' : ''}`);

  // ------------------------------------------------------------------ 1. preflight
  step(1, 'preflight');
  const soPath = resolve(root, 'target', 'deploy', 'ballpark.so');
  if (!existsSync(soPath)) stop(`${soPath} is missing: run the reproducible build first`);
  const so = readFileSync(soPath);
  const soSha = createHash('sha256').update(so).digest('hex');
  console.log(`program binary ${so.length} bytes, sha256 ${soSha.slice(0, 16)}… ${soSha === EXPECTED_SO_SHA256 ? '(the reviewed build)' : ''}`);
  if (soSha !== EXPECTED_SO_SHA256) stop('this is not the reviewed build (docs/SECURITY.md "How it was checked"); rebuild reproducibly');
  const programKeyPath = resolve(KEYS_DIR, 'ballpark-program.json');
  const programKey = readKeypair(programKeyPath);
  if (!programKey.publicKey.equals(BALLPARK_PROGRAM_ID)) stop(`the program key is ${programKey.publicKey.toBase58()}, expected ${BALLPARK_PROGRAM_ID.toBase58()}`);
  const adminPath = resolve(KEYS_DIR, 'deployer.json');
  const admin = readKeypair(adminPath);
  if (admin.publicKey.toBase58() !== DEPLOYER_PUBKEY) stop(`the deploy wallet is ${admin.publicKey.toBase58()}, expected ${DEPLOYER_PUBKEY}`);
  const keeper = readKeypair(resolve(KEYS_DIR, 'keeper.json'));
  console.log(`program ${BALLPARK_PROGRAM_ID.toBase58()} · deploy wallet ${admin.publicKey.toBase58()} · price signer ${keeper.publicKey.toBase58()}`);

  const programInfo = await connection.getAccountInfo(BALLPARK_PROGRAM_ID);
  let deployedSame = false;
  if (programInfo?.executable) {
    const programData = PublicKey.findProgramAddressSync([BALLPARK_PROGRAM_ID.toBuffer()], LOADER_UPGRADEABLE)[0];
    const pd = await connection.getAccountInfo(programData);
    deployedSame = !!pd && pd.data.length >= 45 + so.length && pd.data.subarray(45, 45 + so.length).equals(so);
    console.log(`program already deployed: ${deployedSame ? 'same binary' : 'a DIFFERENT binary (this script does not upgrade; stop and decide)'}`);
    if (!deployedSame) stop('the deployed program differs from the reviewed build');
  }
  const configInfo = await connection.getAccountInfo(configPda(BALLPARK_PROGRAM_ID));
  const config = configInfo ? decodeConfig(configInfo.data) : null;
  let usdcMint = config?.usdcMint ?? (cluster === 'mainnet' ? USDC_MAINNET : null);
  const pool = BigInt(Math.round(Number(args.pool) * 1e6));
  const events = args.events!.split(',').map((s) => s.trim()).filter(Boolean);
  // every requested event must be in the catalogue and still open long enough to trade; create-market.ts checks it again
  const catPath = resolve(root, 'data', 'catalogue.json');
  const cat = existsSync(catPath)
    ? (JSON.parse(readFileSync(catPath, 'utf8')) as { generatedAt: string | null; markets: { eventId: string; title: string; closeTs: number; closeTime: string; buckets: unknown[] }[] })
    : { generatedAt: null, markets: [] };
  const badEvents: string[] = [];
  for (const ev of events) {
    const def = cat.markets.find((m) => m.eventId === ev);
    if (!def) badEvents.push(`${ev} is not in data/catalogue.json (generated ${cat.generatedAt ?? 'never'}); run npm run discover`);
    else if (def.closeTs * 1000 - Date.now() < 30 * 60_000) badEvents.push(`${ev} closes ${def.closeTime}, less than 30 minutes away`);
    else console.log(`market ${ev}: ${def.title} · ${def.buckets.length} brackets · closes ${def.closeTime}`);
  }
  const vaultHas = config ? await tokenBalance(vaultPda(BALLPARK_PROGRAM_ID)) : 0n;
  const depositNeeded = pool > vaultHas ? pool - vaultHas : 0n;

  const lamports = await connection.getBalance(admin.publicKey);
  const rentProgramData = deployedSame ? 0 : await connection.getMinimumBalanceForRentExemption(45 + so.length);
  // A first deploy writes a buffer and then moves its deposit into the program, so the deposit is needed once. Replacing
  // a deployed program needs a second one for the buffer, which comes back when it is done.
  const upgrade = !deployedSame && !!(await connection.getAccountInfo(BALLPARK_PROGRAM_ID));
  const rentBuffer = upgrade ? await connection.getMinimumBalanceForRentExemption(37 + so.length) : 0;
  const rentProgram = deployedSame ? 0 : await connection.getMinimumBalanceForRentExemption(36);
  const perMarket = 0.03 * LAMPORTS_PER_SOL; // market account rent and the two creation transactions
  const seedSol = cluster === 'mainnet' && !args['skip-seed'] ? 0.2 * LAMPORTS_PER_SOL : 0;
  const needLamports = rentProgramData + rentBuffer + rentProgram + (deployedSame ? 0 : 0.05 * LAMPORTS_PER_SOL) + (config ? 0 : 0.01 * LAMPORTS_PER_SOL) + events.length * perMarket + seedSol;
  console.log(`SOL: has ${sol(lamports)}, needs about ${sol(needLamports)} (program ${sol(rentProgramData + rentProgram)}, ${rentBuffer ? `upgrade buffer ${sol(rentBuffer)} returned afterwards, ` : ''}${events.length} markets, Jupiter seeding ${sol(seedSol)})`);

  let walletUsdc = 0n;
  if (usdcMint) walletUsdc = await tokenBalance(associatedTokenAddress(admin.publicKey, usdcMint));
  const needUsdc = depositNeeded + (cluster === 'mainnet' && !args['skip-seed'] && events.length ? SEED_USDC : 0n);
  console.log(`USDC: wallet has ${usd(walletUsdc)}, vault has ${usd(vaultHas)}; pool target ${usd(pool)} needs a deposit of ${usd(depositNeeded)}${needUsdc > depositNeeded ? ` plus ${usd(needUsdc - depositNeeded)} for Jupiter seeding` : ''}`);

  const short: string[] = [];
  if (lamports < needLamports) short.push(`send ${sol(needLamports - lamports)} more to ${admin.publicKey.toBase58()}`);
  if (!args['test-usdc'] && walletUsdc < needUsdc) short.push(`send ${usd(needUsdc - walletUsdc)} more USDC to ${admin.publicKey.toBase58()}`);
  short.push(...badEvents);
  if (args.plan) {
    console.log(short.length ? `\nnot ready: ${short.join('; ')}` : '\nready: every step can run');
    return;
  }
  if (short.length) stop(short.join('; '));

  // ------------------------------------------------------------------ 2. deploy
  step(2, 'deploy the program');
  if (deployedSame) console.log('already deployed with this binary: skipped');
  else {
    const cli = solanaCli();
    const bufferPath = bufferKeyPath();
    console.log(`deploy buffer ${readKeypair(bufferPath).publicKey.toBase58()} (key in .keys/deploy-buffer.json)`);
    const r = spawnSync(cli, ['program', 'deploy', soPath, '--program-id', programKeyPath, '--buffer', bufferPath, '--keypair', adminPath, '--upgrade-authority', adminPath, '--url', url, '--use-rpc', '--max-sign-attempts', '60', '--with-compute-unit-price', cluster === 'mainnet' ? '100000' : '1'], { stdio: 'inherit' });
    if (r.status !== 0) stop('the program deploy failed; run this script again to resume on the same buffer (or close it: solana program close <buffer address> to get its SOL back)');
    const after = await connection.getAccountInfo(BALLPARK_PROGRAM_ID);
    if (!after?.executable) stop('the deploy command finished but the program account is not executable');
    console.log('deployed');
  }

  // ------------------------------------------------------------------ 3. init_config
  step(3, 'init_config');
  if (config) {
    console.log(`config exists: admin ${config.admin.toBase58()}, price signer ${config.priceSigner.toBase58()}, USDC mint ${config.usdcMint.toBase58()}, ${config.marketCount} markets`);
    if (!config.priceSigner.equals(keeper.publicKey)) stop('the config names a different price signer');
  } else {
    if (!usdcMint) {
      if (!args['test-usdc'] || cluster !== 'localnet') stop('no USDC mint for this cluster (on localnet pass --test-usdc)');
      usdcMint = await makeTestUsdc(admin, pool + SEED_USDC);
      console.log(`localnet test mint ${usdcMint.toBase58()} with ${usd(pool + SEED_USDC)} minted to the deploy wallet`);
    }
    const res = await sendIxs(connection, [initConfigIx({ admin: admin.publicKey, usdcMint, priceSigner: keeper.publicKey })], admin);
    if (!res.ok) stop(`init_config failed: ${res.error}`);
    console.log(`init_config ${res.signature}`);
  }

  // ------------------------------------------------------------------ 4. deposit
  step(4, `fund the pool to ${usd(pool)}`);
  const vaultNow = await tokenBalance(vaultPda(BALLPARK_PROGRAM_ID));
  if (vaultNow >= pool) console.log(`vault holds ${usd(vaultNow)}: nothing to deposit`);
  else {
    const res = await sendIxs(connection, [depositIx({ admin: admin.publicKey, adminUsdc: associatedTokenAddress(admin.publicKey, usdcMint!), amount: pool - vaultNow })], admin);
    if (!res.ok) stop(`deposit failed: ${res.error}`);
    console.log(`deposited ${usd(pool - vaultNow)}: ${res.signature}`);
  }

  // ------------------------------------------------------------------ 5. markets
  step(5, `markets: ${events.join(', ') || 'none requested'}`);
  const regPath = resolve(root, args.registry!);
  let failures = 0;
  for (const ev of events) {
    const reg = readRegistry(regPath);
    const have = reg.markets.find((m) => m.eventId === ev && m.cluster === cluster && m.programId === BALLPARK_PROGRAM_ID.toBase58() && m.status === 'created');
    if (have) console.log(`${ev}: already created as ${have.market}`);
    else if (!runScript('create-market.ts', ['--event', ev, '--cluster', cluster, '--rpc', url, '--cap', args.cap!, '--settle-days', args['settle-days']!, '--quote-age', args['quote-age']!, '--registry', args.registry!])) {
      failures++;
      console.log(`${ev}: creation FAILED; run again to resume`);
      continue;
    }
    if (cluster === 'mainnet' && !args['skip-seed'] && !runScript('seed-jupiter.ts', ['--event', ev, '--rpc', url])) {
      failures++;
      console.log(`${ev}: Jupiter seeding had failures; run seed-jupiter.ts again for this event`);
    }
  }

  // ------------------------------------------------------------------ 6. verify
  step(6, 'verify');
  const cfg = decodeConfig((await connection.getAccountInfo(configPda(BALLPARK_PROGRAM_ID)))!.data);
  console.log(`config: ${cfg.marketCount} markets, paused ${cfg.paused}, locked ${usd(cfg.locked)}, vault ${usd(await tokenBalance(vaultPda(BALLPARK_PROGRAM_ID)))}`);
  const mine = readRegistry(regPath).markets.filter((m) => m.cluster === cluster && m.programId === BALLPARK_PROGRAM_ID.toBase58() && m.status === 'created');
  for (const m of mine) {
    const ok = (await connection.getAccountInfo(new PublicKey(m.market)))?.owner.equals(BALLPARK_PROGRAM_ID);
    console.log(`${ok ? 'ok     ' : 'MISSING'} ${m.eventId} ${m.market}${typeof m.id === 'number' && marketPda(BigInt(m.id), BALLPARK_PROGRAM_ID).toBase58() !== m.market ? ' (id does not match the address!)' : ''}`);
    if (!ok) failures++;
  }
  if (failures) stop(`${failures} problem(s) above`);
  console.log('\nlaunch complete');
}

main().catch((e: unknown) => {
  console.error(e instanceof Stop ? `STOP: ${e.message}` : e);
  process.exitCode = 1;
});
