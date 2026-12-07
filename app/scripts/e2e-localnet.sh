#!/usr/bin/env bash
# Starts a local validator with the program and two real Jupiter MarketResult accounts cloned from mainnet, runs
# app/scripts/e2e-localnet.ts against it, and cleans up. Keys are throwaway and never printed.
#   bash app/scripts/e2e-localnet.sh      (from the repo root; needs node 24, the Solana CLI, target/deploy/ballpark.so)
set -uo pipefail
cd "$(dirname "$0")/../.."
W=$(mktemp -d); VPID=""
cleanup() { [ -n "$VPID" ] && { kill "$VPID" 2>/dev/null; wait "$VPID" 2>/dev/null; }; rm -rf "$W"; }
trap cleanup EXIT
PROGRAM_ID=$(node -e "console.log(JSON.parse(require('fs').readFileSync('packages/sdk/src/program/idl/ballpark.json','utf8')).address)")
solana-keygen new --no-bip39-passphrase --silent --force -o "$W/admin.json" >/dev/null
ADMIN=$(solana-keygen pubkey "$W/admin.json")
node --input-type=module -e "
import { writeFileSync } from 'node:fs';
import { JUP_NO_280_299, JUP_YES_240_259, loadMainnetAccount } from './tests/helpers/jupiter.ts';
for (const pk of [JUP_YES_240_259, JUP_NO_280_299]) {
  const a = await loadMainnetAccount(pk);
  const data = Buffer.from(a.data);
  let note = '';
  if (pk.equals(JUP_YES_240_259)) {
    // The program refuses a result created before the market (ResultPredatesMarket). On mainnet results are written
    // after the markets we create; this validator's clock starts today, so the YES result's created_at (August) is
    // moved to 5 minutes from now. Every other byte is as on mainnet.
    const at = 12 + data.readUInt32LE(8) + 10;
    const was = data.readBigInt64LE(at);
    data.writeBigInt64LE(BigInt(Math.floor(Date.now() / 1000) + 300), at);
    note = ' (created_at moved from ' + was + ' to ' + data.readBigInt64LE(at) + ' for the local clock)';
  }
  writeFileSync(process.argv[1] + '/' + pk.toBase58() + '.json', JSON.stringify({ pubkey: pk.toBase58(), account: { lamports: Number(a.lamports), data: [data.toString('base64'), 'base64'], owner: a.owner.toBase58(), executable: false, rentEpoch: 0, space: data.length } }));
  console.log('cloned', pk.toBase58(), 'owner', a.owner.toBase58(), 'from', a.source + note);
}
" "$W"
solana-test-validator --reset --quiet --ledger "$W/ledger" --mint "$ADMIN" \
  --upgradeable-program "$PROGRAM_ID" target/deploy/ballpark.so "$ADMIN" \
  --account GmM6ontD2wET7i5BehRbEHpDVoZBX7i78haN9nV84yt5 "$W/GmM6ontD2wET7i5BehRbEHpDVoZBX7i78haN9nV84yt5.json" \
  --account 2vJuEW8SH4wuo3PJAQtoUfQZcyL3XhmDMHXmbyPPoLfs "$W/2vJuEW8SH4wuo3PJAQtoUfQZcyL3XhmDMHXmbyPPoLfs.json" >"$W/v.log" 2>&1 &
VPID=$!
for _ in $(seq 1 90); do [ "$(solana -u localhost slot 2>/dev/null || echo 0)" -gt 2 ] && break; kill -0 "$VPID" 2>/dev/null || { tail -20 "$W/v.log"; exit 1; }; sleep 1; done
echo "validator $(solana -u localhost cluster-version); program $PROGRAM_ID"
node app/scripts/e2e-localnet.ts "$W/admin.json"
