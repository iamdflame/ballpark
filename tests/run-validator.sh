#!/usr/bin/env bash
# The integration suite against a real solana-test-validator (Linux, macOS or WSL; needs the
# Solana CLI and node >= 24 on PATH, `anchor build` done and `npm ci` run):
#
#   tests/run-validator.sh
#
# 1. A throwaway admin keypair is made in a temp dir (never printed; only its public key is).
# 2. The validator starts with target/deploy/ballpark.so at the program id, upgradeable, with that
#    admin as upgrade authority, and three Jupiter-owned result accounts:
#    - the real NO (2vJuEW8...), exactly as on mainnet (fetched with getAccountInfo, or the
#      snapshot in tests/fixtures/jupiter/);
#    - the real YES (GmM6ont...) with only created_at moved 2 days past now: the program refuses
#      a result written before the market, and the suite's markets are created today, after
#      Jupiter wrote it in August (owner, address, market id, outcome and settlement time stay
#      mainnet's; the suite checks that only created_at differs);
#    - a crafted final YES written 30 days ago at the "500+" bucket's address, which the suite
#      must see refused as older than its market (ResultPredatesMarket).
# 3. The same .so is then deployed again with `solana program deploy` (an upgrade signed by the
#    upgrade authority), so the binary also passes the loader's deploy-time verification.
# 4. The suite runs with BALLPARK_RUNTIME=validator. Tests that need a settable clock or crafted
#    Jupiter accounts are skipped here (they run on LiteSVM).
# Nothing leaves localhost except read-only mainnet getAccountInfo calls.
set -euo pipefail
cd "$(dirname "$0")/.."

PROGRAM_SO=target/deploy/ballpark.so
[ -f "$PROGRAM_SO" ] || { echo "missing $PROGRAM_SO: run anchor build first" >&2; exit 1; }
PROGRAM_ID=$(node -e "console.log(JSON.parse(require('fs').readFileSync('packages/sdk/src/program/idl/ballpark.json','utf8')).address)")
RPC_PORT=${RPC_PORT:-8899}
URL="http://127.0.0.1:$RPC_PORT"

WORK=$(mktemp -d)
VPID=""
cleanup() {
  if [ -n "$VPID" ]; then kill "$VPID" 2>/dev/null || true; wait "$VPID" 2>/dev/null || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT

solana-keygen new --no-bip39-passphrase --silent --force -o "$WORK/admin.json" >/dev/null
ADMIN=$(solana-keygen pubkey "$WORK/admin.json")
echo "program $PROGRAM_ID ($(wc -c <"$PROGRAM_SO") bytes); throwaway admin / upgrade authority $ADMIN"

# The Jupiter accounts as solana-test-validator --account files (one argument per line in account-args).
node --input-type=module -e "
import { writeFileSync } from 'node:fs';
import { JUP_NO_280_299, JUP_YES_240_259, loadMainnetAccount, resultCreatedAt, staleYesFor500Plus, withCreatedAt } from './tests/helpers/jupiter.ts';
const dir = process.argv[1];
const now = BigInt(Math.floor(Date.now() / 1000));
const args = [];
function write(pk, a, note) {
  const account = { lamports: Number(a.lamports), data: [Buffer.from(a.data).toString('base64'), 'base64'], owner: a.owner.toBase58(), executable: false, rentEpoch: 0, space: a.data.length };
  const file = dir + '/' + pk.toBase58() + '.json';
  writeFileSync(file, JSON.stringify({ pubkey: pk.toBase58(), account }));
  args.push('--account', pk.toBase58(), file);
  console.log('jupiter account', pk.toBase58(), 'owner', account.owner, account.space, 'bytes,', note, 'created_at', resultCreatedAt(a.data));
}
const yes = await loadMainnetAccount(JUP_YES_240_259);
write(JUP_YES_240_259, { ...yes, data: withCreatedAt(yes.data, now + 2n * 86_400n) }, 'real YES from ' + yes.source + ' with created_at moved from ' + resultCreatedAt(yes.data) + ' to');
const no = await loadMainnetAccount(JUP_NO_280_299);
write(JUP_NO_280_299, no, 'real NO from ' + no.source + ', exact,');
const stale = staleYesFor500Plus(now);
write(stale.address, stale.account, 'crafted stale YES at 500+,');
writeFileSync(dir + '/account-args', args.join('\n') + '\n');
" "$WORK"
mapfile -t ACCOUNT_ARGS <"$WORK/account-args"

solana-test-validator --reset --quiet --ledger "$WORK/ledger" --rpc-port "$RPC_PORT" \
  --mint "$ADMIN" \
  --upgradeable-program "$PROGRAM_ID" "$PROGRAM_SO" "$ADMIN" \
  "${ACCOUNT_ARGS[@]}" \
  >"$WORK/validator.log" 2>&1 &
VPID=$!

for _ in $(seq 1 90); do
  if solana -u "$URL" cluster-version >/dev/null 2>&1 && [ "$(solana -u "$URL" slot 2>/dev/null || echo 0)" -gt 2 ]; then break; fi
  kill -0 "$VPID" 2>/dev/null || { echo "validator exited:" >&2; tail -30 "$WORK/validator.log" >&2; exit 1; }
  sleep 1
done
echo "validator $(solana -u "$URL" cluster-version) at $URL"

# An explicit buffer keypair: without one the CLI makes an ephemeral one and prints its seed phrase.
solana-keygen new --no-bip39-passphrase --silent --force -o "$WORK/buffer.json" >/dev/null
solana program deploy -u "$URL" --keypair "$WORK/admin.json" --upgrade-authority "$WORK/admin.json" \
  --buffer "$WORK/buffer.json" --program-id "$PROGRAM_ID" "$PROGRAM_SO"
solana program show -u "$URL" --keypair "$WORK/admin.json" "$PROGRAM_ID"
sleep 2 # a just-deployed program becomes callable from the next slot

BALLPARK_RUNTIME=validator BALLPARK_ADMIN_KEYPAIR="$WORK/admin.json" BALLPARK_RPC_URL="$URL" \
  node --test tests/ballpark.test.ts
