// E2E (Playwright/Chromium): a PWA funciona sob a CSP do render.yaml sem nenhuma
// violação, com tipografia Inter local (self-hosted), 0 requisições externas e
// funcionamento offline após instalação do Service Worker.
// Requer: node backend/scripts/dev-memory-api.js + PWA servida por
// backend/tests/e2e/static-server.py (que injeta os headers do render.yaml).
// Uso: NODE_PATH=$(npm root -g) node backend/tests/e2e/csp.e2e.js
const { chromium } = require('playwright');
const { irParaConta, irParaGestao } = require('./navegacao');
const BASE = 'http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api';
const ORIGENS_PERMITIDAS = new Set(['http://127.0.0.1:5599', 'http://127.0.0.1:3399']);

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  // Registra violações antes de qualquer script da página rodar.
  await ctx.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI || '(inline)'}`));
  });
  // Rede estrita: nenhuma tentativa de saída para origem externa (incl. Google Fonts) é tolerada.
  const origensExternas = [];
  await ctx.route('**/*', route => {
    const url = route.request().url();
    if (/^https?:\/\//.test(url)) {
      const origin = new URL(url).origin;
      if (!ORIGENS_PERMITIDAS.has(origin)) {
        origensExternas.push(url);
        return route.abort('blockedbyclient');
      }
    }
    return route.continue();
  });
  const p = await ctx.newPage();
  const errs = []; const cspConsole = [];
  let fonteLocalOk = false;
  p.on('response', r => {
    if (r.url().includes('/fonts/InterVariable.woff2') && r.status() === 200) fonteLocalOk = true;
  });
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => {
    if (/Content Security Policy/i.test(m.text())) cspConsole.push(m.text());
    else if (m.type() === 'error' && !/40[0-9]|Failed to load/.test(m.text())) errs.push(m.text());
  });

  const resp = await p.goto(BASE);
  const csp = resp.headers()['content-security-policy'] || '';
  const cspFonteLocal = /font-src\s+'self'(?:;|$)/.test(csp) && !/fonts\.googleapis\.com|fonts\.gstatic\.com/i.test(csp);
  console.log('CSP no documento:', Boolean(csp), '| frame-ancestors none:', csp.includes("frame-ancestors 'none'"), '| font-src self sem Google Fonts:', cspFonteLocal);
  if (!csp || !cspFonteLocal) process.exitCode = 1;

  await p.waitForSelector('#loginScreen:not(.hidden)');
  const fonteCarregada = await p.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts].some(f => f.family.replace(/['"]/g, '') === 'Inter' && f.status === 'loaded');
  });
  await p.fill('#loginEmail', 'admin@dev.local'); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(1200);
  await p.click('#fab'); await p.waitForTimeout(500); await p.click('#btnCancelarNovoAgendamento'); await p.waitForTimeout(300);
  await p.click('#navCheckout'); await p.waitForSelector('#comandasHome');
  await p.click('#btnNovaComanda'); await p.click('#coTileCliente'); await p.waitForSelector('#coBuscaCliente'); await p.keyboard.press('Escape');
  await p.click('#navDashboard'); await p.waitForTimeout(1200);
  await irParaGestao(p);
  for (const entrada of await p.locator('#tab-gestao .subtab-btn:visible').all()) {
    await entrada.click(); await p.waitForSelector('#sheetGestao:not(.hidden)');
    await p.click('#btnFecharGestao'); await p.waitForSelector('#sheetGestao', { state: 'hidden' });
  }
  await irParaConta(p); await p.click('#btnFecharConta');
  await p.click('#navAgenda'); await p.waitForTimeout(600);
  if (await p.isVisible('#btnAgendaLembretes')) {
    await p.click('#btnAgendaLembretes'); await p.waitForSelector('#lembretesDialog[open]');
    await p.click('#btnFecharLembretes');
  }
  const sw = await p.evaluate(() => navigator.serviceWorker ? navigator.serviceWorker.getRegistrations().then(r => r.length) : -1);
  await p.waitForFunction(() => /^[a-f0-9]{16}$/.test((document.getElementById('appVersao') || {}).textContent || ''), null, { timeout: 8000 }).catch(() => {});
  const versaoNaTela = await p.evaluate(() => (document.getElementById('appVersao') || {}).textContent || '');
  console.log('VERSÃO NA TELA:', versaoNaTela);
  if (!/^[a-f0-9]{16}$/.test(versaoNaTela)) { console.log('ERROS: ["versão do app não aparece na tela"]'); process.exitCode = 1; }
  console.log('AVISO DE ATUALIZAÇÃO oculto no início:', await p.evaluate(() => document.getElementById('bannerAtualizacao').classList.contains('hidden')));
  console.log('SERVICE WORKER registrado:', sw, '| fonte local Inter carregada:', fonteLocalOk && fonteCarregada, '| origens externas:', origensExternas.length);
  if (!(fonteLocalOk && fonteCarregada) || origensExternas.length) process.exitCode = 1;
  const antesDoLogout = await p.evaluate(() => window.__csp);
  await p.click('#navAvatar'); await p.click('#btnLogout');
  await p.waitForSelector('#loginScreen:not(.hidden)');

  // Verifica cache offline da fonte no Service Worker e recarga offline sem origem externa.
  const fonteNoCacheSw = await p.evaluate(async () => {
    const keys = await caches.keys();
    for (const k of keys) {
      if (!k.startsWith('hope-os-shell-')) continue;
      const c = await caches.open(k);
      const itens = await c.keys();
      if (itens.some(req => req.url.endsWith('/fonts/InterVariable.woff2'))) return true;
    }
    return false;
  });
  await ctx.setOffline(true);
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForSelector('#loginScreen:not(.hidden), #fatalError:not(.hidden)', { timeout: 10000 });
  const fonteOffline = await p.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts].some(f => f.family.replace(/['"]/g, '') === 'Inter' && f.status === 'loaded');
  });
  await ctx.setOffline(false);
  console.log('FONTE NO CACHE SW:', fonteNoCacheSw, '| INTER OFFLINE:', fonteOffline, '| ORIGENS EXTERNAS:', JSON.stringify(origensExternas));
  if (!fonteNoCacheSw || !fonteOffline || origensExternas.length) process.exitCode = 1;

  // O logout e a recarga offline zeram window.__csp: soma as leituras.
  const violacoes = [...antesDoLogout, ...await p.evaluate(() => window.__csp), ...cspConsole];
  console.log('VIOLAÇÕES CSP:', JSON.stringify(violacoes)); if (violacoes.length) process.exitCode = 1;
  console.log('ERROS:', JSON.stringify(errs)); if (errs.length) process.exitCode = 1;

  // Controles negativos: (1) script inline bloqueado e detectado; (2) folha de fonte externa bloqueada pela CSP.
  await p.evaluate(() => {
    const s = document.createElement('script'); s.textContent = 'window.__inline = 1'; document.body.appendChild(s);
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'https://fonts.googleapis.com/css2?family=Inter'; document.head.appendChild(l);
  });
  await p.waitForTimeout(300);
  const controle = await p.evaluate(() => ({
    bloqueadoInline: window.__inline !== 1,
    bloqueadoFonteExterna: window.__csp.some(v => /style-src/i.test(v) && /fonts\.googleapis\.com/i.test(v)),
    vistas: window.__csp.length
  }));
  console.log('CONTROLE NEGATIVO (inline + fonte externa bloqueados e detectados):', controle.bloqueadoInline && controle.bloqueadoFonteExterna && controle.vistas >= 2);
  if (!(controle.bloqueadoInline && controle.bloqueadoFonteExterna && controle.vistas >= 2)) process.exitCode = 1;
  await b.close();
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
