#!/usr/bin/env bash
set -eu
if [[ $# != 1 || -z "${1-}" ]]; then
  echo 'Uso: test-ai.sh <test:alias-offline>' >&2
  exit 2
fi
target=$1
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
cd -- "$root"
if ! env -i PATH="$PATH" node - "$target" <<'CHECK'; then
const fs = require('node:fs');
const target = process.argv[2];
const { scripts = {} } = JSON.parse(fs.readFileSync('backend/package.json', 'utf8'));
const blocked = new Set(['test:gate', 'test:offline', 'test:tenant-boundary']);
const ok = /^test:[a-z0-9-]+$/.test(target)
  && Object.hasOwn(scripts, target)
  && !blocked.has(target)
  && !/^test:(?:e2e|sql)/.test(target)
  && !String(scripts[target]).includes('tenant-boundary');
if (!ok) {
  console.error(`Uso: test-ai.sh <test:alias-offline> (alias recusado: ${target})`);
  process.exit(2);
}
CHECK
  exit 2
fi
umask 077
log=$(mktemp /tmp/kortex-test-ai.XXXXXXXX)
status=0
env -i PATH="$PATH" node --input-type=module - "$target" >"$log" 2>&1 <<'JS' || status=$?
import { spawnSync } from 'node:child_process';
import { constants } from 'node:os';
import { resolve } from 'node:path';
import { offlineEnv } from './scripts/run-offline-gate.mjs';
const result = spawnSync('npm', ['--prefix', resolve('backend'), 'run', process.argv[2]], {
  env: offlineEnv({ PATH: process.env.PATH }),
  stdio: 'inherit'
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 128 + constants.signals[result.signal];
JS
if [[ $status == 0 ]]; then
  printf 'PASS (%s)\n' "$target"
else
  printf 'FAIL (%s)\nLog: %s\n' "$target" "$log" >&2
  awk 'NF && !/^npm (notice|error|ERR!)/ && !/^>/ {
    last[++n % 12]=$0
    if (/AssertionError|Error:|^not ok|✗|Expected|Actual|esperado|recebido/) {
      if (hits < 12) errors[++hits]=$0
    }
  } END {
    if (hits) for (i=1;i<=hits;i++) print errors[i]
    else for (i=(n>12?n-11:1);i<=n;i++) print last[i%12]
  }' "$log" >&2 || true
fi
exit "$status"
