const { Pool } = require('pg');
const { isIP } = require('node:net');
const { env } = require('../config/env');

// P2a: limites do Postgres. Valor inválido (vazio, zero, negativo, fração, texto) usa o padrão.
const PADROES = Object.freeze({ statementMs: 10000, lockMs: 3000, connectionMs: 5000 });
const inteiroPositivo = (valor, padrao) => {
  const n = Number(valor);
  return Number.isSafeInteger(n) && n > 0 ? n : padrao;
};
function timeoutsPostgres(fonte = env) {
  return {
    statementMs: inteiroPositivo(fonte.PG_STATEMENT_TIMEOUT_MS, PADROES.statementMs),
    lockMs: inteiroPositivo(fonte.PG_LOCK_TIMEOUT_MS, PADROES.lockMs),
    connectionMs: inteiroPositivo(fonte.PG_CONNECTION_TIMEOUT_MS, PADROES.connectionMs)
  };
}
// Dentro de uma transação: SET LOCAL vale só até o COMMIT/ROLLBACK, por isso funciona no Transaction
// Pooler do Supabase (porta 6543), que troca de conexão entre transações. Os valores já são inteiros
// validados (sem texto livre na SQL).
function sqlLimitesDaTransacao(t = timeoutsPostgres()) {
  return `set local statement_timeout = ${t.statementMs}; set local lock_timeout = ${t.lockMs}`;
}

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
    connectionTimeoutMillis: timeoutsPostgres().connectionMs,
    // Limite do lado do cliente, acima do statement_timeout: o servidor cancela primeiro; este só evita
    // esperar para sempre por uma conexão que caiu (não cancela a consulta no servidor).
    query_timeout: timeoutsPostgres().statementMs + 5000
  };
}

function criarPoolPostgres(databaseUrl) {
  const pool = new Pool(opcoesPoolPostgres(databaseUrl));
  // O erro pode conter detalhes de conexão. O log público usa mensagem fixa.
  pool.on('error', () => console.error('[postgres] Conexão ociosa indisponível.'));
  return pool;
}

module.exports = { criarPoolPostgres, opcoesPoolPostgres, timeoutsPostgres, sqlLimitesDaTransacao, PADROES_TIMEOUT_PG: PADROES };
