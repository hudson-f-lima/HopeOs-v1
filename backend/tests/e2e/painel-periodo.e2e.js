// E2E do período único do Painel (D-092): um seletor no topo; trocar para "Mês anterior" muda os cartões
// sem recarregar a página, e os números conferem com a API consultada com o mesmo período. As contas
// mensais (Cockpit, composição, cota-parte) usam o mês do fim e dizem isso; o que é de hoje (ritmo, caixa,
// oportunidades, retenção) não é consultado de novo nem muda. A recepção vê o seletor (a Agenda dela depende
// do período) e não chama rota de gestão.
// Controle negativo: o mesmo conferidor "face = API" reprova contra a API do OUTRO período, e o conferidor do
// aviso mensal reprova com o mês errado.
// Uso: node backend/tests/e2e/run-all.js painel-periodo   (E2E_SHOT_DIR=pasta guarda as capturas)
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
const semear = (t, linhas) => fetch(`${API}/__db/${t}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(linhas) }).then(r => r.json());
const preparar = async (p, body) => fetch(`${API}/api${p}`, { method: 'POST', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const hojeSP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const mesTxt = m => `${MESES[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`;
const ddmm = iso => iso.slice(8, 10) + '/' + iso.slice(5, 7);
const digitos = t => String(t).replace(/\D/g, '');
const norm = t => String(t).replace(/\s+/g, ' ').trim();
const [ANO, MES] = hojeSP.split('-').map(Number);
const iso = (a, m, d) => new Date(Date.UTC(a, m - 1, d)).toISOString().slice(0, 10);
const MES_ATUAL = hojeSP.slice(0, 7);
const INI_ATUAL = MES_ATUAL + '-01';
const INI_ANT = iso(ANO, MES - 1, 1);
const FIM_ANT = iso(ANO, MES, 0);
const MES_ANT = INI_ANT.slice(0, 7);
// Rotas que são de hoje por natureza: trocar o período não pode consultá-las de novo.
const DE_HOJE = ['/api/cockpit/ritmo', '/api/painel/resumo', '/api/insights/oportunidades', '/api/insights/retention', '/api/insights/cashflow', '/api/caixa/fechamento', '/api/dashboard'];

async function entrar(b, email) {
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 })).newPage();
  p.errs = []; p.pedidos = [];
  p.on('pageerror', e => p.errs.push(e.message));
  p.on('response', r => { if (r.status() >= 400) p.errs.push(`${r.status()} ${r.url()}`); });
  p.on('request', r => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/')) p.pedidos.push(u.pathname + u.search); });
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(500);
  return p;
}
async function tokenDe(email) {
  const s = await (await fetch(`${API}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'dev12345' }) })).json();
  return s.data.access_token || s.data.session.access_token;
}
const apiGet = async (token, p) => (await (await fetch(`${API}/api${p}`, { headers: { authorization: `Bearer ${token}` } })).json()).data;
const esperarFace = (p, id) => p.waitForFunction(i => !/…/.test(document.getElementById(i).textContent), id, { timeout: 15000 });
const pedidosDesde = (p, n) => p.pedidos.slice(n);
const pediu = (lista, rota) => lista.some(x => x.split('?')[0] === rota);
// Conferidores (usados também no controle negativo).
const faceIgualApi = (textoFace, cockpit) => digitos(textoFace) === digitos((cockpit.faturamento.realizadoCentavos / 100).toFixed(2));
const avisoDoMes = (texto, mes) => norm(texto).startsWith('Mostrando ' + mesTxt(mes)) && /esta conta é mensal/.test(texto);

(async () => {
  // ---- Preparo: uma comanda hoje (40,00) e uma no mês anterior (123,45, semeada como as dos outros E2E) ----
  const barba = (await db('servicos')).find(x => x.nome === 'Barba');
  const ana = (await db('profissionais')).find(x => x.nome === 'Ana');
  const c = await preparar('/checkout/close', { data: hojeSP, idempotencyKey: 'e2e-periodo-1', itens: [{ tipo: 'servico', servicoId: barba.id, profissionalId: ana.id }], payments: [{ formaCode: 'pix', valorCentavos: 4000 }] });
  confere('preparo: comanda fechada hoje', c.ok === true, JSON.stringify(c.error || ''));
  const diaAnt = iso(ANO, MES - 1, 10);
  const h = await semear('comandos', [{ id: 'per-ant-1', empresa_id: ana.empresa_id, data: diaAnt, status: 'fechado', itens_liquidos_centavos: 12345, receita_empresa_centavos: 8000, total_recebido_centavos: 12345, taxa_total_centavos: 0 }]);
  const hi = await semear('comando_itens', [{ id: 'per-ant-i1', empresa_id: ana.empresa_id, comando_id: 'per-ant-1', tipo: 'servico', profissional_id: ana.id, quantidade: 1, valor_liquido_centavos: 12345 }]);
  confere('preparo: comanda do mês anterior semeada', h.ok && hi.ok);
  const token = await tokenDe('admin@dev.local');
  const ckAtual = await apiGet(token, '/cockpit');
  const ckAnt = await apiGet(token, '/cockpit?mes=' + MES_ANT);
  confere('preparo: a API dá números diferentes nos dois meses', ckAtual.faturamento.realizadoCentavos !== ckAnt.faturamento.realizadoCentavos,
    `${ckAtual.faturamento.realizadoCentavos} × ${ckAnt.faturamento.realizadoCentavos}`);

  const b = await chromium.launch();

  // ---- Gestor ----
  const a = await entrar(b, 'admin@dev.local');
  await a.click('#navDashboard');
  await Promise.all(['bentoDinheiroValor', 'bentoAgendaValor', 'bentoCaixaValor'].map(id => esperarFace(a, id)));
  await a.waitForTimeout(400);
  confere('um seletor de período no topo do Painel, antes da grade', await a.locator('#tab-dashboard #painelPeriodo .hcal-chip').count() === 7
    && await a.evaluate(() => { const s = document.getElementById('painelPeriodo'); const g = document.getElementById('painelBento'); return !!(s.compareDocumentPosition(g) & Node.DOCUMENT_POSITION_FOLLOWING); }));
  confere('padrão: "Este mês", como o Painel já mostrava', norm(await a.textContent('#painelPeriodo .hcal-chip.selected')) === 'Este mês');
  confere('padrão: a ocupação usa 1º do mês até hoje', a.pedidos.includes(`/api/insights/occupancy?from=${INI_ATUAL}&to=${hojeSP}`), a.pedidos.filter(x => x.includes('occupancy')).join(' '));
  confere('padrão: face Dinheiro = /cockpit do mês atual', faceIgualApi(await a.textContent('#bentoDinheiroValor'), ckAtual));
  confere('cartão Dinheiro diz que é mensal', /novembro|dezembro|janeiro|fevereiro|março|abril|maio|junho|julho|agosto|setembro|outubro/.test(await a.textContent('#bentoDinheiro .bento-escopo'))
    && /mensal/.test(await a.textContent('#bentoDinheiro .bento-escopo')), await a.textContent('#bentoDinheiro .bento-escopo'));
  confere('Precisa de você diz "hoje"', norm(await a.textContent('#bentoPrecisa .bento-escopo')) === 'hoje');
  const caixaAntes = norm(await a.textContent('#bentoCaixaValor'));
  await abrirFolha(a, 'dinheiro');
  await a.waitForSelector('#ritmoDinheiro .ritmo');
  const ritmoAntes = norm(await a.textContent('#ritmoDinheiro'));
  await fecharFolhas(a);
  if (SHOTS) {
    await a.evaluate(() => scrollTo(0, 0));
    await a.screenshot({ path: path.join(SHOTS, 'painel-periodo-topo.png') });
  }

  // ---- Trocar para "Mês anterior" ----
  await a.evaluate(() => { window.__semRecarregar = 'sim'; });
  const n0 = a.pedidos.length;
  const respOcc = a.waitForResponse(r => r.url().includes(`/api/insights/occupancy?from=${INI_ANT}&to=${FIM_ANT}`) && r.ok());
  const respCk = a.waitForResponse(r => r.url().endsWith('/api/cockpit?mes=' + MES_ANT) && r.ok());
  await a.click('#painelPeriodo [data-atalho="last_month"]');
  const occAnt = (await (await respOcc).json()).data;
  await respCk;
  await a.waitForFunction(m => /mensal/.test(document.querySelector('#bentoDinheiro .bento-escopo').textContent) && !/…/.test(document.getElementById('bentoDinheiroValor').textContent)
    && !/…/.test(document.getElementById('bentoAgendaValor').textContent), MES_ANT, { timeout: 15000 });
  await a.waitForTimeout(600);
  const depois = pedidosDesde(a, n0);
  confere('trocar o período não recarrega a página', await a.evaluate(() => window.__semRecarregar === 'sim'));
  confere('"Mês anterior" selecionado e o resumo mostra o mês inteiro', norm(await a.textContent('#painelPeriodo .hcal-chip.selected')) === 'Mês anterior'
    && norm(await a.textContent('#painelPeriodo .hcal-resumo')).startsWith(ddmm(INI_ANT) + ' a ' + ddmm(FIM_ANT)));
  const faceDinheiro = await a.textContent('#bentoDinheiroValor');
  confere('face Dinheiro mudou e confere com /cockpit?mes= do mês do fim', faceIgualApi(faceDinheiro, ckAnt) && digitos(faceDinheiro) !== digitos((ckAtual.faturamento.realizadoCentavos / 100).toFixed(2)),
    `${norm(faceDinheiro)} × API ${ckAnt.faturamento.realizadoCentavos}`);
  confere('CONTROLE NEGATIVO: o mesmo conferidor reprova contra a API do outro período', !faceIgualApi(faceDinheiro, ckAtual));
  const linhaAgenda = norm(await a.textContent('#bentoAgendaLinha'));
  confere('face Agenda mostra o período da API (mesmo início e fim)', occAnt.realizada && linhaAgenda.includes(`de ${ddmm(occAnt.realizada.de)} a ${ddmm(occAnt.realizada.ate)}`)
    && occAnt.realizada.de === INI_ANT && occAnt.realizada.ate === FIM_ANT, linhaAgenda);
  // D-093: na troca, só as rotas das faces; margem, cota-parte e indicadores vêm quando a folha abre (abaixo).
  confere('as rotas das faces receberam o mesmo período (mês do fim nas mensais)', [
    `/api/insights/occupancy?from=${INI_ANT}&to=${FIM_ANT}`, `/api/cockpit?mes=${MES_ANT}`, `/api/cockpit/composicao?mes=${MES_ANT}`
  ].every(x => depois.includes(x)), depois.join(' '));
  confere('o que é de hoje não foi consultado de novo', !DE_HOJE.some(r => pediu(depois, r)), depois.filter(x => DE_HOJE.some(r => x.split('?')[0] === r)).join(' '));
  confere('"Decidir agora" continua do Cockpit de hoje (um /cockpit sem mês)', depois.filter(x => x === '/api/cockpit').length === 1);
  confere('face Caixa (de hoje) não mudou', norm(await a.textContent('#bentoCaixaValor')) === caixaAntes, caixaAntes);

  await abrirFolha(a, 'dinheiro');
  await a.waitForFunction(m => /Mostrando/.test(document.querySelector('#cockpit [data-periodo-aviso]').textContent), MES_ANT);
  const aviso = await a.textContent('#cockpit [data-periodo-aviso]');
  confere('folha Dinheiro: o bloco mensal avisa o mês', avisoDoMes(aviso, MES_ANT) && norm(await a.textContent('#ckTitulo')) === mesTxt(MES_ANT).replace(/^./, x => x.toUpperCase()), norm(aviso));
  confere('CONTROLE NEGATIVO: o conferidor do aviso reprova com o mês atual', !avisoDoMes(aviso, MES_ATUAL));
  await a.waitForSelector('#compDinheiro:not(.hidden)');
  confere('folha Dinheiro: a composição avisa o mesmo mês', avisoDoMes(await a.textContent('#compDinheiroMes'), MES_ANT), norm(await a.textContent('#compDinheiroMes')));
  await a.waitForFunction(t => document.getElementById('dbMarginRange').textContent.trim() === t, `${ddmm(INI_ANT)} a ${ddmm(FIM_ANT)}`, { timeout: 10000 }).catch(() => {});
  confere('folha Dinheiro: a margem mostra o período', norm(await a.textContent('#dbMarginRange')) === `${ddmm(INI_ANT)} a ${ddmm(FIM_ANT)}`);
  await a.waitForFunction(() => /Cota-parte do salão/.test(document.getElementById('dbCotaParteWidget').textContent), null, { timeout: 10000 }).catch(() => {});
  confere('folha Dinheiro: margem e cota-parte com o mesmo período (mês do fim na cota-parte)', [
    `/api/insights/margin?from=${INI_ANT}&to=${FIM_ANT}`, `/api/relatorios/cota-parte?mes=${MES_ANT}`
  ].every(x => pedidosDesde(a, n0).includes(x)), pedidosDesde(a, n0).join(' '));
  confere('folha Dinheiro: o faturamento do Cockpit é o do mês anterior', digitos(await a.textContent('#ckCards .ck-card .ck-card-valor')) === digitos((ckAnt.faturamento.realizadoCentavos / 100).toFixed(2)));
  confere('ritmo continua de hoje (mesmo texto, sem nova consulta)', norm(await a.textContent('#ritmoDinheiro')) === ritmoAntes && /Ritmo de hoje/.test(ritmoAntes)
    && !pediu(pedidosDesde(a, n0), '/api/cockpit/ritmo'));
  confere('folha Dinheiro: mês encerrado não tem estimativa até o fim do mês', /Mês encerrado/.test(await a.textContent('#ckCards')) && /^Hoje: /.test(norm(await a.textContent('#ckStatus'))));
  if (SHOTS) { await a.waitForTimeout(500); await a.screenshot({ path: path.join(SHOTS, 'painel-periodo-folha.png') }); }
  await abrirFolha(a, 'clientes');
  await a.waitForSelector('#dbPilotoPanel:not(.hidden)');
  await a.waitForFunction(() => /Período/.test(document.getElementById('dbPilotoWidget').textContent), null, { timeout: 10000 }).catch(() => {});
  confere('folha Clientes: indicadores com o mesmo início e fim', pedidosDesde(a, n0).includes(`/api/relatorios/piloto?de=${INI_ANT}&ate=${FIM_ANT}&retornoDias=60`));
  await abrirFolha(a, 'equipe');
  confere('folha Equipe avisa o mês', avisoDoMes(await a.textContent('#folhaEquipe [data-periodo-aviso]'), MES_ANT));
  await abrirFolha(a, 'agenda');
  confere('folha Agenda: o intervalo é o do período', norm(await a.textContent('#dbOccRange')) === `${ddmm(INI_ANT)} a ${ddmm(FIM_ANT)}`);
  await fecharFolhas(a);

  // ---- De volta a "Este mês" ----
  await a.click('#painelPeriodo [data-atalho="month_to_date"]');
  await a.waitForFunction(v => document.getElementById('bentoDinheiroValor').textContent.replace(/\D/g, '') === v, digitos((ckAtual.faturamento.realizadoCentavos / 100).toFixed(2)), { timeout: 15000 });
  confere('voltar a "Este mês" devolve o número do mês atual', faceIgualApi(await a.textContent('#bentoDinheiroValor'), ckAtual));
  // Mesmo mês, outro intervalo: o que é mensal não é consultado de novo.
  await a.waitForTimeout(500);
  const n2 = a.pedidos.length;
  const respSemana = a.waitForResponse(r => r.url().includes('/api/insights/occupancy?') && r.ok());
  await a.click('#painelPeriodo [data-atalho="week_to_date"]');
  await respSemana;
  await a.waitForTimeout(600);
  const semana = pedidosDesde(a, n2);
  const mesmoMes = semana.every(x => !x.startsWith('/api/cockpit') && !x.startsWith('/api/relatorios/cota-parte'));
  // Se a semana começou no mês anterior, o fim continua neste mês: o mês das contas mensais não muda.
  confere('"Esta semana" (mesmo mês do fim): ocupação consultada de novo, Cockpit e cota-parte não', pediu(semana, '/api/insights/occupancy') && mesmoMes, semana.join(' '));
  // Preset "90 dias" (HOPE-UX-PERIOD-01): janela móvel inclusiva de 90 dias até hojeSP (mês incompleto incluso); mensais seguem no mês atual.
  const [, , DIA_HOJE] = hojeSP.split('-').map(Number);
  const INI_90 = iso(ANO, MES, DIA_HOJE - 89);
  const n90 = a.pedidos.length;
  const resp90 = a.waitForResponse(r => r.url().includes(`/api/insights/occupancy?from=${INI_90}&to=${hojeSP}`) && r.ok());
  await a.click('#painelPeriodo [data-atalho="last_90_days"]');
  await resp90;
  await a.waitForTimeout(400);
  const p90 = pedidosDesde(a, n90);
  const nota90 = norm(await a.textContent('#painelPeriodoNota'));
  const notaEsperada90 = `Período selecionado: ${ddmm(INI_90)} a ${ddmm(hojeSP)}. Contas mensais: ${mesTxt(MES_ATUAL)}. Indicadores de hoje: hoje. Dados conforme cobertura disponível.`;
  confere('"90 dias": chip selecionado, resumo de 90 dias até hoje, nota gestor clara e mensais sem recarregar', norm(await a.textContent('#painelPeriodo .hcal-chip.selected')) === '90 dias'
    && norm(await a.textContent('#painelPeriodo .hcal-resumo')).startsWith(ddmm(INI_90) + ' a ' + ddmm(hojeSP) + ' · 90 dias')
    && nota90 === notaEsperada90
    && !nota90.includes('Os cartões seguem')
    && p90.includes(`/api/insights/occupancy?from=${INI_90}&to=${hojeSP}`)
    && p90.every(x => !x.startsWith('/api/cockpit') && !x.startsWith('/api/relatorios/cota-parte')), `${nota90} | ${p90.join(' ')}`);

  // ---- Raio-X gerencial (lente Financeiro): fonte e recorte de cada número, sem stale, sem inventar zero ----
  await a.click('#painelPeriodo [data-atalho="month_to_date"]');
  await a.click('#painelLentes [data-lente="financeiro"]');
  await a.waitForFunction(() => /\d/.test(document.getElementById('raioTicketValor')?.textContent || ''), null, { timeout: 10000 }).catch(() => {});
  const metr = await apiGet(token, `/painel/metricas?start_date=${INI_ATUAL}&end_date=${hojeSP}`);
  const txt = async id => norm(await a.textContent('#' + id, { timeout: 2000 }).catch(() => 'AUSENTE'));
  confere('raio-x: visível só na lente Financeiro', await a.isVisible('#painelRaioX'));
  const fonte = await txt('bentoDinheiroFonte');
  confere('raio-x: faturamento diz fonte, mês, parcial e escopo', fonte.includes(mesTxt(MES_ATUAL)) && /parcial/.test(fonte) && /empresa/i.test(fonte) && /comandas fechadas/i.test(fonte), fonte);
  confere('raio-x: ticket = /painel/metricas do período', digitos(await txt('raioTicketValor')) === digitos((metr.ticket_medio_limpo_cents / 100).toFixed(2))
    && (await txt('raioTicketLinha')).includes(`${ddmm(INI_ATUAL)} a ${ddmm(hojeSP)}`), await txt('raioTicketValor') + ' | ' + await txt('raioTicketLinha'));
  confere('raio-x: comandas do mês = /cockpit', await txt('raioComandasValor') === String(ckAtual.faturamento.comandas) && /mês/.test(await txt('raioComandasLinha')), await txt('raioComandasValor'));
  confere('raio-x: assinaturas rotuladas como posição atual da empresa', await txt('raioAssinaturasValor') === String(ckAtual.recorrencia.ativos) && /posição atual · empresa/i.test(await txt('raioAssinaturasLinha')), await txt('raioAssinaturasLinha'));
  const metrAnt = await apiGet(token, `/painel/metricas?start_date=${INI_ANT}&end_date=${FIM_ANT}`);
  confere('CONTROLE NEGATIVO: o conferidor do ticket reprova contra a API do outro período', digitos(await txt('raioTicketValor')) !== digitos((metrAnt.ticket_medio_limpo_cents / 100).toFixed(2)));
  const medidas = await a.$$eval('#painelRaioX .raio-card', ns => ns.map(n => n.getBoundingClientRect()).map(r => [r.width, r.height]));
  confere('raio-x: 4 resumos, alvos ≥ 44px, sem rolagem horizontal em 390px', medidas.length === 4 && medidas.every(([w, h]) => w >= 44 && h >= 44)
    && await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth), JSON.stringify(medidas));
  for (const [id, folha] of [['raioTicket', 'folhaDinheiro'], ['raioOcupacao', 'folhaAgenda']]) {
    const abriu = await a.click('#' + id, { timeout: 2000 }).then(() => a.isVisible('#' + folha)).catch(() => false);
    confere(`raio-x: 1 toque em ${id} abre ${folha}`, abriu);
    await fecharFolhas(a);
    confere(`raio-x: fechar ${folha} mantém a lente Financeiro`, await a.getAttribute('#lenteFinanceiro', 'aria-selected') === 'true');
  }
  // Troca de período com a resposta presa: o número antigo não pode continuar na tela.
  let soltar; const trava = new Promise(r => { soltar = r; });
  const prender = async rota => { await trava; await rota.continue(); };
  await a.route('**/api/painel/metricas?*', prender);
  await a.route('**/api/cockpit?mes=*', prender);
  await a.click('#painelPeriodo [data-atalho="last_month"]');
  await a.waitForTimeout(400);
  const presos = [await txt('raioTicketValor'), await txt('bentoDinheiroValor'), await txt('raioComandasValor')];
  confere('raio-x: trocar o período não deixa número antigo na tela', presos.every(v => v === '…'), presos.join(' | '));
  soltar();
  await a.waitForFunction(() => !/…/.test(document.getElementById('raioTicketValor')?.textContent || '…') && !/…/.test(document.getElementById('raioComandasValor').textContent), null, { timeout: 10000 }).catch(() => {});
  await a.unroute('**/api/painel/metricas?*'); await a.unroute('**/api/cockpit?mes=*');
  confere('raio-x: mês passado é "mês completo" e assinaturas não viram número antigo', /mês completo/.test(await txt('bentoDinheiroFonte')) && await txt('raioAssinaturasValor') === '—', await txt('bentoDinheiroFonte'));
  // KPI ausente é "—", nunca 0.
  await a.route('**/api/painel/metricas?*', async rota => {
    const resp = await rota.fetch(); const corpo = await resp.json();
    corpo.data.ticket_medio_limpo_cents = null; corpo.data.ocupacao_pct = null;
    await rota.fulfill({ response: resp, json: corpo });
  });
  await a.click('#painelPeriodo [data-atalho="month_to_date"]');
  await a.waitForFunction(() => document.getElementById('raioTicketValor')?.textContent === '—', null, { timeout: 10000 }).catch(() => {});
  confere('raio-x: KPI ausente vira "—", não 0', await txt('raioTicketValor') === '—' && await txt('raioOcupacaoValor') === '—', await txt('raioTicketValor'));
  await a.unroute('**/api/painel/metricas?*');
  if (SHOTS) {
    await a.screenshot({ path: path.join(SHOTS, 'raio-x-390.png'), fullPage: true });
    await a.setViewportSize({ width: 1280, height: 900 }); await a.waitForTimeout(300);
    await a.screenshot({ path: path.join(SHOTS, 'raio-x-1280.png') });
    await a.setViewportSize({ width: 390, height: 844 });
  }
  // Preferência: esconder o cartão Dinheiro esconde o Raio-X junto (e restaurar devolve os dois).
  const marcarDinheiro = async v => { await a.locator('#personalizarLista [data-cartao="bentoDinheiro"] input[data-pref="mostrar"]').setChecked(v); await a.waitForTimeout(100); };
  await a.click('#btnPersonalizarPainel');
  await marcarDinheiro(false);
  confere('raio-x: esconder Dinheiro nas preferências esconde o Raio-X', !(await a.isVisible('#bentoDinheiro')) && !(await a.isVisible('#painelRaioX')));
  await marcarDinheiro(true);
  confere('raio-x: restaurar Dinheiro devolve o Raio-X', await a.isVisible('#bentoDinheiro') && await a.isVisible('#painelRaioX'));
  await a.click('#btnPersonalizarPainel');
  await a.click('#painelLentes [data-lente="hoje"]');
  confere('raio-x: some nas outras lentes', !(await a.isVisible('#painelRaioX')));
  confere('gestor sem erro de página nem 4xx/5xx', a.errs.length === 0, a.errs.join(' | '));

  // ---- Recepção ----
  const r = await entrar(b, 'recepcao@dev.local');
  await r.click('#navDashboard');
  await esperarFace(r, 'bentoAgendaValor');
  confere('recepção vê o seletor (a Agenda dela segue o período)', await r.isVisible('#painelPeriodo') && /Agenda segue/.test(await r.textContent('#painelPeriodoNota')));
  const m0 = r.pedidos.length;
  const respR = r.waitForResponse(x => x.url().includes(`/api/insights/occupancy?from=${INI_ANT}&to=${FIM_ANT}`) && x.ok());
  await r.click('#painelPeriodo [data-atalho="last_month"]');
  const occR = (await (await respR).json()).data;
  await r.waitForFunction(t => document.getElementById('bentoAgendaLinha').textContent.includes(t), `de ${ddmm(INI_ANT)} a ${ddmm(FIM_ANT)}`, { timeout: 15000 });
  confere('recepção: Agenda confere com a API no mesmo período', occR.realizada && occR.realizada.de === INI_ANT);
  const daRecepcao = pedidosDesde(r, m0);
  confere('recepção: nenhuma rota de gestão chamada ao trocar', !daRecepcao.some(x => /\/api\/(cockpit|insights\/margin|relatorios\/)/.test(x)), daRecepcao.join(' '));
  const domRaio = await r.evaluate(() => { const n = document.getElementById('painelRaioX'); return { existe: !!n, visivel: !!n && n.getClientRects().length > 0, texto: [...(n?.querySelectorAll('.bento-valor,.bento-linha') || [])].map(x => x.textContent).join('') }; });
  confere('recepção: raio-x sem dinheiro no DOM e sem pedir métricas', domRaio.existe && !domRaio.visivel && domRaio.texto === '' && !r.pedidos.some(x => /\/api\/(painel\/metricas|cockpit)/.test(x)), JSON.stringify(domRaio));
  confere('recepção sem erro de página nem 4xx/5xx', r.errs.length === 0, r.errs.join(' | '));
  confere('sem rolagem horizontal em 390px', await r.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const alvos = await r.locator('#painelPeriodo .hcal-chip').evaluateAll(ns => ns.map(n => n.getBoundingClientRect().height));
  confere('atalhos do seletor com 44px', alvos.every(h => h >= 44), alvos.join(','));
  if (SHOTS) await r.screenshot({ path: path.join(SHOTS, 'painel-periodo-recepcao.png') });

  await b.close();
  console.log(falhas ? `\n${falhas} FALHA(S)` : '\nPainel período: tudo verde.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
