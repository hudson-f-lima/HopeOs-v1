import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function integrationEnv(input) {
  if (input.KORTEX_TEST_DB_DISPOSABLE !== 'true') throw new Error('Confirme banco descartável com KORTEX_TEST_DB_DISPOSABLE=true. Este gate escreve dados.');
  let url;
  try { url = new URL(input.SUPABASE_URL); } catch { throw new Error('URL de Supabase local obrigatória.'); }
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password) {
    throw new Error('Integração permitida somente em Supabase local descartável. Produção é recusada.');
  }
  if (!(input.SUPABASE_SECRET_KEY || input.SUPABASE_SERVICE_ROLE_KEY) || !input.API_ACCESS_TOKEN) throw new Error('Configure credenciais do ambiente local descartável.');
  return { ...input, NODE_ENV: 'test', LEGACY_TOKEN_AUTH_ENABLED: 'true' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['--prefix', 'backend', 'run', 'test:tenant-boundary'], {
      cwd: fileURLToPath(new URL('../', import.meta.url)), env: integrationEnv(process.env), stdio: 'inherit'
    });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
