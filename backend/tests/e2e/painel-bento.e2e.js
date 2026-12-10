// E2E do Painel em grade bento (D-089): o gestor vê os 8 cartões na ordem da decisão; tocar em
// Dinheiro abre a folha com os blocos de antes (ids preservados); Esc e o × fecham e o foco volta ao
// cartão; a recepção não vê Dinheiro, Equipe nem Simulador. Controle negativo: com o cartão sem folha
// válida, a mesma checagem reprova ("a folha não abriu"), e um cartão escondido não abre por script.
// Uso: node backend/tests/e2e/run-all.js painel-bento   (E2E_SHOT_DIR=pasta guarda as capturas)
const { autorizacaoAdmin } = require('./sessao-fixture');
const path = require('path');
const { chromium } = require('playwright');
const { abrirFolha, fecharFolhas } = require('./navegacao');
const BASE = process.env.E2E_BASE || 'http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api';
const API = BASE.split('apiBase=')[1].replace(/\/api$/, '');
const SHOTS = process.env.E2E_SHOT_DIR;
let falhas = 0;
const confere = (nome, ok, extra = '') => { console.log(`${ok ? 'ok ' : 'FALHOU'} ${nome}${extra ? ' — ' + extra : ''}`); if (!ok) falhas++; };
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const preparar = async (p, body) => fetch(`${API}/api${p}`, { method: 'POST', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const hojeSP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const ORDEM = ['bentoPrecisa', 'bentoDinheiro', 'bentoCaixa', 'bentoAgenda', 'bentoClientes', 'bentoEquipe', 'bentoComandas', 'bentoSimulador'];
const digitos = t => String(t).replace(/\D/g, '');

async function entrar(b, email) {
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 })).newPage();
  p.errs = [];
  p.on('pageerror', e => p.errs.push(e.message));
  p.on('response', r => { if (r.status() >= 400) p.errs.push(`${r.status()} ${r.url()}`); });
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(500);
  return p;
}
// Cartões que o papel vê (D-089), em qualquer lente do P1: só a classe da lente (`fora-da-lente`) é ignorada;
// a regra de acesso (`hidden`) e a preferência (`bento-oculto`) continuam decidindo.
const cartoesVisiveis = p => p.$$eval('#painelBento .bento-card', ns => ns.filter(n => n.classList.contains('fora-da-lente') ? !n.classList.contains('hidden') && !n.classList.contains('bento-oculto') : n.getClientRects().length > 0).map(n => n.id));
const folhaAbriu = async (p, id) => (await p.locator(`#${id}:not(.hidden)`).count()) === 1
  && await p.evaluate(f => document.getElementById(f).contains(document.activeElement), id);
const foco = p => p.evaluate(() => document.activeElement && document.activeElement.id);

(async () => {
  // Uma comanda hoje: Dinheiro e Caixa passam a ter número.
  await preparar('/formas-pagamento', { code: 'dinheiro', label: 'Dinheiro' });
  const barba = (await db('servicos')).find(x => x.nome === 'Barba'); const ana = (await db('profissionais')).find(x => x.nome === 'Ana');
  const c = await preparar('/checkout/close', { data: hojeSP, idempotencyKey: 'e2e-bento-1', itens: [{ tipo: 'servico', servicoId: barba.id, profissionalId: ana.id }], payments: [{ formaCode: 'dinheiro', valorCentavos: 4000 }] });
  confere('preparo: comanda fechada', c.ok === true, JSON.stringify(c.error || ''));

  const b = await chromium.launch();
  const a = await entrar(b, 'admin@dev.local');
  const respostaCockpit = a.waitForResponse(r => new URL(r.url()).pathname === '/api/cockpit' && r.ok());
  await a.click('#navDashboard');
  const cockpit = (await (await respostaCockpit).json()).data;
  await a.waitForFunction(() => !/…/.test(document.getElementById('bentoDinheiroValor').textContent), null, { timeout: 10000 });
  confere('gestor vê os 8 cartões, na ordem da decisão', JSON.stringify(await cartoesVisiveis(a)) === JSON.stringify(ORDEM), JSON.stringify(await cartoesVisiveis(a)));
  const semBotao = await a.locator('#painelBento .bento-card').evaluateAll(ns => ns.filter(n => n.tagName !== 'BUTTON' || n.getAttribute('aria-haspopup') !== 'dialog').map(n => n.id));
  confere('cada cartão é <button aria-haspopup="dialog">', semBotao.length === 0, JSON.stringify(semBotao));
  confere('botão "Atualizar dashboard" saiu', (await a.locator('#btnAtualizarDashboard').count()) === 0);
  confere('as dobras antigas saíram', (await a.locator('#dobraIndicadores, #dobraCaixa, #dobraComandas').count()) === 0);
  confere('face do Dinheiro = faturamento do mês do /cockpit', digitos(await a.textContent('#bentoDinheiroValor')) === digitos((cockpit.faturamento.realizadoCentavos / 100).toFixed(2)),
    `${await a.textContent('#bentoDinheiroValor')} × ${cockpit.faturamento.realizadoCentavos}`);
  await a.waitForFunction(() => !/…/.test(document.getElementById('bentoCaixaValor').textContent), null, { timeout: 8000 });
  confere('face do Caixa mostra o total de hoje e a situação', /40,00/.test(await a.textContent('#bentoCaixaValor')) && /1 comanda · caixa aberto/.test(await a.textContent('#bentoCaixaLinha')),
    `${await a.textContent('#bentoCaixaValor')} | ${await a.textContent('#bentoCaixaLinha')}`);
  confere('simulador marcado como estimativa', /estimativa/i.test(await a.textContent('#bentoSimulador')));
  const alturas = await a.locator('#painelBento .bento-card:visible').evaluateAll(ns => ns.map(n => n.getBoundingClientRect().height));
  confere('alvo de toque dos cartões ≥ 44px', alturas.every(h => h >= 44), alturas.join(', '));
  confere('sem rolagem horizontal em 390px', await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  confere('folha Dinheiro começa fechada e o bloco escondido', !(await a.isVisible('#dbMoneyWidget')) && !(await folhaAbriu(a, 'folhaDinheiro')));
  if (SHOTS) await a.screenshot({ path: path.join(SHOTS, 'painel-bento-gestor.png'), fullPage: true });

  // Controle negativo: com o cartão apontando para uma folha que não existe, a checagem reprova.
  await a.evaluate(() => { document.getElementById('bentoDinheiro').dataset.folha = 'folhaInexistente'; });
  await a.click('#bentoDinheiro'); await a.waitForTimeout(300);
  confere('controle negativo: sem folha, "abriu" é falso e o bloco segue escondido', !(await folhaAbriu(a, 'folhaDinheiro')) && !(await a.isVisible('#dbMoneyWidget')));
  await a.evaluate(() => { document.getElementById('bentoDinheiro').dataset.folha = 'folhaDinheiro'; });

  // Tocar em Dinheiro: a folha abre, o foco entra nela e os blocos de antes estão lá.
  await a.click('#bentoDinheiro');
  await a.waitForSelector('#folhaDinheiro:not(.hidden)', { timeout: 3000 }).catch(() => {});
  confere('tocar em Dinheiro abre a folha com o foco dentro', await folhaAbriu(a, 'folhaDinheiro'), String(await foco(a)));
  confere('dbMoneyWidget visível na folha', await a.isVisible('#folhaDinheiro #dbMoneyWidget'));
  confere('Cockpit, margem e repasses na folha Dinheiro', await a.isVisible('#folhaDinheiro #ckCards .ck-card') && await a.isVisible('#folhaDinheiro #dbMarginWidget') && await a.isVisible('#folhaDinheiro #dobraRepasses'));
  confere('atalho Desempenho do salão na folha', await a.isVisible('#folhaDinheiro #btnAbrirDesempenho'));
  confere('o resto do app fica inerte com a folha aberta', await a.evaluate(() => document.getElementById('appRoot').inert === true));
  confere('o × da folha tem 44px', (await a.locator('#folhaDinheiro [data-fechar-folha]').boundingBox()).height >= 44);
  if (SHOTS) { await a.waitForTimeout(400); await a.screenshot({ path: path.join(SHOTS, 'painel-bento-folha-dinheiro.png') }); }
  await a.keyboard.press('Escape');
  await a.waitForSelector('#folhaDinheiro.hidden', { state: 'attached' });
  await a.waitForTimeout(100);
  confere('Esc fecha e o foco volta ao cartão Dinheiro', !(await a.isVisible('#dbMoneyWidget')) && await foco(a) === 'bentoDinheiro', String(await foco(a)));
  confere('o app volta a responder', await a.evaluate(() => document.getElementById('appRoot').inert === false));

  // Teclado: Enter no cartão Agenda abre; o × fecha e o foco volta.
  await a.locator('#bentoAgenda').focus(); await a.keyboard.press('Enter');
  await a.waitForSelector('#folhaAgenda:not(.hidden)');
  confere('Enter abre a folha Agenda com ocupação e dias da semana', await a.isVisible('#dbOccupancyWidget') && await a.isVisible('#ckDias'));
  await a.click('#folhaAgenda [data-fechar-folha]'); await a.waitForTimeout(100);
  confere('× fecha e o foco volta ao cartão Agenda', await foco(a) === 'bentoAgenda', String(await foco(a)));

  // Cada folha tem os blocos do mapeamento da D-089.
  const mapa = { precisa: ['#precisaLista', '#precisaOportunidades'], caixa: ['#cardCaixa'], clientes: ['#dbPeopleWidget', '#dbPilotoPanel'], equipe: ['#ckEquipe', '#btnEquipeMetas'], simulador: ['#ckSimConverter'] };
  for (const [nome, ids] of Object.entries(mapa)) {
    await abrirFolha(a, nome);
    const faltam = [];
    for (const id of ids) if (!(await a.isVisible(id))) faltam.push(id);
    confere(`folha ${nome} mostra ${ids.join(', ')}`, faltam.length === 0, faltam.join(', '));
  }
  // D-090: as duas fontes de antes seguem no DOM (escondidas); a lista única é que aparece.
  confere('folha precisa mantém #dashboardActionStrip e #ckAlertas como fonte escondida', (await a.locator('#folhaPrecisa #dashboardActionStrip').count()) === 1 && (await a.locator('#folhaPrecisa #ckAlertas').count()) === 1 && !(await a.isVisible('#dashboardActionStrip')) && !(await a.isVisible('#ckAlertas')));
  await fecharFolhas(a);
  await abrirFolha(a, 'comandas');
  await a.waitForSelector('#estornoLista [data-estornar], #estornoLista .empty-state', { timeout: 8000 }).catch(() => {});
  confere('abrir a folha Comandas consulta as comandas', await a.locator('#estornoLista [data-estornar], #estornoLista .empty-state').count() > 0);
  await fecharFolhas(a);
  // Atalho da folha Equipe para Metas e ganhos: a folha fecha, o app responde e "Voltar" devolve ao cartão.
  await abrirFolha(a, 'equipe');
  await a.click('#btnEquipeMetas');
  await a.waitForSelector('#tab-metas:not(.hidden)');
  confere('atalho Metas e ganhos abre a tela com o foco no título', await foco(a) === 'metasTitulo' && await a.evaluate(() => document.getElementById('appRoot').inert === false), String(await foco(a)));
  await a.click('#btnVoltarMetas');
  await a.waitForSelector('#painelBento', { state: 'visible' });
  confere('voltar de Metas devolve o foco ao cartão Equipe', await foco(a) === 'bentoEquipe', String(await foco(a)));
  // (Trocar de aba de dentro de uma folha — atalho "Ver agenda de…" — fica no E2E do cockpit.)
  console.log('ADMIN erros:', JSON.stringify(a.errs));

  // Recepção: só o operacional.
  const r = await entrar(b, 'recepcao@dev.local');
  await r.click('#navDashboard');
  await r.waitForFunction(() => !/…/.test(document.getElementById('bentoAgendaValor').textContent), null, { timeout: 10000 });
  const daRecepcao = await cartoesVisiveis(r);
  confere('recepção não vê Dinheiro, Equipe nem Simulador', !daRecepcao.some(id => ['bentoDinheiro', 'bentoEquipe', 'bentoSimulador'].includes(id)), JSON.stringify(daRecepcao));
  confere('recepção vê Precisa de você, Caixa, Agenda e Clientes', ['bentoPrecisa', 'bentoCaixa', 'bentoAgenda', 'bentoClientes'].every(id => daRecepcao.includes(id)), JSON.stringify(daRecepcao));
  await r.evaluate(() => document.getElementById('bentoDinheiro').click());
  await r.waitForTimeout(300);
  confere('recepção: cartão escondido não abre a folha por script', !(await folhaAbriu(r, 'folhaDinheiro')) && !(await r.isVisible('#dbMoneyWidget')));
  if (SHOTS) await r.screenshot({ path: path.join(SHOTS, 'painel-bento-recepcao.png'), fullPage: true });
  await abrirFolha(r, 'clientes');
  confere('recepção: Clientes mostra Pessoas e esconde os indicadores de gestão', await r.isVisible('#dbPeopleWidget') && !(await r.isVisible('#dbPilotoPanel')));
  await fecharFolhas(r);
  console.log('RECEPÇÃO erros:', JSON.stringify(r.errs));
  if (a.errs.length || r.errs.length) falhas++;
  await b.close();
  if (falhas) { console.log(`E2E FALHOU (${falhas})`); process.exit(1); }
  console.log('E2E painel-bento OK');
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
