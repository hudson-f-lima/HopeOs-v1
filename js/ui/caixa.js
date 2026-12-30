// Dashboard > Fechamento de caixa do dia (admin, gestão e recepção).
// O backend soma o que o checkout gravou, mais fundo de troco, sangrias e suprimentos,
// e calcula a diferença. "Conferir" só mostra; "Fechar caixa" grava (D-017): cada
// fechamento é imutável e fechar de novo o mesmo dia grava outro — vale o mais recente.
// Contagem cega (D-099): sem a gestão do caixa (painel:financeiro), o servidor não manda o esperado
// antes do fechamento; a recepção conta, digita e fecha, e só então vê "Conferido: diferença R$ X".
// O período (vários dias) é só da gestão. Com diferença, a justificativa é obrigatória.
import { api, getSession, StaleContextError } from '../api.js';
import { state, sessionRoleIn, stateBus, sessionPode } from '../state.js';
import { criarRegistroDoCaixa } from '../caixa-pending.js';
import { escapeHtml, centsToBRL, genIdempotencyKey, confirmAction, hojeNoSalao, todayStr } from '../utils.js';
import { readCents, resetMasked } from '../components/number-mask.js';
import { createHopeDateCalendar, PAST_PRESETS } from './components/dateCalendar.js';
import { formatRange, daysBetween, MAX_RANGE_DAYS } from '../calendar-grid.js';

const el = id => document.getElementById(id);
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
    <p class="list-count-hint">"Conferir" só mostra. "Fechar caixa do dia" grava o valor contado e a diferença. Prazo de recebimento conforme o cadastro atual da forma.</p>`;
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
  const situacao = d => !d.quantidadeComandas && !d.fechamento ? '' : !d.fechamento ? '<span style="color:var(--md-error)">sem fechar</span>'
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


// ---------- Recuperação de tentativas ----------
// Cada lançamento é uma intenção gravada no aparelho ANTES do envio (caixa-pending.js). Se a resposta não
// chega, a tela não adivinha pelo status HTTP: pergunta ao servidor se aquela chave foi gravada. Enquanto a
// intenção não se resolve, outra da mesma operação não sai. Nada é reenviado sem o toque da pessoa.
const registros = criarRegistroDoCaixa();
const enviando = { ajuste: false, fechamento: false };
const NOME_AJUSTE = { sangria: 'Sangria', suprimento: 'Suprimento' };

// `descrever` devolve texto puro; mostrarPendencia escapa ao compor o HTML.
const OPERACOES = {
  ajuste: {
    rota: '/caixa/ajustes', card: 'caixaPendenteAjuste', msg: 'caixaAjusteMsg', botao: 'btnLancarAjuste',
    descrever: d => `${NOME_AJUSTE[d.tipo] || 'Lançamento'} de ${centsToBRL(d.valorCentavos)} em ${fmtData(d.data)}: ` + d.motivo,
    confere: (r, p) => Boolean(r?.id) && r.tipo === p.tipo && r.valorCentavos === p.valorCentavos && r.motivo === p.motivo && r.data === p.data,
    limparFormulario(p) {
      if (el('caixaAjusteTipo').value !== p.tipo || readCents(el('caixaAjusteValor')) !== p.valorCentavos || el('caixaAjusteMotivo').value.trim() !== p.motivo) return;
      resetMasked(el('caixaAjusteValor')); el('caixaAjusteMotivo').value = '';
    }
  },
  fechamento: {
    rota: '/caixa/fechamentos', card: 'caixaPendenteFechamento', msg: 'caixaFechamentoMsg', botao: 'btnFecharCaixa',
    descrever: d => `Fechamento de ${fmtData(d.data)} com ${centsToBRL(d.contadoDinheiroCentavos)} contados` + (d.observacao ? ': ' + d.observacao : ''),
    confere: (r, p) => Boolean(r?.id) && r.data === p.data && r.contadoDinheiroCentavos === p.contadoDinheiroCentavos && r.fundoTrocoCentavos === p.fundoTrocoCentavos && (r.observacao || null) === (p.observacao || null),
    limparFormulario(p) { if (el('caixaJustificativa').value.trim() === (p.observacao || '')) el('caixaJustificativa').value = ''; }
  }
};
const rotaDaTentativa = (op, chave) => `${OPERACOES[op].rota}/tentativa?idempotencyKey=${encodeURIComponent(chave)}`;
const mesmaSessao = sessao => Boolean(sessao) && state.session === sessao && getSession()?.empresa_id === sessao.empresa_id;

const ESTADOS = {
  lancado: { titulo: 'Já lançado', acoes: [['entendi', 'Entendi, liberar novo lançamento']] },
  pendente: { titulo: 'Pendente de confirmação', acoes: [['conferir', 'Conferir de novo'], ['retomar', 'Enviar a mesma tentativa']] }
};
const CANCELAR = ['cancelar', 'Cancelar esta tentativa'];
// Recusas que mostram que reenviar igual não resolve. Nenhuma prova o desfecho: quem decide é o cancelamento.
const PEDEM_CANCELAMENTO = ['JUSTIFICATIVA_OBRIGATORIA', 'CAIXA_TENTATIVA_NAO_ACEITA'];
function cartaoDaTentativa({ id, estado, texto, explicacao, cancelavel }) {
  const acoes = cancelavel ? [CANCELAR, ...ESTADOS[estado].acoes] : ESTADOS[estado].acoes;
  return `<div class="caixa-pendente-item" data-caixa-tentativa="${escapeHtml(id)}" data-estado="${estado}">
    <b>${escapeHtml(ESTADOS[estado].titulo)}</b>
    <p class="body-sm">${escapeHtml(texto)}</p>
    <p class="body-sm text-tertiary">${escapeHtml(explicacao)}</p>
    <div class="caixa-pendente-acoes">${acoes.map(([acao, rotulo], i) => `<button type="button" class="btn ${i ? 'btn-secondary' : 'btn-primary'}" data-caixa-acao="${acao}">${escapeHtml(rotulo)}</button>`).join('')}</div>
  </div>`;
}

// Pergunta ao servidor por uma tentativa guardada e diz como mostrá-la.
async function conferirTentativa(op, pendente, causa) {
  const { id, payload } = pendente;
  const cancelavel = op === 'fechamento' && pendente.cancelavel === true;
  const texto = OPERACOES[op].descrever(payload);
  const nota = causa ? `${causa} ` : '';
  let consulta;
  try {
    consulta = await api(rotaDaTentativa(op, payload.idempotencyKey));
  } catch (err) {
    return { id, estado: 'pendente', texto, cancelavel, explicacao: `Não foi possível conferir com o servidor. ${causa !== err.message ? nota : ''}${err.message} Este lançamento pode já ter sido gravado.` };
  }
  if (consulta?.gravado === true && consulta.lancamento?.id) {
    return { id, estado: 'lancado', payload, texto: OPERACOES[op].descrever(consulta.lancamento), explicacao: 'O servidor confirmou este registro. Para lançar outro, mesmo que igual, libere e preencha de novo.' };
  }
  const ajusteDeOutroDia = op === 'ajuste' && consulta?.hoje !== payload.data;
  const alcance = ajusteDeOutroDia
    ? 'Ele é de outro dia e não impede os lançamentos de hoje, mas ainda pode aparecer com a data dele: confira antes de lançar o mesmo dinheiro outra vez.'
    : `Até a confirmação, outro ${op === 'ajuste' ? 'ajuste' : 'fechamento'} deste dia fica bloqueado aqui.`;
  return { id, estado: 'pendente', texto, cancelavel, explicacao: `${nota}Não localizado no servidor até agora, o que não prova que não foi lançado: o envio pode ser gravado depois. Enviar a mesma tentativa não lança em dobro nem muda a data. ${alcance}${cancelavel ? ' Para fechar com outros dados, cancele esta tentativa: a nova só sai depois que o servidor confirmar.' : ''}` };
}

// Mostra o que o aparelho guarda desta operação, conferido com o servidor. Só lê. `causa` explica a última
// falha da tentativa `causaId`. Uma consulta mais nova vence a que ainda está em curso.
const rodada = { ajuste: 0, fechamento: 0 };
async function reconciliar(op, sessao, causa = '', causaId = null) {
  const vez = ++rodada[op];
  const pendentes = await registros.listar(sessao, op);
  const itens = await Promise.all(pendentes.map(p => conferirTentativa(op, p, p.id === causaId ? causa : '')));
  if (!mesmaSessao(sessao) || vez !== rodada[op]) return;
  for (const item of itens) if (item.estado === 'lancado') OPERACOES[op].limparFormulario(item.payload);
  const card = el(OPERACOES[op].card);
  card.innerHTML = itens.map(cartaoDaTentativa).join('');
  if (itens.length) card.dataset.estado = itens.some(i => i.estado === 'pendente') ? 'pendente' : 'lancado';
  else delete card.dataset.estado;
  card.classList.toggle('hidden', !itens.length);
}

// Envia uma tentativa já guardada. Devolve o registro confirmado ou null.
async function enviar(op, sessao, tentativa) {
  const o = OPERACOES[op];
  const msg = el(o.msg);
  let r;
  try {
    // Um 401 não prova que nada foi gravado: a repetição automática do api.js seria um envio fora da conta.
    r = await api(o.rota, { method: 'POST', body: tentativa.payload, retryOnAuth: false });
    if (!o.confere(r, tentativa.payload)) throw new Error('A resposta do servidor não confirmou o lançamento.');
  } catch (err) {
    // Só a prova do servidor, para todos os envios desta tentativa, permite soltar a chave.
    let liberou = false;
    if (err.details?.caixaNaoGravado === true) {
      try { liberou = await tentativa.recusar(); } catch { /* sem acesso ao aparelho, continua pendente */ }
    }
    if (!mesmaSessao(sessao)) return null;
    if (liberou) {
      await reconciliar(op, sessao);
      if (!mesmaSessao(sessao)) return null;
      msg.textContent = `Não lançado. ${err.message}`;
      if (err.code === 'JUSTIFICATIVA_OBRIGATORIA') el('caixaJustificativa').focus();
      return null;
    }
    msg.textContent = '';
    if (op === 'fechamento' && PEDEM_CANCELAMENTO.includes(err.code)) {
      try { await registros.oferecerCancelamento(sessao, op, tentativa.id); } catch { /* sem a opção, reenviar a mesma tentativa a oferece de novo */ }
    }
    await reconciliar(op, sessao, err.message, tentativa.id);
    return null;
  }
  // Se o aparelho falhar aqui, a tentativa segue guardada e aparece depois como "Já lançado".
  try { await registros.confirmar(sessao, op, tentativa.id); } catch { /* idem */ }
  if (!mesmaSessao(sessao)) return null;
  o.limparFormulario(tentativa.payload);
  try { await reconciliar(op, sessao); } catch { /* o lançamento está gravado; a lista volta ao recarregar */ }
  await atualizarCaixa();
  if (!mesmaSessao(sessao)) return null;
  // Depois de atualizar (atualizarCaixa limpa a mensagem ao trocar de modo).
  msg.textContent = op === 'ajuste' ? 'Lançado.'
    : r.diferencaCentavos === 0 ? 'Caixa fechado. Conferido: confere.' : `Caixa fechado. Conferido: diferença ${centsToBRL(r.diferencaCentavos)}.`;
  return r;
}

// O desfecho só vale se for desta empresa, desta pessoa e deste pedido inteiro.
function desfechoConfere(r, sessao, p) {
  const eco = r?.pedido;
  return Boolean(eco) && eco.empresaId === sessao.empresa_id && eco.atorId === sessao.user_id && eco.idempotencyKey === p.idempotencyKey
    && OPERACOES.fechamento.confere({ ...eco, id: eco.idempotencyKey }, p)
    && (r.estado === 'CANCELADA' || (r.estado === 'EFETIVADA' && OPERACOES.fechamento.confere(r.lancamento, p)));
}

// Pede o cancelamento com o pedido guardado. Sem desfecho confirmado, a tentativa continua como estava.
async function cancelarTentativa(op, sessao, { id, payload }) {
  let r;
  try {
    r = await api('/caixa/fechamentos/tentativa/cancelar', { method: 'POST', body: payload, retryOnAuth: false });
    if (!desfechoConfere(r, sessao, payload)) throw new Error('A resposta do servidor não confirmou o cancelamento.');
  } catch (err) {
    if (!mesmaSessao(sessao)) return;
    await reconciliar(op, sessao, `Cancelamento não confirmado. ${err.message}`, id);
    if (mesmaSessao(sessao)) el(OPERACOES[op].card).querySelector(`[data-caixa-tentativa="${CSS.escape(id)}"] button`)?.focus();
    return;
  }
  if (r.estado === 'CANCELADA') await registros.confirmar(sessao, op, id);
  if (!mesmaSessao(sessao)) return;
  await reconciliar(op, sessao);
  if (!mesmaSessao(sessao)) return;
  if (r.estado === 'EFETIVADA') { el(OPERACOES[op].msg).textContent = 'Nada foi cancelado: este fechamento já estava gravado.'; return; }
  orientarNovoFechamento(sessao, payload.data);
}

// Depois de cancelar: o formulário fecha o dia que está na tela, que pode não ser o da tentativa. Só leva à
// justificativa quando é o mesmo dia; senão diz os dois dias e deixa a troca para um toque da pessoa.
let diaCancelado = null;
function orientarNovoFechamento(sessao, data) {
  const msg = el('caixaFechamentoMsg');
  const cancelada = `Tentativa de ${fmtData(data)} cancelada: ela não será gravada.`;
  const naTela = diaEscolhido();
  if (naTela === data) {
    msg.textContent = `${cancelada} Para fechar esse dia, confira os valores, escreva a justificativa e toque em Fechar caixa.`;
    el('caixaJustificativa').focus();
    return;
  }
  if (!gestaoDoCaixa()) {
    msg.textContent = `${cancelada} Esta tela só fecha o dia de hoje, ${fmtData(naTela)}. Para fechar ${fmtData(data)}, peça à gestão.`;
    return;
  }
  diaCancelado = { sessao, data };
  msg.innerHTML = `${escapeHtml(cancelada)} ${escapeHtml(naTela ? `A tela está em ${fmtData(naTela)}, outro dia.` : 'A tela mostra um período, que não pode ser fechado.')}
    <button type="button" class="btn btn-primary caixa-ir-dia" data-caixa-ir-dia>${escapeHtml(`Ir para ${fmtData(data)}`)}</button>`;
  msg.querySelector('[data-caixa-ir-dia]').focus();
}

// Troca a tela para o dia da tentativa cancelada, com o formulário vazio: os valores digitados eram de outro dia.
async function irAoDiaCancelado() {
  const { sessao, data } = diaCancelado || {};
  diaCancelado = null;
  if (!mesmaSessao(sessao)) { el('caixaFechamentoMsg').textContent = ''; return; }
  seletor.setSelection({ start: data, end: data });
  resetMasked(el('caixaContado')); resetMasked(el('caixaFundo')); el('caixaJustificativa').value = '';
  el('caixaResultado').innerHTML = '';
  await atualizarCaixa();
  if (!mesmaSessao(sessao) || diaEscolhido() !== data) return;
  el('caixaFechamentoMsg').textContent = `Dia ${fmtData(data)} na tela. Informe o dinheiro contado e a justificativa e toque em Fechar caixa.`;
  el('caixaContado').focus();
}

// Uma operação por vez em cada tipo; erro inesperado (armazenamento, conexão) aparece na mensagem dela.
async function comBloqueio(op, acao) {
  if (enviando[op]) return;
  const sessao = state.session;
  enviando[op] = true;
  el(OPERACOES[op].botao).disabled = true;
  try { await acao(sessao); }
  catch (err) { if (mesmaSessao(sessao)) el(OPERACOES[op].msg).textContent = err.message; }
  finally { enviando[op] = false; el(OPERACOES[op].botao).disabled = false; }
}

async function lancarIntencao(op, sessao, dados) {
  const tentativa = await registros.iniciar(sessao, op, dados);
  if (!mesmaSessao(sessao)) return;
  if (!tentativa.iniciou) {
    await reconciliar(op, sessao);
    if (mesmaSessao(sessao)) el(OPERACOES[op].msg).textContent = 'Nada novo foi enviado: resolva antes o lançamento anterior deste dia, mostrado acima.';
    return;
  }
  await enviar(op, sessao, tentativa);
}

function agirNaPendencia(op, acao, id) {
  return comBloqueio(op, async sessao => {
    el(OPERACOES[op].msg).textContent = '';
    // Só a tentativa do cartão tocado; se outra aba já a resolveu, a lista é refeita.
    const pendente = (await registros.listar(sessao, op)).find(p => p.id === id);
    if (!mesmaSessao(sessao)) return;
    if (!pendente || acao === 'conferir') { await reconciliar(op, sessao); return; }
    if (acao === 'entendi') {
      await registros.confirmar(sessao, op, pendente.id);
      await reconciliar(op, sessao);
      await atualizarCaixa();
    } else if (acao === 'cancelar' && op === 'fechamento') {
      await cancelarTentativa(op, sessao, pendente);
    } else if (acao === 'retomar') {
      const tentativa = await registros.iniciar(sessao, op, pendente.payload, pendente.id);
      if (!mesmaSessao(sessao)) return;
      if (tentativa.iniciou) await enviar(op, sessao, tentativa); else await reconciliar(op, sessao);
    }
  });
}

function fecharCaixa() {
  return comBloqueio('fechamento', async sessao => {
    const msg = el('caixaFechamentoMsg');
    msg.textContent = '';
    const contado = readCents(el('caixaContado'));
    const fundo = readCents(el('caixaFundo'));
    if (contado === null || Number.isNaN(contado)) { msg.textContent = 'Informe o dinheiro contado para fechar o caixa.'; return; }
    if (Number.isNaN(fundo)) { msg.textContent = 'Fundo de troco inválido.'; return; }
    const observacao = el('caixaJustificativa').value.trim();
    if (observacao.length > 500) { msg.textContent = 'A justificativa tem no máximo 500 caracteres.'; return; }
    const data = diaEscolhido();
    if (!data) { msg.textContent = 'Escolha um dia para fechar o caixa.'; return; }
    const ok = await confirmAction({ title: `Fechar caixa de ${fmtData(data)}`, message: `Gravar o fechamento de ${fmtData(data)} com ${centsToBRL(contado)} contados e fundo de troco de ${centsToBRL(fundo || 0)}? O registro não pode ser alterado depois; para corrigir, feche de novo.`, confirmLabel: 'Fechar caixa' });
    if (!ok || !mesmaSessao(sessao)) return;
    await lancarIntencao('fechamento', sessao, { data, contadoDinheiroCentavos: contado, fundoTrocoCentavos: fundo || 0, ...(observacao ? { observacao } : {}), idempotencyKey: genIdempotencyKey() });
  });
}

function lancarAjuste() {
  return comBloqueio('ajuste', async sessao => {
    const msg = el('caixaAjusteMsg');
    msg.textContent = '';
    const tipo = el('caixaAjusteTipo').value;
    const valor = readCents(el('caixaAjusteValor'));
    const motivo = el('caixaAjusteMotivo').value.trim();
    if (valor === null || Number.isNaN(valor) || valor <= 0) { msg.textContent = 'Informe o valor. Use, por exemplo, 50,00.'; return; }
    if (motivo.length < 3) { msg.textContent = 'Informe o motivo (pelo menos 3 letras).'; return; }
    // O dia do lançamento é o do salão, dito pelo servidor; o relógio do aparelho não decide.
    const idempotencyKey = genIdempotencyKey();
    let dia;
    try { dia = (await api(rotaDaTentativa('ajuste', idempotencyKey))).hoje; }
    catch (err) { throw new Error(`Não lançado: ${err.message}`, { cause: err }); }
    if (!mesmaSessao(sessao)) return;
    await lancarIntencao('ajuste', sessao, { tipo, valorCentavos: valor, motivo, data: dia, idempotencyKey });
  });
}

// Ao abrir a página: mostra o que ficou sem resposta. Só consulta, nunca reenvia.
async function recuperarPendencias() {
  const sessao = state.session;
  for (const op of Object.keys(OPERACOES)) {
    try { await reconciliar(op, sessao); }
    catch (err) { if (mesmaSessao(sessao)) el(OPERACOES[op].msg).textContent = err.message; }
  }
}

export function initCaixa() {
  if (!sessionPode('caixa:conferir')) return;
  el('cardCaixa')?.classList.remove('hidden');
  el('btnFecharCaixa').addEventListener('click', fecharCaixa);
  el('caixaFechamentoMsg').addEventListener('click', ev => { if (ev.target.closest('[data-caixa-ir-dia]')) irAoDiaCancelado(); });
  for (const op of Object.keys(OPERACOES)) {
    el(OPERACOES[op].card).addEventListener('click', ev => {
      const botao = ev.target.closest('[data-caixa-acao]');
      if (botao) agirNaPendencia(op, botao.dataset.caixaAcao, botao.closest('[data-caixa-tentativa]').dataset.caixaTentativa);
    });
  }
  el('caixaAjusteForm').addEventListener('submit', ev => { ev.preventDefault(); lancarAjuste(); });
  el('caixaForm').addEventListener('submit', ev => { ev.preventDefault(); atualizarCaixa(); });
  seletor = createHopeDateCalendar(el('caixaPeriodo'), {
    mode: 'range', presets: PAST_PRESETS, today: todayStr, maxDate: todayStr, maxRangeDays: MAX_RANGE_DAYS,
    label: 'Período do caixa', onSelect: () => atualizarCaixa()
  });
  recuperarPendencias();
}
