const { test } = require('node:test');
const assert = require('node:assert/strict');
const { calcularAdjacencyScore, buildSlotsDoDia, ordenarPorRecomendacao, aplicarPolitica } = require('../src/engines/SlotEngine');
const { validateSlotsQuery } = require('../src/validators/agenda.validator');

const EMPRESA = 'empresa-a';
const UNIDADE = 'unidade-a';
const PROF = 'prof-a';
const DATA = '2026-10-19';
const slot = (horario, fim, antes = 0, depois = 0) => ({ horario, fim, buracoAntesMin: antes, buracoDepoisMin: depois });
const contexto = {
  inicio: 540, fim: 720, data: DATA, minUtilMin: 60, bufferMin: 0,
  empresa_id: EMPRESA, unidade_id: UNIDADE, profissional_id: PROF,
  agendamentos: [{ empresa_id: EMPRESA, unidade_id: UNIDADE, profissional_id: PROF, data: DATA, horario: '10:00', duracao_min: 30, status: 'agendado' }]
};

test('AdjacencyScore usa 100 para borda de atendimento, 80 para turno, 20 para lacuna curta e 50 por padrão', () => {
  assert.equal(calcularAdjacencyScore(slot('09:30', '10:00'), contexto), 100);
  assert.equal(calcularAdjacencyScore(slot('09:00', '09:30'), contexto), 80);
  assert.equal(calcularAdjacencyScore(slot('11:30', '12:00'), { ...contexto, agendamentos: [] }), 80);
  assert.equal(calcularAdjacencyScore(slot('09:30', '10:00', 15), { ...contexto, agendamentos: [] }), 20);
  assert.equal(calcularAdjacencyScore(slot('10:30', '11:00'), { ...contexto, agendamentos: [] }), 50);
});

test('adjacência ignora outra empresa, unidade, profissional, data e estados inativos', () => {
  for (const alteracao of [
    { empresa_id: 'empresa-b' }, { unidade_id: 'unidade-b' },
    { profissional_id: 'prof-b' }, { data: '2026-10-20' }, { status: 'cancelado' }
  ]) {
    assert.equal(calcularAdjacencyScore(slot('09:30', '10:00'), {
      ...contexto, agendamentos: [{ ...contexto.agendamentos[0], ...alteracao }]
    }), 50);
  }
});

test('todos os horários válidos permanecem presentes e ordem Tetris é optativa', () => {
  const profissional = { id: PROF, empresa_id: EMPRESA, unidade_id: UNIDADE, horario: { seg: { ativo: true, inicio: '09:00', fim: '12:00' } } };
  const empresa = { id: EMPRESA, unidade_id: UNIDADE, slot_padrao: 30, agenda_politica: 'flexivel' };
  const agendamentos = [contexto.agendamentos[0]];
  const agendamentosOutraEmpresa = [
    ...agendamentos,
    { empresa_id: 'empresa-b', unidade_id: UNIDADE, profissional_id: PROF, data: DATA, horario: '09:00', duracao_min: 30, status: 'agendado' }
  ];
  const resultado = buildSlotsDoDia({
    data: DATA, profissional, empresa, servico: { id: 's1', duracao_min: 30 },
    servicosAtivos: [{ id: 's2', duracao_min: 60 }], agendamentos
  });
  const isolado = buildSlotsDoDia({
    data: DATA, profissional, empresa, servico: { id: 's1', duracao_min: 30 },
    servicosAtivos: [{ id: 's2', duracao_min: 60 }], agendamentos: agendamentosOutraEmpresa
  });
  assert.deepEqual(isolado.slots, resultado.slots, 'reservas de outro tenant/unidade não bloqueiam nem pontuam o turno');
  const flex = aplicarPolitica(resultado.slots, 'flexivel', 'recepcao');
  assert.deepEqual(flex.map(item => item.horario), resultado.slots.map(item => item.horario));
  assert.ok(flex.some(item => item.adjacency_score === 100));
  assert.ok(flex.some(item => item.adjacency_score === 20 && item.sugerido === true));
  const tetris = ordenarPorRecomendacao(flex);
  assert.equal(tetris.length, flex.length);
  assert.ok(tetris[0].adjacency_score >= tetris.at(-1).adjacency_score);
  assert.ok(tetris.filter(item => item.adjacency_score >= 80).every(item => item.recomendado));
});

test('ordenar=tetris é opt-in e entradas sem opção mantêm contrato legado', () => {
  const base = { data: DATA, profissionalId: 'aaaaaaaa-0000-0000-0000-000000000001', servicoId: 'bbbbbbbb-0000-0000-0000-000000000001' };
  assert.equal(Object.hasOwn(validateSlotsQuery(base), 'ordenar'), false);
  assert.equal(validateSlotsQuery({ ...base, ordenar: 'tetris' }).ordenar, 'tetris');
  assert.throws(() => validateSlotsQuery({ ...base, ordenar: 'arbitrario' }), { code: 'INVALID_SORT' });
});

test('política compacta mantém recomendação legada sem ocultação criada pelo score', () => {
  const slots = [
    { horario: '09:00', recomendado_politica: true, recomendado: true, adjacency_score: 80 },
    { horario: '09:30', recomendado_politica: false, recomendado: false, adjacency_score: 20 }
  ];
  const marcados = aplicarPolitica(slots, 'compacta', 'recepcao');
  assert.equal(marcados.length, 2);
  assert.deepEqual(marcados.map(item => item.sugerido), [true, false]);
});

test('Split-Time e ofertas automáticas de espera continuam desligados', () => {
  const resultado = buildSlotsDoDia({
    data: DATA,
    profissional: { id: PROF, horario: { seg: { ativo: true, inicio: '09:00', fim: '12:00' } } },
    empresa: { slot_padrao: 30 }, servico: { id: 's1', duracao_min: 30 },
    servicosAtivos: [{ id: 's1', duracao_min: 30 }], agendamentos: []
  });
  assert.ok(resultado.slots.length > 0);
  assert.ok(resultado.slots.every(item => item.resource_id === undefined && item.interleave === undefined));
  assert.equal(resultado.slots.some(item => item.waitlist_offer_sent === true), false);
});


test('buffer mantém adjacência antes e depois e outra unidade não cria recomendação', () => {
  const comBuffer = { ...contexto, bufferMin: 10 };
  assert.equal(calcularAdjacencyScore(slot('09:20', '09:50'), comBuffer), 100);
  assert.equal(calcularAdjacencyScore(slot('10:40', '11:10'), comBuffer), 100);
  assert.equal(calcularAdjacencyScore(slot('09:20', '09:50'), { ...comBuffer, unidade_id: 'outra' }), 50);
  assert.equal(calcularAdjacencyScore(slot('inválido', '10:00'), contexto), 50);
});

test('serviço inativo ou de outra unidade não reduz o limiar da lacuna', () => {
  const profissional = { id: PROF, empresa_id: EMPRESA, unidade_id: UNIDADE, horario: { seg: { ativo: true, inicio: '09:00', fim: '12:00' } } };
  const resultado = buildSlotsDoDia({
    data: DATA, profissional, empresa: { id: EMPRESA, slot_padrao: 30 },
    servico: { id: 's', duracao_min: 30 },
    servicosAtivos: [
      { empresa_id: EMPRESA, unidade_id: UNIDADE, duracao_min: 60, ativo: true },
      { empresa_id: EMPRESA, unidade_id: 'outra', duracao_min: 5, ativo: true },
      { empresa_id: EMPRESA, unidade_id: UNIDADE, duracao_min: 5, ativo: false }
    ], agendamentos: []
  });
  assert.equal(resultado.slots.find(s => s.horario === '09:30').adjacency_score, 20);
  const original = resultado.slots.map(s => ({ ...s }));
  const ordenados = ordenarPorRecomendacao(resultado.slots);
  assert.deepEqual(resultado.slots, original);
  assert.deepEqual(ordenados.filter(s => s.adjacency_score === 80).map(s => s.horario), ['09:00', '11:30']);
});

test('API de slots mantém todas as opções e só ordena com opt-in autenticado', async () => {
  process.env.SUPABASE_URL = 'https://example.invalid';
  process.env.SUPABASE_SECRET_KEY = 'm21-fixture';
  const { installMemoryBackend } = require('../src/dev/memoryBackend');
  const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
  const { setAuthProvider } = require('../src/auth/provider');
  const clock = require('../src/config/clock');
  const { app } = require('../src/app');
  const E = 'a2100000-0000-4000-8000-000000000001';
  const P = 'a2100000-0000-4000-8000-000000000002';
  const S = 'a2100000-0000-4000-8000-000000000003';
  const U = 'a2100000-0000-4000-8000-000000000004';
  installMemoryBackend({
    empresas: [{ id: E, slot_padrao: 30, agenda_politica: 'flexivel', horario_por_dia: { seg: { ativo: true, inicio: '09:00', fim: '12:00' } } }],
    profissionais: [{ id: P, empresa_id: E, ativo: true, horario: { seg: { ativo: true, inicio: '09:00', fim: '12:00' } } }],
    servicos: [{ id: S, empresa_id: E, ativo: true, duracao_min: 30 }],
    agendamentos: [{ id: 'ocupado', empresa_id: E, profissional_id: P, data: DATA, horario: '10:00', duracao_min: 30, status: 'agendado' }]
  });
  setIdentityStore(createMemoryIdentityStore({
    app_users: [{ id: U, email: 'm21@example.invalid', ativo: true }],
    empresa_memberships: [{ id: E, empresa_id: E, user_id: U, status: 'ativo', role: 'admin' }]
  }));
  setAuthProvider({ async getUser() { return { id: U, email: 'm21@example.invalid' }; } });
  clock.definirRelogio(() => new Date('2026-10-18T12:00:00Z'));
  const servidor = app.listen(0, '127.0.0.1');
  await require('node:events').once(servidor, 'listening');
  try {
    const url = 'http://127.0.0.1:' + servidor.address().port + '/api/agenda/slots?data=' + DATA + '&profissionalId=' + P + '&servicoId=' + S;
    assert.equal((await fetch(url)).status, 401);
    const headers = { authorization: 'Bearer h.admin.s' };
    const normal = await fetch(url, { headers });
    const tetris = await fetch(url + '&ordenar=tetris&empresa_id=forjada', { headers });
    assert.equal(normal.status, 200);
    assert.equal(tetris.status, 200);
    const a = (await normal.json()).data.slots;
    const b = (await tetris.json()).data.slots;
    assert.ok(a.length > 0);
    assert.deepEqual(a.map(s => s.horario), a.map(s => s.horario).sort());
    assert.deepEqual(b, ordenarPorRecomendacao(a));
    assert.deepEqual([...b].sort((x, y) => x.horario.localeCompare(y.horario)), a);
    assert.ok(b.every(s => s.sugerido && s.recomendado === (s.adjacency_score >= 80)));
  } finally {
    clock.definirRelogio();
    await new Promise(resolve => servidor.close(resolve));
  }
});

test('confirmação pública continua fail-closed quando disp_versao está indisponível', () => {
  const { spawnSync } = require('node:child_process');
  const path = require('node:path');
  const resultado = spawnSync(process.execPath, [path.join(__dirname, 'agendamento-publico-gate.test.js')], {
    encoding: 'utf8', timeout: 120000
  });
  assert.equal(resultado.status, 0, resultado.stdout + resultado.stderr);
  assert.match(resultado.stdout, /P19 versão da escala/);
});
