// Gate focal — HOPE-M11-CAPACITY-SIM-01: simulação pura de cashback sobre capacidade ociosa.
// DTOs sintéticos; sem I/O, relógio do processo, persistência ou regra ativa.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'fixture-local';

const {
  simularCashbackEssencial,
  simularCashbackInteligente
} = require('../src/growth/CapacityCashbackSimulation');
const { diagnosticarCapacidadeHistorica } = require('../src/engines/insights/capacityHistory');
const { criarEscalaHistorica } = require('../src/engines/escalaHistorica');

const UNI = 'uni-centro';
const HOJE = '2030-03-11';
const TER = '2030-03-12'; // terça (diaSemana 2)
const QUA = '2030-03-13'; // quarta (diaSemana 3)

const regra = (extra = {}) => ({
  rule_type: 'off_peak_cashback', is_active: true, cashback_type: 'fixed',
  cashback_value_cents_or_bps: 1500, min_margin_floor_bps: 3000, ...extra
});
const politica = (extra = {}) => ({
  regra: regra(),
  capAtendimentoCentavos: 800,
  capPrecoBps: 10000,
  orcamentoRemanescenteSimuladoCentavos: 500,
  validade: { de: HOJE, ate: '2030-03-31' },
  janelaMinimaDias: 28,
  amostraMinima: 4,
  ...extra
});
const cenario = (extra = {}) => ({
  precoCheioCentavos: 10000,
  comissaoCentavos: 5000,
  taxaUnidade: { centavos: 500, unidadeId: UNI },
  custoInsumo: { centavos: 500, proveniencia: 'ficha tecnica sintetica' },
  itemScope: 'off_peak_service',
  isSubscriber: false,
  cashbackFrozen: false,
  ...extra
});
const entrada = (extra = {}) => ({
  escopo: { unidadeId: UNI }, dataReferencia: HOJE, politica: politica(), cenario: cenario(), ...extra
});

const faixa = (diaSemana, hora, D, F, R, extra = {}) => ({
  diaSemana, hora, D, F, R, observacoes: 6,
  diagnostico: {
    coberturaIncompleta: false, escalaEstimada: false, ausenciaHora: false,
    ausenciaUnidade: false, reservavelDisponivel: R !== null
  },
  ...extra
});
const historico = (faixas, diagnostico = {}, periodo = { de: '2030-02-01', ate: '2030-03-10' }) => ({
  periodo,
  porDiaSemanaFaixaHora: faixas,
  diagnostico: { escopoUnidade: UNI, unidadeInferida: false, ausenciaUnidade: false, ...diagnostico }
});
const candidato = (id, data, hora, extra = {}) => ({ id, unidadeId: UNI, data, hora, elegivelAgenda: true, ...extra });
const inteligente = (extra = {}) => entrada({
  historico: historico([faixa(2, 10, 240, 180, 180)]),
  candidatos: [candidato('c1', TER, 10)],
  ...extra
});

const congelar = valor => {
  if (valor && typeof valor === 'object') Object.values(valor).forEach(congelar);
  return Object.freeze(valor);
};

test('essencial: limite = min(helper M11, cap, orçamento) e margem antes/depois', () => {
  const r = simularCashbackEssencial(congelar(entrada()));
  assert.equal(r.simulacao, true);
  assert.equal(r.auto_executavel, false);
  assert.equal(r.nivel, 'essencial');
  assert.deepEqual(r.escopo, { tipo: 'unidade', unidadeId: UNI });
  assert.deepEqual(r.periodos, { dataReferencia: HOJE, validade: { de: HOJE, ate: '2030-03-31' }, historico: null });
  assert.deepEqual(r.bases, {
    precoCheioCentavos: 10000, comissaoCentavos: 5000, taxaUnidadeCentavos: 500,
    custoInsumoCentavos: 500, custoInsumoProveniencia: 'ficha tecnica sintetica'
  });
  assert.deepEqual(r.limites, {
    helperCentavos: 1000, margemMaximaCentavos: 1000, pisoMargemBps: 3000,
    capAtendimentoCentavos: 800, capPercentualCentavos: 10000, orcamentoSimuladoCentavos: 500
  });
  assert.deepEqual(r.recomendacao, {
    cashbackCentavos: 500, precoCheioCentavos: 10000, precoEfetivoCentavos: 9500, comissaoCentavos: 5000,
    margemAntesCentavos: 4000, margemDepoisCentavos: 3500
  });
  assert.deepEqual(r.motivos, ['ELEGIVEL', 'LIMITE_ORCAMENTO']);
});

test('cada teto corta isoladamente: helper, cap por atendimento e % do preço', () => {
  const alto = { orcamentoRemanescenteSimuladoCentavos: 99999 };
  const valor = extra => simularCashbackEssencial(entrada({ politica: politica({ ...alto, ...extra }) }));
  assert.equal(valor({}).recomendacao.cashbackCentavos, 800);
  assert.equal(valor({ capAtendimentoCentavos: 99999 }).recomendacao.cashbackCentavos, 1000);
  assert.equal(valor({ capPrecoBps: 250 }).recomendacao.cashbackCentavos, 250);
});

test('floor e centavo: piso arredonda para cima, percentuais para baixo', () => {
  const base = {
    cenario: cenario({
      precoCheioCentavos: 9999,
      taxaUnidade: { centavos: 0, unidadeId: UNI },
      custoInsumo: { centavos: 0, proveniencia: 'zero comprovado: sem insumo' }
    })
  };
  const p = extra => politica({
    regra: regra({ cashback_type: 'pct', cashback_value_cents_or_bps: 1999, min_margin_floor_bps: 3333 }),
    capAtendimentoCentavos: 99999, orcamentoRemanescenteSimuladoCentavos: 99999, ...extra
  });
  const semCap = simularCashbackEssencial(entrada({ ...base, politica: p({}) }));
  assert.equal(semCap.limites.margemMaximaCentavos, 1666);
  assert.equal(semCap.recomendacao.cashbackCentavos, 1666);
  const comCap = simularCashbackEssencial(entrada({ ...base, politica: p({ capPrecoBps: 555 }) }));
  assert.equal(comCap.recomendacao.cashbackCentavos, 554);
});

test('desconhecido nunca vira zero: null, ausente, fracionado, negativo e sem proveniência rejeitam', () => {
  const invalidos = [
    { precoCheioCentavos: null },
    { comissaoCentavos: null },
    { comissaoCentavos: undefined },
    { comissaoCentavos: '5000' },
    { comissaoCentavos: 10.5 },
    { comissaoCentavos: -1 },
    { taxaUnidade: null },
    { taxaUnidade: { centavos: null, unidadeId: UNI } },
    { custoInsumo: { centavos: null, proveniencia: 'x' } },
    { custoInsumo: { centavos: 500 } },
    { custoInsumo: { centavos: 500, proveniencia: '  ' } },
    { itemScope: undefined },
    { isSubscriber: undefined },
    { cashbackFrozen: null }
  ];
  for (const extra of invalidos) {
    assert.throws(
      () => simularCashbackEssencial(entrada({ cenario: cenario(extra) })),
      { code: 'SIMULACAO_ENTRADA_INVALIDA' },
      JSON.stringify(extra)
    );
  }
});

test('taxa de outra unidade é rejeitada', () => {
  assert.throws(
    () => simularCashbackEssencial(entrada({ cenario: cenario({ taxaUnidade: { centavos: 500, unidadeId: 'uni-sul' } }) })),
    { code: 'SIMULACAO_ENTRADA_INVALIDA' }
  );
});

test('política ausente, incompleta ou fora da validade não recomenda', () => {
  const sem = (extra, motivo) => {
    const r = simularCashbackEssencial(entrada(extra));
    assert.equal(r.recomendacao, null, motivo);
    assert.deepEqual(r.motivos, [motivo]);
  };
  sem({ politica: null }, 'SEM_POLITICA');
  for (const campo of ['capAtendimentoCentavos', 'capPrecoBps', 'orcamentoRemanescenteSimuladoCentavos', 'validade']) {
    sem({ politica: politica({ [campo]: null }) }, 'POLITICA_INCOMPLETA');
  }
  sem({ politica: politica({ regra: regra({ min_margin_floor_bps: undefined }) }) }, 'POLITICA_INCOMPLETA');
  sem({ politica: politica({ regra: regra({ cashback_value_cents_or_bps: null }) }) }, 'POLITICA_INCOMPLETA');
  sem({ politica: politica({ validade: { de: '2030-04-01', ate: '2030-04-30' } }) }, 'FORA_DA_VALIDADE');
  sem({ politica: politica({ validade: { de: '2030-02-01', ate: '2030-03-10' } }) }, 'FORA_DA_VALIDADE');
});

test('política presente mas malformada rejeita', () => {
  for (const extra of [
    { capAtendimentoCentavos: -1 },
    { capPrecoBps: 10001 },
    { orcamentoRemanescenteSimuladoCentavos: 1.5 },
    { validade: { de: '2030-02-30', ate: '2030-03-31' } }
  ]) {
    assert.throws(
      () => simularCashbackEssencial(entrada({ politica: politica(extra) })),
      { code: 'SIMULACAO_ENTRADA_INVALIDA' },
      JSON.stringify(extra)
    );
  }
});

test('elegibilidade do M11, orçamento zero e teto zero não recomendam', () => {
  const motivos = extra => {
    const r = simularCashbackEssencial(entrada(extra));
    assert.equal(r.recomendacao, null);
    return r.motivos;
  };
  assert.deepEqual(motivos({ cenario: cenario({ cashbackFrozen: true }) }), ['CASHBACK_FROZEN']);
  assert.deepEqual(motivos({ cenario: cenario({ isSubscriber: true }) }), ['SUBSCRIBER_BASE_BLOCKED']);
  assert.deepEqual(motivos({ cenario: cenario({ itemScope: 'corte_base' }) }), ['INELIGIBLE_SCOPE']);
  assert.deepEqual(motivos({ cenario: cenario({ comissaoCentavos: 6000 }) }), ['MARGIN_FLOOR_REACHED']);
  assert.deepEqual(motivos({ politica: politica({ regra: regra({ is_active: false }) }) }), ['NO_ACTIVE_RULE']);
  assert.deepEqual(motivos({ politica: politica({ orcamentoRemanescenteSimuladoCentavos: 0 }) }), ['ORCAMENTO_ESGOTADO']);
  assert.deepEqual(motivos({ politica: politica({ capAtendimentoCentavos: 0 }) }), ['TETO_ZERO']);
});

test('inteligente: ranqueia faixas ociosas por F/D, deduplica e preserva preço e comissão', () => {
  const dto = congelar(inteligente({
    historico: historico([
      faixa(2, 10, 240, 120, 90), // 0,50
      faixa(3, 9, 60, 45, 30), // 0,75
      faixa(2, 14, 120, 60, 60) // 0,50 (empate: ordem por dia e hora)
    ]),
    candidatos: [
      candidato('c-ter14', TER, 14),
      candidato('c-ter10', TER, 10),
      candidato('c-qua9', QUA, 9),
      candidato('c-qua9', QUA, 9)
    ]
  }));
  const r = simularCashbackInteligente(dto);
  assert.equal(r.nivel, 'inteligente');
  assert.equal(r.simulacao, true);
  assert.equal(r.auto_executavel, false);
  assert.deepEqual(r.periodos.historico, { de: '2030-02-01', ate: '2030-03-10' });
  assert.deepEqual(r.faixas.map(f => [f.posicao, f.diaSemana, f.hora, f.F, f.D, f.R]), [
    [1, 3, 9, 45, 60, 30],
    [2, 2, 10, 120, 240, 90],
    [3, 2, 14, 60, 120, 60]
  ]);
  assert.deepEqual(r.faixas[0].candidatos, [{ id: 'c-qua9', data: QUA, hora: 9 }]);
  const essencial = simularCashbackEssencial(entrada());
  assert.deepEqual(r.recomendacao, essencial.recomendacao);
  assert.equal(r.recomendacao.precoCheioCentavos, 10000);
  assert.equal(r.recomendacao.comissaoCentavos, 5000);
  assert.deepEqual(r.motivos, ['ELEGIVEL', 'LIMITE_ORCAMENTO']);
  assert.deepEqual(r.descartados, []);
});

test('inteligente: R desconhecido, R zero, sem ociosidade, escala e amostra descartam a faixa', () => {
  const casos = [
    [faixa(2, 10, 240, 180, null), 'R_DESCONHECIDO'],
    [faixa(2, 10, 240, 180, 0), 'SEM_RESERVAVEL'],
    [faixa(2, 10, 240, 0, 0), 'SEM_OCIOSIDADE'],
    [faixa(2, 10, 0, 0, 0), 'SEM_OCIOSIDADE'],
    [faixa(2, 10, 240, 180, 180, { observacoes: 3 }), 'AMOSTRA_INSUFICIENTE'],
    [faixa(2, 10, 240, 180, 180, {
      diagnostico: {
        coberturaIncompleta: true, escalaEstimada: true, ausenciaHora: false,
        ausenciaUnidade: false, reservavelDisponivel: true
      }
    }), 'ESCALA_NAO_COMPROVADA'],
    [faixa(2, 10, 240, 180, 180, { diagnostico: undefined }), 'QUALIDADE_INDISPONIVEL']
  ];
  for (const [item, motivo] of casos) {
    const r = simularCashbackInteligente(inteligente({ historico: historico([item]) }));
    assert.equal(r.recomendacao, null, motivo);
    assert.deepEqual(r.faixas, [], motivo);
    assert.deepEqual(r.descartados, [{ ref: '2|10', motivo }]);
    assert.deepEqual(r.motivos, ['SEM_CANDIDATO_ELEGIVEL']);
  }
});

test('inteligente: candidato precisa ser futuro, da unidade, na validade e elegível na agenda', () => {
  const casos = [
    [{ elegivelAgenda: false }, 'NAO_ELEGIVEL_AGENDA'],
    [{ elegivelAgenda: undefined }, 'NAO_ELEGIVEL_AGENDA'],
    [{ unidadeId: 'uni-sul' }, 'OUTRA_UNIDADE'],
    [{ data: HOJE }, 'NAO_FUTURO'],
    [{ data: '2030-04-02' }, 'FORA_DA_VALIDADE'],
    [{ hora: 11 }, 'SEM_FAIXA_OCIOSA']
  ];
  for (const [extra, motivo] of casos) {
    const r = simularCashbackInteligente(inteligente({ candidatos: [candidato('c1', TER, 10, extra)] }));
    assert.equal(r.recomendacao, null, motivo);
    assert.deepEqual(r.descartados, [{ ref: 'c1', motivo }]);
  }
});

test('inteligente: política de amostra, janela e qualidade do histórico', () => {
  const motivos = extra => {
    const r = simularCashbackInteligente(inteligente(extra));
    assert.equal(r.recomendacao, null);
    assert.deepEqual(r.faixas, []);
    return r.motivos;
  };
  assert.deepEqual(motivos({ politica: politica({ janelaMinimaDias: null }) }), ['POLITICA_INCOMPLETA']);
  assert.deepEqual(motivos({ politica: politica({ amostraMinima: undefined }) }), ['POLITICA_INCOMPLETA']);
  assert.deepEqual(motivos({ politica: politica({ janelaMinimaDias: 39 }) }), ['JANELA_INSUFICIENTE']);
  assert.deepEqual(motivos({ historico: null }), ['QUALIDADE_INDISPONIVEL']);
  for (const diag of [{ escopoUnidade: null }, { escopoUnidade: 'uni-sul' }, { unidadeInferida: true }, { ausenciaUnidade: true }]) {
    assert.deepEqual(motivos({ historico: historico([faixa(2, 10, 240, 180, 180)], diag) }), ['UNIDADE_NAO_CONFIAVEL']);
  }
  assert.deepEqual(
    motivos({ historico: historico([faixa(2, 10, 240, 180, 180)], {}, { de: '2030-02-01', ate: HOJE }) }),
    ['HISTORICO_NAO_PASSADO']
  );
});

test('inteligente: entradas duplicadas divergentes rejeitam', () => {
  assert.throws(() => simularCashbackInteligente(inteligente({
    candidatos: [candidato('c1', TER, 10), candidato('c1', TER, 11)]
  })), { code: 'SIMULACAO_ENTRADA_INVALIDA' });
  assert.throws(() => simularCashbackInteligente(inteligente({
    historico: historico([faixa(2, 10, 240, 180, 180), faixa(2, 10, 240, 60, 60)])
  })), { code: 'SIMULACAO_ENTRADA_INVALIDA' });
});

// Contrato com o motor real (#246/#249): o recorte por unidade descarta a trilha de escala,
// então o histórico por unidade sai "estimado" e a simulação não recomenda.
test('saída real do diagnóstico por unidade não comprova escala: sem recomendação', () => {
  const EMP = 'emp-sim';
  const semanal = [null, 'p1'].map(profissional_id => ({
    empresa_id: EMP, unidade_id: UNI, profissional_id, dia_semana: 2,
    inicio: '09:00', fim: '17:00', a_cada_semanas: 1, semana_ancora: null
  }));
  const trilha = criarEscalaHistorica({
    semanal, fuso: 'America/Sao_Paulo', empresaId: EMP,
    eventos: [{ id: 'e0', acao: 'excecao_criar', profissional_id: 'p1', created_at: '2030-01-01T12:00:00Z', antes: [], depois: [] }]
  });
  const real = diagnosticarCapacidadeHistorica({
    profissionais: [{ id: 'p1', nome: 'P1', ativo: true, escala_publicada_em: '2030-01-01T00:00:00Z' }],
    empresa: { id: EMP, slot_padrao: 30, buffer_min: 0, disponibilidade: { semanal, excecoes: [], historico: trilha } },
    agendamentos: [], comandos: [], comandoItens: []
  }, '2030-02-01', '2030-03-10', { unidadeId: UNI, hoje: HOJE });
  assert.ok(real.porDiaSemanaFaixaHora.some(f => f.F > 0));

  const r = simularCashbackInteligente(inteligente({ historico: real }));
  assert.equal(r.recomendacao, null);
  assert.equal(real.diagnostico.escalaEstimada, true);
  assert.deepEqual(r.motivos, ['UNIDADE_NAO_CONFIAVEL']);
});

test('módulo puro: depende só do helper M11, das datas do motor e do erro comum', () => {
  const fonte = require('node:fs').readFileSync(require.resolve('../src/growth/CapacityCashbackSimulation'), 'utf8');
  const deps = [...fonte.matchAll(/require\('([^']+)'\)/g)].map(m => m[1]).sort();
  assert.deepEqual(deps, ['../engines/insights/occupancy', '../errors', './CashbackYieldService']);
  assert.doesNotMatch(fonte, /creditCashbackForPaidOrder|Date\.now|new Date\(\)|process\.env|Math\.random/);
});

test('regra com valor zero informa o motivo certo, não piso de margem', () => {
  const r = simularCashbackEssencial(entrada({ politica: politica({ regra: regra({ cashback_value_cents_or_bps: 0 }) }) }));
  assert.equal(r.recomendacao, null);
  assert.deepEqual(r.motivos, ['VALOR_REGRA_ZERO']);
});

test('inteligente: faixa impossível (F>D ou R>F) é qualidade indisponível', () => {
  for (const item of [faixa(2, 10, 60, 900, 30), faixa(2, 10, 240, 60, 90)]) {
    const r = simularCashbackInteligente(inteligente({ historico: historico([item]) }));
    assert.equal(r.recomendacao, null);
    assert.deepEqual(r.descartados, [{ ref: '2|10', motivo: 'QUALIDADE_INDISPONIVEL' }]);
  }
});

test('inteligente: candidatos que não são lista rejeitam com erro tipado', () => {
  for (const candidatos of [{}, 'c1', 5]) {
    assert.throws(
      () => simularCashbackInteligente(inteligente({ candidatos })),
      { code: 'SIMULACAO_ENTRADA_INVALIDA' }
    );
  }
});
