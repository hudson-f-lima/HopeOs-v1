const test = require('node:test');
const assert = require('node:assert/strict');
const { MemoryFlowStore } = require('../src/repositories/FlowStore');
const { OutboxWorker } = require('../src/workers/OutboxWorker');
const { MemoryOutboxRepository } = require('../src/dev/MemoryOutboxRepository');
const { PostgresOutboxRepository } = require('../src/repositories/PostgresOutboxRepository');

function fixture(count = 1) {
  let now = Date.parse('2026-01-01T12:00:00Z');
  const events = Array.from({ length: count }, (_, i) => ({
    id: 'event-' + i, empresa_id: 'empresa-' + i, unidade_id: null,
    event_type: 'flow.completed', aggregate_type: 'flow', aggregate_id: 'flow-' + i,
    payload_json: { valor_centavos: 1500 }, idempotency_key: 'flow.completed:' + i,
    status: 'pending', attempts: 0, claim_token: null, claimed_until: null,
    next_attempt_at: new Date(now).toISOString(), created_at: new Date(now).toISOString()
  }));
  const store = new MemoryFlowStore({ domain_events: events }, () => now);
  const repository = new MemoryOutboxRepository(store);
  return { events, store, repository, advance: ms => { now += ms; } };
}

test('consumidores simultâneos reservam lotes distintos, confirmados uma vez', async () => {
  const { events, repository } = fixture(4);
  const seen = [];
  const dispatch = async (event, context) => {
    assert.ok(context.claimToken);
    assert.equal(event.empresa_id, 'empresa-' + event.id.slice(6));
    seen.push([event.id, context.idempotencyKey]);
  };
  const consumers = [1, 2].map(() => new OutboxWorker({ repository, dispatch, batchSize: 2 }));
  const results = await Promise.all(consumers.map(w => w.runOnce()));
  assert.deepEqual(results.map(r => r.dispatched), [2, 2]);
  assert.equal(new Set(seen.map(([id]) => id)).size, 4);
  assert.deepEqual(seen.map(row => row[1]).sort(), events.map(e => e.idempotency_key));
  assert.equal((await consumers[0].runOnce()).claimed, 0);
});

test('backoff 60/120/240/480s e falha terminal na quinta tentativa sem persistir erro sensível', async () => {
  const { store, repository, advance } = fixture();
  const worker = new OutboxWorker({ repository, dispatch() { throw new Error('dados-do-provedor'); } });
  for (const delay of [60, 120, 240, 480]) {
    assert.equal((await worker.runOnce()).retried, 1);
    advance(delay * 1000 - 1);
    assert.equal((await worker.runOnce()).claimed, 0);
    advance(1);
  }
  assert.equal((await worker.runOnce()).dead_letter, 1);
  const [event] = store.state.domain_events;
  assert.equal(event.attempts, 5);
  assert.equal(event.last_error, 'HANDLER_FAILED');
  advance(1_000_000);
  assert.equal((await worker.runOnce()).claimed, 0);
});

test('lease vencido e worker anterior não confirmam a entrega do próximo consumidor', async () => {
  const { repository, advance, store } = fixture();
  const [first] = await repository.claimBatch(1, 1);
  advance(1000);
  assert.equal(await repository.finish(first, true), false);
  const [second] = await repository.claimBatch(1, 1);
  assert.notEqual(second.claim_token, first.claim_token);
  assert.equal(second.idempotency_key, first.idempotency_key);
  assert.equal(await repository.finish(first, true), false);
  assert.equal(await repository.finish(second, true), true);
  assert.equal(store.state.domain_events[0].status, 'dispatched');
});

test('queda de todos os consumidores encerra no quinto lease vencido', async () => {
  const { repository, advance, store } = fixture();
  for (let expected = 1; expected <= 5; expected++) {
    assert.equal((await repository.claimBatch(1, 1))[0].attempts, expected);
    advance(1000);
  }
  assert.deepEqual(await repository.claimBatch(1, 1), []);
  assert.equal(store.state.domain_events[0].status, 'dead_letter');
});

test('falha de confirmação não reclassifica despacho como falha do destino', async () => {
  const { repository } = fixture();
  const outcomes = [];
  repository.finish = (_, ok) => { outcomes.push(ok); throw new Error('credential'); };
  const worker = new OutboxWorker({ repository, dispatch() {} });
  await assert.rejects(worker.runOnce(), { message: 'OUTBOX_FINISH_FAILED' });
  assert.deepEqual(outcomes, [true]);
});

test('adaptador usa apenas as RPCs de reserva e confirmação com token do lease', async () => {
  const { events: [event] } = fixture();
  const calls = [];
  const repository = new PostgresOutboxRepository({ rpc: async (name, args) => {
    calls.push([name, args]);
    return { data: name === 'outbox_reservar' ? [{ ...event, claim_token: 'lease', attempts: 1 }] : true };
  } });
  const worker = new OutboxWorker({ repository, dispatch() { throw new Error('sensitive'); } });
  assert.equal((await worker.runOnce()).retried, 1);
  assert.deepEqual(calls, [
    ['outbox_reservar', { p_limite: 20, p_lease_segundos: 60 }],
    ['outbox_finalizar', { p_id: event.id, p_lease_id: 'lease', p_sucesso: false, p_erro: 'HANDLER_FAILED' }]
  ]);
});

test('replay após sucesso remoto e ACK perdido usa a mesma chave de idempotência', async () => {
  const { repository, advance, events: [event] } = fixture();
  const deduplicados = new Set();
  const recebidos = [];
  const dispatch = (_, { idempotencyKey }) => {
    recebidos.push(idempotencyKey);
    deduplicados.add(idempotencyKey);
  };
  const semAck = {
    claimBatch: repository.claimBatch.bind(repository),
    finish() { throw new Error('connection lost'); }
  };
  const primeiro = new OutboxWorker({ repository: semAck, dispatch, leaseSeconds: 1 });
  await assert.rejects(primeiro.runOnce(), { message: 'OUTBOX_FINISH_FAILED' });
  advance(1000);
  const segundo = new OutboxWorker({ repository, dispatch });
  assert.equal((await segundo.runOnce()).dispatched, 1);
  assert.deepEqual(recebidos, [event.idempotency_key, event.idempotency_key]);
  assert.equal(deduplicados.size, 1);
});

test('consumidor só vê eventos após commit da operação financeira; rollback não entrega', async () => {
  const { store, repository } = fixture(0);
  const dispatched = [];
  const worker = new OutboxWorker({ repository, dispatch: event => { dispatched.push(event.aggregate_id); } });
  const event = id => ({
    empresa_id: 'empresa', unidade_id: null, event_type: 'payment.paid',
    aggregate_type: 'payment', aggregate_id: id, payload_json: { payment_id: id },
    idempotency_key: 'payment.paid:' + id
  });
  await assert.rejects(store.transaction(async tx => {
    await tx.appendEvent(event('rollback'));
    throw new Error('ROLLBACK');
  }), /ROLLBACK/);
  assert.equal((await worker.runOnce()).claimed, 0);
  const commit = store.transaction(async tx => { await tx.appendEvent(event('commit')); });
  const [, result] = await Promise.all([commit, worker.runOnce()]);
  assert.equal(result.dispatched, 1);
  assert.deepEqual(dispatched, ['commit']);
});
