import { api, onAuthContextChanged } from '../api.js';
import { state, stateBus, alcanceDaPermissao, podeFecharAtendimento, findClienteNome, findProfissionalNome, findServicoNome } from '../state.js';
import { centsToBRL, escapeHtml, todayStr } from '../utils.js';
import { temRascunhoCheckout } from './checkout.js';
import { createHopeDateCalendar, PAST_PRESETS } from './components/dateCalendar.js';
import { formatRange, MAX_RANGE_DAYS } from '../calendar-grid.js';

const el = id => document.getElementById(id);
const ESTADOS_AGENDA = {
  em_atendimento: 'Em atendimento',
  aguardando: 'Aguardando',
  confirmado: 'Confirmado',
  agendado: 'Agendado'
};
const ESTADOS_HISTORICO = { fechado: 'Fechada', estornado_parcial: 'Estorno parcial', estornado: 'Estornada' };
const TITULOS = { agenda: 'Atendimentos da agenda', historico: 'Histórico de comandas' };

let tela = 'lista';
let modo = 'agenda';
let registros = [];
let selecao = null;
let origemLista = null;
let listaDesatualizada = true;
let busca = 0;
let sessao = null;
// Período do histórico (D-082; HopeDateCalendar D-127): Hoje e Ontem guardam só o dia em `diaHistorico`,
// separado do campo de data da agenda, que aceita futuro; os outros atalhos e o Personalizado guardam o intervalo aqui. O calendário guarda o primeiro
// toque do Personalizado e só avisa com o período completo. `sincronizarCal`: o dia mudou por fora
// (outra sessão) e o calendário precisa mostrar isso.
let periodo = null;
let diaHistorico = '';
let cal = null;
let sincronizarCal = true;
let resumoDoPeriodo = null;
const diaDoHistorico = () => (diaHistorico ||= todayStr());
const chaveFiltro = () => (modo === 'agenda' ? el('comandasData').value : periodo ? `${periodo.inicio}..${periodo.fim}` : diaDoHistorico());

function desenharPeriodo() {
  const box = el('comandasPeriodo');
  if (!box) return;
  if (!cal) {
    cal = createHopeDateCalendar(box, {
      mode: 'range', presets: PAST_PRESETS, today: todayStr, maxDate: todayStr, maxRangeDays: MAX_RANGE_DAYS,
      label: 'Período', onSelect: escolherPeriodo
    });
  }
  if (!sincronizarCal) return;
  sincronizarCal = false;
  const dia = diaDoHistorico();
  cal.setSelection(periodo ? { start: periodo.inicio, end: periodo.fim } : { start: dia, end: dia });
}

function escolherPeriodo(sel) {
  if (sel.start === sel.end) { periodo = null; diaHistorico = sel.start; } else periodo = { inicio: sel.start, fim: sel.end };
  return carregarLista();
}

function renderResumo() {
  const r = resumoDoPeriodo;
  const alvo = el('comandasResumo');
  if (!alvo) return;
  alvo.classList.toggle('hidden', !(modo === 'historico' && r));
  if (!(modo === 'historico' && r)) { alvo.textContent = ''; return; }
  const ini = periodo ? periodo.inicio : diaDoHistorico();
  const fim = periodo ? periodo.fim : diaDoHistorico();
  // Líquido das vendas do período. No caixa, o estorno sai no dia em que é feito.
  const liquido = r.recebidoCentavos - (r.estornadoCentavos || 0);
  alvo.textContent = `${r.comandas} ${r.comandas === 1 ? 'comanda' : 'comandas'} · ${formatRange(ini, fim)} · Recebido${r.estornadoCentavos ? ' líquido' : ''} ${centsToBRL(liquido)}`
    + (r.vendidoCentavos !== undefined && r.vendidoCentavos !== r.recebidoCentavos ? ` · Vendido ${centsToBRL(r.vendidoCentavos)}` : '')
    + (r.estornadoCentavos ? ` · Estornado ${centsToBRL(r.estornadoCentavos)}` : '');
}

function atendimentosParaCheckout(itens) {
  return itens.filter(item => Object.hasOwn(ESTADOS_AGENDA, item.status))
    .sort((a, b) => String(a.horario || '').localeCompare(String(b.horario || '')));
}

function hhmm(hora) {
  return String(hora || '').slice(0, 5);
}

function dataBR(data) {
  return String(data || '').slice(0, 10).split('-').reverse().join('/');
}

function campo(rotulo, valor) {
  return `<div><dt>${rotulo}</dt><dd>${escapeHtml(valor || '—')}</dd></div>`;
}

// O que foi feito, por quem e como foi pago, sem abrir a comanda.
function resumoDaVenda(item) {
  const nomes = [...new Set(item.itens.map(i => i.descricao || (i.tipo === 'produto' ? 'Produto' : 'Serviço')))].join(', ');
  const equipe = [...new Set(item.itens.filter(i => i.profissionalId).map(i => findProfissionalNome(i.profissionalId)))].join(', ');
  const formas = [...new Set((item.pagamentos || []).map(p => formaLegivel(p.formaCode)))].join(' + ');
  return [[nomes, equipe], [centsToBRL(item.totalRecebidoCentavos), formas]].map(l => l.filter(Boolean).join(' · ')).filter(Boolean);
}

function renderLista() {
  const agenda = modo === 'agenda';
  const porDia = !agenda && periodo;
  let diaAtual = null;
  // A ordem de criação pode intercalar datas de venda retroativas. Agrupe por dia
  // sem alterar a ordem determinística recebida dentro de cada grupo.
  const linhas = porDia ? [...registros].sort((a, b) => String(b.data).localeCompare(String(a.data))) : registros;
  el('comandasRegistros').innerHTML = linhas.map(item => {
    const cabecalho = porDia && item.data !== diaAtual ? `<li class="comandas-dia" role="presentation">${escapeHtml(dataBR(item.data))}</li>` : '';
    if (porDia) diaAtual = item.data;
    const cliente = agenda ? findClienteNome(item.cliente_id) : item.clienteNome || 'Sem cliente';
    const estado = agenda ? ESTADOS_AGENDA[item.status] : ESTADOS_HISTORICO[item.status] || item.status;
    const horario = hhmm(agenda ? item.horario : item.hora);
    const resumo = agenda
      ? [[findServicoNome(item.servico_id), findProfissionalNome(item.profissional_id)].join(' · ')]
      : resumoDaVenda(item);
    const atalho = agenda && podeFecharAtendimento(state.session, item)
      ? `<button type="button" class="btn btn-secondary comandas-abrir" data-comandas-checkout="${escapeHtml(item.id)}" aria-label="${escapeHtml(`Abrir checkout de ${cliente}${horario ? `, ${horario}` : ''}`)}">Abrir checkout</button>`
      : '';
    return `${cabecalho}<li${atalho ? ' class="comandas-linha"' : ''}><button type="button" class="comandas-registro" data-comandas-${modo}="${escapeHtml(item.id)}">
      <span class="comandas-registro-titulo"><strong>${escapeHtml(cliente)}</strong>${resumo.map(l => `<span>${escapeHtml(l)}</span>`).join('')}</span>
      <span class="comandas-registro-status"><strong>${escapeHtml(estado)}</strong>${horario ? `<span>${escapeHtml(horario)}</span>` : ''}</span>
    </button>${atalho}</li>`;
  }).join('');
}

function aplicarPermissoes() {
  const agenda = Boolean(alcanceDaPermissao(state.session, 'agenda:ver'));
  const historico = Boolean(alcanceDaPermissao(state.session, 'comanda:historico'));
  const podeFechar = Boolean(alcanceDaPermissao(state.session, 'comanda:fechar'));
  if (modo === 'agenda' && !agenda && historico) modo = 'historico';
  if (modo === 'historico' && !historico && agenda) modo = 'agenda';
  const podeListar = agenda || historico;
  el('btnNovaComanda').classList.toggle('hidden', !podeFechar);
  el('btnNovaComanda').textContent = podeFechar && temRascunhoCheckout() ? 'Continuar comanda' : '+ Nova comanda';
  el('comandasModos').classList.toggle('hidden', !(agenda && historico));
  el('btnComandasAgenda').setAttribute('aria-pressed', String(modo === 'agenda'));
  el('btnComandasHistorico').setAttribute('aria-pressed', String(modo === 'historico'));
  el('comandasFiltros').classList.toggle('hidden', !podeListar);
  const verPeriodo = modo === 'historico' && podeListar;
  el('comandasDataCampo')?.classList.toggle('hidden', verPeriodo);
  el('comandasPeriodo')?.classList.toggle('hidden', !verPeriodo);
  if (verPeriodo) desenharPeriodo();
  el('comandasRegistros').setAttribute('aria-label', TITULOS[modo]);
  el('comandasContexto').textContent = podeListar
    ? (modo === 'agenda' ? 'Atendimentos pendentes na agenda.' : 'Comandas fechadas e estornos registrados.')
    : '';
  return podeListar;
}

async function carregarLista() {
  const atual = ++busca;
  listaDesatualizada = false;
  const data = (el('comandasData').value ||= todayStr());
  const status = el('comandasStatus');
  const lista = el('comandasRegistros');
  const contexto = state.session;
  let prazo;
  lista.setAttribute('aria-busy', 'true');
  status.textContent = 'Carregando…';
  try {
    registros = [];
    resumoDoPeriodo = null;
    renderLista();
    renderResumo();
    if (!aplicarPermissoes()) {
      status.textContent = 'Seu acesso não inclui as listas de atendimentos e comandas.';
      return;
    }
    const agenda = modo === 'agenda';
    const consulta = !agenda && periodo
      ? `/comandas?inicio=${encodeURIComponent(periodo.inicio)}&fim=${encodeURIComponent(periodo.fim)}`
      : `/${agenda ? 'agenda' : 'comandas'}?data=${encodeURIComponent(agenda ? data : diaDoHistorico())}`;
    // Inclui a espera de sessão/refresh anterior ao fetch. Uma resposta tardia
    // não pode recuperar esta busca depois que o operador recebeu a opção de tentar de novo.
    const resposta = await Promise.race([
      api(consulta),
      new Promise((_, reject) => {
        prazo = setTimeout(() => reject(new Error('Tempo de espera esgotado. Tente atualizar novamente.')), 15000);
      })
    ]);
    if (atual !== busca || contexto !== state.session) return;
    const itens = agenda ? resposta : resposta?.comandas;
    if (!Array.isArray(itens)) throw new Error('Resposta inesperada do servidor.');
    registros = agenda ? atendimentosParaCheckout(itens) : itens;
    resumoDoPeriodo = agenda ? null : resposta.resumo || null;
    renderLista();
    renderResumo();
    status.textContent = registros.length ? '' : agenda
      ? 'Nenhum atendimento pendente na agenda nesta data.'
      : periodo ? 'Nenhuma comanda fechada neste período.' : 'Nenhuma comanda fechada nesta data.';
  } catch (erro) {
    if (atual !== busca || contexto !== state.session) return;
    listaDesatualizada = true;
    status.textContent = `Não foi possível carregar a lista. ${erro.message}`;
  } finally {
    clearTimeout(prazo);
    if (atual === busca) lista.setAttribute('aria-busy', 'false');
  }
}

function exibir(novaTela) {
  tela = novaTela;
  el('comandasHome').classList.toggle('hidden', tela === 'checkout');
  el('comandasCheckout').classList.toggle('hidden', tela !== 'checkout');
  el('comandasLista').classList.toggle('hidden', tela !== 'lista');
  el('comandasDetalhe').classList.toggle('hidden', tela !== 'detalhe');
}

function exibirLista() {
  selecao = null;
  origemLista = null;
  el('comandasDetalheConteudo').replaceChildren();
  exibir('lista');
}

export function abrirComandas() {
  if (!el('comandasHome') || !state.session) return;
  if (sessao !== state.session) {
    sessao = state.session;
    modo = 'agenda';
    el('comandasData').value = todayStr();
    periodo = null; diaHistorico = ''; sincronizarCal = true;
  }
  exibirLista();
  return carregarLista();
}

function detalheAgenda(item) {
  return `<h3 id="comandasDetalheTitulo" tabindex="-1">${escapeHtml(findClienteNome(item.cliente_id))}</h3>
    <dl class="comandas-campos">
      ${campo('Atendimento', findServicoNome(item.servico_id))}
      ${campo('Profissional', findProfissionalNome(item.profissional_id))}
      ${campo('Data', dataBR(item.data))}
      ${campo('Horário', hhmm(item.horario))}
      ${campo('Status na agenda', ESTADOS_AGENDA[item.status])}
    </dl>
    ${podeFecharAtendimento(state.session, item) ? '<button type="button" id="btnComandaDoAtendimento" class="btn btn-primary">Abrir checkout</button>' : ''}`;
}

const FORMA_INTERNA = { carteira_credito: 'Crédito do cliente', carteira_fiado: 'Fiado' };
const formaLegivel = code => FORMA_INTERNA[code] || (state.catalog.formas_pagamento || []).find(f => f.code === code)?.label || code;

function detalheHistorico(item) {
  const itens = item.itens.map(i => `<li class="row">
    <span>${escapeHtml(i.quantidade)} × ${escapeHtml(i.descricao || (i.tipo === 'produto' ? 'Produto' : 'Serviço'))}${i.profissionalId ? ` · ${escapeHtml(findProfissionalNome(i.profissionalId))}` : (i.tipo === 'servico' ? ' · sem profissional' : '')}</span>
    <b>${centsToBRL(i.valorLiquidoCentavos)}</b>
  </li>`).join('');
  const estornos = item.estornos.map(e => `<li class="row">
    <span>${escapeHtml(dataBR(e.data))} · ${e.tipo === 'total' ? 'Total' : 'Parcial'}${e.reembolsoCarteiraCentavos ? ` · ${escapeHtml(centsToBRL(e.reembolsoCarteiraCentavos))} em crédito ou fiado` : ''}</span>
    <b>${centsToBRL(e.reembolsoCentavos)}</b>
  </li>`).join('');
  // campo() escapa o valor; o texto é montado fora do HTML.
  const pagoCom = (item.pagamentos || []).map(p => formaLegivel(p.formaCode) + ' ' + centsToBRL(p.valorCentavos)).join(' + ');
  return `<h3 id="comandasDetalheTitulo" tabindex="-1">${escapeHtml(item.clienteNome || 'Sem cliente')}</h3>
    <dl class="comandas-campos">
      ${campo('Data da comanda', dataBR(item.data))}
      ${campo('Horário', hhmm(item.hora))}
      ${campo('Status da comanda', ESTADOS_HISTORICO[item.status] || item.status)}
      ${item.creditoUsadoCentavos || item.fiadoCentavos ? campo('Total da comanda', centsToBRL(item.totalRecebidoCentavos)) : ''}
      ${campo('Total recebido na venda', centsToBRL(item.recebidoCentavos ?? item.totalRecebidoCentavos))}
      ${pagoCom ? campo('Forma de pagamento', pagoCom) : ''}
    </dl>
    ${itens ? `<h4>Itens da comanda</h4><ul class="comandas-detalhe-itens">${itens}</ul>` : ''}
    ${estornos ? `<h4>Estornos registrados</h4><ul class="comandas-detalhe-itens">${estornos}</ul>` : ''}`;
}

function abrirDetalhe(item) {
  selecao = item;
  origemLista = { id: item.id, modo, data: chaveFiltro(), x: window.scrollX, y: window.scrollY };
  el('comandasDetalheConteudo').innerHTML = modo === 'agenda' ? detalheAgenda(item) : detalheHistorico(item);
  exibir('detalhe');
  el('comandasDetalheTitulo').focus();
}

async function voltar() {
  const titulo = el('comandasTitulo');
  const origem = origemLista;
  const contexto = sessao;
  if (!origem || !contexto || contexto !== state.session) {
    const carregamento = abrirComandas();
    titulo.focus();
    return carregamento;
  }

  exibirLista();
  const podeListar = aplicarPermissoes();
  if (origem.modo !== modo || origem.data !== chaveFiltro() || !podeListar) {
    titulo.focus();
    return carregarLista();
  }
  if (listaDesatualizada) {
    titulo.focus();
    const carregamento = carregarLista();
    const pedido = busca;
    await carregamento;
    if (pedido !== busca || contexto !== state.session || state.activeTab !== 'checkout' ||
        tela !== 'lista' || document.activeElement !== titulo) return;
  }

  if (!origem.id) {
    el('btnNovaComanda').focus({ preventScroll: true });
    window.scrollTo(origem.x, origem.y);
    return;
  }
  const atributo = `data-comandas-${modo}`;
  const linha = [...el('comandasRegistros').querySelectorAll(`button[${atributo}]`)]
    .find(botao => botao.getAttribute(atributo) === origem.id);
  if (!linha) {
    titulo.focus();
    return;
  }
  if (origem.y === undefined) linha.focus();
  else {
    linha.focus({ preventScroll: true });
    window.scrollTo(origem.x, origem.y);
  }
}

function mudarModo(novo) {
  if (modo === novo || !alcanceDaPermissao(state.session, novo === 'agenda' ? 'agenda:ver' : 'comanda:historico')) return;
  modo = novo;
  return carregarLista();
}

function invalidarLista(alvo) {
  if (alvo && modo !== alvo) return;
  listaDesatualizada = true;
  if (state.activeTab === 'checkout' && tela === 'lista' && sessao && sessao === state.session) carregarLista();
}

export function initComandas(mostrarAbaCheckout) {
  const home = el('comandasHome');
  if (!home) return;
  el('btnNovaComanda').addEventListener('click', () => {
    if (alcanceDaPermissao(state.session, 'comanda:fechar')) stateBus.dispatchEvent(new CustomEvent('checkout:new'));
  });
  el('btnComandasAgenda').addEventListener('click', () => mudarModo('agenda'));
  el('btnComandasHistorico').addEventListener('click', () => mudarModo('historico'));
  el('btnAtualizarComandas').addEventListener('click', carregarLista);
  el('comandasData').addEventListener('change', () => carregarLista());
  el('btnVoltarComandas').addEventListener('click', voltar);
  el('btnVoltarCheckoutComandas').addEventListener('click', voltar);
  el('comandasRegistros').addEventListener('click', ev => {
    const id = ev.target.closest(`button[data-comandas-${modo}]`)?.getAttribute(`data-comandas-${modo}`);
    const item = registros.find(r => r.id === id);
    if (item) return abrirDetalhe(item);
    // Atalho "Abrir checkout" da linha da agenda: mesmo evento e mesma permissão do detalhe.
    const atalho = ev.target.closest('button[data-comandas-checkout]')?.getAttribute('data-comandas-checkout');
    const alvo = modo === 'agenda' && registros.find(r => r.id === atalho);
    if (alvo && podeFecharAtendimento(state.session, alvo)) stateBus.dispatchEvent(new CustomEvent('checkout:prefill', { detail: alvo }));
  });
  el('comandasDetalhe').addEventListener('click', ev => {
    if (ev.target.closest('#btnComandaDoAtendimento') && selecao && modo === 'agenda' && podeFecharAtendimento(state.session, selecao)) {
      stateBus.dispatchEvent(new CustomEvent('checkout:prefill', { detail: selecao }));
    }
  });
  stateBus.addEventListener('checkout:draft-open', ({ detail: item }) => {
    if (!alcanceDaPermissao(state.session, 'comanda:fechar')) return;
    if (state.activeTab !== 'checkout' && item) {
      sessao = state.session;
      modo = 'agenda';
      const data = item.data || todayStr();
      el('comandasData').value = data;
      origemLista = { id: item.id, modo, data };
      listaDesatualizada = true;
    } else if (tela === 'lista') {
      origemLista = { id: item?.id, modo, data: chaveFiltro(), x: window.scrollX, y: window.scrollY };
    }
    mostrarAbaCheckout();
    exibir('checkout');
    el('btnVoltarCheckoutComandas').focus();
  });
  stateBus.addEventListener('catalog:updated', () => {
    if (modo === 'agenda') renderLista();
  });
  stateBus.addEventListener('agenda:updated', () => invalidarLista('agenda'));
  stateBus.addEventListener('estorno:feito', () => invalidarLista('historico'));
  stateBus.addEventListener('checkout:closed', () => invalidarLista());
  onAuthContextChanged(() => {
    busca++;
    registros = [];
    listaDesatualizada = true;
    sessao = null;
    renderLista();
    el('comandasStatus').textContent = '';
    el('comandasRegistros').setAttribute('aria-busy', 'false');
    exibirLista();
  });
}
