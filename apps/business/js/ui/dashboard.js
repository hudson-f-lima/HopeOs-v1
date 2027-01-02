import { atualizarDecisaoRendimento } from './decisaoRendimento.js';
import {
  api,
  StaleContextError,
  getInsightsCashflow,
  getInsightsMargin,
  getInsightsOccupancy,
  getInsightsRetention
} from '../api.js';
import { state, findProfissionalNome, stateBus, sessionRoleIn, sessionPode } from '../state.js';
import { agoraNoSalao, baixarArquivo, centsToBRL, csvMoeda, escapeHtml, formatDDMM, hojeNoSalao, todayStr, toCsv, waLink } from '../utils.js';
import { atualizandoOcupacao, detalheOcupacao, minutosTxt, ocupacaoPctTxt, resumoOcupacao } from './ocupacao.js';
import { abrirFolha, atualizarCartoes, renderFaces } from './painelBento.js';
import { atualizarOportunidades } from './painelPrecisa.js';
import { mesDoPainel, periodoPainel, pintarEscopos } from './painelPeriodo.js';
import { painelRecarregou, recarregarDetalhe, registrarDetalhe } from './painelSobDemanda.js';
import { pedirResumoDoPainel } from './painelResumo.js';
const SEGMENT_COLORS = ['#7c6af7', '#14b8a6', '#3b82f6', '#f59e0b', '#ff7a68', '#b794f6', '#22c55e', '#9490a3'];

function el(id) {
  return document.getElementById(id);
}

function setText(id, value) {
  const node = el(id);
  if (node) node.textContent = value;
}

function emptyState(message = 'Sem dados no período.') {
  return `<div class="insight-empty">${escapeHtml(message)}</div>`;
}

function loadingState() {
  return `
    <div class="insight-loading">
      <div class="skeleton-line"></div>
      <div class="skeleton-line short"></div>
      <div class="skeleton-line"></div>
    </div>
  `;
}

// Período do quadro Margem, escrito ao lado do ticket (D-071): a regra é a do Desempenho do salão.
function periodoCurto() {
  const { from, to } = insightRange();
  const dm = iso => iso.slice(8, 10) + '/' + iso.slice(5, 7);
  return dm(from) + ' a ' + dm(to);
}

// D-092: o período único do topo do Painel (antes: a semana da agenda).
function insightRange() {
  const { inicio, fim } = periodoPainel();
  return { from: inicio, to: fim };
}
// A resposta só vale se o período não mudou enquanto ela vinha.
const mesmoPeriodo = (from, to) => { const r = insightRange(); return r.from === from && r.to === to; };

function renderPagamentosERepasses(dash) {
  const porForma = dash.paymentsByMethod || [];
  const formasVisiveis = porForma.slice(0, 5);
  const pagamentos = el('dbPagamentos');
  if (pagamentos) {
    pagamentos.innerHTML = porForma.length
      ? formasVisiveis.map(p => {
          const forma = state.catalog.formas_pagamento.find(f => f.code === p.formaCode);
          return `<div class="row"><span>${escapeHtml(forma ? forma.label : p.formaCode)} (${p.count}x)</span><b>${centsToBRL(p.valorCentavos)}</b></div>`;
        }).join('') + (porForma.length > formasVisiveis.length ? `<p class="list-count-hint">+${porForma.length - formasVisiveis.length} forma(s) no total.</p>` : '')
      : '<p class="empty-state">Nenhum pagamento fechado ainda.</p>';
  }

  const repasses = (dash.finance && dash.finance.repassesPorProfissional) || [];
  const repassesVisiveis = repasses.slice(0, 5);
  const repassesEl = el('dbRepasses');
  if (repassesEl) {
    repassesEl.innerHTML = repasses.length
      ? repassesVisiveis.map(r => `<div class="row"><span>${escapeHtml(findProfissionalNome(r.profissionalId))}</span><b>${centsToBRL((r.comissaoCentavos || 0) + (r.gorjetaLiquidaCentavos || 0))}</b></div>`).join('') + (repasses.length > repassesVisiveis.length ? `<p class="list-count-hint">+${repasses.length - repassesVisiveis.length} profissional(is) no total.</p>` : '')
      : '<p class="empty-state">Nenhum repasse calculado ainda.</p>';
  }
}

// "Precisa de você": só o que pede ação hoje, calculado do que a tela já carregou.
let caixaHoje = null;
let caixaPorPeriodo = false; // D-155: aberto não é pendência do dia; o caixa pode passar de um dia para outro

function pendencias() {
  const itens = [];
  const { dia: hoje, segundos } = agoraNoSalao();
  if (!caixaPorPeriodo && caixaHoje && caixaHoje.data === hoje && caixaHoje.comandas > 0 && (!caixaHoje.fechado || caixaHoje.desatualizado)) {
    itens.push({
      id: 'caixa',
      titulo: caixaHoje.fechado ? 'O caixa mudou depois do fechamento' : 'O caixa de hoje ainda não foi fechado',
      meta: `${caixaHoje.comandas} comanda(s) fechada(s) hoje.`,
      botao: 'Fechar caixa',
      folha: 'folhaCaixa'
    });
  }
  const hhmmAgora = `${String(Math.floor(segundos / 3600)).padStart(2, '0')}:${String(Math.floor(segundos / 60) % 60).padStart(2, '0')}`;
  const semConfirmar = safeArray(state.weekAgenda && state.weekAgenda[hoje])
    .filter(a => a.status === 'agendado' && String(a.horario || '').slice(0, 5) >= hhmmAgora).length;
  if (semConfirmar) {
    itens.push({ id: 'confirmar', titulo: `${semConfirmar} horário(s) de hoje sem confirmação`, meta: 'Confirme com o cliente para evitar falta.', botao: 'Ver agenda', tab: 'agenda' });
  }
  const chamar = safeArray(state.insights.retention && state.insights.retention.quemChamar).length;
  if (chamar) {
    itens.push({ id: 'chamar', titulo: `${chamar} cliente(s) para chamar de volta`, meta: 'Passaram do intervalo normal de retorno.', botao: 'Ver quem', folha: 'folhaClientes', foco: 'dbPeopleWidget' });
  }
  return itens;
}

function renderActionStrip() {
  const actions = el('dashboardActionStrip'); diaDaFaixa = hojeNoSalao();
  if (!actions) return;
  const itens = pendencias();
  stateBus.dispatchEvent(new CustomEvent('painel:pendencias', { detail: itens }));
  actions.innerHTML = itens.length
    ? itens.map(i => `
      <div class="action-card" data-pendencia="${i.id}">
        <div><div class="action-card-title">${escapeHtml(i.titulo)}</div><div class="action-card-meta">${escapeHtml(i.meta)}</div></div>
        <button type="button" ${i.tab ? `data-dashboard-tab="${i.tab}"` : `data-dashboard-folha="${i.folha}"${i.foco ? ` data-dashboard-foco="${i.foco}"` : ''}`}>${escapeHtml(i.botao)}</button>
      </div>`).join('')
    : '<p class="empty-state" id="dashNadaPendente">Nada pendente agora.</p>';
}

function safeArray(value) {
  return Array.isArray(value) ? value : [];
}

function safeNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function pctText(value) {
  const n = safeNumber(value, null);
  return n === null ? '—' : `${n.toFixed(1).replace('.', ',')}%`;
}

function topRows(rows, mapper, empty = 'Sem dados para exibir.') {
  const list = safeArray(rows).slice(0, 5);
  if (!list.length) return emptyState(empty);
  return list.map(mapper).join('');
}

function safeDDMM(dateStr) {
  return (typeof dateStr === 'string' && /^\d{4}-\d{2}-\d{2}/.test(dateStr)) ? formatDDMM(dateStr) : '—';
}

function formaLabel(code) {
  const forma = safeArray(state.catalog && state.catalog.formas_pagamento).find(f => f.code === code);
  return forma ? forma.label : (code || '—');
}

// Renderers dos widgets de Insights.
// Regra-mãe: só exibem valores já calculados pelo backend (state.insights.*),
// toleram payload vazio e nunca lançam exceção.

function renderOccupancy() {
  const node = el('dbOccupancyWidget');
  if (!node) return;
  const occ = state.insights.occupancy;
  if (!occ) {
    node.innerHTML = emptyState('Ocupação ainda não carregada.');
    return;
  }

  const range = occ.range || {};
  if (range.from && range.to) {
    setText('dbOccRange', `${safeDDMM(range.from)} a ${safeDDMM(range.to)}`);
  }

  if (!Object.hasOwn(occ, 'realizada')) {
    node.innerHTML = emptyState(atualizandoOcupacao);
    return;
  }

  const realizada = occ.realizada && resumoOcupacao(occ.realizada);
  const futura = occ.rangePrevisto;
  const periodoPrevisto = futura && (safeDDMM(futura.from)
    + (futura.horarioInicio ? ' às ' + futura.horarioInicio : '') + ' até ' + safeDDMM(futura.to));

  const profRows = topRows(occ.porProfissional, p => `
    <div class="row">
      <span>${escapeHtml(p.profissionalNome || findProfissionalNome(p.profissionalId))}</span>
      <b>${escapeHtml(ocupacaoPctTxt(p.preenchimentoGradePct))}</b>
    </div>
  `, 'Sem dados por profissional.');

  const buracos = safeArray(occ.buracos).slice(0, 3);
  const buracosHtml = buracos.length
    ? buracos.map(b => `
        <div class="row">
          <span>${escapeHtml(safeDDMM(b.data))} ${escapeHtml(b.inicio || '')}-${escapeHtml(b.fim || '')}</span>
          <b>${escapeHtml(b.profissionalNome || findProfissionalNome(b.profissionalId))}</b>
        </div>
      `).join('')
    : '';

  node.innerHTML = `
    ${realizada ? `<div class="row"><strong>Ocupação realizada</strong><b>${escapeHtml(realizada.valor)}</b></div>
      <p class="dash-desempenho-nota">${escapeHtml(safeDDMM(occ.realizada.de) + ' a ' + safeDDMM(occ.realizada.ate))} · ${escapeHtml(realizada.base)}</p>
      ${detalheOcupacao(occ.realizada)}` : ''}
    ${futura ? `<div class="row"><span>Ocupação prevista</span><b>${escapeHtml(ocupacaoPctTxt(occ.ocupacaoPrevistaPct))}</b></div>
      <p class="dash-desempenho-nota">${escapeHtml(periodoPrevisto)} · ${escapeHtml(minutosTxt(occ.minutosPrevistos) + ' reservados para ' + minutosTxt(occ.minutosDisponiveisPrevistos) + ' disponíveis')}</p>` : ''}
    <h4 class="insight-subtitle">Grade ocupada por compromissos</h4>
    <div class="row"><span>Atendimentos e reservas</span><b>${escapeHtml(ocupacaoPctTxt(occ.preenchimentoGradePct))}</b></div>
    <p class="dash-desempenho-nota">${escapeHtml(minutosTxt(occ.minutosGradeOcupada) + ' na grade de ' + minutosTxt(occ.minutosDisponiveis) + ' disponíveis')}</p>
    <h4 class="insight-subtitle">Grade ocupada por profissional</h4>
    ${profRows}
    ${buracosHtml ? `<h4 class="insight-subtitle">Horários livres para reservar</h4>${buracosHtml}` : ''}
  `;
}

function renderMoney() {
  const node = el('dbMoneyWidget');
  if (!node) return;
  const cf = state.insights.cashflow;
  if (!cf) {
    node.innerHTML = emptyState('Fluxo de caixa ainda não carregado.');
    return;
  }

  const formasHtml = topRows(cf.porForma, f => `
    <div class="row">
      <span>${escapeHtml(formaLabel(f.formaCode))}</span>
      <b>${centsToBRL(safeNumber(f.liquidoCentavos))}</b>
    </div>
  `, 'Sem recebíveis por forma.');

  const proximas = safeArray(cf.curva).filter(c => safeNumber(c.liquidoCentavos) > 0).slice(0, 3);
  const curvaHtml = proximas.length
    ? proximas.map(c => `
        <div class="row">
          <span>${escapeHtml(safeDDMM(c.data))}</span>
          <b>${centsToBRL(safeNumber(c.liquidoCentavos))}</b>
        </div>
      `).join('')
    : '';

  node.innerHTML = `
    <div class="row"><span>Acumulado 7 dias</span><b>${centsToBRL(safeNumber(cf.acumulado7dCentavos))}</b></div>
    <div class="row"><span>Acumulado 30 dias</span><b>${centsToBRL(safeNumber(cf.acumulado30dCentavos))}</b></div>
    ${curvaHtml ? `<h4 class="insight-subtitle">Próximas entradas</h4>${curvaHtml}` : ''}
    <h4 class="insight-subtitle">Líquido por forma</h4>
    ${formasHtml}
  `;
}

function renderMargin() {
  const node = el('dbMarginWidget');
  if (!node) return;
  const margin = state.insights.margin;
  if (!margin) {
    node.innerHTML = emptyState('Margem ainda não carregada.');
    return;
  }

  const servicosHtml = topRows(margin.porServico, s => `
    <div class="row">
      <span>${escapeHtml(s.servicoNome || '—')} (${pctText(s.margemPct)})</span>
      <b>${centsToBRL(safeNumber(s.receitaEmpresaCentavos))}</b>
    </div>
  `, 'Sem dados por serviço.');

  const profHtml = topRows(margin.porProfissional, p => `
    <div class="row">
      <span>${escapeHtml(findProfissionalNome(p.profissionalId) || p.profissionalNome || '—')}</span>
      <b title="Produção em serviços">${centsToBRL(safeNumber(p.producaoCentavos))} · salão ${centsToBRL(safeNumber(p.receitaEmpresaCentavos))}</b>
    </div>
  `, 'Sem dados por profissional.');

  // Quanto cada forma de pagamento custou de taxa no período.
  const formasHtml = topRows(margin.porForma, f => {
    const bruto = safeNumber(f.valorCentavos); const taxa = safeNumber(f.taxaCentavos);
    const pct = bruto > 0 ? (taxa * 100 / bruto).toFixed(2).replace('.', ',') : '0,00';
    return `<div class="row" data-forma-taxa="${escapeHtml(f.formaCode)}"><span>${escapeHtml(formaLabel(f.formaCode))} (taxa ${pct}%)</span><b>${centsToBRL(bruto - taxa)}</b></div>`;
  }, 'Sem pagamentos no período.');

  setText('dbMarginRange', periodoCurto());
  node.innerHTML = `
    <div class="row"><span>Ticket médio (${escapeHtml(periodoCurto())})</span><b>${Number.isFinite(margin.ticketMedioCentavos) ? centsToBRL(margin.ticketMedioCentavos) : 'Sem comandas válidas'}</b></div>
    <h4 class="insight-subtitle">Top serviços</h4>
    ${servicosHtml}
    <h4 class="insight-subtitle">Por profissional (produção · o que fica no salão)</h4>
    ${profHtml}
    <h4 class="insight-subtitle">Líquido por forma de pagamento</h4>
    ${formasHtml}
  `;
}

function renderPeople() {
  const node = el('dbPeopleWidget');
  if (!node) return;
  const ret = state.insights.retention;
  if (!ret) {
    node.innerHTML = emptyState('Retenção ainda não carregada.');
    return;
  }

  const novosPct = ret.novosRetencao && ret.novosRetencao.pct;

  const chamarHtml = topRows(ret.quemChamar, c => {
    const nome = escapeHtml(c.nome || '—');
    const dias = safeNumber(c.diasDesdeUltima, null);
    const detalhe = [c.risco ? escapeHtml(c.risco) : '', dias !== null ? `${dias}d` : ''].filter(Boolean).join(' · ');
    const link = c.whatsapp ? ` <a href="${waLink(c.whatsapp, `Oi ${c.nome || ''}! Sentimos sua falta, vamos agendar um horário?`)}" target="_blank" rel="noopener">WhatsApp</a>` : '';
    return `<div class="row"><span>${nome}</span><b>${detalhe}${link}</b></div>`;
  }, 'Ninguém para chamar agora.');

  const candidatos = sessionPode('painel:financeiro') ? safeArray(ret.assinaturaCandidatos).slice(0, 5) : [];
  const candidatosHtml = candidatos.length
    ? candidatos.map(c => `<div class="row"><span>${escapeHtml(c.nome || '—')}</span><b>${safeNumber(c.visitas180d)} visitas · ${centsToBRL(safeNumber(c.gastoMensalMedioCentavos))}/mês</b></div>`).join('')
    : '';

  node.innerHTML = `
    <div class="row"><span>Taxa de rebooking</span><b>${pctText(ret.rebookingRatePct)}</b></div>
    <div class="row"><span>Retenção de novos</span><b>${pctText(novosPct)}</b></div>
    <h4 class="insight-subtitle">Quem chamar</h4>
    ${chamarHtml}
    ${candidatosHtml ? `<h4 class="insight-subtitle">Candidatos a assinatura</h4>${candidatosHtml}` : ''}
  `;
}

function setWidgetError(id, msg) {
  const node = el(id);
  if (node) node.innerHTML = `<div class="insight-empty error" style="color:var(--danger)">${escapeHtml(msg)}</div>`;
}

async function loadOccupancy(from, to) {
  const node = el('dbOccupancyWidget');
  if (node) node.innerHTML = loadingState();
  try {
    const occ = await getInsightsOccupancy(from, to);
    if (!mesmoPeriodo(from, to)) return;
    state.insights.occupancy = occ; state.insights.occupancyErro = null;
    renderOccupancy();
    renderActionStrip();
  } catch(err) {
    if (!mesmoPeriodo(from, to)) return;
    state.insights.occupancyErro = err.message;
    renderFaces();
    setWidgetError('dbOccupancyWidget', 'Erro Occupancy: ' + err.message);
  }
}

// Detalhe da folha Dinheiro (D-093: só ao abrir). Devolve false no erro: a próxima abertura tenta de novo.
async function loadMargin(from, to) {
  const node = el('dbMarginWidget');
  if (node) node.innerHTML = loadingState();
  setText('dbMarginRange', periodoCurto()); // o período pedido, mesmo se a resposta falhar
  try {
    const margin = await getInsightsMargin(from, to);
    if (!mesmoPeriodo(from, to)) return true;
    state.insights.margin = margin;
    renderMargin();
    return true;
  } catch(err) {
    if (!mesmoPeriodo(from, to)) return true;
    setWidgetError('dbMarginWidget', 'Não foi possível carregar a margem: ' + err.message + '. Feche e abra a folha para tentar de novo.');
    return false;
  }
}

async function loadCashflow() {
  const node = el('dbMoneyWidget');
  if (node) node.innerHTML = loadingState();
  try {
    state.insights.cashflow = await getInsightsCashflow(30);
    renderMoney();
    return true;
  } catch(err) {
    setWidgetError('dbMoneyWidget', 'Não foi possível carregar os recebíveis: ' + err.message + '. Feche e abra a folha para tentar de novo.');
    return false;
  }
}

// D-093: o "attach" (cesta de produtos) saiu da abertura do Painel: nenhum bloco do Painel o mostra; o
// checkout busca quando precisa (checkout.js).
// `fonte` (D-096): a parte da retenção do resumo do Painel; sem ela, a rota própria.
async function loadRetention(fonte = null) {
  const node = el('dbPeopleWidget');
  if (node) node.innerHTML = loadingState();
  const dia = hojeNoSalao(); // o dia do pedido, não o da resposta
  const sessao = state.session;
  try {
    const dados = await (fonte || getInsightsRetention());
    if (state.session !== sessao) return;
    state.insights.retention = dados;
    state.insights.retentionErro = null; state.insights.retentionDia = dia; state.insights.retentionSessao = sessao;
    renderPeople();
    renderActionStrip();
  } catch(err) {
    // D-096: a face Clientes diz o motivo em vez de ficar em "Carregando…" ou com o número da abertura anterior.
    if (state.session !== sessao) return;
    state.insights.retention = null; state.insights.retentionSessao = null; state.insights.retentionErro = err.message;
    renderFaces(); renderActionStrip();
    setWidgetError('dbPeopleWidget', 'Erro Retention: ' + err.message);
  }
}

// Cota-parte do mês do Painel (Lei do Salão-Parceiro): só gestão.
async function loadCotaParte() {
  const panel = el('dbCotaPartePanel');
  const node = el('dbCotaParteWidget');
  if (!panel || !node) return;
  const mes = mesDoPainel(); // conta mensal: o mês do fim do período (D-092)
  panel.classList.remove('hidden');
  node.innerHTML = loadingState();
  try {
    const r = await api(`/relatorios/cota-parte?mes=${mes}`);
    if (mes !== mesDoPainel()) return true;
    const linha = (rotulo, v) => `<div class="cota-linha"><span>${escapeHtml(rotulo)}</span><b>${centsToBRL(v)}</b></div>`;
    node.innerHTML = `
      ${r.salaoParceiro ? '' : '<p class="body-sm text-tertiary">Regime de salão-parceiro desligado no cadastro da empresa.</p>'}
      ${linha('Cota-parte do salão', r.cotaParteSalaoCentavos)}
      ${linha('Cota-parte dos profissionais', r.cotaParteProfissionaisCentavos)}
      ${r.profissionais.map(p => linha(`· ${p.nome}`, p.cotaParteCentavos)).join('')}
      <p class="body-sm text-tertiary">${r.comandas} comanda(s) em ${escapeHtml(mes)}. Confirme o enquadramento com seu contador.</p>`;
    return true;
  } catch (err) {
    if (mes !== mesDoPainel()) return true;
    setWidgetError('dbCotaParteWidget', 'Não foi possível carregar a cota-parte: ' + err.message + '. Feche e abra a folha para tentar de novo.');
    return false;
  }
}

// Linhas do mês para o contador (apoio à NFS-e; o sistema não emite nota).
async function exportarParaContador() {
  const msg = el('exportarContadorMsg');
  const mes = mesDoPainel(); // o mesmo mês da cota-parte na tela
  const botao = el('btnExportarContador');
  msg.textContent = 'Gerando arquivo…';
  botao.disabled = true;
  try {
    const r = await api(`/relatorios/servicos-prestados?mes=${mes}`);
    if (!r.linhas.length) { msg.textContent = 'Nenhuma comanda fechada neste mês.'; return; }
    const csv = toCsv(
      ['Data', 'Lançamento', 'Comanda', 'Tipo', 'Descrição', 'Profissional', 'Quantidade', 'Valor (R$)', 'Cota-parte profissional (R$)', 'Cota-parte salão (R$)', 'ID do profissional'],
      r.linhas.map(l => [l.data, l.lancamento, l.comandaId, l.tipo, l.descricao, l.profissional, l.quantidade, csvMoeda(l.valorCentavos), csvMoeda(l.cotaParteProfissionalCentavos), csvMoeda(l.cotaParteSalaoCentavos), l.profissionalId || ''])
    );
    baixarArquivo(`servicos-prestados-${mes}.csv`, csv);
    msg.textContent = `${r.linhas.length} linha(s) exportada(s). Total ${centsToBRL(r.totais.valorCentavos)}.`;
  } catch (err) {
    msg.textContent = err.message;
  } finally {
    botao.disabled = false;
  }
}

// Piloto — 4 números (auditoria 2026-11 §4): só gestão. Definições no backend
// (engines/insights/piloto.js); aqui só exibe.
const PILOTO_KPIS = [
  ['taxaFalta', 'Taxa de falta'],
  ['reagendamentoCheckout', 'Reagendamento no checkout'],
  ['retornoClienteNovo', 'Retorno do cliente novo'],
  ['confirmacaoPrevia', 'Confirmação prévia (agenda de hoje)'],
  ['taxaCancelamento', 'Taxa de cancelamento'],
  ['fidelizacao', 'Fidelização (3+ visitas em 12 meses)']
];

function faixaPiloto(ref) {
  // D-065: o servidor não manda faixa de mercado não verificada; a comparação é com o próprio salão.
  if (!ref || !ref.media) return 'Compare com o histórico do salão' + (ref && ref.melhorQuando === 'menor' ? ' (menor é melhor)' : ref ? ' (maior é melhor)' : '');
  const f = r => (r.max == null ? `${r.min}%+` : `${r.min}–${r.max}%`);
  return `Referência: média ${f(ref.media)}${ref.topo ? `, topo ${f(ref.topo)}` : ''}${ref.melhorQuando === 'menor' ? ' (menor é melhor)' : ''}`;
}

// Janela de retorno escolhida no painel (60, 90 ou 120 dias); lembrada só neste aparelho.
const JANELAS_RETORNO = ['60', '90', '120'];
function janelaRetorno() {
  const sel = el('dbRetornoDias');
  return sel && JANELAS_RETORNO.includes(sel.value) ? sel.value : '60';
}

async function loadPiloto() {
  const panel = el('dbPilotoPanel');
  const node = el('dbPilotoWidget');
  if (!panel || !node) return;
  const { from, to } = insightRange();
  const janela = janelaRetorno();
  const vale = () => mesmoPeriodo(from, to) && janela === janelaRetorno();
  panel.classList.remove('hidden');
  node.innerHTML = loadingState();
  try {
    const r = await api(`/relatorios/piloto?de=${from}&ate=${to}&retornoDias=${janela}`);
    if (!vale()) return true;
    node.innerHTML = PILOTO_KPIS.map(([chave, rotulo]) => {
      const k = r[chave];
      const valor = k.taxa == null ? 'sem dados suficientes' : `${String(k.taxa).replace('.', ',')}%`;
      const extra = (k.emMaturacao ? ` · ${k.emMaturacao} em maturação` : '') + (k.mediaVisitas != null ? ` · média de ${String(k.mediaVisitas).replace('.', ',')} visitas` : '');
      // Retorno de clientes novos: com quem voltaram (D-028).
      const c = chave === 'retornoClienteNovo' ? k.categorias : null;
      const categorias = c && k.denominador > 0
        ? `<p class="body-sm text-tertiary" data-retorno-categorias>Voltaram com o mesmo profissional: ${c.voltouMesmoProfissional} · com outro: ${c.voltouOutroProfissional}${c.voltouSemInfoProfissional ? ` · sem profissional registrado: ${c.voltouSemInfoProfissional}` : ''} · não voltaram: ${c.naoVoltou}</p>`
        : '';
      const nome = chave === 'retornoClienteNovo' ? `${rotulo} (${k.janelaDias} dias)` : rotulo;
      return `<div class="cota-linha" data-kpi="${chave}"><span>${escapeHtml(nome)}</span><b>${escapeHtml(valor)}</b></div>
        <p class="body-sm text-tertiary">${k.numerador}/${k.denominador}${escapeHtml(extra)} · ${escapeHtml(faixaPiloto(k.referencia))}</p>${categorias}`;
    }).join('') + `<p class="body-sm text-tertiary">Período ${escapeHtml(formatDDMM(r.periodo.de))} a ${escapeHtml(formatDDMM(r.periodo.ate))}.</p>`;
    return true;
  } catch (err) {
    if (!vale()) return true;
    setWidgetError('dbPilotoWidget', 'Não foi possível carregar os indicadores: ' + err.message + '. Feche e abra a folha para tentar de novo.');
    return false;
  }
}

async function atualizarInsights(atual, resumo = null) {
  state.insights.loading = true;
  state.insights.error = null;
  
  const status = el('dashboardInsightsStatus');
  if (status) status.innerHTML = '<p class="body-sm text-tertiary">Atualizando indicadores…</p>';
  renderActionStrip();

  const { from, to } = insightRange();

  // Carregamento independente - Progressive Rendering
  // Não trava a UI num Promise.all bloqueante.
  // Margem e caixa são relatório gerencial (RBAC: admin/gestor). Recepção vê o operacional.
  const financeiro = sessionPode('painel:financeiro');
  if (!financeiro) {
    for (const id of ['dbMarginWidget', 'dbMoneyWidget']) {
      const node = el(id);
      if (node) node.innerHTML = '<div class="widget-restrito">Disponível para administração e gestão.</div>';
    }
  }
  // D-093: na abertura, só o que as faces mostram (Agenda e Clientes/Precisa de você). Margem, recebíveis,
  // cota-parte, indicadores de clientes e pagamentos são detalhe de folha (painelSobDemanda.js).
  await Promise.allSettled([
    loadOccupancy(from, to),
    loadRetention(resumo && resumo.retencao)
  ]);

  if (!atual()) return;
  state.insights.loading = false;
  state.insights.updatedAt = new Date().toLocaleTimeString('pt-BR');
  setText('dashUpdatedAt', state.insights.updatedAt);
  renderFaces();

  if (status) {
    status.innerHTML = '';
    renderActionStrip();
  }
}

let atualizacaoPainel = 0;

// D-092: trocar o período no topo recarrega só o que depende dele. A face da Agenda (ocupação) aqui; o
// Cockpit e a composição em cockpit.js. Retenção, recebíveis, oportunidades, pagamentos, ritmo e caixa são de hoje.
async function atualizarPeloPeriodo() {
  if (!state.session || state.activeTab !== 'dashboard' || !sessionPode('painel:operacional')) return;
  const { from, to } = insightRange();
  // D-093: margem, cota-parte e indicadores de clientes ficam para quando a folha abrir (a chave mudou).
  state.insights.occupancy = null; state.insights.occupancyErro = null;
  renderFaces();
  await Promise.all([loadOccupancy(from, to), atualizarDecisaoRendimento('painelDecisaoRendimento', '/painel/metricas', from, to)]);
  if (mesmoPeriodo(from, to)) renderFaces();
}

// Detalhe da folha Dinheiro (D-093: só ao abrir). Carregando e erro aparecem dentro da folha.
async function atualizarPagamentosERepasses() {
  const sessao = state.session;
  const atual = () => state.session === sessao && sessionPode('painel:financeiro');
  for (const id of ['dbPagamentos', 'dbRepasses']) { const n = el(id); if (n) n.innerHTML = loadingState(); }
  try {
    const dash = await api('/dashboard?visao=painel');
    if (atual()) renderPagamentosERepasses(dash);
    return true;
  } catch (err) {
    if (!atual() || err instanceof StaleContextError) return true;
    for (const id of ['dbPagamentos', 'dbRepasses']) setWidgetError(id, 'Não foi possível carregar pagamentos e repasses: ' + err.message + '. Feche e abra a folha para tentar de novo.');
    return false;
  }
}

export async function atualizarDashboard() {
  const atualizacao = ++atualizacaoPainel;
  const sessao = state.session;
  const atual = () => atualizacao === atualizacaoPainel && state.session === sessao && state.activeTab === 'dashboard';
  const financeiro = sessionPode('painel:financeiro');
  pintarEscopos();
  atualizarCartoes();
  const dobraRepasses = el('dobraRepasses');
  if (dobraRepasses) dobraRepasses.hidden = !financeiro;
  // Blocos de gestão que a folha mostra ao carregar (D-093): sem a permissão, ficam escondidos.
  if (!financeiro) for (const id of ['dbCotaPartePanel', 'dbPilotoPanel']) el(id)?.classList.add('hidden');
  painelRecarregou(); // D-093: o detalhe guardado das folhas vale até aqui
  // D-096: Clientes e "Precisa de você" abrem com o resumo (a retenção calculada uma vez no servidor).
  const resumo = sessionPode('painel:operacional') ? pedirResumoDoPainel() : null;
  await Promise.all([
    atualizarInsights(atual, resumo),
    atualizarDecisaoRendimento('painelDecisaoRendimento', '/painel/metricas', periodoPainel().inicio, periodoPainel().fim),
    atualizarOportunidades(atual, resumo && resumo.oportunidades)
  ]);
}

// D-093: o que cada folha busca ao abrir. A chave diz quando o guardado deixa de valer (período, mês).
// Quem não tem painel:financeiro não chama nada disso (os blocos são de gestão).
function registrarDetalhesDoPainel() {
  const gestao = fn => () => (sessionPode('painel:financeiro') ? fn() : true);
  const periodo = () => { const { from, to } = insightRange(); return from + '|' + to; };
  registrarDetalhe('margem', { folhas: ['folhaDinheiro'], chave: periodo, carregar: gestao(() => { const { from, to } = insightRange(); return loadMargin(from, to); }) });
  registrarDetalhe('recebiveis', { folhas: ['folhaDinheiro'], carregar: gestao(loadCashflow) });
  registrarDetalhe('cotaParte', { folhas: ['folhaDinheiro'], chave: mesDoPainel, carregar: gestao(loadCotaParte) });
  registrarDetalhe('repasses', { folhas: ['folhaDinheiro'], carregar: gestao(atualizarPagamentosERepasses) });
  registrarDetalhe('piloto', { folhas: ['folhaClientes'], chave: () => periodo() + '|' + janelaRetorno(), carregar: gestao(loadPiloto) });
}

// Virou o dia com o app aberto: redesenha com o que já existe (sem consultar) para o que é de ontem não passar por hoje.
// Confere na meia-noite e no máximo a cada minuto: o temporizador longo não conta o tempo em que o computador dormiu.
let diaDaFaixa = null;
function conferirDia() { if (state.session && diaDaFaixa && diaDaFaixa !== hojeNoSalao()) renderActionStrip(); }
function esperarMeiaNoite() { setTimeout(() => { conferirDia(); esperarMeiaNoite(); }, Math.min(60, 86401 - agoraNoSalao().segundos) * 1000); }

// O Painel atualiza ao abrir a aba (app.js → showTab) e depois de fechar comanda ou estornar (D-089: sem botão).
export function initDashboard() {
  el('btnExportarContador')?.addEventListener('click', exportarParaContador);
  const janela = el('dbRetornoDias');
  if (janela) {
    try { const salvo = localStorage.getItem('hopeos.retornoDias'); if (JANELAS_RETORNO.includes(salvo)) janela.value = salvo; } catch (_) { /* sem armazenamento: fica 60 */ }
    janela.addEventListener('change', () => {
      try { localStorage.setItem('hopeos.retornoDias', janela.value); } catch (_) { /* segue sem lembrar */ }
      recarregarDetalhe('piloto');
    });
  }

  const actions = el('dashboardActionStrip');
  if (actions) {
    actions.addEventListener('click', (ev) => {
      const abrir = ev.target.closest('[data-dashboard-folha]');
      if (abrir) {
        abrirFolha(abrir.dataset.dashboardFolha, { foco: abrir.dataset.dashboardFoco });
        return;
      }
      const btn = ev.target.closest('[data-dashboard-tab]');
      if (!btn) return;
      stateBus.dispatchEvent(new CustomEvent('tab:change', { detail: btn.dataset.dashboardTab }));
    });
  }

  stateBus.addEventListener('gaveta:status', (ev) => { caixaPorPeriodo = ev.detail.situacao !== 'nunca_aberto'; renderActionStrip(); });
  stateBus.addEventListener('caixa:status', (ev) => { caixaHoje = ev.detail; renderActionStrip(); });
  stateBus.addEventListener('painel:periodo', atualizarPeloPeriodo);
  registrarDetalhesDoPainel();
  stateBus.addEventListener('agenda:updated', renderActionStrip);
  document.addEventListener('visibilitychange', conferirDia); // celular dormiu na virada: confere ao voltar
  esperarMeiaNoite();

  stateBus.addEventListener('checkout:closed', () => {
    if (state.activeTab === 'dashboard' && sessionPode('painel:operacional')) atualizarDashboard();
  });
}
