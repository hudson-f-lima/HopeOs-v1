// Gate P2a — hardening de backend sem migration: cliente Supabase de dados em cache por configuração
// (SHA-256, sem chave em texto), limites do Postgres por transação (SET LOCAL, compatível com o
// Transaction Pooler), guarda de res.headersSent nos tratadores de erro e health sem count exato.
// Offline: Postgres e Supabase simulados. Controles negativos no fim de cada bloco.
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'p2a-chave-de-teste';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { env } = require('../src/config/env');
const { getSupabase, __resetSupabaseClientCacheForTests, __chavesDoCacheParaTestes } = require('../src/db/supabaseClient');
const { timeoutsPostgres, sqlLimitesDaTransacao, opcoesPoolPostgres } = require('../src/db/postgresPool');
const { PostgresFlowStore } = require('../src/repositories/FlowStore');
const SaudeBanco = require('../src/services/SaudeBanco');
const { app } = require('../src/app');

const ler = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('S01 cliente Supabase: mesma configuração devolve a mesma instância; outra configuração, outra', () => {
  __resetSupabaseClientCacheForTests();
  const orig = { url: env.SUPABASE_URL, key: env.SUPABASE_SECRET_KEY };
  try {
    const a = getSupabase();
    assert.equal(getSupabase(), a, 'mesma config → mesma instância');
    env.SUPABASE_SECRET_KEY = 'outra-chave-de-teste';
    const b = getSupabase();
    assert.notEqual(b, a, 'outra chave → outra instância');
    env.SUPABASE_URL = 'https://outro.example.invalid';
    assert.notEqual(getSupabase(), b, 'outra URL → outra instância');
    const chaves = __chavesDoCacheParaTestes();
    assert.equal(chaves.length, 3);
    assert.ok(chaves.every(k => /^[0-9a-f]{64}$/.test(k)), 'chave do cache é SHA-256');
    assert.ok(chaves.every(k => !k.includes('chave-de-teste') && !k.includes('example')), 'nem chave nem URL em texto');
  } finally {
    env.SUPABASE_URL = orig.url; env.SUPABASE_SECRET_KEY = orig.key;
    __resetSupabaseClientCacheForTests();
  }
});

test('S02 clientes de login seguem efêmeros (signIn/refresh guardam sessão): sem cache em auth/provider.js', () => {
  const provider = ler('src/auth/provider.js');
  assert.match(provider, /function supabaseAuthClient\(\) \{[\s\S]*?return createClient\(/);
  assert.doesNotMatch(provider, /getSupabase|new Map\(|cache/i, 'provider não reaproveita cliente entre pedidos');
  const semComentarios = ler('src/db/supabaseClient.js').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(semComentarios, /signIn|setSession|refreshSession|verifyOtp/, 'o cliente em cache não faz login');
});

test('T01 limites do Postgres: padrões, env válido e env inválido volta ao padrão', () => {
  assert.deepEqual(timeoutsPostgres({}), { statementMs: 10000, lockMs: 3000, connectionMs: 5000 });
  assert.deepEqual(timeoutsPostgres({ PG_STATEMENT_TIMEOUT_MS: '8000', PG_LOCK_TIMEOUT_MS: '1500', PG_CONNECTION_TIMEOUT_MS: '2500' }), { statementMs: 8000, lockMs: 1500, connectionMs: 2500 });
  for (const ruim of ['', '0', '-5', '1.5', 'abc', '1; drop table x', '9007199254740993']) {
    assert.deepEqual(timeoutsPostgres({ PG_STATEMENT_TIMEOUT_MS: ruim, PG_LOCK_TIMEOUT_MS: ruim, PG_CONNECTION_TIMEOUT_MS: ruim }), { statementMs: 10000, lockMs: 3000, connectionMs: 5000 }, `valor ${ruim}`);
  }
  assert.equal(sqlLimitesDaTransacao({ statementMs: 10000, lockMs: 3000 }), 'set local statement_timeout = 10000; set local lock_timeout = 3000');
  const opcoes = opcoesPoolPostgres('postgres://u@db.example.invalid:6543/postgres');
  assert.equal(opcoes.connectionTimeoutMillis, 5000);
  assert.ok(opcoes.query_timeout > 10000, 'limite do cliente acima do statement_timeout');
});

function poolFalso({ falharEm } = {}) {
  const log = { sql: [], liberado: [] };
  const client = {
    async query(sql) {
      log.sql.push(String(sql).trim());
      if (falharEm && falharEm.test(String(sql))) { const e = new Error('canceling statement due to lock timeout'); e.code = '55P03'; throw e; }
      return { rows: [] };
    },
    release(err) { log.liberado.push(err === undefined ? 'ok' : 'descartada'); }
  };
  return { pool: { connect: async () => client }, log };
}

test('T02 transaction(): SET LOCAL logo após BEGIN; erro de lock faz ROLLBACK e devolve a conexão', async () => {
  const ok = poolFalso();
  await new PostgresFlowStore(ok.pool).transaction(async () => 'feito');
  assert.deepEqual(ok.log.sql.slice(0, 2), ['begin', 'set local statement_timeout = 10000; set local lock_timeout = 3000']);
  assert.equal(ok.log.sql.at(-1), 'commit');
  const lock = poolFalso({ falharEm: /for update/i });
  await assert.rejects(new PostgresFlowStore(lock.pool).transaction(tx => tx.client ? tx.client.query('select 1 for update') : Promise.reject(Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' }))), /lock timeout/);
  assert.equal(lock.log.sql.at(-1), 'rollback', 'rollback depois do erro');
  assert.deepEqual(lock.log.liberado, ['ok'], 'conexão devolvida ao pool (rollback deu certo)');
});

test('T03 readOnly(): também com SET LOCAL depois do START TRANSACTION', async () => {
  const r = poolFalso();
  await new PostgresFlowStore(r.pool).readOnly(async () => null);
  assert.match(r.log.sql[0], /^start transaction isolation level repeatable read, read only$/);
  assert.equal(r.log.sql[1], 'set local statement_timeout = 10000; set local lock_timeout = 3000');
});

test('T04 controle negativo: sem o SET LOCAL a checagem reprova', () => {
  const semLimite = ['begin', 'select 1', 'commit'];
  assert.notDeepEqual(semLimite.slice(0, 2), ['begin', sqlLimitesDaTransacao()]);
  assert.match(ler('src/repositories/FlowStore.js'), /await client\.query\('begin'\);\n\s+await client\.query\(sqlLimitesDaTransacao\(\)\)/);
});

function respostaFalsa({ headersSent }) {
  const chamadas = [];
  return { res: { headersSent, status(c) { chamadas.push(['status', c]); return this; }, json(b) { chamadas.push(['json', b]); return this; } }, chamadas };
}
const tratadores = () => app._router.stack.filter(l => l.handle && l.handle.length === 4).map(l => l.handle);

test('H01 tratador global com headersSent delega a next(err) sem reescrever status/corpo', () => {
  const global = tratadores().at(-1);
  const { res, chamadas } = respostaFalsa({ headersSent: true });
  let recebido;
  const erro = new Error('falha depois do envio');
  global(erro, { id: 'r1', method: 'GET', path: '/x' }, res, e => { recebido = e; });
  assert.equal(recebido, erro);
  assert.deepEqual(chamadas, []);
  // Controle negativo: sem a resposta iniciada, o mesmo tratador responde (status + json).
  const livre = respostaFalsa({ headersSent: false });
  const origWarn = console.warn; console.warn = () => {};
  try { global(Object.assign(new Error('x'), { statusCode: 400, code: 'X' }), { id: 'r2', method: 'GET', path: '/x' }, livre.res, () => {}); } finally { console.warn = origWarn; }
  assert.equal(livre.chamadas[0][0], 'status');
});

test('H02 tratadores dos routers públicos (agendar e portal do cliente) também guardam headersSent', () => {
  for (const rel of ['src/routes/publicBooking.js', 'src/routes/clientePortal.js']) {
    assert.match(ler(rel), /router\.use\(\(err, req, res, next\) => \{\n\s+if \(res\.headersSent\) return next\(err\);/, rel);
  }
});

test('B01 /api/health/banco: consulta sem count exato e contrato { ok, banco, time } preservado', async () => {
  const fonte = ler('src/services/SaudeBanco.js');
  assert.doesNotMatch(fonte, /count:\s*'exact'/);
  assert.match(fonte, /\.from\('empresas'\)\.select\('id'\)\.limit\(1\)/);
  const consultas = [];
  SaudeBanco.paraTestes({ consulta: async () => { consultas.push(1); } });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const corpo = await new Promise((resolve, reject) => http.get(`http://127.0.0.1:${server.address().port}/api/health/banco`, r => {
      let raw = ''; r.on('data', c => { raw += c; }); r.on('end', () => resolve({ status: r.statusCode, json: JSON.parse(raw) }));
    }).on('error', reject));
    assert.equal(corpo.status, 200);
    assert.deepEqual(Object.keys(corpo.json).sort(), ['banco', 'ok', 'time']);
    assert.equal(corpo.json.ok, true); assert.equal(corpo.json.banco, 'ok');
    SaudeBanco.paraTestes({ consulta: async () => { throw new Error('fora'); } });
    const falha = await new Promise((resolve, reject) => http.get(`http://127.0.0.1:${server.address().port}/api/health/banco`, r => {
      let raw = ''; r.on('data', c => { raw += c; }); r.on('end', () => resolve({ status: r.statusCode, json: JSON.parse(raw) }));
    }).on('error', reject));
    assert.equal(falha.status, 503, 'controle negativo: banco fora responde 503');
    assert.deepEqual(falha.json.banco, 'indisponivel');
  } finally { server.close(); SaudeBanco.paraTestes(); }
});

test('readOnly em memória recusa escrita e SELECT FOR UPDATE, mesmo sem linhas', async () => {
  const { MemoryFlowStore } = require('../src/repositories/FlowStore');
  const repo = require('../src/repositories/Onda05Repository');
  const store = new MemoryFlowStore();
  const readOnlyError = { code: '25006' };
  await assert.rejects(store.readOnly(tx => tx.reserveIntent({ idempotency_key: 'k' })), readOnlyError);
  await assert.rejects(store.readOnly(tx => repo.getClientForUpdate(tx, 'empresa', 'ausente')), readOnlyError);
  await assert.rejects(store.readOnly(tx => tx.state.empresas.push({ id: 'empresa' })), readOnlyError);
  assert.equal(await store.readOnly(tx => tx.findIntentByKey('k')), undefined);
  assert.equal(store.state.empresas.length, 0);
});

test('a leitura começa no snapshot já sincronizado com a API em memória', async () => {
  const { MemoryFlowStore } = require('../src/repositories/FlowStore');
  const store = new MemoryFlowStore({}, Date.now, state => { state.clientes = [{ id: 'cliente' }]; });
  const cliente = await store.readOnly(tx => tx.state.clientes[0]);
  assert.equal(cliente.id, 'cliente');
  assert.equal(store.state.clientes, undefined);
  await assert.rejects(store.readOnly(tx => { tx.state.clientes[0].id = 'outro'; }), { code: '25006' });
});

test('recebimentos seguem data, criação e id; vales seguem criação e id decrescentes', async () => {
  const { MemoryFlowStore } = require('../src/repositories/FlowStore');
  const repo = require('../src/repositories/Onda05Repository');
  const scope = { empresa_id: 'empresa', unidade_id: 'filial' };
  const dados = ['b', 'a', 'c'].map((id, i) => ({ ...scope, id, professional_id: 'p',
    data: i === 2 ? '2026-08-01' : '2026-08-02', created_at: '2026-08-02T10:00:00Z' }));
  const store = new MemoryFlowStore({ caixa_recebimentos_carteira: dados, professional_advances: dados });
  const recebimentos = await store.readOnly(tx => repo.listCashReceiptsReadOnly(tx, scope, { inicio: '2026-08-01', fim: '2026-08-02' }));
  assert.deepEqual(recebimentos.map(r => r.id), ['c', 'a', 'b']);
  const vales = await store.readOnly(tx => repo.listAdvances(tx, scope, 'p'));
  assert.deepEqual(vales.map(r => r.id), ['c', 'b', 'a']);
});
