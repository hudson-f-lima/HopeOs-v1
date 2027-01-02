// Dashboard > Fechamento de caixa do dia (admin, gestão e recepção).
// O backend soma o que o checkout gravou, mais fundo de troco, sangrias e suprimentos,
// e calcula a diferença. "Conferir" só mostra; "Fechar caixa" grava (D-017): cada
// fechamento é imutável e fechar de novo o mesmo dia grava outro — vale o mais recente.
// Contagem cega (D-099): sem a gestão do caixa (painel:financeiro), o servidor não manda o esperado
// antes do fechamento; a recepção conta, digita e fecha, e só então vê "Conferido: diferença R$ X".
// O período (vários dias) é só da gestão. Com diferença, a justificativa é obrigatória.
import { api, StaleContextError } from '../api.js';
import { sessionRoleIn, stateBus, sessionPode } from '../state.js';
import { escapeHtml, centsToBRL, genIdempotencyKey, confirmAction, hojeNoSalao, todayStr } from '../utils.js';
import { readCents, resetMasked } from '../components/number-mask.js';
import { createHopeDateCalendar, PAST_PRESETS } from './components/dateCalendar.js';
import { formatRange, daysBetween, MAX_RANGE_DAYS } from '../calendar-grid.js';

const el = id => document.getElementById(id);
// Sessão vencida, limite de uso e timeout não dizem se uma tentativa anterior gravou: a chave fica,
// para a nova tentativa não lançar em dobro.
const recusaDefinitiva = err => err.status >= 400 && err.status < 500 && ![401, 408, 425, 429].includes(err.status);
const fmtData = d => { const [a, m, dd] = String(d).split('-'); return `${dd}/${m}/${a}`; };

// "75,50" / "75.50" / "75" → 7550. Vazio → null (sem conferência).
export function reaisParaCentavos(texto) {
  const s = String(texto || '').trim().replace(/\s|R\$/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  if (!s) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN;
  const [inteiro, frac = ''] = s.split('.');
  return Number(inteiro) * 100 + Number((frac + '00').slice(0, 2));
}

function renderDiferenca(dinheiro) {
  if (dinheiro.diferencaCentavos === undefined) return '';
  const d = dinheiro.diferencaCentavos;
  const rotulo = d === 0 ? 'Caixa confere' : d > 0 ? 'Sobra no caixa' : 'Falta no caixa';
  const cor = d === 0 ? 'var(--md-primary)' : 'var(--md-error)';
  return `<div class="row total" id="caixaDiferenca" data-diferenca="${d}"><span style="color:${cor}">${escapeHtml(rotulo)}</span><b style="color:${cor}">${centsToBRL(d)}</b></div>`;
}

function renderUltimoFechamento(f) {
  const u = f.ultimoFechamento;
  if (!u) return '<p class="body-sm text-tertiary" id="caixaStatusFechamento" data-fechado="0">Dia ainda não fechado.</p>';
  const aviso = u.desatualizado ? ' Houve movimento depois: feche de novo.' : '';
  const cor = u.desatualizado || u.diferencaCentavos !== 0 ? 'var(--md-error)' : 'var(--md-primary)';
  return `<p class="body-sm" id="caixaStatusFechamento" data-fechado="1" data-desatualizado="${u.desatualizado ? 1 : 0}" data-diferenca-gravada="${u.diferencaCentavos}" style="color:${cor}">Fechado com ${centsToBRL(u.contadoDinheiroCentavos)} contados (diferença ${centsToBRL(u.diferencaCentavos)}).${aviso}${f.quantidadeFechamentos > 1 ? ` ${f.quantidadeFechamentos} fechamentos neste dia.` : ''}</p>`;
}

const gestaoDoCaixa = () => sessionPode('painel:financeiro');

// D-131: crédito avulso e quitação de fiado recebidos no dia (desta unidade). Não são venda: ficam numa
// seção própria, por forma; o que entrou em dinheiro já está no esperado da gaveta.
function linhasRecebimentosCarteira(f) {
  const r = f.recebimentosCarteira;
  if (!r || !r.quantidade) return '';
  const formas = r.porForma.map(p => '<div class="row" data-receb-forma="' + escapeHtml(p.formaCode) + '"><span>' + escapeHtml(p.label || p.formaCode)
    + ' (' + Number(p.quantidade) + 'x)' + (p.taxaCentavos ? ' · taxa ' + escapeHtml(centsToBRL(p.taxaCentavos)) : '') + '</span><b>' + escapeHtml(centsToBRL(p.valorCentavos)) + '</b></div>').join('');
  return '<h3 class="body-sm text-tertiary caixa-receb-titulo">Recebimentos de carteira (fora das vendas)</h3>' + formas
    + '<div class="row" id="caixaRecebCarteira" data-total="' + Number(r.totalCentavos) + '"><span>Quitação de fiado / crédito e troco guardado</span><b>'
    + escapeHtml(centsToBRL(r.quitacaoFiadoCentavos)) + ' / ' + escapeHtml(centsToBRL(r.creditoAvulsoCentavos)) + '</b></div>'
    + (r.taxaCentavos ? '<p class="body-sm text-tertiary" id="caixaRecebTaxa">Taxa destes recebimentos: ' + escapeHtml(centsToBRL(r.taxaCentavos)) + ', pela taxa atual do cadastro. Não entra em Taxas de pagamento.</p>' : '');
}

// Vendido × recebido (D-146): só aparece quando parte da venda foi paga com crédito ou ficou fiada.
function linhasVendido(vendido, credito, fiado) {
  if (!credito && !fiado) return '';
  const linha = (rotulo, valor) => '<div class="row"><span>' + rotulo + '</span><b>' + escapeHtml(centsToBRL(valor)) + '</b></div>';
  return '<div id="caixaVendido" data-vendido="' + Number(vendido) + '">' + linha('Total vendido', vendido)
    + (credito ? linha('Pago com crédito do cliente', credito) : '') + (fiado ? linha('Ficou fiado', fiado) : '') + '</div>';
}

function linhasAjustes(f) {
  return f.ajustes && f.ajustes.itens.length ? f.ajustes.itens.map(a => `<div class="row" data-ajuste="${escapeHtml(a.tipo)}"><span>${a.tipo === 'sangria' ? 'Sangria' : 'Suprimento'} · ${escapeHtml(a.motivo)}</span><b>${escapeHtml(centsToBRL(a.tipo === 'sangria' ? -a.valorCentavos : a.valorCentavos))}</b></div>`).join('') : '';
}

// Recepção (D-099): antes de fechar, nada de esperado; depois, o resultado gravado da conferência.
function renderCego(f) {
  const u = f.ultimoFechamento;
  const conferido = u ? `
    <div class="row"><span>Dinheiro esperado na gaveta</span><b id="caixaEsperado" data-esperado="${Number(u.esperadoDinheiroCentavos) || 0}">${escapeHtml(centsToBRL(u.esperadoDinheiroCentavos))}</b></div>
    <div class="row"><span>Dinheiro contado</span><b>${escapeHtml(centsToBRL(u.contadoDinheiroCentavos))}</b></div>
    <div class="row total" id="caixaConferido" data-diferenca="${Number(u.diferencaCentavos) || 0}"><span>Conferido: diferença</span><b class="${u.diferencaCentavos ? 'caixa-diferenca' : ''}">${escapeHtml(centsToBRL(u.diferencaCentavos))}</b></div>
    ${u.observacao ? `<p class="body-sm" id="caixaJustificativaGravada">Justificativa: ${escapeHtml(u.observacao)}</p>` : ''}
    <p class="body-sm" id="caixaStatusFechamento" data-fechado="1" data-desatualizado="${u.desatualizado ? 1 : 0}">Caixa fechado.${u.desatualizado ? ' Houve movimento depois: conte de novo e feche outra vez.' : ''}</p>`
    : `<p class="body-sm" id="caixaContagemCega" data-cega="1">Conte o dinheiro da gaveta e digite o valor. O esperado e a diferença aparecem depois do fechamento.</p>
    <p class="body-sm text-tertiary" id="caixaStatusFechamento" data-fechado="0">Dia ainda não fechado.</p>`;
  el('caixaResultado').innerHTML = `
    <div class="row"><span>Comandas fechadas</span><b id="caixaQtd">${Number(f.quantidadeComandas) || 0}</b></div>
    ${f.fundoTrocoCentavos ? `<div class="row"><span>Fundo de troco</span><b>${escapeHtml(centsToBRL(f.fundoTrocoCentavos))}</b></div>` : ''}
    ${linhasAjustes(f)}
    ${conferido}`;
}

function render(f) {
  if (f.contagemCega) return renderCego(f);
  const formas = f.porForma.length
    ? f.porForma.map(p => `
      <div class="row" data-forma="${escapeHtml(p.formaCode)}">
        <span>${escapeHtml(p.label || p.formaCode)} (${p.quantidadePagamentos}x)${p.taxaCentavos ? ` · taxa ${centsToBRL(p.taxaCentavos)}` : ''}${p.dataRecebimentoPrevista ? ` · recebe ${fmtData(p.dataRecebimentoPrevista)}` : ''}</span>
        <b title="Líquido esperado ${centsToBRL(p.liquidoEsperadoCentavos)}">${centsToBRL(p.valorCentavos)}</b>
      </div>`).join('')
    : '<p class="empty-state">Nenhuma comanda fechada neste dia.</p>';
  el('caixaResultado').innerHTML = `
    <div class="row"><span>Comandas fechadas</span><b id="caixaQtd">${f.quantidadeComandas}</b></div>
    ${linhasVendido(f.vendidoCentavos, f.carteira?.creditoUsadoCentavos, f.carteira?.fiadoCentavos)}
    <div class="row"><span>Total recebido (bruto)</span><b id="caixaBruto">${centsToBRL(f.totalBrutoCentavos)}</b></div>
    <div class="row"><span>Taxas de pagamento</span><b>${centsToBRL(f.taxaTotalCentavos)}</b></div>
    <div class="row"><span>Líquido esperado</span><b>${centsToBRL(f.liquidoEsperadoCentavos)}</b></div>
    <div class="row"><span>Gorjetas (bruto)</span><b>${centsToBRL(f.gorjetas.brutaCentavos)}</b></div>
    <h3 class="body-sm text-tertiary" style="margin:10px 0 4px">Por forma de pagamento</h3>
    ${formas}
    ${f.estornos && f.estornos.quantidadeMovimentos ? `
    <div class="row" id="caixaEstornos" data-estornos="${f.estornos.valorCentavos}"><span style="color:var(--md-error)">Estornos lançados no dia (${f.estornos.porForma.map(p => escapeHtml(p.formaCode)).join(', ')})</span><b style="color:var(--md-error)">${centsToBRL(f.estornos.valorCentavos)}</b></div>
    <div class="row"><span>Saldo do dia (vendas − estornos)</span><b id="caixaSaldoDia">${centsToBRL(f.saldoDoDiaCentavos)}</b></div>` : ''}
    ${linhasRecebimentosCarteira(f)}
    ${f.fundoTrocoCentavos ? `<div class="row"><span>Fundo de troco</span><b>${centsToBRL(f.fundoTrocoCentavos)}</b></div>` : ''}
    ${linhasAjustes(f)}
    <div class="row total"><span>Dinheiro esperado na gaveta</span><b id="caixaEsperado" data-esperado="${f.dinheiro.esperadoCentavos}">${centsToBRL(f.dinheiro.esperadoCentavos)}</b></div>
    ${renderDiferenca(f.dinheiro)}
    ${renderUltimoFechamento(f)}
    ${f.ledger.consistente ? '' : '<p class="body-sm" style="color:var(--md-error)">Atenção: pagamentos e movimentos de caixa do dia não batem. Avise a gestão.</p>'}
    <p class="list-count-hint caixa-do-dia">"Conferir" só mostra. "Fechar caixa do dia" grava o valor contado e a diferença. Prazo de recebimento conforme o cadastro atual da forma.</p>`;
}

// Período do caixa (D-088, HopeDateCalendar D-127): um dia = conferir e fechar, como sempre; mais de um dia = só consulta
// (GET /caixa/periodo). Fechar continua sendo de um dia.
let seletor = null;
// Sem a gestão do caixa, só o caixa de hoje (o seletor fica escondido).
const diaEscolhido = () => {
  if (!seletor || !gestaoDoCaixa()) return todayStr();
  const p = seletor.getSelection(); return p.start === p.end ? p.start : null;
};

function modoPeriodo(ehPeriodo) {
  el('caixaForm').classList.toggle('hidden', ehPeriodo);
  el('btnFecharCaixa').classList.toggle('hidden', ehPeriodo);
  el('caixaFechamentoMsg').textContent = '';
}

function renderPeriodo(r) {
  const t = r.totais;
  const n = daysBetween(r.inicio, r.fim);
  const formas = t.porForma.length
    ? t.porForma.map(p => `<div class="row" data-forma="${escapeHtml(p.formaCode)}"><span>${escapeHtml(p.label || p.formaCode)} (${p.quantidadePagamentos}x)${p.taxaCentavos ? ` · taxa ${centsToBRL(p.taxaCentavos)}` : ''}</span><b>${centsToBRL(p.valorCentavos)}</b></div>`).join('')
    : '<p class="empty-state">Nenhuma comanda fechada neste período.</p>';
  // Caixa por período (D-155): o caixa pode passar de um dia para outro; "sem fechar" não é pendência do dia.
  const situacao = d => el('cardCaixa').classList.contains('gv-em-uso') ? '' : !d.quantidadeComandas && !d.fechamento ? '' : !d.fechamento ? '<span style="color:var(--md-error)">sem fechar</span>'
    : d.fechamento.desatualizado ? '<span style="color:var(--md-error)">fechado, mas mudou depois</span>'
    : d.fechamento.diferencaCentavos ? `<span style="color:var(--md-error)">fechado com diferença de ${centsToBRL(d.fechamento.diferencaCentavos)}</span>` : 'fechado, confere';
  const dias = r.dias.map(d => `<div class="row" data-dia-caixa="${escapeHtml(d.data)}"><span>${escapeHtml(formatRange(d.data, d.data))} · ${d.quantidadeComandas} ${d.quantidadeComandas === 1 ? 'comanda' : 'comandas'}${situacao(d) ? ' · ' + situacao(d) : ''}</span><b>${centsToBRL(d.saldoDoDiaCentavos)}</b></div>`).join('');
  el('caixaResultado').innerHTML = `
    <p class="aviso-periodo" id="caixaAvisoPeriodo" role="status"><b>Período de ${n} dias: só consulta.</b> Para conferir a gaveta e fechar o caixa, escolha um dia.</p>
    <div class="row"><span>Comandas fechadas</span><b id="caixaQtd">${t.quantidadeComandas}</b></div>
    ${linhasVendido(t.vendidoCentavos, t.creditoUsadoCentavos, t.fiadoCentavos)}
    <div class="row"><span>Total recebido (bruto)</span><b id="caixaBruto">${centsToBRL(t.totalBrutoCentavos)}</b></div>
    <div class="row"><span>Taxas de pagamento</span><b>${centsToBRL(t.taxaTotalCentavos)}</b></div>
    <div class="row"><span>Líquido esperado</span><b>${centsToBRL(t.liquidoEsperadoCentavos)}</b></div>
    ${t.estornosCentavos ? `<div class="row"><span style="color:var(--md-error)">Estornos lançados</span><b style="color:var(--md-error)">${centsToBRL(t.estornosCentavos)}</b></div>` : ''}
    <div class="row total"><span>Saldo do período (vendas − estornos)</span><b id="caixaSaldoPeriodo">${centsToBRL(t.saldoCentavos)}</b></div>
    ${t.sangriasCentavos || t.suprimentosCentavos ? `<div class="row"><span>Sangrias / suprimentos</span><b>${centsToBRL(-t.sangriasCentavos)} / ${centsToBRL(t.suprimentosCentavos)}</b></div>` : ''}
    ${t.recebimentosCarteiraCentavos ? `<div class="row" id="caixaPeriodoReceb"><span>Recebimentos de carteira (fora das vendas)</span><b>${centsToBRL(t.recebimentosCarteiraCentavos)}</b></div>` : ''}
    <h3 class="body-sm text-tertiary" style="margin:10px 0 4px">Por forma de pagamento</h3>
    ${formas}
    <h3 class="body-sm text-tertiary" style="margin:10px 0 4px">Dia a dia</h3>
    <p class="body-sm" id="caixaPendencias" style="margin:0 0 4px;${t.diasComVendaSemFechar || t.diasFechadosDesatualizados ? 'color:var(--md-error)' : ''}">${t.diasComVendaSemFechar || t.diasFechadosDesatualizados
      ? `${t.diasComVendaSemFechar ? t.diasComVendaSemFechar + (t.diasComVendaSemFechar === 1 ? ' dia com venda sem fechar' : ' dias com venda sem fechar') : ''}${t.diasComVendaSemFechar && t.diasFechadosDesatualizados ? ' · ' : ''}${t.diasFechadosDesatualizados ? t.diasFechadosDesatualizados + (t.diasFechadosDesatualizados === 1 ? ' fechamento desatualizado' : ' fechamentos desatualizados') : ''}.`
      : 'Todos os dias com venda estão fechados.'}</p>
    ${dias || '<p class="empty-state">Sem movimento no período.</p>'}
    ${t.ledgerConsistente ? '' : '<p class="body-sm" style="color:var(--md-error)">Atenção: em algum dia, pagamentos e movimentos de caixa não batem. Abra o dia para ver.</p>'}`;
}

let ultimaConsulta = 0;

export async function atualizarCaixa() {
  const consulta = ++ultimaConsulta;
  if (!sessionPode('caixa:conferir')) return;
  const pedidoEm = hojeNoSalao();
  const dia = await consultarCaixa(consulta);
  // Terminou, com ou sem erro: "Precisa de você" sabe se o caixa de hoje foi mesmo respondido.
  if (consulta === ultimaConsulta) stateBus.dispatchEvent(new CustomEvent('caixa:consultado', { detail: { dia: dia === pedidoEm ? dia : null } }));
}

// Devolve o dia que o servidor respondeu; nada em erro, período ou resposta superada.
async function consultarCaixa(consulta) {
  const erro = el('caixaErro');
  erro.textContent = '';
  el('caixaPeriodo').classList.toggle('hidden', !gestaoDoCaixa());
  const dia = diaEscolhido();
  modoPeriodo(!dia);
  if (!dia) {
    const { start: inicio, end: fim } = seletor.getSelection();
    try {
      const periodo = await api(`/caixa/periodo?inicio=${encodeURIComponent(inicio)}&fim=${encodeURIComponent(fim)}`);
      if (consulta === ultimaConsulta) renderPeriodo(periodo);
    } catch (err) {
      if (consulta === ultimaConsulta && !(err instanceof StaleContextError)) erro.textContent = err.message;
    }
    return;
  }
  const params = new URLSearchParams();
  params.set('data', dia);
  const contado = readCents(el('caixaContado'));
  if (Number.isNaN(contado)) { erro.textContent = 'Valor contado inválido. Use, por exemplo, 150,00.'; return; }
  // Na contagem cega o servidor ignora o contado da consulta; nem é enviado.
  if (contado !== null && gestaoDoCaixa()) params.set('contadoDinheiroCentavos', String(contado));
  const fundo = readCents(el('caixaFundo'));
  if (Number.isNaN(fundo)) { erro.textContent = 'Fundo de troco inválido. Use, por exemplo, 100,00.'; return; }
  if (fundo !== null) params.set('fundoTrocoCentavos', String(fundo));
  try {
    const qs = params.toString();
    const f = await api(`/caixa/fechamento${qs ? `?${qs}` : ''}`);
    if (consulta !== ultimaConsulta) return;
    render(f);
    if (f.data === hojeNoSalao()) {
      const u = f.ultimoFechamento;
      stateBus.dispatchEvent(new CustomEvent('caixa:status', { detail: { data: f.data, comandas: f.quantidadeComandas, totalBrutoCentavos: f.totalBrutoCentavos, fechado: !!u, desatualizado: !!(u && u.desatualizado) } }));
    }
    return f.data;
  } catch (err) {
    if (consulta === ultimaConsulta && !(err instanceof StaleContextError)) erro.textContent = err.message;
  }
}

// Uma chave por intenção: se a rede cair e a pessoa tentar de novo, não grava duas vezes.
const chaves = { fechamento: null, ajuste: null };

async function fecharCaixa() {
  const msg = el('caixaFechamentoMsg');
  msg.textContent = '';
  const contado = readCents(el('caixaContado'));
  const fundo = readCents(el('caixaFundo'));
  if (contado === null || Number.isNaN(contado)) { msg.textContent = 'Informe o dinheiro contado para fechar o caixa.'; return; }
  if (Number.isNaN(fundo)) { msg.textContent = 'Fundo de troco inválido.'; return; }
  const justificativa = el('caixaJustificativa').value.trim();
  if (justificativa.length > 500) { msg.textContent = 'A justificativa tem no máximo 500 caracteres.'; return; }
  const ok = await confirmAction({ title: 'Fechar caixa do dia', message: `Gravar o fechamento com ${centsToBRL(contado)} contados? O registro não pode ser alterado depois; para corrigir, feche de novo.`, confirmLabel: 'Fechar caixa' });
  if (!ok) return;
  const botao = el('btnFecharCaixa');
  botao.disabled = true;
  chaves.fechamento = chaves.fechamento || genIdempotencyKey();
  try {
    const body = { contadoDinheiroCentavos: contado, fundoTrocoCentavos: fundo || 0, idempotencyKey: chaves.fechamento };
    if (justificativa) body.observacao = justificativa;
    const dia = diaEscolhido();
    if (!dia) { msg.textContent = 'Escolha um dia para fechar o caixa.'; return; }
    body.data = dia;
    const r = await api('/caixa/fechamentos', { method: 'POST', body });
    chaves.fechamento = null;
    el('caixaJustificativa').value = '';
    // Depois de atualizar (atualizarCaixa limpa a mensagem ao trocar de modo).
    await atualizarCaixa();
    msg.textContent = r.diferencaCentavos === 0 ? 'Caixa fechado. Conferido: confere.' : `Caixa fechado. Conferido: diferença ${centsToBRL(r.diferencaCentavos)}.`;
  } catch (err) {
    if (recusaDefinitiva(err)) chaves.fechamento = null;
    msg.textContent = err.message;
    if (err.code === 'JUSTIFICATIVA_OBRIGATORIA') el('caixaJustificativa').focus();
  } finally { botao.disabled = false; }
}

async function lancarAjuste() {
  const msg = el('caixaAjusteMsg');
  msg.textContent = '';
  const valor = readCents(el('caixaAjusteValor'));
  const motivo = el('caixaAjusteMotivo').value.trim();
  if (valor === null || Number.isNaN(valor) || valor <= 0) { msg.textContent = 'Informe o valor. Use, por exemplo, 50,00.'; return; }
  if (motivo.length < 3) { msg.textContent = 'Informe o motivo (pelo menos 3 letras).'; return; }
  const botao = el('btnLancarAjuste');
  botao.disabled = true;
  chaves.ajuste = chaves.ajuste || genIdempotencyKey();
  try {
    await api('/caixa/ajustes', { method: 'POST', body: { tipo: el('caixaAjusteTipo').value, valorCentavos: valor, motivo, idempotencyKey: chaves.ajuste } });
    chaves.ajuste = null;
    resetMasked(el('caixaAjusteValor')); el('caixaAjusteMotivo').value = '';
    msg.textContent = 'Lançado.';
    await atualizarCaixa();
  } catch (err) {
    if (recusaDefinitiva(err)) chaves.ajuste = null;
    msg.textContent = err.message;
  } finally { botao.disabled = false; }
}

export function initCaixa() {
  if (!sessionPode('caixa:conferir')) return;
  el('cardCaixa')?.classList.remove('hidden');
  el('btnFecharCaixa').addEventListener('click', fecharCaixa);
  el('caixaAjusteForm').addEventListener('submit', ev => { ev.preventDefault(); lancarAjuste(); });
  el('caixaForm').addEventListener('submit', ev => { ev.preventDefault(); atualizarCaixa(); });
  seletor = createHopeDateCalendar(el('caixaPeriodo'), {
    mode: 'range', presets: PAST_PRESETS, today: todayStr, maxDate: todayStr, maxRangeDays: MAX_RANGE_DAYS,
    label: 'Período do caixa', onSelect: () => atualizarCaixa()
  });
}
