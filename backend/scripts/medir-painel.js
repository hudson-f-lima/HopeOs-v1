// Medição local da abertura do Painel (D-093, mesmo método da D-071): API em memória com volume
// (5.600 agendamentos e 4.200 comandas), servidor estático com a CSP de produção e o navegador do
// Playwright. Para cada papel: aquecimentos e depois N rodadas de "sair do Painel e voltar"; em cada
// rodada conta as requisições à API, soma os bytes dos corpos das respostas e mede o tempo do toque em
// "Painel" até ele ficar pronto (faces sem "…" e nenhuma requisição pendente).
// NÃO é produção: banco em memória, sem rede real e sem Postgres. Serve para comparar antes e depois.
//
// Uso (na raiz do repo, portas 5599/3399 livres, com a trava dos E2E):
//   flock /tmp/hopeos-e2e.lock env NODE_PATH=$(npm root -g) node backend/scripts/medir-painel.js [rodadas=12] [aquecimentos=3]
// Saída: uma linha JSON por papel (requisições, bytes, mediana e quartis em ms, rotas).
//
// Modo `rotas` (D-096): mesmo volume, sem navegador. Chama cada rota da abertura do Painel uma de cada vez
// (sem fila no processo Node), para medir o tempo de cada uma no servidor:
//   flock /tmp/hopeos-e2e.lock node backend/scripts/medir-painel.js rotas [rodadas=12] [aquecimentos=3]
// Saída: uma linha JSON por papel e rota (status, bytes, mediana e quartis em ms). Rota que o papel não pode
// usar sai com o status (403) e sem tempo. MEDIR_CPU_PROF=<pasta> grava o perfil de CPU da API nessa pasta.
const { spawn } = require('child_process');
const path = require('path');
const { randomUUID } = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const MODO_ROTAS = process.argv[2] === 'rotas';
const ARGS = process.argv.slice(MODO_ROTAS ? 3 : 2);
const RODADAS = Number(ARGS[0] || 12);
const AQUECIMENTOS = Number(ARGS[1] || 3);
const BASE = 'http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api';
const API = 'http://127.0.0.1:3399';
const FUSO = 'America/Sao_Paulo';
const API_ENV = {
  NODE_ENV: 'test', PORT: '3399', APP_TIMEZONE: FUSO, DEFAULT_EMPRESA_ID: '00000000-0000-0000-0000-000000000001',
  APP_PUBLIC_URL: BASE, API_ACCESS_TOKEN: 'dev', LEGACY_TOKEN_AUTH_ENABLED: 'true', SUPABASE_URL: 'http://127.0.0.1:3399',
  SUPABASE_SECRET_KEY: 'dev-memory', SUPABASE_PUBLISHABLE_KEY: '', SUPABASE_ANON_KEY: '', AUTH_LINK_IDENTITY_ENABLED: 'false'
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function esperar(url, ms = 20000) {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    try { const r = await fetch(url); await r.arrayBuffer(); if (r.ok) return; } catch { /* subindo */ }
    await sleep(200);
  }
  throw new Error('timeout ' + url);
}
const rodar = (cmd, args, env) => spawn(cmd, args, { cwd: ROOT, stdio: 'ignore', env: { ...process.env, ...env } });
const parar = f => new Promise(res => { if (!f || f.exitCode !== null) return res(); f.once('exit', res); try { process.kill(f.pid, 'SIGTERM'); } catch { res(); } });
const semear = async (t, linhas) => {
  for (let i = 0; i < linhas.length; i += 150) {
    const r = await (await fetch(`${API}/__db/${t}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(linhas.slice(i, i + 150)) })).json();
    if (!r.ok) throw new Error('semear ' + t);
  }
};
const hojeSP = () => new Intl.DateTimeFormat('en-CA', { timeZone: FUSO, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const somarDias = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

// Volume da D-071: 5.600 agendamentos e 4.200 comandas (com item e pagamento), em 140 dias até hoje.
async function semearVolume() {
  const db = async t => (await fetch(`${API}/__db/${t}`)).json();
  const [servicos, profs, [cliente0]] = await Promise.all(['servicos', 'profissionais', 'clientes'].map(db));
  const E = cliente0.empresa_id;
  // Uma comanda pela API cria as tabelas de pagamento que o POST /__db precisa.
  await fetch(`${API}/api/checkout/close`, { method: 'POST', headers: { authorization: 'Bearer dev', 'content-type': 'application/json' },
    body: JSON.stringify({ data: hojeSP(), idempotencyKey: 'medir-0', itens: [{ tipo: 'servico', servicoId: servicos[0].id, profissionalId: profs[0].id }], payments: [{ formaCode: 'pix', valorCentavos: servicos[0].valor_centavos }] }) });
  const clientes = Array.from({ length: 800 }, (_, i) => ({ id: randomUUID(), empresa_id: E, nome: 'Cliente ' + i, ativo: true, whatsapp: '1199' + String(1000000 + i) }));
  const hoje = hojeSP();
  const agendamentos = []; const comandos = []; const itens = []; const pagamentos = [];
  for (let i = 0; i < 5600; i++) {
    const data = somarDias(hoje, -Math.floor(i / 40));
    const prof = profs[i % profs.length]; const serv = servicos[i % servicos.length]; const cli = clientes[i % clientes.length];
    const h = 9 + (i % 4);
    const ag = { id: randomUUID(), empresa_id: E, profissional_id: prof.id, servico_id: serv.id, cliente_id: cli.id, data, horario: `${String(h).padStart(2, '0')}:00:00`, duracao_min: 30, status: i < 4200 ? 'concluido' : 'no_show', valor_centavos: serv.valor_centavos };
    agendamentos.push(ag);
    if (i < 4200) {
      const id = randomUUID();
      comandos.push({ id, empresa_id: E, data, status: 'fechado', cliente_id: cli.id, itens_liquidos_centavos: serv.valor_centavos, receita_empresa_centavos: serv.valor_centavos, total_recebido_centavos: serv.valor_centavos, taxa_total_centavos: 0, total_comissao_centavos: 0, snapshot: { request: { raw: { agendamentoId: ag.id } } } });
      itens.push({ id: randomUUID(), empresa_id: E, comando_id: id, tipo: 'servico', profissional_id: prof.id, servico_id: serv.id, duracao_min: 30, quantidade: 1, valor_liquido_centavos: serv.valor_centavos, total_venda_centavos: serv.valor_centavos, comissao_centavos: 0 });
      pagamentos.push({ id: randomUUID(), empresa_id: E, comando_id: id, forma_code: 'pix', valor_centavos: serv.valor_centavos, taxa_total_centavos: 0, taxa_servico_centavos: 0, taxa_gorjeta_centavos: 0 });
    }
  }
  await semear('clientes', clientes);
  await semear('agendamentos', agendamentos);
  await semear('comandos', comandos);
  await semear('comando_itens', itens);
  await semear('comando_pagamentos', pagamentos);
}

const mediana = v => { const s = [...v].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const quartil = (v, q) => { const s = [...v].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))]; };

async function medirPapel(browser, email) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 20000 });
  await p.waitForLoadState('networkidle');
  let coletando = null; let pendentes = 0; let ultimo = 0;
  const inicio = new Map();
  p.on('request', r => { if (coletando && r.url().includes('/api/')) { pendentes++; inicio.set(r, Date.now()); coletando.rotas.push(new URL(r.url()).pathname); } });
  const fim = async r => {
    if (!coletando || !r.url().includes('/api/')) return;
    const agora = Date.now();
    try { const resp = await r.response(); if (resp) coletando.bytes += (await resp.body()).length; } catch { /* sem corpo */ }
    if (process.env.MEDIR_DETALHE && inicio.has(r)) coletando.tempos.push(new URL(r.url()).pathname + ' ' + (agora - inicio.get(r)) + 'ms');
    pendentes--; ultimo = Math.max(ultimo, agora);
  };
  p.on('requestfinished', fim); p.on('requestfailed', r => { if (coletando && r.url().includes('/api/')) { pendentes--; ultimo = Date.now(); } });
  const pronto = () => p.waitForFunction(() => [...document.querySelectorAll('#painelBento .bento-card:not(.hidden) .bento-valor[id]')]
    .every(n => !/…/.test(n.textContent)), null, { timeout: 30000 });
  const amostras = [];
  for (let i = 0; i < AQUECIMENTOS + RODADAS; i++) {
    await p.click('#navAgenda'); await p.waitForLoadState('networkidle'); await sleep(150);
    coletando = { rotas: [], bytes: 0, tempos: [] }; pendentes = 0; ultimo = 0;
    const t0 = Date.now();
    await p.click('#navDashboard');
    await pronto();
    const tFaces = Date.now();
    while (pendentes > 0 || Date.now() - Math.max(ultimo, tFaces) < 120) await sleep(10);
    const t = Math.max(tFaces, ultimo) - t0;
    if (process.env.MEDIR_DETALHE) console.error(email, t, coletando.tempos.join(' | '));
    if (i >= AQUECIMENTOS) amostras.push({ ms: t, n: coletando.rotas.length, bytes: coletando.bytes, rotas: coletando.rotas });
    coletando = null;
  }
  await ctx.close();
  const ms = amostras.map(a => a.ms);
  return {
    papel: email.split('@')[0], rodadas: RODADAS, aquecimentos: AQUECIMENTOS,
    requisicoes: mediana(amostras.map(a => a.n)), bytes: mediana(amostras.map(a => a.bytes)),
    medianaMs: mediana(ms), p25Ms: quartil(ms, 0.25), p75Ms: quartil(ms, 0.75),
    rotas: [...new Set(amostras[0].rotas)].sort()
  };
}

// Rotas da abertura do Painel com os parâmetros que a tela manda (período padrão: este mês até hoje).
function rotasDaAbertura() {
  const hoje = hojeSP(); const inicio = hoje.slice(0, 8) + '01'; const mes = hoje.slice(0, 7);
  return [
    `/api/insights/occupancy?from=${inicio}&to=${hoje}`, '/api/insights/retention', '/api/insights/oportunidades',
    '/api/cockpit', `/api/cockpit/composicao?mes=${mes}`, '/api/cockpit/ritmo', `/api/caixa/fechamento?data=${hoje}`,
    `/api/painel/resumo?inicio=${inicio}&fim=${hoje}`
  ];
}

async function medirRotas(email) {
  const login = await (await fetch(`${API}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'dev12345' }) })).json();
  const headers = { authorization: 'Bearer ' + login.data.access_token };
  for (const rota of rotasDaAbertura()) {
    const ms = []; let status = 0; let bytes = 0;
    for (let i = 0; i < AQUECIMENTOS + RODADAS; i++) {
      const t0 = performance.now();
      const r = await fetch(API + rota, { headers });
      const corpo = await r.arrayBuffer();
      const t = performance.now() - t0;
      status = r.status; bytes = corpo.byteLength;
      if (!r.ok) break;
      if (i >= AQUECIMENTOS) ms.push(t);
    }
    const linha = { papel: email.split('@')[0], rota: rota.split('?')[0], status, bytes };
    if (ms.length) Object.assign(linha, { rodadas: ms.length, medianaMs: Math.round(mediana(ms)), p25Ms: Math.round(quartil(ms, 0.25)), p75Ms: Math.round(quartil(ms, 0.75)) });
    console.log(JSON.stringify(linha));
  }
}

(async () => {
  // MEDIR_CPU_PROF: a API grava o perfil de CPU ao sair (SIGTERM vira saída normal para o perfil ser escrito).
  const prof = process.env.MEDIR_CPU_PROF;
  const argsApi = prof
    ? ['--cpu-prof', '--cpu-prof-dir=' + prof, '-e', `process.on('SIGTERM', () => process.exit(0)); require(${JSON.stringify(path.join(ROOT, 'backend/scripts/dev-memory-api.js'))})`]
    : [path.join(ROOT, 'backend/scripts/dev-memory-api.js')];
  if (MODO_ROTAS) {
    const api = rodar(process.execPath, argsApi, API_ENV);
    try {
      await esperar(API + '/api/health');
      await semearVolume();
      for (const email of ['admin@dev.local', 'recepcao@dev.local']) await medirRotas(email);
    } finally { await parar(api); }
    return;
  }
  const { chromium } = require('playwright');
  const estatico = rodar('python3', ['-I', 'backend/tests/e2e/static-server.py', '--port', '5599', '--connect-extra', API], {});
  const api = rodar(process.execPath, argsApi, API_ENV);
  try {
    await esperar('http://127.0.0.1:5599/index.html'); await esperar(API + '/api/health');
    await semearVolume();
    const browser = await chromium.launch();
    try {
      for (const email of ['admin@dev.local', 'recepcao@dev.local']) console.log(JSON.stringify(await medirPapel(browser, email)));
    } finally { await browser.close(); }
  } finally { await parar(api); await parar(estatico); }
})().catch(e => { console.error(e); process.exit(1); });
