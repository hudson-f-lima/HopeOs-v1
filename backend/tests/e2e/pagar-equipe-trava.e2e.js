// E2E (Playwright/Chromium): "Pagar a equipe" com a trava do servidor desligada (EQUIPE_PAGAMENTOS_LIBERADOS
// ausente, o padrão de produção). Controle negativo da auditoria #210: a tela mostra o motivo, mantém os
// valores para conferência e esconde as ações de fechar, pagar e estornar; a API recusa com 409 sem gravar.
const { randomUUID } = require('node:crypto');
// Requer: node backend/scripts/dev-memory-api.js (seed padrão, sem a liberação) + PWA em :5599.
const { autorizacaoAdmin } = require('./sessao-fixture');
const { chromium } = require('playwright');
const WEB = process.env.E2E_WEB || 'http://127.0.0.1:5599';
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const BASE = `${WEB}/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const chamar = async (path, body) => {
  const r = await fetch(`${API}/api${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: r.status, json: await r.json() };
};
const hojeSP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`); if (!ok) falhas.push(rotulo); };
const brl = v => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(v) / 100).replace(/\s/g, '');
const tabelas = ['professional_settlement_batches', 'professional_wallet_accounts', 'professional_wallet_ledger', 'professional_advances', 'cash_flow_ledger'];
const estadoFinanceiro = async () => JSON.stringify(await Promise.all(tabelas.map(db)));

(async () => {
  const profs = await db('profissionais');
  const ana = profs.find(p => p.nome === 'Ana');
  const bruno = profs.find(p => p.nome === 'Bruno');
  const unidade = (await db('unidades'))[0];
  const loteId = randomUUID();
  const lotePagoId = randomUUID();
  const liquido = 1800;
  const scope = { empresa_id: ana.empresa_id, unidade_id: unidade.id, professional_id: ana.id };
  // O servidor de memória semeia lotes preexistentes com a flag desligada e sem passar pela rota sob teste.
  const seed = await fetch(`${API}/__db/professional_settlement_batches`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify([
      { ...scope, id: loteId, status: 'approved', period_start: hojeSP, period_end: hojeSP, pure_commission_cents: String(liquido), net_payout_cents: String(liquido) },
      { ...scope, id: lotePagoId, status: 'paid', period_start: '2025-01-05', period_end: '2025-01-11', net_payout_cents: '500', paid_at: '2025-01-12T12:00:00Z' }
    ])
  });
  if (!seed.ok) throw new Error(`Não foi possível semear os lotes (${seed.status}).`);
  const antes = await estadoFinanceiro();

  const b = await chromium.launch();
  try {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
    const p = await ctx.newPage();
    const erros = [];
    p.on('pageerror', e => erros.push(e.message));
    p.on('response', r => { if (r.status() >= 400) erros.push(`${r.status()} ${new URL(r.url()).pathname}`); });
    p.on('console', m => { if (m.type() === 'error' && /Content Security Policy/i.test(m.text())) erros.push('CSP: ' + m.text()); });
    await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
    await p.fill('#loginEmail', 'admin@dev.local'); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
    await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
    await p.click('#navGestao'); await p.click('#navMetas');
    await p.waitForSelector('#btnPagarEquipe:not(.hidden)');
    await p.click('#btnPagarEquipe');
    await p.waitForFunction(() => document.getElementById('pagarEquipe')?.getAttribute('aria-busy') === 'false', null, { timeout: 10000 });
    await p.click('#pePeriodoResumo');
    await p.click(`#pePeriodoCal [data-dia="${hojeSP}"]`); await p.click(`#pePeriodoCal [data-dia="${hojeSP}"]`);
    await p.waitForFunction(() => document.getElementById('pagarEquipe')?.getAttribute('aria-busy') === 'false', null, { timeout: 10000 });
    await p.waitForSelector('#peTrava');
    confere('trava: motivo visível', /não liberados/.test(await p.innerText('#peTrava')));
    confere('trava: linha a pagar visível para conferência', (await p.innerText(`#peLista [data-pe-prof="${ana.id}"]`)).replace(/\s/g, '').includes(brl(liquido)));
    confere('trava: semana por fechar com saldo positivo', /Semana não fechada/.test(await p.innerText(`#peExcecoes [data-pe-prof="${bruno.id}"]`)));
    await p.click('#peHistorico summary');
    await p.waitForSelector(`#peHistoricoLista [data-pe-lote="${lotePagoId}"][data-pe-status="paid"]`);
    confere('trava: ações de fechar, pagar e estornar ausentes', await p.locator('[data-pe-fechar-semana], [data-pe-pagar], #pePagarLote, [data-pe-estornar]').count() === 0);
    confere('trava: 390 sem rolagem horizontal', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await p.locator(`#metasEquipe [data-equipe-prof="${bruno.id}"] button`).click();
    await p.waitForSelector('#mgDrawer[open] #o5ProfDisponivel');
    confere('trava: extrato sem fechamento e com vale disponível', !(await p.isVisible('#mgLote')) && await p.locator('#o5LoteForm').count() === 0 && await p.isVisible('#mgVale'));
    confere('trava: sem erros/CSP na tela', erros.length === 0, JSON.stringify(erros));
  } finally { await b.close(); }

  const periodo = { periodoInicio: hojeSP, periodoFim: hojeSP };
  const revisao = { ...periodo, valorRevisadoCentavos: liquido, lotesRevisados: [{ loteId, profissionalId: ana.id, valorCentavos: liquido }] };
  for (const [acao, caminho, body] of [
    ['fechar semana', `/contas/colaborador/${bruno.id}/fechamentos`, { ...periodo, nfseReferencia: null, idempotencyKey: 'e2e-pt-fechar' }],
    ['pagar pessoa', `/contas/equipe/${ana.id}/pagamentos`, { ...revisao, idempotencyKey: 'e2e-pt-pay' }],
    ['pagar equipe', '/contas/equipe/pagamentos', { ...revisao, idempotencyKey: 'e2e-pt-team' }],
    ['estornar lote', `/contas/equipe/lotes/${lotePagoId}/estorno`, { motivo: 'Teste da trava', idempotencyKey: 'e2e-pt-estorno' }]
  ]) {
    const r = await chamar(caminho, body);
    confere(`API: ${acao} recusado com 409 PAGAMENTOS_NAO_LIBERADOS`, r.status === 409 && r.json.error?.code === 'PAGAMENTOS_NAO_LIBERADOS', JSON.stringify([r.status, r.json.error?.code]));
  }
  confere('API: lotes, contas, vales e ledgers preservados', await estadoFinanceiro() === antes);

  console.log('ERROS:', JSON.stringify(falhas));
  if (falhas.length) process.exitCode = 1;
})().catch(e => { console.error(e); console.log('ERROS:', JSON.stringify([...falhas, String(e.message || e)])); process.exitCode = 1; });
