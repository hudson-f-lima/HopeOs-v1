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

test('HOPE-CAPACITY-COVERAGE-01: 4 profs no mesmo dia conta 1; 4 datas semanais conta 4; dia fechado/bloqueado excluído', () => {
  const TER_W1 = '2026-11-03';
  const TER_W2 = '2026-11-10';
  const TER_W3 = '2026-11-17';
  const TER_W4 = '2026-11-24';
  const HOJE_REF = '2026-11-25';

  // 4 profissionais na MESMA terça (2026-11-17) às 09h -> observacoes=4, diasComDados=[TER_W3] (1 dia!).
  const profs4 = ['p1', 'p2', 'p3', 'p4'];
  const semanal4 = [regra(null, 2, '09:00', '10:00'), ...profs4.map(id => regra(id, 2, '09:00', '10:00'))];
  const hist4 = criarEscalaHistorica({
    semanal: semanal4, fuso: FUSO, empresaId: EMP,
    eventos: profs4.map((id, i) => ({ id: `e${i}`, acao: 'excecao_criar', profissional_id: id, created_at: '2026-11-01T12:00:00Z', antes: [], depois: [] }))
  });
  const rMesmoDia = diagnosticarCapacidadeHistorica({
    profissionais: profs4.map(id => prof(id)),
    empresa: { id: EMP, slot_padrao: 30, buffer_min: 0, disponibilidade: { semanal: semanal4, excecoes: [], historico: hist4 } },
    agendamentos: [], comandos: [], comandoItens: []
  }, TER_W3, TER_W3, { hoje: HOJE_REF });
  const fMesmoDia = rMesmoDia.porDiaSemanaFaixaHora.find(f => f.diaSemana === 2 && f.hora === 9);
  assert.equal(fMesmoDia.observacoes, 4);
  assert.deepEqual(fMesmoDia.diasComDados, [TER_W3]);
  assert.equal(fMesmoDia.diagnostico.diasDistintosComprovados, true);

  // 1 profissional em 4 terças distintas (03, 10, 17, 24) com 10h bloqueada integralmente na 1ª terça -> 09h=4 dias, 10h=3 dias; 11h bloqueada todas=0 dias.
  const semanal1 = [regra(null, 2, '09:00', '12:00'), regra('p1', 2, '09:00', '12:00')];
  const excecoes1 = [
    exc('p1', 'bloqueio', TER_W1, '10:00', '11:00'),
    exc('p1', 'bloqueio', TER_W1, '11:00', '12:00'),
    exc('p1', 'bloqueio', TER_W2, '11:00', '12:00'),
    exc('p1', 'bloqueio', TER_W3, '11:00', '12:00'),
    exc('p1', 'bloqueio', TER_W4, '11:00', '12:00')
  ];
  const hist1 = criarEscalaHistorica({
    semanal: semanal1, fuso: FUSO, empresaId: EMP,
    eventos: [{ id: 'e0', acao: 'excecao_criar', profissional_id: 'p1', created_at: '2026-11-01T12:00:00Z', antes: [], depois: [] }]
  });
  const r4Semanas = diagnosticarCapacidadeHistorica({
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, buffer_min: 0, disponibilidade: { semanal: semanal1, excecoes: excecoes1, historico: hist1 } },
    agendamentos: [], comandos: [], comandoItens: []
  }, TER_W1, TER_W4, { hoje: HOJE_REF });

  const f9 = r4Semanas.porDiaSemanaFaixaHora.find(f => f.diaSemana === 2 && f.hora === 9);
  const f10 = r4Semanas.porDiaSemanaFaixaHora.find(f => f.diaSemana === 2 && f.hora === 10);
  const f11 = r4Semanas.porDiaSemanaFaixaHora.find(f => f.diaSemana === 2 && f.hora === 11);
  assert.deepEqual(f9.diasComDados, [TER_W1, TER_W2, TER_W3, TER_W4]);
  assert.equal(f9.diagnostico.diasDistintosComprovados, true);
  assert.deepEqual(f10.diasComDados, [TER_W2, TER_W3, TER_W4]);
  assert.equal(f10.diagnostico.diasDistintosComprovados, true);
  assert.deepEqual(f11.diasComDados, []);
  assert.equal(f11.diagnostico.diasDistintosComprovados, false);
  // Domingo fechado não entra em porDiaSemanaFaixaHora.
  assert.equal(r4Semanas.porDiaSemanaFaixaHora.some(f => f.diaSemana === 0), false);
});

test('HOPE-CAPACITY-COVERAGE-01: meia-noite/fuso, lacunas, escala estimada, hora/duração/unidade ausentes, futuro e unidade real sem prova', () => {
  const HOJE_REF = '2026-11-25';
  const semanalMN = [
    regra(null, 1, '23:00', '24:00'), regra('p1', 1, '23:00', '24:00'),
    regra(null, 2, '00:00', '01:00'), regra('p1', 2, '00:00', '01:00')
  ];
  const histMN = criarEscalaHistorica({
    semanal: semanalMN, fuso: FUSO, empresaId: EMP,
    eventos: [{ id: 'e0', acao: 'excecao_criar', profissional_id: 'p1', created_at: '2026-11-01T12:00:00Z', antes: [], depois: [] }]
  });
  const rMN = diagnosticarCapacidadeHistorica({
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, buffer_min: 0, disponibilidade: { semanal: semanalMN, excecoes: [], historico: histMN } },
    agendamentos: [ag('mn1', SEG2, '23:30', 60, 'concluido')],
    comandos: [], comandoItens: []
  }, SEG2, TER2, { hoje: HOJE_REF });
  const f23 = rMN.porDiaSemanaFaixaHora.find(f => f.diaSemana === 1 && f.hora === 23);
  const f00 = rMN.porDiaSemanaFaixaHora.find(f => f.diaSemana === 2 && f.hora === 0);
  assert.deepEqual(f23.diasComDados, [SEG2]);
  assert.equal(f23.diagnostico.diasDistintosComprovados, true);
  assert.deepEqual(f00.diasComDados, [TER2]);
  assert.equal(f00.diagnostico.diasDistintosComprovados, true);

  // Virada de meia-noite para dia fechado (TER2 00h sem expediente -> D=0): TER2 não conta como dia com capacidade comprovada.
  const semanalSoSeg = [regra(null, 1, '23:00', '24:00'), regra('p1', 1, '23:00', '24:00')];
  const histSoSeg = criarEscalaHistorica({
    semanal: semanalSoSeg, fuso: FUSO, empresaId: EMP,
    eventos: [{ id: 'e0', acao: 'excecao_criar', profissional_id: 'p1', created_at: '2026-11-01T12:00:00Z', antes: [], depois: [] }]
  });
  const rMNFechado = diagnosticarCapacidadeHistorica({
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, buffer_min: 0, disponibilidade: { semanal: semanalSoSeg, excecoes: [], historico: histSoSeg } },
    agendamentos: [ag('mn2', SEG2, '23:30', 60, 'concluido')],
    comandos: [], comandoItens: []
  }, SEG2, TER2, { hoje: HOJE_REF });
  const f00Fechado = rMNFechado.porDiaSemanaFaixaHora.find(f => f.diaSemana === 2 && f.hora === 0);
  assert.equal(f00Fechado.D, 0);
  assert.deepEqual(f00Fechado.diasComDados, []);
  assert.equal(f00Fechado.diagnostico.diasDistintosComprovados, false);

  // Cenários que DEVEM falhar fechado (diasComDados === null && diasDistintosComprovados === false):
  const semanalBase = [regra(null, 1, '09:00', '10:00'), regra('p1', 1, '09:00', '10:00')];
  const histBase = criarEscalaHistorica({
    semanal: semanalBase, fuso: FUSO, empresaId: EMP,
    eventos: [{ id: 'e0', acao: 'excecao_criar', profissional_id: 'p1', created_at: '2026-11-01T12:00:00Z', antes: [], depois: [] }]
  });
  const baseLimpa = {
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, buffer_min: 0, disponibilidade: { semanal: semanalBase, excecoes: [], historico: histBase } },
    agendamentos: [], comandos: [], comandoItens: []
  };
  const cenariosSemProva = [
    ['escala estimada', { ...baseLimpa, empresa: { ...baseLimpa.empresa, disponibilidade: { semanal: semanalBase, excecoes: [] } } }, SEG2, SEG2, { hoje: HOJE_REF }],
    ['ausenciaHora', { ...baseLimpa, agendamentos: [ag('sh', SEG2, null, 30, 'concluido')] }, SEG2, SEG2, { hoje: HOJE_REF }],
    ['ausenciaDuracao', { ...baseLimpa, agendamentos: [ag('sd', SEG2, '09:00', null, 'confirmado')] }, SEG2, SEG2, { hoje: HOJE_REF }],
    ['ausenciaUnidade', { ...baseLimpa, agendamentos: [ag('su', SEG2, '09:00', 30, 'concluido', { unidade_id: null })] }, SEG2, SEG2, { hoje: HOJE_REF }],
    ['data futura', baseLimpa, SEG2, '2026-11-30', { hoje: HOJE_REF }],
    ['hoje omitido', baseLimpa, SEG2, SEG2, {}],
    ['hoje invalido', baseLimpa, SEG2, SEG2, { hoje: '2026-02-30' }],
    ['hoje sem minutoAtual', baseLimpa, SEG2, SEG2, { hoje: SEG2 }],
    ['recorte unidade', baseLimpa, SEG2, SEG2, { unidadeId: UNI1, hoje: HOJE_REF }],
    ['reservavelDisponivel false (prof inativo em hoje)', {
      ...baseLimpa,
      profissionais: [prof('p1', { ativo: false })],
      agendamentos: [ag('in1', SEG2, '09:00', 30, 'concluido')]
    }, SEG2, SEG2, { hoje: SEG2, minutoAtual: 1440 }]
  ];
  for (const [nome, ent, deC, ateC, opts] of cenariosSemProva) {
    const out = diagnosticarCapacidadeHistorica(ent, deC, ateC, opts);
    const faixa = out.porDiaSemanaFaixaHora.find(f => f.diaSemana === 1 && f.hora === 9);
    assert.ok(faixa, nome);
    assert.equal(faixa.diasComDados, null, nome);
    assert.equal(faixa.diagnostico.diasDistintosComprovados, false, nome);
  }

  // Hoje em curso com minutoAtual=600 (10:00): 09h (end=600<=600) é passada e comprovada; 10h e 11h são futuras -> null/false.
  const semanal3h = [regra(null, 1, '09:00', '12:00'), regra('p1', 1, '09:00', '12:00')];
  const hist3h = criarEscalaHistorica({
    semanal: semanal3h, fuso: FUSO, empresaId: EMP,
    eventos: [{ id: 'e0', acao: 'excecao_criar', profissional_id: 'p1', created_at: '2026-11-01T12:00:00Z', antes: [], depois: [] }]
  });
  const rHojeCurso = diagnosticarCapacidadeHistorica({
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, buffer_min: 0, disponibilidade: { semanal: semanal3h, excecoes: [], historico: hist3h } },
    agendamentos: [], comandos: [], comandoItens: []
  }, SEG2, SEG2, { hoje: SEG2, minutoAtual: 600 });
  const fh9 = rHojeCurso.porDiaSemanaFaixaHora.find(f => f.diaSemana === 1 && f.hora === 9);
  const fh10 = rHojeCurso.porDiaSemanaFaixaHora.find(f => f.diaSemana === 1 && f.hora === 10);
  const fh11 = rHojeCurso.porDiaSemanaFaixaHora.find(f => f.diaSemana === 1 && f.hora === 11);
  assert.deepEqual(fh9.diasComDados, [SEG2]);
  assert.equal(fh9.diagnostico.diasDistintosComprovados, true);
  assert.equal(fh10.diasComDados, null);
  assert.equal(fh10.diagnostico.diasDistintosComprovados, false);
  assert.equal(fh11.diasComDados, null);
  assert.equal(fh11.diagnostico.diasDistintosComprovados, false);

  // Lacunas em outro profissional (p2 de folga ou em outra hora) ou pendência sem profissional (profissional_id=null) invalidam 09h de p1 no mesmo dia.
  const semanalP1P2 = [
    regra(null, 1, '09:00', '15:00'),
    regra('p1', 1, '09:00', '10:00'),
    regra('p2', 1, '14:00', '15:00')
  ];
  const histP1P2 = criarEscalaHistorica({
    semanal: semanalP1P2, fuso: FUSO, empresaId: EMP,
    eventos: [
      { id: 'ep1', acao: 'excecao_criar', profissional_id: 'p1', created_at: '2026-11-01T12:00:00Z', antes: [], depois: [] },
      { id: 'ep2', acao: 'excecao_criar', profissional_id: 'p2', created_at: '2026-11-01T12:00:00Z', antes: [], depois: [] }
    ]
  });
  const baseP1P2 = {
    profissionais: [prof('p1'), prof('p2')],
    empresa: { id: EMP, slot_padrao: 30, buffer_min: 0, disponibilidade: { semanal: semanalP1P2, excecoes: [], historico: histP1P2 } },
    agendamentos: [], comandos: [], comandoItens: []
  };
  const lacunasCruzadas = [
    ['p2 outra faixa com agendamento sem duracao', { ...baseP1P2, agendamentos: [ag('p2sd', SEG2, '09:00', null, 'confirmado', { profissional_id: 'p2' })] }],
    ['p2 de folga com ausenciaHora', {
      ...baseP1P2,
      empresa: { ...baseP1P2.empresa, disponibilidade: { semanal: semanalBase, excecoes: [], historico: histBase } },
      agendamentos: [ag('p2sh', SEG2, null, 30, 'concluido', { profissional_id: 'p2' })]
    }],
    ['comanda fechada sem duracao e profissional_id null', {
      ...baseP1P2,
      comandos: [{ id: 'cmd1', empresa_id: EMP, unidade_id: UNI1, data: SEG2, status: 'fechado' }],
      comandoItens: [{ id: 'it1', comando_id: 'cmd1', tipo: 'servico', profissional_id: null, servico_id: 's1', duracao_min: null, quantidade: 1 }]
    }]
  ];
  for (const [nome, ent] of lacunasCruzadas) {
    const out = diagnosticarCapacidadeHistorica(ent, SEG2, SEG2, { hoje: HOJE_REF });
    const f9c = out.porDiaSemanaFaixaHora.find(f => f.diaSemana === 1 && f.hora === 9);
    const h9c = out.porFaixaHora.find(f => f.hora === 9);
    // Novos bloqueios afetam SOMENTE diasComDados/diasDistintosComprovados; coberturaIncompleta legada permanece intacta.
    assert.equal(f9c.diasComDados, null, nome);
    assert.equal(f9c.diagnostico.diasDistintosComprovados, false, nome);
    assert.equal(f9c.diagnostico.coberturaIncompleta, false, `${nome}: coberturaIncompleta legada em porDiaSemanaFaixaHora`);
    assert.equal(h9c.diagnostico.coberturaIncompleta, false, `${nome}: coberturaIncompleta legada em porFaixaHora`);
    assert.equal(out.diagnostico.coberturaIncompleta, true, `${nome}: topo mantém coberturaIncompleta=true`);
  }

  // Atividade (A_h>0) sob escala estimada com J_h=0, D_h=0 em SEG1 + SEG2 reconstruída => falha prova de dias sem alterar coberturaIncompleta legada.
  const regH = (d, ini, fim) => ({ diaSemana: d, inicio: ini, fim, aCadaSemanas: 1, semanaAncora: null });
  const histMisto = criarEscalaHistorica({
    semanal: semanalBase, fuso: FUSO, empresaId: EMP,
    eventos: [{ id: 'em1', acao: 'semanal_definir', profissional_id: 'p1', created_at: '2026-11-20T12:00:00Z', antes: [regH(1, '14:00', '15:00')] }]
  });
  const rAtivEstimada = diagnosticarCapacidadeHistorica({
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, buffer_min: 0, disponibilidade: { semanal: semanalBase, excecoes: [], historico: histMisto } },
    agendamentos: [ag('ae1', SEG1, '09:00', 60, 'concluido')],
    comandos: [], comandoItens: []
  }, SEG1, SEG2, { hoje: HOJE_REF });
  const f9Est = rAtivEstimada.porDiaSemanaFaixaHora.find(f => f.diaSemana === 1 && f.hora === 9);
  const h9Est = rAtivEstimada.porFaixaHora.find(f => f.hora === 9);
  assert.equal(f9Est.diasComDados, null);
  assert.equal(f9Est.diagnostico.diasDistintosComprovados, false);
  assert.equal(f9Est.diagnostico.coberturaIncompleta, false);
  assert.equal(h9Est.diagnostico.coberturaIncompleta, false);

  // Paridade DTO completa sem os 2 campos novos (diasComDados e diasDistintosComprovados) para cenário com lacuna em outro profissional.
  const outComLacunaP2 = diagnosticarCapacidadeHistorica(lacunasCruzadas[0][1], SEG2, SEG2, { hoje: HOJE_REF });
  const f9Stripped = outComLacunaP2.porDiaSemanaFaixaHora.find(f => f.diaSemana === 1 && f.hora === 9);
  const f14Stripped = outComLacunaP2.porDiaSemanaFaixaHora.find(f => f.diaSemana === 1 && f.hora === 14);
  const h9 = outComLacunaP2.porFaixaHora.find(f => f.hora === 9);
  const h14 = outComLacunaP2.porFaixaHora.find(f => f.hora === 14);
  assert.deepEqual(h9.diagnostico, {
    coberturaIncompleta: false,
    escalaEstimada: false,
    ausenciaHora: false,
    ausenciaUnidade: false,
    reservavelDisponivel: true
  });
  assert.equal(h14.diagnostico.coberturaIncompleta, true);
  assert.equal(f14Stripped.diagnostico.coberturaIncompleta, true);
  const { diasDistintosComprovados: _d9, ...diagLegadoF9 } = f9Stripped.diagnostico;
  assert.deepEqual(diagLegadoF9, {
    coberturaIncompleta: false,
    escalaEstimada: false,
    ausenciaHora: false,
    ausenciaUnidade: false,
    reservavelDisponivel: true
  });
});

test('HOPE-CAPACITY-COVERAGE-01: fonte ausente (undefined/null) bloqueia prova nova e preserva paridade DTO vs [] explícito', () => {
  const HOJE_REF = '2026-11-30';
  const semanalBase = [regra(null, 1, '09:00', '10:00'), regra('p1', 1, '09:00', '10:00')];
  const histBase = criarEscalaHistorica({
    semanal: semanalBase, fuso: FUSO, empresaId: EMP,
    eventos: [{ id: 'ev1', acao: 'excecao_criar', profissional_id: 'p1', created_at: '2026-11-01T12:00:00Z', antes: [], depois: [] }]
  });
  const baseLimpa = {
    profissionais: [prof('p1')],
    empresa: { id: EMP, slot_padrao: 30, buffer_min: 0, disponibilidade: { semanal: semanalBase, excecoes: [], historico: histBase } },
    agendamentos: [], comandos: [], comandoItens: []
  };
  const stripNovosCampos = dto => ({
    ...dto,
    porDiaSemanaFaixaHora: dto.porDiaSemanaFaixaHora.map(({ diasComDados, diagnostico, ...rest }) => {
      const { diasDistintosComprovados, ...diagLegado } = diagnostico;
      return { ...rest, diagnostico: diagLegado };
    })
  });

  const comArraysExplicitos = diagnosticarCapacidadeHistorica(baseLimpa, SEG2, SEG2, { hoje: HOJE_REF });
  const fExp = comArraysExplicitos.porDiaSemanaFaixaHora.find(f => f.diaSemana === 1 && f.hora === 9);
  assert.deepEqual(fExp.diasComDados, [SEG2]);
  assert.equal(fExp.diagnostico.diasDistintosComprovados, true);
  const esperadoBaseSemNovos = stripNovosCampos(comArraysExplicitos);

  for (const campo of ['agendamentos', 'comandos', 'comandoItens']) {
    for (const ausenteVal of [undefined, null]) {
      const entAusente = { ...baseLimpa };
      if (ausenteVal === undefined) delete entAusente[campo];
      else entAusente[campo] = null;
      const outAus = diagnosticarCapacidadeHistorica(entAusente, SEG2, SEG2, { hoje: HOJE_REF });
      const fAus = outAus.porDiaSemanaFaixaHora.find(f => f.diaSemana === 1 && f.hora === 9);
      assert.equal(fAus.diasComDados, null, `${campo}=${String(ausenteVal)}`);
      assert.equal(fAus.diagnostico.diasDistintosComprovados, false, `${campo}=${String(ausenteVal)}`);
      assert.equal(fAus.diagnostico.coberturaIncompleta, false, `${campo}=${String(ausenteVal)}: coberturaIncompleta legada intacta`);
      assert.deepEqual(stripNovosCampos(outAus), esperadoBaseSemNovos, `paridade DTO com ${campo}=${String(ausenteVal)}`);
    }
  }
});

test('HOPE-CAPACITY-COVERAGE-01: paridade DTO anterior (sem PII/taxas/campos extras fora de porDiaSemanaFaixaHora) e benchmark leve 6 meses', () => {
  const profs = Array.from({ length: 10 }, (_, i) => prof(`p${i + 1}`));
  const semanal = [
    ...[1, 2, 3, 4, 5].map(d => regra(null, d, '09:00', '18:00')),
    ...profs.flatMap(p => [1, 2, 3, 4, 5].map(d => regra(p.id, d, '09:00', '18:00')))
  ];
  const hist = criarEscalaHistorica({
    semanal, fuso: FUSO, empresaId: EMP,
    eventos: profs.map((p, i) => ({ id: `ev${i}`, acao: 'excecao_criar', profissional_id: p.id, created_at: '2026-01-01T12:00:00Z', antes: [], depois: [] }))
  });
  const entradaBench = {
    profissionais: profs,
    empresa: { id: EMP, slot_padrao: 30, buffer_min: 0, disponibilidade: { semanal, excecoes: [], historico: hist } },
    agendamentos: [], comandos: [], comandoItens: []
  };

  const t0 = performance.now();
  const r = diagnosticarCapacidadeHistorica(entradaBench, '2026-05-01', '2026-10-31', { hoje: '2026-11-01' });
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 3000, `benchmark 6m x 10 profs levou ${Math.round(elapsedMs)}ms`);

  // Paridade DTO: diasComDados e diasDistintosComprovados existem APENAS em porDiaSemanaFaixaHora.
  assert.equal('diasComDados' in r.totais, false);
  assert.equal('diasDistintosComprovados' in r.totais.diagnostico, false);
  assert.equal('diasComDados' in r.porDiaSemana[0], false);
  assert.equal('diasComDados' in r.porFaixaHora[0], false);
  assert.equal('diasComDados' in r.porProfissionalDia[0], false);

  const fSeg9 = r.porDiaSemanaFaixaHora.find(f => f.diaSemana === 1 && f.hora === 9);
  assert.equal(fSeg9.diagnostico.diasDistintosComprovados, true);
  assert.equal(fSeg9.diasComDados.length, 26); // 26 segundas entre 2026-05-01 e 2026-10-31
  assert.equal(fSeg9.observacoes, 260); // 10 profs x 26 segundas
  assert.equal(new Set(fSeg9.diasComDados).size, fSeg9.diasComDados.length);
  // Sem PII nem taxas/financeiro na faixa.
  const chavesFaixa = Object.keys(fSeg9);
  for (const proibido of ['nome', 'email', 'telefone', 'cpf', 'taxa', 'preco', 'cashback', 'comissao']) {
    assert.equal(chavesFaixa.includes(proibido), false);
  }
});


// HOPE-CAPACITY-DECOMP-01: jornada = ocupado + bloqueado + livre; sobreposição e fora de escala à parte.
const semanalDecomp = (inicio = '09:00', fim = '17:00', dia = 1) => [regra(null, dia, inicio, fim), regra('p1', dia, inicio, fim)];
const entradaDecomp = (agendamentos, { semanal = semanalDecomp(), excecoes = [], profissionais = [prof('p1')] } = {}) => ({
  profissionais,
  empresa: { id: EMP, slot_padrao: 30, buffer_min: 0, disponibilidade: { semanal, excecoes } },
  agendamentos, comandos: [], comandoItens: []
});
const HOJE_DECOMP = { hoje: '2026-12-01', minutoAtual: 0 };
const todasAsLinhas = r => [r.totais, ...r.porProfissionalDia, ...r.porProfissional, ...r.porDiaSemana, ...r.porFaixaHora, ...r.porDiaSemanaFaixaHora];
const conferirParticao = (linha, rotulo) => {
  const d = linha.decomposicao;
  assert.equal(d.baseMin, linha.J, rotulo);
  if (d.motivoIndisponivel) {
    assert.deepEqual([d.ocupadoMin, d.bloqueadoMin, d.livreMin, d.ocupadoPct, d.bloqueadoPct, d.livrePct], [null, null, null, null, null, null], rotulo);
    return;
  }
  assert.ok(d.ocupadoMin >= 0 && d.bloqueadoMin >= 0 && d.livreMin >= 0, rotulo);
  assert.equal(d.ocupadoMin + d.bloqueadoMin + d.livreMin, d.baseMin, rotulo);
  assert.equal(Math.round(10 * d.ocupadoPct) + Math.round(10 * d.bloqueadoPct) + Math.round(10 * d.livrePct), 1000, rotulo);
};

test('decomposição: ocupado, bloqueado e livre sobre a jornada; sobreposição e fora da escala não somam ao 100%', () => {
  const excecoes = [exc('p1', 'bloqueio', SEG2, '12:00', '13:00')];
  const r = diagnosticarCapacidadeHistorica(entradaDecomp([
    ag('a1', SEG2, '09:00', 180),
    ag('a2', SEG2, '09:00', 60), // simultâneo ao a1: não ocupa minuto novo
    ag('a3', SEG2, '13:00', 120, 'confirmado'),
    ag('a4', SEG2, '17:00', 30), // depois do expediente
    ag('a5', SEG2, '13:00', 30, 'agendado'), // overbooking só de agenda (nada executado)
    ag('a6', SEG2, '19:00', 45, 'confirmado') // agendado fora da escala
  ], { excecoes }), SEG2, SEG2, HOJE_DECOMP);
  const esperado = {
    baseMin: 480, ocupadoMin: 300, bloqueadoMin: 60, livreMin: 120,
    ocupadoPct: 62.5, bloqueadoPct: 12.5, livrePct: 25,
    sobreposicaoExecutadaMin: 60, sobreposicaoAgendaMin: 90, agendaUnicaMin: 375, sobreposicaoAgendaPct: 24,
    foraEscalaMin: 75, escalaEstimada: true, periodoParcial: false, motivoIndisponivel: null
  };
  assert.deepEqual(r.totais.decomposicao, esperado);
  assert.deepEqual(r.porProfissionalDia[0].decomposicao, esperado);
  assert.deepEqual(r.porProfissional[0].decomposicao, esperado);
  assert.equal(r.porProfissional[0].profissionalId, 'p1');
  const h17 = r.porFaixaHora.find(f => f.hora === 17).decomposicao;
  assert.deepEqual([h17.baseMin, h17.foraEscalaMin, h17.sobreposicaoAgendaMin, h17.motivoIndisponivel], [0, null, null, 'sem_base']);
  assert.equal(r.porDiaSemana[0].decomposicao.foraEscalaMin, 75);
});

test('decomposição: propriedade — partição exata em cenários variados e duplicata não altera o ocupado', () => {
  let semente = 20261226;
  const sorteio = n => { semente = (semente * 48271) % 2147483647; return semente % n; };
  const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  for (let caso = 0; caso < 200; caso++) {
    const abre = 480 + sorteio(8) * 15;
    const fecha = abre + 240 + sorteio(20) * 15;
    const bloqueio = abre + sorteio(12) * 15;
    const excecoes = sorteio(2) ? [exc('p1', 'bloqueio', SEG2, hhmm(bloqueio), hhmm(bloqueio + 15 + sorteio(8) * 5))] : [];
    const agendas = Array.from({ length: sorteio(9) }, (_, i) =>
      ag('q' + i, SEG2, hhmm(420 + sorteio(140) * 5), 5 + sorteio(30) * 5, sorteio(2) ? 'concluido' : 'confirmado'));
    const opcoes = { semanal: semanalDecomp(hhmm(abre), hhmm(fecha)), excecoes };
    const r = diagnosticarCapacidadeHistorica(entradaDecomp(agendas, opcoes), SEG2, SEG2, HOJE_DECOMP);
    for (const linha of todasAsLinhas(r)) conferirParticao(linha, `caso ${caso}`);
    if (!agendas.length) continue;
    const comCopia = diagnosticarCapacidadeHistorica(
      entradaDecomp([...agendas, { ...agendas[0], id: 'copia' }], opcoes), SEG2, SEG2, HOJE_DECOMP);
    assert.equal(comCopia.totais.decomposicao.ocupadoMin, r.totais.decomposicao.ocupadoMin, `caso ${caso}`);
  }
});

test('decomposição: dia fechado, ausência e escala não publicada ficam sem base (null, nunca 0%)', () => {
  const fechado = exc(null, 'fechamento', SEG2, null, null);
  const cenarios = [
    entradaDecomp([], { excecoes: [fechado] }),
    entradaDecomp([], { excecoes: [exc('p1', 'ausencia', SEG2, null, null)] }),
    entradaDecomp([], { profissionais: [prof('p1', { escala_publicada_em: null })] })
  ];
  for (const entrada of cenarios) {
    const d = diagnosticarCapacidadeHistorica(entrada, SEG2, SEG2, HOJE_DECOMP).totais.decomposicao;
    assert.deepEqual([d.baseMin, d.ocupadoPct, d.livrePct, d.motivoIndisponivel], [0, null, null, 'sem_base']);
  }
});

test('decomposição: execução incompleta não vira livre; hoje é período parcial', () => {
  const incompleta = diagnosticarCapacidadeHistorica(entradaDecomp([ag('s1', SEG2, null, 60)]), SEG2, SEG2, HOJE_DECOMP);
  assert.equal(incompleta.totais.decomposicao.motivoIndisponivel, 'dados_incompletos');
  assert.equal(incompleta.totais.decomposicao.livreMin, null);
  const hoje = diagnosticarCapacidadeHistorica(entradaDecomp([]), SEG2, SEG2, { hoje: SEG2, minutoAtual: 600 });
  assert.equal(hoje.totais.decomposicao.periodoParcial, true);
  const semRelogio = diagnosticarCapacidadeHistorica(entradaDecomp([]), SEG2, SEG2);
  assert.equal(semRelogio.totais.decomposicao.periodoParcial, true);
});

test('decomposição: unidade sem prova é indisponível; escopo empresa não depende de unidade_id', () => {
  const entrada = entradaDecomp([ag('u1', SEG2, '09:00', 60, 'concluido', { unidade_id: null })]);
  const unidade = diagnosticarCapacidadeHistorica(entrada, SEG2, SEG2, { ...HOJE_DECOMP, unidadeId: UNI1 });
  assert.equal(unidade.totais.decomposicao.motivoIndisponivel, 'unidade_nao_comprovada');
  for (const linha of todasAsLinhas(unidade)) assert.equal(linha.decomposicao.sobreposicaoExecutadaMin, null);
  assert.equal(unidade.totais.S, 0); // legado intocado
  const empresa = diagnosticarCapacidadeHistorica(entrada, SEG2, SEG2, HOJE_DECOMP);
  assert.equal(empresa.totais.decomposicao.ocupadoMin, 60);
});

test('decomposição: resultado não depende do fuso do processo, inclusive na virada do dia', () => {
  const entrada = entradaDecomp([ag('n1', SEG2, '23:00', 120)], { semanal: [...semanalDecomp('18:00', '24:00'), ...semanalDecomp('00:00', '06:00', 2)] });
  const original = process.env.TZ;
  const calcular = tz => { process.env.TZ = tz; return diagnosticarCapacidadeHistorica(entrada, SEG2, TER2, HOJE_DECOMP); };
  try {
    const sp = calcular(FUSO);
    assert.deepEqual(calcular('Pacific/Kiritimati').totais.decomposicao, sp.totais.decomposicao);
    assert.equal(sp.totais.decomposicao.ocupadoMin, 120);
  } finally {
    if (original === undefined) delete process.env.TZ; else process.env.TZ = original;
  }
});

test('decomposição: sem linha de grade, agenda sobreposta e fora da escala são desconhecidas, nunca 0', () => {
  const entrada = entradaDecomp(
    [ag('i1', SEG2, '10:00', 60), ag('i2', SEG2, '10:00', 60)],
    { excecoes: [exc('p1', 'bloqueio', SEG2, '09:00', '17:00')], profissionais: [prof('p1', { ativo: false })] });
  const r = diagnosticarCapacidadeHistorica(entrada, SEG2, SEG2, HOJE_DECOMP);
  for (const linha of [r.porProfissionalDia[0], r.porProfissional[0], r.porDiaSemana[0], r.totais]) {
    const d = linha.decomposicao;
    assert.deepEqual([d.baseMin, d.bloqueadoMin, d.sobreposicaoExecutadaMin], [480, 480, 60]);
    assert.deepEqual([d.sobreposicaoAgendaMin, d.foraEscalaMin], [null, null]);
  }
});

const extras = d => [d.sobreposicaoExecutadaMin, d.sobreposicaoAgendaMin, d.agendaUnicaMin, d.sobreposicaoAgendaPct, d.foraEscalaMin];

test('decomposição: concluído sem hora não vira zero em sobreposição nem fora da disponibilidade, em nenhum recorte', () => {
  const r = diagnosticarCapacidadeHistorica(
    entradaDecomp([ag('s1', SEG2, null, 60), ag('ok', SEG1, '09:00', 60)]), SEG1, SEG2, HOJE_DECOMP);
  const incompletas = [r.porProfissionalDia.find(l => l.data === SEG2), r.porProfissional[0], r.porDiaSemana.find(l => l.diaSemana === 1), r.totais];
  for (const linha of incompletas) assert.deepEqual(extras(linha.decomposicao), [null, null, null, null, null]);
  for (const f of r.porFaixaHora) assert.equal(f.decomposicao.sobreposicaoExecutadaMin, null, f.faixa);
  assert.deepEqual(extras(r.porProfissionalDia.find(l => l.data === SEG1).decomposicao), [0, 0, 60, 0, 0]);
});

test('decomposição: agenda incompleta não apaga a sobreposição executada, que tem fonte própria', () => {
  const d = diagnosticarCapacidadeHistorica(
    entradaDecomp([ag('c1', SEG2, '09:00', 60), ag('c2', SEG2, '09:00', 60), ag('s2', SEG2, null, 60, 'confirmado')]),
    SEG2, SEG2, HOJE_DECOMP).totais.decomposicao;
  assert.deepEqual(extras(d), [60, null, null, null, null]);
});

test('decomposição: compromisso dentro de bloqueio conta como fora da disponibilidade efetiva, sem somar ao 100%', () => {
  const d = diagnosticarCapacidadeHistorica(entradaDecomp(
    [ag('b1', SEG2, '12:30', 30, 'confirmado')], { excecoes: [exc('p1', 'bloqueio', SEG2, '12:00', '13:00')] }),
  SEG2, SEG2, HOJE_DECOMP).totais.decomposicao;
  assert.deepEqual([d.foraEscalaMin, d.ocupadoMin, d.bloqueadoMin, d.livreMin], [30, 0, 60, 420]);
});

test('decomposição: dia sem base mantém a sobreposição real; razão da agenda soma minutos antes de dividir', () => {
  const fechado = diagnosticarCapacidadeHistorica(entradaDecomp(
    [ag('f1', SEG2, '09:00', 60, 'confirmado'), ag('f2', SEG2, '09:00', 60, 'confirmado')],
    { excecoes: [exc(null, 'fechamento', SEG2, null, null)] }), SEG2, SEG2, HOJE_DECOMP).totais.decomposicao;
  assert.equal(fechado.motivoIndisponivel, 'sem_base');
  assert.deepEqual(extras(fechado), [0, 60, 60, 100, 60]);

  const doisDias = diagnosticarCapacidadeHistorica(entradaDecomp([
    ag('d1', SEG1, '09:00', 60, 'confirmado'), ag('d2', SEG1, '09:00', 60, 'confirmado'),
    ag('d3', SEG2, '09:00', 240, 'confirmado')
  ]), SEG1, SEG2, HOJE_DECOMP).totais.decomposicao;
  assert.deepEqual([doisDias.sobreposicaoAgendaMin, doisDias.agendaUnicaMin, doisDias.sobreposicaoAgendaPct], [60, 300, 20]);
});

test('decomposição: execução sem hora fora de qualquer faixa também torna a sobreposição horária desconhecida', () => {
  const semanal = [...semanalDecomp()];
  const entrada = entradaDecomp(
    [ag('h1', SEG2, '10:00', 60), ag('h2', SEG2, '10:00', 60), ag('h3', SEG2, null, 60, 'concluido', { profissional_id: 'p2' })],
    { semanal, profissionais: [prof('p1'), prof('p2')] });
  const r = diagnosticarCapacidadeHistorica(entrada, SEG2, SEG2, HOJE_DECOMP);
  assert.equal(r.totais.decomposicao.sobreposicaoExecutadaMin, null);
  for (const f of [...r.porFaixaHora, ...r.porDiaSemanaFaixaHora]) {
    assert.equal(f.decomposicao.sobreposicaoExecutadaMin, null, f.faixa);
  }
});
