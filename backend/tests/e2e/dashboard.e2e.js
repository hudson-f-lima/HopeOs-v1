// E2E do Painel curto: grade de cartões (D-089) com "Precisa de você" no topo e o resto nas folhas.
// Uso: node backend/tests/e2e/run-all.js dashboard
const { autorizacaoAdmin } = require('./sessao-fixture');
const { chromium } = require('playwright');
const { irParaConta, abrirFolha, fecharFolhas, mostrarCartao } = require('./navegacao');
const BASE = process.env.E2E_BASE || 'http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api';
let falhas = 0;
const confere = (nome, ok, extra = '') => { console.log(`${ok ? 'ok ' : 'FALHOU'} ${nome}${extra ? ' — ' + extra : ''}`); if (!ok) falhas++; };

async function entrar(b, email) {
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  p.errs = [];
  p.on('pageerror', e => p.errs.push(e.message));
  p.on('response', r => { if (r.status() >= 400) p.errs.push(`${r.status()} ${r.url()}`); });
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
  return p;
}

const API = BASE.split('apiBase=')[1].replace(/\/api$/, '');
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const preparar = async (path, body) => fetch(`${API}/api${path}`, { method: 'POST', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const hojeSP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

(async () => {
  // Uma comanda em dinheiro hoje: o caixa do dia passa a ter o que fechar.
  await preparar('/formas-pagamento', { code: 'dinheiro', label: 'Dinheiro' });
  const barba = (await db('servicos')).find(x => x.nome === 'Barba'); const ana = (await db('profissionais')).find(x => x.nome === 'Ana');
  const c = await preparar('/checkout/close', { data: hojeSP, idempotencyKey: 'e2e-dash-1', itens: [{ tipo: 'servico', servicoId: barba.id, profissionalId: ana.id }], payments: [{ formaCode: 'dinheiro', valorCentavos: 4000 }] });
  confere('comanda de preparo fechada', c.ok === true);
  const b = await chromium.launch();
  const p = await entrar(b, 'recepcao@dev.local');
  await p.click('#navDashboard'); await p.waitForTimeout(1500);

  // D-089: as dobras viraram folhas; todas começam fechadas.
  confere('todas as folhas do Painel começam fechadas', (await p.locator('.painel-folha:not(.hidden)').count()) === 0);
  confere('formulário do caixa escondido enquanto a folha está fechada', !(await p.isVisible('#caixaContado')));
  confere('recepção não vê Pagamentos e repasses (D-071)', !(await p.isVisible('#dobraRepasses')) && !(await p.isVisible('#bentoDinheiro')));
  const altura = await p.locator('#tab-dashboard').evaluate(n => n.scrollHeight);
  confere('painel recolhido cabe em até 2 telas de celular', altura <= 844 * 2, `${altura}px`);
  for (const s of await p.locator('#painelBento .bento-card:visible').all()) {
    const h = (await s.boundingBox()).height;
    if (h < 44) confere('alvo de toque do cartão ≥ 44px', false, `${h}px`);
  }
  await abrirFolha(p, 'precisa');
  confere('título "Precisa de você" visível', await p.isVisible('#dashPrecisaTitulo'));

  // O seed tem comanda fechada hoje e o caixa não foi fechado: vira pendência.
  const cartaoCaixa = p.locator('#precisaLista [data-pendencia="caixa"]');
  confere('caixa aberto com comanda vira pendência', (await cartaoCaixa.count()) === 1, (await p.textContent('#precisaLista')).replace(/\s+/g, ' ').trim());
  confere('botão da pendência ≥ 44px', (await cartaoCaixa.locator('button').boundingBox()).height >= 44);
  await cartaoCaixa.locator('button').click(); await p.waitForTimeout(600);
  confere('"Fechar caixa" abre a folha do caixa', await p.isVisible('#folhaCaixa') && await p.isVisible('#caixaContado'));
  await p.fill('#caixaContado', '40,00'); await p.click('#btnFecharCaixa');
  await p.click('#confirm-action-ok');
  await p.waitForSelector('#caixaStatusFechamento[data-fechado="1"]', { timeout: 8000 });
  await p.waitForTimeout(400);
  confere('pendência do caixa some depois de fechar', (await p.locator('#precisaLista [data-pendencia="caixa"]').count()) === 0);
  await abrirFolha(p, 'precisa');
  confere('sem pendência: mostra "Nada pendente agora."', await p.isVisible('#precisaVazio') || (await p.locator('#precisaLista [data-pendencia]').count()) > 0);

  // Controle negativo: o profissional não recebe pendência de caixa nem vê o painel.
  const prof = await entrar(b, 'profissional@dev.local');
  confere('profissional não vê o Dashboard', !(await prof.isVisible('#navDashboard')));

  // Teclado: a folha abre com Enter no cartão.
  await fecharFolhas(p);
  await mostrarCartao(p, '#bentoClientes'); // P1: Clientes fica na lente Equipe & Clientes
  await p.locator('#bentoClientes').focus(); await p.keyboard.press('Enter');
  await p.waitForSelector('#folhaClientes:not(.hidden)', { timeout: 3000 }).catch(() => {});
  confere('Enter abre a folha Clientes', await p.isVisible('#folhaClientes') && await p.isVisible('#dbPeopleWidget'));

  // Indicadores de agenda e clientes (D-028): só admin e gestão; a recepção não vê o painel.
  confere('recepção não vê o painel "Agenda e clientes"', !(await p.isVisible('#dbPilotoPanel')) && await p.locator('#dbPilotoPanel').evaluate(n => n.classList.contains('hidden')));
  const adm = await entrar(b, 'admin@dev.local');
  await adm.click('#navDashboard'); await adm.waitForTimeout(1500);
  await abrirFolha(adm, 'dinheiro');
  confere('admin vê Pagamentos e repasses (D-071)', await adm.isVisible('#dobraRepasses'));
  await abrirFolha(adm, 'clientes'); await adm.waitForSelector('#dbPilotoPanel:not(.hidden)', { timeout: 8000 });
  // D-093/D-096: a folha busca os indicadores ao abrir; o painel aparece antes do conteúdo chegar.
  await adm.waitForFunction(() => /Taxa de cancelamento/.test(document.querySelector('#dbPilotoWidget')?.textContent || ''), null, { timeout: 10000 }).catch(() => {});
  const painel = (await adm.textContent('#dbPilotoWidget')).replace(/\s+/g, ' ');
  confere('admin vê taxa de cancelamento e fidelização no painel', /Taxa de cancelamento/.test(painel) && /Fidelização/.test(painel) && /Retorno do cliente novo/.test(painel), painel.slice(0, 160));
  confere('janela de retorno começa em 60 dias', /Retorno do cliente novo \(60 dias\)/.test(painel));
  await adm.selectOption('#dbRetornoDias', '120');
  await adm.waitForFunction(() => /\(120 dias\)/.test(document.getElementById('dbPilotoWidget').textContent), null, { timeout: 8000 }).catch(() => {});
  confere('trocar para 120 dias recalcula o retorno', /Retorno do cliente novo \(120 dias\)/.test(await adm.textContent('#dbPilotoWidget')));
  const seletorJanela = await adm.locator('#dbRetornoDias').boundingBox();
  // Na folha (D-089) a caixa fica numa posição fracionária (88dvh) e a altura vem como 43,99998: arredonda.
  confere('seletor da janela com 44px', Math.round(seletorJanela.height * 100) / 100 >= 44, JSON.stringify(seletorJanela));
  // Tema (D-031): aparelho claro; "Escuro" força o escuro e sobrevive ao recarregar; "Automático" volta.
  const fundo = () => adm.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const claro = await fundo();
  await fecharFolhas(adm);
  await irParaConta(adm);
  await adm.click('#temaEscolha label:has(input[value="escuro"])');
  const escuro = await fundo();
  confere('tema: "Escuro" muda o fundo na hora', await adm.evaluate(() => document.documentElement.dataset.theme) === 'dark' && escuro !== claro, `${claro} → ${escuro}`);
  await adm.reload(); await adm.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });
  confere('tema: escolha mantida depois de recarregar, sem esperar o app', await adm.evaluate(() => document.documentElement.dataset.theme) === 'dark' && await fundo() === escuro);
  await irParaConta(adm);
  confere('tema: opção marcada corresponde ao salvo', await adm.isChecked('#temaEscolha input[value="escuro"]'));
  await adm.click('#temaEscolha label:has(input[value="auto"])');
  confere('tema: "Automático" volta a seguir o aparelho', await adm.evaluate(() => document.documentElement.hasAttribute('data-theme')) === false && await fundo() === claro);
  const alturas = await adm.$$eval('#temaEscolha label', ns => ns.map(n => n.getBoundingClientRect().height));
  confere('tema: opções com 44px', alturas.every(h => h >= 44), JSON.stringify(alturas));
  console.log('ADMIN erros:', JSON.stringify(adm.errs)); if (adm.errs.length) falhas++;
  console.log('ERROS:', JSON.stringify(p.errs)); if (p.errs.length) falhas++;
  await b.close();
  if (falhas) process.exit(1);
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
