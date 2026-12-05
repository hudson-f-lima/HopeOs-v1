// Percurso móvel do gestor, com API real sobre o banco em memória do runner.
const { autorizacaoAdmin } = require('./sessao-fixture');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const base = process.env.E2E_BASE || 'http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api';
const api = new URL(base).searchParams.get('apiBase');
const caminho = '/api/cockpit/desempenho';
const requisicao = req => req.method() === 'GET' && new URL(req.url()).pathname === caminho;

async function painel(browser, email) {
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  const consultas = [];
  page.on('request', req => { if (requisicao(req)) consultas.push(req); });
  await page.goto(base);
  await page.fill('#loginEmail', email);
  await page.fill('#loginSenha', 'dev12345');
  await page.click('#btnLogin');
  await page.click('#navDashboard');
  await page.waitForTimeout(600);
  // D-089: o acesso fica na folha Dinheiro (D-071: no topo, fora das análises). Abre pelo teclado.
  if (await page.isVisible('#bentoDinheiro')) {
    await page.locator('#bentoDinheiro').focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('#folhaDinheiro:not(.hidden)');
  }
  page.atalhoNaFolha = await page.evaluate(() => document.getElementById('folhaDinheiro').contains(document.getElementById('btnAbrirDesempenho'))
    && !document.getElementById('btnAbrirDesempenho').classList.contains('hidden'));
  assert.equal(consultas.length, 0, 'abrir o Painel e a folha não consulta desempenho');
  return { page, consultas };
}

async function preparar() {
  const origem = new URL(api).origin;
  const [servicos, profissionais, clientes] = await Promise.all(['servicos', 'profissionais', 'clientes']
    .map(async tabela => (await fetch(origem + '/__db/' + tabela)).json()));
  const post = async (path, body) => {
    const res = await fetch(api + path, { method: 'POST', headers: { authorization: await autorizacaoAdmin(origem), 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await res.json()).ok, true, path);
  };
  await post('/formas-pagamento', { code: 'dinheiro', label: 'Dinheiro' });
  const data = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date());
  for (const id of ['primeira', 'segunda']) {
    await post('/checkout/close', { data, clienteId: clientes[0].id, idempotencyKey: 'desempenho-' + id,
      itens: [{ tipo: 'servico', servicoId: servicos.find(s => s.nome === 'Barba').id, profissionalId: profissionais.find(p => p.nome === 'Ana').id }],
      payments: [{ formaCode: 'dinheiro', valorCentavos: 4000 }] });
  }
}

(async () => {
  await preparar();
  const browser = await chromium.launch();
  try {
    const { page, consultas } = await painel(browser, 'admin@dev.local');
    assert.equal(page.atalhoNaFolha, true, 'Desempenho do salão na folha Dinheiro');
    const abrir = page.getByRole('button', { name: 'Desempenho do salão', exact: true });
    await abrir.focus();
    // Queda de rede antes da leitura, seguida de uma nova consulta autorizada. A falha é simulada
    // na própria página (o fetch rejeita com TypeError, como numa queda real), e não com
    // page.route: no CI de 25/11 o bloqueio da rota não pegou a requisição, que chegou ao
    // servidor e respondeu 200, e o teste esperou um botão que nunca aparece.
    await page.evaluate(() => {
      const original = window.fetch;
      window.__tentativasDesempenho = 0;
      window.fetch = function (url, ...resto) {
        if (/\/api\/cockpit\/desempenho(?:\?|$)/.test(String(url)) && window.__tentativasDesempenho++ === 0) {
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return original.call(this, url, ...resto);
      };
    });
    await page.keyboard.press('Enter');
    const tentar = page.locator('#btnRecarregarDesempenho');
    await tentar.waitFor({ state: 'visible' });
    const resposta = page.waitForResponse(r => requisicao(r.request()) && r.status() === 200);
    await tentar.click();
    const dados = (await (await resposta).json()).data;
    assert.equal(dados.faturamentoCentavos, 8000);
    assert.equal(dados.comandas, 2);
    assert.equal(dados.ticketMedioCentavos, 4000);
    assert.equal(dados.visitasIdentificadas, 1);
    assert.equal(dados.clientesFieis, 0);
    await page.locator('#desempenhoParteHora').waitFor({ state: 'visible' });
    await page.waitForFunction(() => /80,00/.test(document.getElementById('desempenhoIndicadores').innerText));
    assert.match(await page.locator('#desempenhoIndicadores').innerText(), /40,00/);
    assert.ok(await page.locator('#desempenhoPeriodo').innerText());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    assert.equal(await page.evaluate(() => window.__tentativasDesempenho), 2, 'uma falha e uma leitura após tentar novamente');
    assert.equal(consultas.length, 1, 'só a leitura depois de tentar novamente chega à rede');
    assert.equal(await page.locator('#desempenhoIndicadores [data-indicador]').count(), 6);
    const grafico = page.locator('#desempenhoGraficoComposicao figure');
    assert.equal(await grafico.count(), 0);
    const leituraGrafico = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/graficoComposicao.js') && r.ok());
    await page.click('#btnVerResultadoFinanceiro');
    assert.equal(await page.locator('#dobraResultadoFinanceiro').evaluate(n => n.open), true);
    assert.match(await page.locator('#desempenhoComposicao').innerText(), /Parte do salão/);
    assert.equal(consultas.length, 1, 'a composição reutiliza a leitura do período');
    await leituraGrafico;
    await grafico.waitFor();
    assert.equal(consultas.length, 1, 'carregar o gráfico não consulta a API');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 320, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));

    await page.setViewportSize({ width: 390, height: 844 });
    const seletor = page.getByRole('combobox', { name: 'Período', exact: true });
    await seletor.focus();
    const [respostaAnterior] = await Promise.all([
      page.waitForResponse(r => requisicao(r.request()) && new URL(r.url()).searchParams.get('mes') === 'anterior'),
      seletor.selectOption('anterior')
    ]);
    assert.equal(respostaAnterior.status(), 200, await respostaAnterior.text());
    const mensal = (await respostaAnterior.json()).data;
    const vespera = new Date(Date.parse(dados.inicio + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
    assert.equal(mensal.fim, vespera);
    assert.equal(mensal.inicio, vespera.slice(0, 7) + '-01');
    await page.locator('#desempenhoIndicadores').waitFor();
    assert.equal(await grafico.count(), 0, 'trocar o período limpa a visualização anterior');
    assert.equal(await page.locator('#desempenhoTicket').innerText(), 'Sem comandas válidas');
    assert.equal(await seletor.evaluate(n => n === document.activeElement), true);
    assert.equal(consultas.length, 2, 'uma leitura para cada seleção de período');
    await page.click('#btnVoltarAnalises');
    assert.equal(await abrir.evaluate(n => n === document.activeElement), true);
    assert.equal(await page.locator('#folhaDinheiro').evaluate(n => !n.classList.contains('hidden')), true, 'voltar reabre a folha Dinheiro');
    const recepcao = await painel(browser, 'recepcao@dev.local');
    assert.equal(await recepcao.page.getByRole('button', { name: 'Desempenho do salão', exact: true }).isVisible(), false);
    assert.equal(recepcao.consultas.length, 0);
    console.log('OK desempenho · abertura sob demanda, falha e recuperação, totais por comanda/visita, teclado, largura móvel e recepção');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
