import test from 'node:test';
import assert from 'node:assert/strict';
import { integrationEnv } from '../scripts/run-integration-gate.mjs';

const local = { KORTEX_TEST_DB_DISPOSABLE: 'true', SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_SECRET_KEY: 'fake', API_ACCESS_TOKEN: 'fake' };
test('integração aceita apenas banco local descartável explicitamente indicado', () => {
  assert.equal(integrationEnv(local).NODE_ENV, 'test');
  assert.equal(integrationEnv(local).LEGACY_TOKEN_AUTH_ENABLED, 'true');
  for (const url of ['https://gsttjozcmdvgstcpadiq.supabase.co', 'http://127.0.0.1.evil.test', 'file:///tmp/db', 'http://user:pass@localhost:54321']) {
    assert.throws(() => integrationEnv({ ...local, SUPABASE_URL: url }), /local|URL/);
  }
  assert.throws(() => integrationEnv({ ...local, KORTEX_TEST_DB_DISPOSABLE: '' }), /descartável/);
  assert.throws(() => integrationEnv({ ...local, SUPABASE_SECRET_KEY: '' }), /credenciais/);
});
