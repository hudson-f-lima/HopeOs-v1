// Cockpit do gestor (D-064): 4 indicadores, "Decidir agora" (alertas com o porquê e a ação),
// ocupação por dia, equipe e simulador. Tudo vem calculado do servidor (GET /cockpit); a tela só
// mostra. Sem número inventado: o que o servidor manda como null aparece como "—" com o motivo.
// Só para quem tem painel:financeiro (receita, margem e assinaturas são dado gerencial).
// D-089: os blocos ficam nas folhas do Painel (indicadores em Dinheiro, "Decidir agora" em Precisa de você,
// dias em Agenda, equipe em Equipe e o simulador no Simulador); cada parte leva [data-ck-parte].
import { api } from '../api.js';
import { state, stateBus, sessionPode, loadWeekAgenda } from '../state.js';
import { escapeHtml, centsToBRL, hojeNoSalao, startOfWeek, todayStr, addDays, showBanner } from '../utils.js';
import {
  atualizandoOcupacao, detalheOcupacao, minutosTxt, notaEscalaHistorica, ocupacaoPctTxt, resumoOcupacao, temOcupacaoRealizada
} from './ocupacao.js';
import { abrirFolha, fecharFolhas } from './painelBento.js';
import { abrirFicha } from './cadastros.js';
import { abrirGanhosDoProfissional } from './ganhos.js';
import { mesAtual, mesDoPainel } from './painelPeriodo.js';

const el = id => document.getElementById(id);
let dados = null;
let pedido = 0; // descarta a resposta de um período que já foi trocado
let mesPedido = null; // o Cockpit é mensal: trocar o período dentro do mesmo mês não consulta de novo

// O #cockpit (indicadores do mês) e as outras partes espalhadas pelas folhas aparecem juntos.
function mostrarPartes(mostrar) {
  for (const parte of [el('cockpit'), ...document.querySelectorAll('[data-ck-parte]')]) parte?.classList.toggle('hidden', !mostrar);
}
const avisarPainel = detalhe => stateBus.dispatchEvent(new CustomEvent('cockpit:dados', { detail: detalhe }));

const num = v => String(v).replace('.', ',');
const pctTxt = v => (v === null || v === undefined ? '—' : num(v) + '%');
const SAUDE = {
  ok: ['Operação sem alertas', 'ck-saude-ok'],
  ok_com_pontos: ['Operação com pontos de atenção', 'ck-saude-pontos'],
  atencao: ['Decisões urgentes', 'ck-saude-atencao']
};
const NIVEL = { alta: 'Urgente', media: 'Importante', info: 'Para saber' };

function card(titulo, valor, linhas, detalhe = '') {
  return '<div class="ck-card"><div class="ck-card-titulo">' + escapeHtml(titulo) + '</div>'
    + '<div class="ck-card-valor">' + escapeHtml(valor) + '</div>'
    + linhas.filter(Boolean).map(l => '<div class="ck-card-linha">' + escapeHtml(l) + '</div>').join('')
    + detalhe + '</div>';
}

const diaMes = iso => iso.slice(8, 10) + '/' + iso.slice(5, 7);
const periodoTxt = (de, ate) => diaMes(de) + ' a ' + diaMes(ate);

function renderCards(d) {
  const f = d.faturamento; const m = d.margem; const om = d.ocupacaoMes; const r = d.recorrencia;
  const ocupacao = resumoOcupacao(om);
  el('ckCards').innerHTML = [
    card('Faturamento do mês', centsToBRL(f.realizadoCentavos), [
      periodoTxt(om.de, om.ate),
      f.metaCentavos ? pctTxt(f.metaPct) + ' da soma das metas cadastradas de faturamento e produtos (' + centsToBRL(f.metaCentavos) + ')' : 'Sem meta cadastrada para o mês',
      d.mesEncerrado ? 'Mês encerrado: sem estimativa até o fim do mês.'
      : f.projecaoCentavos !== null
        ? 'Estimativa linear: ' + centsToBRL(f.projecaoCentavos) + ' até o fim do mês. Sem intervalo de confiança calculado.'
        : 'Estimativa linear indisponível. ' + f.projecaoNota,
      f.variacaoPct !== null ? (f.variacaoPct >= 0 ? '+' : '') + pctTxt(f.variacaoPct) + ' vs. o mesmo período do mês passado' : 'Sem base no mês passado'
    ]),
    card('Margem antes das despesas fixas', m.margemPct === null ? '—' : pctTxt(m.margemPct), [
      f.comandas === 0 ? 'Sem comandas válidas' : centsToBRL(m.margemCentavos) + ' · Parte do salão após comissões, taxas e custos registrados',
      m.taxasPctDoRecebido !== null ? 'Taxas: ' + pctTxt(m.taxasPctDoRecebido) + ' do recebido' + (m.taxasPctAnterior !== null ? ' (mês passado ' + pctTxt(m.taxasPctAnterior) + ')' : '') : null
    ]),
    // Mesmo período e mesma regra do Desempenho do salão (D-071).
    // D-075: o preenchimento da grade aparece no próprio cartão, ao lado da ocupação realizada.
    card('Ocupação realizada', ocupacao.valor, [
      periodoTxt(om.de, om.ate),
      ocupacao.base,
      om.preenchimentoGradePct != null ? 'Preenchimento da grade: ' + ocupacaoPctTxt(om.preenchimentoGradePct) : null
    ], detalheOcupacao(om)),
    card('Recorrência', r.ativos + ' assinante(s) ativo(s)', [
      centsToBRL(r.mrrCentavos) + ' de receita recorrente nominal por mês',
      r.atrasados ? r.atrasados + ' com pagamento atrasado' : 'Nenhum atraso',
      r.churnPct !== null ? 'Cancelamentos no mês: ' + r.canceladasNoMes + ' (' + pctTxt(r.churnPct) + ')' : null
    ])
  ].join('');
}

function renderAlertas(alertas) {
  const box = el('ckAlertas');
  if (!alertas.length) { box.innerHTML = '<p class="empty-state">Nenhuma decisão pendente pelos números de hoje.</p>'; return; }
  box.innerHTML = alertas.map((a, i) => '<article class="ck-alerta ck-alerta-' + escapeHtml(a.nivel) + '">'
    + '<div class="ck-alerta-topo"><span class="ck-nivel">' + escapeHtml(NIVEL[a.nivel] || a.nivel) + '</span>'
    + (a.impactoCentavos ? '<span class="ck-impacto">' + escapeHtml('≈ ' + centsToBRL(a.impactoCentavos)) + '</span>' : '') + '</div>'
    + '<h4>' + escapeHtml(a.titulo) + '</h4><p>' + escapeHtml(a.porque) + '</p>'
    + (a.clientes && a.clientes.length ? '<p class="ck-quem">' + escapeHtml(a.clientes.map(c => c.nome).join(', ')) + '</p>' : '')
    + (a.acao ? '<button type="button" class="btn-secondary" data-ck-acao="' + i + '">' + escapeHtml(a.acao.rotulo) + '</button>' : '')
    + '</article>').join('');
}

const SERIES_DIA = [
  ['Ocupação realizada', 'ck-dia-realizada'],
  ['Preenchimento realizado da grade', 'ck-dia-preenchida']
];

function detalheDoDia(dia, periodo, valores, semHorarioConfiavel) {
  const linhas = [
    ['Ocupação realizada', valores[0] + ' · ' + resumoOcupacao(dia).base],
    ['Preenchimento realizado da grade', valores[1]]
  ];
  if (!semHorarioConfiavel) {
    if (Number.isFinite(dia.minutosForaDaEscala)) linhas.push(['Fora da escala', minutosTxt(dia.minutosForaDaEscala)]);
    if (Number.isFinite(dia.minutosSobrepostos)) linhas.push(['Sobreposição de serviços', minutosTxt(dia.minutosSobrepostos)]);
  }
  const notaParcial = semHorarioConfiavel
    ? 'Cobertura parcial. Horários insuficientes para medir o preenchimento, o tempo fora da escala e a sobreposição.'
    : 'Cobertura parcial. O preenchimento, o tempo fora da escala e a sobreposição consideram os serviços com horário e duração identificados.';
  return '<div class="ck-dia-detalhe"><p class="ck-nota">' + escapeHtml(periodo) + '</p><dl>'
    + linhas.map(([rotulo, valor]) => '<div><dt>' + escapeHtml(rotulo) + '</dt><dd>' + escapeHtml(valor) + '</dd></div>').join('')
    + '</dl>'
    + (dia.coberturaParcial ? '<p class="ck-nota">' + escapeHtml(notaParcial) + '</p>' : '')
    + (dia.proximaDataLivre ? '<button type="button" class="ck-dia-agenda btn-secondary" data-ck-agenda="' + escapeHtml(String(dia.dow)) + '">Ver agenda de '
      + escapeHtml(diaMes(dia.proximaDataLivre)) + '</button>' : '')
    + '</div>';
}

function renderDias(d) {
  if (!temOcupacaoRealizada(d.ocupacao)) {
    el('ckDias').textContent = '';
    el('ckDiasPeriodo').textContent = atualizandoOcupacao;
    return;
  }
  const { de, ate } = d.ocupacao.janela;
  const periodo = periodoTxt(de, ate);
  el('ckDiasPeriodo').textContent = periodo
    + (d.ocupacao.capacidadeHistoricaEstimada ? '. ' + notaEscalaHistorica : '');
  const dias = d.ocupacao.porDia.slice(1).concat(d.ocupacao.porDia.slice(0, 1)); // segunda primeiro
  const max = Math.ceil(Math.max(100, ...dias.map(dia => dia.ocupacaoRealizadaPct ?? 0)) / 50) * 50;
  const legenda = '<div class="ck-dias-legenda">' + SERIES_DIA.map(([rotulo, classe]) =>
    '<span class="' + classe + '">' + rotulo + '</span>').join('') + '</div>';
  const escala = '<div class="ck-dias-escala"><span>Escala</span><span class="ck-dias-eixo"><span>0%</span><span>'
    + escapeHtml(ocupacaoPctTxt(max)) + '</span></span></div>';
  el('ckDias').innerHTML = legenda + escala + dias.map(dia => {
    const semHorarioConfiavel = dia.coberturaParcial && dia.minutosRealizados === dia.minutosSemHorario;
    const medidas = [dia.ocupacaoRealizadaPct, semHorarioConfiavel ? null : dia.preenchimentoGradePct];
    const valores = medidas.map(v => v === null ? 'Sem base' : Number.isFinite(v) ? ocupacaoPctTxt(v) : 'Indisponível');
    const series = SERIES_DIA.map(([, classe], i) => '<span class="ck-dia-serie">'
      + (Number.isFinite(medidas[i]) ? '<meter class="' + classe + '" min="0" max="' + max + '" value="' + medidas[i] + '"></meter>'
        : '<span class="ck-dia-sem-base"></span>')
      + '<b>' + escapeHtml(valores[i]) + '</b></span>').join('');
    const rotulo = [dia.nome, ...SERIES_DIA.map(([serie], i) => serie + ' ' + valores[i])].join('. ');
    return '<details class="ck-dia" name="ck-dias-semana"><summary class="ck-dia-resumo" aria-label="' + escapeHtml(rotulo) + '">'
      + '<span class="ck-dia-nome">' + escapeHtml(dia.nome.slice(0, 3)) + '</span>'
      + '<span class="ck-dia-series" aria-hidden="true">' + series + '</span></summary>'
      + detalheDoDia(dia, periodo, valores, semHorarioConfiavel) + '</details>';
  }).join('');
}

function renderEquipe(d) {
  const { de, ate } = d.ocupacao.janela;
  el('ckEquipePeriodo').textContent = 'Ocupação de ' + periodoTxt(de, ate)
    + (d.ocupacao.capacidadeHistoricaEstimada ? '. ' + notaEscalaHistorica : '');
  el('ckEquipe').innerHTML = d.equipe.length
    ? '<table class="ck-tabela"><thead><tr><th>Profissional</th><th>Ocupação realizada</th><th>Meta do mês</th><th>Na espera</th></tr></thead><tbody>'
      + d.equipe.map(e => '<tr><td>' + escapeHtml(e.nome) + '</td><td>' + escapeHtml(temOcupacaoRealizada(e) ? ocupacaoPctTxt(e.ocupacaoRealizadaPct) : 'Em atualização') + '</td><td>' + escapeHtml(e.metaPct === null ? 'sem meta' : pctTxt(e.metaPct)) + '</td><td>' + escapeHtml(String(e.naEspera)) + '</td></tr>').join('')
      + '</tbody></table>'
    : '<p class="empty-state">Nenhum profissional ativo.</p>';
}

// Simulador: só multiplica as bases que o servidor mandou. Rótulo de estimativa sempre visível.
function simular() {
  const s = dados?.simulador || {};
  const positivo = valor => Number.isFinite(valor) && valor > 0;
  const v = id => Number(el(id).value) / 100;
  const rpm = s.receitaPorMinutoCentavos;
  const linhas = [
    ['ckSimConverter', positivo(s.avulsosFrequentes) && Number.isSafeInteger(s.planoMaisBaratoMensalCentavos) && s.planoMaisBaratoMensalCentavos > 0 ? s.avulsosFrequentes * v('ckSimConverter') * s.planoMaisBaratoMensalCentavos : null, 'sem avulsos frequentes ou sem plano à venda'],
    ['ckSimPreencher', temOcupacaoRealizada(dados?.ocupacao) && positivo(rpm) && positivo(s.minutosOciosos28d) ? (s.minutosOciosos28d * 30 / 28) * v('ckSimPreencher') * rpm : null, temOcupacaoRealizada(dados?.ocupacao) ? 'sem horas livres ou sem receita por minuto' : atualizandoOcupacao],
    ['ckSimFaltas', positivo(rpm) && positivo(s.minutosFalta30d) ? s.minutosFalta30d * v('ckSimFaltas') * rpm : null, 'sem faltas nos últimos 30 dias']
  ];
  for (const [id, valor, semBase] of linhas) {
    const centavos = valor === null ? null : Math.round(valor);
    const disponivel = Number.isSafeInteger(centavos) && centavos >= 0;
    el(id).disabled = !disponivel;
    el(id + 'Val').textContent = el(id).value + '%';
    const prefixo = id === 'ckSimConverter' ? 'Receita recorrente bruta estimada de ' : '+';
    el(id + 'Res').textContent = !disponivel ? 'Dados insuficientes: ' + (!dados ? 'atualize o Painel para tentar novamente' : semBase) : prefixo + centsToBRL(centavos) + '/mês';
  }
}

function irParaGestao(subtab) {
  stateBus.dispatchEvent(new CustomEvent('tab:change', { detail: 'gestao' }));
  setTimeout(() => el(subtab)?.click(), 0);
}

async function executar(acao) {
  if (acao.destino === 'agenda') {
    let dia = acao.data || todayStr();
    if (!acao.data) {
      for (let i = 0; i < 7 && new Date(dia + 'T12:00:00').getDay() !== acao.dow; i++) dia = addDays(dia, 1);
    }
    state.selectedDay = dia;
    state.currentWeekStart = startOfWeek(dia);
    stateBus.dispatchEvent(new CustomEvent('tab:change', { detail: 'agenda' }));
    try { await loadWeekAgenda(); } catch (err) { showBanner('Agenda: ' + err.message, 'error'); }
    return;
  }
  if (acao.destino === 'assinaturas') return irParaGestao('subtabBtnAssinantes');
  if (acao.destino === 'escalas') return irParaGestao('subtabBtnEscalas');
  if (acao.destino === 'regras') return irParaGestao('subtabBtnRegras');
  if (acao.destino === 'financeiro') abrirFolha('folhaDinheiro', { foco: 'dbMarginWidget' });
  if (acao.destino === 'caixa') abrirFolha('folhaCaixa');
}

// D-090: a lista única de "Precisa de você" (painelPrecisa.js) reaproveita a ação de cada alerta.
export { executar as executarAcaoCockpit };

// Sem ocupação atualizada, os alertas que dependem dela não aparecem.
const semAlertaDeOcupacao = r => (temOcupacaoRealizada(r.ocupacao) ? r : {
  ...r, alertas: r.alertas.filter(a => a.id !== 'gargalo_ocupacao' && !a.id.startsWith('profissional_saturado:'))
});

// D-092: mês passado no topo do Painel. Os números do mês (faturamento, margem, ocupação, recorrência, dias,
// equipe) vêm de /cockpit?mes=; o que é de hoje (saúde, "Decidir agora", simulador e quem está na espera)
// continua vindo do Cockpit de hoje.
function juntarHoje(doMes, deHoje) {
  const espera = new Map(deHoje.equipe.map(e => [e.profissionalId, e.naEspera]));
  return {
    ...doMes, saude: deHoje.saude, alertas: deHoje.alertas, simulador: deHoje.simulador,
    equipe: doMes.equipe.map(e => ({ ...e, naEspera: espera.get(e.profissionalId) ?? 0 })),
    hojeOcupacao: deHoje.ocupacao, mesEncerrado: true
  };
}

// ---------- Alertas financeiros acionáveis (Onda 07A, PR 5) ----------
// Só exceções reais (total > 0). Cada linha abre a tela dona em 1 toque: Ficha do Cliente > Conta ou Ganhos.
// Pedido próprio (GET /cockpit/alertas-financeiros): se falhar, o resto do Cockpit continua.
let alertasFin = null;
let pedidoFin = 0;
const dataSP = iso => new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' }).format(new Date(iso));
const TAG = { empresa: 'Rede', unidade: 'Unidade' };

function blocoFin(id, titulo, total, linhas, escopo, itens) {
  return '<article class="ckf-bloco" data-ckf-bloco="' + escapeHtml(id) + '">'
    + '<div class="ckf-topo"><h4>' + escapeHtml(titulo) + '</h4><span class="ckf-tag">' + escapeHtml(TAG[escopo] || escopo) + '</span></div>'
    + '<div class="ckf-valor">' + escapeHtml(centsToBRL(Number(total))) + '</div>'
    + linhas.filter(Boolean).map(l => '<p class="ckf-linha">' + escapeHtml(l) + '</p>').join('')
    + '<ul class="ckf-lista">' + itens.join('') + '</ul></article>';
}
function itemFin(atributo, id, nome, valor, extra = '') {
  return '<li><button type="button" class="ckf-item" ' + atributo + '="' + escapeHtml(id) + '">'
    + '<span class="ckf-nome">' + escapeHtml(nome || '—') + (extra ? ' <small>' + escapeHtml(extra) + '</small>' : '') + '</span>'
    + '<b>' + escapeHtml(centsToBRL(Number(valor))) + '</b></button></li>';
}
function renderAlertasFinanceiros() {
  const box = el('ckAlertasFinanceiros');
  if (!box) return;
  const e = alertasFin;
  if (!e || e.oculto) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  if (e.erro) {
    box.classList.remove('hidden');
    box.innerHTML = '<h3 class="ck-secao" id="ckfTitulo">Atenção financeira</h3><div class="ckf-erro" role="alert"><p>Não foi possível carregar os alertas agora.</p>'
      + '<button type="button" class="btn-secondary ckf-retry" data-ckf-retry>Tentar de novo</button></div>';
    return;
  }
  const a = e.dados || {};
  const blocos = [];
  const f = a.fiado_alto;
  if (f && Number(f.total_centavos) > 0) {
    blocos.push(blocoFin('fiado', 'Fiado em aberto', f.total_centavos, [
      f.total_clientes + (f.total_clientes === 1 ? ' cliente' : ' clientes'),
      f.acima_limite_count ? f.acima_limite_count + ' no limite ou acima dele' : null
    ], f.escopo, f.top.map(c => itemFin('data-ckf-cliente', c.cliente_id, c.nome, c.debt_balance_cents,
      Number(c.credit_limit_cents) > 0 && Number(c.debt_balance_cents) >= Number(c.credit_limit_cents) ? 'no limite' : ''))));
  }
  const c = a.cashback_expirando;
  if (c && Number(c.total_centavos) > 0) {
    blocos.push(blocoFin('cashback', 'Cashback vencendo em até ' + c.janela_dias + ' dias', c.total_centavos, [
      c.total_clientes + (c.total_clientes === 1 ? ' cliente' : ' clientes'),
      c.proximo_vencimento ? 'O primeiro vence em ' + dataSP(c.proximo_vencimento) : null
    ], c.escopo, c.top.map(x => itemFin('data-ckf-cliente', x.cliente_id, x.nome, x.valor_centavos, 'vence ' + dataSP(x.expires_at)))));
  }
  const r = a.passivo_repasse;
  if (r && Number(r.total_centavos) > 0) {
    blocos.push(blocoFin('repasse', 'Repasse a pagar à equipe', r.total_centavos, [
      r.total_profissionais + (r.total_profissionais === 1 ? ' profissional' : ' profissionais')
    ], r.escopo, r.top.map(p => itemFin('data-ckf-prof', p.professional_id, p.nome, p.available_balance_cents))));
  }
  if (!blocos.length) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  box.classList.remove('hidden');
  box.innerHTML = '<h3 class="ck-secao" id="ckfTitulo">Atenção financeira</h3><p class="ckf-nota">Toque num nome para abrir onde se resolve.</p>'
    + '<div class="ckf-blocos">' + blocos.join('') + '</div>';
}
async function atualizarAlertasFinanceiros() {
  const meu = ++pedidoFin;
  if (!state.session || !sessionPode('painel:financeiro')) { alertasFin = { oculto: true }; renderAlertasFinanceiros(); return; }
  try {
    const r = await api('/cockpit/alertas-financeiros');
    if (meu !== pedidoFin) return;
    alertasFin = r && r.alertas_financeiros ? { dados: r.alertas_financeiros } : { oculto: true };
  } catch (err) {
    if (meu !== pedidoFin) return;
    alertasFin = err.status === 403 ? { oculto: true } : { erro: true };
  }
  renderAlertasFinanceiros();
}
function abrirDestinoFinanceiro(ev) {
  if (ev.target.closest('[data-ckf-retry]')) { void atualizarAlertasFinanceiros(); return; }
  const cliente = ev.target.closest('[data-ckf-cliente]');
  if (cliente) { const id = cliente.dataset.ckfCliente; void abrirFicha(m => m.openFichaCliente(id, 'conta')); return; }
  const prof = ev.target.closest('[data-ckf-prof]');
  if (prof) { fecharFolhas({ devolverFoco: false }); abrirGanhosDoProfissional(prof.dataset.ckfProf); }
}

export async function atualizarCockpit() {
  const sec = el('cockpit');
  if (!sec) return;
  const meu = ++pedido;
  if (!state.session || !sessionPode('painel:financeiro')) { mostrarPartes(false); return; }
  mostrarPartes(true);
  dados = null;
  simular();
  void atualizarAlertasFinanceiros();
  el('ckStatus').textContent = 'Calculando…';
  const mes = mesDoPainel();
  const dia = hojeNoSalao(); // o dia em que foi pedido, não o da resposta
  mesPedido = mes;
  const doMesAtual = mes === mesAtual();
  try {
    const [doMes, deHoje] = await Promise.all([
      api(doMesAtual ? '/cockpit' : '/cockpit?mes=' + encodeURIComponent(mes)),
      doMesAtual ? null : api('/cockpit')
    ]);
    if (meu !== pedido || !state.session || !sessionPode('painel:financeiro')) return;
    const resposta = doMesAtual ? doMes : juntarHoje(doMes, deHoje);
    const atualizada = temOcupacaoRealizada(resposta.hojeOcupacao || resposta.ocupacao);
    dados = doMesAtual ? semAlertaDeOcupacao(resposta) : { ...resposta, alertas: semAlertaDeOcupacao(deHoje).alertas };
    const [rotulo, classe] = SAUDE[dados.saude] || SAUDE.ok;
    // Mês passado: a saúde e os alertas são de hoje; o texto diz isso (D-092).
    el('ckStatus').textContent = (doMesAtual ? '' : 'Hoje: ') + (atualizada ? rotulo : atualizandoOcupacao);
    el('ckStatus').className = 'ck-saude' + (atualizada ? ' ' + classe : '');
    renderCards(dados); renderAlertas(dados.alertas); renderDias(dados); renderEquipe(dados); simular();
    avisarPainel({ dados, dia });
  } catch (err) {
    if (meu !== pedido) return;
    dados = null;
    simular();
    avisarPainel({ erro: true });
    el('ckStatus').textContent = 'Não foi possível calcular agora';
    el('ckStatus').className = 'ck-saude ck-saude-atencao';
    el('ckAlertas').innerHTML = '<p class="empty-state">' + escapeHtml(err.message) + '</p>';
  }
}

export function initCockpit() {
  if (!el('cockpit')) return;
  stateBus.addEventListener('painel:periodo', () => { if (state.activeTab === 'dashboard' && mesDoPainel() !== mesPedido) atualizarCockpit(); });
  el('ckAlertasFinanceiros')?.addEventListener('click', abrirDestinoFinanceiro);
  el('ckAlertas').addEventListener('click', ev => {
    const b = ev.target.closest('[data-ck-acao]');
    if (b && dados) executar(dados.alertas[Number(b.dataset.ckAcao)].acao);
  });
  el('ckDias').addEventListener('click', ev => {
    const botao = ev.target.closest('[data-ck-agenda]');
    if (!botao || !dados) return;
    const dia = dados.ocupacao.porDia.find(dia => dia.dow === Number(botao.dataset.ckAgenda));
    if (dia?.proximaDataLivre) executar({ destino: 'agenda', data: dia.proximaDataLivre });
  });
  for (const id of ['ckSimConverter', 'ckSimPreencher', 'ckSimFaltas']) el(id).addEventListener('input', simular);
  simular();
}
