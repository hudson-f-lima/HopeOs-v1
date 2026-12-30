// Gate D-139 — preparação da API para o Cloud Run (sem deploy, sem migration):
//  1) Server-Timing opcional (total + db), desligado por padrão, sem dado pessoal, união dos
//     intervalos de chamadas paralelas ao banco, relógio injetado;
//  2) serviço privado dos lembretes: app separado, só POST /interno/lembretes/rodada, a rota
//     nunca existe no app público, erro sem vazamento, rodada nunca atropela a anterior;
//  3) Dockerfile: Node igual ao .node-version, base por digest, usuário sem privilégio, sem segredo.
// Offline: Supabase e envio de push simulados. Controles negativos em cada bloco.
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'cloud-run-chave-de-teste';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { spawnSync } = require('node:child_process');
const express = require('express');
const { criarMedidor } = require('../src/observability/serverTiming');
const { criarAppLembretes } = require('../src/lembretesApp');
const { iniciarServicoLembretes } = require('../src/servidorLembretes');

const raiz = path.join(__dirname, '..', '..');
const backend = path.join(__dirname, '..');

async function subir(app) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}
const parar = server => new Promise(resolve => server.close(resolve));

// Relógio manual em nanossegundos: o teste decide quanto tempo passa.
function relogioManual() {
  let agora = 0n;
  return { agora: () => agora, avancar: ms => { agora += BigInt(Math.round(ms * 1e6)); } };
}

// ---------------------------------------------------------------------------
// 1. Server-Timing
// ---------------------------------------------------------------------------
test('D139-1 Server-Timing: total e db na resposta; chamadas sobrepostas ao banco contam a união, não a soma', async () => {
  const rel = relogioManual();
  const { medirFetch, middleware } = criarMedidor({ agora: rel.agora });
  // fetch simulado: cada chamada termina quando o teste manda (sem timer real).
  const pendentes = [];
  const fetchFalso = () => new Promise(resolve => pendentes.push(resolve));
  const fetchMedido = medirFetch(fetchFalso);

  const app = express();
  app.use(middleware({ enabled: true }));
  app.get('/x', async (req, res) => {
    const a = fetchMedido();                          // a começa em t=0
    rel.avancar(20); const b = fetchMedido();         // b começa em t=20, sobreposta a a
    rel.avancar(30); pendentes[0](1); await a;        // a termina em t=50
    rel.avancar(20); pendentes[1](2); await b;        // b termina em t=70 (união 0..70 = 70; soma seria 50+50=100)
    rel.avancar(10);                                  // lacuna sem banco: t=80
    const c = fetchMedido(); rel.avancar(10);         // c de t=80 a t=90 (separada das outras)
    pendentes[2](3); await c;
    rel.avancar(10);                                  // resposta sai em t=100
    res.json({ ok: true });
  });
  const { server, base } = await subir(app);
  try {
    const resp = await fetch(`${base}/x`);
    assert.equal(resp.status, 200);
    // db = união (0..70) + (80..90) = 80; a lacuna 70..80 não conta.
    assert.equal(resp.headers.get('server-timing'), 'total;dur=100.0, db;dur=80.0;desc="3 chamadas"');
    // Não expõe a medição para outra origem ler por script.
    assert.equal(resp.headers.get('timing-allow-origin'), null);
  } finally { await parar(server); }
});

test('D139-2 Server-Timing: desligado (padrão) não emite cabeçalho; medirFetch fora de requisição só repassa', async () => {
  const { medirFetch, middleware } = criarMedidor();
  const app = express();
  app.use(middleware({ enabled: false }));
  app.get('/x', (req, res) => res.json({ ok: true }));
  const { server, base } = await subir(app);
  try {
    const resp = await fetch(`${base}/x`);
    assert.equal(resp.headers.get('server-timing'), null);
  } finally { await parar(server); }
  assert.equal(await medirFetch(async (...a) => a.join('|'))('u', 'v'), 'u|v');
});

test('D139-3 Server-Timing: o app real não emite o cabeçalho por padrão e nunca inclui caminho, id ou empresa', async () => {
  const { app } = require('../src/app');
  const { env } = require('../src/config/env');
  assert.equal(env.SERVER_TIMING_ENABLED, false, 'o padrão precisa ser desligado');
  const { server, base } = await subir(app);
  try {
    const resp = await fetch(`${base}/api/health`);
    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get('server-timing'), null);
  } finally { await parar(server); }
  // O formato só tem os dois números e a contagem: nenhum outro texto entra no valor.
  const rel = relogioManual();
  const { middleware } = criarMedidor({ agora: rel.agora });
  const app2 = express();
  app2.use(middleware({ enabled: true }));
  app2.get('/api/clientes/:id', (req, res) => res.json({}));
  const s2 = await subir(app2);
  try {
    const resp = await fetch(`${s2.base}/api/clientes/cliente-secreto-123`);
    assert.match(resp.headers.get('server-timing'), /^total;dur=[\d.]+, db;dur=[\d.]+;desc="\d+ chamadas"$/);
    assert.ok(!resp.headers.get('server-timing').includes('secreto'));
  } finally { await parar(s2.server); }
});

// ---------------------------------------------------------------------------
// 2. Serviço privado dos lembretes
// ---------------------------------------------------------------------------
test('D139-4 lembretes: POST /interno/lembretes/rodada roda e devolve só as contagens', async () => {
  let chamadas = 0;
  const app = criarAppLembretes({ rodada: async () => { chamadas++; return { enviados: 3, falhas: 0 }; } });
  const { server, base } = await subir(app);
  try {
    const resp = await fetch(`${base}/interno/lembretes/rodada`, { method: 'POST' });
    assert.equal(resp.status, 200);
    assert.deepEqual(await resp.json(), { ok: true, data: { enviados: 3, falhas: 0 } });
    assert.equal(chamadas, 1);
    assert.equal(resp.headers.get('x-powered-by'), null);
  } finally { await parar(server); }
});

test('D139-5 lembretes: outros métodos dão 405 e nenhuma outra rota existe (controle negativo)', async () => {
  let chamadas = 0;
  const app = criarAppLembretes({ rodada: async () => { chamadas++; return {}; } });
  const { server, base } = await subir(app);
  try {
    for (const metodo of ['GET', 'PUT', 'DELETE', 'PATCH']) {
      const resp = await fetch(`${base}/interno/lembretes/rodada`, { method: metodo });
      assert.equal(resp.status, 405, metodo);
      assert.equal(resp.headers.get('allow'), 'POST');
    }
    for (const rota of ['/', '/api/health', '/api/me', '/api/auth/login', '/interno', '/interno/lembretes', '/interno/lembretes/rodada/x']) {
      for (const metodo of ['GET', 'POST']) {
        const resp = await fetch(`${base}${rota}`, { method: metodo });
        assert.equal(resp.status, 404, `${metodo} ${rota}`);
        assert.deepEqual(await resp.json(), { ok: false, code: 'NAO_ENCONTRADO' });
      }
    }
    assert.equal(chamadas, 0, 'nenhuma chamada fora do POST certo pode disparar a rodada');
  } finally { await parar(server); }
});

test('D139-6 lembretes: rodada em andamento não é atropelada; depois de terminar, roda de novo', { timeout: 10000 }, async () => {
  let soltar; let chamadas = 0;
  const app = criarAppLembretes({ rodada: () => { chamadas++; return new Promise(r => { soltar = () => r({ enviados: 1 }); }); } });
  const { server, base } = await subir(app);
  try {
    const primeira = fetch(`${base}/interno/lembretes/rodada`, { method: 'POST' });
    while (!soltar) await new Promise(r => setImmediate(r));
    const segunda = await fetch(`${base}/interno/lembretes/rodada`, { method: 'POST' });
    assert.deepEqual(await segunda.json(), { ok: true, data: { ignorado: 'em_andamento' } });
    assert.equal(chamadas, 1);
    soltar();
    assert.deepEqual(await (await primeira).json(), { ok: true, data: { enviados: 1 } });
    soltar = null;
    const terceira = fetch(`${base}/interno/lembretes/rodada`, { method: 'POST' });
    while (!soltar) await new Promise(r => setImmediate(r));
    soltar();
    assert.equal((await terceira).status, 200);
    assert.equal(chamadas, 2);
  } finally { await parar(server); }
});

test('D139-7 lembretes: erro da rodada vira 500 sem vazar a mensagem, e a trava é liberada', async () => {
  const erros = [];
  let falhar = true;
  const app = criarAppLembretes({
    rodada: async () => { if (falhar) { const e = new Error('contato: maria@exemplo.com tel 11999990000'); e.code = 'X123'; throw e; } return { enviados: 0 }; },
    log: { error: (...a) => erros.push(a.join(' ')) }
  });
  const { server, base } = await subir(app);
  try {
    const resp = await fetch(`${base}/interno/lembretes/rodada`, { method: 'POST' });
    assert.equal(resp.status, 500);
    const corpo = JSON.stringify(await resp.json());
    assert.deepEqual(JSON.parse(corpo), { ok: false, code: 'RODADA_FALHOU' });
    assert.ok(!corpo.includes('maria') && !corpo.includes('11999990000'));
    assert.equal(erros.length, 1);
    assert.equal(erros[0], '[lembretes] rodada falhou: X123');
    falhar = false;
    assert.equal((await fetch(`${base}/interno/lembretes/rodada`, { method: 'POST' })).status, 200, 'trava liberada após o erro');
  } finally { await parar(server); }
});

test('D139-8 lembretes: a rota só existe no app do serviço privado, nunca no app público da API', () => {
  const rotasDe = app => {
    const ids = [];
    for (const layer of app._router.stack) {
      if (layer.route) ids.push(layer.route.path);
      else if (layer.name === 'router') for (const l of layer.handle.stack) if (l.route) ids.push(l.route.path);
    }
    return ids;
  };
  const { app: apiPublica } = require('../src/app');
  const publicas = rotasDe(apiPublica);
  assert.ok(publicas.length > 60, `inventário incompleto (${publicas.length})`);
  assert.deepEqual(publicas.filter(r => String(r).includes('interno')), [], 'a API pública não pode ter rota /interno');
  assert.deepEqual(rotasDe(criarAppLembretes({ rodada: async () => ({}) })), ['/interno/lembretes/rodada']);
});

test('D139-9 lembretes: o ponto de entrada sobe, atende e não carrega a API', async () => {
  const server = iniciarServicoLembretes({ port: 0, rodada: async () => ({ enviados: 0 }) });
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const resp = await fetch(`${base}/interno/lembretes/rodada`, { method: 'POST' });
    assert.equal(resp.status, 200);
    assert.equal((await fetch(`${base}/api/health`)).status, 404);
  } finally { await parar(server); }
  // Processo novo: o módulo do serviço privado não pode puxar ./app (rotas da API).
  const filho = spawnSync(process.execPath, ['-e',
    "require('./src/servidorLembretes'); console.log(Object.keys(require.cache).some(k => /[\\\\/]src[\\\\/]app\\.js$/.test(k)))"
  ], { cwd: backend, env: { ...process.env, DOTENV_KEY: '' }, encoding: 'utf8' });
  assert.equal(filho.status, 0, filho.stderr);
  assert.equal(filho.stdout.trim(), 'false');
});

test('D139-10 lembretes: rodada exige função (não sobe um serviço que não faz nada)', () => {
  assert.throws(() => criarAppLembretes({}), /rodada é obrigatória/);
  assert.throws(() => criarAppLembretes({ rodada: 'x' }), /rodada é obrigatória/);
});

// ---------------------------------------------------------------------------
// 3. Dockerfile
// ---------------------------------------------------------------------------
test('D139-11 Dockerfile: Node igual ao .node-version, base por digest, sem privilégio, sem segredo', () => {
  const docker = fs.readFileSync(path.join(backend, 'Dockerfile'), 'utf8');
  const node = fs.readFileSync(path.join(raiz, '.node-version'), 'utf8').trim();
  const from = docker.match(/^FROM\s+(\S+)/m);
  assert.ok(from, 'FROM ausente');
  assert.equal(from[1].split('@')[0], `node:${node}-slim`, 'versão do Node diverge de .node-version');
  assert.match(from[1], /@sha256:[0-9a-f]{64}$/, 'base sem digest');
  assert.match(docker, /^USER node$/m, 'precisa rodar sem root');
  assert.match(docker, /npm ci --omit=dev/, 'só dependências de produção');
  assert.match(docker, /CMD \["node", "src\/server\.js"\]/);
  // Comentários explicam o porquê e podem citar .env; só as instruções são conferidas.
  const instrucoes = docker.split('\n').filter(l => !l.trim().startsWith('#')).join('\n');
  for (const proibido of [/^COPY\s+\.\s/m, /\.env/i, /SUPABASE_(SECRET|SERVICE)/i, /VAPID_PRIVATE/i, /^(ARG|ENV)\s+\w*(KEY|SECRET|TOKEN|PASSWORD)/im]) {
    assert.doesNotMatch(instrucoes, proibido, `Dockerfile não pode conter ${proibido}`);
  }
  const ignorados = fs.readFileSync(path.join(backend, '.dockerignore'), 'utf8').split('\n').map(l => l.trim());
  for (const item of ['node_modules', '.env', '.env.*', 'tests', 'data', '.git']) assert.ok(ignorados.includes(item), `.dockerignore sem ${item}`);
});

test('D139-12 Dockerfile: render.yaml e Dockerfile usam o mesmo Node (sem divergir da produção atual)', () => {
  const render = fs.readFileSync(path.join(raiz, 'render.yaml'), 'utf8');
  const node = fs.readFileSync(path.join(raiz, '.node-version'), 'utf8').trim();
  assert.ok(render.includes(`value: ${node}`), 'render.yaml e .node-version divergem');
});


test('D139-13 Dockerfile: SHA da imagem declarado após dependências e sem segredo', () => {
  const docker = fs.readFileSync(path.join(backend, 'Dockerfile'), 'utf8');
  assert.match(docker, /^ARG HOPEOS_BUILD_SHA$/m);
  assert.match(docker, /^ENV HOPEOS_BUILD_SHA=\$\{HOPEOS_BUILD_SHA\}$/m);
  assert.ok(docker.indexOf('ARG HOPEOS_BUILD_SHA') > docker.indexOf('npm ci --omit=dev'));
});
