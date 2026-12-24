// Gate focal — HOPE-CAPACITY-FOUNDATION-01: diagnóstico histórico puro de capacidade.
// Sem regras financeiras, sem hiperparâmetros/limiares, sem I/O ou relógio do processo.
const test = require('node:test');
const assert = require('node:assert/strict');

const { criarEscalaHistorica } = require('../src/engines/escalaHistorica');
const { analisarGrade, totaisGrade } = require('../src/engines/insights/occupancy');
const { ocupacaoDoPeriodo, ocupacaoPorProfissionalDia, somarOcupacao } = require('../src/engines/insights/ocupacaoRealizada');
const { diagnosticarCapacidadeHistorica } = require('../src/engines/insights/capacityHistory');

const SEG1 = '2026-11-16';
const SEG2 = '2026-11-23';
const TER2 = '2026-11-24';
const DOM = '2026-11-22';
const FUSO = 'America/Sao_Paulo';
const EMP = 'emp-cap-1';
const UNI1 = 'uni-centro';
const UNI2 = 'uni-sul';

const prof = (id = 'p1', extras = {}) => ({
  id, nome: 'Prof ' + id, ativo: true, escala_publicada_em: '2026-01-01T00:00:00Z', ...extras
});
const regra = (profissional_id, dia_semana, inicio, fim, unidade_id = UNI1) => ({
  empresa_id: EMP, unidade_id, profissional_id, dia_semana, inicio, fim, a_cada_semanas: 1, semana_ancora: null
});
const exc = (profissional_id, tipo, data, inicio, fim, unidade_id = UNI1) => ({
  empresa_id: EMP, unidade_id, profissional_id, tipo, data_inicio: data, data_fim: data, inicio, fim
});
const ag = (id, data, horario, duracao_min, status = 'concluido', extras = {}) => ({
  id, empresa_id: EMP, unidade_id: UNI1, profissional_id: 'p1', servico_id: 's1',
  data, horario, duracao_min, status, ...extras
});

test('fixture J480 B60 D420 G300 F120 e R reservável distinto por buffer/slot', () => {
  const semanal = [regra(null, 1, '09:00', '17:00'), regra('p1', 1, '09:00', '17:00')];
  const excecoes = [exc('p1', 'bloqueio', SEG2, '12:00', '13:00')];
  const historico = criarEscalaHistorica({
    semanal, fuso: FUSO, empresaId: EMP,
    eventos: [{ id: 'e0', acao: 'excecao_criar', profissional_id: 'p1', created_at: '2026-11-01T12:00:00Z', antes: [], depois: [] }]
  });
  const baseEntrada = {
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, buffer_min: 0, disponibilidade: { semanal, excecoes, historico } },
    agendamentos: [
      ag('a1', SEG2, '09:00', 180, 'concluido'),
      ag('a2', SEG2, '13:00', 120, 'confirmado')
    ],
    comandos: [],
    comandoItens: []
  };

  const r0 = diagnosticarCapacidadeHistorica(baseEntrada, SEG2, SEG2);
  assert.equal(r0.porProfissionalDia.length, 1);
  const d0 = r0.porProfissionalDia[0];
  assert.deepEqual([d0.J, d0.B, d0.D, d0.G, d0.F, d0.R], [480, 60, 420, 300, 120, 120]);
  assert.deepEqual([d0.A, d0.U, d0.S, d0.minutosSemHorario], [180, 180, 0, 0]);
  assert.equal(d0.fonteEscala, 'reconstruida');
  assert.equal(r0.diagnostico.coberturaIncompleta, false);
  assert.equal(r0.diagnostico.escalaEstimada, false);
  assert.equal(r0.diagnostico.ausenciaHora, false);
  assert.equal(r0.diagnostico.ausenciaUnidade, false);
  assert.equal(r0.diagnostico.unidadeInferida, false);

  // Com buffer_min=10: F continua 120 (15:00-17:00), mas R cai para 110 (15:10-17:00).
  const comBuffer = {
    ...baseEntrada,
    empresa: { ...baseEntrada.empresa, buffer_min: 10 }
  };
  const rBuf = diagnosticarCapacidadeHistorica(comBuffer, SEG2, SEG2);
  const dBuf = rBuf.porProfissionalDia[0];
  assert.deepEqual([dBuf.J, dBuf.B, dBuf.D, dBuf.G, dBuf.F, dBuf.R], [480, 60, 420, 300, 120, 110]);
  assert.notEqual(dBuf.R, dBuf.F);

  // Com lacunas fragmentadas < slot_padrao (2x20 min): F=40, R=0.
  const fragmentado = {
    ...baseEntrada,
    agendamentos: [
      ag('f1', SEG2, '09:00', 180, 'concluido'),
      ag('f2', SEG2, '13:00', 100, 'confirmado'),
      ag('f3', SEG2, '15:00', 100, 'confirmado')
    ]
  };
  const rFrag = diagnosticarCapacidadeHistorica(fragmentado, SEG2, SEG2);
  assert.deepEqual([rFrag.totais.D, rFrag.totais.G, rFrag.totais.F, rFrag.totais.R], [420, 380, 40, 0]);
});

test('tripla simultaneidade calcula S=A-U (3x30 => 90-30=60), distinto de minutos simultâneos (30)', () => {
  const semanal = [regra(null, 1, '09:00', '10:00'), regra('p1', 1, '09:00', '10:00')];
  const entrada = {
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, disponibilidade: { semanal, excecoes: [] } },
    agendamentos: [
      ag('t1', SEG2, '09:00', 30, 'concluido'),
      ag('t2', SEG2, '09:00', 30, 'concluido'),
      ag('t3', SEG2, '09:00', 30, 'concluido')
    ],
    comandos: [],
    comandoItens: []
  };

  // Preserva saída oficial: ocupacaoDoPeriodo continua medindo minutosSimultaneos = 30.
  const oficial = ocupacaoDoPeriodo(entrada, SEG2, SEG2);
  assert.deepEqual([oficial.minutosRealizados, oficial.minutosSobrepostos], [90, 30]);

  const diag = diagnosticarCapacidadeHistorica(entrada, SEG2, SEG2);
  const dia = diag.porProfissionalDia[0];
  assert.deepEqual([dia.J, dia.B, dia.D, dia.G, dia.F, dia.A, dia.U, dia.S], [60, 0, 60, 30, 30, 90, 30, 60]);
  assert.deepEqual([diag.totais.A, diag.totais.U, diag.totais.S], [90, 30, 60]);
  const h9 = diag.porFaixaHora.find(x => x.hora === 9);
  assert.deepEqual([h9.D, h9.G, h9.F, h9.A, h9.U, h9.S], [60, 30, 30, 90, 30, 60]);
  assert.equal(diag.totais.razoes.sobreposicaoSobreExecutado, 60 / 90);
});

test('dia fechado e jornada integralmente bloqueada (D=0) retornam razões null', () => {
  const semanal = [regra(null, 1, '09:00', '10:00'), regra('p1', 1, '09:00', '10:00')];
  // Domingo sem expediente (D=0, J=0, B=0).
  const fechado = diagnosticarCapacidadeHistorica({
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, disponibilidade: { semanal, excecoes: [] } },
    agendamentos: [], comandos: [], comandoItens: []
  }, DOM, DOM);
  const dDom = fechado.porProfissionalDia[0];
  assert.deepEqual([dDom.J, dDom.B, dDom.D, dDom.G, dDom.F, dDom.R], [0, 0, 0, 0, 0, 0]);
  assert.equal(dDom.razoes.ocupacaoGrade, null);
  assert.equal(dDom.razoes.folga, null);
  assert.equal(dDom.razoes.reservavel, null);
  assert.equal(dDom.razoes.ocupacaoExecutada, null);
  assert.equal(dDom.razoes.uniaoExecutada, null);
  assert.equal(dDom.razoes.preenchimentoGradePct, null);
  assert.equal(fechado.totais.razoes.ocupacaoGrade, null);

  // Segunda com jornada 60 e bloqueio 60 => J=60, B=60, D=0 => razões null.
  const bloqueado = diagnosticarCapacidadeHistorica({
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, disponibilidade: { semanal, excecoes: [exc('p1', 'bloqueio', SEG2, '09:00', '10:00')] } },
    agendamentos: [], comandos: [], comandoItens: []
  }, SEG2, SEG2);
  const dBlq = bloqueado.porProfissionalDia[0];
  assert.deepEqual([dBlq.J, dBlq.B, dBlq.D], [60, 60, 0]);
  assert.equal(dBlq.razoes.ocupacaoGrade, null);
  assert.equal(dBlq.razoes.preenchimentoGradePct, null);
});

test('agregação por dia da semana e faixa horária usa soma de minutos, nunca média de razões', () => {
  // Segunda 1 (16/11): horário excepcional 09:00-10:00 (D=60), G=60 (100%).
  // Segunda 2 (23/11): semanal 09:00-18:00 (D=540), G=0 (0%).
  // Média ingênua de razões = 50% (0.5); soma de minutos = 60/600 = 10% (0.1).
  const semanal = [regra(null, 1, '09:00', '18:00'), regra('p1', 1, '09:00', '18:00')];
  const excecoes = [exc('p1', 'horario', SEG1, '09:00', '10:00')];
  const entrada = {
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, disponibilidade: { semanal, excecoes } },
    agendamentos: [ag('m1', SEG1, '09:00', 60, 'concluido')],
    comandos: [], comandoItens: []
  };
  const r = diagnosticarCapacidadeHistorica(entrada, SEG1, SEG2);
  const seg = r.porDiaSemana.find(x => x.diaSemana === 1);
  assert.deepEqual([seg.J, seg.B, seg.D, seg.G, seg.F, seg.A, seg.U, seg.S], [600, 0, 600, 60, 540, 60, 60, 0]);
  assert.equal(seg.razoes.ocupacaoGrade, 60 / 600);
  assert.equal(seg.razoes.preenchimentoGradePct, 10);
  assert.notEqual(seg.razoes.preenchimentoGradePct, 50);

  // Faixa 09h: D=60+60=120, G=60+0=60 => 0.5 (50%); Faixa 10h: D=60, G=0 => 0.
  const h9 = r.porFaixaHora.find(x => x.hora === 9);
  const h10 = r.porFaixaHora.find(x => x.hora === 10);
  assert.deepEqual([h9.D, h9.G, h9.F, h9.razoes.preenchimentoGradePct], [120, 60, 60, 50]);
  assert.deepEqual([h10.D, h10.G, h10.F, h10.razoes.preenchimentoGradePct], [60, 0, 60, 0]);

  // Aditividade exata de todas as faixas horárias contra totais do período.
  const soma = campo => r.porFaixaHora.reduce((acc, b) => acc + b[campo], 0);
  for (const campo of ['J', 'B', 'D', 'G', 'F', 'R', 'A', 'U', 'S']) {
    assert.equal(soma(campo), r.totais[campo], `aditividade porFaixaHora falhou em ${campo}`);
  }
});

test('escala estimada vs reconstruída (escalaHistorica) e cobertura incompleta', () => {
  const regH = (diaSemana, inicio, fim) => ({ diaSemana, inicio, fim, aCadaSemanas: 1, semanaAncora: null });
  const semanal = [regra(null, 1, '09:00', '17:00'), regra('p1', 1, '09:00', '17:00')];
  const eventos = [
    { id: 'ev1', acao: 'semanal_definir', profissional_id: 'p1', created_at: '2026-11-20T13:00:00Z', antes: [regH(1, '09:00', '13:00')] }
  ];
  const historico = criarEscalaHistorica({ semanal, eventos, fuso: FUSO, empresaId: EMP });

  // Sem histórico => estimada.
  const est = diagnosticarCapacidadeHistorica({
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, disponibilidade: { semanal, excecoes: [] } },
    agendamentos: [], comandos: [], comandoItens: []
  }, SEG2, SEG2);
  assert.equal(est.porProfissionalDia[0].fonteEscala, 'estimada');
  assert.equal(est.diagnostico.fonteEscala, 'estimada');
  assert.equal(est.diagnostico.escalaEstimada, true);
  assert.equal(est.diagnostico.coberturaIncompleta, true);

  // Período 16/11 (antes da trilha => estimada, 4h) até 23/11 (após trilha => reconstruida, 8h) => parcial.
  const misto = diagnosticarCapacidadeHistorica({
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, disponibilidade: { semanal, excecoes: [], historico } },
    agendamentos: [], comandos: [], comandoItens: []
  }, SEG1, SEG2);
  const l1 = misto.porProfissionalDia.find(x => x.data === SEG1);
  const l2 = misto.porProfissionalDia.find(x => x.data === SEG2);
  assert.deepEqual([l1.D, l1.fonteEscala], [240, 'estimada']);
  assert.deepEqual([l2.D, l2.fonteEscala], [480, 'reconstruida']);
  assert.equal(misto.diagnostico.fonteEscala, 'parcial');
  assert.equal(misto.diagnostico.escalaEstimada, true);
  assert.equal(misto.diagnostico.coberturaIncompleta, true);
  assert.deepEqual(misto.diagnostico.coberturaEscala, { diasComCapacidade: 2, reconstruidos: 1, estimados: 1 });
});

test('ausência de horário invalida R (null), não inventa faixa e marca coberturaIncompleta', () => {
  const semanal = [regra(null, 1, '09:00', '12:00'), regra('p1', 1, '09:00', '12:00')];
  const entrada = {
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, disponibilidade: { semanal, excecoes: [] } },
    agendamentos: [
      ag('ok', SEG2, '09:00', 60, 'concluido'),
      ag('sem-hora', SEG2, null, 45, 'concluido')
    ],
    comandos: [], comandoItens: []
  };
  const r = diagnosticarCapacidadeHistorica(entrada, SEG2, SEG2);
  const d = r.porProfissionalDia[0];
  assert.deepEqual([d.D, d.G, d.F, d.A, d.U, d.S, d.minutosSemHorario], [180, 60, 120, 60, 60, 0, 45]);
  assert.equal(d.R, null);
  assert.equal(r.totais.R, null);
  assert.equal(r.totais.razoes.reservavel, null);
  assert.equal(d.diagnostico.ausenciaHora, true);
  assert.equal(r.diagnostico.ausenciaHora, true);
  assert.equal(r.diagnostico.coberturaIncompleta, true);
  // Soma de A nas faixas horárias é 60 (os 45 min sem horário jamais são alocados em faixa).
  assert.equal(r.porFaixaHora.reduce((s, h) => s + h.A, 0), 60);
});

test('ausência de unidade é sinalizada e unidade nunca é inferida do histórico', () => {
  const semanal = [regra(null, 1, '09:00', '12:00', UNI1), regra('p1', 1, '09:00', '12:00', UNI1)];
  const entrada = {
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, disponibilidade: { semanal, excecoes: [] } },
    agendamentos: [
      ag('u1-ok', SEG2, '09:00', 60, 'concluido', { unidade_id: UNI1 }),
      ag('sem-u', SEG2, '10:00', 60, 'concluido', { unidade_id: null }),
      ag('u2-ok', SEG2, '11:00', 60, 'concluido', { unidade_id: UNI2 })
    ],
    comandos: [], comandoItens: []
  };

  // Escopo empresa: não infere unidade, sinaliza ausenciaUnidade e conta sem-u.
  const geral = diagnosticarCapacidadeHistorica(entrada, SEG2, SEG2);
  assert.equal(geral.diagnostico.escopoUnidade, null);
  assert.equal(geral.diagnostico.unidadeInferida, false);
  assert.equal(geral.diagnostico.ausenciaUnidade, true);
  assert.equal(geral.diagnostico.coberturaIncompleta, true);
  assert.equal(geral.diagnostico.contadores.agendamentosSemUnidade, 1);
  assert.equal(geral.totais.G, 180);

  // Filtro explícito por UNI1: sem-u NÃO é inferido para UNI1 (nem u2-ok entra).
  const filtrado = diagnosticarCapacidadeHistorica(entrada, SEG2, SEG2, { unidadeId: UNI1 });
  assert.equal(filtrado.diagnostico.escopoUnidade, UNI1);
  assert.equal(filtrado.diagnostico.unidadeInferida, false);
  assert.equal(filtrado.diagnostico.ausenciaUnidade, true);
  assert.equal(filtrado.diagnostico.coberturaIncompleta, true);
  assert.equal(filtrado.diagnostico.contadores.agendamentosSemUnidade, 1);
  assert.deepEqual([filtrado.totais.D, filtrado.totais.G, filtrado.totais.F, filtrado.totais.A], [180, 60, 120, 60]);

  // Controle negativo: se regras de escala não têm unidade_id, filtro por UNI1 NÃO infere escala da empresa.
  const escalaSemUnidade = {
    ...entrada,
    empresa: {
      id: EMP, slot_padrao: 30,
      disponibilidade: {
        semanal: [regra(null, 1, '09:00', '12:00', null), regra('p1', 1, '09:00', '12:00', null)],
        excecoes: []
      }
    }
  };
  const semEscalaUnidade = diagnosticarCapacidadeHistorica(escalaSemUnidade, SEG2, SEG2, { unidadeId: UNI1 });
  assert.equal(semEscalaUnidade.totais.D, 0);
  assert.equal(semEscalaUnidade.totais.razoes.ocupacaoGrade, null);
  assert.equal(semEscalaUnidade.diagnostico.ausenciaUnidade, true);
  assert.equal(semEscalaUnidade.diagnostico.unidadeInferida, false);
  assert.equal(semEscalaUnidade.diagnostico.contadores.regrasEscalaSemUnidade, 2);
});

test('intervalos cruzando meia-noite recortam por dia civil e preservam S=A-U e faixas 23h/00h', () => {
  const semanal = [
    regra(null, 1, '23:00', '24:00'), regra('p1', 1, '23:00', '24:00'),
    regra(null, 2, '00:00', '01:00'), regra('p1', 2, '00:00', '01:00')
  ];
  const entrada = {
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, disponibilidade: { semanal, excecoes: [] } },
    agendamentos: [
      ag('mn1', SEG2, '23:30', 60, 'concluido'),
      ag('mn2', SEG2, '23:30', 60, 'concluido'),
      ag('mn3', TER2, '00:00', 30, 'concluido')
    ],
    comandos: [], comandoItens: []
  };
  const r = diagnosticarCapacidadeHistorica(entrada, SEG2, TER2);
  const seg = r.porProfissionalDia.find(x => x.data === SEG2);
  const ter = r.porProfissionalDia.find(x => x.data === TER2);
  // Segunda: 2x30 em 23:30-24:00 => A=60, U=30, S=30, G=30, F=30.
  assert.deepEqual([seg.D, seg.G, seg.F, seg.A, seg.U, seg.S], [60, 30, 30, 60, 30, 30]);
  // Terça: 2x30 (virada) + 1x30 (00:00) => 3x30 => A=90, U=30, S=60, G=30, F=30.
  assert.deepEqual([ter.D, ter.G, ter.F, ter.A, ter.U, ter.S], [60, 30, 30, 90, 30, 60]);
  const h23 = r.porFaixaHora.find(x => x.hora === 23);
  const h0 = r.porFaixaHora.find(x => x.hora === 0);
  assert.deepEqual([h23.D, h23.G, h23.A, h23.U, h23.S], [60, 30, 60, 30, 30]);
  assert.deepEqual([h0.D, h0.G, h0.A, h0.U, h0.S], [60, 30, 90, 30, 60]);

  // Janela somente em TER2 ainda captura a cauda dos atendimentos iniciados em SEG2 23:30.
  const soTer = diagnosticarCapacidadeHistorica(entrada, TER2, TER2);
  assert.deepEqual([soTer.totais.D, soTer.totais.G, soTer.totais.A, soTer.totais.U, soTer.totais.S], [60, 30, 90, 30, 60]);
});

test('preserva saídas oficiais de ocupacaoRealizada e occupancy sem vazar campos extras', () => {
  const semanal = [regra(null, 1, '09:00', '11:00'), regra('p1', 1, '09:00', '11:00')];
  const entrada = {
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, disponibilidade: { semanal, excecoes: [] } },
    agendamentos: [ag('p1', SEG2, '09:00', 30, 'concluido'), ag('p2', SEG2, '09:00', 30, 'concluido')],
    comandos: [], comandoItens: []
  };
  const realizadasOficiais = ocupacaoPorProfissionalDia(entrada, SEG2, SEG2);
  assert.equal('intervalosJornada' in realizadasOficiais[0], false);
  assert.equal('intervalosExecutadosBrutos' in realizadasOficiais[0], false);
  const somaOficial = somarOcupacao(realizadasOficiais);
  assert.deepEqual([somaOficial.minutosDisponiveis, somaOficial.minutosRealizados, somaOficial.minutosSobrepostos], [120, 60, 30]);
  const gradeOficial = analisarGrade(entrada, SEG2, SEG2, { realizadas: realizadasOficiais });
  assert.deepEqual(totaisGrade(gradeOficial), {
    minutosDisponiveis: 120, minutosGradeOcupada: 30, preenchimentoGradePct: 25, minutosLivres: 90
  });
});

test('revisão: disponibilidade.historico e modo legado não vazam nem inferem unidade sob filtro unidadeId', () => {
  const regH = (diaSemana, inicio, fim) => ({ diaSemana, inicio, fim, aCadaSemanas: 1, semanaAncora: null });
  const historico = criarEscalaHistorica({
    semanal: [],
    fuso: FUSO,
    empresaId: EMP,
    eventos: [
      { id: 'ev0', acao: 'excecao_criar', profissional_id: 'p1', created_at: '2026-11-01T12:00:00Z', antes: [] },
      { id: 'ev1', acao: 'semanal_definir', profissional_id: 'p1', created_at: '2026-11-25T12:00:00Z', antes: [regH(1, '09:00', '17:00')] },
      { id: 'ev2', acao: 'semanal_definir', profissional_id: null, created_at: '2026-11-25T12:00:00Z', antes: [regH(1, '09:00', '17:00')] }
    ]
  });
  // Com semanal vazio hoje, historico de empresa não pode vazar D=480 para UNI2.
  const histFiltrado = diagnosticarCapacidadeHistorica({
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, disponibilidade: { semanal: [], excecoes: [], historico } },
    agendamentos: [], comandos: [], comandoItens: []
  }, SEG2, SEG2, { unidadeId: UNI2 });
  assert.equal(histFiltrado.totais.D, 0);
  assert.equal(histFiltrado.diagnostico.ausenciaUnidade, true);
  assert.equal(histFiltrado.diagnostico.unidadeInferida, false);
  assert.equal(histFiltrado.diagnostico.coberturaIncompleta, true);

  // Modo legado formato insights ({ 1: { start, end } }) sem unidade_id deve marcar ausenciaUnidade.
  const legadoInsights = diagnosticarCapacidadeHistorica({
    profissionais: [prof('p1')],
    empresa: { id: EMP, horario_por_dia: { 1: { start: '09:00', end: '17:00' } } },
    agendamentos: [], comandos: [], comandoItens: []
  }, SEG2, SEG2);
  assert.equal(legadoInsights.totais.D, 480);
  assert.equal(legadoInsights.diagnostico.ausenciaUnidade, true);
  assert.equal(legadoInsights.diagnostico.contadores.regrasEscalaSemUnidade, 1);

  // Modo legado com profissional.horario sem unidade_id não pode vazar para UNI1 sob filtro.
  const legadoProf = diagnosticarCapacidadeHistorica({
    profissionais: [prof('p1', { horario: { 1: { start: '09:00', end: '17:00' } } })],
    empresa: { id: EMP, horario_por_dia: {} },
    agendamentos: [], comandos: [], comandoItens: []
  }, SEG2, SEG2, { unidadeId: UNI1 });
  assert.equal(legadoProf.totais.D, 0);
  assert.equal(legadoProf.diagnostico.ausenciaUnidade, true);
  assert.equal(legadoProf.diagnostico.unidadeInferida, false);
});

test('revisão: consistência em D=0 (J=0 vs J>0 bloqueado), datas inválidas/invertidas e ausência de duração sem falso ausenciaHora', () => {
  const semanal = [regra(null, 1, '09:00', '10:00'), regra('p1', 1, '09:00', '10:00')];
  // Domingo fechado (J=0, D=0): escalaEstimada=false coerente em linha e agregados.
  const fechado = diagnosticarCapacidadeHistorica({
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, disponibilidade: { semanal, excecoes: [] } },
    agendamentos: [], comandos: [], comandoItens: []
  }, DOM, DOM);
  assert.equal(fechado.porProfissionalDia[0].diagnostico.escalaEstimada, false);
  assert.equal(fechado.totais.diagnostico.escalaEstimada, false);
  assert.equal(fechado.diagnostico.escalaEstimada, false);

  // Segunda totalmente bloqueada (J=60, B=60, D=0) sem histórico: escalaEstimada=true e coberturaIncompleta=true em linha e agregados.
  const bloq = diagnosticarCapacidadeHistorica({
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, disponibilidade: { semanal, excecoes: [exc('p1', 'bloqueio', SEG2, '09:00', '10:00')] } },
    agendamentos: [], comandos: [], comandoItens: []
  }, SEG2, SEG2);
  assert.equal(bloq.porProfissionalDia[0].diagnostico.escalaEstimada, true);
  assert.equal(bloq.porProfissionalDia[0].diagnostico.coberturaIncompleta, true);
  assert.equal(bloq.totais.diagnostico.escalaEstimada, true);
  assert.equal(bloq.diagnostico.escalaEstimada, true);
  assert.equal(bloq.diagnostico.coberturaIncompleta, true);

  // Datas vazias ou invertidas não contaminam ausenciaUnidade.
  const invertido = diagnosticarCapacidadeHistorica({
    profissionais: [prof('p1')],
    empresa: { id: EMP, disponibilidade: { semanal, excecoes: [] } },
    agendamentos: [ag('sem-u', SEG2, '09:00', 60, 'concluido', { unidade_id: null })],
    comandos: [], comandoItens: []
  }, '2026-11-25', '2026-11-20');
  assert.deepEqual(invertido.porProfissionalDia, []);
  assert.equal(invertido.diagnostico.ausenciaUnidade, false);
  assert.equal(invertido.diagnostico.contadores.agendamentosSemUnidade, 0);

  // Horário válido sem duracao_min invalida R (null) e coberturaIncompleta, sem falso ausenciaHora.
  const semDur = diagnosticarCapacidadeHistorica({
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, disponibilidade: { semanal, excecoes: [] } },
    agendamentos: [ag('sd', SEG2, '09:00', null, 'confirmado')],
    comandos: [], comandoItens: []
  }, SEG2, SEG2);
  assert.equal(semDur.totais.R, null);
  assert.equal(semDur.diagnostico.ausenciaHora, false);
  assert.equal(semDur.diagnostico.coberturaIncompleta, true);
  assert.equal(semDur.diagnostico.contadores.agendamentosSemDuracao, 1);
});

