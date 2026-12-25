// Artefatos isolados, duas origens e prefixo do Pages. Somente API de memória.
const { autorizacaoAdmin } = require('./sessao-fixture');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { readFileSync, existsSync, statSync } = require('node:fs');
const { resolve, extname } = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const { irParaGestao } = require('./navegacao');
const ROOT = resolve(__dirname, '../../..');
const PREFIX = '/HopeOs-v1/';
const BUSINESS = `http://127.0.0.1:5601${PREFIX}`;
const CLIENT = `http://127.0.0.1:5602${PREFIX}`;
const API = 'http://127.0.0.1:3399';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
let oldWorker = true;
const predecessor = `self.addEventListener('install',e=>e.waitUntil(caches.open('hope-os-shell-v1-109-preferencias-painel').then(()=>self.skipWaiting())));self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));`;

async function serve(app, port) {
  const root = resolve(ROOT, 'dist', app);
  const server = createServer((req, res) => {
    const pathname = new URL(req.url, BUSINESS).pathname;
    if (!pathname.startsWith(PREFIX)) { res.writeHead(404).end(); return; }
    const path = pathname.slice(PREFIX.length);
    if (app === 'business' && path === 'fixture.html') { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Upgrade fixture</title>'); return; }
    if (app === 'business' && path === 'service-worker.js' && oldWorker) { res.setHeader('Content-Type', 'text/javascript'); res.setHeader('Cache-Control', 'no-cache'); res.end(predecessor); return; }
    const file = resolve(root, path);
    if (!file.startsWith(root + '/') || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end(); return; }
    res.setHeader('Content-Type', MIME[extname(file)] || 'text/plain');
    res.setHeader('Cache-Control', 'no-cache');
    res.end(readFileSync(file));
  });
  await new Promise((yes, no) => { server.once('error', no); server.listen(port, '127.0.0.1', yes); });
  return server;
}

async function api(path, body) {
  const response = await fetch(API + '/api' + path, { method: body ? 'POST' : 'GET', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  assert.ok(response.ok, `API de preparo ${path}: ${response.status}`);
  return (await response.json()).data;
}

(async () => {
  execFileSync(process.execPath, ['scripts/build-apps.mjs', 'business'], { cwd: ROOT, env: { ...process.env, KORTEX_CLIENT_PUBLIC_URL: CLIENT }, stdio: 'inherit' });
  const servers = [];
  let browser;
  try {
    servers.push(await serve('business', 5601));
    servers.push(await serve('client', 5602));
    const js = await fetch(CLIENT + 'js/agendar.js');
    assert.ok(js.headers.get('content-type').includes('javascript'));
    assert.ok((await js.text()).includes('apiBaseDaUrl'));
    for (const privatePath of ['js/app.js', 'js/ui/agenda.js', 'js/vendor/supabase-2.109.0.js', 'backend/package.json', 'frontend/index.local-prototype.html']) {
      assert.equal((await fetch(CLIENT + privatePath)).status, 404, privatePath);
    }
    const manifest = await (await fetch(CLIENT + 'manifest-cliente.json')).json();
    assert.equal(manifest.id, './meu-horario.html');
    assert.equal(manifest.scope, './');

    browser = await chromium.launch();
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const p = await ctx.newPage();
    const errors = [];
    p.on('pageerror', error => errors.push(error.message));
    await p.goto(BUSINESS + 'fixture.html');
    await p.evaluate(async () => {
      await navigator.serviceWorker.register('./service-worker.js', { scope: './' });
      await navigator.serviceWorker.ready;
      await caches.open('cliente-cache-vizinho');
      localStorage.setItem('m26-storage', 'preservado');
    });
    await p.goto(BUSINESS + 'index.html?apiBase=' + API + '/api');
    await p.fill('#loginEmail', 'admin@dev.local');
    await p.fill('#loginSenha', 'dev12345');
    await p.click('#btnLogin');
    await p.waitForSelector('#appRoot:not(.hidden)');
    const beforeUpgrade = await p.evaluate(async () => {
      const { state } = await import('./js/state.js');
      const { criarRegistroDeFechamentos } = await import('./js/checkout-pending.js');
      const journal = criarRegistroDeFechamentos();
      const payload = {
        clienteId: null, idempotencyKey: 'm26-sintetica',
        itens: [{ tipo: 'servico', servicoId: 'm26-servico-sintetico', profissionalId: 'm26-profissional-sintetico' }],
        payments: [{ formaCode: 'dinheiro', valorCentavos: 1500 }],
        gorjetaCentavos: 0, descontoCentavos: 0
      };
      const started = await journal.iniciar(state.session, payload);
      if (!started.iniciou) throw new Error('Não iniciou pendência pelo contrato real.');
      return { user_id: state.session.user_id, empresa_id: state.session.empresa_id, payload: await journal.ler(state.session) };
    });
    oldWorker = false;
    await p.evaluate(async () => (await navigator.serviceWorker.getRegistration('./')).update());
    await p.waitForFunction(async () => {
      const keys = await caches.keys();
      return keys.includes('hope-os-shell-v1-112-monorepo') && !keys.includes('hope-os-shell-v1-109-preferencias-painel');
    });
    assert.ok(await p.evaluate(async () => (await caches.keys()).includes('cliente-cache-vizinho')));
    assert.equal(await p.evaluate(() => localStorage.getItem('m26-storage')), 'preservado');
    await p.reload();
    await p.waitForSelector('#appRoot:not(.hidden)'); // sessão pré-existente, sem novo login
    const afterUpgrade = await p.evaluate(async () => {
      const { state } = await import('./js/state.js');
      const { criarRegistroDeFechamentos } = await import('./js/checkout-pending.js');
      const journal = criarRegistroDeFechamentos();
      const payload = await journal.ler(state.session);
      if (payload) await journal.confirmar(state.session, payload); // limpeza só da fixture
      return { user_id: state.session.user_id, empresa_id: state.session.empresa_id, payload };
    });
    assert.deepEqual(afterUpgrade, beforeUpgrade, 'sessão e pendência da mesma conta preservadas pela atualização');
    await irParaGestao(p);
    await p.click('#subtabBtnOnline');
    await p.waitForSelector('#onlineEstado a');
    const bookingLink = await p.locator('#onlineEstado a').getAttribute('href');
    assert.equal(new URL(bookingLink).origin, new URL(CLIENT).origin);
    assert.equal(new URL(bookingLink).pathname, PREFIX + 'agendar.html');
    assert.equal(new URL(bookingLink).searchParams.get('s'), 'salao-dev');

    const client = await ctx.newPage();
    const requests = [];
    client.on('pageerror', error => errors.push(error.message));
    client.on('request', request => requests.push(new URL(request.url()).pathname));
    await client.goto(bookingLink);
    await client.waitForSelector('#fluxo:not([hidden])');
    assert.ok(await client.locator('#listaServicos .opcao').count());
    assert.ok(!requests.some(path => /\/js\/(app|auth-sdk)\.js|\/js\/ui\/|\/js\/vendor\//.test(path)), 'cliente não requisita ERP');

    const cliente = await api('/clientes', { nome: 'Cliente M26 Sintético', whatsapp: '11966664329' });
    const profissionais = await api('/profissionais');
    const servicos = await api('/servicos');
    const amanha = new Date(Date.now() + 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    await api('/agenda', { clienteId: cliente.id, servicoId: servicos.find(s => s.nome === 'Barba').id, profissionalId: profissionais.find(p => p.nome === 'Bruno').id, data: amanha, horario: '12:00', permitirConflito: true });
    await p.goto(BUSINESS + 'index.html?apiBase=' + API + '/api');
    await p.waitForSelector('#appRoot:not(.hidden)'); // sessão sobrevive ao reload
    await p.click('#btnAgendaLembretes');
    const row = p.locator('#lembretesConteudo .eq-row', { hasText: 'Cliente M26' });
    await row.waitFor();
    await p.evaluate(() => {
      // Captura o destino; nenhuma mensagem nem navegação externa é feita pelo teste.
      window.open = () => ({ opener: null, location: { set href(value) { window.__m26Zap = value; } } });
    });
    await row.locator('a.lembrete-zap').click();
    await p.waitForFunction(() => !!window.__m26Zap);
    const text = new URL(await p.evaluate(() => window.__m26Zap)).searchParams.get('text');
    const personal = text.match(/https?:\/\/\S+$/)?.[0];
    assert.ok(personal, 'mensagem sintética contém link pessoal absoluto');
    const personalUrl = new URL(personal);
    assert.equal(personalUrl.origin, new URL(CLIENT).origin);
    assert.equal(personalUrl.pathname, PREFIX + 'meu-horario.html');
    assert.equal(personalUrl.searchParams.has('t'), false);
    assert.ok(new URLSearchParams(personalUrl.hash.slice(1)).get('t'));
    await client.goto(personal);
    await client.waitForSelector('#secHorario:not([hidden])');
    assert.deepEqual(errors, []);
    console.log('OK monorepo: origens isoladas, prefixo, links reais, cliente sem ERP, atualização SW e storage preservado');
  } finally {
    await browser?.close();
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
    execFileSync(process.execPath, ['scripts/build-apps.mjs', 'business'], { cwd: ROOT, env: { ...process.env, KORTEX_CLIENT_PUBLIC_URL: '' }, stdio: 'inherit' });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
