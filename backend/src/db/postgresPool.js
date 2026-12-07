const { Pool } = require('pg');
const { isIP } = require('node:net');

function opcoesPoolPostgres(databaseUrl) {
  let url;
  try {
    url = new URL(databaseUrl);
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error();
  } catch (_) {
    throw new Error('DATABASE_URL inválida.');
  }
  let host;
  try { host = decodeURIComponent(url.searchParams.getAll('host').at(-1) || url.hostname || process.env.PGHOST || 'localhost').replace(/^\[|\]$/g, '').toLowerCase(); }
  catch (_) { throw new Error('Host de DATABASE_URL inválido.'); }
  const local = host === 'localhost' || host === '::1' || (isIP(host) === 4 && host.startsWith('127.')) || host.startsWith('/');
  // pg-connection-string pode sobrescrever ssl a partir da URL, inclusive ler arquivos.
  for (const key of [...url.searchParams.keys()]) {
    if (/^ssl/i.test(key) || key === 'uselibpqcompat') url.searchParams.delete(key);
  }
  return {
    connectionString: url.toString(),
    ssl: local ? false : { rejectUnauthorized: false },
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
  };
}

function criarPoolPostgres(databaseUrl) {
  const pool = new Pool(opcoesPoolPostgres(databaseUrl));
  // O erro pode conter detalhes de conexão. O log público usa mensagem fixa.
  pool.on('error', () => console.error('[postgres] Conexão ociosa indisponível.'));
  return pool;
}

module.exports = { criarPoolPostgres, opcoesPoolPostgres };
