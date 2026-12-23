// ID da requisição na linha de acesso (S1) e limite de uso autenticado (S3).
// Contrato: docs/planning/BENCHMARK_KITS_SPEC.md. Dados fictícios; relógio injetado.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const { once } = require('node:events');

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'ficticia';
process.env.API_RATE_LIMIT_MAX = ''; // prova o padrão, mesmo com .env local

// O morgan guarda o process.stdout no carregamento e chama write a cada linha.
const linhas = [];
const escreverOriginal = process.stdout.write;
const espiar = () => { process.stdout.write = function (texto, ...resto) {
  if (/ req=/.test(String(texto)) || /^(GET|POST) \/api/.test(String(texto))) { linhas.push(String(texto)); }
  return escreverOriginal.call(process.stdout, texto, ...resto);
}; };

const { app } = require('../src/app');
const { env } = require('../src/config/env');
const { criarLimiteUso, limiteUso } = require('../src/middleware/limiteUso');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { setAuthProvider } = require('../src/auth/provider');

const E = randomUUID(), B = randomUUID(), U1 = randomUUID(), U2 = randomUUID(), UN = randomUUID();
const porToken = { 'h.a.s': U1, 'h.b.s': U2 };
const maxAntes = env.API_RATE_LIMIT_MAX, janelaAntes = env.API_RATE_LIMIT_WINDOW_SEC;
let server, base;

before(async () => {
  const unidade = { id: UN, empresa_id: E, ativo: true };
  installMemoryBackend({ empresas: [{ id: E, nome: 'A' }, { id: B, nome: 'B' }], unidades: [unidade], servicos: [] });
  setIdentityStore(createMemoryIdentityStore({
    app_users: [U1, U2].map(id => ({ id, email: `${id}@example.test`, ativo: true })),
    unidades: [unidade, { id: randomUUID(), empresa_id: B, ativo: true }],
    empresa_memberships: [[U1, E], [U2, E], [U1, B]].map(([user_id, empresa_id]) =>
      ({ id: randomUUID(), user_id, empresa_id, role: 'admin', status: 'ativo' }))
  }));
  setAuthProvider({ getUser: async jwt => ({ id: porToken[jwt] }) });
  server = http.createServer(app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
  espiar();
});
after(async () => {
  process.stdout.write = escreverOriginal;
  env.API_RATE_LIMIT_MAX = maxAntes; env.API_RATE_LIMIT_WINDOW_SEC = janelaAntes;
  setIdentityStore(); setAuthProvider(); server.close(); await once(server, 'close');
});
beforeEach(() => { linhas.length = 0; env.API_RATE_LIMIT_MAX = 0; env.API_RATE_LIMIT_WINDOW_SEC = 60; limiteUso.limpar(); });

const pedir = (caminho, { token = 'h.a.s', empresa = E, headers = {} } = {}) => fetch(base + caminho, {
  headers: { ...(token ? { authorization: 'Bearer ' + token, 'x-empresa-id': empresa } : {}), ...headers }
});
const linhaCom = async id => {
  for (let i = 0; i < 50; i++) {
    const achada = linhas.find(l => l.includes(`req=${id}`));
    if (achada) return achada;
    await new Promise(r => setTimeout(r, 10));
  }
  return null;
};

test('L01 a linha de acesso traz o mesmo ID devolvido no cabeçalho, em sucesso, 401 e 404', async () => {
  for (const [caminho, opcoes, status] of [
    ['/api/health', { token: null }, 200], ['/api/servicos', { token: null }, 401],
    ['/api/servicos', {}, 200], ['/api/public/nao-existe', { token: null }, 404]
  ]) {
    const r = await pedir(caminho, opcoes);
    assert.equal(r.status, status, caminho);
    const id = r.headers.get('x-request-id');
    assert.match(id, /^[0-9a-f]{8}$/);
    const linha = await linhaCom(id);
    assert.ok(linha, `sem linha de acesso para ${caminho}`);
    assert.match(linha, new RegExp(`^GET ${caminho} ${status} .* req=${id}\\n$`));
  }
});

test('L02 o ID enviado pelo cliente é ignorado e a query não vai para o log', async () => {
  const r = await pedir('/api/health?cpf=segredo-na-query', { token: null, headers: { 'x-request-id': 'forjado0' } });
  const id = r.headers.get('x-request-id');
  assert.notEqual(id, 'forjado0');
  const linha = await linhaCom(id);
  assert.ok(linha);
  assert.ok(!linha.includes('forjado0') && !linha.includes('segredo-na-query'));
});

test('L03 a PWA, em outra origem, consegue ler o ID e a espera', async () => {
  const r = await pedir('/api/health', { token: null, headers: { origin: 'https://hudson-f-lima.github.io' } });
  assert.deepEqual(r.headers.get('access-control-expose-headers').split(',').sort(), ['Retry-After', 'X-Request-Id']);
});

test('U01 desligado por padrão: nenhuma requisição é recusada', async () => {
  assert.equal(maxAntes, 0, 'o padrão do ambiente deve ser desligado');
  for (let i = 0; i < 20; i++) assert.equal((await pedir('/api/servicos')).status, 200);
});

test('U02 a requisição N+1 recebe 429 com Retry-After; colega e outra empresa seguem', async () => {
  env.API_RATE_LIMIT_MAX = 3;
  for (let i = 0; i < 3; i++) assert.equal((await pedir('/api/servicos')).status, 200);
  const r = await pedir('/api/servicos');
  assert.equal(r.status, 429);
  assert.equal((await r.json()).error.code, 'API_RATE_LIMITED');
  const espera = Number(r.headers.get('retry-after'));
  assert.ok(espera >= 1 && espera <= 60, `Retry-After ${espera}`);
  assert.equal((await pedir('/api/servicos', { token: 'h.b.s' })).status, 200, 'colega da mesma empresa');
  assert.equal((await pedir('/api/servicos', { empresa: B })).status, 200, 'mesma pessoa em outra empresa');
});

test('U03 saúde e credencial inválida não gastam o limite do usuário', async () => {
  env.API_RATE_LIMIT_MAX = 1;
  for (let i = 0; i < 5; i++) {
    assert.equal((await pedir('/api/health', { token: null })).status, 200);
    assert.equal((await pedir('/api/servicos', { token: 'sem-formato' })).status, 401);
  }
  assert.equal((await pedir('/api/servicos')).status, 200);
});

// Direto no middleware: relógio controlado e tipos de principal.
function chamar(limite, auth, extra = {}) {
  const cabecalhos = {};
  let erro = null, passou = false;
  limite({ auth, ...extra }, { setHeader: (k, v) => { cabecalhos[k.toLowerCase()] = v; } }, e => { erro = e || null; passou = !e; });
  return { passou, erro, cabecalhos };
}
const usuario = (user_id, empresa_id = E) => ({ principal_type: 'user', user_id, empresa_id });

test('U04 a janela expira: volta a aceitar depois do tempo configurado', () => {
  let agora = 1_000_000;
  const limite = criarLimiteUso({ config: { API_RATE_LIMIT_MAX: 2, API_RATE_LIMIT_WINDOW_SEC: 30 }, clock: () => agora });
  assert.ok(chamar(limite, usuario(U1)).passou);
  agora += 10_000;
  assert.ok(chamar(limite, usuario(U1)).passou);
  const recusada = chamar(limite, usuario(U1));
  assert.equal(recusada.erro.statusCode, 429);
  agora += 19_999;
  assert.ok(!chamar(limite, usuario(U1)).passou);
  agora += 1;
  assert.ok(chamar(limite, usuario(U1)).passou);
});

test('U05 integração é contada pela credencial e nada do corpo ou da query muda a chave', () => {
  const limite = criarLimiteUso({ config: { API_RATE_LIMIT_MAX: 1, API_RATE_LIMIT_WINDOW_SEC: 60 }, clock: () => 1000 });
  const integracao = credential_id => ({ principal_type: 'integration', credential_id, empresa_id: E });
  assert.ok(chamar(limite, integracao('c1')).passou);
  assert.ok(!chamar(limite, integracao('c1'), { body: { empresa_id: B }, query: { empresa_id: B } }).passou);
  assert.ok(chamar(limite, integracao('c2')).passou);
  assert.ok(chamar(limite, usuario('c1')).passou, 'usuário e integração não dividem chave');
});
