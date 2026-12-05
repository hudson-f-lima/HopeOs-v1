const assert = require('node:assert/strict');
const { test } = require('node:test');
const { MemoryFlowStore } = require('../src/repositories/FlowStore');
const { PaymentOrchestrator, canTransition } = require('../src/flow/PaymentOrchestrator');
const { StripeAdapter } = require('../src/flow/adapters/StripeAdapter');
const { PixAdapter } = require('../src/flow/adapters/PixAdapter');

function fixture() {
  const clock = () => Date.parse('2026-12-05T12:00:00Z');
  const store = new MemoryFlowStore({
    empresas: [{ id: 'A', stripe_b2b_customer_id: 'cus_A' }],
    unidades: [{ id: 'U', empresa_id: 'A', stripe_connect_account_id: 'acct_U', stripe_charges_enabled: true }]
  }, clock);
  const calls = [];
  const stripe = new StripeAdapter({
    async createBilling(request) { calls.push(request); return { id: 'in_A', status: 'settled' }; },
    async createConnect(request) { calls.push(request); return { id: 'pi_U' }; }
  });
  const flow = new PaymentOrchestrator({
    store, adapters: { stripe_b2b: stripe, stripe_connect: stripe, pix_psp: PixAdapter.offline() }, clock
  });
  return { flow, store, calls };
}

const b2b = {
  provider: 'stripe_b2b', origin_type: 'saas_billing', origin_id: 'billing', amount_cents: '9007199254740993',
  requestKey: 'invoice-1'
};
const b2c = {
  provider: 'stripe_connect', origin_type: 'appointment_deposit', origin_id: 'visit', amount_cents: 2500, requestKey: 'deposit-1'
};

test('B2B cobra o cliente da empresa e B2C usa a conta da unidade, sem promover estado pela resposta', async () => {
  const { flow, calls } = fixture();
  const billing = await flow.createPayment({ empresa_id: 'A' }, b2b);
  assert.equal(billing.status, 'created');
  assert.equal(billing.provider_intent_id, 'in_A');
  assert.equal(billing.unidade_id, null);
  assert.equal(calls[0].customerId, 'cus_A');
  assert.equal(calls[0].amountCents, '9007199254740993');
  const booking = await flow.createPayment({ empresa_id: 'A', unidade_id: 'U' }, b2c);
  assert.equal(booking.provider_intent_id, 'pi_U');
  assert.equal(calls[1].accountId, 'acct_U');
  await assert.rejects(flow.createPayment({ empresa_id: 'B', unidade_id: 'U' }, b2c), /Conta de recebimento/);
});

test('repetição usa a mesma intenção e rejeita troca de valor, floats e inteiros inseguros', async () => {
  const { flow, store, calls } = fixture();
  const scope = { empresa_id: 'A', unidade_id: 'U' };
  const first = await flow.createPayment(scope, b2c);
  assert.match(first.idempotency_key, /^[a-f0-9]{64}$/);
  assert.deepEqual(await flow.createPayment(scope, b2c), first);
  assert.equal(store.state.payment_intents.length, 1);
  assert.equal(calls.length, 1);
  await assert.rejects(flow.createPayment(scope, { ...b2c, amount_cents: 2501 }), /Conflito de idempotência/);
  for (const amount of [true, 1.5, '1.0', Infinity, Number.MAX_SAFE_INTEGER + 1, '9223372036854775808']) {
    await assert.rejects(flow.createPayment(scope, { ...b2c, amount_cents: amount }), /centavos/);
  }
});

test('PIX determinístico e transições financeiras explícitas', async () => {
  const { flow } = fixture();
  const payment = await flow.createPayment({ empresa_id: 'A', unidade_id: 'U' }, { ...b2c, provider: 'pix_psp' });
  assert.equal(payment.provider_intent_id, 'pix_test_' + payment.idempotency_key);
  for (const [from, to] of [['created','authorized'], ['authorized','confirmed'], ['confirmed','settled'], ['settled','refunded']]) {
    assert.ok(canTransition(from, to));
  }
  for (const [from, to] of [['created','settled'], ['settled','authorized'], ['failed','confirmed'], ['refunded','settled'], ['constructor','authorized']]) {
    assert.equal(canTransition(from, to), false);
  }
});

test('falha do transporte deixa reserva recuperável com a mesma chave', async () => {
  const { flow, store } = fixture();
  const original = flow.adapters.stripe_connect;
  const seen = [];
  flow.adapters.stripe_connect = {
    async create(payment) {
      seen.push(payment.idempotency_key);
      if (seen.length === 1) throw new Error('transporte indisponível');
      return original.create(payment);
    }
  };
  const scope = { empresa_id: 'A', unidade_id: 'U' };
  await assert.rejects(flow.createPayment(scope, b2c), /transporte indisponível/);
  assert.equal(store.state.payment_intents[0].provider_intent_id, null);
  const result = await flow.createPayment(scope, b2c);
  assert.equal(result.id, store.state.payment_intents[0].id);
  assert.equal(seen[0], seen[1]);
  assert.equal(store.state.payment_intents.length, 1);
});

require('./helpers/ledgerOnda02')(test);
