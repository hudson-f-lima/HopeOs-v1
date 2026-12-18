import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { offlineEnv } from './run-offline-gate.mjs';

export const postgresIntegrationTests = Object.freeze(['onda05-boot-postgres-integration.test.js', 'pr6-lotes-unidade-postgres-integration.test.js']);

export function postgresIntegrationEnv(input) {
  if (input.KORTEX_TEST_DB_DISPOSABLE !== 'true') {
    throw new Error('Confirme PostgreSQL descartável com KORTEX_TEST_DB_DISPOSABLE=true. Este gate escreve dados.');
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = spawnSync(process.execPath, ['--test', ...postgresIntegrationTests.map(file => 'backend/tests/' + file)], {
      cwd: fileURLToPath(new URL('../', import.meta.url)),
      env: postgresIntegrationEnv(process.env), stdio: 'inherit'
    });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
