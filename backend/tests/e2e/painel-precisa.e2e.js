// E2E do "Precisa de você" único + Oportunidades de hoje (D-090, parte 2).
// Gestor: a folha mostra UMA lista (ações do Painel + alertas do Cockpit), ordenada por urgência e impacto, sem tema repetido;
// as fontes antigas (#dashboardActionStrip, #ckAlertas) seguem no DOM, escondidas. Recepção: vê as ações e as oportunidades, sem
// alerta de gestão, sem preço e sem soma. Oportunidades: recompra de quem vem hoje (cliente × salão) e quem está sem horário
// (WhatsApp só com número). Estado vazio antes de plantar os dados.
// Controles negativos: cliente com compra vencida mas SEM horário hoje não entra na recompra; compra recente não entra; cliente sem
// número não ganha botão; o detector de preço acha o preço do gestor (então "0 na recepção" vale); a deduplicação por tema não
// junta temas diferentes e o detector de repetição acha a repetição quando ela não é desfeita.
// Uso: node backend/tests/e2e/run-all.js painel-precisa   (E2E_SHOT_DIR=pasta guarda as capturas)
const { autorizacaoAdmin } = require('./sessao-fixture');
const path = require('path');
const { randomUUID } = require('node:crypto');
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
const dia = n => new Date(Date.parse(hojeSP + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const semear = async (tabela, linhas) => {
  const r = await fetch(API + '/__db/' + tabela, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(linhas) });
  confere('preparo: ' + tabela, (await r.json()).ok === true);
};

async function entrar(b, email, preparo = async () => {}) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  p.errs = [];
  p.on('pageerror', e => p.errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') p.errs.push(m.text()); });
  p.on('response', r => { if (r.status() >= 400) p.errs.push(`${r.status()} ${r.url()}`); });
  p.oportunidades = [];
  // D-096: as oportunidades chegam no resumo do Painel (parte `oportunidades`); a rota própria segue valendo se for chamada.
  p.on('response', async r => {
    const rota = new URL(r.url()).pathname;
    if (rota === '/api/insights/oportunidades') p.oportunidades.push(r.status());
    if (rota === '/api/painel/resumo') { try { const c = await r.json(); p.oportunidades.push(c.data.oportunidades.ok ? r.status() : 'parte com erro'); } catch { p.oportunidades.push(r.status()); } }
  });
  await preparo(p);
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(500);
  return p;
}
// Abre o Painel e a folha "Precisa de você" com a lista e as oportunidades já carregadas.
async function abrirPrecisa(p) {
  await p.click('#navDashboard');
  await p.waitForFunction(() => !/…/.test(document.getElementById('bentoPrecisaValor').textContent), null, { timeout: 10000 });
  await abrirFolha(p, 'precisa');
  await p.waitForFunction(() => !document.getElementById('precisaOportCarregando'), null, { timeout: 10000 });
}
// HOPE-QA-PRECISA-01: segura uma rota até `soltar()`; a ordem das respostas vem do teste, não do relógio.
async function segurar(p, rota, responder = r => r.continue()) {
  let soltar; const liberada = new Promise(ok => { soltar = ok; });
  await p.route(u => u.pathname === rota, async r => { await liberada; await responder(r); });
  return soltar;
}
const estadoPrecisa = p => p.evaluate(() => ({
  valor: document.getElementById('bentoPrecisaValor').textContent.trim(), linha: document.getElementById('bentoPrecisaLinha').textContent.trim(),
  ids: [...document.querySelectorAll('#precisaLista .precisa-item')].map(n => n.dataset.pendencia),
  carregando: !!document.getElementById('precisaCarregando'), vazio: !!document.getElementById('precisaVazio')
}));
const textoOport = p => p.innerText('#precisaOportunidades').then(t => t.replace(/\s+/g, ' '));
const linhaCom = (p, texto) => p.locator('#precisaOportunidades .oport-linha').filter({ hasText: texto });
const temPreco = p => p.locator('#precisaOportunidades').evaluate(n => /R\$\s*\d/.test(n.innerText) || !!n.querySelector('.oport-preco, .oport-soma'));
const temasRepetidos = itens => { const vistos = new Set(); const rep = new Set(); for (const i of itens) { if (vistos.has(i.tema)) rep.add(i.tema); vistos.add(i.tema); } return [...rep]; };

(async () => {
  // Preparo: caixa aberto (ação do Painel) e um alerta do Cockpit (avulsos frequentes, impacto 94,90).
  await preparar('/formas-pagamento', { code: 'dinheiro', label: 'Dinheiro' });
  const barba = (await db('servicos')).find(x => x.nome === 'Barba'); const ana = (await db('profissionais')).find(x => x.nome === 'Ana');
  const plano = await preparar('/assinaturas/planos', { nome: 'Plano Precisa', precoCentavos: 9490, comissao: { regra: 'tabela' }, itens: [{ servicoId: barba.id }] });
  confere('preparo: plano criado', plano.ok === true, JSON.stringify(plano.error || ''));
  const cliente = (await db('clientes'))[0];
  for (const k of ['e2e-pr-1', 'e2e-pr-2']) {
    const c = await preparar('/checkout/close', { data: hojeSP, clienteId: cliente.id, idempotencyKey: k, itens: [{ tipo: 'servico', servicoId: barba.id, profissionalId: ana.id }], payments: [{ formaCode: 'dinheiro', valorCentavos: 4000 }] });
    confere('preparo: comanda ' + k, c.ok === true, JSON.stringify(c.error || ''));
  }

  const b = await chromium.launch();

  // ---- 1. Gestor, sem nenhuma oportunidade plantada: lista única e estado vazio ----
  const a = await entrar(b, 'admin@dev.local');
  await abrirPrecisa(a);
  const itens = await a.locator('#precisaLista .precisa-item').evaluateAll(ns => ns.map(n => ({ tema: n.dataset.tema, origem: n.dataset.origem, nivel: n.dataset.nivel, impacto: Number(n.dataset.impacto), id: n.dataset.pendencia })));
  confere('gestor: a lista única traz ações do Painel e alertas do Cockpit', itens.some(i => i.origem === 'painel') && itens.some(i => i.origem === 'cockpit'), JSON.stringify(itens));
  confere('gestor: a ação do caixa e o alerta de avulsos frequentes estão na lista', itens.some(i => i.id === 'caixa') && itens.some(i => i.id === 'avulsos_frequentes'));
  confere('gestor: nenhum tema repetido na lista', temasRepetidos(itens).length === 0, JSON.stringify(temasRepetidos(itens)));
  const rank = { alta: 0, media: 1, info: 2 };
  const ordenada = itens.every((x, i) => i === 0 || rank[itens[i - 1].nivel] < rank[x.nivel] || (rank[itens[i - 1].nivel] === rank[x.nivel] && itens[i - 1].impacto >= x.impacto));
  confere('gestor: ordem por nível e, dentro dele, por impacto', ordenada, JSON.stringify(itens.map(i => i.nivel + ':' + i.impacto)));
  const sem = await a.locator('#precisaLista .precisa-item').evaluateAll(ns => ns.filter(n => !n.querySelector('.precisa-porque')?.textContent.trim() || !n.querySelector('button')).map(n => n.dataset.pendencia));
  confere('gestor: todo item tem motivo e botão de ação', sem.length === 0, sem.join(', '));
  const alturas = await a.locator('#precisaLista button').evaluateAll(bs => bs.map(x => x.getBoundingClientRect().height));
  confere('gestor: botões da lista com 44px ou mais', alturas.length > 0 && alturas.every(h => h >= 44), alturas.join(', '));
  confere('gestor: #dashboardActionStrip e #ckAlertas existem, escondidos, e não duplicam a lista', (await a.locator('#dashboardActionStrip').count()) === 1 && (await a.locator('#ckAlertas').count()) === 1
    && !(await a.isVisible('#dashboardActionStrip')) && !(await a.isVisible('#ckAlertas')));
  const total = itens.length;
  const face = await a.textContent('#bentoPrecisaValor');
  confere('face do cartão: o número é o total da lista única', face.trim() === String(total), `${face} × ${total}`);
  confere('sem oportunidade plantada: "Nenhuma oportunidade hoje." (sem tom de erro)', /Nenhuma oportunidade hoje\./.test(await textoOport(a)) && (await a.locator('#precisaOportunidades [role="status"]').count()) === 0);
  confere('sem oportunidade, a face não fala de oportunidade', !/oportunidade/.test(await a.textContent('#bentoPrecisaLinha')), await a.textContent('#bentoPrecisaLinha'));
  confere('gestor: as oportunidades (resumo do Painel) responderam 200', a.oportunidades.includes(200) && a.oportunidades.every(s => s === 200), JSON.stringify(a.oportunidades));

  // Deduplicação (função pura, no navegador): mesmo tema vira um item; temas diferentes ficam; sem desfazer, o detector acha a repetição.
  const dedupe = await a.evaluate(async () => {
    const { unificar } = await import('/js/ui/painelPrecisa.js');
    const caixaPainel = { tema: 'caixa', origem: 'painel', ordem: 0, nivel: 'media', impactoCentavos: null, titulo: 'Caixa aberto' };
    const caixaCockpit = { tema: 'caixa', origem: 'cockpit', ordem: 1, nivel: 'alta', impactoCentavos: 5000, titulo: 'Caixa sem fechar' };
    const outro = { tema: 'faltas', origem: 'cockpit', ordem: 2, nivel: 'info', impactoCentavos: null, titulo: 'Faltas' };
    return { junto: unificar([caixaPainel, caixaCockpit]), separado: unificar([caixaPainel, outro]), cru: [caixaPainel, caixaCockpit] };
  });
  confere('dedupe: o mesmo tema (caixa) nos dois lados vira um item, o de nível mais alto, com o impacto', dedupe.junto.length === 1 && dedupe.junto[0].nivel === 'alta' && dedupe.junto[0].impactoCentavos === 5000, JSON.stringify(dedupe.junto));
  confere('controle negativo: temas diferentes não são juntados', dedupe.separado.length === 2);
  confere('controle negativo: sem a deduplicação o detector de repetição acha "caixa"', temasRepetidos(dedupe.cru).join() === 'caixa' && temasRepetidos(dedupe.junto).length === 0);
  if (SHOTS) await a.screenshot({ path: path.join(SHOTS, 'precisa-gestor-vazio.png') });
  await fecharFolhas(a);

  // ---- 2. Plantar o cenário de recompra e de clientes sem horário ----
  const empresa = cliente.empresa_id;
  const pomada = randomUUID(); const shampoo = randomUUID();
  const novoCliente = (nome, whatsapp) => ({ id: randomUUID(), empresa_id: empresa, nome, ativo: true, ...(whatsapp ? { whatsapp } : {}) });
  const rita = novoCliente('Rita <i>Recompra</i>');          // vem hoje; pomada vencida pelo próprio intervalo e shampoo pelo do salão
  const beto = novoCliente('Beto Sem Horário Hoje');          // shampoo vencido, mas SEM agendamento hoje: não entra na recompra
  const caio = novoCliente('Caio Voto Salão');
  const dani = novoCliente('Dani Compra Recente');            // vem hoje, mas comprou há 5 dias: não vence
  const marcos = novoCliente('Marcos Sumido', '(11) 98888-7777');
  const nina = novoCliente('Nina Sem Zap');
  await semear('clientes', [rita, beto, caio, dani, marcos, nina]);
  await semear('produtos', [
    { id: pomada, empresa_id: empresa, nome: 'Pomada Dev', ativo: true, preco_venda_centavos: 3500 },
    { id: shampoo, empresa_id: empresa, nome: 'Shampoo Dev', ativo: true, preco_venda_centavos: 2000 }
  ]);
  const comandas = []; const itensComanda = [];
  const compra = (cli, deslocamento, produto, total = 3000) => {
    const id = randomUUID();
    comandas.push({ id, empresa_id: empresa, cliente_id: cli.id, data: dia(deslocamento), status: 'fechado', itens_liquidos_centavos: total, total_recebido_centavos: total, receita_empresa_centavos: total });
    itensComanda.push({ id: randomUUID(), empresa_id: empresa, comando_id: id, tipo: 'produto', produto_id: produto, quantidade: 1 });
  };
  for (const d of [-100, -70, -40]) compra(rita, d, pomada);   // intervalo próprio: 30 dias; última há 40
  compra(rita, -25, shampoo);                                    // uma compra: vale o intervalo do salão (20) e passou
  for (const c of [beto, caio]) { compra(c, -45, shampoo); compra(c, -25, shampoo); } // voto do salão: 20 dias
  compra(dani, -45, shampoo); compra(dani, -5, shampoo);          // voto 40; última há 5: não vence
  comandas.push({ id: randomUUID(), empresa_id: empresa, cliente_id: marcos.id, data: dia(-90), status: 'fechado', itens_liquidos_centavos: 5000, total_recebido_centavos: 5000, receita_empresa_centavos: 5000 });
  comandas.push({ id: randomUUID(), empresa_id: empresa, cliente_id: nina.id, data: dia(-80), status: 'fechado', itens_liquidos_centavos: 5000, total_recebido_centavos: 5000, receita_empresa_centavos: 5000 });
  await semear('comandos', comandas);
  await semear('comando_itens', itensComanda);
  const agenda = (cli, horario) => ({ id: randomUUID(), empresa_id: empresa, profissional_id: ana.id, servico_id: barba.id, cliente_id: cli.id, data: hojeSP, horario, duracao_min: 30, status: 'agendado', valor_centavos: 4000 });
  await semear('agendamentos', [agenda(rita, '14:00:00'), agenda(dani, '15:00:00')]);

  // ---- 2b. Respostas fora de ordem: o cartão só conclui quando toda fonte que o papel vê respondeu ou falhou ----
  const FONTES = { cockpit: ['/api/cockpit', 'avulsos_frequentes'], caixa: ['/api/caixa/fechamento', 'caixa'], retenção: ['/api/painel/resumo', 'chamar'] };
  const falhar = rota => rota.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false, error: { code: 'TESTE', message: 'Falha simulada.' } }) });
  for (const [email, atrasada, outra, falha] of [
    ['admin@dev.local', 'cockpit', 'caixa', false], ['admin@dev.local', 'caixa', 'avulsos_frequentes', false],
    ['admin@dev.local', 'cockpit', 'caixa', true], ['admin@dev.local', 'caixa', 'avulsos_frequentes', true],
    ['admin@dev.local', 'retenção', 'avulsos_frequentes', true], ['recepcao@dev.local', 'caixa', 'confirmar', false]
  ]) {
    const [rota, item] = FONTES[atrasada];
    const caso = `${email.split('@')[0]}, ${atrasada} ${falha ? 'falha' : 'chega'} por último`;
    let soltar;
    const o = await entrar(b, email, async p => { soltar = await segurar(p, rota, falha ? falhar : undefined); });
    // Agenda vazia na tela: é o caso em que o cartão dizia "Tudo em dia" sem ter ouvido as fontes.
    const semAgenda = email.startsWith('recepcao');
    if (semAgenda) await o.evaluate(async () => { const { state, stateBus } = await import('/js/state.js'); state.weekAgenda = {}; stateBus.dispatchEvent(new CustomEvent('agenda:updated')); });
    await o.click('#navDashboard');
    // Todo o resto já chegou: a outra fonte está na lista (ou, na recepção, as oportunidades carregaram).
    if (semAgenda) await o.waitForFunction(() => !document.getElementById('precisaOportCarregando'), null, { timeout: 10000 });
    else await o.waitForFunction(id => document.querySelector(`#precisaLista [data-pendencia="${id}"]`), outra, { timeout: 10000 });
    const antes = await estadoPrecisa(o);
    confere(`${caso}: antes da resposta o cartão diz "Carregando…", sem total nem "nenhum urgente"`, antes.valor === '…' && antes.linha === 'Carregando…', JSON.stringify(antes));
    confere(`${caso}: a lista mostra o que já chegou, avisa que falta e não diz que está vazia`, antes.carregando && !antes.vazio && !antes.ids.includes(item) && (semAgenda || antes.ids.includes(outra)));
    soltar();
    await o.waitForFunction(() => document.getElementById('bentoPrecisaValor').textContent.trim() !== '…', null, { timeout: 10000 });
    const depois = await estadoPrecisa(o);
    confere(`${caso}: depois, total = lista, sem "Carregando…"`, !depois.carregando && depois.valor === String(depois.ids.length), JSON.stringify(depois));
    confere(`${caso}: ${falha ? 'a falha não prende o cartão nem inventa o item' : 'o item atrasado entrou'}`, depois.ids.includes(item) === !falha);
    await o.context().close();
  }

  // ---- 2c. Fonte que falhou não é zero: só diz "Tudo em dia" com todas as fontes válidas ----
  const semComandas = async rota => { const r = await rota.fetch(); const j = await r.json(); (j.data || j).quantidadeComandas = 0; await rota.fulfill({ response: r, json: j }); };
  const vazia = rota => rota.fetch().then(async r => { const j = await r.json(); const dias = j.data || j; for (const d of Object.keys(dias)) if (Array.isArray(dias[d])) dias[d] = []; await rota.fulfill({ response: r, json: j }); });
  const CAIXA = '/api/caixa/fechamento'; const AGENDA = '/api/agenda/semana'; const RESUMO = '/api/painel/resumo';
  const concluir = async o => { await o.waitForFunction(() => document.getElementById('bentoPrecisaValor').textContent.trim() !== '…', null, { timeout: 10000 });
    return { ...(await estadoPrecisa(o)), aviso: (await o.locator('#precisaLista .precisa-aviso').allTextContents()).join(' ') }; };
  const conclui = e => /Tudo em dia|nenhum urgente|Nada pendente/.test(e.valor + ' ' + e.linha) || e.vazio;
  const abrirCom = async (email, rotas) => {
    const o = await entrar(b, email, async p => { for (const [rota, responder] of Object.entries(rotas)) await p.route(u => u.pathname === rota, responder); });
    await o.click('#navDashboard');
    return o;
  };
  const emDia = await abrirCom('recepcao@dev.local', { [CAIXA]: semComandas, [AGENDA]: vazia });
  const ok = await concluir(emDia);
  confere('todas as fontes válidas e sem item: "Tudo em dia", sem aviso', ok.valor === 'Tudo em dia' && ok.vazio && !ok.aviso, JSON.stringify(ok));
  await emDia.context().close();
  for (const [fonte, rotas, falta] of [
    ['caixa', { [CAIXA]: falhar, [AGENDA]: vazia }, /caixa de hoje/],
    ['agenda', { [CAIXA]: semComandas, [AGENDA]: falhar }, /agenda de hoje/],
    ['retenção e oportunidades', { [CAIXA]: semComandas, [AGENDA]: vazia, [RESUMO]: falhar, '/api/insights/retention': falhar, '/api/insights/oportunidades': falhar }, /clientes a chamar.*oportunidades/]
  ]) {
    const o = await abrirCom('recepcao@dev.local', rotas);
    const e = await concluir(o);
    confere(`${fonte} com erro 500 e lista vazia: "Parcial", dizendo o que falta`, e.valor === 'Parcial' && falta.test(e.linha) && falta.test(e.aviso) && !e.ids.length, JSON.stringify(e));
    confere(`${fonte} com erro 500 e lista vazia: não conclui que está tudo em dia`, !conclui(e));
    confere(`${fonte} com erro 500: o papel não ouve falar de fonte que não pode ver`, !/gestão/.test(e.linha + e.aviso));
    await o.context().close();
  }
  const comItens = await abrirCom('admin@dev.local', { '/api/cockpit': falhar });
  const p1 = await concluir(comItens);
  confere('Cockpit com erro 500 e itens conhecidos: mantém os itens e avisa que é parcial', p1.ids.includes('caixa') && p1.ids.includes('confirmar') && p1.valor === String(p1.ids.length) && /alertas de gestão/.test(p1.linha) && /alertas de gestão/.test(p1.aviso), JSON.stringify(p1));
  confere('Cockpit com erro 500 e itens conhecidos: não diz "nenhum urgente"', !conclui(p1));
  await comItens.context().close();
  // O caixa de hoje só vale com resposta de hoje: escolher outro período antes dela não o confirma.
  let soltarHoje;
  const outro = await entrar(b, 'admin@dev.local', async p => { soltarHoje = await segurar(p, CAIXA); });
  await outro.click('#navDashboard'); await abrirFolha(outro, 'caixa');
  const periodo = outro.waitForResponse(r => new URL(r.url()).pathname === '/api/caixa/periodo');
  await outro.click('#caixaPeriodo [data-atalho="last_month"]'); await periodo;
  const p2 = await concluir(outro);
  confere('caixa consultado em outro período: o de hoje aparece como faltando, com os itens conhecidos', /caixa de hoje/.test(p2.linha) && /caixa de hoje/.test(p2.aviso) && p2.ids.includes('confirmar') && !conclui(p2), JSON.stringify(p2));
  soltarHoje(); await outro.context().close();

  // ---- 3. Gestor com oportunidades ----
  const g = await entrar(b, 'admin@dev.local');
  await abrirPrecisa(g);
  const texto = await textoOport(g);
  confere('recompra: Rita aparece com horário, produto, dias e o intervalo do cliente', await linhaCom(g, 'Pomada Dev').filter({ hasText: '14:00' }).filter({ hasText: 'há 40 dias · costuma voltar em 30 dias · intervalo do cliente' }).count() === 1, texto.slice(0, 400));
  confere('recompra: o shampoo usa o intervalo do salão', await linhaCom(g, 'Shampoo Dev').filter({ hasText: 'há 25 dias · costuma voltar em 20 dias · intervalo do salão' }).count() === 1);
  confere('controle negativo: compra vencida SEM horário hoje (Beto) não entra na recompra', await g.locator('#precisaOportunidades [data-oport="recompra"]').filter({ hasText: 'Beto' }).count() === 0);
  confere('controle negativo: compra recente (Dani) não entra', await g.locator('#precisaOportunidades [data-oport="recompra"]').filter({ hasText: 'Dani' }).count() === 0);
  confere('recompra: só as 2 linhas da Rita', await g.locator('#precisaOportunidades [data-oport="recompra"]').count() === 2);
  confere('nome com HTML aparece como texto, sem virar tag', await g.locator('#precisaOportunidades i').count() === 0 && /Rita <i>Recompra<\/i>/.test(texto), texto.slice(0, 200));
  confere('gestor vê o preço de cada produto', /R\$\s*35,00/.test(texto) && /R\$\s*20,00/.test(texto));
  confere('gestor vê a soma estimada marcada como estimativa', /Soma estimada\s*R\$\s*55,00\s*estimativa/i.test(texto), texto.slice(0, 500));
  confere('detector de preço acha o preço do gestor (então o zero da recepção vale)', await temPreco(g) === true);
  const semHorarioG = g.locator('#precisaOportunidades [data-oport="sem-horario"]');
  confere('sem horário: Marcos e Nina, com dias desde a última visita e o intervalo habitual', await semHorarioG.filter({ hasText: 'Marcos Sumido' }).filter({ hasText: '90 dias desde a última visita · costuma voltar em 45 dias' }).count() === 1
    && await semHorarioG.filter({ hasText: 'Nina Sem Zap' }).filter({ hasText: '80 dias desde a última visita' }).count() === 1, (await semHorarioG.allInnerTexts()).join(' | '));
  confere('controle negativo: quem tem horário hoje (Rita, Dani) não aparece em "sem horário"', await semHorarioG.filter({ hasText: /Rita|Dani/ }).count() === 0);
  const zapMarcos = semHorarioG.filter({ hasText: 'Marcos Sumido' }).locator('a.oport-wa');
  const href = await zapMarcos.getAttribute('href');
  confere('WhatsApp de Marcos: link wa.me só com dígitos, com 55', /^https:\/\/wa\.me\/5511988887777(\?text=.*)?$/.test(href || ''), String(href));
  confere('WhatsApp abre em nova aba, sem opener nem referrer', await zapMarcos.getAttribute('target') === '_blank' && await zapMarcos.getAttribute('rel') === 'noopener noreferrer');
  confere('controle negativo: Nina, sem número, não tem botão WhatsApp', await semHorarioG.filter({ hasText: 'Nina Sem Zap' }).locator('a').count() === 0);
  confere('botão WhatsApp com 44px ou mais', (await zapMarcos.boundingBox()).height >= 44);
  // Navegar para wa.me é permitido pela CSP (é navegação, não fetch): a aba abre e nenhuma violação é registrada.
  await g.context().route('https://wa.me/**', rota => rota.fulfill({ status: 200, contentType: 'text/html', body: '<title>wa.me</title>' }));
  const [aba] = await Promise.all([g.context().waitForEvent('page', { timeout: 8000 }).catch(() => null), zapMarcos.click()]);
  if (aba) await aba.waitForLoadState().catch(() => {});
  confere('clicar em WhatsApp abre wa.me em outra aba (CSP não bloqueia a navegação)', !!aba && /^https:\/\/wa\.me\/5511988887777/.test(aba.url()) && !g.errs.some(e => /Content Security Policy|CSP/i.test(e)), aba ? aba.url() : 'sem aba');
  if (aba) await aba.close();
  const linhaFace = await g.textContent('#bentoPrecisaLinha');
  confere('face do cartão resume as oportunidades (4 = 2 recompras + 2 sem horário)', /4 oportunidades hoje/.test(linhaFace), linhaFace);
  const totalG = await g.locator('#precisaLista .precisa-item').count();
  confere('face do cartão: o número segue sendo o total da lista', (await g.textContent('#bentoPrecisaValor')).trim() === String(totalG), `${await g.textContent('#bentoPrecisaValor')} × ${totalG}`);
  confere('o item "clientes para chamar de volta" não repete quem já está em Oportunidades', await g.locator('#precisaLista [data-tema="chamar"]').count() === 0);
  confere('sem rolagem horizontal em 390px', await g.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (SHOTS) { await g.waitForTimeout(300); await g.screenshot({ path: path.join(SHOTS, 'precisa-gestor.png') }); await g.locator('#precisaOportunidades').scrollIntoViewIfNeeded(); await g.screenshot({ path: path.join(SHOTS, 'precisa-oportunidades.png') }); }
  await fecharFolhas(g);
  console.log('GESTOR erros:', JSON.stringify(g.errs));

  // ---- 4. Recepção: ações e oportunidades, sem preço nem soma, sem Cockpit ----
  const r = await entrar(b, 'recepcao@dev.local');
  await abrirPrecisa(r);
  const itensR = await r.locator('#precisaLista .precisa-item').evaluateAll(ns => ns.map(n => ({ origem: n.dataset.origem, id: n.dataset.pendencia })));
  confere('recepção: vê as ações do Painel (caixa) e nenhum alerta do Cockpit', itensR.some(i => i.id === 'caixa') && itensR.every(i => i.origem === 'painel'), JSON.stringify(itensR));
  confere('recepção: nenhum item mostra impacto em R$', await r.locator('#precisaLista .precisa-impacto').count() === 0);
  confere('recepção: vê as oportunidades (recompra da Rita e Marcos sem horário)', await linhaCom(r, 'Pomada Dev').count() === 1 && await linhaCom(r, 'Marcos Sumido').count() === 1);
  confere('recepção: sem preço nem soma estimada', await temPreco(r) === false && !/Soma estimada/.test(await textoOport(r)));
  confere('recepção: o botão WhatsApp vem (a recepção tem clientes:contato)', await r.locator('#precisaOportunidades a.oport-wa').count() === 1);
  confere('recepção: a face fala das oportunidades', /4 oportunidades hoje/.test(await r.textContent('#bentoPrecisaLinha')), await r.textContent('#bentoPrecisaLinha'));
  confere('recepção: as oportunidades (resumo do Painel) responderam 200', r.oportunidades.includes(200) && r.oportunidades.every(s => s === 200), JSON.stringify(r.oportunidades));
  if (SHOTS) await r.screenshot({ path: path.join(SHOTS, 'precisa-recepcao.png') });
  console.log('RECEPÇÃO erros:', JSON.stringify(r.errs));
  if (a.errs.length || g.errs.length || r.errs.length) falhas++;
  await b.close();
  if (falhas) { console.log(`E2E FALHOU (${falhas})`); process.exit(1); }
  console.log('E2E painel-precisa OK');
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
