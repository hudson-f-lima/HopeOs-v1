// E2E (Playwright/Chromium): "Pagar a equipe" com a trava do servidor desligada (EQUIPE_PAGAMENTOS_LIBERADOS
// ausente, o padrão de produção). Controle negativo da auditoria #210: a tela mostra o motivo, mantém os
// valores para conferência e não oferece Pagar, Pagar equipe nem Estornar; a API recusa com 409 sem gravar.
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

(async () => {
  const servicos = await db('servicos'); const profs = await db('profissionais');
  const barba = servicos.find(s => s.nome === 'Barba');
  const ana = profs.find(p => p.nome === 'Ana');
  const c1 = await chamar('/checkout/close', { data: hojeSP, idempotencyKey: 'e2e-pt-1', itens: [{ tipo: 'servico', servicoId: barba.id, profissionalId: ana.id }], payments: [{ formaCode: 'pix', valorCentavos: 5000 }], gorjetaCentavos: 1000 });
  confere('checkout do seed', c1.json.ok, JSON.stringify(c1.json.error || ''));
  const eco = await chamar('/contas/checkout/ecossistema', { comandoId: c1.json.data.saved.comandoId, idempotencyKey: 'eco:' + c1.json.data.saved.comandoId });
  confere('integração M16 do fechamento', eco.json.ok, JSON.stringify(eco.json.error || ''));
  // Fechar a semana continua permitido (não move caixa); só pagar e estornar ficam travados.
  const fechado = await chamar(`/contas/colaborador/${ana.id}/fechamentos`, { periodoInicio: hojeSP, periodoFim: hojeSP, nfseReferencia: null, idempotencyKey: 'e2e-pt-fechar' });
  confere('fechamento permitido com a trava', fechado.status === 201, String(fechado.status));
  const liquido = fechado.json.data?.batch?.net_payout_cents;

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
    confere('trava: sem Pagar, Pagar equipe nem Estornar', await p.locator('[data-pe-pagar], #pePagarLote, [data-pe-estornar]').count() === 0);
    confere('trava: 390 sem rolagem horizontal', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    confere('trava: sem erros/CSP na tela', erros.length === 0, JSON.stringify(erros));
  } finally { await b.close(); }

  // API: mesma recusa para quem contornar a tela, sem nenhuma saída de caixa.
  const pago = await chamar(`/contas/equipe/${ana.id}/pagamentos`, { periodoInicio: hojeSP, periodoFim: hojeSP, valorRevisadoCentavos: Number(liquido), idempotencyKey: 'e2e-pt-pay' });
  confere('API: pagar recusado 409 PAGAMENTOS_NAO_LIBERADOS', pago.status === 409 && pago.json.error?.code === 'PAGAMENTOS_NAO_LIBERADOS', JSON.stringify([pago.status, pago.json.error?.code]));
  const equipe = await chamar('/contas/equipe/pagamentos', { periodoInicio: hojeSP, periodoFim: hojeSP, valorRevisadoCentavos: Number(liquido), idempotencyKey: 'e2e-pt-team' });
  confere('API: pagar equipe recusado 409', equipe.status === 409 && equipe.json.error?.code === 'PAGAMENTOS_NAO_LIBERADOS');
  confere('API: nenhuma saída de caixa', (await db('cash_flow_ledger')).filter(c => c.direction === 'outflow').length === 0);

  console.log('ERROS:', JSON.stringify(falhas));
  if (falhas.length) process.exitCode = 1;
})().catch(e => { console.error(e); console.log('ERROS:', JSON.stringify([...falhas, String(e.message || e)])); process.exitCode = 1; });
