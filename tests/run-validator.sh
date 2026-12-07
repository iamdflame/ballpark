#!/usr/bin/env bash
# The integration suite against a real solana-test-validator (Linux, macOS or WSL; needs the
# Solana CLI and node >= 24 on PATH, `anchor build` done and `npm ci` run):
#
#   tests/run-validator.sh
#
# 1. A throwaway admin keypair is made in a temp dir (never printed; only its public key is).
# 2. The validator starts with target/deploy/ballpark.so at the program id, upgradeable, with that
#    admin as upgrade authority, and the two real Jupiter result accounts (fetched from mainnet
#    with getAccountInfo, or the snapshot in tests/fixtures/jupiter/) with their real owner.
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

# The Jupiter accounts as solana-test-validator --account files, owner and data exactly as on mainnet.
node --input-type=module -e "
import { writeFileSync } from 'node:fs';
import { JUP_NO_280_299, JUP_YES_240_259, loadMainnetAccount } from './tests/helpers/jupiter.ts';
for (const pk of [JUP_YES_240_259, JUP_NO_280_299]) {
  const a = await loadMainnetAccount(pk);
  const account = { lamports: Number(a.lamports), data: [Buffer.from(a.data).toString('base64'), 'base64'], owner: a.owner.toBase58(), executable: false, rentEpoch: 0, space: a.data.length };
  writeFileSync(process.argv[1] + '/' + pk.toBase58() + '.json', JSON.stringify({ pubkey: pk.toBase58(), account }));
  console.log('jupiter account', pk.toBase58(), 'owner', account.owner, account.space, 'bytes, from', a.source);
}
" "$WORK"

solana-test-validator --reset --quiet --ledger "$WORK/ledger" --rpc-port "$RPC_PORT" \
  --mint "$ADMIN" \
  --upgradeable-program "$PROGRAM_ID" "$PROGRAM_SO" "$ADMIN" \
  --account GmM6ontD2wET7i5BehRbEHpDVoZBX7i78haN9nV84yt5 "$WORK/GmM6ontD2wET7i5BehRbEHpDVoZBX7i78haN9nV84yt5.json" \
  --account 2vJuEW8SH4wuo3PJAQtoUfQZcyL3XhmDMHXmbyPPoLfs "$WORK/2vJuEW8SH4wuo3PJAQtoUfQZcyL3XhmDMHXmbyPPoLfs.json" \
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
