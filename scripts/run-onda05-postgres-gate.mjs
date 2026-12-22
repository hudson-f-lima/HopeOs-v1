import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { offlineEnv } from './run-offline-gate.mjs';

export const postgresIntegrationTests = Object.freeze(['onda05-boot-postgres-integration.test.js', 'pr6-lotes-unidade-postgres-integration.test.js', 'pr4b-checkout-046-postgres-integration.test.js']);

export function postgresIntegrationEnv(input) {
  if (!['1', 'true'].includes(input.KORTEX_TEST_DB_DISPOSABLE)) {
    throw new Error('Confirme PostgreSQL descartável com KORTEX_TEST_DB_DISPOSABLE=1. Este gate escreve dados.');
  }
  let url;
  try { url = new URL(input.KORTEX_TEST_DATABASE_URL); }
  catch { throw new Error('Configure KORTEX_TEST_DATABASE_URL para PostgreSQL local descartável.'); }
  const localHosts = ['127.0.0.1', 'localhost', '[::1]'];
  const overrides = ['host', 'hostaddr', 'service', 'servicefile'];
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !localHosts.includes(url.hostname)
      || !url.pathname || url.pathname === '/' || overrides.some(name => url.searchParams.has(name))) {
    throw new Error('Integração PostgreSQL permitida somente em banco loopback descartável, sem override de destino.');
  }
  return { ...offlineEnv(input), NODE_ENV: 'test', DATABASE_URL: input.KORTEX_TEST_DATABASE_URL };
}

export async function assertPostgres17(pool) {
  let rows;
  try {
    ({ rows } = await pool.query("select current_setting('server_version_num')::int as version"));
  } catch {
    throw new Error('Não foi possível confirmar a versão do PostgreSQL local em KORTEX_TEST_DATABASE_URL.');
  }
  if (Math.floor(rows[0]?.version / 10000) !== 17) {
    throw new Error('O gate de integração exige PostgreSQL 17.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const env = postgresIntegrationEnv(process.env);
    const require = createRequire(new URL('../backend/package.json', import.meta.url));
    const { Pool } = require('pg');
    const pool = new Pool({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 5000, query_timeout: 5000 });
    try {
      await assertPostgres17(pool);
    } finally {
      await pool.end();
    }
    const result = spawnSync(process.execPath, ['--test', ...postgresIntegrationTests.map(file => 'backend/tests/' + file)], {
      cwd: fileURLToPath(new URL('../', import.meta.url)),
      env, stdio: 'inherit'
    });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
