// Limite de uso de GET /api/insights/capacity-history pela rota Express real
// (HOPE-RATE-LIMIT-STANDARD-249). Dados fictícios; só o Date é controlado, na expiração.
const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const { once } = require('node:events');

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'ficticia';
process.env.API_RATE_LIMIT_MAX = '0'; // o limite geral fica fora: aqui só o da rota

const express = require('express');
const { app } = require('../src/app');
const routes = require('../src/routes');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { setAuthProvider } = require('../src/auth/provider');
const { generateCredential } = require('../src/auth/credentials');
const { InsightsService } = require('../src/services/InsightsService');

const A = randomUUID(), B = randomUUID(), UA = randomUUID(), UA2 = randomUUID(), UB = randomUUID();
const usuarios = Object.fromEntries(['limite', 'colega', 'janela', 'rbac', 'escopo', 'recepcao'].map(n => [n, randomUUID()]));
const jwt = nome => `h.${nome}.s`;
const integracoes = [0, 1].map(() => ({ id: randomUUID(), credId: randomUUID() }));
for (const i of integracoes) Object.assign(i, generateCredential(i.credId));
const ROTA = '/api/insights/capacity-history';
let server, base;

before(async () => {
  const unidades = [{ id: UA, empresa_id: A, ativo: true }, { id: UA2, empresa_id: A, ativo: true }, { id: UB, empresa_id: B, ativo: true }];
  installMemoryBackend({ empresas: [{ id: A, nome: 'A' }, { id: B, nome: 'B' }], unidades });
  const membro = (nome, empresa_id, role = 'admin') =>
    ({ id: `${nome}-${empresa_id}`, user_id: usuarios[nome], empresa_id, role, status: 'ativo' });
  setIdentityStore(createMemoryIdentityStore({
    app_users: Object.values(usuarios).map(id => ({ id, email: `${id}@example.test`, ativo: true })),
    unidades,
    empresa_memberships: [
      membro('limite', A), membro('limite', B), membro('colega', A), membro('janela', A),
      membro('rbac', A), membro('escopo', A), membro('recepcao', A, 'recepcao')
    ],
    membership_units: [{ membership_id: `recepcao-${A}`, unit_id: UA }],
    integrations: integracoes.map(i => ({ id: i.id, empresa_id: A, status: 'ativo' })),
    integration_credentials: integracoes.map(i => ({ id: i.credId, integration_id: i.id, secret_hash: i.secretHash })),
    integration_scopes: integracoes.map(i => ({ integration_id: i.id, scope: 'painel:financeiro' }))
  }));
  setAuthProvider({ getUser: async token => ({ id: usuarios[token.split('.')[1]] }) });
  server = http.createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
});
after(async () => {
  setIdentityStore(); setAuthProvider(); server.close(); await once(server, 'close');
});

const pedir = (token, { empresa = A, query = '', headers = {} } = {}) => fetch(base + ROTA + query, {
  headers: { ...(token ? { authorization: 'Bearer ' + token, 'x-empresa-id': empresa } : {}), ...headers }
});
const gastar = async (n, token, opcoes) => {
  const status = [];
  for (let i = 0; i < n; i++) status.push((await pedir(token, opcoes)).status);
  return status;
};
const todos = (n, status) => Array(n).fill(status);

test('30 consultas passam e a 31ª recebe 429 com Retry-After e RateLimit draft-8', async () => {
  const primeira = await pedir(jwt('limite'));
  assert.equal(primeira.status, 200);
  assert.match(primeira.headers.get('ratelimit-policy'), /q=30; w=60/);
  assert.match(primeira.headers.get('ratelimit'), /r=29; t=\d+/);
  assert.equal(primeira.headers.get('x-ratelimit-limit'), null);
  assert.deepEqual(await gastar(29, jwt('limite')), todos(29, 200));

  const excesso = await pedir(jwt('limite'));
  assert.equal(excesso.status, 429);
  assert.equal((await excesso.json()).error.code, 'API_RATE_LIMITED');
  const espera = Number(excesso.headers.get('retry-after'));
  assert.ok(Number.isInteger(espera) && espera > 0 && espera <= 60, `Retry-After ${espera}`);

  // IP declarado e query não criam balde novo.
  const disfarce = await pedir(jwt('limite'), { query: '?x=1', headers: { 'x-forwarded-for': '203.0.113.9' } });
  assert.equal(disfarce.status, 429);
});

test('o balde é por ator e por empresa: colega, outra empresa e cada integração seguem', async () => {
  assert.equal((await pedir(jwt('limite'))).status, 429);
  assert.equal((await pedir(jwt('colega'))).status, 200);
  assert.equal((await pedir(jwt('limite'), { empresa: B })).status, 200);

  const [i1, i2] = integracoes;
  assert.deepEqual(await gastar(31, i1.token), [...todos(30, 200), 429]);
  assert.equal((await pedir(i2.token)).status, 200);
});

test('a janela expira em 60 s', async t => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.after(() => mock.timers.reset());
  assert.deepEqual(await gastar(31, jwt('janela')), [...todos(30, 200), 429]);
  mock.timers.tick(59000);
  assert.equal((await pedir(jwt('janela'))).status, 429);
  mock.timers.tick(1001);
  assert.equal((await pedir(jwt('janela'))).status, 200);
});

test('sem sessão é 401 antes do limitador', async () => {
  const semSessao = await pedir(null);
  assert.equal(semSessao.status, 401);
  assert.equal(semSessao.headers.get('ratelimit'), null);
});

test('sem painel:financeiro: 30 respostas 403, a 31ª é 429 e o diagnóstico nunca executa', async t => {
  const diagnostico = t.mock.method(InsightsService.prototype, 'loadCapacityHistory');
  const primeira = await pedir(jwt('recepcao'));
  assert.equal(primeira.status, 403);
  assert.match(primeira.headers.get('ratelimit'), /r=29;/);
  assert.deepEqual(await gastar(29, jwt('recepcao')), todos(29, 403));
  const excesso = await pedir(jwt('recepcao'));
  assert.equal(excesso.status, 429);
  assert.ok(Number(excesso.headers.get('retry-after')) > 0);
  assert.equal(diagnostico.mock.callCount(), 0);
  // A cota gasta é a do próprio ator: quem tem permissão segue.
  assert.equal((await pedir(jwt('rbac'))).status, 200);
  assert.equal(diagnostico.mock.callCount(), 1);
});

test('unidade de outra empresa continua recusada', async () => {
  assert.equal((await pedir(jwt('escopo'), { query: `?unidadeId=${UB}` })).status, 403);
  assert.equal((await pedir(jwt('escopo'), { headers: { 'x-unidade-id': UB } })).status, 403);
  assert.equal((await pedir(integracoes[1].token, { query: `?unidadeId=${UB}` })).status, 404);
  assert.equal((await pedir(jwt('escopo'), { query: `?unidadeId=${UA2}` })).status, 200);
});

test('identidade incompleta é 401 na rota real, sem balde compartilhado', async t => {
  let auth;
  const isolado = express();
  isolado.use((req, res, next) => { req.auth = auth; next(); });
  isolado.use('/api', routes);
  isolado.use((err, req, res, next) => res.status(err.statusCode || 500).json({ code: err.code }));
  const s = isolado.listen(0, '127.0.0.1'); await once(s, 'listening');
  t.after(() => new Promise(r => s.close(r)));
  const url = `http://127.0.0.1:${s.address().port}${ROTA}`;

  const pessoa = { principal_type: 'user', empresa_id: A, role: 'admin', unit_ids: [UA], unit_total: 1 };
  const integracao = { principal_type: 'integration', empresa_id: A, scopes: ['painel:financeiro'] };
  for (auth of [
    pessoa, // sem user_id
    { ...pessoa, credential_id: 'cred' }, // usuário não usa credential_id
    integracao, // sem credential_id
    { ...integracao, user_id: 'u' }, // integração não usa user_id
    { ...pessoa, user_id: 'u', empresa_id: '' },
    { ...pessoa, user_id: 'u', principal_type: 'outro' }
  ]) {
    const status = [];
    for (let i = 0; i < 31; i++) status.push((await fetch(url)).status);
    assert.deepEqual(status, todos(31, 401), JSON.stringify(auth));
  }
});
