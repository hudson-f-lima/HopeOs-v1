// E2E (Playwright/Chromium, 390×844, CSP de produção) da D-099: contagem cega do caixa para a recepção.
// Roteiro:
//   1) uma comanda de hoje em dinheiro (Barba 40,00 + gorjeta 10,00 = 50,00 na gaveta);
//   2) recepção abre o caixa: sem seletor de período, sem esperado na tela nem no JSON, sem /caixa/periodo;
//   3) digita 45,00 e fecha sem justificativa → o servidor recusa (sem dizer o valor) e o foco vai para a justificativa;
//   4) com a justificativa, fecha e vê "Conferido: diferença" de −5,00 (esperado 50,00, contado 45,00);
//   5) o admin vê o alerta em "Precisa de você" com quem fechou, o valor e a justificativa, e vê o esperado no caixa.
// Uso: node backend/tests/e2e/run-all.js caixa-cego
const { autorizacaoAdmin } = require('./sessao-fixture');
const { chromium } = require('playwright');
const { abrirFolha } = require('./navegacao');
const API = 'http://127.0.0.1:3399';
const APP = `http://127.0.0.1:5599/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const preparar = async (path, body) => fetch(`${API}/api${path}`, { method: 'POST', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`); if (!ok) falhas.push(rotulo); };
const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const texto = s => String(s || '').replace(/\s+/g, ' ').trim();

async function entrar(b, email) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI || '(inline)'}`)); });
  const p = await ctx.newPage();
  p.erros = []; p.respostas = []; p.consultas = [];
  p.on('pageerror', e => p.erros.push(e.message));
  p.on('response', async r => {
    const u = new URL(r.url());
    if (r.status() >= 400 && !(r.status() === 422 && u.pathname === '/api/caixa/fechamentos')) p.erros.push(`${r.status()} ${u.pathname}`);
    if (u.pathname.startsWith('/api/caixa/')) { p.consultas.push(r.request().method() + ' ' + u.pathname); try { p.respostas.push({ rota: u.pathname, status: r.status(), corpo: await r.text() }); } catch (_) { /* sem corpo */ } }
  });
  await p.goto(APP); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
  return p;
}

(async () => {
  await preparar('/formas-pagamento', { code: 'dinheiro', label: 'Dinheiro' });
  const barba = (await db('servicos')).find(s => s.nome === 'Barba'); const ana = (await db('profissionais')).find(p => p.nome === 'Ana');
  const c1 = await preparar('/checkout/close', { data: hoje, idempotencyKey: 'e2e-cego-1', itens: [{ tipo: 'servico', servicoId: barba.id, profissionalId: ana.id }], payments: [{ formaCode: 'dinheiro', valorCentavos: 5000 }], gorjetaCentavos: 1000 });
  confere('comanda de preparo (50,00 em dinheiro)', c1.ok === true, JSON.stringify(c1.error || ''));

  const b = await chromium.launch();
  // ---- Recepção: conta às cegas ----
  const r = await entrar(b, 'recepcao@dev.local');
  await r.click('#navDashboard'); await r.waitForTimeout(500);
  await abrirFolha(r, 'caixa'); await r.waitForSelector('#caixaContagemCega', { timeout: 8000 });
  confere('recepção: seletor de período escondido', !(await r.isVisible('#caixaPeriodo')));
  confere('recepção: sem "Dinheiro esperado" nem diferença antes de fechar', (await r.locator('#caixaEsperado, #caixaDiferenca, #caixaBruto').count()) === 0, texto(await r.textContent('#caixaResultado')));
  confere('recepção: a tela não mostra 50,00', !/50,00/.test(await r.textContent('#caixaResultado')));
  const leituras = r.respostas.filter(x => x.rota === '/api/caixa/fechamento');
  confere('recepção: o JSON do servidor não traz esperado, total nem forma', leituras.length > 0 && leituras.every(x => !/esperado|totalBruto|porForma|diferenca/.test(x.corpo)), String(leituras.length));
  confere('recepção: nunca consulta /caixa/periodo', !r.consultas.some(c => c.includes('/caixa/periodo')), JSON.stringify(r.consultas));
  confere('recepção: o cartão Caixa mostra a situação, sem valor', /Aberto|Fechado/.test(await r.textContent('#bentoCaixaValor')), texto(await r.textContent('#bentoCaixaValor')));

  await r.fill('#caixaContado', '45,00');
  await r.click('#btnFecharCaixa'); await r.click('#confirm-action-ok');
  await r.waitForFunction(() => /justificativa/i.test(document.getElementById('caixaFechamentoMsg').textContent), null, { timeout: 8000 });
  const recusa = texto(await r.textContent('#caixaFechamentoMsg'));
  confere('recepção: sem justificativa o servidor recusa sem dizer o valor', !/5,00|50,00|45,00/.test(recusa) && (await db('caixa_fechamentos')).length === 0, recusa);
  confere('recepção: o foco vai para a justificativa', await r.evaluate(() => document.activeElement && document.activeElement.id === 'caixaJustificativa'));

  await r.fill('#caixaJustificativa', 'Troco dado a mais <b>às 15h</b>');
  await r.click('#btnFecharCaixa'); await r.click('#confirm-action-ok');
  await r.waitForSelector('#caixaConferido', { timeout: 8000 });
  confere('recepção: depois de fechar vê "Conferido: diferença" de −5,00', await r.getAttribute('#caixaConferido', 'data-diferenca') === '-500' && /Conferido: diferença/.test(await r.textContent('#caixaConferido')), texto(await r.textContent('#caixaConferido')));
  confere('recepção: depois de fechar vê o esperado gravado (50,00)', await r.getAttribute('#caixaEsperado', 'data-esperado') === '5000');
  confere('recepção: a justificativa aparece como texto (escapeHtml)', (await r.locator('#caixaJustificativaGravada b').count()) === 0 && /<b>às 15h<\/b>/.test(await r.textContent('#caixaJustificativaGravada')));
  confere('recepção: mensagem "Conferido" no fechamento', /Conferido: diferença/.test(await r.textContent('#caixaFechamentoMsg')), texto(await r.textContent('#caixaFechamentoMsg')));
  const gravados = await db('caixa_fechamentos');
  confere('fechamento gravado com esperado do servidor, diferença e justificativa', gravados.length === 1 && gravados[0].esperado_dinheiro_centavos === 5000 && gravados[0].diferenca_centavos === -500 && gravados[0].observacao === 'Troco dado a mais <b>às 15h</b>', JSON.stringify(gravados.map(f => [f.esperado_dinheiro_centavos, f.diferenca_centavos, f.observacao])));
  confere('recepção: sem erro de página, 4xx/5xx inesperado nem violação de CSP', !r.erros.length && !(await r.evaluate(() => window.__csp.length)), JSON.stringify(r.erros));

  // ---- Admin: vê o alerta e o esperado ----
  const a = await entrar(b, 'admin@dev.local');
  await a.click('#navDashboard'); await a.waitForTimeout(500);
  const alerta = a.locator(`#precisaLista [data-pendencia="diferenca_caixa:${hoje}"]`);
  await alerta.waitFor({ state: 'attached', timeout: 10000 }).catch(() => {});
  const txt = texto(await alerta.textContent().catch(() => ''));
  confere('admin: diferença vira item em "Precisa de você" com valor, quem fechou e justificativa', (await alerta.count()) === 1 && /falta de R\$ 5,00/.test(txt) && /Recepção Dev/.test(txt) && /às 15h/.test(txt), txt);
  confere('admin: a justificativa no alerta também é texto', (await alerta.locator('b').count()) === 0);
  await abrirFolha(a, 'caixa'); await a.waitForSelector('#caixaEsperado', { timeout: 8000 });
  confere('admin: vê o esperado e o seletor de período', await a.getAttribute('#caixaEsperado', 'data-esperado') === '5000' && await a.isVisible('#caixaPeriodo'));
  confere('admin: sem erro de página, 4xx/5xx nem violação de CSP', !a.erros.length && !(await a.evaluate(() => window.__csp.length)), JSON.stringify(a.erros));
  await b.close();
  if (falhas.length) { console.log(`\n${falhas.length} falha(s): ${falhas.join('; ')}`); process.exit(1); }
  console.log('\ncaixa-cego: tudo certo.');
})().catch(err => { console.error(err); process.exit(1); });
