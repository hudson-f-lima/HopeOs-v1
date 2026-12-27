// Onda 05 (M11 · M14 · M15 · M16) — Controlador modular de UI para Contas Correntes,
// Resgate FIFO, Delta Crédito/Fiado, Gorjeta Multi-Profissional, Reagendamento 15d/21d e Ganhos M16.
import { api, onAuthContextChanged } from '../api.js';
import { state, stateBus, sessionPode } from '../state.js';
import { readCents, setMasked, resetMasked, maskAttrs } from '../components/number-mask.js';
import { escapeHtml, centsToBRL, genIdempotencyKey, showBanner, todayStr, addDays } from '../utils.js';

// Formatação, sem converter centavos bigint em ponto flutuante.
export function moedaM16(valor) {
  if (valor == null || (typeof valor === 'number' && !Number.isSafeInteger(valor)) || (typeof valor === 'string' && !/^-?\d+$/.test(valor))) return 'Sem base';
  try {
    const n = BigInt(valor), absoluto = n < 0n ? -n : n;
    return `${n < 0n ? '-' : ''}R$ ${(absoluto / 100n).toLocaleString('pt-BR')},${String(absoluto % 100n).padStart(2, '0')}`;
  } catch (_) { return 'Sem base'; }
}

let walletSeq = 0;
let simSeq = 0;
let gainsSeq = 0;
let activeClienteId = null;
let accountSummary = null;
let resgateCents = 0;
let lastOrderTotalCents = 0;
let creditLimitViolation = false;
let quickRebookCtx = null;
let lastTipProfSignature = '';
const tipPerProf = new Map();
let gainsDrawer = null;

function el(id) {
  return document.getElementById(id);
}

function monthBounds(ym) {
  if (!/^\d{4}-\d{2}$/.test(String(ym || ''))) {
    const d = todayStr();
    return monthBounds(d.slice(0, 7));
  }
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { inicio: `${ym}-01`, fim: `${ym}-${String(last).padStart(2, '0')}` };
}

function formatBrDate(iso) {
  if (!iso) return '—';
  const day = String(iso).slice(0, 10);
  const parts = day.split('-');
  return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : day;
}

export function isOfflineCheckoutBlocked() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export function syncOfflineBanner() {
  const banner = el('coOfflineAviso');
  if (!banner) return;
  banner.classList.toggle('hidden', !isOfflineCheckoutBlocked());
}

// ---- Leitura da carteira do cliente (Comanda e Ficha do Cliente) ----
// Normaliza o resumo de GET /contas/cliente/:id. Os valores vêm em centavos (string ou número).
export function valoresCarteira(summary) {
  const s = summary || {};
  return {
    totalAvail: Number(s.total_available_cents || 0),
    expiring: Number(s.expiring_cashback_cents || 0),
    freeCredit: Number(s.free_credit_cents || 0),
    debt: Number(s.debt_balance_cents || 0),
    remLimit: Number(s.remaining_credit_limit_cents || 0),
    entries: Array.isArray(s.entries) ? s.entries : [],
    lots: Array.isArray(s.expiring_lots) ? s.expiring_lots : []
  };
}

// Itens <li> dos lotes com validade (o mesmo HTML na Comanda e na Ficha).
export function itensLotesCarteira(lots) {
  return (lots || []).map(l =>
    `<li><span>Expira em ${escapeHtml(formatBrDate(l.expires_at))}</span><b>${escapeHtml(centsToBRL(Number(l.available_cents || 0)))}</b></li>`
  ).join('');
}

const TIPO_LANCAMENTO = { topup: 'Crédito', debit: 'Uso do saldo', off_peak_cashback: 'Cashback',
  overpayment_credit: 'Troco em crédito', checkout_fiado: 'Fiado', manual_adjust: 'Ajuste',
  manual_credit_deposit: 'Crédito avulso', debt_settled_manual: 'Quitação de fiado' };
const BALDE_LANCAMENTO = { cashback_expiring: 'com validade', free_credit_non_expiring: 'sem validade' };

// Conta do cliente em modo leitura (Ficha do Cliente): 3 saldos, lotes a expirar e extrato. Sem ação.
// Consolidado da equipe em Ganhos (Onda 07A, PR 4a): somente leitura, da unidade em uso. Cada linha é um
// botão (>= 44 px) que escolhe o colaborador; a linha escolhida fica marcada (aria-pressed), não só pela cor.
export function htmlConsolidadoEquipe(dados, selecionadoId) {
  const lista = (dados && dados.colaboradores) || [];
  const t = (dados && dados.totais) || {};
  const brl = v => escapeHtml(centsToBRL(Number(v || 0)));
  const total = (rotulo, valor) => '<div class="gequipe-total"><span>' + escapeHtml(rotulo) + '</span><b>' + brl(valor) + '</b></div>';
  const linhas = lista.map(c => {
    const ativo = c.profissional_id === selecionadoId;
    return '<li><button type="button" class="gequipe-linha' + (ativo ? ' gequipe-ativa' : '') + '" data-gequipe-prof="' + escapeHtml(c.profissional_id)
      + '" aria-pressed="' + (ativo ? 'true' : 'false') + '" aria-label="' + escapeHtml((c.nome || 'Profissional') + ': disponível ' + centsToBRL(Number(c.disponivel_centavos || 0))
        + ', vales em aberto ' + centsToBRL(Number(c.vales_aberto_centavos || 0))) + '">'
      + '<span class="gequipe-nome">' + escapeHtml(c.nome || 'Profissional') + '</span>'
      + '<span class="gequipe-num">' + brl(c.disponivel_centavos) + '</span>'
      + '<span class="gequipe-num gequipe-vale">' + brl(c.vales_aberto_centavos) + '</span>'
      + '</button></li>';
  }).join('');
  return '<div class="gequipe-topo"><h3 class="gequipe-titulo">Consolidado da equipe</h3><span class="fconta-badge">Desta unidade</span></div>'
    + '<div class="gequipe-totais">' + total('A pagar (líquido)', t.total_liquido_centavos) + total('Vales em aberto', t.total_vales_aberto_centavos) + '</div>'
    + (lista.length
      ? '<div class="gequipe-cab" aria-hidden="true"><span>Profissional</span><span>Disponível</span><span>Vales</span></div><ul class="gequipe-lista">' + linhas + '</ul>'
      : '<p class="fconta-vazio">Nenhum profissional ativo nesta empresa.</p>')
    + '<p class="fconta-nota">Toque num nome para ver os ganhos. O vale já sai do disponível quando é lançado.</p>';
}

// Conta do colaborador na Ficha (Onda 07A, PR 2): somente leitura, da unidade da sessão. Vale e fechamento
// continuam em Ganhos, que é para onde o atalho leva.
export function htmlContaColaboradorLeitura(summary, nome) {
  const acc = (summary && summary.account) || {};
  const disponivel = Number(acc.available_balance_cents || 0);
  const vales = Number(acc.open_vales_balance_cents || 0);
  const limite = Number((summary && summary.remaining_advance_allowance_cents) || 0);
  const maxPct = Number(acc.max_advance_pct ?? 80);
  const abertos = ((summary && summary.advances) || []).filter(a => a.status === 'open');
  const card = (rotulo, valor, extra = '', cls = '') =>
    '<div class="fconta-saldo' + cls + '"><span class="fconta-rotulo">' + escapeHtml(rotulo) + '</span><b class="fconta-valor">' + escapeHtml(centsToBRL(valor)) + '</b>' + extra + '</div>';
  const itens = abertos.slice(0, 5).map(a =>
    '<li><span><span class="fconta-data">' + escapeHtml(formatBrDate(a.created_at)) + '</span> · '
    + escapeHtml(String(a.installments_paid || 0)) + ' de ' + escapeHtml(String(a.installments_total || 1)) + ' parcelas descontadas</span>'
    + '<b>' + escapeHtml(centsToBRL(Number(a.remaining_amount_cents || 0))) + '</b></li>').join('');
  return '<section class="fconta" aria-label="Conta do colaborador">'
    + '<p class="fconta-escopo"><span class="fconta-badge">Saldo desta unidade</span> Valores da unidade em uso.</p>'
    + '<div class="fconta-saldos">'
    + card('Saldo disponível', disponivel, '', disponivel < 0 ? ' fconta-alerta' : '')
    + card('Vales em aberto', vales, abertos.length ? '<small>' + abertos.length + ' ' + (abertos.length === 1 ? 'vale' : 'vales') + '</small>' : '')
    + card('Pode adiantar', limite, '<small>Até ' + escapeHtml(String(maxPct)) + '% do produzido</small>')
    + '</div>'
    + (itens ? '<h3 class="fconta-titulo">Vales em aberto nesta unidade</h3><ul class="fconta-lista">' + itens + '</ul>' + (abertos.length > 5 ? '<p class="fconta-nota">Mostrando 5 de ' + abertos.length + '. A lista completa está em Ganhos.</p>' : '')
      : '<p class="fconta-vazio">Sem vale em aberto nesta unidade.</p>')
    + '<button type="button" class="btn btn-secondary fconta-ir" data-ficha-pf="abrir-ganhos">Abrir ganhos de ' + escapeHtml(nome || 'colaborador') + '</button>'
    + '<p class="fconta-nota">Somente leitura. Vale, pagamento e fechamento são feitos em Ganhos.</p>'
    + '</section>';
}

export function htmlContaClienteLeitura(summary) {
  const { totalAvail, expiring, debt, remLimit, entries, lots } = valoresCarteira(summary);
  const card = (rotulo, valor, extra = '', cls = '') =>
    `<div class="fconta-saldo${cls}"><span class="fconta-rotulo">${escapeHtml(rotulo)}</span><b class="fconta-valor">${escapeHtml(centsToBRL(valor))}</b>${extra}</div>`;
  const lotes = itensLotesCarteira(lots);
  const extrato = entries.map(e => {
    const valor = Number(e.amount_cents || 0);
    const tipo = TIPO_LANCAMENTO[e.tx_type] || e.tx_type || 'Lançamento';
    const balde = BALDE_LANCAMENTO[e.bucket_type] || e.bucket_type || '';
    // D-131: o motivo do lançamento manual aparece embaixo (texto livre: sempre escapado).
    const motivo = e.reason ? '<small class="fconta-motivo">' + escapeHtml(e.reason) + '</small>' : '';
    return `<li><span><span class="fconta-data">${escapeHtml(formatBrDate(e.created_at))}</span> · ${escapeHtml(tipo)}${balde ? ` <small>(${escapeHtml(balde)})</small>` : ''}`
      + motivo + `</span><b class="${valor < 0 ? 'fconta-neg' : ''}">${escapeHtml(centsToBRL(valor))}</b></li>`;
  }).join('');
  const vazio = !entries.length && !lots.length && !totalAvail && !debt;
  return `
    <section class="fconta" aria-label="Conta do cliente">
      <p class="fconta-escopo"><span class="fconta-badge">Créditos desta unidade</span> Lotes e extrato desta unidade.</p>
      <div class="fconta-saldos">
        ${card('Disponível', totalAvail)}
        ${card('A expirar', expiring, lots.length ? `<small>${lots.length} ${lots.length === 1 ? 'lote' : 'lotes'}</small>` : '')}
        ${card('Fiado da empresa', debt, `<small>Limite restante da empresa ${escapeHtml(centsToBRL(remLimit))}</small>`, debt > 0 ? ' fconta-alerta' : '')}
      </div>
      <p class="fconta-nota">Fiado e limite são compartilhados entre as unidades da empresa.</p>
      ${vazio ? '<p class="fconta-vazio">Sem movimentações nesta unidade.</p>' : `
      <h3 class="fconta-titulo">Lotes a expirar nesta unidade</h3>
      ${lotes ? `<ul class="fconta-lista">${lotes}</ul>` : '<p class="fconta-vazio">Sem cashback com validade ativa.</p>'}
      <h3 class="fconta-titulo">Extrato desta unidade (mais recentes primeiro)</h3>
      ${extrato ? `<ul class="fconta-lista">${extrato}</ul>` : '<p class="fconta-vazio">Sem lançamentos.</p>'}`}
      <p class="fconta-nota">Resgate, troco em crédito e fiado de atendimento são feitos na Comanda.</p>
    </section>`;
}

// Ações da carteira na Ficha do Cliente (D-131). Cada botão aparece só para quem pode: recepção/gestão
// (comanda:fechar total) recebem crédito avulso e quitação; só a gestão (comissoes:pagar) ajusta.
export function htmlAcoesCarteira(summary, { podeReceber = false, podeAjustar = false } = {}) {
  const { debt } = valoresCarteira(summary);
  const botoes = [];
  if (podeReceber) botoes.push('<button type="button" class="btn btn-secondary fconta-acao" data-ficha-cl="conta-acao" data-conta-acao="credito">+ Crédito avulso</button>');
  if (podeReceber && debt > 0) botoes.push('<button type="button" class="btn btn-secondary fconta-acao" data-ficha-cl="conta-acao" data-conta-acao="quitacao">Quitar fiado</button>');
  if (podeAjustar) botoes.push('<button type="button" class="btn btn-secondary fconta-acao" data-ficha-cl="conta-acao" data-conta-acao="ajuste">Ajuste / Estorno</button>');
  if (!botoes.length) return '';
  return '<div class="fconta-acoes" role="group" aria-label="Ações da carteira">' + botoes.join('') + '</div><div id="fcontaPainel"></div>';
}

// Formulário de uma ação (painel dentro da aba; a Ficha já é um modal). O texto do aviso diz se mexe no caixa.
export function htmlFormCarteira(tipo, summary, formas = []) {
  const { debt } = valoresCarteira(summary);
  const titulo = { credito: 'Crédito avulso', quitacao: 'Quitar fiado', ajuste: 'Ajuste / Estorno' }[tipo];
  const opcoesForma = formas.map(f => '<option value="' + escapeHtml(f.code) + '">' + escapeHtml(f.label || f.code) + '</option>').join('');
  const valor = '<div class="field"><label for="fcontaValor">Valor (R$)</label><input id="fcontaValor" class="input-light" ' + maskAttrs('currency', 0) + ' /></div>';
  const forma = '<div class="field"><label for="fcontaForma">Forma de pagamento</label><select id="fcontaForma">' + opcoesForma + '</select></div>';
  const motivo = '<div class="field"><label for="fcontaMotivo">Motivo (obrigatório)</label><input id="fcontaMotivo" type="text" maxlength="300" autocomplete="off" /></div>';
  let corpo;
  if (tipo === 'ajuste') {
    corpo = '<fieldset class="fconta-direcao"><legend>Direção</legend>'
      + '<label><input type="radio" name="fcontaDirecao" value="+" checked> + Crédito</label>'
      + '<label><input type="radio" name="fcontaDirecao" value="-"> − Débito</label></fieldset>'
      + valor
      + '<div class="field"><label for="fcontaBucket">Tipo</label><select id="fcontaBucket"><option value="livre">Crédito livre</option><option value="cashback">Cashback com validade</option></select></div>'
      + '<div class="field hidden" id="fcontaValidadeWrap"><label for="fcontaValidade">Validade do cashback</label><input id="fcontaValidade" type="date" /></div>'
      + motivo
      + '<p class="fconta-aviso" role="note">Ajuste compensatório auditado — não movimenta o caixa do dia.</p>';
  } else {
    corpo = valor + forma + motivo
      + (tipo === 'quitacao'
        ? '<p class="fconta-aviso" role="status" id="fcontaPrevia">Fiado em aberto: ' + escapeHtml(centsToBRL(debt)) + '. Informe o valor recebido.</p>'
        : '<p class="fconta-aviso" role="note">Entra como crédito livre nesta unidade e no caixa do dia.</p>');
  }
  return '<form class="fconta-form" id="fcontaForm" data-conta-tipo="' + escapeHtml(tipo) + '" novalidate>'
    + '<h3 class="fconta-titulo">' + escapeHtml(titulo) + '</h3>' + corpo
    + '<p class="fconta-erro-msg hidden" id="fcontaErro" role="alert"></p>'
    + '<div class="fconta-form-botoes"><button type="button" class="btn btn-secondary" data-ficha-cl="conta-cancelar">Cancelar</button>'
    + '<button type="submit" class="btn btn-primary" id="fcontaEnviar">Confirmar</button></div></form>';
}

// Prévia da compensação cruzada (o servidor é quem decide; isto só antecipa a mesma conta).
export function textoPreviaQuitacao(debtCentavos, valorCentavos) {
  if (!valorCentavos || valorCentavos <= 0) return 'Fiado em aberto: ' + centsToBRL(debtCentavos) + '. Informe o valor recebido.';
  const quita = Math.min(debtCentavos, valorCentavos);
  const credito = valorCentavos - quita;
  return 'Abate ' + centsToBRL(quita) + ' do fiado' + (credito > 0 ? ' e adiciona ' + centsToBRL(credito) + ' em crédito livre nesta unidade' : '')
    + ' — entra no caixa do dia.';
}

function renderWalletBox(summary, erroMsg = '') {
  const box = el('coCarteiraBox');
  if (!box) return;
  if (!activeClienteId) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }
  box.classList.remove('hidden');
  if (erroMsg) {
    box.innerHTML = `<p class="co5-status-msg co5-status-err">${escapeHtml(erroMsg)}</p>`;
    return;
  }
  if (!summary) {
    box.innerHTML = '<p class="body-sm text-tertiary">Carregando carteira do cliente…</p>';
    return;
  }

  const { totalAvail, expiring, freeCredit, debt, remLimit, entries, lots } = valoresCarteira(summary);
  const lotsText = itensLotesCarteira(lots);
  const stmtText = entries.slice(0, 8).map(e =>
    `<li><span>${escapeHtml(formatBrDate(e.created_at))} · ${escapeHtml(e.tx_type || '')} (${escapeHtml(e.bucket_type || '')})</span><b>${escapeHtml(centsToBRL(Number(e.amount_cents || 0)))}</b></li>`
  ).join('');

  box.innerHTML = `
    <div class="co5-wallet-top">
      <strong>Carteira do cliente</strong>
      <div class="co5-wallet-nums">
        <span class="co5-pill ${totalAvail > 0 ? 'co5-pill-ok' : 'co5-pill-neutral'}">Disponível: ${escapeHtml(centsToBRL(totalAvail))}</span>
        ${expiring > 0 ? `<span class="co5-pill co5-pill-warn">Expira (FIFO): ${escapeHtml(centsToBRL(expiring))}</span>` : ''}
        ${freeCredit > 0 ? `<span class="co5-pill co5-pill-neutral">Livre: ${escapeHtml(centsToBRL(freeCredit))}</span>` : ''}
        <span class="co5-pill ${debt > 0 ? 'co5-pill-warn' : 'co5-pill-neutral'}">Fiado: ${escapeHtml(centsToBRL(debt))} · Limite rest.: ${escapeHtml(centsToBRL(remLimit))}</span>
      </div>
    </div>
    <div class="co5-wallet-redeem">
      <label for="coCarteiraUsar">Abater com carteira (FIFO)</label>
      <input id="coCarteiraUsar" class="input-light" ${maskAttrs('currency', resgateCents)} />
      <button type="button" id="btnCoUsarSaldo" class="co5-btn-sm">Usar máximo</button>
    </div>
    <p id="coFifoSimulacaoMsg" class="co5-status-msg hidden" role="status"></p>
    <details class="co5-disclosure">
      <summary>Extrato e lotes FIFO (${escapeHtml(String(entries.length))})</summary>
      ${lotsText ? `<ul class="co5-list">${lotsText}</ul>` : '<p class="body-sm text-tertiary">Sem cashback com validade ativa.</p>'}
      ${stmtText ? `<ul class="co5-list">${stmtText}</ul>` : '<p class="body-sm text-tertiary">Sem lançamentos recentes.</p>'}
    </details>
  `;

  el('btnCoUsarSaldo')?.addEventListener('click', () => {
    const cap = Math.max(0, Math.min(totalAvail, lastOrderTotalCents || totalAvail));
    resgateCents = cap;
    const inp = el('coCarteiraUsar');
    if (inp) setMasked(inp, cap, 'cents');
    simularResgateFifo();
    atualizarPreviewDelta(lastOrderTotalCents);
  });

  el('coCarteiraUsar')?.addEventListener('input', () => {
    resgateCents = Math.max(0, readCents(el('coCarteiraUsar')) || 0);
    simularResgateFifo();
    atualizarPreviewDelta(lastOrderTotalCents);
  });
}

async function simularResgateFifo() {
  const msg = el('coFifoSimulacaoMsg');
  if (!msg) return;
  if (!activeClienteId || resgateCents <= 0) {
    msg.classList.add('hidden');
    msg.textContent = '';
    return;
  }
  if (isOfflineCheckoutBlocked()) {
    msg.className = 'co5-status-msg co5-status-err';
    msg.textContent = 'Offline: não foi possível simular o resgate FIFO.';
    return;
  }
  const seq = ++simSeq;
  try {
    const res = await api(`/contas/cliente/${encodeURIComponent(activeClienteId)}/simular-resgate`, {
      method: 'POST',
      body: { valorCentavos: resgateCents, totalComandaCentavos: Math.max(0, lastOrderTotalCents) }
    });
    if (seq !== simSeq) return;
    const expUsed = Number(res.expiring_used_cents || 0);
    const freeUsed = Number(res.free_used_cents || 0);
    const short = Number(res.shortfall_cents || 0);
    const allocs = Array.isArray(res.allocations) ? res.allocations : [];
    const detail = allocs.length > 1
      ? ` (${allocs.map(a => centsToBRL(Number(a.amount_cents || 0))).join(' + ')})`
      : '';
    if (short > 0) {
      msg.className = 'co5-status-msg co5-status-warn';
      msg.textContent = `Saldo insuficiente no pedido de resgate: faltam ${centsToBRL(short)}.`;
    } else {
      msg.className = 'co5-status-msg co5-status-ok';
      msg.textContent = `FIFO: ${centsToBRL(expUsed)} expirando + ${centsToBRL(freeUsed)} livre${detail}.`;
    }
  } catch (err) {
    if (seq !== simSeq) return;
    msg.className = 'co5-status-msg co5-status-err';
    msg.textContent = err.message || 'Erro ao simular resgate FIFO.';
  }
}

export async function atualizarCarteiraCliente(clienteId) {
  const nextId = clienteId || null;
  if (nextId === activeClienteId && (accountSummary || !nextId)) return;
  activeClienteId = nextId;
  resgateCents = 0;
  accountSummary = null;
  if (!nextId) {
    renderWalletBox(null);
    atualizarPreviewDelta(lastOrderTotalCents);
    return;
  }
  if (isOfflineCheckoutBlocked()) {
    renderWalletBox(null, 'Sem conexão para consultar a carteira do cliente.');
    atualizarPreviewDelta(lastOrderTotalCents);
    return;
  }
  const seq = ++walletSeq;
  renderWalletBox(null);
  try {
    const data = await api(`/contas/cliente/${encodeURIComponent(nextId)}`);
    if (seq !== walletSeq || activeClienteId !== nextId) return;
    accountSummary = data;
    renderWalletBox(data);
    atualizarPreviewDelta(lastOrderTotalCents);
  } catch (err) {
    if (seq !== walletSeq || activeClienteId !== nextId) return;
    renderWalletBox(null, err.message || 'Não foi possível carregar a carteira.');
    atualizarPreviewDelta(lastOrderTotalCents);
  }
}

export function atualizarPreviewDelta(orderTotalCentavos = lastOrderTotalCents) {
  lastOrderTotalCents = Math.max(0, Number(orderTotalCentavos) || 0);
  const residualEl = el('coSaldoResidual');
  const previewEl = el('coDeltaPreview');
  const errEl = el('coDeltaErro');
  const detailsEl = el('coDeltaDetails');
  const recebidoEl = el('coValorRecebido');
  const receivedRaw = recebidoEl ? readCents(recebidoEl) : null;
  const resgate = Math.max(0, Number(resgateCents) || 0);

  if (!residualEl || !previewEl || !errEl) return;

  const residual = Math.max(0, lastOrderTotalCents - resgate);
  residualEl.textContent = centsToBRL(residual);

  if (resgate === 0 && receivedRaw === null) {
    previewEl.className = 'co5-pill co5-pill-neutral';
    previewEl.textContent = 'Pagamento exato (sem ajuste)';
    errEl.classList.add('hidden');
    errEl.textContent = '';
    creditLimitViolation = false;
    return;
  }

  const received = receivedRaw !== null ? receivedRaw : residual;
  const delta = received + resgate - lastOrderTotalCents;

  if (delta === 0) {
    previewEl.className = 'co5-pill co5-pill-ok';
    previewEl.textContent = `Quitado · carteira ${centsToBRL(resgate)} + caixa ${centsToBRL(received)}`;
    errEl.classList.add('hidden');
    errEl.textContent = '';
    creditLimitViolation = false;
  } else if (delta > 0) {
    previewEl.className = 'co5-pill co5-pill-ok';
    previewEl.textContent = `+${centsToBRL(delta)} vira crédito livre (não expira)`;
    errEl.classList.add('hidden');
    errEl.textContent = '';
    creditLimitViolation = false;
  } else {
    const fiado = -delta;
    const remLimit = accountSummary ? Number(accountSummary.remaining_credit_limit_cents || 0) : 0;
    previewEl.className = 'co5-pill co5-pill-warn';
    previewEl.textContent = `-${centsToBRL(fiado)} saldo devedor (100% unidade · comissão garantida)`;
    if (!activeClienteId) {
      creditLimitViolation = true;
      errEl.textContent = 'Selecione um cliente antes de lançar saldo devedor.';
      errEl.classList.remove('hidden');
      if (detailsEl) detailsEl.open = true;
    } else if (!accountSummary || fiado > remLimit) {
      creditLimitViolation = true;
      errEl.textContent = `Fiado de ${centsToBRL(fiado)} excede o limite disponível (${centsToBRL(remLimit)}).`;
      errEl.classList.remove('hidden');
      if (detailsEl) detailsEl.open = true;
    } else {
      creditLimitViolation = false;
      errEl.classList.add('hidden');
      errEl.textContent = '';
    }
  }
}

export function sincronizarGorjetasProfissionais() {
  const box = el('coGorjetaProfBox');
  if (!box) return;
  const ids = [];
  const seen = new Set();
  for (const item of state.comandaItens || []) {
    if (item?.profissionalId && !seen.has(item.profissionalId)) {
      seen.add(item.profissionalId);
      ids.push(item.profissionalId);
    }
  }
  const campoProf = state.fuzzyProfissional?.getValue();
  if (campoProf && !seen.has(campoProf)) {
    seen.add(campoProf);
    ids.push(campoProf);
  }
  if (ids.length < 2) {
    lastTipProfSignature = '';
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }

  box.classList.remove('hidden');
  const signature = ids.join('|');
  if (signature === lastTipProfSignature) return;
  lastTipProfSignature = signature;

  const profs = state.catalog?.profissionais || [];
  const rowsHtml = ids.map((id, idx) => {
    const person = profs.find(p => p.id === id);
    const display = escapeHtml(person?.nome || `Profissional ${idx + 1}`);
    const inputId = `coGorjetaProf_${idx}`;
    const val = tipPerProf.get(id) || 0;
    return `
      <div class="co5-tip-prof-row">
        <label for="${inputId}">${display}</label>
        <input id="${inputId}" class="input-light co5-tip-prof-input" data-tip-prof="${escapeHtml(id)}" ${maskAttrs('currency', val)} />
      </div>
    `;
  }).join('');

  box.innerHTML = `
    <div class="co5-tip-prof-head">
      <strong>Gorjeta separada por profissional</strong>
      <span class="co5-pill co5-pill-ok">Isenta de taxa do salão</span>
    </div>
    ${rowsHtml}
  `;

  box.querySelectorAll('.co5-tip-prof-input').forEach((inp) => {
    inp.addEventListener('input', () => {
      const pid = inp.dataset.tipProf;
      if (pid) tipPerProf.set(pid, Math.max(0, readCents(inp) || 0));
    });
  });
}

export function coletarDadosEcossistema(orderTotalCentavos = lastOrderTotalCents) {
  atualizarPreviewDelta(orderTotalCentavos);
  const resgate = Math.max(0, Number(resgateCents) || 0);
  const recebidoEl = el('coValorRecebido');
  const valorRecebidoCentavos = recebidoEl ? readCents(recebidoEl) : null;
  const gorjetas = [];
  for (const [profissionalId, valorCentavos] of tipPerProf.entries()) {
    if (profissionalId && valorCentavos > 0) gorjetas.push({ profissionalId, valorCentavos });
  }
  const active = Boolean(resgate > 0 || valorRecebidoCentavos !== null || gorjetas.length > 0 || activeClienteId);
  return {
    active,
    resgateCarteiraCentavos: resgate,
    valorRecebidoCentavos,
    gorjetas,
    creditLimitExceeded: creditLimitViolation,
    offline: isOfflineCheckoutBlocked()
  };
}

export function exibirResultadoEcossistema(ecoData, context = {}) {
  const resBox = el('coOnda05Result');
  const quickBox = el('coQuickRebook');
  const msgEl = el('coQuickRebookMsg');
  if (resBox) {
    if (!ecoData) {
      resBox.classList.add('hidden');
      resBox.innerHTML = '';
    } else {
      const redeemed = Number(ecoData.resgate?.redeemed_cents || 0);
      const deltaCents = Number(ecoData.delta?.balance_delta_cents || 0);
      const cbCents = Number(ecoData.cashback?.cashback_cents || 0);
      const expText = ecoData.cashback?.expires_at ? ` · vence ${formatBrDate(ecoData.cashback.expires_at)}` : '';
      const tipCount = Array.isArray(ecoData.gorjetas?.tips) ? ecoData.gorjetas.tips.length : 0;
      const tipSum = (ecoData.gorjetas?.tips || []).reduce((acc, t) => acc + Number(t.amount_cents || 0), 0);
      resBox.innerHTML = `
        <strong>Ecossistema Onda 05</strong>
        ${redeemed > 0 ? `<div class="row"><span>Resgate carteira FIFO</span><b>${escapeHtml(centsToBRL(redeemed))}</b></div>` : ''}
        ${ecoData.delta ? `<div class="row"><span>Ajuste em conta corrente</span><b>${escapeHtml((deltaCents >= 0 ? '+' : '-') + centsToBRL(Math.abs(deltaCents)))} (${escapeHtml(ecoData.delta.kind === 'fiado_debt' ? 'Fiado unidade' : ecoData.delta.kind === 'free_credit' ? 'Crédito livre' : 'Quitado')})</b></div>` : ''}
        ${cbCents > 0 ? `<div class="row"><span>Cashback gerado${escapeHtml(expText)}</span><b>${escapeHtml(centsToBRL(cbCents))}</b></div>` : ''}
        ${tipCount > 0 ? `<div class="row"><span>Gorjetas separadas (${escapeHtml(String(tipCount))}) · isenta salão</span><b>${escapeHtml(centsToBRL(tipSum))}</b></div>` : ''}
      `;
      resBox.classList.remove('hidden');
    }
  }
  if (quickBox) {
    const canRebook = Boolean(context.clienteId && context.servicoId && context.profissionalId);
    quickRebookCtx = canRebook ? { ...context } : null;
    quickBox.classList.toggle('hidden', !canRebook);
    if (msgEl) msgEl.textContent = '';
  }
}

export function resetarEcossistemaCheckout() {
  activeClienteId = null;
  accountSummary = null;
  resgateCents = 0;
  creditLimitViolation = false;
  lastTipProfSignature = '';
  tipPerProf.clear();
  const recEl = el('coValorRecebido');
  if (recEl) resetMasked(recEl);
  const detEl = el('coDeltaDetails');
  if (detEl) detEl.open = false;
  renderWalletBox(null);
  sincronizarGorjetasProfissionais();
  atualizarPreviewDelta(0);
  exibirResultadoEcossistema(null, {});
}

// O que o rascunho guarda deste bloco. O resgate da carteira só é sinalizado: o saldo pode ter mudado,
// e quem fecha precisa pedir de novo.
export function lerExtrasDoRascunho() {
  const gorjetas = [...tipPerProf].filter(([id, valor]) => id && valor > 0);
  return { valorRecebidoCentavos: el('coValorRecebido') ? readCents(el('coValorRecebido')) : null, gorjetas, tinhaResgate: resgateCents > 0 };
}

export function restaurarExtrasDoRascunho({ valorRecebidoCentavos = null, gorjetas = [] } = {}) {
  tipPerProf.clear();
  for (const [id, valor] of gorjetas) tipPerProf.set(id, valor);
  lastTipProfSignature = '';
  if (valorRecebidoCentavos !== null) {
    setMasked(el('coValorRecebido'), valorRecebidoCentavos, 'cents');
    if (el('coDeltaDetails')) el('coDeltaDetails').open = true;
  }
  sincronizarGorjetasProfissionais();
}

async function agendarManutencaoRapida(dias) {
  const ctx = quickRebookCtx;
  const msgEl = el('coQuickRebookMsg');
  if (!ctx || !ctx.clienteId || !ctx.servicoId || !ctx.profissionalId) return;
  const btn15 = el('btnReagendar15d');
  const btn21 = el('btnReagendar21d');
  if (btn15) btn15.disabled = true;
  if (btn21) btn21.disabled = true;
  if (msgEl) msgEl.textContent = `Agendando retorno para +${dias} dias…`;

  const targetDate = addDays(todayStr(), dias);
  const horarios = ['10:00', '11:00', '12:00', '09:00'];
  try {
    let agendamentoCriado = null;
    let lastErr = null;
    for (const horario of horarios) {
      try {
        agendamentoCriado = await api('/agenda', {
          method: 'POST',
          body: {
            clienteId: ctx.clienteId,
            servicoId: ctx.servicoId,
            profissionalId: ctx.profissionalId,
            data: targetDate,
            horario,
            permitirConflito: false
          }
        });
        break;
      } catch (err) {
        lastErr = err;
        if (err.status !== 409) throw err;
      }
    }
    if (!agendamentoCriado) throw lastErr || new Error('Sem horário livre na data sugerida.');
    const hora = String(agendamentoCriado.horario || '10:00').slice(0, 5);
    if (msgEl) msgEl.textContent = `Manutenção (+${dias}d) marcada para ${formatBrDate(targetDate)} às ${hora}.`;
    showBanner(`Retorno +${dias}d agendado.`, 'ok');
    stateBus.dispatchEvent(new Event('agenda:recarregar'));
  } catch (err) {
    if (msgEl) msgEl.textContent = err.message || 'Não foi possível agendar retorno.';
    showBanner(err.message || 'Erro no reagendamento rápido.', 'error');
  } finally {
    if (btn15) btn15.disabled = false;
    if (btn21) btn21.disabled = false;
  }
}

// ---------- M16: Conta Corrente do Colaborador (aba Ganhos / Meu mês) ----------
export function canManageCollaborator(targetProfId) {
  if (!sessionPode('comissoes:pagar')) return false;
  const s = state.session;
  if (!s || s.principal !== 'user' || s.role === 'admin') return true;
  if (s.profissional_id && s.profissional_id === targetProfId) return sessionPode('financeiro:proprio');
  return true;
}

function chaveSessaoGanhos() {
  const s = state.session;
  return JSON.stringify([s?.user_id, s?.empresa_id, s?.empresaId, s?.unit_id, s?.unidade_id]);
}

function drawerAtivo(ctx) {
  return gainsDrawer === ctx && ctx.sessao === state.session && ctx.escopo === chaveSessaoGanhos() &&
    el('mgDrawer')?.open && state.activeTab === 'metas' && (el('ganhosMes')?.value || null) === ctx.mes;
}

function limparDrawerGanhos() {
  gainsDrawer = null;
  gainsSeq++;
}

function valorVale() {
  return { valorCentavos: readCents(el('o5ValeValor')), parcelas: Number(el('o5ValeParcelas')?.value || 1) };
}

function mesmaIntencaoVale(anterior, atual) {
  return anterior?.valorCentavos === atual.valorCentavos && anterior.parcelas === atual.parcelas;
}

function rejeicaoDefinitiva(err) {
  return err.status >= 400 && err.status < 500 && ![408, 425, 429].includes(err.status);
}

async function enviarNoDrawer(ctx, { form, tipo, path, body, enviando, sucesso, falha, validar = null }) {
  if (!drawerAtivo(ctx) || ctx.enviando || !form.isConnected) return;
  ctx.enviando = true;
  const inputs = [...form.querySelectorAll('input, button')];
  inputs.forEach(input => { input.disabled = true; });
  const msg = el(`o5${tipo}Msg`);
  msg.className = 'co5-status-msg co5-status-neutral';
  msg.textContent = enviando;
  try {
    const res = await api(path, { method: 'POST', body, retryOnAuth: false });
    if (!drawerAtivo(ctx)) return;
    validar?.(res);
    if (tipo === 'Vale') ctx.vale = null;
    await carregarContaColaborador(ctx, { aposEscrita: true });
    if (!drawerAtivo(ctx)) return;
    stateBus.dispatchEvent(new Event('ganhos:conta-atualizada'));
    const atual = el(`o5${tipo}Msg`);
    if (atual) {
      atual.className = 'co5-status-msg co5-status-ok';
      atual.textContent = sucesso(res);
    }
    const detalhe = el(`o5${tipo}Disclosure`);
    if (detalhe) detalhe.open = true;
  } catch (err) {
    if (!drawerAtivo(ctx)) return;
    if (tipo === 'Vale' && rejeicaoDefinitiva(err)) ctx.vale = null;
    msg.className = 'co5-status-msg co5-status-err';
    msg.textContent = err.message || falha;
  } finally {
    if (drawerAtivo(ctx)) {
      ctx.enviando = false;
      if (form.isConnected) inputs.forEach(input => { input.disabled = false; });
    }
  }
}

function renderGanhosOnda05(data, ctx) {
  const { mes } = ctx;
  const box = el('ganhosContaOnda05');
  if (!box) return;
  const acc = data.account || {};
  const totals = data.totals_cents || {};
  const canManage = canManageCollaborator(acc.professional_id);
  const podeFechar = canManage && data.pagamentos_liberados === true;
  el('mgLote')?.classList.toggle('hidden', !podeFechar);
  const { inicio, fim } = monthBounds(mes);
  const maxPct = Number(acc.max_advance_pct ?? 80);

  const advancesHtml = (data.advances || []).slice(0, 5).map(a =>
    `<li><span>${escapeHtml(formatBrDate(a.created_at))} · ${escapeHtml(String(a.installments_paid || 0))}/${escapeHtml(String(a.installments_total || 1))} parc. (${escapeHtml(a.status || '')})</span><b>Rest. ${escapeHtml(moedaM16(a.remaining_amount_cents || 0))}</b></li>`
  ).join('');

  const batchesHtml = (data.batches || []).slice(0, 5).map(b =>
    `<li><span>${escapeHtml(formatBrDate(b.period_start))}–${escapeHtml(formatBrDate(b.period_end))} · ${escapeHtml(b.nfse_reference || b.status || 'rascunho')}</span><b>Líq. ${escapeHtml(moedaM16(b.net_payout_cents || 0))}</b></li>`
  ).join('');

  const tipos = {partner_quota:'Comissão (Salão-Parceiro)',tip_exempt:'Gorjeta isenta',advance_offset:'Vale / desconto',bonus:'Bônus',indemnity_no_show:'Indenização no-show'};
  const extratoHtml = (data.entries || []).map(e => `<li data-m16-lancamento="${escapeHtml(String(e.id))}"><span>${escapeHtml(formatBrDate(e.created_at))} · ${escapeHtml(tipos[e.tax_classification] || 'Ajuste / repasse')}</span><b>${escapeHtml(moedaM16(e.net_cents))}</b></li>`).join('');
  box.classList.remove('hidden');
  box.innerHTML = `
    <div class="co5-wallet-top">
      <h3>Conta corrente do colaborador</h3>
      <span class="co5-pill co5-pill-neutral">${escapeHtml(acc.tax_regime === 'salao_parceiro_cnpj' ? 'Salão-Parceiro · CNPJ' : (acc.tax_regime || 'Regime não informado'))}</span>
    </div>
    <div class="co5-kpi-grid">
      <div class="co5-kpi-card">
        <span class="co5-kpi-label">Saldo disponível</span>
        <strong class="co5-kpi-val" id="o5ProfDisponivel">${escapeHtml(moedaM16(acc.available_balance_cents || 0))}</strong>
      </div>
      <div class="co5-kpi-card">
        <span class="co5-kpi-label">Vales em aberto</span>
        <strong class="co5-kpi-val" id="o5ProfValesAbertos">${escapeHtml(moedaM16(acc.open_vales_balance_cents || 0))}</strong>
      </div>
      <div class="co5-kpi-card">
        <span class="co5-kpi-label">Limite vale (${escapeHtml(String(maxPct))}%)</span>
        <strong class="co5-kpi-val" id="o5ProfLimiteVale">${escapeHtml(moedaM16(data.remaining_advance_allowance_cents || 0))}</strong>
      </div>
      <div class="co5-kpi-card">
        <span class="co5-kpi-label">Garantia mínima/mês</span>
        <strong class="co5-kpi-val">${escapeHtml(moedaM16(acc.min_guarantee_monthly_cents || 0))}</strong>
      </div>
    </div>
    <ul class="co5-list" aria-label="Composição tributária no período">
      <li><span>Comissão pura (Lei Salão-Parceiro)</span><b>${escapeHtml(moedaM16(totals.partner_quota || 0))}</b></li>
      <li><span>Bônus e complemento garantia</span><b>${escapeHtml(moedaM16(totals.bonus || 0))}</b></li>
      <li><span>Gorjetas isentas (fora da receita do salão)</span><b>${escapeHtml(moedaM16(totals.tip_exempt || 0))}</b></li>
      <li><span>Indenização no-show</span><b>${escapeHtml(moedaM16(totals.indemnity_no_show || 0))}</b></li>
    </ul>
    <p class="co5-note">Vales / descontos no período: <b>${escapeHtml(moedaM16(totals.advance_offset || 0))}</b></p>
    <details class="co5-disclosure"><summary>Extrato do período · até 25 lançamentos mais recentes</summary><ul class="co5-list">${extratoHtml || '<li>Nenhum lançamento neste período.</li>'}</ul></details>
    ${canManage ? `
      <details class="co5-disclosure" id="o5ValeDisclosure">
        <summary>Solicitar vale (limite ${escapeHtml(String(maxPct))}%)</summary>
        <form id="o5ValeForm">
          <div class="field">
            <label for="o5ValeValor">Valor do vale (R$)</label>
            <input id="o5ValeValor" class="input-light" ${maskAttrs('currency', 0)} />
          </div>
          <div class="field">
            <label for="o5ValeParcelas">Parcelas para desconto em lote</label>
            <input id="o5ValeParcelas" type="number" min="1" max="12" step="1" value="1" class="input-light" />
            <p class="co5-note">O lote pode antecipar parcelas para respeitar o saldo disponível.</p>
          </div>
          <button type="submit" id="btnO5LancarVale" class="btn btn-secondary">Confirmar vale</button>
          <p id="o5ValeMsg" class="co5-status-msg hidden" role="status"></p>
        </form>
      </details>
    ` : ''}
    ${podeFechar ? `
      <details class="co5-disclosure" id="o5LoteDisclosure">
        <summary>Gerar lote de fechamento e NFSe</summary>
        <form id="o5LoteForm">
          <div class="field">
            <label for="o5LoteInicio">Início do período</label>
            <input id="o5LoteInicio" type="date" value="${escapeHtml(inicio)}" class="input-light" required />
          </div>
          <div class="field">
            <label for="o5LoteFim">Fim do período</label>
            <input id="o5LoteFim" type="date" value="${escapeHtml(fim)}" class="input-light" required />
          </div>
          <div class="field">
            <label for="o5LoteNfse">Referência NFSe</label>
            <input id="o5LoteNfse" type="text" maxlength="120" placeholder="Ex.: NFSE-2026-001" class="input-light" />
          </div>
          <button type="submit" id="btnO5GerarLote" class="btn btn-primary">Fechar lote do período</button>
          <p id="o5LoteMsg" class="co5-status-msg hidden" role="status"></p>
        </form>
      </details>
    ` : ''}
    ${advancesHtml ? `<details class="co5-disclosure"><summary>Vales recentes (${escapeHtml(String((data.advances || []).length))})</summary><ul class="co5-list">${advancesHtml}</ul></details>` : ''}
    ${batchesHtml ? `<details class="co5-disclosure"><summary>Lotes fechados (${escapeHtml(String((data.batches || []).length))}) · pagamento em "Pagar a equipe"</summary><ul class="co5-list">${batchesHtml}</ul></details>` : ''}
  `;

  const valeForm = el('o5ValeForm');
  if (valeForm && ctx.vale) {
    setMasked(el('o5ValeValor'), ctx.vale.valorCentavos, 'cents');
    el('o5ValeParcelas').value = String(ctx.vale.parcelas);
    el('o5ValeDisclosure').open = true;
  }
  valeForm?.addEventListener('input', () => {
    if (drawerAtivo(ctx) && !mesmaIntencaoVale(ctx.vale, valorVale())) ctx.vale = null;
  });
  valeForm?.addEventListener('submit', ev => {
    ev.preventDefault();
    const form = ev.currentTarget;
    if (!drawerAtivo(ctx) || ctx.enviando || !form.isConnected || !canManageCollaborator(acc.professional_id)) return;
    const intencao = valorVale();
    if (!Number.isSafeInteger(intencao.valorCentavos) || intencao.valorCentavos <= 0) {
      const msg = el('o5ValeMsg');
      msg.className = 'co5-status-msg co5-status-err';
      msg.textContent = 'Informe um valor de vale maior que zero.';
      return;
    }
    if (!mesmaIntencaoVale(ctx.vale, intencao)) {
      ctx.vale = { ...intencao, idempotencyKey: genIdempotencyKey() };
    }
    enviarNoDrawer(ctx, {
      form, tipo: 'Vale', path: `/contas/colaborador/${encodeURIComponent(acc.professional_id)}/vales`,
      body: ctx.vale, enviando: 'Registrando vale…', falha: 'Erro ao lançar vale.',
      validar: res => {
        if (!res?.advance?.id) throw new Error('Não foi possível confirmar o vale. Tente novamente.');
      },
      sucesso: () => `Vale de ${centsToBRL(intencao.valorCentavos)} registrado em ${intencao.parcelas}x.`
    });
  });

  el('o5LoteForm')?.addEventListener('submit', ev => {
    ev.preventDefault();
    if (!podeFechar || !canManageCollaborator(acc.professional_id)) return;
    enviarNoDrawer(ctx, {
      form: ev.currentTarget, tipo: 'Lote', path: `/contas/colaborador/${encodeURIComponent(acc.professional_id)}/fechamentos`,
      body: {
        periodoInicio: el('o5LoteInicio')?.value, periodoFim: el('o5LoteFim')?.value,
        nfseReferencia: el('o5LoteNfse')?.value?.trim() || null, idempotencyKey: genIdempotencyKey()
      },
      enviando: 'Calculando lote e garantia mínima…', falha: 'Erro ao gerar lote.',
      sucesso: res => {
        const b = res?.batch || {};
        return `Lote ${b.status || 'ok'} · Líquido ${moedaM16(b.net_payout_cents || 0)} · Comp. garantia ${moedaM16(b.min_guarantee_topup_cents || 0)}.`;
      }
    });
  });
}

async function carregarContaColaborador(ctx, { aposEscrita = false } = {}) {
  if (!drawerAtivo(ctx) || (ctx.enviando && !aposEscrita)) return;
  const { profId, mes } = ctx;
  const seq = ++gainsSeq;
  const box = el('ganhosContaOnda05');
  if (!box) return;
  const canChoose = sessionPode('ganhos:ver', true);
  el('mgLote')?.classList.add('hidden');
  if (!sessionPode('ganhos:ver') || (canChoose && !profId)) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }
  const atual = () => seq === gainsSeq && drawerAtivo(ctx) && (!ctx.enviando || aposEscrita);
  const { inicio, fim } = monthBounds(mes);
  const pathTarget = canChoose ? encodeURIComponent(profId) : 'eu';
  try {
    const data = await api(`/contas/colaborador/${pathTarget}?inicio=${encodeURIComponent(inicio)}&fim=${encodeURIComponent(fim)}`);
    if (atual()) renderGanhosOnda05(data, ctx);
  } catch (err) {
    if (!atual()) return;
    box.classList.remove('hidden');
    box.innerHTML = `<p class="co5-status-msg co5-status-err">${escapeHtml(err.message || 'Erro ao carregar conta corrente.')}</p>`;
  }
}

export function initContasOnda05() {
  syncOfflineBanner();
  window.addEventListener('online', syncOfflineBanner);
  window.addEventListener('offline', syncOfflineBanner);

  el('coValorRecebido')?.addEventListener('input', () => {
    atualizarPreviewDelta(lastOrderTotalCents);
  });

  el('btnReagendar15d')?.addEventListener('click', () => agendarManutencaoRapida(15));
  el('btnReagendar21d')?.addEventListener('click', () => agendarManutencaoRapida(21));

  onAuthContextChanged(limparDrawerGanhos);
  el('mgDrawer')?.addEventListener('close', () => {
    if (!el('mgDrawer')?.open) limparDrawerGanhos();
  });
  stateBus.addEventListener('ganhos:profissional-carregado', (ev) => {
    const { profissionalId: profId = null, mes = null, novoDrawer = false } = ev.detail || {};
    const escopo = chaveSessaoGanhos();
    if (novoDrawer || gainsDrawer?.profId !== profId || gainsDrawer?.mes !== mes ||
        gainsDrawer?.sessao !== state.session || gainsDrawer?.escopo !== escopo) {
      // A identidade deste objeto distingue inclusive abrir, fechar e reabrir o mesmo profissional.
      gainsDrawer = { profId, mes, sessao: state.session, escopo, vale: null, enviando: false };
    }
    carregarContaColaborador(gainsDrawer);
  });

  stateBus.addEventListener('checkout:draft-open', () => {
    syncOfflineBanner();
    atualizarCarteiraCliente(state.fuzzyCliente?.getValue() || null);
    sincronizarGorjetasProfissionais();
  });
}
