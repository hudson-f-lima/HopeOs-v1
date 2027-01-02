// Dashboard > Comandas do dia: estorno de comanda (D-013). Só admin/gestor
// logados veem (o backend recusa os outros com 403; token legado também não estorna).
// A tela nunca calcula valor: manda itens/quantidades e a forma; o backend devolve
// o valor revertido e grava a linha negativa no caixa de hoje.
import { api } from '../api.js';
import { state, stateBus, sessionPode } from '../state.js';
import { escapeHtml, centsToBRL, openModal, closeModal, todayStr } from '../utils.js';
import { createHopeDateCalendar, PAST_PRESETS } from './components/dateCalendar.js';
import { formatRange, MAX_RANGE_DAYS } from '../calendar-grid.js';
import { showToast } from './toast.js';
import { avisoDeCaixaFechado, caixaEmUso, oferecerAbertura } from './gaveta.js';

const el = id => document.getElementById(id);
const MOTIVOS = [
  ['erro_lancamento', 'Erro de lançamento'],
  ['duplicidade', 'Cobrança em duplicidade'],
  ['desistencia_cliente', 'Desistência do cliente'],
  ['insatisfacao', 'Insatisfação com o atendimento'],
  ['outro', 'Outro']
];
const STATUS = { fechado: 'Fechada', estornado_parcial: 'Estorno parcial', estornado: 'Estornada' };
let lista = [];
let atual = null;
let seletor = null; // período das comandas (D-088): HopeDateCalendar (D-127) com atalhos para trás, como em Comandas
let chave = null;

export function podeEstornar() {
  const s = state.session;
  return Boolean(s && s.principal === 'user' && sessionPode('comanda:estornar') && sessionPode('comanda:historico'));
}

function renderLista(dados) {
  lista = dados.comandas;
  const variosDias = dados.inicio && dados.fim && dados.inicio !== dados.fim;
  el('estornoLista').innerHTML = lista.length
    ? lista.map(c => `
      <div class="row estorno-row" data-comanda="${escapeHtml(c.id)}">
        <span>${variosDias && c.data ? `${escapeHtml(formatRange(String(c.data).slice(0, 10)))} · ` : ''}${c.hora ? `${escapeHtml(String(c.hora).slice(0, 5))} · ` : ''}${escapeHtml(c.clienteNome || 'Sem cliente')} · <span class="text-tertiary" data-status="${escapeHtml(c.status)}">${STATUS[c.status] || c.status}</span></span>
        <span style="display:flex;gap:8px;align-items:center"><b>${centsToBRL(c.totalRecebidoCentavos)}</b>
        ${c.estornavel ? `<button type="button" class="btn btn-secondary btn-estornar" data-estornar="${escapeHtml(c.id)}" style="width:auto;padding:4px 10px">Estornar</button>` : ''}</span>
      </div>`).join('')
    : `<p class="empty-state">${variosDias ? 'Nenhuma comanda fechada neste período.' : 'Nenhuma comanda fechada neste dia.'}</p>`;
}

export async function atualizarComandasEstorno() {
  if (!podeEstornar()) return;
  el('estornoErro').textContent = '';
  try {
    const { start: inicio, end: fim } = seletor.getSelection();
    const qs = inicio === fim ? `?data=${encodeURIComponent(inicio)}` : `?inicio=${encodeURIComponent(inicio)}&fim=${encodeURIComponent(fim)}`;
    renderLista(await api(`/comandas${qs}`));
  } catch (err) {
    el('estornoErro').textContent = err.message;
  }
}

function tipoAtual() { return el('estTipoParcial').checked ? 'parcial' : 'total'; }

function atualizarModo() {
  const parcial = tipoAtual() === 'parcial';
  el('estItensBox').classList.toggle('hidden', !parcial);
  const formas = atual.formas.filter(f => f.disponivelCentavos > 0);
  el('estFormaBox').classList.toggle('hidden', !parcial || formas.length < 2);
}

function validarConfirmacao() {
  el('btnConfirmarEstorno').disabled = !el('estConfirmo').checked;
}

// Também aberto pelo recibo em Comandas (D-149): mesmo formulário, mesma rota.
export function abrirEstornoDaComanda(comanda) {
  if (!comanda || !podeEstornar()) return;
  atual = comanda;
  chave = (crypto.randomUUID && crypto.randomUUID()) || `est-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  el('estErro').classList.add('hidden'); el('estErro').textContent = '';
  el('estResumo').textContent = `Comanda de ${String(atual.data).split('-').reverse().join('/')} · recebido ${centsToBRL(atual.recebidoCentavos ?? atual.totalRecebidoCentavos)}${atual.creditoUsadoCentavos ? ` · crédito usado ${centsToBRL(atual.creditoUsadoCentavos)}` : ''}${atual.fiadoCentavos ? ` · fiado ${centsToBRL(atual.fiadoCentavos)}` : ''}${atual.trocoGuardadoCentavos ? ` · troco guardado ${centsToBRL(atual.trocoGuardadoCentavos)} (não é desfeito: virou crédito do cliente)` : ''} · estorno até ${String(atual.prazoAte).split('-').reverse().join('/')}`;
  el('estTipoTotal').checked = true; el('estTipoParcial').checked = false;
  el('estItens').innerHTML = atual.itens.filter(i => i.restante > 0).map(i => `
    <div class="row"><label for="estQtd-${escapeHtml(i.id)}">${escapeHtml(i.descricao || (i.tipo === 'produto' ? 'Produto' : 'Serviço'))} (restam ${i.restante})</label>
    <input type="number" min="0" max="${i.restante}" step="1" value="0" id="estQtd-${escapeHtml(i.id)}" data-item="${escapeHtml(i.id)}" style="width:72px"/></div>`).join('');
  el('estForma').innerHTML = atual.formas.filter(f => f.disponivelCentavos > 0)
    .map(f => `<option value="${escapeHtml(f.formaCode)}">${escapeHtml(f.formaCode)} (até ${centsToBRL(f.disponivelCentavos)})</option>`).join('');
  el('estMotivoCodigo').innerHTML = MOTIVOS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  el('estMotivo').value = '';
  el('estDevolverEstoque').checked = true;
  el('estConfirmo').checked = false;
  validarConfirmacao();
  atualizarModo();
  openModal('modalEstorno');
}

function montarPedido() {
  const pedido = { tipo: tipoAtual(), idempotencyKey: chave, motivoCodigo: el('estMotivoCodigo').value, motivo: el('estMotivo').value.trim() };
  if (pedido.tipo === 'total') { pedido.devolverEstoque = el('estDevolverEstoque').checked; return pedido; }
  pedido.itens = [...el('estItens').querySelectorAll('input[data-item]')]
    .map(inp => ({ comandoItemId: inp.dataset.item, quantidade: Number(inp.value), devolveEstoque: el('estDevolverEstoque').checked }))
    .filter(i => Number.isInteger(i.quantidade) && i.quantidade > 0);
  if (!el('estFormaBox').classList.contains('hidden') && el('estForma').value) pedido.reembolsoForma = el('estForma').value;
  return pedido;
}

// Dinheiro sai do caixa; crédito e fiado voltam para a conta do cliente (D-146).
function textoDoEstorno(r, trocoGuardadoCentavos = 0, porPeriodo = false) {
  const c = r.carteira;
  const dinheiro = c ? c.dinheiroDevolvidoCentavos : r.reembolsoCentavos;
  const partes = dinheiro || !c ? [`${centsToBRL(dinheiro)} devolvido ao cliente. ${porPeriodo ? 'Saiu do caixa aberto agora.' : 'Lançado no caixa de hoje.'}`] : ['Nada sai do caixa.'];
  const credito = (c?.creditoDevolvidoCentavos || 0) + (c?.fiadoPagoViraCreditoCentavos || 0);
  if (credito) partes.push(`${centsToBRL(credito)} voltou como crédito do cliente.`);
  if (c?.fiadoCanceladoCentavos) partes.push(`${centsToBRL(c.fiadoCanceladoCentavos)} de fiado cancelado.`);
  const descontado = c?.cashbackDescontadoCentavos || 0;
  if (descontado) partes.push(`${centsToBRL(descontado)} de cashback já usado foi descontado do crédito do cliente.`);
  const semCredito = (c?.cashbackJaUsadoCentavos || 0) - descontado;
  if (semCredito > 0) partes.push(`Atenção: ${centsToBRL(semCredito)} de cashback desta comanda já tinha sido usado e não havia crédito nesta unidade para descontar.`);
  if (trocoGuardadoCentavos) partes.push(`O troco guardado de ${centsToBRL(trocoGuardadoCentavos)} não é desfeito: virou crédito do cliente.`);
  return partes.join(' ');
}

async function confirmar() {
  const erro = el('estErro');
  const pedido = montarPedido();
  const falha = msg => { erro.textContent = msg; erro.classList.remove('hidden'); };
  if (pedido.motivo.length < 10) return falha('Descreva o motivo (mínimo de 10 caracteres).');
  if (pedido.tipo === 'parcial' && !pedido.itens.length) return falha('Escolha a quantidade de ao menos um item.');
  el('btnConfirmarEstorno').disabled = true;
  try {
    const r = await api(`/comandas/${atual.id}/estorno`, { method: 'POST', body: pedido });
    closeModal('modalEstorno');
    showToast({ type: 'success', title: 'Estorno registrado', message: textoDoEstorno(r, atual.trocoGuardadoCentavos, caixaEmUso()) });
    stateBus.dispatchEvent(new CustomEvent('estorno:feito', { detail: r }));
    await atualizarComandasEstorno();
  } catch (err) {
    falha(err.code === 'CAIXA_FECHADO' ? avisoDeCaixaFechado() : err.message);
    if (err.code === 'CAIXA_FECHADO') void oferecerAbertura(); // depois de abrir, a mesma chave segue valendo
    el('btnConfirmarEstorno').disabled = !el('estConfirmo').checked;
  }
}

export function initEstorno() {
  if (!podeEstornar()) return;
  el('cardComandasEstorno').classList.remove('hidden');
  seletor = createHopeDateCalendar(el('estornoPeriodo'), {
    mode: 'range', presets: PAST_PRESETS, today: todayStr, maxDate: todayStr, maxRangeDays: MAX_RANGE_DAYS,
    label: 'Período das comandas', onSelect: () => atualizarComandasEstorno()
  });
  el('estornoLista').addEventListener('click', ev => {
    const b = ev.target.closest('[data-estornar]');
    if (b) abrirEstornoDaComanda(lista.find(c => c.id === b.dataset.estornar));
  });
  el('estTipoTotal').addEventListener('change', atualizarModo);
  el('estTipoParcial').addEventListener('change', atualizarModo);
  el('estConfirmo').addEventListener('change', validarConfirmacao);
  el('btnCancelarEstorno').addEventListener('click', () => closeModal('modalEstorno'));
  el('btnConfirmarEstorno').addEventListener('click', confirmar);
}
