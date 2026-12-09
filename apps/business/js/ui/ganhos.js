// Gestão > Ganhos: comissão e gorjeta do mês por profissional (D-016).
// Profissional vê só os próprios; admin e gestão escolhem o profissional.
// Saldo a pagar e lançamentos (D-017): gestão registra pagamento, vale e estorno;
// cada lançamento é imutável. O profissional só consulta.
import { api } from '../api.js';
import { state, stateBus, sessionRoleIn, sessionPode } from '../state.js';
import { escapeHtml, centsToBRL, todayStr, genIdempotencyKey, confirmAction } from '../utils.js';
import { readCents, resetMasked } from '../components/number-mask.js';
import { atualizarMetas, atualizarRanking, initMetas } from './metas.js';
import { atualizarDesempenho } from './desempenho.js';
import { carregarEquipe, initEquipe } from './metasEquipe.js';
import { createHopeDateCalendar, MONTH_PRESETS } from './components/dateCalendar.js';
import { htmlGanhosLinhas } from './ganhosLinhas.js';
import { htmlConsolidadoEquipe } from './contasOnda05.js';

const el = id => document.getElementById(id);
const fmtData = d => { const [, m, dd] = String(d).split('-'); return `${dd}/${m}`; };
export const podeVerMetasGanhos = (total = false) => ['metas:ver', 'ganhos:ver'].some(codigo => sessionPode(codigo, total));

function render(g) {
  el('ganhosResultado').innerHTML = `${htmlGanhosLinhas(g)}
    ${g.porDia.length ? `<h3 class="gl-titulo">Por dia</h3>
      ${g.porDia.map(d => `<div class="row"><span>${fmtData(d.data)} · ${d.atendimentos} atend.</span><b>${centsToBRL(d.comissaoCentavos + d.gorjetaCentavos)}</b></div>`).join('')}`
    : '<p class="empty-state">Nenhuma comanda fechada neste mês.</p>'}
    <p class="list-count-hint">Valores calculados no fechamento de cada comanda.</p>`;
}

const ROTULO = { pagamento: 'Pagamento', vale: 'Vale', estorno: 'Estorno' };
const fmtDia = d => { const [a, m, dd] = String(d).split('-'); return `${dd}/${m}/${a}`; };
let profissionalAtual = null;

function renderSaldo(s) {
  const gestao = sessionPode('ganhos:ver', true);
  const cor = s.saldoCentavos < 0 ? 'var(--md-error)' : 'var(--md-primary)';
  el('ganhosSaldo').innerHTML = `
    <h3 class="body-sm text-tertiary" style="margin:14px 0 4px">Saldo de comissão (histórico inteiro)</h3>
    <div class="row"><span>Ganho acumulado</span><b>${centsToBRL(s.ganhoCentavos)}</b></div>
    <div class="row"><span>Já recebido (pagamentos + vales − estornos)</span><b>${centsToBRL(s.recebidoCentavos)}</b></div>
    <div class="row total"><span>${s.saldoCentavos < 0 ? 'Adiantado (a descontar)' : 'Saldo a pagar'}</span><b id="ganhosSaldoValor" data-saldo="${s.saldoCentavos}" style="color:${cor}">${centsToBRL(s.saldoCentavos)}</b></div>
    ${s.lancamentos.length ? s.lancamentos.map(l => `
      <div class="row" data-lancamento="${escapeHtml(l.id)}" data-tipo="${escapeHtml(l.tipo)}">
        <span>${fmtDia(l.data)} · ${ROTULO[l.tipo] || escapeHtml(l.tipo)}${l.estornado ? ' (estornado)' : ''}${l.observacao ? ` · ${escapeHtml(l.observacao)}` : ''}</span>
        <b>${centsToBRL(l.tipo === 'estorno' ? l.valorCentavos : -l.valorCentavos)}${gestao && l.tipo !== 'estorno' && !l.estornado ? ` <button type="button" class="login-link" data-estornar-pagamento="${escapeHtml(l.id)}">Estornar</button>` : ''}</b>
      </div>`).join('') : '<p class="empty-state">Nenhum pagamento registrado.</p>'}`;
}

async function atualizarSaldo(profissionalId) {
  profissionalAtual = profissionalId || null;
  try {
    const qs = profissionalId ? `?profissionalId=${encodeURIComponent(profissionalId)}` : '';
    renderSaldo(await api(`/comissoes/pagamentos${qs}`));
    if (sessionPode('comissoes:pagar')) el('ganhosPagarForm').classList.remove('hidden');
    stateBus.dispatchEvent(new CustomEvent('ganhos:profissional-carregado', {
      detail: { profissionalId: profissionalId || null, mes: el('ganhosMes')?.value || null }
    }));
  } catch (err) {
    el('ganhosSaldo').innerHTML = `<p class="body-sm" style="color:var(--md-error)">${escapeHtml(err.message)}</p>`;
  }
}

let chavePagar = null;
async function registrarPagamento() {
  const msg = el('ganhosPagarMsg');
  msg.textContent = '';
  const valor = readCents(el('ganhosPagarValor'));
  if (!profissionalAtual) { msg.textContent = 'Escolha um profissional.'; return; }
  if (valor === null || Number.isNaN(valor) || valor <= 0) { msg.textContent = 'Informe o valor. Use, por exemplo, 200,00.'; return; }
  const tipo = el('ganhosPagarTipo').value;
  const ok = await confirmAction({ title: tipo === 'vale' ? 'Registrar vale' : 'Registrar pagamento', message: `Registrar ${centsToBRL(valor)}? O lançamento não pode ser alterado; para corrigir, use "Estornar".`, confirmLabel: 'Registrar' });
  if (!ok) return;
  const botao = el('btnGanhosPagar');
  botao.disabled = true;
  chavePagar = chavePagar || genIdempotencyKey();
  try {
    const body = { profissionalId: profissionalAtual, tipo, valorCentavos: valor, idempotencyKey: chavePagar };
    const obs = el('ganhosPagarObs').value.trim();
    if (obs) body.observacao = obs;
    if (el('ganhosMes').value) body.referenciaMes = el('ganhosMes').value;
    await api('/comissoes/pagamentos', { method: 'POST', body });
    chavePagar = null;
    resetMasked(el('ganhosPagarValor')); el('ganhosPagarObs').value = '';
    msg.textContent = 'Registrado.';
    await atualizarSaldo(profissionalAtual);
  } catch (err) {
    if (err.status && err.status < 500) chavePagar = null;
    msg.textContent = err.message;
  } finally { botao.disabled = false; }
}

async function estornarLancamento(id) {
  const ok = await confirmAction({ title: 'Estornar lançamento', message: 'O valor volta para o saldo do profissional. O estorno não pode ser desfeito.', confirmLabel: 'Estornar', danger: true });
  if (!ok) return;
  try {
    await api(`/comissoes/pagamentos/${encodeURIComponent(id)}/estorno`, { method: 'POST', body: { observacao: 'Estornado pela gestão', idempotencyKey: genIdempotencyKey() } });
    await atualizarSaldo(profissionalAtual);
  } catch (err) {
    el('ganhosPagarMsg').textContent = err.message;
  }
}

export async function atualizarGanhos() {
  el('desempenhoBloco')?.classList.add('hidden');
  const erro = el('ganhosErro');
  erro.textContent = '';
  const mes = el('ganhosMes').value || todayStr().slice(0, 7);
  const params = new URLSearchParams({ mes });
  const profissionalId = el('ganhosProfissional').value || null;
  if (podeVerMetasGanhos(true)) {
    if (!profissionalId) {
      el('ganhosResultado').innerHTML = '<p class="empty-state">Escolha um profissional.</p>';
      el('ganhosSaldo').innerHTML = '';
      el('ganhosPagarForm').classList.add('hidden');
      el('metasBloco').classList.add('hidden');
      stateBus.dispatchEvent(new CustomEvent('ganhos:profissional-carregado', { detail: { profissionalId: null, mes } }));
      if (sessionPode('ranking:ver')) await atualizarRanking(mes);
      return;
    }
  }
  if (sessionPode('ganhos:ver')) {
    const profissionalGanhos = sessionPode('ganhos:ver', true) ? profissionalId : null;
    if (profissionalGanhos) params.set('profissionalId', profissionalGanhos);
    try {
      render(await api(`/relatorios/meus-ganhos?${params}`));
      await atualizarSaldo(profissionalGanhos);
    } catch (err) {
      el('ganhosResultado').innerHTML = '';
      erro.textContent = err.message;
    }
  } else {
    el('ganhosResultado').replaceChildren();
  }
  if (sessionPode('metas:ver')) await atualizarMetas(mes, profissionalId);
  if (sessionPode('ranking:ver')) await atualizarRanking(mes);
  if (sessionPode('desempenho:ver')) await atualizarDesempenho(mes, sessionPode('desempenho:ver', true) ? profissionalId : null);
}

// Ao abrir a aba Metas / Meu mês.
export function abrirMetas() {
  abrir();
  carregarEquipe(el('ganhosMes').value);
}

// Mês (D-088, parte 4; HopeDateCalendar modo mês, D-127): "Este mês", "Mês anterior" ou a grade do ano. O mês vai para o campo oculto
// `ganhosMes`, que a consulta e o pagamento de comissão (referenciaMes) já usam.
let seletorMes = null;
let profissionalPendente = null;

// Consolidado da equipe (Onda 07A, PR 4a): GET /contas/equipe ao abrir Ganhos, só para quem paga comissão.
// Estados: carregando, vazio, erro com "Tentar de novo"; 403 esconde o bloco sem aviso.
let consolidado = null;
let consolidadoSeq = 0;
function podeVerConsolidado() { return sessionPode('comissoes:pagar') && podeVerMetasGanhos(true); }
function renderConsolidado() {
  const box = el('ganhosEquipeConsolidado');
  if (!box) return;
  const e = consolidado;
  if (!e || e.oculto) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  box.classList.remove('hidden');
  if (e.carregando) { box.innerHTML = '<p class="fconta-estado" role="status" aria-busy="true">Carregando o consolidado da equipe…</p>'; return; }
  if (e.erro) {
    box.innerHTML = '<div class="fconta-estado fconta-erro" role="alert"><p>' + escapeHtml(e.erro) + '</p>'
      + '<button type="button" class="btn btn-secondary fconta-retry" data-gequipe-retry>Tentar de novo</button></div>';
    return;
  }
  box.innerHTML = htmlConsolidadoEquipe(e.dados, el('ganhosProfissional').value || null);
}
async function carregarConsolidado() {
  if (!podeVerConsolidado()) { consolidado = { oculto: true }; renderConsolidado(); return; }
  const seq = ++consolidadoSeq;
  consolidado = { carregando: true };
  renderConsolidado();
  try {
    const dados = await api('/contas/equipe');
    if (seq !== consolidadoSeq) return;
    consolidado = { dados };
  } catch (err) {
    if (seq !== consolidadoSeq) return;
    consolidado = err.status === 403 ? { oculto: true } : { erro: err.message || 'Não foi possível carregar o consolidado da equipe.' };
  }
  renderConsolidado();
}

// Atalho da Ficha do Colaborador: abre Ganhos já com a pessoa escolhida (quem vê a equipe toda).
export function abrirGanhosDoProfissional(profissionalId) {
  profissionalPendente = profissionalId || null;
  if (state.activeTab === 'metas') abrirMetas();
  else stateBus.dispatchEvent(new CustomEvent('tab:change', { detail: 'metas' }));
}

function abrir() {
  if (!el('ganhosMes').value) el('ganhosMes').value = todayStr().slice(0, 7);
  seletorMes?.setSelection({ month: el('ganhosMes').value });
  if (podeVerMetasGanhos(true)) {
    const select = el('ganhosProfissional');
    const atual = profissionalPendente || select.value;
    const profs = (state.catalog.profissionais || []).filter(p => p.ativo !== false);
    select.innerHTML = '<option value="">Profissional…</option>' + profs.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.nome)}</option>`).join('');
    select.value = profs.some(p => p.id === atual) ? atual : '';
  }
  profissionalPendente = null;
  carregarConsolidado();
  atualizarGanhos();
}

export function initGanhos() {
  if (!podeVerMetasGanhos()) return;
  // A mesma tela tem entrada na Gestão ou em Minha conta, conforme o alcance da sessão.
  el('navMetas')?.classList.remove('hidden');
  if (podeVerMetasGanhos(true)) {
    el('ganhosProfissionalWrap').classList.remove('hidden');
  } else {
    el('navMetasLabel').textContent = 'Meu mês';
    el('navMetas').setAttribute('aria-label', 'Abrir meu mês');
    el('metasTitulo').textContent = 'Meu mês';
    el('metasSubtitulo').textContent = 'Minhas metas, meus ganhos e meu desempenho.';
  }
  if (!sessionPode('ganhos:ver')) {
    el('ganhosTitulo').classList.add('hidden');
    el('ganhosDescricao').classList.add('hidden');
    if (podeVerMetasGanhos(true)) el('navMetasLabel').textContent = 'Metas';
  } else if (!sessionPode('metas:ver') && podeVerMetasGanhos(true)) {
    el('metasTitulo').textContent = 'Ganhos e comissões';
    el('metasSubtitulo').classList.add('hidden');
    el('navMetasLabel').textContent = 'Ganhos e comissões';
  }
  initEquipe();
  el('ganhosMes').addEventListener('change', () => { atualizarGanhos(); carregarEquipe(el('ganhosMes').value); });
  if (el('ganhosMesSeletor')) seletorMes = createHopeDateCalendar(el('ganhosMesSeletor'), {
    mode: 'month', presets: MONTH_PRESETS, today: todayStr, maxDate: todayStr, label: 'Mês dos ganhos',
    onSelect: s => { el('ganhosMes').value = s.month; el('ganhosMes').dispatchEvent(new Event('change')); }
  });
  el('ganhosProfissional').addEventListener('change', () => { renderConsolidado(); atualizarGanhos(); });
  el('ganhosEquipeConsolidado')?.addEventListener('click', ev => {
    if (ev.target.closest('[data-gequipe-retry]')) return carregarConsolidado();
    const linha = ev.target.closest('[data-gequipe-prof]');
    if (!linha) return;
    const select = el('ganhosProfissional');
    if (![...select.options].some(o => o.value === linha.dataset.gequipeProf)) return;
    select.value = linha.dataset.gequipeProf;
    renderConsolidado();
    atualizarGanhos();
    el('ganhosResultado')?.scrollIntoView({ block: 'nearest' });
  });
  initMetas();
  el('ganhosPagarForm').addEventListener('submit', ev => { ev.preventDefault(); registrarPagamento(); });
  el('ganhosSaldo').addEventListener('click', ev => {
    const btn = ev.target.closest("[data-estornar-pagamento]");
    if (btn) estornarLancamento(btn.dataset.estornarPagamento);
  });
}
