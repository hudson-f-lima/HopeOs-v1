process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = 'm21-capacity-fixture';
process.env.APP_TIMEZONE = 'America/Sao_Paulo';
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const clock = require('../src/config/clock');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');
const { CascadeWaitlistService } = require('../src/capacity/CascadeWaitlistService');
const { executarCancelamento } = require('../src/services/PublicBookingService');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { app } = require('../src/app');
const E = 'e1210000-0000-4000-8000-000000000001';
const EB = 'e1210000-0000-4000-8000-000000000002';
const U = 'd1210000-0000-4000-8000-000000000001';
const U2 = 'd1210000-0000-4000-8000-000000000002';
const UB = 'd1210000-0000-4000-8000-000000000003';
const P = 'a1210000-0000-4000-8000-000000000001';
const P2 = 'a1210000-0000-4000-8000-000000000002';
const S = 'b1210000-0000-4000-8000-000000000001';
const R = 'f1210000-0000-4000-8000-000000000001';
const AG = '91210000-0000-4000-8000-000000000001';
const user = i => '81210000-0000-4000-8000-00000000000' + i;
const cli = i => 'c1210000-0000-4000-8000-00000000000' + i;
const NOW = new Date('2026-12-07T12:00:00Z');
const DATA = '2026-12-07';
const horario = { seg: { ativo: true, inicio: '09:00', fim: '18:00' }, ter: { ativo: true, inicio: '09:00', fim: '18:00' } };
let db, repo, service, server, base;
function semear() {
  const clientes = Array.from({ length: 9 }, (_, i) => ({ id: cli(i), empresa_id: E, nome: 'C' + i, ativo: true, avg_return_cycle_days: 20 }));
  clientes[2].opt_out_marketing = true;
  const esperas = [1, 2, 3, 4].map(i => ({ id: '71210000-0000-4000-8000-00000000000' + i,
    empresa_id: E, unidade_id: U, cliente_id: cli(i), servico_id: S, profissional_id: P,
    janela_inicio: '2026-12-07T12:00:00Z', janela_fim: '2026-12-07T18:00:00Z',
    status: 'ativa', created_at: '2026-12-01T0' + i + ':00:00Z' }));
  return installMemoryBackend({
    empresas: [{ id: E, slot_padrao: 30, horario_por_dia: horario, agenda_politica: 'flexivel' }, { id: EB }],
    unidades: [{ id: U, empresa_id: E, ativo: true }, { id: U2, empresa_id: E, ativo: true }, { id: UB, empresa_id: EB, ativo: true }],
    profissionais: [{ id: P, empresa_id: E, ativo: true, horario }, { id: P2, empresa_id: E, ativo: true, horario }],
    servicos: [{ id: S, empresa_id: E, nome: 'S', duracao_min: 30, valor_centavos: 5000, ativo: true }],
    unit_resources: [{ id: R, empresa_id: E, unidade_id: U, nome: 'Cadeira', ativo: true }],
    clientes, waitlist_entries: esperas,
    gap_fill_offers: [{ id: 'cooldown', empresa_id: E, unidade_id: U, waitlist_entry_id: esperas[2].id,
      created_at: '2026-12-07T11:00:00Z', expires_at: '2026-12-07T11:15:00Z', status: 'expired', slot_token: 'antigo'.repeat(8) }],
    agendamentos: [{ id: AG, empresa_id: E, unidade_id: U, resource_id: R, profissional_id: P, servico_id: S,
      cliente_id: cli(0), data: DATA, horario: '10:00', duracao_min: 60, status: 'cancelado' },
      ...[5, 6, 7, 8].map(i => ({ id: 'visita' + i, empresa_id: E, unidade_id: U, cliente_id: cli(i),
        profissional_id: P, data: '2026-11-01', horario: '09:00', duracao_min: 30, status: 'concluido' }))],
    dispatch_queue: []
  });
}
before(async () => {
  setIdentityStore(createMemoryIdentityStore({
    app_users: [1, 2, 3].map(i => ({ id: user(i), email: 'u' + i + '@example.invalid', ativo: true })),
    unidades: [{ id: U, empresa_id: E, ativo: true }, { id: U2, empresa_id: E, ativo: true }],
    empresa_memberships: [1, 2, 3].map(i => ({ id: user(i), empresa_id: E, user_id: user(i), status: 'ativo',
      role: ['admin', 'recepcao', 'profissional'][i - 1], profissional_id: i === 3 ? P : null })),
    membership_units: [2, 3].map(i => ({ membership_id: user(i), unit_id: U }))
  }));
  setAuthProvider({ async getUser(token) { return { id: user(Number(token.split('.')[1])) }; } });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port + '/api';
});
beforeEach(() => {
  clock.definirRelogio(() => NOW);
  db = semear(); repo = new SupabaseRepository(E); service = new CascadeWaitlistService(E, { repo });
});
after(async () => { clock.definirRelogio(); if (server) await new Promise(resolve => server.close(resolve)); });
async function request(path, { method = 'GET', body, role = 1, unit = U } = {}) {
  const response = await fetch(base + path, {
    method, headers: { ...(role ? { authorization: 'Bearer h.' + role + '.s' } : {}), 'x-unidade-id': unit, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  return { status: response.status, body: await response.json() };
}
const disparar = () => service.dispararCascataCancelamento(db.agendamentos[0], { unidadeId: U });
test('Top5 prioriza espera e depois ciclo vencido, exclui opt-out/cooldown e persiste TTL15 sem dispatch', async () => {
  const result = await disparar();
  assert.deepEqual(result.ofertas.map(o => o.cliente_id), [cli(1), cli(4), cli(5), cli(6), cli(7)]);
  assert.equal(new Set(result.ofertas.map(o => o.slot_token)).size, 5);
  assert.ok(result.ofertas.every(o => Date.parse(o.expires_at) - NOW.getTime() === 15 * 60000));
  assert.deepEqual(result.ofertas.map(o => o.origem), ['lista_espera', 'lista_espera', 'ciclo_retorno', 'ciclo_retorno', 'ciclo_retorno']);
  assert.equal(db.dispatch_queue.length, 0);
  assert.equal(db.gap_fill_offers.filter(o => o.status === 'open').length, 5);
  const repetido = await disparar();
  assert.ok(repetido.ofertas.every(o => !result.ofertas.some(a => a.cliente_id === o.cliente_id)));
});
test('limiares exigem futuro até24h, lacuna>=30min e unidade do tenant', async () => {
  for (const patch of [{ duracao_min: 29 }, { data: '2026-12-08', horario: '10:00' }, { horario: '08:00' }, { empresa_id: EB }]) {
    const result = await service.dispararCascataCancelamento({ ...db.agendamentos[0], ...patch }, { unidadeId: U });
    assert.equal(result.ofertas.length, 0);
  }
  const limite = await service.dispararCascataCancelamento({ ...db.agendamentos[0], data: '2026-12-08', horario: '09:00', duracao_min: 30 }, { unidadeId: U });
  assert.ok(limite.ofertas.length > 0);
});
test('cooldown24h encerra no limite e opt-out canônico também é respeitado', async () => {
  db.gap_fill_offers[0].created_at = '2026-12-06T12:00:00Z';
  db.clientes[1].opt_out_em = '2026-12-07T11:00:00Z';
  const result = await disparar();
  assert.ok(result.ofertas.some(o => o.cliente_id === cli(3)));
  assert.equal(result.ofertas.some(o => o.cliente_id === cli(1)), false);
});
test('recurso ocupado por outro profissional não gera oferta para a lacuna', async () => {
  db.agendamentos.push({ id: 'ocupado', empresa_id: E, unidade_id: U, resource_id: R, profissional_id: P2,
    data: DATA, horario: '10:00', duracao_min: 60, status: 'agendado' });
  assert.equal((await disparar()).ofertas.length, 0);
});
test('claim rejeita cliente trocado, expirado e versão ilegível sem reserva parcial', async () => {
  const [oferta] = (await disparar()).ofertas;
  await assert.rejects(service.claimOffer(oferta.slot_token, cli(8), { unidadeId: U }), { statusCode: 409, message: 'Horário não está mais disponível' });
  const row = db.gap_fill_offers.find(o => o.id === oferta.oferta_id);
  row.expires_at = NOW.toISOString();
  await assert.rejects(service.claimOffer(oferta.slot_token, oferta.cliente_id, { unidadeId: U }), { statusCode: 409 });
  row.expires_at = new Date(NOW.getTime() + 60000).toISOString();
  db.disponibilidade_eventos = [{ empresa_id: E, seq: 1 }];
  await assert.rejects(service.claimOffer(oferta.slot_token, oferta.cliente_id, { unidadeId: U }), { statusCode: 409 });
  assert.equal(row.status, 'open');
  assert.equal(db.agendamentos.filter(a => a.status === 'agendado').length, 0);
});
test('espera×espera com tokens distintos confirma uma reserva e um claim', async () => {
  const ofertas = (await disparar()).ofertas.slice(0, 2);
  const resultados = await Promise.allSettled(ofertas.map(o => service.claimOffer(o.slot_token, o.cliente_id, { unidadeId: U })));
  assert.equal(resultados.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(resultados.find(r => r.status === 'rejected').reason.statusCode, 409);
  assert.equal(db.gap_fill_offers.filter(o => o.status === 'claimed').length, 1);
  assert.equal(db.waitlist_entries.filter(e => e.status === 'atendida').length, 1);
});
test('espera×reserva direta mantém um vencedor', async () => {
  const [oferta] = (await disparar()).ofertas;
  const resultados = await Promise.allSettled([
    service.claimOffer(oferta.slot_token, oferta.cliente_id, { unidadeId: U }),
    repo.criarAgendamento({ agendamento: { cliente_id: cli(8), profissional_id: P, servico_id: S, unidade_id: U, resource_id: R,
      data: DATA, horario: '10:00', duracao_min: 30, status: 'agendado', disp_versao: 0 } })
  ]);
  assert.equal(resultados.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(db.agendamentos.filter(a => a.status === 'agendado').length, 1);
});
test('dois profissionais disputam o mesmo recurso com um vencedor', async () => {
  const ofertas = (await disparar()).ofertas.slice(0, 2);
  const segunda = db.gap_fill_offers.find(o => o.id === ofertas[1].oferta_id);
  segunda.profissional_id = P2;
  db.waitlist_entries.find(e => e.id === segunda.waitlist_entry_id).profissional_id = null;
  const resultados = await Promise.allSettled(ofertas.map(o => service.claimOffer(o.slot_token, o.cliente_id, { unidadeId: U })));
  assert.equal(resultados.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(db.gap_fill_offers.filter(o => o.status === 'claimed').length, 1);
});
// D-129: a oferta automática fica desligada. Cancelar libera o horário e não oferece a vaga a ninguém.
const abertas = () => db.gap_fill_offers.filter(o => o.status === 'open').length;
test('controle: a mesma vaga geraria ofertas se o serviço fosse chamado', async () => {
  assert.equal((await disparar()).ofertas.length, 5);
  assert.equal(abertas(), 5);
  assert.equal(db.waitlist_entries.length, 7);
});
test('cancelamento pela equipe não cria oferta automática', async () => {
  db.agendamentos[0].status = 'agendado';
  const response = await request('/agenda/' + AG + '/status', { method: 'PATCH', body: { novoStatus: 'cancelado' } });
  assert.equal(response.status, 200);
  assert.equal(response.body.data.original.status, 'cancelado');
  assert.equal(db.agendamentos[0].status, 'cancelado');
  assert.equal(abertas(), 0);
  assert.equal(db.waitlist_entries.length, 4);
  assert.equal('cascata' in response.body.data, false);
});
test('cancelamento pelo cliente, simples ou em grupo, não cria oferta automática', async () => {
  const cancelar = extra => executarCancelamento({ repo, ag: db.agendamentos[0], etapasAg: [db.agendamentos[0]],
    pode: { cancelar: true }, ehGrupo: false, agora: NOW, ...extra });
  db.agendamentos[0].status = 'agendado';
  await cancelar();
  assert.equal(db.agendamentos[0].status, 'cancelado');
  assert.equal(abertas(), 0);
  assert.equal(db.waitlist_entries.length, 4);
  db = semear();
  const grupo = '91210000-0000-4000-8000-0000000000aa';
  Object.assign(db.agendamentos[0], { status: 'agendado', grupo_id: grupo, grupo_seq: 1 });
  await cancelar({ ehGrupo: true });
  assert.equal(db.agendamentos[0].status, 'cancelado');
  assert.equal(abertas(), 0);
  assert.equal(db.waitlist_entries.length, 4);
});
test('API aplica RBAC, unidade da sessão, cliente associado e recusa tenant do corpo', async () => {
  assert.equal((await request('/unit-resources', { role: null })).status, 401);
  assert.equal((await request('/unit-resources', { method: 'POST', role: 3, body: { nome: 'X' } })).status, 403);
  assert.equal((await request('/waitlist-entries', { role: 3 })).status, 403);
  assert.deepEqual((await request('/unit-resources', { unit: U2 })).body.data, []);
  assert.equal((await request('/unit-resources', { unit: UB })).status, 403);
  assert.equal((await request('/unit-resources', { method: 'POST', body: { nome: 'X', empresa_id: EB } })).status, 422);
  const [oferta] = (await disparar()).ofertas;
  const wrong = await request('/gap-fill-offers/claim', { method: 'POST', body: { slotToken: oferta.slot_token, clienteId: cli(8) } });
  assert.equal(wrong.status, 409);
  const claimed = await request('/gap-fill-offers/claim', { method: 'POST', body: { slotToken: oferta.slot_token, clienteId: oferta.cliente_id } });
  assert.equal(claimed.status, 200);
  assert.equal(claimed.body.data.cliente_id, oferta.cliente_id);
  assert.equal((await request('/gap-fill-offers/claim', { method: 'POST', body: { slotToken: oferta.slot_token, clienteId: oferta.cliente_id } })).status, 409);
});
test('habilitação, almoço e cancelamento confirmado usam a geometria existente', async () => {
  db.profissional_servicos = [{ empresa_id: E, profissional_id: P2, servico_id: S }];
  assert.equal((await disparar()).ofertas.length, 0);
  db.profissional_servicos = [];
  db.disponibilidade_excecoes.push({ empresa_id: E, tipo: 'fechamento',
    data_inicio: DATA, data_fim: DATA, inicio: '10:00', fim: '11:00' });
  assert.equal((await disparar()).ofertas.length, 0);
  db.disponibilidade_excecoes = [];
  db.agendamentos[0].status = 'agendado';
  assert.equal((await disparar()).motivo, 'cancelamento_nao_confirmado');
  db.agendamentos[0].status = 'cancelado';
  db.agendamentos[0].duracao_min = NaN;
  assert.equal((await disparar()).motivo, 'fora_dos_limites');
});
test('motor preserva JSON sem recurso, não libera pausa química e tem controle negativo dirigido', () => {
  const fs = require('node:fs');
  const Module = require('node:module');
  const enginePath = require.resolve('../src/engines/SlotEngine');
  const engine = require(enginePath);
  const source = fs.readFileSync(enginePath, 'utf8');
  const pattern = /if \(recurso\) dia\.periodos = disponibilidadeRecursoDoDia\(\{[\s\S]*?\n  \}\);/;
  assert.match(source, pattern);
  const mutante = new Module(enginePath);
  mutante.filename = enginePath;
  mutante.paths = Module._nodeModulePaths(require('node:path').dirname(enginePath));
  mutante._compile(source.replace(pattern, ''), enginePath);
  const entrada = {
    data: DATA, profissional: db.profissionais[0], empresa: db.empresas[0],
    servico: { ...db.servicos[0], has_interleave_pause: true, pause_start_offset_min: 10, pause_duration_min: 10 },
    servicosAtivos: db.servicos, gradePorDuracao: true, agendamentos: []
  };
  assert.deepEqual(engine.buildSlotsDoDia(entrada), mutante.exports.buildSlotsDoDia(entrada));
  const recurso = db.unit_resources[0];
  const ocupado = { id: 'busy', empresa_id: E, unidade_id: U, resource_id: R, profissional_id: P2,
    data: DATA, horario: '10:00', duracao_min: 60, status: 'agendado' };
  const atual = engine.buildSlotsDoDia({ ...entrada, recurso, agendamentos: [ocupado] });
  const semGuard = mutante.exports.buildSlotsDoDia({ ...entrada, recurso, agendamentos: [ocupado] });
  assert.equal(atual.slots.some(s => s.horario === '10:30'), false);
  assert.equal(semGuard.slots.some(s => s.horario === '10:30'), true);
  for (const invalido of [{ ...ocupado, status: 'cancelado' }, { ...ocupado, empresa_id: EB }, { ...ocupado, unidade_id: U2 }]) {
    assert.ok(engine.buildSlotsDoDia({ ...entrada, recurso, agendamentos: [invalido] }).slots.some(s => s.horario === '10:30'));
  }
  const { disponibilidadeRecursoDoDia } = require('../src/engines/DisponibilidadeEngine');
  assert.deepEqual(disponibilidadeRecursoDoDia({ data: DATA, recurso, empresaId: E, periodos: [{ start: 0, end: 180 }],
    agendamentos: [{ ...ocupado, data: '2026-12-06', horario: '23:30', duracao_min: 120 }] }), [{ start: 90, end: 180 }]);
});
test('escrita direta não força recurso ocupado e alteração de duração falha sem mutar reserva', async () => {
  const entrada = { unidade_id: U, resource_id: R, data: DATA, horario: '10:00', duracao_min: 30, status: 'agendado', servico_id: S };
  const primeira = await repo.criarAgendamento({ agendamento: { ...entrada, profissional_id: P } });
  await assert.rejects(repo.criarAgendamento({ agendamento: { ...entrada, profissional_id: P2 }, permitirConflito: true }), { code: 'SCHEDULE_CONFLICT' });
  await repo.criarAgendamento({ agendamento: { ...entrada, horario: '10:30', profissional_id: P2 } });
  await assert.rejects(repo.updateScoped('agendamentos', primeira.id, { duracao_min: 60 }), { code: 'SCHEDULE_CONFLICT' });
  assert.equal(primeira.duracao_min, 30);
  await assert.rejects(repo.updateScoped('agendamentos', primeira.id, { unidade_id: U2 }), { code: 'RESOURCE_NOT_FOUND' });
  assert.equal(primeira.unidade_id, U);
});
test('caminho público real prende unidade/recurso no snapshot e reserva com um vencedor', async () => {
  const { env } = require('../src/config/env');
  const booking = require('../src/routes/publicBooking');
  const anterior = env.PUBLIC_BOOKING_LINKS;
  env.PUBLIC_BOOKING_LINKS = JSON.stringify({ 'salao-capacidade': E });
  booking.setRelogioParaTestes(() => NOW);
  db.profissional_servicos = [P, P2].map(profissional_id => ({ empresa_id: E, profissional_id, servico_id: S }));
  const endpoint = base + '/public/agendar/salao-capacidade';
  const data = '2026-12-08';
  const slots = async (resource, profissional = P) => {
    const response = await fetch(endpoint + '/slots?' + new URLSearchParams({ servicoId: S, profissionalId: profissional,
      data, ...(resource ? { resource_id: resource, unidade_id: U } : {}) }));
    return { status: response.status, body: await response.json() };
  };
  try {
    const normal = await slots();
    const com = await slots(R);
    assert.equal(normal.status, 200);
    assert.equal(com.status, 200);
    const oferta = com.body.data.ofertas.find(o => o.horario === '10:00');
    assert.equal(oferta.resourceId, R);
    assert.equal('resourceId' in normal.body.data.ofertas[0], false);
    assert.notEqual(oferta.versaoOferta, normal.body.data.ofertas.find(o => o.horario === '10:00').versaoOferta);
    const resultados = await Promise.all([P, P2].map(async (profissionalId, i) => {
      const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ servicoId: S, profissionalId, data, horario: '10:00', nome: i ? 'Publico Beto' : 'Publico Ana',
          whatsapp: i ? '11999991222' : '11999991111', consentimento: true, resource_id: R, unidade_id: U }) });
      return { status: response.status, body: await response.json() };
    }));
    assert.equal(resultados.filter(r => r.status === 201).length, 1, JSON.stringify(resultados));
    const reservadas = db.agendamentos.filter(a => a.data === data && a.status === 'agendado');
    assert.equal(reservadas.length, 1);
    assert.equal(reservadas[0].resource_id, R);
    assert.equal(reservadas[0].unidade_id, U);
    assert.equal((await slots(R, P2)).body.data.slots.includes('10:00'), false);
    assert.equal((await slots('f1210000-0000-4000-8000-000000000099')).status, 422);
  } finally { env.PUBLIC_BOOKING_LINKS = anterior; booking.setRelogioParaTestes(null); }
});

test('cancelar espera concorre com claim sob a mesma trava de linha da 042', async () => {
  const [payload] = (await disparar()).ofertas;
  const oferta = db.gap_fill_offers.find(o => o.id === payload.oferta_id);
  const reserva = repo.claimGapFillOffer({ unidadeId: U, slotToken: payload.slot_token });
  const cancelar = Promise.resolve().then(() => repo.atualizarStatusSe('waitlist_entries', oferta.waitlist_entry_id, ['ativa'], { status: 'cancelada' }));
  const [booking, cancellation] = await Promise.all([reserva, cancelar]);
  assert.ok(booking.id);
  assert.equal(cancellation, null);
  assert.equal(db.waitlist_entries.find(e => e.id === oferta.waitlist_entry_id).status, 'atendida');
});
