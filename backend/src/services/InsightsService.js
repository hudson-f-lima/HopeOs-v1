// F1.4 — OrquestraService que carrega dados e aplica engines puras

const { SupabaseRepository } = require('../repositories/SupabaseRepository');
const { ticketDoPeriodo, ocupacaoPorProfissionalDia, somarOcupacao } = require('../engines/insights/metricasPeriodo');
const { CAMPOS_AGENDA_PRODUCAO, CAMPOS_COMANDA_PRODUCAO, CAMPOS_ITEM_PRODUCAO } = require('../engines/insights/eventosProducao');
const { carregarVinculosDeProducao, agendamentosLongosAnteriores } = require('../repositories/producaoPeriodo');
const { addDays } = require('../engines/insights/retention');
const occupancy = require('../engines/insights/occupancy');
const cashflow = require('../engines/insights/cashflow');
const margin = require('../engines/insights/margin');
const { executarDiagnosticoCapacidadeHistorica } = require('./CapacityHistoryEndpoint');
const { recebidos } = require('../engines/formasInternas');
const { itensNegativos, gorjetasNegativas, pagamentosNegativos } = require('../engines/EstornoEngine');

// M28.2: projeção de leitura do M13, sem cálculo, acesso a dados ou cache adicional.
// O horário da consulta não comprova atualização nem cobertura histórica da origem.
const FONTES_RAIO_X = {
  faturamento_liquido_cents: ['cents', 'metricasPeriodo.financeiroDoIntervalo'],
  ticket_medio_limpo_cents: ['cents', 'metricasPeriodo.ticketDoPeriodo'],
  rendimento_hora_cents: ['cents', 'metricasPeriodo.baseRendimento'],
  ocupacao_pct: ['percent', 'metricasPeriodo.ocupacaoDoPeriodo']
};

function projetarRaioX(metricas, observadoEm, hoje) {
  const indicadores = Object.fromEntries(Object.entries(FONTES_RAIO_X).map(([campo, [unidade_medida, fonte]]) => {
    const valor = metricas[campo];
    const valido = unidade_medida === 'cents' ? Number.isSafeInteger(valor) : Number.isFinite(valor);
    // Sem prova de cobertura, um zero pode ser ausência de carga. Preserve o campo
    // legado e só exponha o número no contrato novo quando sua leitura for segura.
    const motivo = !valido ? 'sem_base' : valor === 0 ? 'zero_sem_cobertura_comprovada' : 'cobertura_nao_comprovada';
    return [campo, {
      valor: valido && valor !== 0 ? valor : null, unidade_medida, fonte,
      qualidade: { status: 'parcial', cobertura_dias: null, motivo }
    }];
  }));
  return {
    periodo: { ...metricas.periodo, parcial: metricas.periodo.fim >= hoje },
    escopo: metricas.periodo.escopo,
    observado_em: observadoEm.toISOString(), atualizado_em: null,
    indicadores
  };
}

class InsightsService {
  async loadMetricasPeriodo(inicio, fim) {
    const filtro = { empresa_id: this.repo.empresaId };
    const [comandos, comandoItens, estornos, estornoItens, agendamentos, profissionais, empresa] = await Promise.all([
      this.repo.list('comandos', filtro, { campos: CAMPOS_COMANDA_PRODUCAO + ',itens_liquidos_centavos,receita_empresa_centavos,total_recebido_centavos,taxa_total_centavos', ordem: 'id' }),
      this.repo.list('comando_itens', filtro, { campos: CAMPOS_ITEM_PRODUCAO + ',valor_liquido_centavos,receita_empresa_centavos', ordem: 'id' }),
      this.repo.list('comanda_estornos', filtro, { campos: 'id,comando_id,data,tipo,itens_centavos,reembolso_centavos', ordem: 'id' }),
      this.repo.list('comanda_estorno_itens', filtro, { campos: 'id,comando_id,estorno_id,comando_item_id,quantidade,valor_liquido_centavos,comissao_centavos,receita_empresa_centavos,custo_centavos', ordem: 'id' }),
      this.repo.list('agendamentos', filtro, { campos: CAMPOS_AGENDA_PRODUCAO, ordem: 'id' }),
      this.repo.list('profissionais', filtro, { campos: 'id,nome,ativo,horario,escala_publicada_em', ordem: 'id' }),
      this.repo.empresaComEscalaHistorica()
    ]);
    const { metricasDoPeriodo } = require('../engines/insights/metricasPeriodo');
    const { env } = require('../config/env');
    const metricas = metricasDoPeriodo({ comandos, comandoItens, estornos, estornoItens, agendamentos, profissionais, empresa: empresa || {} }, inicio, fim, env.APP_TIMEZONE);
    const { decisionCardM24 } = require('../engines/insights/decisionCardM24');
    const observadoEm = require('../config/clock').agora();
    const hoje = require('../engines/SlotEngine').agoraNoFuso(env.APP_TIMEZONE, observadoEm).data;
    return { ...metricas, decisao_rendimento: decisionCardM24(metricas), raio_x: projetarRaioX(metricas, observadoEm, hoje) };
  }

  constructor(empresaId) {
    if (!empresaId) throw new Error('InsightsService exige empresaId');
    this.repo = new SupabaseRepository(empresaId);
  }

  // O perfil operacional lê somente dados de execução e grade. A previsão
  // considera os minutos restantes no fuso do salão a partir do instante atual.
  async loadOccupancyInsights(dataFrom, dataTo, hoje = dataFrom, minutoAtual = 0) {
    const filtro = { empresa_id: this.repo.empresaId };
    const inicio = addDays(dataFrom, -1);
    const fimRealizado = hoje < dataTo ? hoje : dataTo;
    const [agenda, vendas, profissionais, config] = await Promise.all([
      this.repo.list('agendamentos', filtro, { inicio, fim: addDays(dataTo, 1), ordem: 'id', campos: CAMPOS_AGENDA_PRODUCAO }),
      dataFrom <= fimRealizado ? this.repo.list('comandos', filtro, { inicio, fim: fimRealizado, ordem: 'id', campos: CAMPOS_COMANDA_PRODUCAO }) : [],
      this.repo.list('profissionais', filtro, { ordem: 'id', campos: 'id,nome,ativo,horario,escala_publicada_em' }),
      this.repo.empresaComDisponibilidade()
    ]);
    // D-107: só quem mede dias passados reconstrói a escala pela trilha; a previsão (futuro) usa a de hoje.
    const empresa = (dataFrom <= fimRealizado ? await this.repo.anexarEscalaHistorica(config) : config) || {};
    let agendamentos = agenda;
    let realizadas = [];
    if (dataFrom <= fimRealizado) {
      const fontes = await carregarVinculosDeProducao(this.repo, agenda, vendas, inicio, fimRealizado, { inicio, fim: fimRealizado }, empresa.buffer_min || 0);
      const comandoItens = await this.repo.listDasComandas('comando_itens', fontes.comandos.map(c => c.id), CAMPOS_ITEM_PRODUCAO);
      agendamentos = fontes.agendamentos;
      realizadas = ocupacaoPorProfissionalDia({ ...fontes, comandoItens, profissionais, empresa }, dataFrom, fimRealizado);
    } else {
      const anteriores = await agendamentosLongosAnteriores(this.repo, inicio, empresa.buffer_min || 0);
      agendamentos = agenda.concat(anteriores);
    }
    const entrada = { agendamentos, profissionais, empresa };
    const grade = occupancy.analisarGrade(entrada, dataFrom, dataTo, { realizadas, hoje, minutoAtual });
    const carga = occupancy.totaisGrade(grade);
    const porProf = Map.groupBy(grade, l => l.profissionalId);
    const porProfissional = [...porProf.entries()].map(([id, linhas]) => {
      const t = occupancy.totaisGrade(linhas);
      return {
        profissionalId: id, profissionalNome: linhas[0].profissionalNome,
        preenchimentoGradePct: t.preenchimentoGradePct, minutosGradeOcupada: t.minutosGradeOcupada,
        surPct: t.preenchimentoGradePct, minutosVendidos: t.minutosGradeOcupada, minutosDisponiveis: t.minutosDisponiveis,
        noShowMin: linhas.reduce((total, l) => total + l.noShowMin, 0)
      };
    });
    const inicioPrevisto = hoje > dataFrom ? hoje : dataFrom;
    return {
      range: { from: dataFrom, to: dataTo },
      realizada: dataFrom <= fimRealizado ? { de: dataFrom, ate: fimRealizado, ...somarOcupacao(realizadas) } : null,
      rangePrevisto: inicioPrevisto <= dataTo ? {
        from: inicioPrevisto, to: dataTo, horarioInicio: inicioPrevisto === hoje ? occupancy.minToHHMM(minutoAtual) : '00:00'
      } : null,
      ...occupancy.previsaoDaGrade(grade, hoje, minutoAtual),
      preenchimentoGradePct: carga.preenchimentoGradePct, minutosGradeOcupada: carga.minutosGradeOcupada,
      loadFactorPct: carga.preenchimentoGradePct, minutosVendidos: carga.minutosGradeOcupada,
      minutosDisponiveis: carga.minutosDisponiveis, porProfissional,
      heatmap: occupancy.heatmapDaGrade(grade),
      buracos: occupancy.janelasDaGrade(grade.filter(l => l.data >= hoje)),
      faixas: [
        { max: 25, cor: '#9490a3' },
        { max: 50, cor: '#f59e0b' },
        { max: 75, cor: '#f97316' },
        { max: 100, cor: '#22c55e' }
      ]
    };
  }

  async loadCapacityHistory(dataFrom, dataTo, opcoes = {}) {
    return executarDiagnosticoCapacidadeHistorica(this.repo, dataFrom, dataTo, opcoes);
  }

  async loadMarginInsights(dataFrom, dataTo) {
    // GET /insights/margin?from=YYYY-MM-DD&to=YYYY-MM-DD
    // Só as colunas usadas (sem o JSON `snapshot`) e ordem total, para a paginação não perder linhas.
    // Sem recorte por data: o estorno do período pode ser de venda antiga e precisa do item original.
    // Itens por created_at: a ordem de chegada define o nome exibido e quais serviços aparecem primeiro.
    const filtro = { empresa_id: this.repo.empresaId };
    const [comandoItens, comandoGorjetas, comandoPagamentos, comandos, estornos, estornoItens, estornoPagamentos, estornoGorjetas] = await Promise.all([
      this.repo.list('comando_itens', filtro, { campos: 'id,comando_id,tipo,servico_id,produto_id,profissional_id,descricao,valor_liquido_centavos,total_venda_centavos,total_custo_centavos,lucro_bruto_centavos,comissao_centavos,receita_empresa_centavos', ordem: ['created_at', 'id'] }),
      this.repo.list('comando_gorjetas', filtro, { campos: 'comando_id,profissional_id,valor_liquido_centavos', ordem: 'id' }),
      this.repo.list('comando_pagamentos', filtro, { campos: 'comando_id,forma_code,valor_centavos,taxa_total_centavos', ordem: 'id' }),
      this.repo.list('comandos', filtro, { campos: 'id,data,status,itens_liquidos_centavos', ordem: 'id' }),
      this.repo.list('comanda_estornos', filtro, { campos: 'id,comando_id,data,tipo,itens_centavos', ordem: 'id' }),
      this.repo.list('comanda_estorno_itens', filtro, { campos: 'estorno_id,comando_item_id,quantidade,valor_liquido_centavos,comissao_centavos,receita_empresa_centavos,custo_centavos', ordem: 'id' }),
      this.repo.list('comanda_estorno_pagamentos', filtro, { campos: 'estorno_id,comando_id,forma_code,valor_centavos', ordem: 'id' }),
      this.repo.list('comanda_estorno_gorjetas', filtro, { campos: 'estorno_id,comando_id,profissional_id,valor_bruto_centavos,valor_liquido_centavos', ordem: 'id' })
    ]);
    // Estornos (D-013) entram pela data DO ESTORNO, como linhas negativas.
    const noPeriodo = e => e.data >= dataFrom && e.data <= dataTo;
    const negItens = itensNegativos({ estornos, estornoItens, comandoItens, filtro: noPeriodo });
    const negGorjetas = gorjetasNegativas({ estornos, estornoGorjetas, filtro: noPeriodo });
    // Por forma e reembolso contam só dinheiro (D-146): crédito do cliente e fiado ficam fora.
    const negPagamentos = recebidos(pagamentosNegativos({ estornos, estornoPagamentos, filtro: noPeriodo }));

    // Filtrar por range de datas
    const cmdFiltered = comandos.filter(c => c.data >= dataFrom && c.data <= dataTo);
    const itemFiltered = comandoItens.filter(i => {
      const cmd = comandos.find(c => c.id === i.comando_id);
      return cmd && cmd.data >= dataFrom && cmd.data <= dataTo;
    });
    const gorjetasFiltered = comandoGorjetas.filter(g => {
      const cmd = comandos.find(c => c.id === g.comando_id);
      return cmd && cmd.data >= dataFrom && cmd.data <= dataTo;
    });
    const pagFiltered = recebidos(comandoPagamentos).filter(p => {
      const cmd = comandos.find(c => c.id === p.comando_id);
      return cmd && cmd.data >= dataFrom && cmd.data <= dataTo;
    });

    const itensLiquidos = itemFiltered.concat(negItens);
    // Ticket (D-071): a mesma regra do Desempenho do salão (metricasPeriodo.ticketDoPeriodo). Valor
    // líquido dos itens, sem gorjeta; só as vendas do período e os estornos delas. Antes usava o total
    // recebido (com gorjeta) e todos os reembolsos do período, inclusive de vendas de meses anteriores.
    const reembolsos = negPagamentos.reduce((s, p) => s + p.valor_centavos, 0);
    const ticketMedioCentavos = ticketDoPeriodo({ comandos, estornos }, dataFrom, dataTo).ticketMedioCentavos;

    return {
      metricas_periodo: await this.loadMetricasPeriodo(dataFrom, dataTo),
      porServico: margin.aggregateMarginByServico(itensLiquidos, cmdFiltered),
      porProfissional: margin.aggregateMarginByProfissional(itensLiquidos, gorjetasFiltered.concat(negGorjetas)),
      porProduto: margin.aggregateMarginByProduto(itensLiquidos),
      porForma: margin.aggregateMarginByForma(pagFiltered.concat(negPagamentos)),
      ticketMedioCentavos,
      estornos: {
        quantidade: estornos.filter(noPeriodo).length,
        reembolsoCentavos: -reembolsos
      }
    };
  }

  // GET /insights/cashflow?days=30. Recebíveis de hoje (fuso da empresa) até
  // hoje+days: cada pagamento cai em data da comanda + dias_recebimento da forma;
  // o reembolso de estorno (D-013), na data do estorno. Antes, TODO pagamento da
  // história era projetado a partir de hoje (o dinheiro de meses atrás aparecia
  // como entrada de hoje) e "hoje" era a data UTC.
  // Crédito usado e fiado não são recebíveis (D-146); o fiado entra quando é pago, pelos `recebimentos` de carteira.
  async loadCashflowInsights(days = 30, hoje = new Date().toISOString().slice(0, 10), { recebimentos = [] } = {}) {
    const filtro = { empresa_id: this.repo.empresaId };
    const [pagamentosOriginais, comandos, formasPagamento, estornos, estornoPagamentos] = await Promise.all([
      this.repo.list('comando_pagamentos', filtro, { campos: 'comando_id,forma_code,valor_centavos,taxa_total_centavos', ordem: 'id' }),
      this.repo.list('comandos', filtro, { campos: 'id,data', ordem: 'id' }),
      // Sem ordem: a tabela não tem id, é um cadastro pequeno e a tela mostra as formas na ordem lida.
      this.repo.list('formas_pagamento', filtro, { campos: 'code,dias_recebimento' }),
      this.repo.list('comanda_estornos', filtro, { campos: 'id,data', ordem: 'id' }),
      this.repo.list('comanda_estorno_pagamentos', filtro, { campos: 'estorno_id,comando_id,forma_code,valor_centavos', ordem: 'id' })
    ]);
    const dataComanda = new Map(comandos.map(c => [c.id, String(c.data || '').slice(0, 10)]));
    const dataEstorno = new Map(estornos.map(e => [e.id, String(e.data || '').slice(0, 10)]));
    const originais = recebidos(pagamentosOriginais)
      .filter(p => dataComanda.has(p.comando_id))
      .map(p => ({ ...p, data: dataComanda.get(p.comando_id) }));
    const negativos = recebidos(estornoPagamentos)
      .filter(r => dataEstorno.has(r.estorno_id))
      .map(r => ({ _estorno: true, comando_id: r.comando_id, forma_code: r.forma_code, valor_centavos: -Number(r.valor_centavos || 0), taxa_total_centavos: 0, data: dataEstorno.get(r.estorno_id) }));
    const daCarteira = recebimentos.map(r => ({ forma_code: r.forma_code, valor_centavos: Number(r.amount_cents || 0), taxa_total_centavos: 0, data: String(r.data).slice(0, 10) }));
    const comandoPagamentos = originais.concat(negativos, daCarteira);

    const curva = cashflow.projectCashflow(comandoPagamentos, formasPagamento, hoje, days);
    const acum7d = cashflow.computeAccumulatedCashflow(curva, 7);
    const acum30d = cashflow.computeAccumulatedCashflow(curva, 30);

    // Líquido por forma = o que a curva projeta (mesmo recorte), não o histórico inteiro.
    const porFormaCurva = new Map();
    curva.forEach(d => d.porForma.forEach(f => porFormaCurva.set(f.formaCode, (porFormaCurva.get(f.formaCode) || 0) + f.liquidoCentavos)));
    return {
      curva,
      acumulado7dCentavos: acum7d,
      acumulado30dCentavos: acum30d,
      porForma: formasPagamento.map(f => ({
        formaCode: f.code,
        liquidoCentavos: porFormaCurva.get(f.code) || 0,
        diasRecebimento: f.dias_recebimento || 0
      }))
    };
  }
}

module.exports = { InsightsService };
