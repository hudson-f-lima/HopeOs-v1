// "Pagar a equipe" (M16 · PR 6 · D-137/D-140). Tela só de apresentação: o plano, os saldos e o total do lote
// vêm do servidor em centavos (GET /contas/equipe/lotes); a escrita usa só as rotas D-137
// (POST /contas/equipe/:id/pagamentos, POST /contas/equipe/pagamentos, POST /contas/equipe/lotes/:id/estorno).
// A confirmação guarda o período e os valores de cada lote revisado. A mesma revisão reutiliza a chave
// de idempotência se a resposta se perder.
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

export async function chavePagamento(tipo, revisao) {
  const bytes = new TextEncoder().encode(JSON.stringify([tipo, revisao]));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return `pe-pay:${Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')}`;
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

const podeFecharSemana = linha => linha?.situacao === 'SEM_LOTE' && BigInt(linha.saldo_centavos) > 0n && !linha.proprio_bloqueado;

export function htmlExcecoes(excecoes, liberado) {
  if (!excecoes.length) return '';
  return '<h4 class="pe-sub">Exceções</h4><ul class="pe-excecoes">' + excecoes.map(l => {
    const fechar = liberado && podeFecharSemana(l);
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
  if (dados.liberado !== true) {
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
  return liberado !== true
    ? '<p class="pe-aviso pe-trava" id="peTrava" role="note">Pagamentos ainda não liberados nesta instalação. Os valores estão disponíveis para conferência.</p>'
    : '';
}

export function composicaoPrevia(previa) {
  if (!previa) return '';
  if (previa.disponivel !== true || previa.movimento_periodo_centavos === null) {
    return 'Prévia indisponível: conferir ambiguidades do ledger';
  }
  if (!previa.quantidade_lancamentos) return 'Sem movimentos operacionais registrados nesta semana';
  const partes = [];
  if (previa.comissao_centavos !== '0') {
    const ass = previa.assinatura_registrada_centavos && previa.assinatura_registrada_centavos !== '0'
      ? ` (incl. assinatura registrada ${moedaM16(previa.assinatura_registrada_centavos)})`
      : '';
    partes.push(`Comissão ${moedaM16(previa.comissao_centavos)}${ass}`);
  }
  if (previa.bonus_centavos !== '0') partes.push(`bônus ${moedaM16(previa.bonus_centavos)}`);
  if (previa.gorjetas_centavos !== '0') partes.push(`gorjeta ${moedaM16(previa.gorjetas_centavos)}`);
  if (previa.indenizacao_centavos !== '0') partes.push(`no-show ${moedaM16(previa.indenizacao_centavos)}`);
  if (previa.vales_centavos !== '0') partes.push(`vales ${moedaM16(previa.vales_centavos)}`);
  return escapeHtml(partes.join(' · '));
}

function textoForaOperacional(fora) {
  if (!fora) return '';
  const itens = [];
  if (fora.abertura_centavos && fora.abertura_centavos !== '0') itens.push(`abertura ${moedaM16(fora.abertura_centavos)}`);
  if (fora.garantia_lote_centavos && fora.garantia_lote_centavos !== '0') itens.push(`garantia de lote ${moedaM16(fora.garantia_lote_centavos)}`);
  if (fora.repasses_centavos && fora.repasses_centavos !== '0') itens.push(`repasses ${moedaM16(fora.repasses_centavos)}`);
  return itens.length ? `Fora do movimento operacional: ${escapeHtml(itens.join(' · '))}` : '';
}

// Prévia semanal somente leitura (HOPE-N2-PREVIA-SEMANAL-01): separa explicitamente movimentos registrados
// na semana (data de registro no ledger, não competência fiscal) do saldo atual acumulado; sem botão de escrita.
export function htmlPreviaPeriodo(dados) {
  const previa = dados && dados.previa_periodo;
  if (!previa) return '';
  // Lotes de profissionais inativos existem na conferência, não na prévia da equipe ativa.
  const linhas = ((dados && dados.linhas) || []).filter(l => l.previa_periodo != null);
  const disponivel = previa.disponivel === true && previa.total_movimento_periodo_centavos !== null;
  const totalPeriodo = disponivel ? brl(previa.total_movimento_periodo_centavos) : 'Indisponível';
  const totalSaldo = brl(previa.total_saldo_atual_centavos ?? '0');
  const ambPlano = (previa.ambiguidades || []).map(a =>
    `<p class="pe-previa-alerta${a.bloqueante ? ' pe-previa-bloqueio' : ''}" role="note">${escapeHtml(a.mensagem)}</p>`
  ).join('');
  const itens = !linhas.length
    ? '<p class="pe-vazio">Nenhum profissional ativo nesta unidade.</p>'
    : '<ul class="pe-previa-lista">' + linhas.map(l => {
      const p = l.previa_periodo;
      const linhaDisp = Boolean(p && p.disponivel === true && p.movimento_periodo_centavos !== null);
      const valorPeriodo = linhaDisp ? brl(p.movimento_periodo_centavos) : 'Indisponível';
      const fora = textoForaOperacional(p && p.fora_operacional_no_periodo);
      const alertas = ((p && p.ambiguidades) || []).filter(a => a.codigo !== 'NAO_OPERACIONAL_NO_PERIODO').map(a =>
        `<small class="pe-previa-alerta${a.bloqueante ? ' pe-previa-bloqueio' : ''}">${escapeHtml(a.mensagem)}</small>`
      ).join('');
      return `<li class="pe-previa-linha" data-pe-previa-prof="${escapeHtml(l.profissional_id)}" data-pe-previa-disp="${linhaDisp ? '1' : '0'}">`
        + `<span class="pe-pessoa"><b>${escapeHtml(nomeDe(l))}</b>`
        + `<small>${composicaoPrevia(p)}</small>`
        + (fora ? `<small class="pe-previa-fora">${fora}</small>` : '')
        + alertas
        + '</span>'
        + `<span class="pe-previa-nums"><small>Movimento na semana</small><b class="pe-valor">${valorPeriodo}</b>`
        + `<small>Saldo atual (ledger): ${brl(l.saldo_centavos)}</small></span>`
        + '</li>';
    }).join('') + '</ul>';

  return `<section class="pe-previa" aria-label="Prévia de movimentos da semana">`
    + `<div class="pe-previa-topo"><h4 class="pe-sub">Prévia da semana · ${escapeHtml(dataBr(dados.periodo_inicio))} a ${escapeHtml(dataBr(dados.periodo_fim))}</h4><span class="pe-badge">Somente leitura</span></div>`
    + `<p class="pe-nota">Lançamentos registrados no ledger nesta semana (data de registro, não competência fiscal). Assinatura não liberada não é estimada. Esta prévia não fecha lote nem altera valor a pagar.</p>`
    + `<dl class="pe-previa-resumo">`
    + `<div><dt>Movimento registrado na semana</dt><dd data-pe-previa-total-periodo>${totalPeriodo}</dd></div>`
    + `<div><dt>Saldo atual da equipe (ledger)</dt><dd data-pe-previa-total-saldo>${totalSaldo}</dd></div>`
    + '</dl>'
    + ambPlano
    + itens
    + '</section>';
}

function render() {
  if (!plano) return;
  const { pagaveis, excecoes } = separar(plano);
  el('peUnidade').textContent = `Unidade: ${plano.unidade_nome || plano.unidade_id}`;
  el('pePeriodoResumo').textContent = `Semana ${dataBr(plano.periodo_inicio)} a ${dataBr(plano.periodo_fim)} · trocar`;
  const liberado = plano.liberado === true;
  const boxPrevia = el('pePrevia');
  if (boxPrevia) boxPrevia.innerHTML = htmlPreviaPeriodo(plano);
  el('peExcecoes').innerHTML = htmlTrava(liberado) + htmlExcecoes(excecoes, liberado);
  el('peLista').innerHTML = htmlPagaveis(pagaveis, liberado);
  el('peAcaoLote').innerHTML = htmlLote(plano);
  el('peHistoricoLista').innerHTML = htmlHistorico(plano.historico, liberado);
}

function status(texto, tipo = 'neutro') {
  const box = el('peStatus');
  box.className = `pe-status-msg pe-${tipo}`;
  box.textContent = texto || '';
}

export async function carregarPlano() {
  if (!podePagarEquipe() || !periodo) return;
  const atual = ++seq;
  const { inicio, fim } = periodo;
  const contexto = contextoAtual();
  const mudou = () => atual !== seq || contexto !== contextoAtual();
  el('pagarEquipe').setAttribute('aria-busy', 'true');
  if (!plano) status('Carregando saldos da equipe…');
  try {
    const dados = await api(`/contas/equipe/lotes?inicio=${encodeURIComponent(inicio)}&fim=${encodeURIComponent(fim)}`);
    if (mudou()) return;
    plano = dados; render(); if (!enviando) status('');
  } catch (e) {
    if (mudou() || e instanceof StaleContextError) return;
    invalidarPlano();
    if (e.status === 403) { fecharTela(); el('btnPagarEquipe').classList.add('hidden'); status(''); return; }
    status(e.message || 'Não foi possível carregar a equipe.', 'erro');
  } finally { if (atual === seq) el('pagarEquipe').setAttribute('aria-busy', 'false'); }
}

function invalidarPlano() {
  plano = null;
  for (const id of ['pePrevia', 'peExcecoes', 'peLista', 'peAcaoLote', 'peHistoricoLista']) el(id)?.replaceChildren();
}

function abrirTela() {
  if (!podePagarEquipe()) return;
  if (!periodo) periodo = semanaFechada(todayStr());
  if (!calendario) {
    calendario = createHopeDateCalendar(el('pePeriodoCal'), {
      mode: 'range', presets: null, today: todayStr, maxDate: todayStr, label: 'Período do pagamento',
      onSelect: s => { periodo = { inicio: s.start, fim: s.end }; invalidarPlano(); el('pePeriodo').open = false; carregarPlano(); }
    });
  }
  calendario.setSelection({ start: periodo.inicio, end: periodo.fim });
  el('pagarEquipe').classList.remove('hidden');
  el('btnPagarEquipe').setAttribute('aria-expanded', 'true');
  el('peTitulo').focus();
  return carregarPlano();
}

function fecharTela() {
  seq++;
  intencao = null;
  invalidarPlano();
  el('pagarEquipe')?.classList.add('hidden');
  el('btnPagarEquipe')?.setAttribute('aria-expanded', 'false');
  if (el('peConfirmar')?.open) el('peConfirmar').close();
}

function linhaDe(pid) { return plano?.linhas.find(l => l.profissional_id === pid) || null; }

function revisaoPagamento(linhas, totalCentavos) {
  const lotesRevisados = linhas.map(l => Object.freeze({
    loteId: l.lote.id, profissionalId: l.profissional_id, valorCentavos: Number(l.lote.liquido_centavos)
  }));
  lotesRevisados.sort((a, b) => a.loteId.localeCompare(b.loteId));
  return Object.freeze({
    periodoInicio: plano.periodo_inicio,
    periodoFim: plano.periodo_fim,
    valorRevisadoCentavos: Number(totalCentavos),
    lotesRevisados: Object.freeze(lotesRevisados)
  });
}

function abrirConfirmacao(nova) {
  const dialogo = el('peConfirmar');
  if (enviando || dialogo.open || plano?.liberado !== true) return;
  const corpo = el('peConfCorpo');
  const motivo = el('peConfMotivoCampo');
  motivo.classList.toggle('hidden', nova.tipo !== 'estorno');
  el('peConfMotivo').value = '';
  el('peConfErro').textContent = '';
  el('peConfOk').disabled = false;
  const inicio = plano.periodo_inicio;
  const fim = plano.periodo_fim;
  const semana = `Semana ${escapeHtml(dataBr(inicio))} a ${escapeHtml(dataBr(fim))}`;
  const saida = `Saída: caixa da unidade ${escapeHtml(plano.unidade_nome || plano.unidade_id)} (lançamento no fluxo de caixa)`;
  let caminho, body, sucesso;
  if (nova.tipo === 'pessoa') {
    const l = nova.linha;
    caminho = `/contas/equipe/${encodeURIComponent(l.profissional_id)}/pagamentos`;
    body = revisaoPagamento([l], l.lote.liquido_centavos);
    sucesso = 'Pago: ' + moedaM16(l.lote.liquido_centavos) + ' para ' + nomeDe(l) + '. Saída registrada no caixa.';
    el('peConfTitulo').textContent = `Pagar ${nomeDe(l)}`;
    corpo.innerHTML = `<p class="pe-conf-valor">${brl(l.lote.liquido_centavos)}</p><p>${composicao(l.lote)}</p>`
      + `<p>${semana} · saldo atual ${brl(l.saldo_centavos)}</p><p>${saida}</p>`;
    el('peConfOk').textContent = `Confirmar ${moedaM16(l.lote.liquido_centavos)}`;
  } else if (nova.tipo === 'equipe') {
    caminho = '/contas/equipe/pagamentos';
    body = revisaoPagamento(nova.linhas, plano.lote.total_centavos);
    sucesso = `Equipe paga: ${moedaM16(plano.lote.total_centavos)} em ${nova.linhas.length} ${nova.linhas.length === 1 ? 'lote' : 'lotes'}. Saídas registradas no caixa.`;
    el('peConfTitulo').textContent = 'Pagar a equipe';
    corpo.innerHTML = `<p class="pe-conf-valor">${brl(plano.lote.total_centavos)}</p><ul class="pe-conf-lista">`
      + nova.linhas.map(l => `<li><span>${escapeHtml(nomeDe(l))}</span><b class="pe-valor">${brl(l.lote.liquido_centavos)}</b></li>`).join('')
      + `</ul><p>${semana}</p><p>${saida}</p>`;
    el('peConfOk').textContent = `Confirmar ${moedaM16(plano.lote.total_centavos)}`;
  } else if (nova.tipo === 'estorno') {
    const h = nova.item;
    caminho = `/contas/equipe/lotes/${encodeURIComponent(h.lote_id)}/estorno`;
    body = { idempotencyKey: chaveEstorno(h.lote_id) };
    sucesso = 'Estornado: ' + moedaM16(h.liquido_centavos) + ' de volta ao saldo de ' + (h.nome || 'Profissional') + '.';
    el('peConfTitulo').textContent = `Estornar pagamento de ${h.nome || 'Profissional'}`;
    corpo.innerHTML = `<p class="pe-conf-valor">${brl(h.liquido_centavos)}</p><p>O valor volta ao saldo e entra de volta no caixa. O lote fica Estornado; para pagar de novo, feche a semana outra vez.</p>`;
    el('peConfOk').textContent = 'Confirmar estorno';
  } else {
    const l = nova.linha;
    caminho = `/contas/colaborador/${encodeURIComponent(l.profissional_id)}/fechamentos`;
    body = { periodoInicio: inicio, periodoFim: fim, nfseReferencia: null,
      idempotencyKey: chaveFechamento({ unidadeId: plano.unidade_id, profissionalId: l.profissional_id, inicio, fim, reabertura: l.estornados_no_periodo || 0 }) };
    sucesso = 'Semana de ' + nomeDe(l) + ' fechada. Confira o valor e pague.';
    el('peConfTitulo').textContent = `Fechar a semana de ${nomeDe(l)}`;
    corpo.innerHTML = `<p>Gera o lote de ${escapeHtml(dataBr(inicio))} a ${escapeHtml(dataBr(fim))} com a composição oficial do servidor. Nada é pago neste passo.</p>`;
    el('peConfOk').textContent = 'Fechar semana';
  }
  intencao = Object.freeze({ tipo: nova.tipo, caminho, body: Object.freeze(body), sucesso, inicio, fim, contexto: contextoAtual() });
  dialogo.showModal();
}

// Contexto da escrita: se sessão, empresa ou unidade mudarem durante o POST, a resposta é descartada sem
// feedback nem revalidação (a próxima leitura do novo contexto é a verdade; a chave evita duplicar).
const contextoAtual = () => JSON.stringify([state.session?.user_id, state.session?.empresa_id ?? state.session?.empresaId,
  state.session?.unidade_id ?? state.session?.unit_id]);

async function confirmar() {
  const i = intencao;
  const dialogo = el('peConfirmar');
  const erro = el('peConfErro');
  const ok = el('peConfOk');
  if (enviando || !i || !dialogo.open || ok.disabled || !podePagarEquipe()) return;
  const mudou = () => i !== intencao || i.contexto !== contextoAtual() || i.inicio !== periodo?.inicio || i.fim !== periodo?.fim;
  const podeEnviar = () => {
    if (mudou()) return false;
    if (plano?.liberado === true) return true;
    erro.textContent = plano ? 'Pagamentos ainda não liberados nesta instalação.' : 'Atualize o plano e revise os valores novamente.';
    return false;
  };
  if (!podeEnviar()) return;
  if (isOfflineCheckoutBlocked()) { erro.textContent = 'Sem conexão. Tente novamente quando estiver online.'; return; }
  const body = { ...i.body };
  if (i.tipo === 'estorno') {
    body.motivo = el('peConfMotivo').value.trim();
    if (!body.motivo) { erro.textContent = 'Escreva o motivo do estorno.'; el('peConfMotivo').focus(); return; }
  }
  enviando = true;
  ok.disabled = true; ok.setAttribute('aria-busy', 'true');
  erro.textContent = '';
  let repetir = true;
  try {
    if (body.lotesRevisados) body.idempotencyKey = await chavePagamento(i.tipo, i.body);
    if (!podeEnviar()) return;
    await api(i.caminho, { method: 'POST', body });
    if (mudou()) return;
    dialogo.close();
    status(i.sucesso, 'ok');
    stateBus.dispatchEvent(new Event('ganhos:conta-atualizada'));
    await carregarPlano();
  } catch (e) {
    if (e instanceof StaleContextError || mudou()) return;
    erro.textContent = e.message || 'Não foi possível concluir.';
    if (e.status === 409 || e.status === 422 || e.status === 404) carregarPlano();
    repetir = e.code !== 'PAYMENT_PLAN_CHANGED' && e.code !== 'PAGAMENTOS_NAO_LIBERADOS' && e.status !== 403;
  } finally {
    enviando = false;
    ok.removeAttribute('aria-busy');
    if (!mudou() && dialogo.open) ok.disabled = !repetir;
  }
}

export function initPagarEquipe() {
  const botao = el('btnPagarEquipe');
  if (!botao) return;
  botao.classList.toggle('hidden', !podePagarEquipe());
  botao.addEventListener('click', () => (el('pagarEquipe').classList.contains('hidden') ? abrirTela() : fecharTela()));
  el('pagarEquipe').addEventListener('click', e => {
    if (e.target.closest('[data-pe-sair]')) { fecharTela(); botao.focus(); return; }
    if (plano?.liberado !== true) return;
    const pagar = e.target.closest('[data-pe-pagar]');
    if (pagar) { const l = linhaDe(pagar.dataset.pePagar); if (l?.situacao === 'PAGAVEL' && !l.proprio_bloqueado) abrirConfirmacao({ tipo: 'pessoa', linha: l }); return; }
    if (e.target.closest('#pePagarLote')) { const { pagaveis } = separar(plano); if (pagaveis.length && !plano.lote.bloqueios.length) abrirConfirmacao({ tipo: 'equipe', linhas: pagaveis }); return; }
    const estornar = e.target.closest('[data-pe-estornar]');
    if (estornar) { const h = plano.historico.find(x => x.lote_id === estornar.dataset.peEstornar); if (h?.status === 'paid') abrirConfirmacao({ tipo: 'estorno', item: h }); return; }
    const fechar = e.target.closest('[data-pe-fechar-semana]');
    if (fechar) { const l = linhaDe(fechar.dataset.peFecharSemana); if (podeFecharSemana(l)) abrirConfirmacao({ tipo: 'fechar', linha: l }); }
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
    periodo = null;
    fecharTela();
    queueMicrotask(() => el('btnPagarEquipe')?.classList.toggle('hidden', !podePagarEquipe()));
  });
}
