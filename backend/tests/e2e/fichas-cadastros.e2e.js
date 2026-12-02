// E2E (Playwright/Chromium, 390x844, CSP de produção):
// Etapa 1B — Ficha Inteligente do Cliente + Ficha Unificada do Colaborador (4 abas).
// Valida:
//   1) Admin vê ficha completa do cliente (próximo horário, faltas, total gasto/ticket) e edita com refresh ao vivo;
//   2) Admin abre ficha unificada do colaborador com 4 abas (Perfil, Serviços, Escala, Acesso) e edita/navega;
//   3) Recepção vê ficha do cliente SEM financeiro (Q5) e ficha do colaborador SEM aba Acesso / edição (Q7);
//   4) Zero violações de CSP, zero erros HTTP/JS e zero rolagem lateral no celular.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');

const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const WEB = process.env.E2E_WEB || 'http://127.0.0.1:5599';
const BASE = `${WEB}/index.html?apiBase=${API}/api`;
const HOJE = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

const db = async t => {
  const r = await fetch(`${API}/__db/${t}`);
  assert.equal(r.status, 200);
  return r.json();
};

const plantar = async (t, linhas) => {
  const r = await fetch(`${API}/__db/${t}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(linhas)
  });
  assert.equal(r.status, 200);
};

async function entrar(browser, email) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'America/Sao_Paulo' });
  await ctx.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI || '(inline)'}`));
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(12000);
  p.erros = [];
  p.on('pageerror', e => p.erros.push(e.message));
  p.on('response', r => {
    if (r.status() >= 400 && r.url().startsWith(API)) p.erros.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
  await p.goto(BASE);
  await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email);
  await p.fill('#loginSenha', 'dev12345');
  await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });
  return p;
}

(async () => {
  const [empresas, clientes, profs] = await Promise.all([db('empresas'), db('clientes'), db('profissionais')]);
  const empresa = empresas[0];
  const cliente = clientes.find(c => c.nome === 'Cliente Teste');
  const ana = profs.find(p => p.nome === 'Ana');
  assert.ok(empresa && cliente && ana, 'fixtures do seed presentes');

  // Planta 1 comanda fechada de R$ 60,00 para testar bloco financeiro (admin vê, recepção não).
  await plantar('comandos', [{
    id: randomUUID(), empresa_id: empresa.id, cliente_id: cliente.id,
    data: HOJE, hora: '09:30:00', status: 'fechado',
    itens_liquidos_centavos: 6000, total_recebido_centavos: 6000
  }]);

  const browser = await chromium.launch();
  try {
    // ---- 1) Admin: Ficha do Cliente + Ficha Unificada do Colaborador (4 abas) ----
    const admin = await entrar(browser, 'admin@dev.local');
    await admin.click('#navGestao');
    await admin.click('[data-subtab="clientes"]');
    await admin.locator(`#listClientes [data-id="${cliente.id}"] button[data-action="ficha-cliente"]`).click();
    await admin.waitForSelector('#modalFichaCliente:not(.hidden)');
    await admin.waitForSelector('#fichaClienteCorpo .ficha-kpis');

    const textoFichaAdmin = await admin.locator('#fichaClienteCorpo').innerText();
    assert.match(textoFichaAdmin, /Próximo horário/i);
    assert.match(textoFichaAdmin, /2 falta\(s\)/);
    assert.match(textoFichaAdmin, /Total gasto/i);
    assert.match(textoFichaAdmin, /60,00/);
    assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);

    // Editar cliente a partir da ficha atualiza a ficha ao vivo.
    await admin.click('#fichaClienteCorpo [data-ficha-cl="editar"]');
    await admin.waitForSelector('#modalCliente:not(.hidden)');
    await admin.fill('#clWhatsapp', '11 98888-7777');
    await admin.click('#btnSalvarCliente');
    await admin.waitForSelector('#modalCliente.hidden', { state: 'attached' });
    await admin.waitForFunction(() => /11 98888-7777/.test(document.getElementById('fichaClienteCorpo').textContent));
    await admin.click('#modalFichaCliente .modal-fechar');
    await admin.click('#btnFecharGestao');

    // Ficha Unificada do Colaborador (Ana)
    await admin.click('[data-subtab="profissionais"]');
    await admin.locator(`#listProfissionais [data-id="${ana.id}"] button[data-action="ficha-profissional"]`).click();
    await admin.waitForSelector('#modalFichaProfissional:not(.hidden)');
    assert.equal(await admin.isVisible('#fichaProfTabs [data-ficha-tab="acesso"]'), true);
    assert.equal(await admin.isVisible('#fichaProfPerfilForm'), true);

    // Aba Perfil: edição inline
    await admin.fill('#fpWhatsapp', '11 97777-1111');
    await admin.click('#btnFichaProfSalvar');
    await admin.waitForFunction(() => /11 97777-1111/.test(document.getElementById('fichaProfHeader').textContent));

    // Aba Serviços: lista + abrir modal de vínculos
    await admin.click('#fichaProfTabs [data-ficha-tab="servicos"]');
    const textoServ = await admin.locator('#fichaProfPainel').innerText();
    assert.match(textoServ, /Corte/);
    assert.match(textoServ, /Barba/);
    await admin.click('#fichaProfPainel [data-ficha-pf="editar-servicos"]');
    await admin.waitForSelector('#modalVinculos:not(.hidden)');
    await admin.click('#btnFecharVinculos');

    // Aba Escala: carrega e abre modal de escala semanal
    await admin.click('#fichaProfTabs [data-ficha-tab="escala"]');
    await admin.waitForSelector('#fichaProfPainel [data-ficha-pf="editar-escala"]');
    await admin.click('#fichaProfPainel [data-ficha-pf="editar-escala"]');
    await admin.waitForSelector('#modalEscSemanal:not(.hidden)');
    await admin.click('#btnEscSemanalCancelar');

    // Aba Acesso: mostra conta vinculada da Ana e abre permissões individuais
    await admin.click('#fichaProfTabs [data-ficha-tab="acesso"]');
    await admin.waitForSelector('#fichaProfPainel [data-ficha-pf="editar-permissoes"]');
    assert.match(await admin.locator('#fichaProfPainel').innerText(), /Ana \(profissional\)/);
    await admin.click('#fichaProfPainel [data-ficha-pf="editar-permissoes"]');
    await admin.waitForSelector('#modalPermissoes:not(.hidden)');
    await admin.click('#btnPermCancelar');

    assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
    const cspAdmin = await admin.evaluate(() => window.__csp);
    assert.deepEqual(cspAdmin, []);
    assert.deepEqual(admin.erros, []);

    // ---- 2) Recepção: Q5 (sem financeiro na ficha do cliente) e Q7 (sem aba Acesso nem edição de colaborador) ----
    const recep = await entrar(browser, 'recepcao@dev.local');
    await recep.click('#navGestao');
    await recep.click('[data-subtab="clientes"]');
    await recep.locator(`#listClientes [data-id="${cliente.id}"] button[data-action="ficha-cliente"]`).click();
    await recep.waitForSelector('#modalFichaCliente:not(.hidden)');
    await recep.waitForSelector('#fichaClienteCorpo .ficha-kpis');
    const textoFichaRecep = await recep.locator('#fichaClienteCorpo').innerText();
    assert.match(textoFichaRecep, /11 98888-7777/);
    assert.doesNotMatch(textoFichaRecep, /Total gasto/i, 'recepção não pode ver total gasto (Q5)');
    assert.doesNotMatch(textoFichaRecep, /Ticket médio/i, 'recepção não pode ver ticket médio (Q5)');
    await recep.click('#modalFichaCliente .modal-fechar');
    await recep.click('#btnFecharGestao');

    await recep.click('[data-subtab="profissionais"]');
    await recep.locator(`#listProfissionais [data-id="${ana.id}"] button[data-action="ficha-profissional"]`).click();
    await recep.waitForSelector('#modalFichaProfissional:not(.hidden)');
    assert.equal(await recep.isVisible('#fichaProfTabs [data-ficha-tab="acesso"]'), false, 'recepção não vê aba Acesso (Q7)');
    assert.equal(await recep.locator('#fichaProfPerfilForm').count(), 0, 'perfil de colaborador é somente leitura para recepção');

    await recep.click('#fichaProfTabs [data-ficha-tab="servicos"]');
    const textoServRecep = await recep.locator('#fichaProfPainel').innerText();
    assert.match(textoServRecep, /Corte/);
    assert.doesNotMatch(textoServRecep, /comissão/i, 'recepção não vê comissão do colaborador');

    await recep.click('#fichaProfTabs [data-ficha-tab="escala"]');
    await recep.waitForSelector('#fichaProfPainel .ficha-escala-semana');

    assert.equal(await recep.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
    const cspRecep = await recep.evaluate(() => window.__csp);
    assert.deepEqual(cspRecep, []);
    assert.deepEqual(recep.erros, []);
    console.log('OK fichas-cadastros: Ficha do Cliente (Q5) + Ficha Unificada do Colaborador 4 abas (Q6/Q7), zero CSP/overflow');
  } finally {
    await browser.close();
  }
})().catch(e => { console.error('E2E FALHOU', e); process.exitCode = 1; });
