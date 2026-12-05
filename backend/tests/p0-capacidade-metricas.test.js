process.env.API_ACCESS_TOKEN ||= 'p0-capacidade-token';
process.env.SUPABASE_URL ||= 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY ||= 'p0-capacidade';
process.env.APP_TIMEZONE ||= 'America/Sao_Paulo';

// P0 do Blueprint 6.0 (E07, seções 15, 22 e 23), caracterização das três métricas de capacidade.
// NÃO é um gate de correção: fixa o comportamento ATUAL. Nome começando com [INCONSISTENTE] = o
// comportamento fixado contradiz o Blueprint ou a própria documentação; o relatório p0/capacidade.md explica.
//
// Convenção das fixtures: 2026-11-23 é segunda-feira (dow 1), 24 terça (2), 25 quarta (3).
// Escala pela disponibilidade (013): unidade e profissional "p" com os mesmos períodos.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { ocupacaoDoPeriodo, ocupacaoPorProfissionalDia, somarOcupacao } = require('../src/engines/insights/metricasPeriodo');
const occupancy = require('../src/engines/insights/occupancy');
const { computeCockpit } = require('../src/engines/insights/cockpit');
const { computeDesempenhoSalao } = require('../src/engines/insights/desempenhoSalao');
const { criarEscalaHistorica } = require('../src/engines/escalaHistorica');
const { marcadoresDoDia } = require('../src/engines/MarcadoresAgendaEngine');

const SEG = '2026-11-23';
const TER = '2026-11-24';
const QUA = '2026-11-25';

const prof = (id, extra = {}) => ({ id, nome: id, ativo: true, escala_publicada_em: '2026-01-01T00:00:00Z', ...extra });
const faixa = (profissional_id, inicio, fim, dia_semana = 1) => ({ profissional_id, inicio, fim, dia_semana });
const escala = (...semanal) => ({ slot_padrao: 30, disponibilidade: { semanal, excecoes: [] } });
const exec = (id, data, horario, duracao_min, extra = {}) =>
  ({ id, data, horario, duracao_min, status: 'concluido', profissional_id: 'p', servico_id: 's', cliente_id: 'c1', ...extra });
const entrada = (agendamentos, empresa, profissionais = [prof('p')]) =>
  ({ profissionais, empresa, agendamentos, comandos: [], comandoItens: [] });
const finito = r => Object.values(r).every(v => typeof v !== 'number' || Number.isFinite(v));

// ---------------------------------------------------------------------------------------------
// 1. Intensidade (capacidade.ocupacao_realizada) × preenchimento (capacidade.preenchimento_realizado)
// ---------------------------------------------------------------------------------------------

test('C01 intensidade passa de 100% e preenchimento fica em 100%: 240 min executados sobre 180 min de escala', () => {
  // Escala segunda 09:00–12:00 = 180 min. Execuções 09:00–11:00 e 10:00–12:00 (120 + 120 = 240 min).
  // Intensidade = 240 ÷ 180 = 133,3%. União dos intervalos = 09:00–12:00 = 180 min, toda dentro da escala = 100%.
  // Simultâneo = 10:00–11:00 = 60 min; nada fora da escala.
  const empresa = escala(faixa(null, '09:00', '12:00'), faixa('p', '09:00', '12:00'));
  const r = ocupacaoDoPeriodo(entrada([exec('a1', SEG, '09:00', 120), exec('a2', SEG, '10:00', 120)], empresa), SEG, SEG);
  assert.deepEqual(
    [r.minutosRealizados, r.minutosDisponiveis, r.minutosPreenchidos, r.ocupacaoRealizadaPct, r.preenchimentoGradePct, r.minutosSobrepostos, r.minutosForaDaEscala],
    [240, 180, 180, 133.3, 100, 60, 0]
  );
  assert.equal(r.coberturaParcial, false);
});

test('C02 três serviços empilhados: intensidade 300%, preenchimento continua 100% (nunca mais)', () => {
  // 3 × 180 min às 09:00 sobre 180 min de escala: 540 ÷ 180 = 300%. União = 180 = 100%. Simultâneo = 180.
  const empresa = escala(faixa(null, '09:00', '12:00'), faixa('p', '09:00', '12:00'));
  const ags = ['a1', 'a2', 'a3'].map(id => exec(id, SEG, '09:00', 180));
  const r = ocupacaoDoPeriodo(entrada(ags, empresa), SEG, SEG);
  assert.deepEqual([r.ocupacaoRealizadaPct, r.preenchimentoGradePct, r.minutosSobrepostos], [300, 100, 180]);
  // Os campos legados da PWA anterior acompanham o PREENCHIMENTO, não a intensidade.
  assert.equal(r.ocupacaoPct, 100);
  assert.equal(r.minutosOcupados, 180);
});

test('C02b propriedade (200 sorteios determinísticos): preenchimento ∈ [0,100], intensidade ≥ preenchimento, nada NaN ou Infinity', () => {
  let semente = 20261129;
  const sorteio = (min, max) => {
    semente = (Math.imul(semente, 1664525) + 1013904223) >>> 0;
    return min + (semente % (max - min + 1));
  };
  const empresa = escala(faixa(null, '09:00', '12:00'), faixa('p', '09:00', '12:00'));
  let acimaDe100 = 0;
  for (let i = 0; i < 200; i++) {
    const n = sorteio(0, 6);
    const ags = Array.from({ length: n }, (_, k) => {
      const inicio = sorteio(96, 144) * 5; // 08:00 a 12:00, de 5 em 5 min
      const hh = String(Math.floor(inicio / 60)).padStart(2, '0');
      const mm = String(inicio % 60).padStart(2, '0');
      return exec('a' + k, SEG, `${hh}:${mm}`, sorteio(1, 36) * 5);
    });
    const r = ocupacaoDoPeriodo(entrada(ags, empresa), SEG, SEG);
    assert.ok(finito(r), 'sorteio ' + i);
    assert.ok(r.preenchimentoGradePct >= 0 && r.preenchimentoGradePct <= 100, `preenchimento ${r.preenchimentoGradePct} no sorteio ${i}`);
    assert.ok(r.ocupacaoRealizadaPct >= r.preenchimentoGradePct, `intensidade ${r.ocupacaoRealizadaPct} < preenchimento ${r.preenchimentoGradePct} no sorteio ${i}`);
    assert.equal(r.minutosRealizados, ags.reduce((s, a) => s + a.duracao_min, 0), 'sem multiplicação nem corte: soma das durações');
    if (r.ocupacaoRealizadaPct > 100) acimaDe100++;
  }
  assert.ok(acimaDe100 > 20, 'o sorteio exercita de fato a intensidade acima de 100% (' + acimaDe100 + ' casos)');
});

test('C02c controle negativo: sem execuções a intensidade é 0 (capacidade positiva), não nula; a escala existe', () => {
  const empresa = escala(faixa(null, '09:00', '12:00'), faixa('p', '09:00', '12:00'));
  const r = ocupacaoDoPeriodo(entrada([], empresa), SEG, SEG);
  assert.deepEqual([r.minutosDisponiveis, r.ocupacaoRealizadaPct, r.preenchimentoGradePct], [180, 0, 0]);
});

// ---------------------------------------------------------------------------------------------
// 2. Capacidade zero: indisponível (null), nunca zero inventado nem infinito
// ---------------------------------------------------------------------------------------------

test('C03 capacidade zero com produção: percentuais nulos, minutos preservados, sem NaN/Infinity', () => {
  // Segunda tem escala, mas "p" não publicou a escala (ESCALA_NAO_PUBLICADA): capacidade 0. Execução de 45 min às 09:00.
  const empresa = escala(faixa(null, '09:00', '10:00'), faixa('p', '09:00', '10:00'));
  const semEscala = entrada([exec('a1', SEG, '09:00', 45)], empresa, [prof('p', { escala_publicada_em: null })]);
  const r = ocupacaoDoPeriodo(semEscala, SEG, SEG);
  assert.deepEqual(
    [r.minutosDisponiveis, r.minutosRealizados, r.ocupacaoRealizadaPct, r.preenchimentoGradePct, r.ocupacaoPct, r.minutosOcupados, r.minutosSemExpediente],
    [0, 45, null, null, null, 0, 45]
  );
  assert.ok(finito(r));
  // Controle negativo: com a escala publicada, a MESMA produção vira 45 ÷ 60 = 75%.
  const comEscala = ocupacaoDoPeriodo(entrada([exec('a1', SEG, '09:00', 45)], empresa), SEG, SEG);
  assert.deepEqual([comEscala.minutosDisponiveis, comEscala.ocupacaoRealizadaPct, comEscala.preenchimentoGradePct], [60, 75, 75]);
});

test('C03b capacidade zero sem produção, sem profissionais e lista vazia: tudo nulo, nada zero inventado', () => {
  const vazio = ocupacaoDoPeriodo(entrada([], escala(faixa(null, '09:00', '10:00')), []), SEG, TER);
  assert.deepEqual([vazio.minutosDisponiveis, vazio.minutosRealizados, vazio.ocupacaoRealizadaPct, vazio.preenchimentoGradePct], [0, 0, null, null]);
  const soma = somarOcupacao([]);
  assert.deepEqual([soma.ocupacaoRealizadaPct, soma.preenchimentoGradePct, soma.ocupacaoPct], [null, null, null]);
  assert.ok(finito(vazio) && finito(soma));
});

test('C03c capacidadeHistoricaEstimada mede a cobertura (D-107): estimada sem a trilha, provada com ela', () => {
  // Antes era `true` sempre. Agora: verdadeiro quando algum dia com capacidade usou escala sem prova da trilha.
  const empresa = escala(faixa(null, '09:00', '10:00', 2), faixa('p', '09:00', '10:00', 2));
  const sem = ocupacaoDoPeriodo(entrada([], empresa), TER, TER);
  assert.deepEqual([sem.capacidadeHistoricaEstimada, sem.coberturaEscala.estimados], [true, 1], 'sem trilha: estimada');
  const h = criarEscalaHistorica({ semanal: empresa.disponibilidade.semanal, eventos: [{ acao: 'excecao_criar', created_at: '2026-11-01T12:00:00Z' }], fuso: 'America/Sao_Paulo' });
  const com = ocupacaoDoPeriodo(entrada([], { ...empresa, disponibilidade: { ...empresa.disponibilidade, historico: h } }), TER, TER);
  assert.deepEqual([com.capacidadeHistoricaEstimada, com.coberturaEscala.reconstruidos], [false, 1], 'data coberta pela trilha: provada');
  // Lista vazia: nenhum dia com capacidade, nada estimado.
  assert.equal(somarOcupacao([]).capacidadeHistoricaEstimada, false);
});

test('C03d Cockpit: capacidade zero vira nulo na equipe, no dia da semana e no resumo do mês', () => {
  // Profissional ativo sem nenhuma regra semanal (FOLGA todos os dias). Execução avulsa de 30 min na véspera.
  const empresa = escala(faixa(null, '09:00', '10:00', 1));
  const c = computeCockpit({
    hoje: TER, minutoAtual: 600, empresa, profissionais: [prof('p')],
    agendamentos: [exec('a1', SEG, '09:00', 30)]
  });
  assert.deepEqual([c.ocupacaoMes.minutosDisponiveis, c.ocupacaoMes.minutosRealizados, c.ocupacaoMes.ocupacaoRealizadaPct], [0, 30, null]);
  assert.deepEqual([c.equipe[0].ocupacaoRealizadaPct, c.equipe[0].ocupacaoPct], [null, null]);
  assert.equal(c.ocupacao.porDia[1].aberto, false, 'segunda sem capacidade não é "aberta"');
  assert.equal(c.simulador.receitaPorMinutoCentavos, null, 'sem receita ou sem minuto realizado: sem receita por minuto');
});

test('C03e Desempenho do salão: receita por hora disponível é nula, não 0 nem infinita, quando a escala é zero', () => {
  const empresa = escala(faixa(null, '09:00', '10:00', 2));
  const comandos = [{ id: 'c1', data: SEG, status: 'fechado', cliente_id: 'k1', itens_liquidos_centavos: 5000, receita_empresa_centavos: 5000, total_comissao_centavos: 0, taxa_servico_centavos: 0, total_custo_produtos_centavos: 0 }];
  const comandoItens = [{ id: 'i1', comando_id: 'c1', tipo: 'servico', profissional_id: 'p', servico_id: 's', receita_empresa_centavos: 5000, valor_liquido_centavos: 5000, duracao_min: 30, quantidade: 1 }];
  const d = computeDesempenhoSalao({
    inicio: SEG, fim: SEG, comandos, comandoItens, estornos: [], estornoItens: [], agendamentos: [],
    profissionais: [prof('p')], empresa
  });
  assert.equal(d.minutosDisponiveis, 0);
  assert.equal(d.parteSalaoServicosCentavos, 5000);
  assert.equal(d.parteSalaoServicosPorHoraCentavos, null);
});

// ---------------------------------------------------------------------------------------------
// 3. Utilização prevista (capacidade.utilizacao_prevista)
// ---------------------------------------------------------------------------------------------

const empresaPrevisao = escala(faixa(null, '09:00', '13:00', 2), faixa('p', '09:00', '13:00', 2), faixa(null, '09:00', '13:00', 3), faixa('p', '09:00', '13:00', 3));
const reserva = (id, data, horario, duracao_min, status) => exec(id, data, horario, duracao_min, { status });
const AGENDA_PREVISAO = [
  // Terça (hoje), 10:00 agora: restam 10:00–13:00 = 180 min de escala.
  reserva('t1', TER, '11:00', 60, 'confirmado'), // conta: 60
  reserva('t2', TER, '12:00', 30, 'agendado'), // conta: 30
  reserva('t3', TER, '09:00', 60, 'concluido'), // já aconteceu e não é "compromisso futuro"
  reserva('t4', TER, '11:30', 30, 'no_show'), // falta não ocupa
  reserva('t5', TER, '11:00', 60, 'cancelado'), // cancelado não ocupa
  reserva('t8', TER, '11:00', 60, 'confirmado'), // dupla reserva do mesmo trecho: conta uma vez só
  // Quarta: escala inteira 09:00–13:00 = 240 min. 09:00–11:00 ∪ 10:00–11:00 = 120 min.
  reserva('t6', QUA, '09:00', 120, 'agendado'),
  reserva('t7', QUA, '10:00', 60, 'confirmado'),
  // Segunda (passada, sem escala nesse teste): fora da previsão por ser anterior a hoje.
  reserva('t9', SEG, '09:00', 60, 'agendado')
];

test('C04 utilização prevista: união dos compromissos válidos na escala RESTANTE ÷ escala restante (hoje recortado pelo relógio)', () => {
  // Hoje (terça, 10:00): disponível 180, previsto 60 + 30 = 90 (a dupla reserva t8 e as faltas/cancelados não somam).
  // Quarta: disponível 240, previsto 120. Total: 210 ÷ 420 = 50,0%. A segunda (passada) não entra.
  const grade = occupancy.analisarGrade({ agendamentos: AGENDA_PREVISAO, profissionais: [prof('p')], empresa: empresaPrevisao }, SEG, QUA, { realizadas: [], hoje: TER, minutoAtual: 600 });
  const p = occupancy.previsaoDaGrade(grade, TER, 600);
  assert.deepEqual([p.minutosDisponiveisPrevistos, p.minutosPrevistos, p.ocupacaoPrevistaPct], [420, 210, 50]);
});

test('C04b utilização prevista nunca passa de 100% (reservas empilhadas contam uma vez) e a escala restante zero dá nulo', () => {
  const empilhadas = ['x1', 'x2', 'x3'].map(id => reserva(id, QUA, '09:00', 240, 'agendado'));
  const grade = occupancy.analisarGrade({ agendamentos: empilhadas, profissionais: [prof('p')], empresa: empresaPrevisao }, QUA, QUA, { realizadas: [], hoje: QUA, minutoAtual: 0 });
  assert.deepEqual(
    [occupancy.previsaoDaGrade(grade, QUA, 0).ocupacaoPrevistaPct, occupancy.previsaoDaGrade(grade, QUA, 0).minutosPrevistos],
    [100, 240], '720 min reservados em 240 de escala: 100%, não 300%'
  );
  // Depois do fim do expediente (13:20 = 800): nada restante de hoje. Capacidade zero = nulo, não 0.
  const hoje = occupancy.analisarGrade({ agendamentos: [], profissionais: [prof('p')], empresa: empresaPrevisao }, TER, TER, { realizadas: [], hoje: TER, minutoAtual: 800 });
  assert.deepEqual(occupancy.previsaoDaGrade(hoje, TER, 800), { minutosDisponiveisPrevistos: 0, minutosPrevistos: 0, ocupacaoPrevistaPct: null });
});

test('C04d encaixe fora da escala não infla a utilização prevista: só o trecho DENTRO da escala restante conta', () => {
  // Quarta, escala 09:00–13:00 (240 min). Reservas: 09:00–13:00 inteira + 13:00–14:00 (fora) + 12:30–13:30 (metade fora).
  const grade = occupancy.analisarGrade({
    agendamentos: [reserva('o1', QUA, '09:00', 240, 'agendado'), reserva('o2', QUA, '13:00', 60, 'agendado'), reserva('o3', QUA, '12:30', 60, 'confirmado')],
    profissionais: [prof('p')], empresa: empresaPrevisao
  }, QUA, QUA, { realizadas: [], hoje: TER, minutoAtual: 0 });
  assert.deepEqual(occupancy.previsaoDaGrade(grade, TER, 0), { minutosDisponiveisPrevistos: 240, minutosPrevistos: 240, ocupacaoPrevistaPct: 100 });
});

test('C04c profissional inativo não entra na previsão, nem no numerador nem no denominador', () => {
  const inativo = prof('i', { ativo: false });
  const empresa = escala(...empresaPrevisao.disponibilidade.semanal, faixa('i', '09:00', '13:00', 3));
  const grade = occupancy.analisarGrade({
    agendamentos: [{ ...reserva('r1', QUA, '09:00', 240, 'agendado'), profissional_id: 'i' }, reserva('r2', QUA, '09:00', 60, 'agendado')],
    profissionais: [prof('p'), inativo], empresa
  }, QUA, QUA, { realizadas: [], hoje: TER, minutoAtual: 0 });
  assert.deepEqual(occupancy.previsaoDaGrade(grade, TER, 0), { minutosDisponiveisPrevistos: 240, minutosPrevistos: 60, ocupacaoPrevistaPct: 25 });
});

// ---------------------------------------------------------------------------------------------
// 4. Escala atual aplicada ao passado (reconstrução histórica)
// ---------------------------------------------------------------------------------------------

test('C05 sem a trilha, o período passado usa a escala de HOJE; com a trilha (D-107), a escala da época', () => {
  // 02/11 (segunda): execução 09:00–10:00. Quando aconteceu, a escala era 09:00–10:00 (100%).
  // Hoje a escala semanal é 09:00–12:00. O motor só recebe UMA fotografia: a mesma data passa a dar 60 ÷ 180.
  const passado = [exec('a1', '2026-11-02', '09:00', 60)];
  const naEpoca = ocupacaoDoPeriodo(entrada(passado, escala(faixa(null, '09:00', '10:00'), faixa('p', '09:00', '10:00'))), '2026-11-02', '2026-11-02');
  const hoje = ocupacaoDoPeriodo(entrada(passado, escala(faixa(null, '09:00', '12:00'), faixa('p', '09:00', '12:00'))), '2026-11-02', '2026-11-02');
  assert.deepEqual([naEpoca.minutosDisponiveis, naEpoca.ocupacaoRealizadaPct], [60, 100]);
  assert.deepEqual([hoje.minutosDisponiveis, hoje.ocupacaoRealizadaPct], [180, 33.3]);
  // Não existe parâmetro de vigência: a assinatura aceita só (entrada, de, ate).
  assert.equal(ocupacaoDoPeriodo.length, 3);
  // D-107: com a trilha (a escala de "p" passou de 09–10 para 09–12 em 10/11), 02/11 volta a dar 60 min e 100%.
  const atual = escala(faixa(null, '09:00', '12:00'), faixa('p', '09:00', '12:00'));
  const h = criarEscalaHistorica({ semanal: atual.disponibilidade.semanal, fuso: 'America/Sao_Paulo', eventos: [
    { acao: 'excecao_criar', created_at: '2026-10-20T12:00:00Z' },
    { acao: 'semanal_definir', profissional_id: 'p', created_at: '2026-11-10T12:00:00Z', antes: [{ diaSemana: 1, inicio: '09:00', fim: '10:00' }] },
    { acao: 'semanal_definir', profissional_id: null, created_at: '2026-11-10T12:00:00Z', antes: [{ diaSemana: 1, inicio: '09:00', fim: '10:00' }] }
  ] });
  const comTrilha = ocupacaoDoPeriodo(entrada(passado, { ...atual, disponibilidade: { ...atual.disponibilidade, historico: h } }), '2026-11-02', '2026-11-02');
  assert.deepEqual([comTrilha.minutosDisponiveis, comTrilha.ocupacaoRealizadaPct, comTrilha.capacidadeHistoricaEstimada], [60, 100, false]);
});

test('C05b [INCONSISTENTE] profissional admitido depois do período recebe capacidade retroativa (escala_publicada_em e created_at são ignorados)', () => {
  // "p" foi criado e publicou a escala em 20/11; o período é 02/11. O motor não consulta created_at nem
  // escala_publicada_em contra a data: só se o campo é verdadeiro. Resultado: 60 min de capacidade em 02/11.
  const nova = prof('p', { created_at: '2026-11-20T10:00:00Z', escala_publicada_em: '2026-11-20T10:00:00Z' });
  const empresa = escala(faixa(null, '09:00', '10:00'), faixa('p', '09:00', '10:00'));
  const r = ocupacaoDoPeriodo(entrada([], empresa, [nova]), '2026-11-02', '2026-11-02');
  assert.deepEqual([r.minutosDisponiveis, r.ocupacaoRealizadaPct], [60, 0]);
});

test('C05c inativo: sem execução na data não há capacidade; com execução, a escala ATUAL é aplicada só nessa data', () => {
  // Segunda 23 e terça 24 com escala 09:00–10:00. "p" está inativo e executou só na segunda.
  const empresa = escala(faixa(null, '09:00', '10:00', 1), faixa('p', '09:00', '10:00', 1), faixa(null, '09:00', '10:00', 2), faixa('p', '09:00', '10:00', 2));
  const inativo = prof('p', { ativo: false });
  const r = ocupacaoDoPeriodo(entrada([exec('a1', SEG, '09:00', 30)], empresa, [inativo]), SEG, TER);
  assert.deepEqual([r.minutosDisponiveis, r.minutosRealizados, r.ocupacaoRealizadaPct], [60, 30, 50], 'só a segunda tem capacidade (60), a terça não');
  // Controle negativo: sem nenhuma execução, o inativo some do denominador.
  const sem = ocupacaoDoPeriodo(entrada([], empresa, [inativo]), SEG, TER);
  assert.deepEqual([sem.minutosDisponiveis, sem.ocupacaoRealizadaPct], [0, null]);
});

test('C06 [INCONSISTENTE] o dia corrente entra INTEIRO no denominador do mês: 09:30 com 30 min feitos dá 50%, não 100%', () => {
  // Hoje é a primeira terça do mês, 03/11, 09:30 (570). Escala só na terça, 09:00–10:00 (60 min). Executado: 30 min
  // (09:00–09:30, concluído). Só 30 min da escala já passaram, mas ocupacaoMes divide por 60: `realizadas` vai até
  // `hoje` sem recortar o dia pelo relógio (cockpit.js: ocupacao()). O mesmo vale para a janela do /insights/occupancy.
  const terca3 = '2026-11-03';
  const empresa = escala(faixa(null, '09:00', '10:00', 2), faixa('p', '09:00', '10:00', 2));
  const c = computeCockpit({ hoje: terca3, minutoAtual: 570, empresa, profissionais: [prof('p')], agendamentos: [exec('a1', terca3, '09:00', 30)] });
  assert.deepEqual([c.ocupacaoMes.de, c.ocupacaoMes.ate], ['2026-11-01', terca3]);
  assert.deepEqual([c.ocupacaoMes.minutosDisponiveis, c.ocupacaoMes.minutosRealizados, c.ocupacaoMes.ocupacaoRealizadaPct], [60, 30, 50]);
});

// ---------------------------------------------------------------------------------------------
// 5. Mesmo nome, outra semântica: ocupacaoPct
// ---------------------------------------------------------------------------------------------

test('C07 [INCONSISTENTE] `ocupacaoPct` significa preenchimento por execução em ocupacaoMes e grade com reservas no bloco ocupacao (4 semanas)', () => {
  // Segunda 23/11 (e as três segundas anteriores, sem movimento), escala 09:00–10:00 → janela de 4 semanas = 240 min.
  // Segunda 23: concluído 09:00–09:30 + um "confirmado" 09:30–10:00 que ficou para trás (nunca executado).
  //   Execução: 30 min → intensidade 30 ÷ 240 = 12,5%, preenchimento por execução 12,5%.
  //   Grade (reservas + concluídos): 60 min ocupados ÷ 240 = 25%.
  const empresa = escala(faixa(null, '09:00', '10:00', 1), faixa('p', '09:00', '10:00', 1));
  const c = computeCockpit({
    hoje: TER, minutoAtual: 600, empresa, profissionais: [prof('p')],
    agendamentos: [exec('a1', SEG, '09:00', 30), exec('a2', SEG, '09:30', 30, { status: 'confirmado' })]
  });
  const h = c.ocupacao; // computeCockpit devolve `ocupacao` = o bloco `historico` das 4 semanas
  assert.deepEqual([h.janela.de, h.janela.ate, h.minutosDisponiveis], ['2026-10-27', SEG, 240]);
  assert.deepEqual([h.ocupacaoRealizadaPct, h.preenchimentoGradePct], [12.5, 12.5]);
  assert.equal(h.ocupacaoPct, 25, 'o MESMO nome `ocupacaoPct` aqui inclui reservas não executadas');
  // No resumo do mês, o mesmo nome é só o preenchimento por execução.
  assert.equal(c.ocupacaoMes.ocupacaoPct, c.ocupacaoMes.preenchimentoGradePct);
  assert.notEqual(h.ocupacaoPct, h.preenchimentoGradePct);
});

// ---------------------------------------------------------------------------------------------
// 6. Capacity Yield (E07, seções 22 e 23): denominador e contribuição
// ---------------------------------------------------------------------------------------------

test('C08 contribuição por hora disponível existe no Desempenho, experimental e com o denominador do período (D-107)', () => {
  const d = computeDesempenhoSalao({ inicio: SEG, fim: SEG, comandos: [], comandoItens: [], estornos: [], estornoItens: [], agendamentos: [], profissionais: [prof('p')], empresa: escala(faixa(null, '09:00', '10:00', 1), faixa('p', '09:00', '10:00', 1)) });
  assert.equal(d.minutosDisponiveis, 60);
  assert.deepEqual([d.contribuicaoPorHoraDisponivel.experimental, d.contribuicaoPorHoraDisponivel.horasDisponiveis, d.contribuicaoPorHoraDisponivel.centavosPorHora], [true, 1, 0]);
  // O Cockpit continua sem esse campo (o simulador segue por minuto realizado, I-07).
  const c = computeCockpit({ hoje: TER, minutoAtual: 600, empresa: escala(faixa(null, '09:00', '10:00', 1)), profissionais: [prof('p')] });
  assert.ok(!/contribuicaoporhora/.test(JSON.stringify(Object.keys(c.simulador)).toLowerCase()));
});

test('C08b a aproximação mais próxima é parteSalaoServicosPorHoraCentavos: cota-parte do salão em serviços × 60 ÷ minutos disponíveis', () => {
  // Segunda 23/11: escala de "p" 09:00–11:00 (120 min). Venda de serviço 10000, cota-parte do salão 6000
  // (comissão 4000), taxa 300 e custo de produto 0. Parte do salão em serviços por hora = 6000 × 60 ÷ 120 = 3000.
  // Não é "margem de contribuição": a taxa (300) e o custo registrado NÃO são abatidos da cota-parte por item.
  const empresa = escala(faixa(null, '09:00', '11:00', 1), faixa('p', '09:00', '11:00', 1));
  const comandos = [{ id: 'c1', data: SEG, status: 'fechado', cliente_id: 'k1', itens_liquidos_centavos: 10000, receita_empresa_centavos: 6000, total_comissao_centavos: 4000, taxa_servico_centavos: 300, total_custo_produtos_centavos: 0 }];
  const comandoItens = [{ id: 'i1', comando_id: 'c1', tipo: 'servico', profissional_id: 'p', servico_id: 's', receita_empresa_centavos: 6000, valor_liquido_centavos: 10000, duracao_min: 60, quantidade: 1 }];
  const d = computeDesempenhoSalao({ inicio: SEG, fim: SEG, comandos, comandoItens, estornos: [], estornoItens: [], agendamentos: [], profissionais: [prof('p')], empresa });
  assert.deepEqual([d.minutosDisponiveis, d.parteSalaoServicosCentavos, d.parteSalaoServicosPorHoraCentavos], [120, 6000, 3000]);
  assert.equal(d.resultadoFinanceiro.taxasItensCentavos, 300, 'a taxa existe no resultado, mas não entra na razão por hora');
});

test('C08c [INCONSISTENTE] escopo do numerador ≠ escopo do denominador: venda de quem não tem escala entra na receita por hora', () => {
  // "p" tem escala 09:00–10:00 (60 min) e vendeu 3000 de cota-parte. "q" NÃO tem escala (capacidade 0) e vendeu 3000.
  // Numerador = 6000 (os dois); denominador = 60 min (só "p"). Por hora = 6000 × 60 ÷ 60 = 6000, o dobro do de "p" sozinho.
  const empresa = escala(faixa(null, '09:00', '10:00', 1), faixa('p', '09:00', '10:00', 1));
  const cmd = (id, valor) => ({ id, data: SEG, status: 'fechado', cliente_id: 'k' + id, itens_liquidos_centavos: valor, receita_empresa_centavos: valor, total_comissao_centavos: 0, taxa_servico_centavos: 0, total_custo_produtos_centavos: 0 });
  const item = (id, comando, prof_id, valor) => ({ id, comando_id: comando, tipo: 'servico', profissional_id: prof_id, servico_id: 's', receita_empresa_centavos: valor, valor_liquido_centavos: valor, duracao_min: 30, quantidade: 1 });
  const d = computeDesempenhoSalao({
    inicio: SEG, fim: SEG, comandos: [cmd('1', 3000), cmd('2', 3000)], comandoItens: [item('i1', '1', 'p', 3000), item('i2', '2', 'q', 3000)],
    estornos: [], estornoItens: [], agendamentos: [], profissionais: [prof('p'), prof('q')], empresa
  });
  assert.deepEqual([d.minutosDisponiveis, d.parteSalaoServicosCentavos, d.parteSalaoServicosPorHoraCentavos], [60, 6000, 6000]);
});

test('C08d [INCONSISTENTE] receitaPorMinuto do Cockpit divide pelo minuto REALIZADO, não pelo disponível (R$ por hora trabalhada ≠ por hora disponível)', () => {
  // Janela de 4 semanas até 23/11. Escala de segunda 09:00–10:00 → 4 segundas = 240 min disponíveis.
  // Execução: 60 min na segunda 16/11 (intensidade 25%). Receita da janela: 30000 (comanda fechada em 16/11).
  // receitaPorMinuto = 30000 ÷ 60 min realizados = 500/min (30000/h trabalhada).
  // Por hora DISPONÍVEL seria 30000 ÷ 4 h = 7500/h. O Cockpit usa a primeira para "valer uma hora livre".
  const empresa = escala(faixa(null, '09:00', '10:00', 1), faixa('p', '09:00', '10:00', 1));
  const comandos = [{ id: 'c1', data: '2026-11-16', status: 'fechado', cliente_id: 'k1', itens_liquidos_centavos: 30000, receita_empresa_centavos: 30000, total_recebido_centavos: 30000, taxa_total_centavos: 0 }];
  const comandoItens = [{ id: 'i1', comando_id: 'c1', tipo: 'servico', profissional_id: 'p', servico_id: 's', duracao_min: 60, quantidade: 1, valor_liquido_centavos: 30000 }];
  const c = computeCockpit({ hoje: TER, minutoAtual: 600, empresa, profissionais: [prof('p')], comandos, comandoItens, agendamentos: [] });
  assert.deepEqual([c.ocupacao.minutosDisponiveis, c.ocupacao.minutosRealizados], [240, 60]);
  assert.equal(c.simulador.receitaPorMinutoCentavos, 500);
  assert.notEqual(c.simulador.receitaPorMinutoCentavos * 60, Math.round(30000 / (240 / 60)), '30000/h trabalhada ≠ 7500/h disponível');
});

// ---------------------------------------------------------------------------------------------
// 7. Demanda reprimida: evidência × inferência
// ---------------------------------------------------------------------------------------------

test('C09 só a lista de espera (cadastrada pela equipe) é evidência de pedido não atendido; nenhum fluxo do link público grava nela', () => {
  const raiz = path.join(__dirname, '..', 'src');
  const arquivos = [];
  (function varrer(dir) {
    for (const nome of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, nome.name);
      if (nome.isDirectory()) varrer(p); else if (nome.name.endsWith('.js')) arquivos.push(p);
    }
  })(raiz);
  const escrevem = arquivos.filter(f => /\b(insert|insertScoped|updateScoped|atualizarStatusSe|deleteScoped)\(\s*'lista_espera'/.test(fs.readFileSync(f, 'utf8')))
    .map(f => path.relative(raiz, f));
  assert.deepEqual(escrevem, ['routes/index.js'], 'só a rota autenticada da equipe (espera:gerir) escreve na lista de espera');
  const publico = ['routes/publicBooking.js', 'services/PublicBookingService.js', 'growth/clientIdentityResolver.js']
    .map(arquivo => fs.readFileSync(path.join(raiz, arquivo), 'utf8')).join('\n');
  assert.ok(!publico.includes('lista_espera'), 'o link público não registra pedido recusado nem horário esgotado');
  assert.ok(/HORARIO_OCUPADO/.test(publico) && !/insert\('(agendamento_)?(recusas|tentativas|demanda)/.test(publico), 'HORARIO_OCUPADO só devolve o erro');
});

test('C09b alta ocupação sozinha NÃO gera "demanda reprimida": o alerta de saturação exige pedido na lista de espera', () => {
  // Quarta 25/11: 4 quartas na janela, escala 09:00–10:00, executado e reservado em 100% da grade.
  const empresa = escala(faixa(null, '09:00', '10:00', 3), faixa('p', '09:00', '10:00', 3));
  const quartas = ['2026-11-04', '2026-11-11', '2026-11-18'];
  const agendamentos = quartas.map((d, i) => exec('a' + i, d, '09:00', 60)).concat([exec('a9', '2026-10-28', '09:00', 60)]);
  const base = { hoje: '2026-11-19', minutoAtual: 0, empresa, profissionais: [prof('p')], agendamentos };
  const semEspera = computeCockpit(base);
  assert.ok(semEspera.equipe[0].ocupacaoPct >= 90, 'ocupação alta: ' + semEspera.equipe[0].ocupacaoPct);
  assert.ok(!semEspera.alertas.some(a => a.id.startsWith('profissional_saturado')), 'ocupação alta sem lista de espera: nada de alerta');
  const comEspera = computeCockpit({ ...base, listaEspera: [{ id: 'l1', profissional_id: 'p', status: 'aguardando' }] });
  assert.ok(comEspera.alertas.some(a => a.id === 'profissional_saturado:p'), 'com pedido na lista de espera, o alerta aparece');
  // Pedido já agendado ou cancelado não é demanda aberta.
  const baixado = computeCockpit({ ...base, listaEspera: [{ id: 'l1', profissional_id: 'p', status: 'agendado' }, { id: 'l2', profissional_id: 'p', status: 'cancelado' }] });
  assert.ok(!baixado.alertas.some(a => a.id.startsWith('profissional_saturado')));
});

test('C09c o marcador "espera" do card marca um agendamento que CONSUMIU um item da espera (demanda atendida), não demanda recusada', () => {
  const m = marcadoresDoDia({
    agendamentos: [{ id: 'g1', cliente_id: 'k1', data: TER, horario: '09:00' }, { id: 'g2', cliente_id: 'k2', data: TER, horario: '10:00' }],
    eventos: [{ agendamento_id: 'g1', tipo: 'criado', payload: { espera_baixada: 'l1' } }],
    hoje: TER
  });
  assert.ok(m.g1.includes('espera'));
  assert.ok(!m.g2.includes('espera'));
});

// ---------------------------------------------------------------------------------------------
// 8. Rota /api/insights/occupancy com o banco em memória (contrato dos três campos)
// ---------------------------------------------------------------------------------------------

const clock = require('../src/config/clock');
const { env } = require('../src/config/env');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { createAppError } = require('../src/errors');
const { app } = require('../src/app');

const E = env.DEFAULT_EMPRESA_ID;
const UNIT = 'f0000000-0000-4000-8000-0000000000c1';
const PA = 'a0000000-0000-4000-8000-0000000000c1';
const PB = 'a0000000-0000-4000-8000-0000000000c2'; // sem nenhuma regra semanal: capacidade zero
const USER = { admin: 'c0000000-0000-4000-8000-0000000000c1', recep: 'c0000000-0000-4000-8000-0000000000c2' };
setIdentityStore(createMemoryIdentityStore({
  app_users: Object.values(USER).map(id => ({ id, email: `${id}@t`, nome: id, ativo: true })),
  unidades: [{ id: UNIT, empresa_id: E, nome: 'U', ativo: true }],
  empresa_memberships: [
    { id: 'm1', empresa_id: E, user_id: USER.admin, role: 'admin', status: 'ativo' },
    { id: 'm2', empresa_id: E, user_id: USER.recep, role: 'recepcao', status: 'ativo' }
  ],
  membership_units: [{ membership_id: 'm2', unit_id: UNIT }]
}));
const tokens = { 'p0.admin.s': USER.admin, 'p0.recep.s': USER.recep };
setAuthProvider({ async getUser(t) { if (!tokens[t]) throw createAppError('UNAUTHENTICATED', 'x', 401); return { id: tokens[t] }; } });

const semanalHttp = [
  { id: 'w1', empresa_id: E, profissional_id: null, dia_semana: 1, inicio: '09:00', fim: '13:00', a_cada_semanas: 1, semana_ancora: null },
  { id: 'w2', empresa_id: E, profissional_id: PA, dia_semana: 1, inicio: '09:00', fim: '13:00', a_cada_semanas: 1, semana_ancora: null },
  { id: 'w3', empresa_id: E, profissional_id: null, dia_semana: 2, inicio: '09:00', fim: '13:00', a_cada_semanas: 1, semana_ancora: null },
  { id: 'w4', empresa_id: E, profissional_id: PA, dia_semana: 2, inicio: '09:00', fim: '13:00', a_cada_semanas: 1, semana_ancora: null },
  { id: 'w5', empresa_id: E, profissional_id: null, dia_semana: 3, inicio: '09:00', fim: '13:00', a_cada_semanas: 1, semana_ancora: null },
  { id: 'w6', empresa_id: E, profissional_id: PA, dia_semana: 3, inicio: '09:00', fim: '13:00', a_cada_semanas: 1, semana_ancora: null }
];
const ag = (id, prof_id, data, horario, duracao_min, status) =>
  ({ id: `b0000000-0000-4000-8000-00000000${id}`, empresa_id: E, profissional_id: prof_id, servico_id: null, cliente_id: null, data, horario: horario + ':00', duracao_min, status, valor_centavos: 0 });
installMemoryBackend(structuredClone({
  empresas: [{ id: E, nome: 'Salão P0', slot_padrao: 30, buffer_min: 0 }],
  profissionais: [
    { id: PA, empresa_id: E, nome: 'Ana', ativo: true, overrides: {}, horario: {}, escala_publicada_em: '2026-01-01T00:00:00Z' },
    { id: PB, empresa_id: E, nome: 'Bia', ativo: true, overrides: {}, horario: {}, escala_publicada_em: '2026-01-01T00:00:00Z' }
  ],
  disponibilidade_semanal: semanalHttp, disponibilidade_excecoes: [],
  // Hoje terça 24/11, 10:00 em São Paulo. Segunda 23: Ana executou 09:00–11:00 + 10:00–12:00 (240 min sobre 240 de escala = 100%).
  agendamentos: [
    ag('00000001', PA, SEG, '09:00', 120, 'concluido'), ag('00000002', PA, SEG, '10:00', 120, 'concluido'),
    // Bia sem escala: produção de 30 min na segunda.
    ag('00000003', PB, SEG, '09:00', 30, 'concluido'),
    ag('00000004', PA, TER, '11:00', 60, 'confirmado'), ag('00000005', PA, TER, '12:00', 30, 'agendado'),
    ag('00000006', PA, TER, '11:30', 30, 'no_show'), ag('00000007', PA, QUA, '09:00', 120, 'agendado'), ag('00000008', PA, QUA, '10:00', 60, 'confirmado')
  ],
  comandos: [], comando_itens: [], servicos: [], clientes: []
}));
clock.definirRelogio(() => new Date('2026-11-24T13:00:00Z')); // 10:00 em São Paulo (UTC−3)

let base;
function get(rota, token = 'p0.admin.s') {
  return new Promise((resolve, reject) => {
    http.get(base + rota, { headers: token ? { authorization: `Bearer ${token}` } : {} }, res => {
      let raw = ''; res.on('data', c => { raw += c; });
      res.on('end', () => { let data = null; try { data = JSON.parse(raw); } catch (_) {} resolve({ status: res.statusCode, data }); });
    }).on('error', reject);
  });
}
let server;
test.before(async () => {
  server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { clock.definirRelogio(); server.close(); });

test('C10 HTTP /insights/occupancy: realizada (intensidade e preenchimento) e prevista (utilização) vêm em objetos separados e com denominadores próprios', async () => {
  const r = await get(`/api/insights/occupancy?from=${SEG}&to=${QUA}`);
  assert.equal(r.status, 200);
  const d = r.data.data;
  // Realizada, 23/11 a 24/11 (hoje entra inteiro): capacidade de Ana segunda 240 + terça 240 = 480; Bia 0.
  //   Executados: Ana 240 (segunda), Bia 30 (segunda, sem escala), nada concluído na terça.
  //   Intensidade = 270 ÷ 480 = 56,3% (Bia soma no numerador sem capacidade!). Preenchimento: Ana 09:00–12:00 = 180 ÷ 480 = 37,5%.
  assert.deepEqual([d.realizada.de, d.realizada.ate], [SEG, TER]);
  assert.deepEqual(
    [d.realizada.minutosDisponiveis, d.realizada.minutosRealizados, d.realizada.ocupacaoRealizadaPct, d.realizada.preenchimentoGradePct, d.realizada.minutosSobrepostos, d.realizada.minutosForaDaEscala],
    [480, 270, 56.3, 37.5, 60, 30]
  );
  // Prevista: hoje 10:00 (restam 180 de escala da Ana) + quarta (240). Compromissos: 60 + 30 hoje; quarta 09:00–11:00 = 120.
  assert.deepEqual([d.minutosDisponiveisPrevistos, d.minutosPrevistos, d.ocupacaoPrevistaPct], [420, 210, 50]);
  assert.deepEqual([d.rangePrevisto.from, d.rangePrevisto.horarioInicio], [TER, '10:00']);
});

test('C10b [INCONSISTENTE] na mesma resposta, preenchimentoGradePct (topo, grade com reservas) ≠ realizada.preenchimentoGradePct (execução)', async () => {
  const d = (await get(`/api/insights/occupancy?from=${SEG}&to=${QUA}`)).data.data;
  assert.notEqual(d.preenchimentoGradePct, d.realizada.preenchimentoGradePct, 'mesmo nome de campo, duas definições');
  assert.equal(d.loadFactorPct, d.preenchimentoGradePct, 'legado loadFactorPct acompanha o do topo');
  assert.equal(d.porProfissional.find(p => p.profissionalId === PB).minutosDisponiveis, 0);
  assert.equal(d.porProfissional.find(p => p.profissionalId === PB).preenchimentoGradePct, null, 'capacidade zero = nulo na rota também');
});

test('C10c RBAC e controle negativo: sem token 401; recepção (painel:operacional) lê; período invertido 400', async () => {
  assert.equal((await get(`/api/insights/occupancy?from=${SEG}&to=${QUA}`, null)).status, 401);
  assert.equal((await get(`/api/insights/occupancy?from=${SEG}&to=${QUA}`, 'p0.recep.s')).status, 200);
  assert.equal((await get(`/api/insights/occupancy?from=${QUA}&to=${SEG}`)).status, 400);
});
