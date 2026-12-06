// E2E do Painel sob demanda (D-093): abrir o Painel busca só o que as faces mostram; cada folha busca o
// próprio detalhe ao abrir e guarda até o período mudar ou o Painel recarregar. Carregando e erro aparecem
// na folha; erro não fica guardado. O atalho do caixa vindo da Gestão e o Desempenho do salão seguem.
// Rotas de detalhe (não podem sair na abertura): /insights/margin, /insights/cashflow, /relatorios/cota-parte,
// /dashboard?visao=painel, /cockpit/dinheiro e /cockpit/saude (folha Dinheiro), /relatorios/piloto (folha Clientes) e /insights/attach (nenhuma folha).
// Controle negativo: o mesmo contador que prova "não chamou de novo" enxerga a chamada quando o guardado é
// invalidado (período novo, Painel recarregado), e a recepção não chama nenhuma rota de gestão.
// Uso: node backend/tests/e2e/run-all.js painel-sob-demanda
const { autorizacaoAdmin } = require('./sessao-fixture');
const path = require('path');
const { chromium } = require('playwright');
const { abrirFolha, fecharFolhas, irParaGestao } = require('./navegacao');
const BASE = process.env.E2E_BASE || 'http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api';
const API = BASE.split('apiBase=')[1].replace(/\/api$/, '');
const SHOTS = process.env.E2E_SHOT_DIR;
let falhas = 0;
const confere = (nome, ok, extra = '') => { console.log(`${ok ? 'ok ' : 'FALHOU'} ${nome}${extra ? ' — ' + extra : ''}`); if (!ok) falhas++; };
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const preparar = async (p, body) => fetch(`${API}/api${p}`, { method: 'POST', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const hojeSP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const sleep = ms => new Promise(r => setTimeout(r, ms));

const DETALHE_DINHEIRO = ['/api/insights/margin', '/api/insights/cashflow', '/api/relatorios/cota-parte', '/api/dashboard', '/api/cockpit/dinheiro', '/api/cockpit/saude'];
const DETALHE_CLIENTES = ['/api/relatorios/piloto'];
const DETALHE = [...DETALHE_DINHEIRO, ...DETALHE_CLIENTES, '/api/insights/attach'];
// D-096: retenção e oportunidades vêm juntas em /painel/resumo (a retenção calculada uma vez).
const FACES_GESTOR = ['/api/insights/occupancy', '/api/painel/resumo', '/api/cockpit', '/api/cockpit/composicao', '/api/cockpit/ritmo', '/api/caixa/fechamento'];

async function entrar(b, email) {
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 })).newPage();
  p.errs = []; p.pedidos = []; p.pendentes = 0;
  p.on('pageerror', e => p.errs.push(e.message));
  p.on('response', r => { if (r.status() >= 400 && !p.erroEsperado?.(r)) p.errs.push(`${r.status()} ${r.url()}`); });
  p.on('request', r => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/')) { p.pendentes++; p.pedidos.push(u.pathname); } });
  const fim = r => { if (new URL(r.url()).pathname.startsWith('/api/')) p.pendentes--; };
  p.on('requestfinished', fim); p.on('requestfailed', fim);
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });
  await ocioso(p);
  return p;
}
// Espera a rede da página ficar parada (nenhuma requisição à API pendente por 300 ms).
async function ocioso(p, ms = 300) {
  let parado = 0;
  for (let i = 0; i < 400 && parado < ms; i++) { await sleep(25); parado = p.pendentes > 0 ? 0 : parado + 25; }
}
const desde = (p, n) => p.pedidos.slice(n);
const vezes = (lista, rota) => lista.filter(x => x === rota).length;
async function abrirPainel(p) {
  const n = p.pedidos.length;
  await p.click('#navDashboard');
  await p.waitForFunction(() => [...document.querySelectorAll('#painelBento .bento-card:not(.hidden) .bento-valor[id]')].every(x => !/…/.test(x.textContent)), null, { timeout: 15000 });
  await ocioso(p);
  return desde(p, n);
}
async function abrir(p, folha) {
  const n = p.pedidos.length;
  await abrirFolha(p, folha);
  await ocioso(p);
  return desde(p, n);
}

(async () => {
  const barba = (await db('servicos')).find(x => x.nome === 'Barba');
  const ana = (await db('profissionais')).find(x => x.nome === 'Ana');
  const c = await preparar('/checkout/close', { data: hojeSP, idempotencyKey: 'e2e-sob-demanda-1', itens: [{ tipo: 'servico', servicoId: barba.id, profissionalId: ana.id }], payments: [{ formaCode: 'pix', valorCentavos: 4000 }] });
  confere('preparo: comanda fechada hoje', c.ok === true, JSON.stringify(c.error || ''));

  const b = await chromium.launch();
  const a = await entrar(b, 'admin@dev.local');

  // ---- Abertura: só as faces ----
  const abertura = await abrirPainel(a);
  confere('abrir o Painel não chama as rotas de detalhe', !DETALHE.some(r => abertura.includes(r)), abertura.filter(r => DETALHE.includes(r)).join(' '));
  confere('controle: a abertura chama as rotas das faces', FACES_GESTOR.every(r => abertura.includes(r)), abertura.join(' '));
  confere('cartões com número (faces prontas sem o detalhe)', !/…/.test(await a.textContent('#bentoDinheiroValor')) && !/…/.test(await a.textContent('#bentoClientesValor')));

  // ---- Folha Dinheiro: busca ao abrir, com carregando ----
  let liberarCota; const segura = new Promise(r => { liberarCota = r; });
  await a.route('**/api/relatorios/cota-parte*', async route => { await segura; await route.continue(); });
  const n0 = a.pedidos.length;
  await abrirFolha(a, 'dinheiro');
  await a.waitForSelector('#dbCotaParteWidget .insight-loading', { timeout: 5000 }).catch(() => {});
  if (SHOTS) { await a.locator('#dbCotaPartePanel').scrollIntoViewIfNeeded(); await a.screenshot({ path: path.join(SHOTS, 'painel-sob-demanda-carregando.png') }); }
  confere('folha Dinheiro mostra "carregando" enquanto o detalhe vem', await a.locator('#dbCotaParteWidget .insight-loading').count() === 1 && await a.isVisible('#dbCotaPartePanel'));
  liberarCota(); await ocioso(a); await a.unroute('**/api/relatorios/cota-parte*');
  const dinheiro1 = desde(a, n0);
  confere('abrir a folha Dinheiro chama cada rota de detalhe uma vez', DETALHE_DINHEIRO.every(r => vezes(dinheiro1, r) === 1), dinheiro1.join(' '));
  confere('a folha Dinheiro mostra o detalhe', await a.locator('#dbMarginWidget .row').count() > 0 && await a.locator('#dbMoneyWidget .row').count() > 0
    && /Cota-parte do salão/.test(await a.textContent('#dbCotaParteWidget')) && await a.locator('#dbPagamentos .row').count() > 0);
  await fecharFolhas(a);
  const dinheiro2 = await abrir(a, 'dinheiro');
  confere('abrir a mesma folha de novo não chama outra vez', !DETALHE_DINHEIRO.some(r => dinheiro2.includes(r)), dinheiro2.join(' '));
  await fecharFolhas(a);

  // ---- Folha Clientes ----
  const clientes1 = await abrir(a, 'clientes');
  confere('abrir Clientes chama os indicadores uma vez', vezes(clientes1, '/api/relatorios/piloto') === 1 && await a.isVisible('#dbPilotoPanel'), clientes1.join(' '));
  await fecharFolhas(a);
  const clientes2 = await abrir(a, 'clientes');
  confere('reabrir Clientes não chama de novo', !clientes2.includes('/api/relatorios/piloto'), clientes2.join(' '));
  const nJanela = a.pedidos.length;
  await a.selectOption('#dbRetornoDias', '90'); await ocioso(a);
  confere('trocar a janela de retorno busca de novo (pedido explícito)', vezes(desde(a, nJanela), '/api/relatorios/piloto') === 1);
  await fecharFolhas(a);

  // ---- Atalho para Desempenho do salão (usa a própria rota; segue funcionando) ----
  await abrirFolha(a, 'dinheiro');
  await a.click('#btnAbrirDesempenho');
  await a.waitForSelector('#painelDesempenho:not(.hidden)');
  await a.waitForFunction(() => !document.getElementById('desempenhoIndicadores').classList.contains('hidden'), null, { timeout: 10000 }).catch(() => {});
  confere('Desempenho do salão abre a partir da folha Dinheiro', await a.isVisible('#desempenhoIndicadores'));
  const nVolta = a.pedidos.length;
  await a.click('#btnVoltarAnalises');
  await a.waitForSelector('#folhaDinheiro:not(.hidden)'); await ocioso(a);
  confere('voltar do Desempenho reabre Dinheiro sem buscar o detalhe de novo', !DETALHE_DINHEIRO.some(r => desde(a, nVolta).includes(r)), desde(a, nVolta).join(' '));
  await fecharFolhas(a);

  // ---- Trocar o período invalida o que depende dele ----
  const nPer = a.pedidos.length;
  await a.click('#painelPeriodo [data-atalho="last_month"]'); await ocioso(a);
  const trocar = desde(a, nPer);
  confere('trocar o período não busca detalhe de folha fechada', !DETALHE.some(r => trocar.includes(r)), trocar.join(' '));
  const dinheiro3 = await abrir(a, 'dinheiro');
  confere('depois do período novo, a folha busca de novo o que depende dele (margem, cota-parte)', vezes(dinheiro3, '/api/insights/margin') === 1 && vezes(dinheiro3, '/api/relatorios/cota-parte') === 1, dinheiro3.join(' '));
  confere('o que é de hoje (recebíveis, pagamentos) continua guardado', !dinheiro3.includes('/api/insights/cashflow') && !dinheiro3.includes('/api/dashboard'), dinheiro3.join(' '));
  await fecharFolhas(a);
  const clientes3 = await abrir(a, 'clientes');
  confere('Clientes: período novo busca os indicadores de novo', vezes(clientes3, '/api/relatorios/piloto') === 1);
  await fecharFolhas(a);

  // ---- Erro na folha: mensagem e nova tentativa ao reabrir ----
  await a.click('#painelPeriodo [data-atalho="month_to_date"]'); await ocioso(a);
  a.erroEsperado = r => r.url().includes('/api/insights/margin') && r.status() === 500;
  await a.route('**/api/insights/margin*', route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false, error: { code: 'X', message: 'Falha simulada' } }) }));
  await abrir(a, 'dinheiro');
  const textoErro = await a.textContent('#dbMarginWidget');
  if (SHOTS) { await a.locator('#dbMarginWidget').scrollIntoViewIfNeeded(); await a.waitForTimeout(400); await a.screenshot({ path: path.join(SHOTS, 'painel-sob-demanda-erro.png') }); }
  const periodoMes = '01/' + hojeSP.slice(5, 7) + ' a ' + hojeSP.slice(8, 10) + '/' + hojeSP.slice(5, 7);
  confere('no erro, o selo da margem mostra o período pedido (não o anterior)', (await a.textContent('#dbMarginRange')).trim() === periodoMes, await a.textContent('#dbMarginRange'));
  confere('erro aparece na folha, em português, com como tentar de novo', /Não foi possível carregar a margem/.test(textoErro) && /tentar de novo/.test(textoErro), textoErro.trim().slice(0, 120));
  await fecharFolhas(a);
  await a.unroute('**/api/insights/margin*');
  const dinheiro4 = await abrir(a, 'dinheiro');
  confere('erro não fica guardado: reabrir tenta de novo e mostra a margem', vezes(dinheiro4, '/api/insights/margin') === 1 && await a.locator('#dbMarginWidget .row').count() > 0, dinheiro4.join(' '));
  a.erroEsperado = null;
  await fecharFolhas(a);

  // ---- Painel recarregado invalida (controle negativo do "não chama de novo") ----
  await a.click('#navAgenda'); await ocioso(a);
  await abrirPainel(a);
  const dinheiro5 = await abrir(a, 'dinheiro');
  confere('CONTROLE NEGATIVO: com o Painel recarregado, o mesmo contador vê o detalhe ser buscado de novo', DETALHE_DINHEIRO.every(r => vezes(dinheiro5, r) === 1), dinheiro5.join(' '));
  await fecharFolhas(a);

  // ---- Atalho do caixa vindo da Gestão ----
  await irParaGestao(a);
  await a.click('#gestaoCaixa');
  await a.waitForSelector('#folhaCaixa:not(.hidden)');
  await a.waitForFunction(() => document.getElementById('caixaResultado').textContent.trim().length > 0, null, { timeout: 10000 }).catch(() => {});
  confere('atalho do caixa da Gestão abre a folha Caixa com o fechamento de hoje', await a.isVisible('#cardCaixa') && (await a.textContent('#caixaResultado')).trim().length > 0);
  await fecharFolhas(a);
  confere('gestor sem erro de página nem 4xx/5xx inesperado', a.errs.length === 0, a.errs.join(' | '));

  // ---- Recepção ----
  const r = await entrar(b, 'recepcao@dev.local');
  const aberturaR = await abrirPainel(r);
  confere('recepção: abrir o Painel não chama rota de detalhe', !DETALHE.some(x => aberturaR.includes(x)), aberturaR.join(' '));
  const clientesR = await abrir(r, 'clientes');
  confere('recepção: abrir Clientes não chama rota de gestão', !clientesR.some(x => /\/api\/(relatorios|cockpit|insights\/margin|dashboard)/.test(x)) && !(await r.isVisible('#dbPilotoPanel')), clientesR.join(' '));
  await fecharFolhas(r);
  confere('recepção sem erro de página nem 4xx/5xx', r.errs.length === 0, r.errs.join(' | '));

  await b.close();
  console.log(falhas ? `\n${falhas} FALHA(S)` : '\nPainel sob demanda: tudo verde.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
