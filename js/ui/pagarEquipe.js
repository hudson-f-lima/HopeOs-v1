// "Pagar a equipe" (M16 · PR 6 · D-137/D-140). Tela só de apresentação: o plano, os saldos e o total do lote
// vêm do servidor em centavos (GET /contas/equipe/lotes); a escrita usa só as rotas D-137
// (POST /contas/equipe/:id/pagamentos, POST /contas/equipe/pagamentos, POST /contas/equipe/lotes/:id/estorno).
// Nada de soma ou cálculo de saldo aqui. Chave de idempotência determinística por intenção (lote(s) + valor):
// repetir o toque ou perder a resposta reaproveita a mesma chave e o servidor devolve o replay.
import { api, onAuthContextChanged, StaleContextError } from '../api.js';
import { state, stateBus, sessionPode } from '../state.js';
import { escapeHtml, todayStr, addDays, startOfWeek } from '../utils.js';
import { createHopeDateCalendar } from './components/dateCalendar.js';
import { moedaM16, isOfflineCheckoutBlocked } from './contasOnda05.js';

const el = id => document.getElementById(id);
const brl = v => escapeHtml(moedaM16(v));
let plano = null;
let periodo = null;
let seq = 0;
let enviando = false;
let intencao = null; // { tipo: 'pessoa'|'equipe'|'estorno'|'fechar', ... }
let calendario = null;

// Semana fechada = domingo a sábado anterior à semana de hoje (mesma convenção do HopeDateCalendar).
export function semanaFechada(hojeIso) {
  const inicioSemana = startOfWeek(hojeIso);
  return { inicio: addDays(inicioSemana, -7), fim: addDays(inicioSemana, -1) };
}

// FNV-1a 32 bits: resume a lista de lotes numa chave curta e estável (mesma intenção -> mesma chave).
function resumo(texto) {
  let h = 0x811c9dc5;
  for (let i = 0; i < texto.length; i++) { h ^= texto.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
export function chavePagamento({ loteIds, totalCentavos }) {
  const ids = [...loteIds].sort();
  return `pe-pay:${ids.length === 1 ? ids[0] : resumo(ids.join('|')) + ':' + ids.length}:${totalCentavos}`;
}
export const chaveEstorno = loteId => `pe-estorno:${loteId}`;
export const chaveFechamento = ({ unidadeId, profissionalId, inicio, fim, reabertura = 0 }) =>
  `pe-fechar:${unidadeId}:${profissionalId}:${inicio}:${fim}:${reabertura}`;

export const podePagarEquipe = () => Boolean(state.session) && sessionPode('comissoes:pagar');

const SITUACAO = {
  SEM_LOTE: 'Semana não fechada',
  SEM_VALOR: 'Sem valor a pagar no lote (vales cobrem os ganhos)',
  ACIMA_DO_SALDO: 'Divergência: lote acima do saldo atual',
  JA_PAGO: 'Já pago nesta semana'
};
const dataBr = iso => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '—');
const nomeDe = l => l.nome || 'Profissional';

export function composicao(lote) {
  if (!lote) return '';
  const partes = [`Comissão ${moedaM16(lote.comissao_centavos)}`];
  if (lote.garantia_centavos !== '0') partes.push(`garantia ${moedaM16(lote.garantia_centavos)}`);
  if (lote.bonus_centavos !== '0') partes.push(`bônus ${moedaM16(lote.bonus_centavos)}`);
  partes.push(`gorjeta ${moedaM16(lote.gorjetas_centavos)}`);
  if (lote.indenizacao_centavos !== '0') partes.push(`no-show ${moedaM16(lote.indenizacao_centavos)}`);
  return escapeHtml(partes.join(' + ') + ` − vales ${moedaM16(lote.vales_centavos)}`);
}

// Exceção = tudo que não entra no toque "Pagar": sem lote, sem valor, divergência, já pago e próprio dinheiro.
export function separar(dados) {
  const pagaveis = []; const excecoes = [];
  for (const l of (dados && dados.linhas) || []) {
    if (l.situacao === 'PAGAVEL' && !l.proprio_bloqueado) pagaveis.push(l); else excecoes.push(l);
  }
  return { pagaveis, excecoes };
}

function motivoExcecao(l) {
  if (l.proprio_bloqueado && l.situacao === 'PAGAVEL') return 'Seu próprio pagamento: só o proprietário faz, ou libera para você';
  if (l.situacao === 'SEM_LOTE' && BigInt(l.saldo_centavos) <= 0n) return 'Saldo zero: nada a pagar';
  return SITUACAO[l.situacao] || l.situacao;
}

export function htmlExcecoes(excecoes) {
  if (!excecoes.length) return '';
  return '<h4 class="pe-sub">Exceções</h4><ul class="pe-excecoes">' + excecoes.map(l => {
    const fechar = l.situacao === 'SEM_LOTE' && BigInt(l.saldo_centavos) > 0n && !l.proprio_bloqueado;
    return `<li class="pe-excecao" data-pe-excecao="${escapeHtml(l.situacao)}" data-pe-prof="${escapeHtml(l.profissional_id)}">`
      + `<span class="pe-pessoa"><b>${escapeHtml(nomeDe(l))}</b><small>${escapeHtml(motivoExcecao(l))} · saldo ${brl(l.saldo_centavos)}</small></span>`
      + (fechar ? `<button type="button" class="btn btn-secondary pe-acao" data-pe-fechar-semana="${escapeHtml(l.profissional_id)}">Fechar semana</button>` : '')
      + '</li>';
  }).join('') + '</ul>';
}

export function htmlPagaveis(pagaveis, liberado = true) {
  if (!pagaveis.length) return '<p class="pe-vazio">Ninguém com valor a pagar nesta semana.</p>';
  return '<ul class="pe-lista">' + pagaveis.map(l =>
    `<li class="pe-linha" data-pe-prof="${escapeHtml(l.profissional_id)}">`
    + `<span class="pe-pessoa"><b>${escapeHtml(nomeDe(l))}</b><small>${composicao(l.lote)}</small></span>`
    + `<b class="pe-valor">${brl(l.lote.liquido_centavos)}</b>`
    + (!liberado ? '' : `<button type="button" class="btn btn-secondary pe-acao" data-pe-pagar="${escapeHtml(l.profissional_id)}" aria-label="Pagar ${escapeHtml(nomeDe(l))}: ${brl(l.lote.liquido_centavos)}">Pagar</button>`)
    + '</li>').join('') + '</ul>';
}

export function htmlLote(dados) {
  const lote = dados && dados.lote;
  if (!lote || !lote.quantidade) return '';
  const bloqueado = lote.bloqueios.length > 0;
  if (dados.liberado === false) {
    return `<div class="pe-lote"><span class="pe-lote-total"><small>Total da equipe · ${escapeHtml(String(lote.quantidade))} ${lote.quantidade === 1 ? 'pessoa' : 'pessoas'}</small><b class="pe-valor">${brl(lote.total_centavos)}</b></span></div>`;
  }
  return `<div class="pe-lote"><span class="pe-lote-total"><small>Total da equipe · ${escapeHtml(String(lote.quantidade))} ${lote.quantidade === 1 ? 'pessoa' : 'pessoas'}</small><b class="pe-valor">${brl(lote.total_centavos)}</b></span>`
    + `<button type="button" class="btn btn-primary pe-acao" id="pePagarLote"${bloqueado ? ' disabled aria-describedby="peLoteBloqueio"' : ''}>Pagar equipe</button></div>`
    + (bloqueado ? '<p class="pe-aviso" id="peLoteBloqueio">Pagamento em lote bloqueado: resolva as exceções (divergência ou próprio dinheiro) ou pague uma pessoa por vez.</p>' : '');
}

export function htmlHistorico(historico, liberado = true) {
  if (!historico || !historico.length) return '<p class="pe-vazio">Nenhum lote pago nesta unidade.</p>';
  return '<ul class="pe-lista">' + historico.map(h => {
    const estornado = h.status === 'reversed';
    return `<li class="pe-linha" data-pe-lote="${escapeHtml(h.lote_id)}" data-pe-status="${escapeHtml(h.status)}">`
      + `<span class="pe-pessoa"><b>${escapeHtml(h.nome || 'Profissional')}</b><small>${escapeHtml(dataBr(h.periodo_inicio))}–${escapeHtml(dataBr(h.periodo_fim))} · <span class="pe-status">${estornado ? 'Estornado' : 'Pago'}</span></small></span>`
      + `<b class="pe-valor">${brl(h.liquido_centavos)}</b>`
      + (estornado || !liberado ? '' : `<button type="button" class="btn btn-secondary pe-acao" data-pe-estornar="${escapeHtml(h.lote_id)}" aria-label="Estornar pagamento de ${escapeHtml(h.nome || 'Profissional')}">Estornar</button>`)
      + '</li>';
  }).join('') + '</ul>';
}

// Trava do servidor (EQUIPE_PAGAMENTOS_LIBERADOS): sem liberação a tela só confere valores, sem pagar nem estornar.
export function htmlTrava(liberado) {
  return liberado === false
    ? '<p class="pe-aviso pe-trava" id="peTrava" role="note">Pagamentos ainda não liberados nesta instalação. Confira os valores; o proprietário libera pagar e estornar na virada.</p>'
    : '';
}

function render() {
  if (!plano) return;
  const { pagaveis, excecoes } = separar(plano);
  el('peUnidade').textContent = `Unidade: ${plano.unidade_nome || plano.unidade_id}`;
  el('pePeriodoResumo').textContent = `Semana ${dataBr(plano.periodo_inicio)} a ${dataBr(plano.periodo_fim)} · trocar`;
  el('peExcecoes').innerHTML = htmlTrava(plano.liberado) + htmlExcecoes(excecoes);
  el('peLista').innerHTML = htmlPagaveis(pagaveis, plano.liberado !== false);
  el('peAcaoLote').innerHTML = htmlLote(plano);
  el('peHistoricoLista').innerHTML = htmlHistorico(plano.historico, plano.liberado !== false);
}

function status(texto, tipo = 'neutro') {
  const box = el('peStatus');
  box.className = `pe-status-msg pe-${tipo}`;
  box.textContent = texto || '';
}

export async function carregarPlano() {
  if (!podePagarEquipe() || !periodo) return;
  const atual = ++seq; const sessao = state.session;
  el('pagarEquipe').setAttribute('aria-busy', 'true');
  if (!plano) status('Carregando saldos da equipe…');
  try {
    const dados = await api(`/contas/equipe/lotes?inicio=${encodeURIComponent(periodo.inicio)}&fim=${encodeURIComponent(periodo.fim)}`);
    if (atual !== seq || sessao !== state.session) return;
    plano = dados; render(); if (!enviando) status('');
  } catch (e) {
    if (atual !== seq || sessao !== state.session) return;
    if (e.status === 403) { fecharTela(); el('btnPagarEquipe').classList.add('hidden'); status(''); return; }
    status(e.message || 'Não foi possível carregar a equipe.', 'erro');
  } finally { if (atual === seq) el('pagarEquipe').setAttribute('aria-busy', 'false'); }
}

function abrirTela() {
  if (!podePagarEquipe()) return;
  if (!periodo) periodo = semanaFechada(todayStr());
  if (!calendario) {
    calendario = createHopeDateCalendar(el('pePeriodoCal'), {
      mode: 'range', presets: null, today: todayStr, maxDate: todayStr, label: 'Período do pagamento',
      onSelect: s => { periodo = { inicio: s.start, fim: s.end }; plano = null; el('pePeriodo').open = false; carregarPlano(); }
    });
  }
  calendario.setSelection({ start: periodo.inicio, end: periodo.fim });
  el('pagarEquipe').classList.remove('hidden');
  el('btnPagarEquipe').setAttribute('aria-expanded', 'true');
  el('peTitulo').focus();
  return carregarPlano();
}

function fecharTela() {
  el('pagarEquipe')?.classList.add('hidden');
  el('btnPagarEquipe')?.setAttribute('aria-expanded', 'false');
  if (el('peConfirmar')?.open) el('peConfirmar').close();
}

function linhaDe(pid) { return plano?.linhas.find(l => l.profissional_id === pid) || null; }

function abrirConfirmacao(nova) {
  intencao = nova;
  const corpo = el('peConfCorpo');
  const motivo = el('peConfMotivoCampo');
  motivo.classList.toggle('hidden', nova.tipo !== 'estorno');
  el('peConfMotivo').value = '';
  el('peConfErro').textContent = '';
  el('peConfOk').disabled = false;
  const saida = `Saída: caixa da unidade ${escapeHtml(plano.unidade_nome || plano.unidade_id)} (lançamento no fluxo de caixa)`;
  if (nova.tipo === 'pessoa') {
    const l = nova.linha;
    el('peConfTitulo').textContent = `Pagar ${nomeDe(l)}`;
    corpo.innerHTML = `<p class="pe-conf-valor">${brl(l.lote.liquido_centavos)}</p><p>${composicao(l.lote)}</p>`
      + `<p>Semana ${escapeHtml(dataBr(plano.periodo_inicio))} a ${escapeHtml(dataBr(plano.periodo_fim))} · saldo atual ${brl(l.saldo_centavos)}</p><p>${saida}</p>`;
    el('peConfOk').textContent = `Confirmar ${moedaM16(l.lote.liquido_centavos)}`;
  } else if (nova.tipo === 'equipe') {
    el('peConfTitulo').textContent = 'Pagar a equipe';
    corpo.innerHTML = `<p class="pe-conf-valor">${brl(plano.lote.total_centavos)}</p><ul class="pe-conf-lista">`
      + nova.linhas.map(l => `<li><span>${escapeHtml(nomeDe(l))}</span><b class="pe-valor">${brl(l.lote.liquido_centavos)}</b></li>`).join('')
      + `</ul><p>${saida}</p>`;
    el('peConfOk').textContent = `Confirmar ${moedaM16(plano.lote.total_centavos)}`;
  } else if (nova.tipo === 'estorno') {
    const h = nova.item;
    el('peConfTitulo').textContent = `Estornar pagamento de ${h.nome || 'Profissional'}`;
    corpo.innerHTML = `<p class="pe-conf-valor">${brl(h.liquido_centavos)}</p><p>O valor volta ao saldo e entra de volta no caixa. O lote fica Estornado; para pagar de novo, feche a semana outra vez.</p>`;
    el('peConfOk').textContent = 'Confirmar estorno';
  } else {
    const l = nova.linha;
    el('peConfTitulo').textContent = `Fechar a semana de ${nomeDe(l)}`;
    corpo.innerHTML = `<p>Gera o lote de ${escapeHtml(dataBr(plano.periodo_inicio))} a ${escapeHtml(dataBr(plano.periodo_fim))} com a composição oficial do servidor. Nada é pago neste passo.</p>`;
    el('peConfOk').textContent = 'Fechar semana';
  }
  el('peConfirmar').showModal();
}

// Contexto da escrita: se sessão, empresa ou unidade mudarem durante o POST, a resposta é descartada sem
// feedback nem revalidação (a próxima leitura do novo contexto é a verdade; a chave evita duplicar).
const contextoAtual = () => JSON.stringify([state.session?.user_id, state.session?.empresa_id ?? state.session?.empresaId,
  state.session?.unidade_id ?? state.session?.unit_id]);

async function confirmar() {
  if (enviando || !intencao || !plano) return;
  if (plano.liberado === false && intencao.tipo !== 'fechar') { el('peConfErro').textContent = 'Pagamentos ainda não liberados nesta instalação.'; return; }
  if (isOfflineCheckoutBlocked()) { el('peConfErro').textContent = 'Sem conexão: pagamento e estorno não são enviados offline.'; return; }
  const i = intencao;
  let caminho; let body; let sucesso;
  if (i.tipo === 'pessoa') {
    const l = i.linha;
    caminho = `/contas/equipe/${encodeURIComponent(l.profissional_id)}/pagamentos`;
    body = { periodoInicio: plano.periodo_inicio, periodoFim: plano.periodo_fim, valorRevisadoCentavos: Number(l.lote.liquido_centavos),
      idempotencyKey: chavePagamento({ loteIds: [l.lote.id], totalCentavos: l.lote.liquido_centavos }) };
    sucesso = ['Pago:', moedaM16(l.lote.liquido_centavos), 'para', nomeDe(l) + '. Saída registrada no caixa.'].join(' ');
  } else if (i.tipo === 'equipe') {
    caminho = '/contas/equipe/pagamentos';
    body = { periodoInicio: plano.periodo_inicio, periodoFim: plano.periodo_fim, valorRevisadoCentavos: Number(plano.lote.total_centavos),
      idempotencyKey: chavePagamento({ loteIds: i.linhas.map(l => l.lote.id), totalCentavos: plano.lote.total_centavos }) };
    sucesso = `Equipe paga: ${moedaM16(plano.lote.total_centavos)} em ${i.linhas.length} ${i.linhas.length === 1 ? 'lote' : 'lotes'}. Saídas registradas no caixa.`;
  } else if (i.tipo === 'estorno') {
    const motivo = el('peConfMotivo').value.trim();
    if (!motivo) { el('peConfErro').textContent = 'Escreva o motivo do estorno.'; el('peConfMotivo').focus(); return; }
    caminho = `/contas/equipe/lotes/${encodeURIComponent(i.item.lote_id)}/estorno`;
    body = { motivo, idempotencyKey: chaveEstorno(i.item.lote_id) };
    sucesso = ['Estornado:', moedaM16(i.item.liquido_centavos), 'de volta ao saldo de', (i.item.nome || 'Profissional') + '.'].join(' ');
  } else {
    const l = i.linha;
    caminho = `/contas/colaborador/${encodeURIComponent(l.profissional_id)}/fechamentos`;
    body = { periodoInicio: plano.periodo_inicio, periodoFim: plano.periodo_fim, nfseReferencia: null,
      idempotencyKey: chaveFechamento({ unidadeId: plano.unidade_id, profissionalId: l.profissional_id, inicio: plano.periodo_inicio, fim: plano.periodo_fim, reabertura: l.estornados_no_periodo || 0 }) };
    sucesso = ['Semana de', nomeDe(l), 'fechada. Confira o valor e pague.'].join(' ');
  }
  enviando = true;
  const contexto = contextoAtual(); const sessao = state.session;
  const mudou = () => sessao !== state.session || contexto !== contextoAtual();
  const ok = el('peConfOk');
  ok.disabled = true; ok.setAttribute('aria-busy', 'true');
  el('peConfErro').textContent = '';
  try {
    await api(caminho, { method: 'POST', body });
    if (mudou()) return;
    el('peConfirmar').close();
    status(sucesso, 'ok');
    stateBus.dispatchEvent(new Event('ganhos:conta-atualizada'));
    await carregarPlano();
  } catch (e) {
    // Plano mudou ou recusa dura: mostra a mensagem do servidor, mantém período e tela, e revalida a lista.
    if (e instanceof StaleContextError || e?.name === 'StaleContextError' || mudou()) return;
    el('peConfErro').textContent = e.message || 'Não foi possível concluir.';
    if (e.status === 409 || e.status === 422 || e.status === 404) carregarPlano();
    if (e.code === 'PAYMENT_PLAN_CHANGED' || e.status === 403) ok.disabled = true;
    else ok.disabled = false;
  } finally { enviando = false; ok.removeAttribute('aria-busy'); }
}

export function initPagarEquipe() {
  const botao = el('btnPagarEquipe');
  if (!botao) return;
  botao.classList.toggle('hidden', !podePagarEquipe());
  botao.addEventListener('click', () => (el('pagarEquipe').classList.contains('hidden') ? abrirTela() : fecharTela()));
  el('pagarEquipe').addEventListener('click', e => {
    if (e.target.closest('[data-pe-sair]')) { fecharTela(); botao.focus(); return; }
    const pagar = e.target.closest('[data-pe-pagar]');
    if (pagar) { const l = linhaDe(pagar.dataset.pePagar); if (plano?.liberado !== false && l && l.situacao === 'PAGAVEL' && !l.proprio_bloqueado) abrirConfirmacao({ tipo: 'pessoa', linha: l }); return; }
    if (e.target.closest('#pePagarLote')) { const { pagaveis } = separar(plano); if (pagaveis.length && plano.liberado !== false && !plano.lote.bloqueios.length) abrirConfirmacao({ tipo: 'equipe', linhas: pagaveis }); return; }
    const estornar = e.target.closest('[data-pe-estornar]');
    if (estornar) { const h = plano?.historico.find(x => x.lote_id === estornar.dataset.peEstornar); if (h && h.status === 'paid' && plano.liberado !== false) abrirConfirmacao({ tipo: 'estorno', item: h }); return; }
    const fechar = e.target.closest('[data-pe-fechar-semana]');
    if (fechar) { const l = linhaDe(fechar.dataset.peFecharSemana); if (l) abrirConfirmacao({ tipo: 'fechar', linha: l }); }
  });
  el('peConfForm').addEventListener('submit', e => { e.preventDefault(); confirmar(); });
  el('peConfirmar').addEventListener('click', e => { if (e.target.closest('[data-pe-cancelar]') && !enviando) el('peConfirmar').close(); });
  el('peConfirmar').addEventListener('cancel', e => { if (enviando) e.preventDefault(); });
  stateBus.addEventListener('equipe:abrir-pagamento', () => abrirTela());
  // Revalida depois de venda, estorno de comanda ou retorno à aba: leitura velha nunca autoriza escrita.
  const revalidar = () => { if (!el('pagarEquipe').classList.contains('hidden') && state.activeTab === 'metas' && !enviando) carregarPlano(); };
  for (const evento of ['checkout:closed', 'estorno:feito', 'caixa:status']) stateBus.addEventListener(evento, revalidar);
  window.addEventListener('focus', revalidar);
  onAuthContextChanged(() => {
    seq++; plano = null; periodo = null; intencao = null; fecharTela();
    el('peExcecoes')?.replaceChildren(); el('peLista')?.replaceChildren(); el('peAcaoLote')?.replaceChildren(); el('peHistoricoLista')?.replaceChildren();
    queueMicrotask(() => el('btnPagarEquipe')?.classList.toggle('hidden', !podePagarEquipe()));
  });
}
