process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = 'boot-fixture';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const Module = require('node:module');
const { env } = require('../src/config/env');
const { app } = require('../src/app');
const { iniciarServidor } = require('../src/server');
const { PostgresFlowStore } = require('../src/repositories/FlowStore');
const { criarPoolPostgres, opcoesPoolPostgres } = require('../src/db/postgresPool');
const { setAuthProvider } = require('../src/auth/provider');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const E = 'e0500000-0000-4000-8000-000000000001';
const U = 'd0500000-0000-4000-8000-000000000001';
const C = 'c0500000-0000-4000-8000-000000000001';
const USER = 'a0500000-0000-4000-8000-000000000001';
const configuracaoOriginal = { PORT: env.PORT, DATABASE_URL: env.DATABASE_URL, LEMBRETES_INTERVALO_MS: env.LEMBRETES_INTERVALO_MS };
let servidores;
beforeEach(() => {
  servidores = [];
  env.PORT = 0;
  env.DATABASE_URL = '';
  env.LEMBRETES_INTERVALO_MS = 0;
  delete app.locals.onda05;
  delete app.locals.saasBusiness;
  setIdentityStore(createMemoryIdentityStore({
    app_users: [{ id: USER, email: 'boot@example.invalid', ativo: true }],
    empresa_memberships: [{ id: USER, user_id: USER, empresa_id: E, role: 'admin', status: 'ativo' }],
    unidades: [{ id: U, empresa_id: E, ativo: true }]
  }));
  setAuthProvider({ async getUser() { return { id: USER }; } });
});
afterEach(async () => {
  for (const server of servidores) if (server.listening) await new Promise(resolve => server.close(resolve));
  Object.assign(env, configuracaoOriginal);
  delete app.locals.onda05;
  delete app.locals.saasBusiness;
});
async function iniciar(opcoes, iniciar = iniciarServidor) {
  const server = iniciar(opcoes);
  servidores.push(server);
  await once(server, 'listening');
  return server;
}
test('configuração local usa SSL false e mantém limites do pool', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    const options = opcoesPoolPostgres('postgres://postgres@' + host + '/boot?sslmode=require');
    assert.equal(options.ssl, false);
    assert.equal(options.max, 10);
    assert.equal(options.idleTimeoutMillis, 30000);
    // P2a: conexão em 5 s por padrão (PG_CONNECTION_TIMEOUT_MS) e limite do cliente acima do statement_timeout.
    assert.equal(options.connectionTimeoutMillis, 5000);
    assert.equal(options.query_timeout, 15000);
    assert.equal(new URL(options.connectionString).searchParams.has('sslmode'), false);
  }
});
test('Supabase remoto mantém SSL explícito inclusive com parâmetros na URL', () => {
  const options = opcoesPoolPostgres('postgres://postgres@pooler.supabase.com/boot?sslmode=verify-full&sslrootcert=fixture&sslkey=fixture&sslcert=fixture&ssl=0&sslnegotiation=direct&application_name=boot');
  assert.deepEqual(options.ssl, { rejectUnauthorized: false });
  const url = new URL(options.connectionString);
  assert.deepEqual([...url.searchParams.keys()], ['application_name']);
  const override = opcoesPoolPostgres('postgres://localhost/boot?host=localhost&host=pooler.supabase.com');
  assert.deepEqual(override.ssl, { rejectUnauthorized: false });
  assert.deepEqual(opcoesPoolPostgres('postgres://127.999.0.1/boot').ssl, { rejectUnauthorized: false });
  const client = new (require('pg').Client)(options);
  assert.deepEqual(client.connectionParameters.ssl, { rejectUnauthorized: false });
});
test('URL inválida não expõe valores e eventos do pool têm mensagem sanitizada', async () => {
  assert.throws(() => opcoesPoolPostgres('inválido'), { message: 'DATABASE_URL inválida.' });
  const pool = criarPoolPostgres('postgres://postgres@localhost/boot');
  const mensagens = [];
  const original = console.error;
  console.error = (...args) => mensagens.push(args.join(' '));
  try { pool.emit('error', new Error('detalhe privado da conexão')); }
  finally { console.error = original; await pool.end(); }
  assert.deepEqual(mensagens, ['[postgres] Conexão ociosa indisponível.']);
});
test('boot sem argumentos configura PostgresFlowStore quando DATABASE_URL existe', async () => {
  env.DATABASE_URL = 'postgres://postgres@127.0.0.1:1/boot';
  const server = await iniciar();
  const store = app.locals.onda05.store;
  assert.ok(store instanceof PostgresFlowStore);
  assert.equal(app.locals.saasBusiness.store, store);
  assert.equal(store.pool.options.max, 10);
  await new Promise(resolve => server.close(resolve));
  assert.equal(store.pool.ending, true);
  assert.equal(app.locals.onda05, undefined);
});
test('store explicitamente injetado prevalece e seu pool permanece sob controle do chamador', async () => {
  env.DATABASE_URL = 'postgres://postgres@127.0.0.1:1/boot';
  let encerrado = 0;
  const pool = { end() { encerrado++; return Promise.resolve(); } };
  const store = new PostgresFlowStore(pool);
  const server = await iniciar({ fluxoFinanceiro: { store, adapters: {} } });
  assert.equal(app.locals.onda05.store, store);
  await new Promise(resolve => server.close(resolve));
  assert.equal(encerrado, 0);
});
test('sem DATABASE_URL permanece 503 ONDA05_UNAVAILABLE pela rota normal', async () => {
  const server = await iniciar();
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/contas/cliente/' + C, {
    headers: { authorization: 'Bearer h.boot.s' }
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, 'ONDA05_UNAVAILABLE');
});
for (const signal of ['SIGTERM', 'SIGINT']) {
  test(signal + ' encerra HTTP, pool próprio e remove listeners', async () => {
    const antes = { int: process.listenerCount('SIGINT'), term: process.listenerCount('SIGTERM') };
    env.DATABASE_URL = 'postgres://postgres@127.0.0.1:1/boot';
    const server = await iniciar();
    const pool = app.locals.onda05.store.pool;
    const closed = once(server, 'close');
    process.emit(signal);
    await closed;
    assert.equal(server.listening, false);
    assert.equal(pool.ending, true);
    assert.equal(process.listenerCount('SIGINT'), antes.int);
    assert.equal(process.listenerCount('SIGTERM'), antes.term);
  });
}
test('controle negativo dirigido sem bootstrap deixa a rota em 503 mesmo com DATABASE_URL', async () => {
  const filename = require.resolve('../src/server');
  const source = fs.readFileSync(filename, 'utf8');
  assert.match(source, /else if \(env\.DATABASE_URL\)/);
  const mutante = new Module(filename);
  mutante.filename = filename;
  mutante.paths = Module._nodeModulePaths(require('node:path').dirname(filename));
  mutante._compile(source.replace('else if (env.DATABASE_URL)', 'else if (false)'), filename);
  env.DATABASE_URL = 'postgres://postgres@127.0.0.1:1/boot';
  const server = await iniciar(undefined, mutante.exports.iniciarServidor);
  assert.equal(app.locals.onda05, undefined);
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/contas/cliente/' + C, {
    headers: { authorization: 'Bearer h.boot.s' }
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, 'ONDA05_UNAVAILABLE');
});
