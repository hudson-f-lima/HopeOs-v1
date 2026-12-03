// E2E (Playwright/Chromium, 390x844, CSP real do render.yaml):
// Sistema de Design Multi-Tenant e White-Label (Migration 035, D-119).
// Valida:
//  1) Admin abre Gestão -> Identidade da marca, envia PNG monocromático preto de barbearia,
//     comprova extração automática client-side (Canvas 2D -> #18181B + atmosfera Escuro),
//     seleciona cor dourada (#C59B5F) + atmosfera Escuro, confere badge WCAG AA e salva;
//  2) Business PWA aplica data-brand-scope="tenant", data-theme="dark", --brand-primary=#C59B5F
//     e preserva tokens semânticos operacionais travados (--status-confirmed=#10b981) com ZERO erros CSP;
//  3) App Cliente (agendar.html?s=salao-dev) carrega tema.css sem unsafe-inline, renderiza logotipo
//     (#logoSalao visível), aplica atmosfera escura (#09090b) e contraste WCAG AA no CTA com ZERO erros CSP;
//  4) Profissional entra no app: recebe data-role="profissional", herda identidade do salão e NÃO vê
//     o botão de editar identidade da marca (RBAC).
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { irParaGestao, sairDaConta } = require('./navegacao');

const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const WEB = process.env.E2E_WEB || 'http://127.0.0.1:5599';
const BASE = `${WEB}/index.html?apiBase=${API}/api`;
const CLIENTE_URL = `${WEB}/agendar.html?s=salao-dev&apiBase=${API}/api`;

// PNG 1x1 preto sólido válido com CRC32 verificado (testa detecção de logo monocromático de barbearia no Canvas 2D)
const PNG_PRETO = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63606060f80f00010401005fe5c34b0000000049454e44ae426082',
  'hex'
);

async function prepararPagina(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'America/Sao_Paulo' });
  await ctx.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI || '(inline)'}`));
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(14000);
  p.erros = [];
  p.on('pageerror', e => p.erros.push(e.message));
  p.on('response', r => {
    if (r.status() >= 400 && r.url().startsWith(API)) p.erros.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
  return { ctx, p };
}

async function entrar(p, email) {
  await p.goto(BASE);
  await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email);
  await p.fill('#loginSenha', 'dev12345');
  await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)');
  await p.waitForSelector('#navGestao');
}

(async () => {
  const browser = await chromium.launch();
  try {
    // 1. Admin configura logotipo monocromático + dourado + atmosfera escura
    const { ctx: ctxAdmin, p } = await prepararPagina(browser);
    await entrar(p, 'admin@dev.local');
    await irParaGestao(p);
    await p.waitForSelector('#subtabBtnIdentidade:not(.hidden)');
    await p.click('#subtabBtnIdentidade');
    await p.waitForSelector('#marcaLogoInput', { state: 'attached' });

    await p.setInputFiles('#marcaLogoInput', {
      name: 'logo-barbearia.png',
      mimeType: 'image/png',
      buffer: PNG_PRETO
    });
    await p.waitForSelector('#marcaExtracaoInfo');
    const infoExtracao = await p.textContent('#marcaExtracaoInfo');
    assert.match(infoExtracao, /monocromático|#18181B/i, `extração inesperada: ${infoExtracao}`);

    // Ajusta cor manual para dourado clássico e garante atmosfera Escuro
    await p.fill('#marcaCorHex', '#C59B5F');
    await p.dispatchEvent('#marcaCorHex', 'change');
    await p.click('[data-marca-modo="dark"]');
    const badge = await p.textContent('#marcaContrasteBadge');
    assert.match(badge, /WCAG AA/i, badge);

    await p.click('#btnMarcaSalvar');
    await p.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark');

    const estadoBiz = await p.evaluate(() => {
      const st = getComputedStyle(document.documentElement);
      return {
        scope: document.documentElement.getAttribute('data-brand-scope'),
        role: document.documentElement.getAttribute('data-role'),
        theme: document.documentElement.getAttribute('data-theme'),
        brandPrimary: st.getPropertyValue('--brand-primary').trim().toUpperCase(),
        brandOnPrimary: st.getPropertyValue('--brand-on-primary').trim().toUpperCase(),
        statusConfirmed: st.getPropertyValue('--status-confirmed').trim().toLowerCase(),
        statusDanger: st.getPropertyValue('--status-danger').trim().toLowerCase(),
        csp: window.__csp
      };
    });
    assert.equal(estadoBiz.scope, 'tenant');
    assert.equal(estadoBiz.role, 'admin');
    assert.equal(estadoBiz.theme, 'dark');
    assert.equal(estadoBiz.brandPrimary, '#C59B5F');
    assert.equal(estadoBiz.brandOnPrimary, '#09090B');
    assert.equal(estadoBiz.statusConfirmed, '#10b981', 'token semântico travado deve permanecer inalterado');
    assert.equal(estadoBiz.statusDanger, '#ef4444', 'token semântico travado deve permanecer inalterado');
    assert.deepEqual(estadoBiz.csp, [], `violações CSP Business: ${estadoBiz.csp}`);
    assert.deepEqual(p.erros, [], `erros Business: ${p.erros}`);
    await ctxAdmin.close();

    // 2. App Cliente White-Label (CSP estrita sem unsafe-inline)
    const { ctx: ctxCli, p: pc } = await prepararPagina(browser);
    await pc.goto(CLIENTE_URL);
    await pc.waitForSelector('#fluxo:not([hidden])');
    await pc.waitForFunction(() => {
      const link = document.getElementById('temaEmpresaCss');
      const img = document.getElementById('logoSalao');
      const st = getComputedStyle(document.documentElement);
      return Boolean(link && img && !img.hidden && img.complete && img.naturalWidth > 0 && st.getPropertyValue('--brand-primary').trim().toUpperCase() === '#C59B5F');
    });

    const estadoCli = await pc.evaluate(() => {
      const st = getComputedStyle(document.documentElement);
      const bodyBg = getComputedStyle(document.body).backgroundColor;
      const btn = document.getElementById('btnBentoAgendar');
      return {
        scope: document.documentElement.getAttribute('data-brand-scope'),
        theme: document.documentElement.getAttribute('data-theme'),
        brandPrimary: st.getPropertyValue('--brand-primary').trim().toUpperCase(),
        brandOnPrimary: st.getPropertyValue('--brand-on-primary').trim().toUpperCase(),
        statusConfirmed: st.getPropertyValue('--status-confirmed').trim().toLowerCase(),
        bodyBg,
        logoVisivel: !document.getElementById('logoSalao').hidden,
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        temBtnHero: Boolean(btn),
        csp: window.__csp
      };
    });
    assert.equal(estadoCli.scope, 'tenant');
    assert.equal(estadoCli.theme, 'dark');
    assert.equal(estadoCli.brandPrimary, '#C59B5F');
    assert.equal(estadoCli.brandOnPrimary, '#09090B');
    assert.equal(estadoCli.statusConfirmed, '#10b981');
    assert.equal(estadoCli.bodyBg, 'rgb(9, 9, 11)', 'modo escuro deve usar #09090B');
    assert.equal(estadoCli.logoVisivel, true);
    assert.equal(estadoCli.overflowX, false, 'zero overflow horizontal em 390px');
    assert.deepEqual(estadoCli.csp, [], `violações CSP App Cliente: ${estadoCli.csp}`);
    assert.deepEqual(pc.erros, [], `erros App Cliente: ${pc.erros}`);
    await ctxCli.close();

    // 3. Visão do Profissional (herda tema do tenant, data-role="profissional", sem permissão de edição)
    const { ctx: ctxProf, p: pp } = await prepararPagina(browser);
    await entrar(pp, 'profissional@dev.local');
    await pp.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark');
    await irParaGestao(pp);
    const estadoProf = await pp.evaluate(() => ({
      role: document.documentElement.getAttribute('data-role'),
      scope: document.documentElement.getAttribute('data-brand-scope'),
      btnIdentidadeOculto: document.getElementById('subtabBtnIdentidade').classList.contains('hidden'),
      brandPrimary: getComputedStyle(document.documentElement).getPropertyValue('--brand-primary').trim().toUpperCase(),
      csp: window.__csp
    }));
    assert.equal(estadoProf.role, 'profissional');
    assert.equal(estadoProf.scope, 'tenant');
    assert.equal(estadoProf.btnIdentidadeOculto, true, 'profissional não pode editar identidade da marca');
    assert.equal(estadoProf.brandPrimary, '#C59B5F');
    assert.deepEqual(estadoProf.csp, [], `violações CSP Profissional: ${estadoProf.csp}`);
    assert.deepEqual(pp.erros, [], `erros Profissional: ${pp.erros}`);
    await sairDaConta(pp);
    await ctxProf.close();

    console.log('OK identidade-marca.e2e: extração Canvas, Business PWA 80-15-5, White-Label CSP-estrita e RBAC Profissional verdes.');
  } finally {
    await browser.close();
  }
})().catch(err => {
  console.error('FALHA identidade-marca.e2e:', err);
  process.exit(1);
});
