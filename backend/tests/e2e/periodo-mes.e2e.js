// E2E (Playwright/Chromium, 390×844) do D-088, parte 4, sob a CSP de produção: escolha de mês em Ganhos e
// no resumo de Assinantes.
// Roteiro (admin):
//   1) Ganhos: atalhos "Este mês", "Mês anterior", "Escolher mês"; abre no mês atual; "Mês anterior"
//      consulta o ranking daquele mês (?mes=) e põe o mês no campo que o pagamento de comissão usa;
//      "Escolher mês" abre a grade: o mês seguinte ao atual fica desligado; tocar num mês consulta aquele mês;
//   2) Assinantes (resumo do mês): os mesmos atalhos; "Mês anterior" consulta /assinaturas/relatorio?mes=;
//      depois de redesenhar, o seletor continua marcando o mês escolhido.
const { chromium } = require('playwright');
const { irParaGestao } = require('./navegacao');
const API = 'http://127.0.0.1:3399';
const APP = `http://127.0.0.1:5599/index.html?apiBase=${API}/api`;
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`); if (!ok) falhas.push(rotulo); };
const local = new Date().toLocaleDateString('en-CA');
const mesAtual = local.slice(0, 7);
const mesMais = (m, n) => { const [a, mm] = m.split('-').map(Number); const d = new Date(Date.UTC(a, mm - 1 + n, 1)); return d.toISOString().slice(0, 7); };
const mesAnt = mesMais(mesAtual, -1); const mesProx = mesMais(mesAtual, 1); const doisAtras = mesMais(mesAtual, -2);

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI || '(inline)'}`)); });
  const p = await ctx.newPage();
  const erros = []; const req = [];
  p.on('pageerror', e => erros.push(e.message));
  p.on('response', r => { if (r.status() >= 500) erros.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  p.on('request', r => { const u = new URL(r.url()); if (/\/api\/(gamificacao\/ranking|assinaturas\/relatorio|relatorios\/meus-ganhos)/.test(u.pathname)) req.push(u.pathname + u.search); });
  await p.goto(APP); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', 'admin@dev.local'); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
  const atalhos = raiz => p.$$eval(`${raiz} [data-mes-atalho]`, bs => bs.map(x => x.textContent.trim() + (x.getAttribute('aria-pressed') === 'true' ? '*' : '')));

  // 1) Ganhos.
  await p.click('#navGestao'); await p.click('#navMetas'); await p.waitForSelector('#tab-metas:not(.hidden)'); await p.waitForTimeout(700);
  confere('ganhos: atalhos e abre no mês atual', (await atalhos('#ganhosMesSeletor')).join('|') === 'Este mês*|Mês anterior|Escolher mês' && (await p.inputValue('#ganhosMes')) === mesAtual, (await atalhos('#ganhosMesSeletor')).join('|'));
  await p.click('#ganhosMesSeletor [data-mes-atalho="mesant"]'); await p.waitForTimeout(800);
  confere('"Mês anterior": o campo do mês (usado no pagamento) e a consulta mudam', (await p.inputValue('#ganhosMes')) === mesAnt && req.some(r => r.includes(`mes=${mesAnt}`)), `${await p.inputValue('#ganhosMes')} | ${req.slice(-2).join(' ')}`);
  await p.click('#ganhosMesSeletor [data-mes-atalho="escolher"]');
  if (mesProx.slice(0, 4) === mesAtual.slice(0, 4)) {
    confere('a grade desliga o mês seguinte ao atual', await p.isDisabled(`#ganhosMesSeletor [data-mes="${mesProx}"]`));
  } else console.log('MÊS SEGUINTE: em outro ano, conferência pulada');
  if (!(await p.locator(`#ganhosMesSeletor [data-mes="${doisAtras}"]`).count())) await p.click('#ganhosMesSeletor [data-ano-nav="-1"]');
  const antes = req.length;
  await p.click(`#ganhosMesSeletor [data-mes="${doisAtras}"]`); await p.waitForTimeout(800);
  confere('tocar num mês da grade consulta aquele mês', (await p.inputValue('#ganhosMes')) === doisAtras && req.slice(antes).some(r => r.includes(`mes=${doisAtras}`)), req.slice(antes).join(' '));
  confere('mês fora dos atalhos marca "Escolher mês"', (await atalhos('#ganhosMesSeletor')).join('|') === 'Este mês|Mês anterior|Escolher mês*');

  // 2) Assinantes.
  await irParaGestao(p);
  if (await p.locator('#subtabBtnAssinantes').isVisible()) {
    await p.click('#subtabBtnAssinantes');
    await p.waitForSelector('#assMesSeletor [data-mes-atalho]', { timeout: 8000 });
    confere('assinantes: os mesmos atalhos, no mês atual', (await atalhos('#assMesSeletor')).join('|') === 'Este mês*|Mês anterior|Escolher mês');
    const n = req.length;
    await p.click('#assMesSeletor [data-mes-atalho="mesant"]'); await p.waitForTimeout(900);
    confere('"Mês anterior" consulta o relatório daquele mês', req.slice(n).some(r => r === `/api/assinaturas/relatorio?mes=${mesAnt}`), req.slice(n).join(' '));
    await p.waitForSelector('#assMesSeletor [data-mes-atalho]');
    confere('depois de redesenhar, continua no mês anterior', (await atalhos('#assMesSeletor')).join('|') === 'Este mês|Mês anterior*|Escolher mês', (await atalhos('#assMesSeletor')).join('|'));
  } else confere('assinantes visível para o admin', false);

  await p.screenshot({ path: '/tmp/hopeos-periodo-mes.png' });
  const csp = await p.evaluate(() => window.__csp);
  confere('sem violação de CSP', csp.length === 0, JSON.stringify(csp));
  confere('sem erro de página ou 5xx', erros.length === 0, JSON.stringify(erros));
  await b.close();
  console.log(falhas.length ? `FALHAS: ${falhas.join('; ')}` : 'TUDO OK');
  if (falhas.length) process.exitCode = 1;
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
