const assert = require('node:assert/strict');
const test = require('node:test');
const { MemoryFlowStore } = require('../src/repositories/FlowStore');
const { NoShowGovernanceService } = require('../src/growth/NoShowGovernanceService');

const now = new Date('2030-01-15T12:00:00Z');
const scope = { empresa_id: 'rede', unidade_id: 'filial' };
const client = { id: 'cliente', empresa_id: 'rede' };

function fixture({ paid = false } = {}) {
  const rows = ['no_show','no_show','no_show','cancelado','concluido','concluido'].map((status, i) => ({
    ...scope, id: String(i), cliente_id: client.id, status,
    data: '2030-01-15', horario: '11:00', deposit_status: paid && i === 4 ? 'paid' : 'none'
  }));
  const store = new MemoryFlowStore({
    clientes: [client], agendamentos: rows,
    no_show_governance_policies: [
      { empresa_id: 'rede', unidade_id: null, deposit_pct: 30 },
      { ...scope, deposit_pct: 35, deposit_pix_ttl_min: 20 },
      { empresa_id: 'outra', unidade_id: 'filial', deposit_pct: 90 }
    ]
  });
  const governance = new NoShowGovernanceService({ store, clock: () => now.getTime() });
  const evaluate = extra => governance.evaluateBookingPolicy({ ...scope, cliente: store.state.clientes[0],
    servicesTotalCents: '10010', ...extra });
  const record = (i, outcome, days = 0) => governance.recordAttendanceOutcome({
    ...scope, agendamento: rows[i], outcome, now: new Date(now.getTime() + days * 86_400_000)
  });
  return { governance, store, evaluate, record };
}

test('N0 a N3, precedência por filial, precisão de centavos, anistia e reabilitação', async () => {
  const { store, evaluate, record } = fixture();
  assert.equal((await evaluate()).cashback_eligible, true);
  assert.equal((await record(0, 'no_show', -3)).level, 1);
  assert.deepEqual((await evaluate()).confirmations_hours_before, [24,2]);
  assert.equal((await record(1, 'no_show', -2)).level, 2);
  assert.equal((await evaluate()).cashback_eligible, false);
  assert.equal((await record(2, 'no_show', -1)).level, 3);
  assert.equal((await record(2, 'no_show', -1)).status, 'ignored_duplicate');
  const booking = await evaluate();
  assert.deepEqual([booking.status, booking.deposit_amount_required_cents, booking.deposit_expires_at],
    ['pending_deposit','3504','2030-01-15T12:20:00.000Z']);
  const tenantPolicy = await evaluate({ unidade_id: 'filial-sem-override' });
  assert.equal(tenantPolicy.deposit_amount_required_cents, '3003');
  await assert.rejects(evaluate({ servicesTotalCents: 10.3 }), /inteiro/);

  store.state.client_b2c_subscriptions = [{ ...scope, empresa_id: 'outra', cliente_id: client.id, status: 'active' }];
  assert.equal((await evaluate()).status, 'pending_deposit');
  store.state.client_b2c_subscriptions.push({ ...scope, cliente_id: client.id, status: 'active', current_period_end: '2030-02-01' });
  assert.equal((await evaluate()).subscriber_penalty_mode, 'freeze_peak_15d');
  assert.equal((await evaluate()).deposit_amount_required_cents, undefined);
  assert.equal((await record(3, 'canceled_late')).outcome, 'canceled_on_time');
  assert.equal(store.state.clientes[0].no_show_rolling_count, 3);
  assert.equal((await record(4, 'attended', 1)).level, 3);
  assert.equal((await record(5, 'attended', 2)).level, 0);
  assert.equal(store.state.clientes[0].cashback_frozen_until, null);
  assert.equal(store.state.clientes[0].no_show_rolling_count, 0);
  assert.equal(store.state.domain_events.filter(e => e.event_type === 'booking.trust_rehabilitated').length, 1);
});

test('comparecimento com sinal reabilita no primeiro atendimento', async () => {
  const { record, store } = fixture({ paid: true });
  store.state.clientes[0].no_show_trust_level = 3;
  assert.equal((await record(4, 'attended')).level, 0);
  assert.equal(store.state.clientes[0].consecutive_attended_count, 1);
});

test('faltas fora da janela móvel deixam de contar e escopo cruzado é rejeitado', async () => {
  const { record, store, governance } = fixture();
  await record(0, 'no_show', -95);
  assert.equal((await record(1, 'no_show')).level, 1);
  assert.equal(store.state.clientes[0].no_show_rolling_count, 1);
  await assert.rejects(governance.recordAttendanceOutcome({ ...scope, unidade_id: 'vizinha',
    agendamento: { id: '2' }, outcome: 'no_show' }), /escopo/);
});
