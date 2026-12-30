const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');

const raiz = resolve(__dirname, '../..');
const source = readFileSync(resolve(raiz, 'apps/business/js/ui/comandas.js'), 'utf8').replace(/^import .*;\n/gm, '');
const DATA = '2026-11-18';
const agenda = (status, horario, profissional_id = 'prof-a') => ({
  id: status, status, horario, profissional_id, data: DATA, cliente_id: 'cli-a', servico_id: 'serv-a'
});
const semana = itens => Object.fromEntries(Array.from({ length: 7 }, (_, i) => utcDia(i - 6)).map(d => [d, itens.filter(a => a.data === d)]));
const utcDia = n => new Date(Date.UTC(2026, 10, 18 + n)).toISOString().slice(0, 10);
const SEMANA = `/agenda/semana?de=${utcDia(-6)}&ate=${DATA}`;
const fechada = {
  id: 'comanda-a', clienteNome: '<Nome>', data: DATA, hora: '11:00:00', status: 'estornado_parcial',
  totalRecebidoCentavos: 5500, itens: [{ descricao: 'Corte & barba', quantidade: 1, valorLiquidoCentavos: 5500 }],
  estornos: [{ tipo: 'parcial', data: DATA, reembolsoCentavos: 1000 }]
};

function elemento(aoFocar) {
  const classes = new Set(['hidden']);
  const atributos = new Map();
  const listeners = new Map();
  return {
    value: '',
    innerHTML: '',
    classList: {
      contains: c => classes.has(c),
      add: c => classes.add(c),
      remove: c => classes.delete(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c))
    },
    setAttribute: (chave, valor) => atributos.set(chave, valor),
    getAttribute: chave => atributos.get(chave),
    addEventListener: (tipo, fn) => listeners.set(tipo, fn),
    focus(opcoes) { aoFocar(this); this.opcoesDeFoco = opcoes; },
    contains: () => true,
    replaceChildren() { this.innerHTML = ''; },
    digitar(texto) { this.value = texto; return listeners.get('input')(); },
    blur() {},
    // `seletor` diz em que tipo de botão tocou; sem ele, qualquer busca acha o alvo.
    click: (alvo, seletor) => listeners.get('click')({ target: { closest: s => (!seletor || s.includes(seletor) ? alvo : null) } })
  };
}

let montagem = 0;
async function montar(permissoes, responder) {
  const utils = await import(pathToFileURL(resolve(raiz, 'js/utils.js')));
  const { alcanceDaPermissao, podeFecharAtendimento, avisoDiaFuturo } = await import(pathToFileURL(resolve(raiz, 'js/state.js')));
  // D-082/D-127: o período do histórico é o HopeDateCalendar (componente + motor puro).
  const { buscar, BUSCA_CLIENTE, AVISO_PARECIDOS } = await import(pathToFileURL(resolve(raiz, 'js/components/fuzzy-field.js')));
  const periodoMod = { ...(await import(pathToFileURL(resolve(raiz, 'js/ui/components/dateCalendar.js')))), ...(await import(pathToFileURL(resolve(raiz, 'js/calendar-grid.js')))) };
  const els = new Map();
  const document = {
    querySelector: seletor => (seletor.startsWith('.nav-btn[data-tab="agenda"') ? document.getElementById('navAgenda') : null),
    getElementById(id) {
      if (!els.has(id)) els.set(id, elemento(no => { document.activeElement = no; }));
      return els.get(id);
    }
  };
  const lista = document.getElementById('comandasRegistros');
  lista.querySelectorAll = seletor => {
    const atributo = seletor.slice('button['.length, -1);
    return [...lista.innerHTML.matchAll(new RegExp(`${atributo}="([^"]+)"`, 'g'))].map(([, id]) => {
      const linha = document.getElementById(`linha-${id}`);
      linha.getAttribute = () => id;
      return linha;
    });
  };
  const window = {
    scrollX: 0,
    scrollY: 0,
    scrollTo(x, y) { this.scrollX = x; this.scrollY = y; }
  };
  const chamadas = [];
  const estornos = [];
  const fixture = {
    document, window, alcanceDaPermissao, podeFecharAtendimento, avisoDiaFuturo,
    state: { catalog: { formas_pagamento: [], clientes: [{ id: 'cli-a', nome: 'Ana Souza' }, { id: 'cli-b', nome: 'Beto Lima' }], servicos: [] }, session: { principal: 'user', role: 'profissional', profissional_id: 'prof-a', permissoes }, activeTab: 'checkout' },
    stateBus: new EventTarget(),
    findClienteNome: () => '<Nome>',
    findProfissionalNome: () => 'Profissional',
    findServicoNome: () => 'Corte',
    centsToBRL: utils.centsToBRL,
    escapeHtml: utils.escapeHtml,
    addDays: utils.addDays, formatDDMM: utils.formatDDMM,
    agoraNoSalao: () => fixture.horaDoSalao,
    // O aviso do próximo horário pode ser para daqui a horas: não segura o processo do teste.
    setTimeout: (fn, ms) => { const t = globalThis.setTimeout(fn, ms); t.unref?.(); return t; },
    openModal: id => document.getElementById(id).classList.toggle('hidden', false),
    closeModal: id => document.getElementById(id).classList.toggle('hidden', true),
    confirmAction: async () => true, showBanner: () => {},
    podeEstornar: () => alcanceDaPermissao(fixture.state.session, 'comanda:estornar') === 'total',
    abrirEstornoDaComanda: c => estornos.push(c.id),
    buscar, BUSCA_CLIENTE, AVISO_PARECIDOS, CSS: { escape: x => x }, showToast: aviso => { fixture.avisos.push(aviso); }, avisos: [],
    temRascunhoCheckout: () => false,
    onAuthContextChanged: callback => { fixture.limpar = callback; },
    api: (rota, opcoes) => {
      chamadas.push(opcoes ? `${opcoes.method} ${rota}` : rota);
      return responder(rota, opcoes);
    },
    ...periodoMod,
    WEEKDAY_LABELS: utils.WEEKDAY_LABELS
  };
  fixture.horaDoSalao = { dia: DATA, segundos: 12 * 3600 };
  globalThis.__comandasListFixture = fixture;
  let mod;
  try {
    const script = `const {${Object.keys(fixture).join(', ')} } = globalThis.__comandasListFixture;\n${source}\n// montagem ${++montagem}`;
    mod = await import('data:text/javascript;base64,' + Buffer.from(script).toString('base64'));
    mod.initComandas(() => { fixture.state.activeTab = 'checkout'; });
  } finally {
    delete globalThis.__comandasListFixture;
  }
  return { ...fixture, ...mod, irPara: relogio => { fixture.horaDoSalao = relogio; }, chamadas, estornos, el: document.getElementById };
}

const TUDO = { 'agenda:ver': 'total', 'agenda:atender': 'total', 'comanda:fechar': 'total', 'comanda:historico': 'total', 'comanda:estornar': 'total', 'clientes:ver': 'total', 'agenda:criar': 'total' };
const resumoDe = l => ({ comandas: l.length, vendidoCentavos: 5500, recebidoCentavos: 5500, estornadoCentavos: 1000 });
const servidor = (itens, vendas = [fechada]) => rota => (rota.startsWith('/agenda/semana') ? semana(typeof itens === 'function' ? itens() : itens) : { comandas: vendas, resumo: resumoDe(vendas) });
const htmlDe = f => f.el('comandasRegistros').innerHTML.replace(/\u00a0/g, ' ');
const resumoDaTela = f => f.el('comandasResumo').innerHTML.replace(/\u00a0/g, ' ').replace(/<[^>]+>/g, '|');
const tocar = (f, id, tipo) => f.el('comandasRegistros').click({ getAttribute: () => id }, `data-comandas-${tipo}`);
const irAoDia = (f, dia) => f.el('comandasDias').click({ getAttribute: () => dia });
const oculto = (f, id) => f.el(id).classList.contains('hidden');

test('Hoje: o que passou da hora sobe, quem está na cadeira vem antes, e um pedido de agenda cobre 7 dias', async () => {
  const atrasado = { ...agenda('agendado', '17:00:00'), id: 'sabado', data: utcDia(-4) };
  const meu = agenda('aguardando', '14:00:00');
  const colega = agenda('confirmado', '13:00:00', 'prof-b');
  const cadeira = { ...agenda('em_atendimento', '09:00:00'), duracao_min: 30 };
  const f = await montar({ 'agenda:ver': 'total', 'comanda:fechar': 'proprio' },
    servidor([colega, agenda('concluido', '08:00:00'), meu, agenda('cancelado', '11:00:00'), atrasado, cadeira]));
  const prefill = [];
  f.stateBus.addEventListener('checkout:prefill', e => prefill.push(e.detail));
  await f.abrirComandas();
  assert.deepEqual(f.chamadas, [SEMANA]);
  const lista = htmlDe(f);
  assert.doesNotMatch(lista, /cancelado|concluido|<Nome>/);
  assert.match(lista, /Passou da hora, sem cobrança · 1[\s\S]*"sabado"[\s\S]*Agora e depois · 3[\s\S]*"em_atendimento"[\s\S]*"confirmado"[\s\S]*"aguardando"/);
  assert.match(f.el('comandasDias').innerHTML, new RegExp(`data-comandas-dia="${utcDia(-4)}"[^>]*sem cobrança`));
  // Sem comanda:historico, nenhum valor aparece. Colega não ganha Cobrar.
  assert.doesNotMatch(lista + resumoDaTela(f), /R\$|Recebid/);
  assert.doesNotMatch(lista, /data-comandas-checkout="confirmado"/);
  tocar(f, colega.id, 'agenda');
  assert.doesNotMatch(f.el('comandasDetalheConteudo').innerHTML, /btnComandaDoAtendimento/);
  f.el('comandasDetalhe').click({}, '#btnComandaDoAtendimento');
  assert.deepEqual(prefill, []);
  tocar(f, meu.id, 'agenda');
  assert.match(f.el('comandasDetalheConteudo').innerHTML, /&lt;Nome&gt;[\s\S]*btnComandaDoAtendimento/);
  f.el('comandasDetalhe').click({}, '#btnComandaDoAtendimento');
  assert.deepEqual(prefill, [meu]);
  tocar(f, atrasado.id, 'checkout');
  assert.deepEqual(prefill.at(-1), atrasado);
  f.stateBus.dispatchEvent(new Event('checkout:draft-open'));
  assert.equal(oculto(f, 'comandasHome'), true);
  assert.equal(oculto(f, 'comandasDetalhe'), true);
  assert.equal(oculto(f, 'comandasCheckout'), false);
});

test('Só histórico: lê apenas a rota financeira; recibo preserva venda e estorno, sem cobrar', async () => {
  const f = await montar({ 'comanda:historico': 'total' }, () => ({ comandas: [fechada], resumo: resumoDe([fechada]) }));
  await f.abrirComandas();
  assert.deepEqual(f.chamadas, [`/comandas?data=${DATA}`]);
  assert.equal(oculto(f, 'btnNovaComanda'), true);
  tocar(f, fechada.id, 'historico');
  const detalhe = f.el('comandasDetalheConteudo').innerHTML;
  assert.match(detalhe, /&lt;Nome&gt;[\s\S]*Estorno parcial[\s\S]*Corte &amp; barba[\s\S]*R\$ 55,00[\s\S]*R\$ 10,00[\s\S]*Ficou recebido[\s\S]*R\$ 45,00/);
  assert.doesNotMatch(detalhe, /btnComandaDoAtendimento|data-comandas-estornar/);
});

test('#344 consulta de comanda da agenda em blocos, sem editar/cobrar/estornar nem chamar API', async () => {
  const f = await montar(TUDO, servidor([]));
  const antes = f.chamadas.length;
  const html = f.detalheHistorico({ ...fechada, estornavel: true, pagamentos: [{formaCode: 'pix', valorCentavos: 5500}] }, true, 2);
  assert.match(html, /agendaReciboTitulo[\s\S]*&lt;Nome&gt;[\s\S]*Somente leitura · 2 horário\(s\)[\s\S]*co-bloco[\s\S]*Corte &amp; barba[\s\S]*Pagamento[\s\S]*Estornos[\s\S]*Ficou recebido/);
  assert.doesNotMatch(html, /btnComandaDoAtendimento|data-comandas-estornar|<button/);
  assert.strictEqual(f.chamadas.length, antes);
});

test('Estornar aparece só com permissão e dentro do prazo, e abre o formulário de sempre', async () => {
  const f = await montar(TUDO, servidor([], [{ ...fechada, estornavel: true }, { ...fechada, id: 'velha', estornavel: false }]));
  await f.abrirComandas();
  tocar(f, 'velha', 'historico');
  assert.doesNotMatch(f.el('comandasDetalheConteudo').innerHTML, /data-comandas-estornar/);
  tocar(f, fechada.id, 'historico');
  assert.match(f.el('comandasDetalheConteudo').innerHTML, /data-comandas-estornar/);
  f.el('comandasDetalhe').click({}, 'data-comandas-estornar');
  assert.deepEqual(f.estornos, [fechada.id]);
  assert.equal(f.chamadas.some(c => /estorno/.test(c)), false);
});

test('D-152: dia futuro não oferece Cobrar na lista nem no detalhe, e o detalhe diz por quê', async () => {
  const amanha = { ...agenda('confirmado', '10:00:00'), data: utcDia(1), valor_centavos: 7000 };
  const f = await montar(TUDO, rota => (rota.includes(`de=${utcDia(1)}`) ? { [utcDia(1)]: [amanha] } : servidor([])(rota)));
  await f.abrirComandas();
  await irAoDia(f, utcDia(1));
  assert.deepEqual(f.chamadas.slice(2), [SEMANA, `/agenda/semana?de=${utcDia(1)}&ate=${utcDia(1)}`], 'futuro não consulta comandas');
  assert.match(htmlDe(f), /R\$ 70,00<small>previsto/);
  assert.doesNotMatch(htmlDe(f), /data-comandas-checkout/);
  assert.doesNotMatch(resumoDaTela(f), /Recebido/);
  tocar(f, amanha.id, 'agenda');
  const detalhe = () => f.el('comandasDetalheConteudo').innerHTML;
  assert.match(detalhe(), /só fecha no dia do atendimento ou depois/);
  assert.doesNotMatch(detalhe(), /btnComandaDoAtendimento|Cobrar/);
  // Nem um botão que tenha sobrado na tela abre a comanda.
  let abriu = 0;
  f.stateBus.addEventListener('checkout:prefill', () => { abriu++; });
  f.el('comandasDetalhe').click({}, '#btnComandaDoAtendimento');
  assert.equal(abriu, 0);
  assert.doesNotMatch(f.el('comandasDetalheConteudo').innerHTML, /Cliente faltou/);
});

test('D-152: o dia que libera a comanda é o do salão, e o aviso só aparece para quem pode fechar', async () => {
  const { podeFecharAtendimento, avisoDiaFuturo } = await import(pathToFileURL(resolve(raiz, 'js/state.js')));
  const todos = { principal: 'user', permissoes: { 'comanda:fechar': 'total' } };
  const casos = [[utcDia(-1), true], [DATA, true], [utcDia(1), false]];
  for (const [data, pode] of casos) {
    const item = { data, horario: '23:59:00', profissional_id: 'prof-a' };
    assert.equal(podeFecharAtendimento(todos, item, DATA), pode, data);
    assert.equal(Boolean(avisoDiaFuturo(todos, item, DATA)), !pode, data);
    assert.equal(avisoDiaFuturo({ principal: 'user', permissoes: {} }, item, DATA), '', 'sem permissão não há o que explicar');
    assert.equal(avisoDiaFuturo(todos, { ...item, status: 'concluido' }, DATA), '', 'já cobrado não pede explicação');
  }
});

test('D-152: "Trazer para hoje" só aparece no horário futuro que a pessoa pode remarcar', async () => {
  const { podeTrazerParaHoje } = await import(pathToFileURL(resolve(raiz, 'js/state.js')));
  const sessao = (editar, fechar = 'total') => ({ principal: 'user', profissional_id: 'prof-a', permissoes: { 'comanda:fechar': fechar, 'agenda:editar': editar } });
  const item = { data: utcDia(1), status: 'agendado', profissional_id: 'prof-b' };
  const pode = (extra, s = sessao('total')) => podeTrazerParaHoje(s, { ...item, ...extra }, DATA);
  for (const status of ['agendado', 'confirmado', 'aguardando']) assert.equal(pode({ status }), true, status);
  for (const status of ['em_atendimento', 'concluido', 'fechado', 'no_show', 'cancelado', 'reagendado']) assert.equal(pode({ status }), false, status);
  assert.equal(pode({ data: DATA }), false, 'hoje já fecha');
  assert.equal(pode({ data: utcDia(-1) }), false, 'dia passado já fecha');
  assert.equal(pode({ grupo_id: 'g' }), false, 'uma etapa não sai sozinha do atendimento com vários serviços');
  for (const sinal of ['pending', 'paid']) assert.equal(pode({ deposit_status: sinal }), false, 'sinal ' + sinal);
  assert.equal(pode({ deposit_status: 'none' }), true, 'sem sinal');
  assert.equal(pode({}, sessao(undefined)), false, 'sem permissão de editar a agenda');
  assert.equal(pode({}, sessao('proprio')), false, 'horário de colega');
  assert.equal(pode({ profissional_id: 'prof-a' }, sessao('proprio', 'proprio')), true, 'o próprio horário');
});

test('Cliente faltou: só depois da hora, só para quem não chegou, e grava falta sem cobrar', async () => {
  let itens = [{ ...agenda('agendado', '09:00:00'), duracao_min: 30 }, { ...agenda('aguardando', '08:00:00'), duracao_min: 30 }, agenda('confirmado', '18:00:00')];
  const f = await montar(TUDO, (rota, opcoes) => {
    if (opcoes?.method === 'PATCH') { assert.deepEqual(opcoes.body, { novoStatus: 'no_show' }); itens = itens.slice(1); return {}; }
    return servidor(() => itens)(rota);
  });
  await f.abrirComandas();
  for (const id of ['aguardando', 'confirmado']) {
    tocar(f, id, 'agenda');
    assert.doesNotMatch(f.el('comandasDetalheConteudo').innerHTML, /Cliente faltou/, id);
  }
  tocar(f, 'agendado', 'agenda');
  await f.el('comandasDetalhe').click({}, 'data-comandas-faltou');
  assert.equal(f.chamadas.filter(c => c === 'PATCH /agenda/agendado/status').length, 1);
  assert.doesNotMatch(htmlDe(f), /"agendado"/);
});

test('Respostas atrasadas não substituem outro dia nem exibem dados após mudança de contexto', async () => {
  let concluir;
  const aguardar = new Promise(resolve => { concluir = resolve; });
  let primeira = true;
  const f = await montar({ 'comanda:historico': 'total' }, () => {
    if (primeira) { primeira = false; return aguardar; }
    return { comandas: [fechada], resumo: resumoDe([fechada]) };
  });
  const antiga = f.abrirComandas();
  await irAoDia(f, utcDia(-1));
  concluir({ comandas: [{ ...fechada, id: 'atrasada' }], resumo: resumoDe([fechada]) });
  await antiga;
  assert.match(htmlDe(f), /data-comandas-historico="comanda-a"/);
  assert.doesNotMatch(htmlDe(f), /atrasada/);
  tocar(f, fechada.id, 'historico');
  f.limpar();
  for (const id of ['comandasRegistros', 'comandasDetalheConteudo', 'comandasResumo', 'comandasDias']) assert.equal(f.el(id).innerHTML, '', id);
});

test('Voltar de um detalhe mantém dia, lista, foco e posição sem consultar o servidor novamente', async () => {
  const f = await montar(TUDO, servidor([]));
  await f.abrirComandas();
  await irAoDia(f, utcDia(-1));
  f.window.scrollTo(0, 744);
  tocar(f, fechada.id, 'historico');
  f.window.scrollTo(0, 0);
  await f.el('btnVoltarComandas').click();
  assert.deepEqual(f.chamadas, [SEMANA, `/comandas?data=${DATA}`, SEMANA, `/comandas?data=${utcDia(-1)}`], 'agenda e caixa são lidos juntos; voltar não consulta');
  assert.equal(f.document.activeElement, f.el(`linha-${fechada.id}`));
  assert.deepEqual(f.document.activeElement.opcoesDeFoco, { preventScroll: true });
  assert.equal(f.window.scrollY, 744);
});

test('Voltar atualiza apenas se agenda, caixa ou estorno invalidaram a lista enquanto o detalhe estava aberto', async () => {
  const meu = agenda('aguardando', '13:00:00');
  let itens = [meu];
  const f = await montar({ 'agenda:ver': 'total', 'comanda:fechar': 'proprio' }, servidor(() => itens));
  const { el, stateBus, document } = f;
  await f.abrirComandas();
  tocar(f, meu.id, 'agenda');
  stateBus.dispatchEvent(new Event('agenda:updated'));
  assert.equal(f.chamadas.length, 1);
  await el('btnVoltarComandas').click();
  assert.equal(f.chamadas.length, 2);
  assert.equal(document.activeElement, el(`linha-${meu.id}`));
  tocar(f, meu.id, 'agenda');
  stateBus.dispatchEvent(new Event('checkout:draft-open'));
  itens = [];
  stateBus.dispatchEvent(new CustomEvent('checkout:closed', { detail: { comandoId: fechada.id } }));
  assert.equal(f.chamadas.length, 2);
  await el('btnVoltarCheckoutComandas').click();
  assert.equal(f.chamadas.length, 3);
  assert.doesNotMatch(htmlDe(f), /"aguardando"/);
  assert.equal(document.activeElement, el('comandasTitulo'));
});

test('Depois de cobrar, a lista antiga não fica à vista se a leitura falhar; sem cobrança, fica com a hora', async () => {
  let falha = false;
  const responder = servidor([agenda('confirmado', '13:00:00')]);
  const f = await montar(TUDO, rota => (falha ? Promise.reject(new Error('sem rede')) : responder(rota)));
  await f.abrirComandas();
  falha = true;
  f.stateBus.dispatchEvent(new Event('agenda:updated'));
  await new Promise(setImmediate);
  assert.match(f.el('comandasStatus').textContent, /lista das 12:00/);
  assert.match(htmlDe(f), /"confirmado"/);
  f.stateBus.dispatchEvent(new CustomEvent('checkout:closed', { detail: {} }));
  await new Promise(setImmediate);
  assert.match(f.el('comandasStatus').textContent, /Não foi possível carregar/);
  assert.doesNotMatch(htmlDe(f), /"confirmado"/);
  assert.equal(oculto(f, 'btnComandasTentar'), false);
  falha = false;
  await f.el('btnComandasTentar').click();
  assert.match(htmlDe(f), /"confirmado"/);
  assert.equal(f.el('comandasStatus').textContent, '');
});

test('voltar da venda avulsa conserva o dia e o foco no botão de retomada, sem repetir a consulta', async () => {
  const f = await montar({ 'agenda:ver': 'total', 'comanda:fechar': 'total' }, servidor([]));
  const { el, stateBus, document, window } = f;
  stateBus.addEventListener('checkout:new', () => stateBus.dispatchEvent(new Event('checkout:draft-open')));
  await f.abrirComandas();
  await irAoDia(f, utcDia(-2));
  const antes = f.chamadas.length;
  window.scrollTo(0, 117);
  el('btnNovaComanda').click();
  window.scrollTo(0, 0);
  await el('btnVoltarCheckoutComandas').click();
  assert.equal(f.chamadas.length - antes, 0, 'consultas ao voltar ao dia já carregado');
  assert.equal(document.activeElement, el('btnNovaComanda'));
  assert.equal(window.scrollY, 117);
  assert.match(el('comandasDias').innerHTML, new RegExp(`data-comandas-dia="${utcDia(-2)}" aria-pressed="true"`));
});

test('aberta pela Agenda, a comanda volta para a Agenda; se a aba sumiu, cai em Comandas', async () => {
  const item = { ...agenda('confirmado', '14:00:00'), data: utcDia(2) };
  const f = await montar({ 'agenda:ver': 'total', 'comanda:fechar': 'proprio' }, rota => (rota.includes(`de=${utcDia(2)}`) ? { [utcDia(2)]: [item] } : semana([])));
  f.state.activeTab = 'agenda';
  f.stateBus.dispatchEvent(new CustomEvent('checkout:draft-open', { detail: item }));
  assert.equal(f.state.activeTab, 'checkout');
  assert.deepEqual(f.chamadas, []);
  const abas = [];
  f.stateBus.addEventListener('tab:change', e => { abas.push(e.detail); f.state.activeTab = e.detail; });
  f.el('navAgenda').classList.remove('hidden');
  await f.el('btnVoltarCheckoutComandas').click();
  assert.deepEqual([abas, f.chamadas, oculto(f, 'comandasCheckout')], [['agenda'], [], true], 'sem ler a lista que ninguém vê');
  // Fechou pela tela do resultado: o aviso aparece na chegada, com Desfazer por mais tempo.
  f.stateBus.dispatchEvent(new CustomEvent('checkout:draft-open', { detail: item }));
  f.stateBus.dispatchEvent(new CustomEvent('checkout:sair', { detail: { tipo: 'success', titulo: 'Retorno marcado', mensagem: 'x', desfazer: () => {} } }));
  assert.deepEqual([abas, f.avisos.map(a => [a.title, a.duration, a.action.label])], [['agenda', 'agenda'], [['Retorno marcado', 8000, 'Desfazer']]]);
  // Fora da comanda, o aviso não tira ninguém da tela em que está.
  f.stateBus.dispatchEvent(new CustomEvent('checkout:sair', { detail: { tipo: 'success', titulo: 'y' } }));
  assert.equal(abas.length, 2);
  f.stateBus.dispatchEvent(new CustomEvent('checkout:draft-open', { detail: item }));
  f.el('navAgenda').classList.add('hidden');
  await f.el('btnVoltarCheckoutComandas').click();
  assert.equal(abas.length, 2);
  assert.deepEqual([f.chamadas, oculto(f, 'comandasHome')], [[SEMANA], false]);
});

test('Leitura pendente encerra loading, permite tentar de novo e ignora a resposta antiga', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let concluirAntiga;
  let chamadas = 0;
  const antiga = new Promise(resolve => { concluirAntiga = resolve; });
  const f = await montar({ 'comanda:historico': 'total' }, () => ++chamadas === 1 ? antiga : { comandas: [fechada], resumo: resumoDe([fechada]) });
  const { el } = f;
  const primeira = f.abrirComandas();
  assert.equal(el('comandasRegistros').getAttribute('aria-busy'), 'true');
  t.mock.timers.tick(15000);
  await primeira;
  assert.equal(el('comandasRegistros').getAttribute('aria-busy'), 'false');
  assert.match(el('comandasStatus').textContent, /Tempo de espera esgotado/);
  await el('btnComandasTentar').click();
  assert.match(htmlDe(f), /comanda-a/);
  concluirAntiga({ comandas: [{ ...fechada, id: 'resposta-antiga' }] });
  await Promise.resolve();
  assert.doesNotMatch(htmlDe(f), /resposta-antiga/);
});

test('Período: comandas vão até hoje, agenda em pedaços de 7 dias, dias agrupados sem cabeçalho repetido', async () => {
  const f = await montar(TUDO, rota => (rota.startsWith('/comandas') ? { comandas: [
    { ...fechada, id: 'antigo-a', data: utcDia(-9) }, { ...fechada, id: 'recente', data: utcDia(-8) }, { ...fechada, id: 'antigo-b', data: utcDia(-9), hora: '09:00:00' }
  ], resumo: resumoDe([1, 2, 3]) } : {}));
  await f.abrirComandas();
  f.el('btnComandasPeriodo').click();
  f.el('comandasCalendario').click({ dataset: { atalho: 'this_month' } });
  await new Promise(setImmediate);
  assert.deepEqual(f.chamadas.filter(c => c.startsWith('/comandas')).at(-1), `/comandas?inicio=2026-11-01&fim=${DATA}`);
  assert.equal(f.chamadas.filter(c => c.startsWith('/agenda')).length, 1 + 1 + 5);
  const html = htmlDe(f);
  assert.equal((html.match(/<h3>/g) || []).length, 2);
  assert.ok(html.indexOf('recente') < html.indexOf('antigo-a') && html.indexOf('antigo-a') < html.indexOf('antigo-b'));
  assert.equal(oculto(f, 'comandasDias'), true);
  await f.el('btnComandasHoje').click();
  assert.equal(oculto(f, 'comandasDias'), false);
});

test('Resumo mostra o recebido já sem os estornos, soma o que falta cobrar e filtra ao toque', async () => {
  let resumo = { comandas: 14, vendidoCentavos: 130200, recebidoCentavos: 130200, estornadoCentavos: 11000 };
  const itens = [{ ...agenda('confirmado', '13:00:00'), valor_centavos: 7000 }, { ...agenda('agendado', '15:00:00'), valor_centavos: 4500 }];
  const f = await montar(TUDO, rota => (rota.startsWith('/agenda') ? semana(itens) : { comandas: [fechada], resumo }));
  await f.abrirComandas();
  assert.match(resumoDaTela(f), /Recebido líquido\|+R\$ 1\.192,00\|+estornado R\$ 110,00\|+A cobrar, previsto\|+R\$ 115,00\|+2 atendimentos/);
  const filtrar = tipo => f.el('comandasResumo').click({ getAttribute: () => tipo });
  filtrar('recebido');
  assert.doesNotMatch(htmlDe(f), /data-comandas-agenda/);
  assert.match(htmlDe(f), /data-comandas-historico/);
  filtrar('falta');
  assert.match(htmlDe(f), /data-comandas-agenda/);
  assert.doesNotMatch(htmlDe(f), /data-comandas-historico/);
  resumo = { comandas: 3, vendidoCentavos: 13000, recebidoCentavos: 13000, estornadoCentavos: 0 };
  await f.abrirComandas();
  assert.match(resumoDaTela(f), /Recebido\|+R\$ 130,00\|+3 comandas/);
});

test('Linha recebida mostra serviço, profissional e forma de pagamento, com texto escapado', async () => {
  const venda = {
    ...fechada, status: 'fechado', estornos: [],
    itens: [
      { tipo: 'servico', descricao: 'Corte & barba', quantidade: 1, valorLiquidoCentavos: 4000, profissionalId: 'prof-a' },
      { tipo: 'produto', descricao: null, quantidade: 2, valorLiquidoCentavos: 1500, profissionalId: 'prof-a' }
    ],
    pagamentos: [{ formaCode: '<pix>', valorCentavos: 5500 }]
  };
  const f = await montar(TUDO, servidor([], [venda, { ...venda, id: 'fiada', hora: '10:00:00', recebidoCentavos: 4000, fiadoCentavos: 1500 }, { ...fechada, id: 'antiga', hora: '09:00:00', itens: [], pagamentos: undefined }]));
  await f.abrirComandas();
  const [nova, fiada, antiga] = htmlDe(f).split('</li>');
  assert.match(nova, /<small>Corte &amp; barba, Produto · Profissional<\/small>[\s\S]*R\$ 55,00<small>&lt;pix&gt;<\/small>/);
  assert.match(fiada, /R\$ 40,00<small[^>]*>Fiado R\$ 15,00/);
  assert.match(antiga, /R\$ 45,00<small[^>]*>Estorno parcial/);
});

test('Detalhe da venda diz quem deu a cortesia ou combinou o preço, com a tabela ao lado', async () => {
  const item = (valorLiquidoCentavos, extra) => ({ tipo: 'servico', descricao: 'Corte', quantidade: 1, valorLiquidoCentavos, profissionalId: 'prof-a', ...extra });
  const venda = { ...fechada, status: 'fechado', estornos: [], precoPor: '<Rita>',
    itens: [item(0, { ajustePreco: 'cortesia', precoTabelaCentavos: 6000 }), item(4500, { ajustePreco: 'combinado', precoTabelaCentavos: 6000 }), item(6000)] };
  const f = await montar(TUDO, servidor([], [venda]));
  await f.abrirComandas();
  tocar(f, venda.id, 'historico');
  const linhas = f.el('comandasDetalheConteudo').innerHTML.split('<li').filter(l => /Corte/.test(l));
  assert.match(linhas[0], /cortesia por &lt;Rita&gt;, tabela R\$ 60,00[\s\S]*R\$ 0,00/);
  assert.match(linhas[1], /preço combinado por &lt;Rita&gt;, tabela R\$ 60,00[\s\S]*R\$ 45,00/);
  assert.doesNotMatch(linhas[2], /Rita|tabela/);
});

test('Busca: uma pessoa certa responde última e próxima vez; horário de hoje que passou é cobrança, não próxima', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const vencido = { ...agenda('agendado', '09:00:00'), duracao_min: 30, valor_centavos: 7000 };
  const futura = { id: 'fut', data: utcDia(5), horario: '15:00', status: 'confirmado', servicoNome: 'Barba', profissionalNome: 'Caio' };
  const feita = { id: 'v1', data: utcDia(-21), horario: '10:00', status: 'concluido', servicoNome: 'Corte', profissionalNome: '<Davi>' };
  const ficha = {
    escopo: 'salao', proximoAgendamento: { id: vencido.id, data: DATA, horario: '09:00', status: 'agendado', servicoNome: 'Corte', profissionalNome: 'Davi' },
    resumo: { ultimaVisita: utcDia(-21), diasDesdeUltimaVisita: 21, cicloMedioDias: 14 }, ultimasVisitas: [futura, feita]
  };
  const f = await montar(TUDO, rota => (rota.endsWith('/ficha') ? ficha : servidor([vencido], [])(rota)));
  await f.abrirComandas();
  f.el('comandasBusca').digitar('ana');
  t.mock.timers.tick(400);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(f.chamadas.at(-1), '/clientes/cli-a/ficha');
  const html = htmlDe(f);
  assert.match(html, /Última vez<\/small><strong>Qua, 28\/10[\s\S]*há 21 dias[\s\S]*Corte com &lt;Davi&gt;/);
  assert.match(html, /Próxima vez<\/small><strong>Seg, 23\/11[\s\S]*Barba com Caio/);
  assert.match(html, /Cobrar hoje · R\$ 70,00/);
  f.el('comandasBusca').digitar('beot');
  assert.match(htmlDe(f), /parecidos, confira[\s\S]*Beto Lima/);
  f.el('btnComandasLimpar').click();
  assert.match(htmlDe(f), /Passou da hora/);
});

test('Busca sem clientes:ver não lista nem consulta clientes', async () => {
  const f = await montar({ 'agenda:ver': 'total' }, servidor([]));
  await f.abrirComandas();
  f.el('comandasBusca').digitar('ana');
  assert.doesNotMatch(htmlDe(f), /data-comandas-cliente/);
  assert.equal(f.chamadas.some(c => /ficha/.test(c)), false);
});

test('Estorno de comanda com fiado: o que voltou para a carteira não sai do dinheiro recebido', async () => {
  const venda = { ...fechada, status: 'estornado', totalRecebidoCentavos: 10000, recebidoCentavos: 6000, fiadoCentavos: 4000, estornos: [{ tipo: 'total', data: DATA, reembolsoCentavos: 10000, reembolsoCarteiraCentavos: 4000 }] };
  const f = await montar({ 'comanda:historico': 'total' }, () => ({ comandas: [venda], resumo: resumoDe([venda]) }));
  await f.abrirComandas();
  tocar(f, venda.id, 'historico');
  assert.match(f.el('comandasDetalheConteudo').innerHTML, /Ficou recebido[\s\S]*R\$ 0,00/);
  assert.doesNotMatch(f.el('comandasDetalheConteudo').innerHTML, /R\$ -/);
});

test('Recibo mostra o troco guardado: entrou, virou crédito do cliente e não é da venda', async () => {
  const venda = { ...fechada, status: 'fechado', estornos: [], recebidoCentavos: 6500, trocoGuardadoCentavos: 500 };
  const f = await montar({ 'comanda:historico': 'total' }, () => ({ comandas: [venda, { ...venda, id: 'sem', trocoGuardadoCentavos: 0 }], resumo: resumoDe([venda]) }));
  await f.abrirComandas();
  tocar(f, venda.id, 'historico');
  assert.match(f.el('comandasDetalheConteudo').innerHTML, /Recebido[\s\S]*R\$ 65,00[\s\S]*Troco guardado[\s\S]*crédito do cliente[\s\S]*R\$ 5,00/);
  tocar(f, 'sem', 'historico');
  assert.doesNotMatch(f.el('comandasDetalheConteudo').innerHTML, /Troco guardado/);
});

test('Enquanto relê, ou se a leitura falhar, o que está sem cobrança continua no topo', async () => {
  let falha = false;
  const responder = servidor([{ ...agenda('agendado', '17:00:00'), data: utcDia(-2) }], []);
  const f = await montar(TUDO, rota => (falha ? Promise.reject(new Error('sem rede')) : responder(rota)));
  await f.abrirComandas();
  falha = true;
  f.stateBus.dispatchEvent(new Event('agenda:updated'));
  assert.match(htmlDe(f), /Passou da hora, sem cobrança · 1/);
  await new Promise(setImmediate);
  assert.match(htmlDe(f), /Passou da hora, sem cobrança · 1/);
});

test('Previsto usa o preço do profissional, como o checkout', async () => {
  const f = await montar(TUDO, servidor([{ ...agenda('confirmado', '13:00:00'), valor_centavos: 5500 }], []));
  f.state.catalog.servicos = [{ id: 'serv-a', valor_centavos: 5500 }];
  f.state.catalog.profissionais = [{ id: 'prof-a', overrides: { 'serv-a': { valor_centavos: 6500 } } }];
  await f.abrirComandas();
  assert.match(resumoDaTela(f), /previsto\|+R\$ 65,00/);
  tocar(f, 'confirmado', 'agenda');
  assert.match(f.el('comandasDetalheConteudo').innerHTML, /Cobrar · R\$ 65,00/);
});

test('Texto que também é serviço ou equipe de outro cliente mostra a lista, sem abrir a ficha sozinho', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await montar(TUDO, servidor([{ ...agenda('confirmado', '13:00:00'), cliente_id: 'cli-b' }], []));
  f.state.catalog.clientes.push({ id: 'cli-c', nome: 'Corteze Silva' });
  await f.abrirComandas();
  f.el('comandasBusca').digitar('corte');
  t.mock.timers.tick(400);
  assert.equal(f.chamadas.some(c => /ficha/.test(c)), false);
  assert.match(htmlDe(f), /Corteze Silva[\s\S]*data-comandas-agenda="confirmado"/);
});

test('Atendimento cobrado adiantado não vira última vez', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const v = (id, n) => ({ id, data: utcDia(n), horario: '10:00', status: 'concluido', servicoNome: 'Corte', profissionalNome: 'Davi' });
  const f = await montar(TUDO, rota => (rota.endsWith('/ficha')
    ? { escopo: 'salao', proximoAgendamento: null, resumo: { ultimaVisita: utcDia(12), diasDesdeUltimaVisita: 0, cicloMedioDias: null }, ultimasVisitas: [v('b', 12), v('a', -7)] } : servidor([], [])(rota)));
  await f.abrirComandas();
  f.el('comandasBusca').digitar('ana');
  t.mock.timers.tick(400);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.match(htmlDe(f), /Última vez<\/small><strong>Qua, 11\/11<\/strong><small>há 7 dias/);
});

test('Período longo conferido em parte: o cartão e o vazio dizem o trecho, e não afirmam zero', async () => {
  const f = await montar(TUDO, rota => (rota.startsWith('/comandas') ? { comandas: [], resumo: { comandas: 0, vendidoCentavos: 0, recebidoCentavos: 0, estornadoCentavos: 0 } } : {}));
  await f.abrirComandas();
  f.el('btnComandasPeriodo').click();
  const cal = dia => f.el('comandasCalendario').click({ dataset: { dia } });
  cal(utcDia(-80)); cal(utcDia(0));
  await new Promise(setImmediate);
  // Conferido: os últimos 35 dias. Os outros 46 não foram lidos na agenda.
  assert.match(resumoDaTela(f), /A cobrar, em parte\|+—\|+só de 15\/10 a 18\/11/);
  assert.doesNotMatch(resumoDaTela(f).split('A cobrar')[1], /R\$ 0,00/);
  f.el('comandasResumo').click({ getAttribute: () => 'falta' });
  assert.match(htmlDe(f), /Nada a cobrar de 15\/10 a 18\/11[\s\S]*resto do período não foi conferido/i);
  // Período inteiro conferido: aí sim, zero.
  f.el('btnComandasPeriodo').click();
  cal(utcDia(-10)); cal(utcDia(0));
  await new Promise(setImmediate);
  assert.match(resumoDaTela(f), /A cobrar, previsto\|+R\$ 0,00\|+0 atendimentos/);
});

test('Período longo todo no passado: sem pendência no trecho lido, o cartão ainda diz que é em parte', async () => {
  const f = await montar(TUDO, rota => (rota.startsWith('/comandas') ? { comandas: [], resumo: { comandas: 0, vendidoCentavos: 0, recebidoCentavos: 0, estornadoCentavos: 0 } } : {}));
  await f.abrirComandas();
  f.el('btnComandasPeriodo').click();
  for (const dia of [utcDia(-90), utcDia(-10)]) f.el('comandasCalendario').click({ dataset: { dia } });
  await new Promise(setImmediate);
  assert.match(resumoDaTela(f), /em parte\|+—\|+só de 05\/10 a 08\/11/);
});

test('Tela aberta parada: o horário que vence sobe para o topo pelo relógio, sem consultar o servidor', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const item = { ...agenda('confirmado', '12:00:00'), duracao_min: 30 };
  const f = await montar(TUDO, servidor([item], []));
  await f.abrirComandas();
  const antes = f.chamadas.length;
  assert.match(htmlDe(f), /Agora e depois · 1/);
  f.irPara({ dia: DATA, segundos: 12.5 * 3600 + 1 });
  t.mock.timers.tick(31 * 60 * 1000);
  assert.match(htmlDe(f), /Passou da hora, sem cobrança · 1/);
  assert.equal(f.chamadas.length, antes);
});

test('Virada do dia com a tela aberta: carrega o dia novo uma vez só, mesmo se a leitura falhar', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let falha = false;
  const responder = servidor([], []);
  const f = await montar(TUDO, rota => (falha ? Promise.reject(new Error('sem rede')) : responder(rota)));
  await f.abrirComandas();
  const antes = f.chamadas.length;
  falha = true;
  f.irPara({ dia: utcDia(1), segundos: 1 });
  t.mock.timers.tick(12 * 3600 * 1000 + 1000);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.deepEqual(f.chamadas.slice(antes), [`/agenda/semana?de=${utcDia(-5)}&ate=${utcDia(1)}`, `/comandas?data=${utcDia(1)}`]);
  t.mock.timers.tick(3600 * 1000);
  assert.equal(f.chamadas.length, antes + 2, 'não fica consultando');
});

test('O que vence com o detalhe ou a comanda aberta já está no topo ao voltar, sem consulta', async t => {
  for (const saida of ['detalhe', 'checkout']) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const item = { ...agenda('confirmado', '12:00:00'), duracao_min: 30 };
    const f = await montar(TUDO, servidor([item], []));
    await f.abrirComandas();
    const antes = f.chamadas.length;
    if (saida === 'detalhe') tocar(f, item.id, 'agenda');
    else f.stateBus.dispatchEvent(new CustomEvent('checkout:draft-open', { detail: item }));
    f.irPara({ dia: DATA, segundos: 12.5 * 3600 + 1 });
    t.mock.timers.tick(31 * 60 * 1000);
    await f.el(saida === 'detalhe' ? 'btnVoltarComandas' : 'btnVoltarCheckoutComandas').click();
    assert.match(htmlDe(f), /Passou da hora, sem cobrança · 1/, saida);
    assert.equal(f.chamadas.length, antes, saida);
    assert.equal(f.document.activeElement, f.el(`linha-${item.id}`), saida);
    t.mock.timers.reset();
  }
});

test('Busca em período longo diz o trecho que foi conferido, também quando não acha nada', async () => {
  const f = await montar(TUDO, rota => (rota.startsWith('/comandas') ? { comandas: [], resumo: resumoDe([]) } : rota.includes(`ate=${DATA}`) ? { [DATA]: [agenda('confirmado', '13:00:00')] } : {}));
  await f.abrirComandas();
  f.el('btnComandasPeriodo').click();
  for (const dia of [utcDia(-80), DATA]) f.el('comandasCalendario').click({ dataset: { dia } });
  await new Promise(setImmediate);
  f.el('comandasBusca').digitar('corte');
  assert.match(htmlDe(f), /A cobrar · 15\/10 a 18\/11[\s\S]*resto do período não foi conferido/);
  f.el('comandasBusca').digitar('zzzz');
  assert.match(htmlDe(f), /Nada com “zzzz”[\s\S]*resto do período não foi conferido/);
});

test('Sem acesso à agenda, o vazio fala só das comandas', async () => {
  const f = await montar({ 'comanda:historico': 'total' }, () => ({ comandas: [], resumo: resumoDe([]) }));
  await f.abrirComandas();
  assert.match(htmlDe(f), /Nenhuma comanda fechada/);
  assert.doesNotMatch(htmlDe(f), /marcado|a cobrar/i);
});

test('Virada com um dia fixo escolhido: qualquer redesenho relê uma vez e aponta os vencidos', async () => {
  const amanha = { ...agenda('confirmado', '08:00:00'), data: utcDia(1), duracao_min: 30 };
  const f = await montar(TUDO, rota => (rota.startsWith('/comandas') ? { comandas: [], resumo: resumoDe([]) } : rota.includes(`ate=${utcDia(1)}`) ? { [utcDia(1)]: [amanha] } : {}));
  await f.abrirComandas();
  await irAoDia(f, utcDia(1));
  const antes = f.chamadas.length;
  f.irPara({ dia: utcDia(1), segundos: 9 * 3600 });
  f.stateBus.dispatchEvent(new Event('catalog:updated'));
  await new Promise(setImmediate);
  assert.equal(f.chamadas.length, antes + 2);
  assert.match(htmlDe(f), /Passou da hora, sem cobrança · 1/);
});
