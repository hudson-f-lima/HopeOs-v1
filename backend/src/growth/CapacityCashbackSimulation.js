// Simulação pura de cashback sobre capacidade ociosa (HOPE-M11-CAPACITY-SIM-01).
// Sem I/O, relógio, persistência ou regra ativa: nada aqui credita, altera preço, comissão ou ledger.
// Capacidade passada (#246/#249) só ordena faixas; quem declara o horário futuro elegível é o motor de agenda.
const { createAppError } = require('../errors');
const { datasDoPeriodo } = require('../engines/insights/occupancy');
const { calculateEligibleCashback } = require('./CashbackYieldService');

const BPS = 10_000;
const DATA = /^\d{4}-\d{2}-\d{2}$/;
const ESCOPOS_ELEGIVEIS_M11 = new Set(['off_peak_service', 'upsell_addon', 'retail_product_vip']);

const rejeitar = campo => {
  throw createAppError('SIMULACAO_ENTRADA_INVALIDA', `${campo} ausente ou inválido.`, 422, { field: campo });
};
const ausente = v => v === null || v === undefined;
const inteiro = (v, campo, max = Number.MAX_SAFE_INTEGER) =>
  (Number.isSafeInteger(v) && v >= 0 && v <= max ? v : rejeitar(campo));
const inteiroPositivo = (v, campo, max = Number.MAX_SAFE_INTEGER) =>
  (Number.isSafeInteger(v) && v >= 1 && v <= max ? v : rejeitar(campo));
const texto = (v, campo) => (typeof v === 'string' && v.trim() ? v.trim() : rejeitar(campo));
const booleano = (v, campo) => (typeof v === 'boolean' ? v : rejeitar(campo));
const dataValida = v => {
  if (typeof v !== 'string' || !DATA.test(v)) return false;
  const ms = Date.parse(`${v}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === v;
};
const data = (v, campo) => (dataValida(v) ? v : rejeitar(campo));

function lerCenario(cenario, unidadeId) {
  if (!cenario) rejeitar('cenario');
  const taxa = cenario.taxaUnidade || rejeitar('cenario.taxaUnidade');
  const insumo = cenario.custoInsumo || rejeitar('cenario.custoInsumo');
  if (taxa.unidadeId !== unidadeId) rejeitar('cenario.taxaUnidade.unidadeId');
  return {
    bases: {
      precoCheioCentavos: inteiro(cenario.precoCheioCentavos, 'cenario.precoCheioCentavos'),
      comissaoCentavos: inteiro(cenario.comissaoCentavos, 'cenario.comissaoCentavos'),
      taxaUnidadeCentavos: inteiro(taxa.centavos, 'cenario.taxaUnidade.centavos'),
      custoInsumoCentavos: inteiro(insumo.centavos, 'cenario.custoInsumo.centavos'),
      custoInsumoProveniencia: texto(insumo.proveniencia, 'cenario.custoInsumo.proveniencia')
    },
    itemScope: texto(cenario.itemScope, 'cenario.itemScope'),
    isSubscriber: booleano(cenario.isSubscriber, 'cenario.isSubscriber'),
    cashbackFrozen: booleano(cenario.cashbackFrozen, 'cenario.cashbackFrozen')
  };
}

// Campo ausente => sem recomendação (null + motivo). Campo presente e malformado => erro.
function lerPolitica(politica, exigirAmostra) {
  if (!politica) return { motivo: 'SEM_POLITICA' };
  const { regra, validade } = politica;
  const obrigatorios = [
    regra?.rule_type, regra?.eligible_scope, regra?.is_active, regra?.cashback_type,
    regra?.cashback_value_cents_or_bps, regra?.min_margin_floor_bps,
    politica.capAtendimentoCentavos, politica.capPrecoBps,
    politica.orcamentoRemanescenteSimuladoCentavos, validade?.de, validade?.ate
  ];
  if (exigirAmostra) {
    obrigatorios.push(
      politica.janelaMinimaDias,
      politica.amostraMinimaProfissionalDia,
      politica.diasDistintosMinimos
    );
  }
  if (obrigatorios.some(ausente)) return { motivo: 'POLITICA_INCOMPLETA' };

  texto(regra.eligible_scope, 'politica.regra.eligible_scope');
  booleano(regra.is_active, 'politica.regra.is_active');
  inteiro(regra.cashback_value_cents_or_bps, 'politica.regra.cashback_value_cents_or_bps');
  inteiro(regra.min_margin_floor_bps, 'politica.regra.min_margin_floor_bps', BPS);
  inteiro(politica.capAtendimentoCentavos, 'politica.capAtendimentoCentavos');
  inteiro(politica.capPrecoBps, 'politica.capPrecoBps', BPS);
  inteiro(politica.orcamentoRemanescenteSimuladoCentavos, 'politica.orcamentoRemanescenteSimuladoCentavos');
  data(validade.de, 'politica.validade.de');
  data(validade.ate, 'politica.validade.ate');
  if (exigirAmostra) {
    inteiroPositivo(politica.janelaMinimaDias, 'politica.janelaMinimaDias');
    inteiroPositivo(politica.amostraMinimaProfissionalDia, 'politica.amostraMinimaProfissionalDia');
    inteiroPositivo(politica.diasDistintosMinimos, 'politica.diasDistintosMinimos');
  }
  return { politica };
}

function calcular({ bases, itemScope, isSubscriber, cashbackFrozen }, politica) {
  const helper = calculateEligibleCashback({
    fullPriceCents: bases.precoCheioCentavos,
    commissionCents: bases.comissaoCentavos,
    gatewayFeeCents: bases.taxaUnidadeCentavos,
    supplyCostCents: bases.custoInsumoCentavos,
    rule: politica.regra,
    isSubscriber,
    itemScope,
    cashbackFrozen
  });
  const tetos = [
    ['LIMITE_ATENDIMENTO', politica.capAtendimentoCentavos],
    ['LIMITE_PERCENTUAL', Number(BigInt(bases.precoCheioCentavos) * BigInt(politica.capPrecoBps) / BigInt(BPS))],
    ['LIMITE_ORCAMENTO', politica.orcamentoRemanescenteSimuladoCentavos]
  ];

  // Escopo explícito da regra deve pertencer ao contrato M11 e coincidir com cenario.itemScope (fail closed).
  const regraScope = politica.regra.eligible_scope.trim();
  if (helper.raw_cashback_cents !== undefined
    && (!ESCOPOS_ELEGIVEIS_M11.has(regraScope) || regraScope !== itemScope)) {
    return {
      limites: {
        helperCentavos: 0,
        margemMaximaCentavos: null,
        pisoMargemBps: politica.regra.min_margin_floor_bps,
        capAtendimentoCentavos: tetos[0][1],
        capPercentualCentavos: tetos[1][1],
        orcamentoSimuladoCentavos: tetos[2][1]
      },
      recomendacao: null,
      motivos: ['ESCOPO_INCOMPATIVEL']
    };
  }

  const doHelper = Number(helper.cashback_cents);
  const cashback = Math.min(doHelper, ...tetos.map(([, v]) => v));
  const limites = {
    helperCentavos: doHelper,
    // O helper só calcula a margem quando passa pela elegibilidade.
    margemMaximaCentavos: helper.raw_cashback_cents === undefined ? null : Number(helper.max_cashback_by_margin_cents),
    pisoMargemBps: politica.regra.min_margin_floor_bps,
    capAtendimentoCentavos: tetos[0][1],
    capPercentualCentavos: tetos[1][1],
    orcamentoSimuladoCentavos: tetos[2][1]
  };

  if (cashback === 0) {
    let motivo = 'TETO_ZERO';
    // O helper devolve MARGIN_FLOOR_REACHED também quando a própria regra vale zero.
    if (doHelper === 0) motivo = helper.raw_cashback_cents === '0' ? 'VALOR_REGRA_ZERO' : helper.reason;
    else if (politica.orcamentoRemanescenteSimuladoCentavos === 0) motivo = 'ORCAMENTO_ESGOTADO';
    return { limites, recomendacao: null, motivos: [motivo] };
  }

  // M11 pós-pago: preço cobrado (cheio/efetivo) é preservado; cashback entra como custo de benefício separado na margem.
  const margemAntes = bases.precoCheioCentavos - bases.comissaoCentavos
    - bases.taxaUnidadeCentavos - bases.custoInsumoCentavos;
  return {
    limites,
    recomendacao: {
      cashbackCentavos: cashback,
      custoBeneficioCentavos: cashback,
      precoCheioCentavos: bases.precoCheioCentavos,
      precoEfetivoCentavos: Number(helper.preserved_full_price_cents),
      comissaoCentavos: bases.comissaoCentavos,
      margemAntesCentavos: margemAntes,
      margemDepoisCentavos: margemAntes - cashback
    },
    motivos: ['ELEGIVEL', ...tetos.filter(([, v]) => v === cashback && cashback < doHelper).map(([m]) => m)]
  };
}

function preparar(entrada, nivel) {
  const unidadeId = texto(entrada?.escopo?.unidadeId, 'escopo.unidadeId');
  const dataReferencia = data(entrada.dataReferencia, 'dataReferencia');
  const cenario = lerCenario(entrada.cenario, unidadeId);
  const { politica, motivo } = lerPolitica(entrada.politica, nivel === 'inteligente');
  const validade = politica ? { de: politica.validade.de, ate: politica.validade.ate } : null;
  const resultado = {
    simulacao: true,
    auto_executavel: false,
    nivel,
    escopo: { tipo: 'unidade', unidadeId },
    periodos: { dataReferencia, validade, historico: null },
    bases: cenario.bases,
    limites: null,
    recomendacao: null,
    motivos: []
  };
  let bloqueio = motivo || null;
  if (!bloqueio && (dataReferencia < validade.de || dataReferencia > validade.ate)) bloqueio = 'FORA_DA_VALIDADE';
  if (bloqueio) resultado.motivos = [bloqueio];
  return { resultado, cenario, politica, bloqueio, unidadeId, dataReferencia };
}

function simularCashbackEssencial(entrada) {
  const { resultado, cenario, politica, bloqueio } = preparar(entrada, 'essencial');
  return bloqueio ? resultado : { ...resultado, ...calcular(cenario, politica) };
}

function bloqueioHistorico(historico, { unidadeId, dataReferencia, politica }) {
  const { periodo, diagnostico, porDiaSemanaFaixaHora } = historico || {};
  if (!diagnostico || !Array.isArray(porDiaSemanaFaixaHora) || !dataValida(periodo?.de) || !dataValida(periodo?.ate)) {
    return 'QUALIDADE_INDISPONIVEL';
  }
  if (diagnostico.escopo !== 'unidade'
    || diagnostico.escopoUnidade !== unidadeId
    || diagnostico.contratoUnidadeConfiavel !== true
    || diagnostico.unidadeInferida !== false
    || diagnostico.ausenciaUnidade !== false) {
    return 'UNIDADE_NAO_CONFIAVEL';
  }
  if (periodo.ate >= dataReferencia) return 'HISTORICO_NAO_PASSADO';
  if (datasDoPeriodo(periodo.de, periodo.ate).length < politica.janelaMinimaDias) return 'JANELA_INSUFICIENTE';
  return null;
}

function avaliarFaixa({ diaSemana, D, F, R, observacoes, diasComDados, diagnostico }, politica, periodo) {
  if (!Number.isSafeInteger(D) || !Number.isSafeInteger(F) || F > D) return { motivo: 'QUALIDADE_INDISPONIVEL' };
  if (D <= 0 || F <= 0) return { motivo: 'SEM_OCIOSIDADE' };
  if (!Number.isSafeInteger(R) || R < 0) return { motivo: 'R_DESCONHECIDO' };
  if (R > F || !diagnostico) return { motivo: 'QUALIDADE_INDISPONIVEL' };
  if (diagnostico.escalaEstimada !== false) return { motivo: 'ESCALA_NAO_COMPROVADA' };
  if (diagnostico.coberturaIncompleta !== false || diagnostico.ausenciaHora !== false
    || diagnostico.ausenciaUnidade !== false || diagnostico.reservavelDisponivel !== true) {
    return { motivo: 'QUALIDADE_INDISPONIVEL' };
  }
  if (R === 0) return { motivo: 'SEM_RESERVAVEL' };
  // Dias distintos vêm exclusivamente de fonte comprovada; nunca inferir a partir de observacoes agregadas.
  if (diagnostico.diasDistintosComprovados !== true || !Array.isArray(diasComDados)) {
    return { motivo: 'DIAS_DISTINTOS_INDISPONIVEIS' };
  }
  if (!Number.isSafeInteger(observacoes) || observacoes < 0) return { motivo: 'QUALIDADE_INDISPONIVEL' };
  const diasUnicos = new Set();
  for (const d of diasComDados) {
    if (!dataValida(d) || d < periodo.de || d > periodo.ate
      || new Date(`${d}T00:00:00Z`).getUTCDay() !== diaSemana) {
      return { motivo: 'QUALIDADE_INDISPONIVEL' };
    }
    diasUnicos.add(d);
  }
  if (diasUnicos.size > observacoes) return { motivo: 'QUALIDADE_INDISPONIVEL' };
  if (observacoes < politica.amostraMinimaProfissionalDia) return { motivo: 'AMOSTRA_INSUFICIENTE' };
  if (diasUnicos.size < politica.diasDistintosMinimos) return { motivo: 'DIAS_DISTINTOS_INSUFICIENTES' };
  return { motivo: null, diasDistintos: diasUnicos.size };
}

function lerCandidatos(candidatos) {
  if (!ausente(candidatos) && !Array.isArray(candidatos)) rejeitar('candidatos');
  const porId = new Map();
  for (const c of candidatos || []) {
    const id = texto(c?.id, 'candidatos.id');
    const lido = {
      id,
      unidadeId: c.unidadeId,
      data: data(c.data, 'candidatos.data'),
      hora: inteiro(c.hora, 'candidatos.hora', 23),
      elegivelAgenda: c.elegivelAgenda === true
    };
    if (porId.has(id) && JSON.stringify(porId.get(id)) !== JSON.stringify(lido)) rejeitar('candidatos.id');
    porId.set(id, lido);
  }
  return [...porId.values()];
}

// Cada candidato é uma alternativa independente: o orçamento simulado não é rateado entre eles.
function simularCashbackInteligente(entrada) {
  const contexto = preparar(entrada, 'inteligente');
  const { resultado, cenario, politica, unidadeId, dataReferencia } = contexto;
  const saida = { ...resultado, faixas: [], descartados: [] };
  if (contexto.bloqueio) return saida;

  const { historico } = entrada;
  const bloqueio = bloqueioHistorico(historico, contexto);
  if (bloqueio) return { ...saida, motivos: [bloqueio] };
  saida.periodos = { ...saida.periodos, historico: { de: historico.periodo.de, ate: historico.periodo.ate } };

  const calculo = calcular(cenario, politica);
  if (!calculo.recomendacao) return { ...saida, ...calculo };

  const faixas = new Map();
  for (const f of historico.porDiaSemanaFaixaHora) {
    const ref = `${f?.diaSemana}|${f?.hora}`;
    if (faixas.has(ref)) rejeitar('historico.porDiaSemanaFaixaHora');
    const { motivo, diasDistintos = 0 } = avaliarFaixa(f || {}, politica, historico.periodo);
    faixas.set(ref, { ...f, motivo, diasDistintos, candidatos: [] });
    if (motivo) saida.descartados.push({ ref, motivo });
  }

  for (const c of lerCandidatos(entrada.candidatos)) {
    const faixa = faixas.get(`${new Date(`${c.data}T00:00:00Z`).getUTCDay()}|${c.hora}`);
    let motivo = null;
    if (c.unidadeId !== unidadeId) motivo = 'OUTRA_UNIDADE';
    else if (!c.elegivelAgenda) motivo = 'NAO_ELEGIVEL_AGENDA';
    else if (c.data <= dataReferencia) motivo = 'NAO_FUTURO';
    else if (c.data > politica.validade.ate) motivo = 'FORA_DA_VALIDADE';
    else if (!faixa) motivo = 'SEM_FAIXA_OCIOSA';
    if (motivo) saida.descartados.push({ ref: c.id, motivo });
    else if (!faixa.motivo) faixa.candidatos.push({ id: c.id, data: c.data, hora: c.hora });
  }

  saida.faixas = [...faixas.values()]
    .filter(f => !f.motivo && f.candidatos.length)
    // Maior F/D primeiro, comparado em inteiros.
    .sort((a, b) => Number(BigInt(b.F) * BigInt(a.D) - BigInt(a.F) * BigInt(b.D))
      || a.diaSemana - b.diaSemana || a.hora - b.hora)
    .map((f, i) => ({
      posicao: i + 1,
      diaSemana: f.diaSemana,
      hora: f.hora,
      D: f.D,
      F: f.F,
      R: f.R,
      observacoes: f.observacoes,
      diasDistintos: f.diasDistintos,
      candidatos: f.candidatos.sort((a, b) => a.data.localeCompare(b.data) || a.id.localeCompare(b.id))
    }));

  if (!saida.faixas.length) return { ...saida, limites: calculo.limites, motivos: ['SEM_CANDIDATO_ELEGIVEL'] };
  return { ...saida, ...calculo };
}

module.exports = { simularCashbackEssencial, simularCashbackInteligente };
