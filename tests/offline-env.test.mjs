import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { offlineEnv } from '../scripts/run-offline-gate.mjs';

test('gate offline ignora configuração herdada e .env local', () => {
  const env = offlineEnv({ ...process.env, CORS_ORIGIN: '*', APP_TIMEZONE: 'Invalid/Timezone', VAPID_PRIVATE_KEY: 'não-usar', PUBLIC_BOOKING_LINKS: '{"real":"tenant"}' });
  assert.equal(env.CORS_ORIGIN, '');
  assert.equal(env.APP_TIMEZONE, 'America/Sao_Paulo');
  assert.equal(env.VAPID_PRIVATE_KEY, '');
  assert.equal(env.PUBLIC_BOOKING_LINKS, '');
  const cwd = mkdtempSync(join(tmpdir(), 'kortex-env-'));
  try {
    writeFileSync(join(cwd, '.env'), 'CORS_ORIGIN=*\nSUPABASE_URL=https://production.invalid\nLEGACY_TOKEN_AUTH_ENABLED=true\n');
    const config = fileURLToPath(new URL('../backend/src/config/env.js', import.meta.url));
    const result = spawnSync(process.execPath, ['-e', `const {env}=require(${JSON.stringify(config)});require('node:assert/strict').equal(env.SUPABASE_URL,'https://example.invalid');require('node:assert/strict').ok(!env.CORS_ORIGIN.includes('*'));require('node:assert/strict').equal(env.LEGACY_TOKEN_AUTH_ENABLED,undefined);`], { cwd, env, stdio: 'inherit' });
    assert.equal(result.status, 0);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});
