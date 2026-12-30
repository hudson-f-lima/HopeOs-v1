// E2E: a sangria grava, a resposta se perde e a página recarrega (IndexedDB real). A tela mostra
// "Pendente de confirmação" → "Já lançado", sem reenviar sozinha, e um segundo igual sai só com liberação.
// Uso: node backend/tests/e2e/run-all.js caixa-recuperacao
const { chromium } = require('playwright');
const { abrirFolha } = require('./navegacao');
const WEB = process.env.E2E_WEB || 'http://127.0.0.1:5599';
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const falhas = [];
const confere = (nome, ok, extra = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${nome}${extra ? ' | ' + extra : ''}`); if (!ok) falhas.push(nome); };

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'America/Sao_Paulo', serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const erros = []; let posts = 0; let modo = 'normal';
  p.on('pageerror', e => erros.push(e.message));
  p.on('request', r => { if (r.method() === 'POST' && /\/caixa\/(ajustes|fechamentos)$/.test(r.url())) posts++; });
  await p.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(e.violatedDirective)); });
  await p.route(/\/api\/caixa\/(ajustes|fechamentos)/, async rota => {
    const post = rota.request().method() === 'POST';
    if (modo === 'perde' && post) { await rota.fetch(); modo = 'fora'; return rota.abort('connectionreset'); }
    if (modo === 'fora') return rota.abort('connectionreset');
    return rota.continue();
  });
  await p.goto(`${WEB}/index.html?apiBase=${API}/api`); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', 'admin@dev.local'); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  const abrir = async () => { await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.click('#navDashboard'); await abrirFolha(p, 'caixa'); await p.waitForSelector('#caixaAjusteForm:visible'); };
  const estado = (id, e) => p.waitForSelector(`#${id}[data-estado="${e}"]`, { timeout: 8000 });
  const sangria = async () => { await p.selectOption('#caixaAjusteTipo', 'sangria'); await p.fill('#caixaAjusteValor', '50,00'); await p.fill('#caixaAjusteMotivo', 'Depósito <b>banco</b>'); await p.click('#btnLancarAjuste'); };
  await abrir();

  modo = 'perde';
  await sangria(); await estado('caixaPendenteAjuste', 'pendente');
  confere('resposta perdida: pendente, sem afirmar sucesso', (await p.textContent('#caixaAjusteMsg')) === '' && (await db('caixa_ajustes')).length === 1);
  if (process.env.E2E_PRINT) await p.locator('#caixaPendenteAjuste').screenshot({ path: process.env.E2E_PRINT });
  const alturas = await p.$$eval('#caixaPendenteAjuste button', bs => bs.map(x => x.getBoundingClientRect().height));
  confere('botões da pendência com pelo menos 44 px', alturas.length === 2 && alturas.every(h => h >= 43.99), alturas.join());

  modo = 'normal';
  await p.reload(); await abrir(); await estado('caixaPendenteAjuste', 'lancado');
  confere('recarga: já lançado, sem reenvio automático', posts === 1 && (await db('caixa_ajustes')).length === 1, `posts ${posts}`);
  confere('motivo aparece como texto (escapeHtml)', (await p.locator('#caixaPendenteAjuste p b').count()) === 0 && /<b>banco<\/b>/.test(await p.textContent('#caixaPendenteAjuste')));
  await sangria(); await p.waitForFunction(() => /Nada novo foi enviado/.test(document.getElementById('caixaAjusteMsg').textContent));
  confere('com intenção aberta, outra igual não sai', posts === 1);
  await p.click('#caixaPendenteAjuste [data-caixa-acao="entendi"]'); await p.waitForSelector('#caixaPendenteAjuste', { state: 'hidden' });
  await sangria(); await p.waitForFunction(() => document.getElementById('caixaAjusteMsg').textContent === 'Lançado.');
  const linhas = await db('caixa_ajustes');
  confere('segunda sangria igual, liberada pela pessoa, grava com outra chave', linhas.length === 2 && linhas[0].idempotency_key !== linhas[1].idempotency_key);

  // Fechamento: esperado −100,00 (duas sangrias), contado 0 → há diferença, com justificativa.
  modo = 'perde';
  await p.fill('#caixaContado', '1,00'); await p.fill('#caixaJustificativa', 'Conferência de teste');
  await p.click('#btnFecharCaixa'); await p.click('#confirm-action-ok'); await estado('caixaPendenteFechamento', 'pendente');
  modo = 'normal';
  await p.click('#caixaPendenteFechamento [data-caixa-acao="retomar"]');
  await p.waitForFunction(() => /Caixa fechado/.test(document.getElementById('caixaFechamentoMsg').textContent));
  confere('fechamento: reenviar a mesma tentativa confirma sem gravar outro', (await db('caixa_fechamentos')).length === 1);
  await p.reload(); await abrir(); await p.waitForTimeout(500);
  confere('sem pendência depois de resolver', !(await p.isVisible('#caixaPendenteAjuste')) && !(await p.isVisible('#caixaPendenteFechamento')));
  confere('sem erro de página nem violação de CSP', !erros.length && !(await p.evaluate(() => window.__csp.length)), JSON.stringify(erros));
  await b.close();
  if (falhas.length) { console.log(`\n${falhas.length} falha(s): ${falhas.join('; ')}`); process.exit(1); }
  console.log('\ncaixa-recuperacao: tudo certo.');
})().catch(err => { console.error(err); process.exit(1); });
