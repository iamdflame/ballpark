// The protocol under test (config, vault, USDC-like mint, price signer) and the checks every test
// step runs: after EVERY transaction, success or failure, the solvency invariant is asserted for
// every market (max(max liab, cost_basis_open) <= cap + net_premium), the vault must hold at least
// config.locked, and config.locked must equal the sum of what each market requires.
// The price signer co-signs every transaction that names it as a signer, as the price service
// does once it has re-checked the price (tests that leave the co-signature off say so).
import assert from 'node:assert/strict';
import { Keypair, type PublicKey, type TransactionInstruction } from '@solana/web3.js';
import * as bp from '../../packages/sdk/src/program/index.ts';
import { JUP_NO_280_299, JUP_YES_240_259, loadMainnetAccount, resultCreatedAt, sameExceptCreatedAt, syntheticMarketIdHash, withCreatedAt, type LoadedAccount } from './jupiter.ts';
import { quoteIx } from './quote.ts';
import type { Runtime, SendResult } from './runtime.ts';
import { createMint, fundUsdc, tokenBalance } from './token.ts';

export const USDC = (dollars: number) => BigInt(Math.round(dollars * 1_000_000));
export const SHARES = USDC; // 1_000_000 shares pay $1

export interface Trader {
  kp: Keypair;
  usdc: PublicKey;
}

export class TestEnv {
  readonly rt: Runtime;
  readonly admin: Keypair;
  readonly priceSigner = Keypair.generate();
  readonly mint = Keypair.generate();
  adminUsdc!: PublicKey;
  /** Number of times the full invariant check ran. */
  checks = 0;
  /** Highest compute units seen per instruction kind. */
  readonly cu = new Map<string, bigint>();
  readonly jupiter: LoadedAccount[] = [];
  /** Markets closed with close_market: their accounts are gone and they hold nothing. */
  readonly closed = new Set<string>();

  constructor(rt: Runtime) {
    this.rt = rt;
    this.admin = rt.admin;
  }

  /** Sends (adding the price signer's co-signature when an instruction asks for it), then asserts every invariant. */
  async send(label: string, ixs: TransactionInstruction[], signers: Keypair[]): Promise<SendResult> {
    const ps = this.priceSigner.publicKey;
    const cosign = !signers.some((s) => s.publicKey.equals(ps)) && ixs.some((ix) => ix.keys.some((k) => k.isSigner && k.pubkey.equals(ps)));
    const res = await this.rt.send(ixs, cosign ? [...signers, this.priceSigner] : signers);
    if (res.ok && res.computeUnits !== undefined) {
      const kind = label.split(':')[0];
      const prev = this.cu.get(kind) ?? 0n;
      if (res.computeUnits > prev) this.cu.set(kind, res.computeUnits);
    }
    await this.check(label);
    return res;
  }

  async ok(label: string, ixs: TransactionInstruction[], signers: Keypair[]): Promise<SendResult> {
    const res = await this.send(label, ixs, signers);
    assert.ok(res.ok, `${label}: expected success, got ${res.error?.name}\n${res.logs.join('\n')}`);
    return res;
  }

  /**
   * Expects the named refusal, and that no USDC moved: every token account in `watch` (plus the
   * vault) holds the same balance afterwards.
   */
  async refused(label: string, expected: string, ixs: TransactionInstruction[], signers: Keypair[], watch: PublicKey[] = []): Promise<SendResult> {
    const accounts = [bp.vaultPda(), ...watch];
    const before = await Promise.all(accounts.map((a) => tokenBalance(this.rt, a)));
    const res = await this.send(label, ixs, signers);
    assert.equal(res.ok, false, `${label}: expected ${expected}, but the transaction succeeded`);
    assert.equal(res.error?.name, expected, `${label}: expected ${expected}, got ${res.error?.name}\n${res.logs.join('\n')}`);
    const after = await Promise.all(accounts.map((a) => tokenBalance(this.rt, a)));
    assert.deepEqual(after, before, `${label}: USDC moved on a refused transaction`);
    return res;
  }

  async config(): Promise<bp.ConfigAccount> {
    const a = await this.rt.getAccount(bp.configPda());
    assert.ok(a, 'config account missing');
    return bp.decodeConfig(a.data);
  }

  async market(pk: PublicKey): Promise<bp.MarketAccount> {
    const a = await this.rt.getAccount(pk);
    assert.ok(a, `market ${pk.toBase58()} missing`);
    return bp.decodeMarket(a.data);
  }

  async position(market: PublicKey, owner: PublicKey, lo: number, hi: number): Promise<bp.PositionAccount | null> {
    const a = await this.rt.getAccount(bp.positionPda(market, owner, lo, hi));
    return a ? bp.decodePosition(a.data) : null;
  }

  async usdc(account: PublicKey): Promise<bigint> {
    return tokenBalance(this.rt, account);
  }

  /** The invariants, over every market the config has ever created. */
  async check(label: string): Promise<void> {
    const cfgAcc = await this.rt.getAccount(bp.configPda());
    if (!cfgAcc) return; // before init_config there is nothing to hold
    const config = bp.decodeConfig(cfgAcc.data);
    const vault = await tokenBalance(this.rt, bp.vaultPda());
    let required = 0n;
    for (let id = 0n; id < config.marketCount; id++) {
      const pda = bp.marketPda(id);
      if (this.closed.has(pda.toBase58())) {
        assert.equal(await this.rt.getAccount(pda), null, `[${label}] closed market ${id} still exists`);
        continue;
      }
      const m = await this.market(pda);
      const s = bp.marketSolvency(m);
      assert.ok(s.ok, `[${label}] market ${id} breaks the invariant: max(max liab ${s.maxLiab}, cost_basis_open ${m.costBasisOpen}) = ${s.worstCase} > cap + net_premium = ${s.backing}`);
      if (m.status !== bp.STATUS_OPEN) assert.ok(m.owed <= s.backing, `[${label}] market ${id} owes ${m.owed} > backing ${s.backing}`);
      required += s.lockedContribution;
    }
    assert.ok(vault >= config.locked, `[${label}] vault ${vault} < locked ${config.locked}`);
    assert.equal(config.locked, required, `[${label}] config.locked ${config.locked} != sum of market requirements ${required}`);
    this.checks++;
  }

  async newTrader(dollars: number): Promise<Trader> {
    const kp = Keypair.generate();
    await this.rt.fund(kp.publicKey, 1);
    const usdc = await fundUsdc(this.rt, this.mint.publicKey, this.admin, kp.publicKey, USDC(dollars));
    return { kp, usdc };
  }

  /** A quote signed by the configured price signer, timestamped now + dt seconds on the cluster clock. */
  async quote(market: PublicKey, probs: readonly number[], dt = 0n, signer: Keypair = this.priceSigner): Promise<TransactionInstruction> {
    return quoteIx(signer, market, (await this.rt.now()) + dt, probs);
  }

  /** Creates a market (create_market, then add_buckets as needed) and returns its address. */
  async createMarket(def: bp.MarketDefinition): Promise<PublicKey> {
    const { marketCount } = await this.config();
    const txs = bp.createMarketTransactions({ admin: this.admin.publicKey, marketId: marketCount, def });
    for (const [i, ixs] of txs.entries()) await this.ok(i === 0 ? 'create_market' : 'add_buckets', ixs, [this.admin]);
    const pk = bp.marketPda(marketCount);
    const m = await this.market(pk);
    assert.equal(m.numBuckets, def.lower.length);
    assert.ok(bp.isMarketComplete(m), 'market buckets incomplete after creation');
    return pk;
  }

  /** A market whose result accounts are Jupiter PDAs of synthetic ids (tests craft accounts there). */
  async syntheticMarket(tag: string, n: number, closeIn: bigint, extra: Partial<bp.MarketDefinition> = {}): Promise<{ market: PublicKey; hashes: string[] }> {
    const hashes = Array.from({ length: n }, (_, i) => syntheticMarketIdHash(`${tag}:${i}`));
    const market = await this.createMarket({
      title: `Test ${tag}`,
      unit: 'units',
      sourceEvent: `TEST-${tag}`,
      decimals: 0,
      lower: Array.from({ length: n }, (_, i) => i * 10),
      resultAccounts: hashes.map((h) => bp.jupiterResultPda(h)),
      cap: USDC(200),
      closeTs: (await this.rt.now()) + closeIn,
      ...extra,
    });
    return { market, hashes };
  }

  /** init_config (after an outsider's refused attempt), a USDC-like mint, and the pool deposit. */
  async setup(poolDollars: number): Promise<void> {
    await createMint(this.rt, this.admin, this.mint, 6, this.admin.publicKey);
    this.adminUsdc = await fundUsdc(this.rt, this.mint.publicKey, this.admin, this.admin.publicKey, USDC(1_000_000));

    // Nobody but the program's upgrade authority can initialise (and so become admin).
    const outsider = Keypair.generate();
    await this.rt.fund(outsider.publicKey, 1);
    const intrusion = await this.send(
      'init_config by a key that is not the upgrade authority',
      [bp.initConfigIx({ admin: outsider.publicKey, usdcMint: this.mint.publicKey, priceSigner: outsider.publicKey })],
      [outsider],
    );
    assert.equal(intrusion.error?.name, 'Unauthorized', intrusion.logs.join('\n'));
    assert.equal(await this.rt.getAccount(bp.configPda()), null);

    await this.ok('init_config', [bp.initConfigIx({ admin: this.admin.publicKey, usdcMint: this.mint.publicKey, priceSigner: this.priceSigner.publicKey })], [this.admin]);
    const cfg = await this.config();
    assert.ok(cfg.admin.equals(this.admin.publicKey));
    assert.ok(cfg.priceSigner.equals(this.priceSigner.publicKey));
    assert.ok(cfg.vault.equals(bp.vaultPda()));
    await this.ok('deposit', [bp.depositIx({ admin: this.admin.publicKey, adminUsdc: this.adminUsdc, amount: USDC(poolDollars) })], [this.admin]);
    assert.equal(await this.usdc(bp.vaultPda()), USDC(poolDollars));

    // The two real Jupiter results, fetched from mainnet and set with their real owner. LiteSVM holds their exact
    // bytes. The validator (tests/run-validator.sh) holds the YES with only created_at moved forward, because a
    // market created today cannot settle from a result written in August; the NO is exact on both.
    for (const pk of [JUP_YES_240_259, JUP_NO_280_299]) {
      const acc = await loadMainnetAccount(pk);
      assert.ok(acc.owner.equals(bp.JUPITER_PREDICTION_PROGRAM_ID), `${pk.toBase58()} is not owned by Jupiter`);
      if (this.rt.setAccount) this.rt.setAccount(pk, acc);
      const live = await this.rt.getAccount(pk);
      assert.ok(live && live.owner.equals(bp.JUPITER_PREDICTION_PROGRAM_ID), `${pk.toBase58()} is not loaded in the runtime with Jupiter's owner`);
      if (this.rt.kind === 'validator' && pk.equals(JUP_YES_240_259)) {
        assert.ok(sameExceptCreatedAt(live.data, acc.data), `${pk.toBase58()} in the validator differs from mainnet in more than created_at`);
        assert.ok(resultCreatedAt(live.data) > (await this.rt.now()), `${pk.toBase58()} in the validator is not re-timed past now`);
      } else {
        assert.deepEqual(Buffer.from(live.data), Buffer.from(acc.data), `${pk.toBase58()} in the runtime differs from mainnet`);
      }
      this.jupiter.push(acc);
    }
  }

  /**
   * Makes the real YES account usable by a market created at `notBefore`: on LiteSVM, replaces it with a copy whose
   * created_at is exactly `notBefore` (everything else mainnet's); the validator already holds a copy created later.
   */
  async retimeRealYes(notBefore: bigint): Promise<void> {
    const real = this.jupiter.find((j) => j.address.equals(JUP_YES_240_259));
    assert.ok(real, 'real YES account not loaded');
    if (this.rt.setAccount) this.rt.setAccount(JUP_YES_240_259, { ...real, data: withCreatedAt(real.data, notBefore) });
    const live = await this.rt.getAccount(JUP_YES_240_259);
    assert.ok(live && sameExceptCreatedAt(live.data, real.data), 'the YES copy differs from mainnet in more than created_at');
    assert.ok(resultCreatedAt(live.data) >= notBefore, `the YES copy was created ${resultCreatedAt(live.data)}, before ${notBefore}`);
  }

  /** LiteSVM only: puts the real YES account's exact mainnet bytes back. */
  restoreRealYes(): void {
    const real = this.jupiter.find((j) => j.address.equals(JUP_YES_240_259));
    assert.ok(real && this.rt.setAccount);
    this.rt.setAccount(JUP_YES_240_259, real);
  }
}
