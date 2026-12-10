// E2E (Playwright/Chromium, 390×844, CSP de produção): Cockpit · Atenção financeira (Onda 07A, PR 5).
// Sem mock nos cenários principais: o que a tela mostra é o que GET /api/cockpit/alertas-financeiros calcula
// sobre o backend em memória. Cobre: os 3 blocos (fiado da rede, cashback até 7 dias e repasse da unidade),
// 1 toque para a Ficha do Cliente > Conta e para Ganhos no profissional, falha de rede isolada (o resto do
// Cockpit continua) com "Tentar de novo", e nenhuma consulta nem bloco para recepção e profissional.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');
const { autorizacaoAdmin } = require('./sessao-fixture');
const { abrirFolha } = require('./navegacao');

const WEB = process.env.E2E_WEB || 'http://127.0.0.1:5599';
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const BASE = `${WEB}/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const plantar = async (t, linhas) => {
  const r = await fetch(`${API}/__db/${t}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(linhas) });
  assert.equal(r.status, 200, `plantar ${t}`);
};
const brl = c => 'R$ ' + (Number(c) / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const limpo = s => String(s || '').replace(/\s+/g, ' ').trim();

async function entrar(browser, email) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'America/Sao_Paulo' });
  await ctx.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI || '(inline)'}`));
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(12000);
  p.erros = []; p.esperados = new Set(); p.alertasPedidos = 0;
  p.on('pageerror', e => p.erros.push(e.message));
  p.on('request', r => { if (new URL(r.url()).pathname === '/api/cockpit/alertas-financeiros') p.alertasPedidos++; });
  p.on('response', r => {
    const rota = `${r.status()} ${new URL(r.url()).pathname}`;
    if (r.status() >= 400 && r.url().startsWith(API) && !p.esperados.has(rota)) p.erros.push(rota);
  });
  await p.goto(BASE);
  await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email);
  await p.fill('#loginSenha', 'dev12345');
  await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });
  await p.waitForTimeout(500);
  return p;
}

(async () => {
  // Fixtures: um cliente com fiado (empresa) e um lote de cashback vencendo em 3 dias na unidade; o seed já
  // tem saldo disponível da equipe (repasse). Os números esperados vêm da própria API.
  const [empresa] = await db('empresas'); const [unidade] = await db('unidades');
  const devedor = { id: randomUUID(), empresa_id: empresa.id, nome: 'Fiado Cockpit E2E', ativo: true,
    wallet_balance_cents: '0', debt_balance_cents: '987600', credit_limit_cents: '500000' };
  const comCashback = { id: randomUUID(), empresa_id: empresa.id, nome: 'Cashback Cockpit E2E', ativo: true,
    wallet_balance_cents: '0', debt_balance_cents: '0', credit_limit_cents: '0' };
  await plantar('clientes', [devedor, comCashback]);
  await plantar('client_wallet_ledger', [{ id: randomUUID(), empresa_id: empresa.id, unidade_id: unidade.id, cliente_id: comCashback.id,
    order_id: null, agendamento_id: null, tx_type: 'off_peak_cashback', bucket_type: 'cashback_expiring', amount_cents: '4321',
    balance_after_cents: '4321', expires_at: new Date(Date.now() + 3 * 864e5).toISOString(), reference_ledger_id: null,
    idempotency_key: 'e2e-ckf-' + randomUUID(), created_at: new Date().toISOString(), lot_sequence: '1' }]);
  const r = await (await fetch(`${API}/api/cockpit/alertas-financeiros`, { headers: { authorization: await autorizacaoAdmin(API) } })).json();
  const esperado = r.data.alertas_financeiros;
  console.log('API:', JSON.stringify({ fiado: esperado.fiado_alto.total_centavos, cashback: esperado.cashback_expirando.total_centavos, repasse: esperado.passivo_repasse.total_centavos }));
  assert.equal(esperado.fiado_alto.top[0].cliente_id, devedor.id, 'maior fiado no topo');
  assert.ok(esperado.cashback_expirando.top.some(c => c.cliente_id === comCashback.id));
  assert.ok(Number(esperado.passivo_repasse.total_centavos) > 0, 'seed com repasse');

  const browser = await chromium.launch();
  try {
    const admin = await entrar(browser, 'admin@dev.local');
    await abrirFolha(admin, 'dinheiro');
    await admin.waitForSelector('#ckAlertasFinanceiros:not(.hidden) .ckf-bloco');
    const tela = await admin.$$eval('#ckAlertasFinanceiros [data-ckf-bloco]', bs => bs.map(b => ({
      id: b.dataset.ckfBloco, valor: b.querySelector('.ckf-valor').textContent.replace(/\s/g, ' ').trim(),
      tag: b.querySelector('.ckf-tag').textContent.trim(), itens: b.querySelectorAll('.ckf-item').length,
      alvo: Math.min(...[...b.querySelectorAll('.ckf-item')].map(i => i.getBoundingClientRect().height)),
      tab: getComputedStyle(b.querySelector('.ckf-valor')).fontVariantNumeric })));
    console.log('TELA:', JSON.stringify(tela));
    assert.deepEqual(tela.map(t => [t.id, t.tag]), [['fiado', 'Rede'], ['cashback', 'Unidade'], ['repasse', 'Unidade']]);
    assert.equal(tela[0].valor, brl(esperado.fiado_alto.total_centavos));
    assert.equal(tela[1].valor, brl(esperado.cashback_expirando.total_centavos));
    assert.equal(tela[2].valor, brl(esperado.passivo_repasse.total_centavos));
    assert.ok(tela.every(t => t.alvo >= 44 && /tabular-nums/.test(t.tab)), 'linhas >= 44px e tabular-nums');
    assert.match(limpo(await admin.textContent('[data-ckf-bloco="fiado"]')), /no limite ou acima dele/);

    // 1 toque: fiado → Ficha do Cliente já na aba Conta, com o fiado do cliente.
    await admin.click(`[data-ckf-bloco="fiado"] [data-ckf-cliente="${devedor.id}"]`);
    await admin.waitForSelector('#modalFichaCliente:not(.hidden) #fichaClienteCorpo .fconta-saldos');
    assert.equal(await admin.getAttribute('#fichaClienteTabs [data-ficha-cl-tab="conta"]', 'aria-selected'), 'true', 'aba Conta');
    assert.match(limpo(await admin.innerText('#fichaClienteCorpo .fconta-saldos')), /Fiado da empresa R\$ 9\.876,00/);
    await admin.click('#modalFichaCliente .modal-fechar');

    // 1 toque: cashback → Ficha do Cliente > Conta do cliente com o lote.
    await admin.click(`[data-ckf-bloco="cashback"] [data-ckf-cliente="${comCashback.id}"]`);
    await admin.waitForSelector('#modalFichaCliente:not(.hidden) #fichaClienteCorpo .fconta-saldos');
    assert.match(limpo(await admin.innerText('#fichaClienteCorpo .fconta-saldos')), /A expirar R\$ 43,21/);
    await admin.click('#modalFichaCliente .modal-fechar');

    // 1 toque: repasse → Ganhos já no profissional de maior saldo.
    const topProf = esperado.passivo_repasse.top[0].professional_id;
    await admin.click(`[data-ckf-bloco="repasse"] [data-ckf-prof="${topProf}"]`);
    await admin.waitForSelector('#tab-metas:not(.hidden)');
    await admin.waitForFunction(id => document.getElementById('ganhosProfissional')?.value === id, topProf);

    await admin.waitForSelector('#mgDrawer[open]');
    await admin.click('[data-mg-close]');

    // Falha de rede só nos alertas: o resto do Cockpit segue; "Tentar de novo" recupera.
    admin.esperados.add('503 /api/cockpit/alertas-financeiros');
    await admin.route('**/api/cockpit/alertas-financeiros', rota => rota.fulfill({ status: 503,
      json: { ok: false, error: { code: 'ONDA05_UNAVAILABLE', message: 'indisponível' } } }), { times: 1 });
    await admin.click('#navDashboard');
    await abrirFolha(admin, 'dinheiro');
    await admin.waitForSelector('#ckAlertasFinanceiros .ckf-erro');
    assert.ok(await admin.locator('#ckCards .ck-card').count() > 0, 'os indicadores do Cockpit continuam');
    await admin.click('#ckAlertasFinanceiros [data-ckf-retry]');
    await admin.waitForSelector('#ckAlertasFinanceiros [data-ckf-bloco="fiado"]');

    // Recepção e profissional: sem Cockpit financeiro, sem consulta aos alertas e sem bloco.
    for (const email of ['recepcao@dev.local', 'profissional@dev.local']) {
      const p = await entrar(browser, email);
      if (await p.isVisible('#bentoDinheiro')) await abrirFolha(p, 'dinheiro');
      assert.equal(p.alertasPedidos, 0, `${email}: nenhuma consulta aos alertas financeiros`);
      assert.equal(await p.locator('#ckAlertasFinanceiros .ckf-bloco').count(), 0, `${email}: nenhum bloco`);
      assert.deepEqual(await p.evaluate(() => window.__csp), [], `${email}: sem CSP`);
      assert.deepEqual(p.erros, [], `${email}: sem erro`);
    }
    assert.deepEqual(await admin.evaluate(() => window.__csp), [], 'admin: sem CSP');
    assert.deepEqual(admin.erros, [], 'admin: sem erro de página ou HTTP');
    assert.ok(await admin.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'sem rolagem lateral');
    console.log('OK painel-alertas-financeiros: 3 blocos = API, 1 toque para Conta e Ganhos, falha isolada, sem vazamento');
  } finally {
    await browser.close();
  }
})().catch(e => { console.error('E2E FALHOU', e); process.exitCode = 1; });
