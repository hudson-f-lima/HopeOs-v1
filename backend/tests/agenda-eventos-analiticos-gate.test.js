// Gate focal — HOPE-AGENDA-EVENTOS-01: leitura analítica pura do status canônico e da trilha da agenda.
// Dados sintéticos, relógio injetado, sem I/O.
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeEventosAgenda } = require('../src/engines/insights/eventosAgenda');

const DE = '2026-11-01';
const ATE = '2026-11-30';
const base = { de: DE, ate: ATE, hoje: '2026-12-26', timeZone: 'America/Sao_Paulo' };
const ag = (id, data, status, cliente_id = 'c-' + id) => ({ id, data, status, cliente_id, horario: '10:00' });
const ev = (agendamento_id, tipo, para, extra = {}, created_at = '2026-11-02T12:00:00Z') =>
  ({ agendamento_id, tipo, payload: { para, ...extra }, created_at });
const calcular = (agendamentos, eventos = [], extra = {}) => computeEventosAgenda({ ...base, ...extra, agendamentos, eventos });

test('reagendamento só é confirmado com vínculo; correção de cliente e status solto não contam', () => {
  const r = calcular([
    ag('a', '2026-11-10', 'reagendado'), ag('a2', '2026-12-05', 'agendado'),
    ag('b', '2026-11-11', 'reagendado'),
    ag('c', '2026-11-12', 'reagendado'),
    ag('d', '2026-11-13', 'reagendado')
  ], [
    ev('a', 'reagendado', 'reagendado', { reagendado_para: 'a2' }),
    ev('a', 'reagendado', 'reagendado', { reagendado_para: 'a2' }), // reenvio não conta de novo
    ev('b', 'cliente_corrigido', 'reagendado', { motivo: 'correcao' }),
    ev('d', 'reagendado', 'reagendado', { reagendado_para: null })
  ]).porDataAgendada;
  assert.deepEqual([r.reagendadosConfirmados, r.correcoesDeCliente, r.reagendadosSemVinculo], [1, 1, 2]);
});

test('vínculo para horário não carregado vale só com o evento reverso', () => {
  const agendas = [ag('a', '2026-11-10', 'reagendado')];
  const ida = ev('a', 'reagendado', 'reagendado', { reagendado_para: 'fora' });
  assert.equal(calcular(agendas, [ida]).porDataAgendada.reagendadosConfirmados, 0);
  const volta = ev('fora', 'reagendado', 'agendado', { reagendado_de: 'a' });
  assert.equal(calcular(agendas, [ida, volta]).porDataAgendada.reagendadosConfirmados, 1);
});

test('cancelamento, vaga repassada, desfazer de sistema e falta são categorias exclusivas', () => {
  const r = calcular([
    ag('x', '2026-11-03', 'cancelado'), ag('v', '2026-11-04', 'cancelado'),
    ag('s', '2026-11-05', 'cancelado'), ag('n', '2026-11-06', 'no_show'), ag('k', '2026-11-07', 'concluido')
  ], [
    ev('x', 'status', 'cancelado'),
    ev('v', 'vaga_repassada', 'cancelado'),
    ev('s', 'status', 'cancelado', { motivo: 'escala_mudou_durante_reserva' }),
    ev('n', 'status', 'no_show')
  ]).porDataAgendada;
  assert.deepEqual(
    [r.total, r.cancelados, r.vagaRepassada, r.desfeitosPeloSistema, r.faltas], [5, 1, 1, 1, 1]);
});

test('data do evento é a do fuso do salão e nunca vem de updated_at; sem trilha fica de fora', () => {
  const r = calcular([
    { ...ag('x', '2026-12-02', 'cancelado'), updated_at: '2026-11-15T12:00:00Z' },
    ag('y', '2026-12-03', 'cancelado'),
    ag('z', '2026-12-04', 'cancelado')
  ], [
    ev('y', 'status', 'cancelado', {}, '2026-12-01T02:59:00Z'), // 30/11 23:59 em São Paulo
    ev('z', 'status', 'cancelado', {}, '2026-12-01T03:00:00Z') // 01/12 00:00 em São Paulo
  ]);
  assert.equal(r.porDataDoEvento.cancelados, 1);
  assert.equal(r.porDataAgendada.cancelados, 0);
  const noPeriodo = calcular([ag('w', '2026-11-20', 'cancelado')]);
  assert.equal(noPeriodo.porDataAgendada.cancelados, 1);
  assert.equal(noPeriodo.cobertura.semTrilha, 1);
});

test('limites do período são inclusivos', () => {
  const r = calcular([
    ag('a', '2026-10-31', 'no_show'), ag('b', DE, 'no_show'), ag('c', ATE, 'no_show'), ag('d', '2026-12-01', 'no_show')
  ]);
  assert.equal(r.porDataAgendada.faltas, 2);
});

test('retorno posterior é associação temporal, só depois da ocorrência e até hoje', () => {
  const r = calcular([
    ag('n', '2026-11-10', 'no_show', 'c1'), ag('r', '2026-11-20', 'concluido', 'c1'),
    ag('x', '2026-11-12', 'cancelado', 'c2'), ag('antes', '2026-11-01', 'concluido', 'c2'),
    ag('y', '2026-11-13', 'cancelado', 'c3'), ag('futuro', '2027-01-05', 'fechado', 'c3'),
    ag('s', '2026-11-14', 'no_show', null)
  ]);
  assert.deepEqual(r.retornoPosterior,
    { janelaDias: 14, base: 3, comAtendimentoPosterior: 1, censurados: 0, observadoAte: '2026-12-26', semCliente: 1, causal: false });
});

test('retorno: janela de 14 dias inclusiva; caso recente é censurado, não perda', () => {
  const r = calcular([
    ag('a', '2026-11-01', 'no_show', 'c1'), ag('a2', '2026-11-15', 'concluido', 'c1'), // dia 14
    ag('b', '2026-11-01', 'no_show', 'c2'), ag('b2', '2026-11-16', 'concluido', 'c2'), // dia 15
    ag('c', '2026-11-11', 'cancelado', 'c3'), // fecha em 25/11: maduro em 26/11
    ag('d', '2026-11-12', 'cancelado', 'c4'), // o 14º dia é hoje: ainda aberto
    ag('e', '2026-11-20', 'no_show', 'c5'), ag('e2', '2026-11-22', 'concluido', 'c5')
  ], [], { hoje: '2026-11-26' }).retornoPosterior;
  assert.deepEqual([r.base, r.comAtendimentoPosterior, r.censurados], [3, 1, 2]);
});

test('resposta não carrega identificadores nem PII e datas inválidas falham', () => {
  const r = calcular([ag('a', '2026-11-10', 'no_show', 'cliente-secreto')]);
  assert.equal(JSON.stringify(r).includes('cliente-secreto'), false);
  assert.throws(() => calcular([], [], { de: ATE, ate: DE }), RangeError);
  assert.throws(() => calcular([], [], { hoje: undefined }), RangeError);
});

// Formato gravado pelo app: em trocar-cliente, extra.para (id do novo horário) sobrescreve payload.para.
test('vaga repassada é datada pelo tipo do evento, no formato que o app grava', () => {
  const r = calcular([ag('v', '2026-11-04', 'cancelado')],
    [ev('v', 'vaga_repassada', 'id-do-novo-horario', { motivo: 'vaga_repassada' })]);
  assert.deepEqual([r.porDataAgendada.vagaRepassada, r.porDataDoEvento.vagaRepassada], [1, 1]);
});

test('criação de série que falhou é desfazer de sistema, não cancelamento do cliente', () => {
  const r = calcular([ag('s', '2026-11-05', 'cancelado')],
    [ev('s', 'status', 'cancelado', { motivo: 'criacao_da_serie_falhou' })]);
  assert.deepEqual(
    [r.porDataAgendada.desfeitosPeloSistema, r.porDataAgendada.cancelados, r.porDataDoEvento.cancelados, r.retornoPosterior.base],
    [1, 0, 0, 0]);
});
