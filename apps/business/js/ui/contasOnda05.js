// Onda 05 (M11 · M14 · M15 · M16) — Controlador modular de UI para Contas Correntes,
// crédito, fiado e troco da comanda (D-146), e Ganhos M16.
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
let recebidoBase = null; // total para o qual o valor recebido foi informado
let recebidoConfirmado = null; // com a janela aberta, o que valia antes: digitar não é confirmar
let recebidoAConfirmar = false; // havia valor recebido e a comanda mudou: ninguém disse ainda quanto entrou
let recebidoAntes = null; // o valor que estava informado, para a pessoa dizer o que houve com ele
let carteiraErro = '';
let lastOrderTotalCents = 0;
let creditLimitViolation = false;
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
  manual_credit_deposit: 'Crédito avulso', debt_settled_manual: 'Quitação de fiado',
  estorno_resgate: 'Crédito devolvido', estorno_fiado: 'Fiado cancelado', estorno_fiado_pago: 'Fiado pago virou crédito',
  estorno_cashback: 'Cashback cancelado', estorno_cashback_gasto: 'Cashback usado, descontado' };
const NA_COMANDA = { debit: 'Usado na comanda', checkout_fiado: 'Ficou fiado na comanda' }; // lançados sem motivo escrito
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
    const porQue = e.reason || (e.order_id && NA_COMANDA[e.tx_type]);
    const motivo = porQue ? '<small class="fconta-motivo">' + escapeHtml(porQue) + '</small>' : '';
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
      <p class="fconta-nota">Usar crédito, guardar troco e deixar fiado são feitos na Comanda.</p>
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

// Crédito que ainda dá para usar no lugar do fiado digitado (D-153). O servidor confere de novo.
let creditoNoLugarDoFiado = 0;
export const creditoAntesDoFiado = () => creditoNoLugarDoFiado;
export const podeLancarCarteira = () => sessionPode('comanda:carteira');

// Crédito usado ou valor recebido mudou: o resumo simulado não vale mais (checkout.js escuta).
function mudouCarteira() {
  atualizarPreviewDelta(lastOrderTotalCents);
  stateBus.dispatchEvent(new Event('comanda:carteira'));
}

// O que está na tela, em centavos (null no recebido = valor exato). Entra na chave do rascunho.
export function carteiraDigitada() {
  const campo = podeLancarCarteira() ? el('coValorRecebido') : null;
  return { resgate: podeLancarCarteira() ? resgateCents : 0, recebido: campo ? readCents(campo) : null, aConfirmar: recebidoAConfirmar };
}

// A conta do cliente em uma linha, para a barra da comanda. null: nada a mostrar ainda.
export function resumoDaConta() {
  if (!activeClienteId) return null;
  if (carteiraErro) return { erro: true };
  if (!accountSummary) return null;
  const { totalAvail, debt } = valoresCarteira(accountSummary);
  return { saldo: totalAvail, divida: debt, usado: resgateCents, podeUsar: podeLancarCarteira() };
}

// Crédito usado, de fora da janela da conta: null usa o máximo.
export function usarCredito(centavos) {
  if (centavos === null) { el('btnCoUsarSaldo')?.click(); return; }
  const campo = el('coCarteiraUsar');
  if (!campo) return;
  setMasked(campo, centavos, 'cents');
  campo.dispatchEvent(new Event('input', { bubbles: true }));
}

export function consultarContaDeNovo() {
  const id = activeClienteId;
  activeClienteId = null;
  return atualizarCarteiraCliente(id);
}

// O servidor recusou pelo saldo ou pelo limite: o que a tela sabia da conta já não vale. Relê, sem crédito usado.
const RECUSAS_DA_CONTA = ['CREDITO_DISPONIVEL', 'INSUFFICIENT_WALLET_BALANCE', 'CREDIT_LIMIT_EXCEEDED'];
export function relerContaRecusada(err) {
  if (RECUSAS_DA_CONTA.includes(err?.code) && activeClienteId) consultarContaDeNovo();
}

// Valor recebido: null volta a valer o total da comanda.
export function definirRecebido(centavos) {
  setMasked(el('coValorRecebido'), centavos, 'cents');
  mudouCarteira();
}

export const baseDoRecebido = () => recebidoBase;
export const valorDeAntes = () => recebidoAntes;
// O que alguém disse que entrou. Sem a permissão, só o total daquele momento.
export const valorInformado = () => carteiraDigitada().recebido ?? (podeLancarCarteira() ? null : recebidoBase);
export const anotarBaseDoRecebido = centavos => { recebidoBase = centavos; };

// Janela aberta: o rascunho guarda o que já estava confirmado até alguém confirmar de novo.
export function editarRecebido() {
  recebidoConfirmado = { recebido: carteiraDigitada().recebido, base: recebidoBase };
  return recebidoConfirmado;
}
export function desistirDoRecebido() {
  if (!recebidoConfirmado) return;
  const { recebido, base } = recebidoConfirmado;
  recebidoConfirmado = null;
  recebidoBase = base;
  if (carteiraDigitada().recebido !== recebido) definirRecebido(recebido);
}

// Alguém disse quanto entrou para este total. null: entrou o total.
export function confirmarRecebido(centavos, base) {
  recebidoAConfirmar = false;
  recebidoAntes = null;
  recebidoConfirmado = null;
  // Sem a permissão não há diferença a lançar, mas o total que entrou também vale só para este total.
  recebidoBase = centavos === null && podeLancarCarteira() ? null : base;
  definirRecebido(centavos);
}

// O valor era para outro total: sai, e a comanda não fecha até alguém informar de novo.
export function perguntarRecebido() {
  recebidoAntes = valorInformado() ?? recebidoAntes;
  recebidoAConfirmar = true;
  recebidoBase = null;
  definirRecebido(null);
}

// Mostra o total no campo sem informar valor nenhum: só vira valor recebido se alguém digitar.
export function sugerirRecebido(centavos) {
  const campo = el('coValorRecebido');
  setMasked(campo, centavos, 'cents');
  delete campo.dataset.maskTouched;
}

// Como o total se divide: dinheiro que paga a comanda, crédito usado, fiado e troco guardado (D-146).
export function dividirComCarteira(totalCentavos) {
  const total = Math.max(0, Number(totalCentavos) || 0);
  const { resgate, recebido } = carteiraDigitada();
  const residual = Math.max(0, total - resgate);
  const entrou = recebido === null ? residual : recebido;
  const pago = Math.min(entrou, residual);
  return { resgateCentavos: resgate, fiadoCentavos: residual - pago, trocoCentavos: entrou - pago, dinheiroCentavos: pago };
}

function renderWalletBox(summary, erroMsg = '') {
  const box = el('coCarteiraBox');
  if (!box) return;
  carteiraErro = erroMsg;
  queueMicrotask(() => stateBus.dispatchEvent(new Event('comanda:tela')));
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
      <strong>Saldo e fiado</strong>
      <div class="co5-wallet-nums">
        <span class="co5-pill ${totalAvail > 0 ? 'co5-pill-ok' : 'co5-pill-neutral'}">Disponível: ${escapeHtml(centsToBRL(totalAvail))}</span>
        ${expiring > 0 ? `<span class="co5-pill co5-pill-warn">Com validade: ${escapeHtml(centsToBRL(expiring))}</span>` : ''}
        ${freeCredit > 0 ? `<span class="co5-pill co5-pill-neutral">Sem validade: ${escapeHtml(centsToBRL(freeCredit))}</span>` : ''}
        <span class="co5-pill ${debt > 0 ? 'co5-pill-warn' : 'co5-pill-neutral'}">Fiado: ${escapeHtml(centsToBRL(debt))} · Limite rest.: ${escapeHtml(centsToBRL(remLimit))}</span>
      </div>
    </div>
    ${podeLancarCarteira() ? `<div class="co5-wallet-redeem">
      <label for="coCarteiraUsar">Usar do saldo</label>
      <input id="coCarteiraUsar" class="input-light" ${maskAttrs('currency', resgateCents)} />
      <button type="button" id="btnCoUsarSaldo" class="co5-btn-sm">Usar máximo</button>
    </div>` : ''}
    <p id="coFifoSimulacaoMsg" class="co5-status-msg hidden" role="status"></p>
    <details class="co5-disclosure">
      <summary>Extrato (${escapeHtml(String(entries.length))})</summary>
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
    mudouCarteira();
  });

  el('coCarteiraUsar')?.addEventListener('input', () => {
    resgateCents = Math.max(0, readCents(el('coCarteiraUsar')) || 0);
    simularResgateFifo();
    mudouCarteira();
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

// O teto vem do servidor, que decide de novo no fechamento (D-147).
const trocoAcimaDoTeto = troco => Boolean(accountSummary?.troco_max_cents) && troco > Number(accountSummary.troco_max_cents);

export function atualizarPreviewDelta(orderTotalCentavos = lastOrderTotalCents) {
  lastOrderTotalCents = Math.max(0, Number(orderTotalCentavos) || 0);
  const residualEl = el('coSaldoResidual');
  const previewEl = el('coDeltaPreview');
  const errEl = el('coDeltaErro');
  const detailsEl = el('coDeltaDetails');
  const recebidoEl = el('coValorRecebido');
  const receivedRaw = recebidoEl ? readCents(recebidoEl) : null;
  const resgate = Math.max(0, Number(resgateCents) || 0);
  detailsEl?.classList.toggle('hidden', !podeLancarCarteira());
  creditoNoLugarDoFiado = 0;

  if (!residualEl || !previewEl || !errEl) return;

  const residual = Math.max(0, lastOrderTotalCents - resgate);
  residualEl.textContent = centsToBRL(residual);

  if (resgate === 0 && receivedRaw === null) {
    previewEl.className = 'co5-pill co5-pill-neutral';
    previewEl.textContent = 'Igual ao total: sem fiado nem crédito.';
    errEl.classList.add('hidden');
    errEl.textContent = '';
    creditLimitViolation = false;
    return;
  }

  const received = receivedRaw !== null ? receivedRaw : residual;
  const delta = received + resgate - lastOrderTotalCents;

  if (delta === 0) {
    previewEl.className = 'co5-pill co5-pill-ok';
    previewEl.textContent = resgate ? `Igual ao total: crédito ${centsToBRL(resgate)} e recebido ${centsToBRL(received)}` : 'Igual ao total: sem fiado nem crédito.';
    errEl.classList.add('hidden');
    errEl.textContent = '';
    creditLimitViolation = false;
  } else if (delta > 0 && trocoAcimaDoTeto(delta)) {
    previewEl.className = 'co5-pill co5-pill-warn';
    previewEl.textContent = `Sobram ${centsToBRL(delta)}`;
    errEl.textContent = `Dá para guardar até ${centsToBRL(accountSummary.troco_max_cents)} de troco por comanda. Confira o valor recebido.`;
    errEl.classList.remove('hidden');
    creditLimitViolation = false;
  } else if (delta > 0) {
    previewEl.className = 'co5-pill co5-pill-ok';
    previewEl.textContent = `Sobram ${centsToBRL(delta)}: vira crédito do cliente`;
    errEl.classList.add('hidden');
    errEl.textContent = '';
    creditLimitViolation = false;
  } else {
    const sobra = accountSummary ? Math.max(0, valoresCarteira(accountSummary).totalAvail - resgate) : 0;
    const doCredito = Math.min(-delta, sobra);
    const fiado = -delta - doCredito;
    const remLimit = accountSummary ? Number(accountSummary.remaining_credit_limit_cents || 0) : 0;
    previewEl.className = 'co5-pill co5-pill-warn';
    previewEl.textContent = doCredito ? `Faltam ${centsToBRL(-delta)}: use antes ${centsToBRL(doCredito)} do crédito do cliente` : `Faltam ${centsToBRL(fiado)}: vira fiado do cliente`;
    if (!activeClienteId) {
      creditLimitViolation = true;
      errEl.textContent = 'Selecione um cliente antes de lançar saldo devedor.';
      errEl.classList.remove('hidden');
    } else if (!accountSummary || fiado > remLimit) {
      creditLimitViolation = true;
      previewEl.textContent = `Faltam ${centsToBRL(-delta)}`;
      errEl.textContent = !accountSummary ? 'Ainda não deu para ver o limite de fiado deste cliente.'
        : !Number(accountSummary.credit_limit_cents) ? 'Este cliente não tem limite de fiado. Informe o valor completo.'
        : remLimit <= 0 ? 'O limite de fiado deste cliente já foi usado. Informe o valor completo.'
        : `Fiado de ${centsToBRL(fiado)} excede o limite disponível (${centsToBRL(remLimit)}).`;
      errEl.classList.remove('hidden');
    } else {
      creditoNoLugarDoFiado = doCredito;
      creditLimitViolation = false;
      errEl.classList.add('hidden');
      errEl.textContent = '';
    }
  }
}

// Pedido de carteira para o fechamento: null quando a comanda não usa crédito, fiado nem troco.
export function carteiraDoFechamento(totalCentavos, trocoFormaCode) {
  atualizarPreviewDelta(totalCentavos);
  const { resgateCentavos, fiadoCentavos, trocoCentavos } = dividirComCarteira(totalCentavos);
  if (!resgateCentavos && !fiadoCentavos && !trocoCentavos) return null;
  if (!activeClienteId) throw new Error('Selecione um cliente para usar carteira ou registrar crédito/fiado.');
  if (resgateCentavos > totalCentavos) throw new Error('O crédito usado passa do valor da comanda.');
  if (creditLimitViolation) throw new Error('Saldo devedor excede o limite de crédito configurado para este cliente.');
  if (creditoNoLugarDoFiado) throw new Error(`Use antes ${centsToBRL(creditoNoLugarDoFiado)} do crédito do cliente. Só o que faltar pode ficar fiado.`);
  if (trocoAcimaDoTeto(trocoCentavos)) throw new Error(`O troco guardado passa de ${centsToBRL(accountSummary.troco_max_cents)}. Confira o valor recebido.`);
  if (trocoCentavos && !trocoFormaCode) throw new Error('Selecione a forma de pagamento em que o troco entrou.');
  return { resgateCentavos, fiadoCentavos, trocoCentavos, trocoFormaCode: trocoCentavos ? trocoFormaCode : null };
}

export function exibirResultadoEcossistema(ecoData, context = {}) {
  const resBox = el('coOnda05Result');
  if (resBox) {
    const { carteira } = context;
    if (!ecoData && !carteira) {
      resBox.classList.add('hidden');
      resBox.innerHTML = '';
    } else {
      const linha = (rotulo, valor) => (valor > 0 ? `<div class="row"><span>${escapeHtml(rotulo)}</span><b>${escapeHtml(centsToBRL(valor))}</b></div>` : '');
      const cbCents = Number(ecoData?.cashback?.cashback_cents || 0);
      const expText = ecoData?.cashback?.expires_at ? ` · vence ${formatBrDate(ecoData.cashback.expires_at)}` : '';
      resBox.innerHTML = `
        <strong>Conta do cliente</strong>
        ${linha('Crédito usado', carteira?.resgateCentavos)}
        ${linha('Ficou fiado', carteira?.fiadoCentavos)}
        ${linha('Troco guardado como crédito', carteira?.trocoCentavos)}
        ${linha('Cashback gerado' + expText, cbCents)}
      `;
      resBox.classList.toggle('hidden', !carteira && !cbCents);
    }
  }
}

export function resetarEcossistemaCheckout({ perguntarRecebido: perguntar = false } = {}) {
  const informado = valorInformado();
  recebidoConfirmado = null;
  recebidoAConfirmar = perguntar && (recebidoAConfirmar || informado !== null);
  recebidoAntes = perguntar ? informado ?? recebidoAntes : null;
  recebidoBase = null;
  activeClienteId = null;
  accountSummary = null;
  resgateCents = 0;
  creditLimitViolation = false;
  const recEl = el('coValorRecebido');
  if (recEl) resetMasked(recEl);
  renderWalletBox(null);
  atualizarPreviewDelta(0);
  exibirResultadoEcossistema(null, {});
}

// O que o rascunho guarda deste bloco. O resgate da carteira só é sinalizado: o saldo pode ter mudado.
export function lerExtrasDoRascunho() {
  const { recebido, base } = recebidoConfirmado || { recebido: el('coValorRecebido') ? readCents(el('coValorRecebido')) : null, base: recebidoBase };
  return { valorRecebidoCentavos: recebido, tinhaResgate: resgateCents > 0, recebidoBaseCentavos: base, recebidoAConfirmar, recebidoAntesCentavos: recebidoAntes };
}

export function restaurarExtrasDoRascunho({ valorRecebidoCentavos = null, recebidoBaseCentavos = null, recebidoAConfirmar: aConfirmar = false, recebidoAntesCentavos = null } = {}) {
  recebidoAConfirmar = aConfirmar;
  recebidoAntes = recebidoAntesCentavos;
  recebidoBase = recebidoBaseCentavos;
  if (Number.isFinite(valorRecebidoCentavos) && !podeLancarCarteira()) {
    // Perdeu a permissão com a comanda em andamento: o valor não vale mais, mas também não vira o total em silêncio.
    recebidoAConfirmar = true;
    recebidoAntes = valorRecebidoCentavos;
  } else if (Number.isFinite(valorRecebidoCentavos)) {
    setMasked(el('coValorRecebido'), valorRecebidoCentavos, 'cents');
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

const MOTIVOS_ESTORNO = {
  erro_lancamento: 'Erro de lançamento', duplicidade: 'Cobrança em duplicidade', desistencia_cliente: 'Desistência do cliente',
  insatisfacao: 'Insatisfação com o atendimento', outro: 'Outro'
};

const GRUPOS_EXTRATO = {
  comissoes: 'Comissões', gorjetas: 'Gorjetas', estornos: 'Estornos', vales: 'Vales', pagamentos: 'Pagamentos', outros: 'Outros'
};

// Dia sem ano; o ano só aparece quando não é o mesmo da data de referência.
function diaCurto(iso, base) {
  const [ano, mes, dia] = String(iso || '').split('-');
  return dia ? dia + '/' + mes + (base && String(base).slice(0, 4) !== ano ? '/' + ano : '') : '—';
}

// Analítico: o que foi, quando, de qual comanda e por que saiu. O valor vem pronto do servidor.
export function linhaExtratoM16(e) {
  const o = e.origem || {};
  const servico = o.descricao;
  const nomes = {
    comando_item: servico || 'Comissão', comanda_estorno_item: servico ? servico + ' estornado' : 'Comissão estornada',
    order_tip: 'Gorjeta', comanda_estorno_gorjeta: 'Gorjeta estornada', professional_advance: 'Vale',
    min_guarantee_topup: 'Complemento da garantia mínima', settlement_batch: 'Pagamento recebido',
    settlement_batch_reversal: 'Pagamento desfeito', subscription_cycle: 'Comissão de plano',
    opening_balance: 'Saldo inicial', agendamento_no_show: 'Falta do cliente'
  };
  // Sem o dia do servidor (API anterior a esta tela), o dia ainda é o de São Paulo.
  const detalhe = [diaCurto(e.dia || (e.created_at ? new Date(e.created_at).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }) : ''))];
  if (o.comanda_data && o.comanda_data !== e.dia) detalhe.push('comanda de ' + diaCurto(o.comanda_data, e.dia) + (o.comanda_hora ? ', ' + o.comanda_hora : ''));
  else if (o.comanda_hora) detalhe.push('comanda das ' + o.comanda_hora);
  if (o.motivo_codigo) detalhe.push(MOTIVOS_ESTORNO[o.motivo_codigo] || 'Outro');
  return `<li data-m16-lancamento="${escapeHtml(String(e.id))}"><span>${escapeHtml(nomes[e.source_type] || 'Outro lançamento')}<small>${escapeHtml(detalhe.join(' · '))}</small></span><b>${escapeHtml(moedaM16(e.net_cents))}</b></li>`;
}

// Sintético: um total por grupo, fechando no saldo. Tocar no grupo abre o analítico. Zerado ou repetido não aparece.
export function extratoM16Html(data) {
  const saldoAgora = data.account?.available_balance_cents ?? null;
  const saldo = (rotulo, valor, id = '') => `<p class="mg-extrato-saldo"><span>${escapeHtml(rotulo)}</span><b${id ? ` id="${escapeHtml(id)}"` : ''}>${escapeHtml(moedaM16(valor))}</b></p>`;
  // App e API publicam em horários diferentes: sem resumo, mostra as linhas e avisa. Não soma aqui nem diz que está vazio.
  const semResumo = () => '<p class="mg-nota">Resumo indisponível agora. Estes são os lançamentos mais recentes.</p>'
    + `<ul>${(data.entries || []).map(linhaExtratoM16).join('')}</ul>`;
  const grupos = !Array.isArray(data.resumo) ? semResumo() : data.resumo.map(g => `<details data-grupo="${escapeHtml(g.grupo)}"><summary><span>${escapeHtml(GRUPOS_EXTRATO[g.grupo] || 'Outros')} <small>${escapeHtml(String(g.quantidade))}</small></span><b>${escapeHtml(moedaM16(g.total_cents))}</b></summary><ul>${
    (data.entries || []).filter(e => e.grupo === g.grupo).map(linhaExtratoM16).join('')}</ul></details>`).join('');
  return `<div class="mg-extrato">${String(data.saldo_anterior_cents ?? '0') === '0' ? '' : saldo('Antes do período', data.saldo_anterior_cents)}${
    grupos || '<p class="mg-nota">Nenhum lançamento neste período.</p>'}${
    data.saldo_final_cents != null && String(data.saldo_final_cents) !== String(saldoAgora) ? saldo('Fim do período', data.saldo_final_cents) : ''}${
    saldo('Saldo agora', saldoAgora, 'o5ProfDisponivel')}</div>`;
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

  box.classList.remove('hidden');
  box.innerHTML = `
    ${extratoM16Html(data)}
    <details class="co5-disclosure"><summary>Detalhes da conta</summary>
      <ul class="co5-list">${[
        ['Vales em aberto', acc.open_vales_balance_cents], [`Pode adiantar (até ${maxPct}%)`, data.remaining_advance_allowance_cents],
        ['Garantia mínima por mês', acc.min_guarantee_monthly_cents], ['Comissão no período (Lei Salão-Parceiro)', totals.partner_quota],
        ['Bônus e complemento da garantia', totals.bonus], ['Gorjetas isentas (fora da receita do salão)', totals.tip_exempt],
        ['Indenização por falta', totals.indemnity_no_show], ['Vales e descontos no período', totals.advance_offset]
      ].filter(([, valor]) => String(valor) !== '0').map(([item, valor]) => `<li><span>${escapeHtml(item)}</span><b>${escapeHtml(moedaM16(valor))}</b></li>`).join('')}
        <li><span>Regime</span><b>${escapeHtml(acc.tax_regime === 'salao_parceiro_cnpj' ? 'Salão-Parceiro · CNPJ' : (acc.tax_regime || 'Não informado'))}</b></li>
      </ul>
    </details>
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

  el('coValorRecebido')?.addEventListener('input', mudouCarteira);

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
  });
}
