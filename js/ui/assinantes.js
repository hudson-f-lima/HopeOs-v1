// Gestão → Assinantes (assinatura, Onda A fase 2; D-043, migration 022). Vende o plano ao cliente,
// registra o pagamento de cada ciclo (cobrança manual nesta onda), pausa, retoma e cancela. A
// situação (em dia, atrasada, suspensa) e os usos do ciclo vêm prontos do servidor; a tela só
// mostra e envia. Ver: assinatura:ver. Vender e receber: assinatura:vender. Pausar, retomar e
// cancelar: assinatura:gerir.
import { api, onAuthContextChanged } from '../api.js';
import { state, stateBus, sessionPode, capturarContextoAgenda } from '../state.js';
import { escapeHtml, showBanner, centsToBRL, formatDDMM } from '../utils.js';
import { buscar, BUSCA_CLIENTE, AVISO_PARECIDOS } from '../components/fuzzy-field.js';
import { createHopeDateCalendar, MONTH_PRESETS } from './components/dateCalendar.js';

const el = id => document.getElementById(id);
const ESTADO = { em_dia: 'Em dia', atrasada: 'Atrasada', suspensa: 'Suspensa', pausada: 'Pausada', cancelada: 'Cancelada', futura: 'Começa depois' };
const COR = { em_dia: 'success', atrasada: 'warning', suspensa: 'danger', pausada: 'neutral', cancelada: 'neutral', futura: 'neutral' };
// Formas cadastradas (Cadastros → Pagamentos): a taxa e o prazo de recebimento entram na comissão (D-045).
const formas = () => (state.catalog.formas_pagamento || []).filter(f => f.ativo !== false);
const opcoesFormas = () => formas().map(f => '<option value="' + escapeHtml(f.code) + '">' + escapeHtml(f.label || f.code) + '</option>').join('');
let lista = [];
let planos = [];
let filtro = '';
let novaAberta = false;
let relatorio = null;
let mesRelatorio = new Date().toLocaleDateString('en-CA').slice(0, 7);
let seqLista = 0;
let seqRelatorio = 0;

const nomeServico = id => { const s = (state.catalog.servicos || []).find(x => x.id === id); return s ? s.nome : 'Serviço'; };
const hojeLocal = () => new Date().toLocaleDateString('en-CA');

function card(a) {
  const s = a.situacao;
  const usos = a.usosDoCiclo.map(u => nomeServico(u.servicoId) + ': ' + u.usados + (u.limite ? ' de ' + u.limite : ' (ilimitado)')).join(' · ');
  const abertos = a.ciclos.filter(c => c.estado === 'em_aberto');
  const podeReceber = sessionPode('assinatura:vender') && a.status !== 'cancelada';
  const podeGerir = sessionPode('assinatura:gerir');
  const botoes = [];
  if (podeGerir && a.status === 'ativa') botoes.push('<button class="btn" type="button" data-ass-acao="pausar">Pausar</button>');
  if (podeGerir && a.status === 'pausada') botoes.push('<button class="btn" type="button" data-ass-acao="retomar">Retomar</button>');
  if (podeGerir && a.status !== 'cancelada') botoes.push('<button class="btn danger" type="button" data-ass-acao="cancelar">Cancelar…</button>');
  return '<article class="card assinante-card" data-assinatura="' + escapeHtml(a.id) + '" style="margin-bottom:10px;">' +
    '<h3 class="m-0">' + escapeHtml(a.clienteNome || 'Cliente') + ' <span class="badge ' + COR[s.estado] + '">' + escapeHtml(ESTADO[s.estado] || s.estado) + '</span></h3>' +
    '<p class="body-sm">' + escapeHtml(a.planoNome + ' · ' + centsToBRL(a.precoCentavos)) + (a.cicloAtual ? escapeHtml(' · ciclo ' + formatDDMM(a.cicloAtual.inicio) + ' a ' + formatDDMM(a.cicloAtual.fim)) : '') + '</p>' +
    '<p class="body-sm text-tertiary">' + escapeHtml(s.texto) + '</p>' +
    (usos ? '<p class="body-sm">' + escapeHtml('Usos no ciclo: ' + usos) + '</p>' : '') +
    (abertos.length ? '<ul class="body-sm" style="margin:4px 0 4px 18px;">' + abertos.map(c => '<li>' + escapeHtml('Ciclo de ' + formatDDMM(c.inicio) + ': ' + centsToBRL(c.valorCentavos) + ' em aberto' + (c.diasAtraso ? ' (' + c.diasAtraso + ' dia(s) de atraso)' : '')) +
      (podeReceber ? ' <select data-ass-forma aria-label="Forma de pagamento">' + opcoesFormas() + '</select> <button class="btn" type="button" data-ass-pagar="' + escapeHtml(c.inicio) + '">Registrar pagamento</button>' : '') + '</li>').join('') + '</ul>' : '') +
    (botoes.length ? '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;">' + botoes.join('') + '</div>' : '') +
    '</article>';
}

function formNova() {
  const clientes = (state.catalog.clientes || []).filter(c => c.ativo !== false).sort((x, y) => String(x.nome).localeCompare(String(y.nome), 'pt-BR'));
  // Hotfix H: fora da vitrine some do canal público, não do balcão da gestão (o servidor confere).
  const vendaveis = planos.filter(p => !p.arquivado && (p.disponivelVenda || sessionPode('assinatura:gerir')));
  return '<form id="formAssinatura" class="card" novalidate style="margin-bottom:12px;"><h3 class="m-0">Nova assinatura</h3>' +
    '<div class="field"><label for="assCliente">Cliente</label><select id="assCliente"><option value="">Escolha…</option>' +
      clientes.map(c => '<option value="' + escapeHtml(c.id) + '">' + escapeHtml(c.nome) + '</option>').join('') + '</select></div>' +
    '<div class="field"><label for="assPlano">Plano</label><select id="assPlano"><option value="">Escolha…</option>' +
      vendaveis.map(p => '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(p.nome + ' · ' + centsToBRL(p.precoCentavos) + (p.disponivelVenda ? '' : ' (Fora da vitrine)')) + '</option>').join('') + '</select></div>' +
    '<div class="field"><label for="assInicio">Início</label><input type="date" id="assInicio" value="' + hojeLocal() + '"/></div>' +
    '<label class="filter-inline"><input type="checkbox" id="assPagoAgora" checked/> Pagamento do 1º ciclo recebido agora</label>' +
    '<div class="field" id="assFormaBox"><label for="assForma">Forma</label><select id="assForma">' + opcoesFormas() + '</select></div>' +
    '<p class="body-sm" id="assMsg" role="alert"></p>' +
    '<div style="display:flex;gap:8px;"><button class="btn btn-primary" type="submit" id="btnAssSalvar">Assinar</button><button class="btn" type="button" id="btnAssCancelarForm">Cancelar</button></div></form>';
}

// Resumo do mês por plano (só a gestão): receita das cobranças pagas, comissão, margem e quem usou
// mais do que paga. O servidor calcula; a tela só mostra.
function resumoMes() {
  if (!sessionPode('painel:financeiro')) return '';
  const r = relatorio;
  const cab = '<section class="card" id="assResumoMes" style="margin-bottom:10px;"><h3 class="m-0">Resumo do mês</h3>' +
    '<div id="assMesSeletor" aria-label="Mês do resumo"></div>';
  if (!r) return cab + '<p class="body-sm text-tertiary">Carregando…</p></section>';
  if (!r.planos.length && !(r.emAberto || []).length) return cab + '<p class="body-sm text-tertiary">Nada liberado neste mês e nada em aberto.</p></section>';
  const linhas = r.planos.map(p => '<li>' + escapeHtml(p.planoNome + ': ' + p.ciclos + ' ciclo(s) liberado(s) · líquido ' + centsToBRL(p.liquidoCentavos) + ' (taxas ' + centsToBRL(p.taxaCentavos) + ') · comissão ' + centsToBRL(p.comissaoCentavos) +
    ' · margem ' + centsToBRL(p.margemCentavos) + ' · ' + p.atendimentos + ' atendimento(s)' +
    (p.naoDistribuidoCentavos ? ' · ' + centsToBRL(p.naoDistribuidoCentavos) + ' sem atendimento para dividir' : '') +
    (p.profissionais.length ? ' — ' + p.profissionais.map(x => x.nome + ' ' + centsToBRL(x.comissaoCentavos) + ' (' + x.atendimentos + ')').join(', ') : '')) + '</li>').join('');
  const acima = r.acimaDoPreco.length ? '<p class="body-sm">' + escapeHtml('Usaram mais do que pagam: ' + r.acimaDoPreco.map(x => (x.clienteNome || 'Cliente') + ' (' + centsToBRL(x.consumoCentavos) + ' de ' + centsToBRL(x.mensalidadeCentavos) + ')').join(', ')) + '</p>' : '';
  const aberto = (r.emAberto || []);
  const prev = aberto.filter(x => x.estado === 'prevista');
  const aguard = aberto.filter(x => x.estado === 'aguardando_pagamento');
  const linhaAberto = (prev.length || aguard.length) ? '<p class="body-sm text-tertiary" id="assResumoAberto">' + escapeHtml('Em aberto: ' + prev.length + ' ciclo(s) pago(s) com comissão prevista de ' + centsToBRL(prev.reduce((s, x) => s + x.comissaoCentavos, 0)) +
    ' (libera depois do fim do ciclo e do prazo da forma)' + (aguard.length ? ' · ' + aguard.length + ' ciclo(s) com atendimento aguardando pagamento' : '') + '.') + '</p>' : '';
  return cab + '<p class="body-sm" id="assResumoTotais">' + escapeHtml('Liberado no mês: bruto ' + centsToBRL(r.totais.brutoCentavos || 0) + ' · líquido ' + centsToBRL(r.totais.liquidoCentavos || 0) + ' · comissão ' + centsToBRL(r.totais.comissaoCentavos || 0) + ' · margem ' + centsToBRL(r.totais.margemCentavos || 0)) + '</p>' + linhaAberto +
    '<ul class="body-sm" style="margin:4px 0 4px 18px;">' + linhas + '</ul>' + acima + '</section>';
}

async function carregarRelatorio() {
  if (!sessionPode('painel:financeiro')) return;
  const meu = ++seqRelatorio;
  const mes = mesRelatorio;
  const contextoValido = capturarContextoAgenda();
  const atual = () => meu === seqRelatorio && mes === mesRelatorio && contextoValido() && sessionPode('painel:financeiro');
  try {
    const dados = await api('/assinaturas/relatorio?mes=' + encodeURIComponent(mes));
    if (!atual()) return;
    relatorio = dados;
  } catch (err) {
    if (!atual()) return;
    relatorio = { planos: [], acimaDoPreco: [], totais: {} }; showBanner(err.message, 'error');
  }
  renderTopo();
}

// O topo é redesenhado inteiro (mês do resumo): o que já foi escolhido na nova assinatura volta.
let rascunhoNovaPendente = null;
const CAMPOS_NOVA = ['assCliente', 'assPlano', 'assInicio', 'assForma'];
function lerFormNova() {
  if (!el('formAssinatura')) return null;
  const v = Object.fromEntries(CAMPOS_NOVA.map(id => [id, el(id)?.value]));
  v.assPagoAgora = el('assPagoAgora')?.checked;
  return v;
}
function restaurarFormNova(v) {
  if (!v || !el('formAssinatura')) return;
  for (const id of CAMPOS_NOVA) {
    const campo = el(id);
    if (campo && v[id] !== undefined && (campo.tagName !== 'SELECT' || [...campo.options].some(o => o.value === v[id]))) campo.value = v[id];
  }
  if (typeof v.assPagoAgora === 'boolean') { el('assPagoAgora').checked = v.assPagoAgora; el('assFormaBox').classList.toggle('hidden', !v.assPagoAgora); }
}

// A forma mostrada em cada ciclo em aberto continua a mesma quando a lista é refeita, também se a busca esconde o
// cartão e ele volta. Se ela deixou de existir, o campo fica vazio e o pagamento é recusado, nunca trocado por outra.
const formaDoCiclo = new Map();
const formasNaLista = () => [...el('assinantesConteudo').querySelectorAll('[data-ass-forma]')].map(s =>
  [s.closest('[data-assinatura]').dataset.assinatura + '|' + s.parentElement.querySelector('[data-ass-pagar]').dataset.assPagar, s]);

const guardarFormas = () => { for (const [ciclo, s] of formasNaLista()) formaDoCiclo.set(ciclo, s.value); };

function renderLista() {
  guardarFormas();
  // O cadastro completa a busca com apelido e telefone; quem não vê o contato segue buscando pelo nome.
  const clientes = new Map((state.catalog?.clientes || []).map(c => [c.id, c]));
  const cadastro = a => ({ ...clientes.get(a.clienteId), nome: a.clienteNome });
  const { certos, parecidos } = filtro.trim()
    ? buscar(filtro, lista, { texto: a => BUSCA_CLIENTE.texto(cadastro(a)), fone: a => BUSCA_CLIENTE.fone(cadastro(a)), max: lista.length })
    : { certos: lista, parecidos: [] };
  el('assLista').innerHTML =
    (certos.length || parecidos.length ? certos.map(card).join('') : '<p class="body-sm text-tertiary">Nenhum assinante.</p>') +
    (parecidos.length ? '<p class="list-count-hint" data-parecidos>' + AVISO_PARECIDOS + '</p>' + parecidos.map(card).join('') : '');
  for (const [ciclo, s] of formasNaLista()) if (formaDoCiclo.has(ciclo)) s.value = formaDoCiclo.get(ciclo);
}

function render() {
  // O campo de busca nunca é trocado: trocar no meio da palavra faz o teclado do celular perder ou repetir letra.
  if (!el('assBusca')) {
    el('assinantesConteudo').innerHTML = '<div id="assTopo"></div>' +
      '<div class="field"><label for="assBusca">Buscar cliente</label><input id="assBusca" value="' + escapeHtml(filtro) + '" autocomplete="off"/></div>' +
      '<div id="assLista"></div>';
  }
  renderTopo();
  renderLista();
}

function renderTopo() {
  if (!el('assTopo')) return; // a lista falhou ao carregar
  const rascunhoNova = lerFormNova() ?? rascunhoNovaPendente;
  const focoTopo = el('assTopo').contains(document.activeElement) ? document.activeElement.id : '';
  const contagem = ['em_dia', 'atrasada', 'suspensa'].map(e => lista.filter(a => a.situacao.estado === e).length);
  el('assTopo').innerHTML =
    '<p class="body-sm" id="assResumo">' + escapeHtml(lista.length + ' assinante(s): ' + contagem[0] + ' em dia, ' + contagem[1] + ' atrasada(s), ' + contagem[2] + ' suspensa(s).') + '</p>' +
    (sessionPode('assinatura:vender') && !novaAberta ? '<button class="btn btn-primary" type="button" id="btnAssNova" style="margin-bottom:10px;">+ Nova assinatura</button>' : '') +
    (novaAberta ? formNova() : '') +
    resumoMes();
  // Mês do resumo (D-088, parte 4): o mesmo seletor de mês dos Ganhos; o topo é redesenhado inteiro,
  // então o seletor é montado de novo a cada desenho, já no mês escolhido.
  if (el('assMesSeletor')) {
    const cal = createHopeDateCalendar(el('assMesSeletor'), {
      mode: 'month', presets: MONTH_PRESETS, today: hojeLocal, maxDate: hojeLocal, label: 'Mês do resumo',
      onSelect: s => { mesRelatorio = s.month; relatorio = null; renderTopo(); carregarRelatorio(); }
    });
    if (mesRelatorio) cal.setSelection({ month: mesRelatorio });
  }
  restaurarFormNova(rascunhoNova);
  rascunhoNovaPendente = null;
  if (focoTopo) el(focoTopo)?.focus({ preventScroll: true });
}

async function acao(a, tipo) {
  const contextoValido = capturarContextoAgenda();
  try {
    if (tipo === 'cancelar') {
      const noFim = window.confirm('Cancelar no fim do ciclo atual? O cliente continua usando até lá.\n\nOK = no fim do ciclo · Cancelar = escolher "agora"');
      if (!noFim && !window.confirm('Cancelar AGORA? O cliente deixa de usar hoje, sem reembolso automático.')) return;
      await api('/assinaturas/' + encodeURIComponent(a.id) + '/cancelar', { method: 'POST', body: { quando: noFim ? 'fim_do_ciclo' : 'agora' } });
      if (!contextoValido()) return;
      showBanner(noFim ? 'Cancelamento agendado para o fim do ciclo.' : 'Assinatura cancelada.', 'ok');
    } else {
      await api('/assinaturas/' + encodeURIComponent(a.id) + '/' + tipo, { method: 'POST' });
      if (!contextoValido()) return;
      showBanner(tipo === 'pausar' ? 'Assinatura pausada.' : 'Assinatura retomada.', 'ok');
    }
    stateBus.dispatchEvent(new CustomEvent('agenda:recarregar'));
    await carregarAssinantes();
  } catch (err) { if (contextoValido()) showBanner(err.message, 'error'); }
}

async function pagar(a, cicloInicio, forma) {
  if (!forma) { showBanner('Cadastre uma forma de pagamento em Cadastros → Pagamentos.', 'error'); return; }
  const contextoValido = capturarContextoAgenda();
  try {
    await api('/assinaturas/' + encodeURIComponent(a.id) + '/pagar', { method: 'POST', body: { cicloInicio, forma } });
    if (!contextoValido()) return;
    showBanner('Pagamento registrado.', 'ok');
    stateBus.dispatchEvent(new CustomEvent('agenda:recarregar'));
    await carregarAssinantes();
  } catch (err) { if (contextoValido()) showBanner(err.message, 'error'); }
}

async function salvarNova(ev) {
  ev.preventDefault();
  const pago = el('assPagoAgora').checked;
  const body = { clienteId: el('assCliente').value, planoId: el('assPlano').value, inicio: el('assInicio').value, pagamento: pago ? { forma: el('assForma').value } : undefined };
  if (!body.clienteId || !body.planoId) { el('assMsg').textContent = 'Escolha o cliente e o plano.'; return; }
  const contextoValido = capturarContextoAgenda();
  el('btnAssSalvar').disabled = true;
  try {
    await api('/assinaturas', { method: 'POST', body });
    if (!contextoValido()) return;
    novaAberta = false;
    showBanner('Assinatura criada.', 'ok');
    stateBus.dispatchEvent(new CustomEvent('agenda:recarregar'));
    await carregarAssinantes();
  } catch (err) { if (contextoValido() && el('assMsg')) { el('assMsg').textContent = err.message; el('btnAssSalvar').disabled = false; } }
}

let desatualizada = false;

export async function carregarAssinantes() {
  if (!sessionPode('assinatura:ver')) return;
  const meu = ++seqLista;
  const geracaoRelatorio = ++seqRelatorio;
  const contextoValido = capturarContextoAgenda();
  const atual = () => meu === seqLista && contextoValido() && sessionPode('assinatura:ver');
  if (desatualizada) {
    desatualizada = false;
    rascunhoNovaPendente = lerFormNova() ?? rascunhoNovaPendente;
    guardarFormas();
    el('assinantesConteudo').textContent = 'Atualizando…';
  }
  try {
    const dados = await Promise.all([api('/assinaturas'), api('/assinaturas/planos')]);
    if (!atual()) return;
    [lista, planos] = dados;
    render();
    // A troca de mês durante essa leitura já iniciou sua própria consulta.
    if (geracaoRelatorio === seqRelatorio) carregarRelatorio();
  } catch (err) { if (atual()) {
    rascunhoNovaPendente = lerFormNova() ?? rascunhoNovaPendente;
    guardarFormas(); el('assinantesConteudo').textContent = err.message;
  } }
}

export function initAssinantes() {
  if (!sessionPode('assinatura:ver')) return;
  el('subtabBtnAssinantes')?.classList.remove('hidden');
  el('subtabBtnAssinantes')?.addEventListener('click', carregarAssinantes);
  const c = el('assinantesConteudo');
  c.addEventListener('click', ev => {
    const t = ev.target;
    if (t.id === 'btnAssNova') { novaAberta = true; renderTopo(); return; }
    if (t.id === 'btnAssCancelarForm') { novaAberta = false; renderTopo(); return; }
    const cardEl = t.closest('[data-assinatura]');
    if (!cardEl) return;
    const a = lista.find(x => x.id === cardEl.dataset.assinatura);
    if (t.dataset.assPagar) pagar(a, t.dataset.assPagar, (t.parentElement.querySelector('[data-ass-forma]') || {}).value);
    if (t.dataset.assAcao) acao(a, t.dataset.assAcao);
  });
  c.addEventListener('change', ev => {
    if (ev.target.id === 'assPagoAgora') el('assFormaBox').classList.toggle('hidden', !ev.target.checked);
  });
  c.addEventListener('input', ev => {
    if (ev.target.id !== 'assBusca') return;
    filtro = ev.target.value;
    renderLista();
  });
  c.addEventListener('submit', ev => { if (ev.target.id === 'formAssinatura') salvarNova(ev); });
  // Hotfix H: comanda com uso de plano muda o contador; com a lista à vista, busca de novo.
  // Com a lista escondida, marca: ao abrir de novo, a lista antiga (ex.: "1 de 2" usos depois
  // do atendimento coberto) não aparece enquanto a nova carrega — teste de 13/12/2026.
  const visivel = () => c.offsetParent !== null;
  const invalidar = () => {
    // Mesmo uma consulta em voo não pode tornar a lista antiga novamente válida.
    ++seqLista; ++seqRelatorio;
    desatualizada = !visivel();
    if (!desatualizada) carregarAssinantes();
  };
  for (const evento of ['checkout:closed', 'estorno:feito']) stateBus.addEventListener(evento, invalidar);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && visivel()) invalidar();
  });
  onAuthContextChanged(() => {
    ++seqLista; ++seqRelatorio;
    lista = []; planos = []; filtro = ''; novaAberta = false; relatorio = null;
    mesRelatorio = hojeLocal().slice(0, 7);
    formaDoCiclo.clear();
    rascunhoNovaPendente = null;
    desatualizada = true;
    c.textContent = '';
  });
}
