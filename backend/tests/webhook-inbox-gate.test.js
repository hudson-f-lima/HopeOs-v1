const assert = require('node:assert/strict');
const test = require('node:test');
const { createHmac } = require('node:crypto');
const { MemoryFlowStore } = require('../src/repositories/FlowStore');
const { LedgerService } = require('../src/flow/LedgerService');
const { PaymentOrchestrator } = require('../src/flow/PaymentOrchestrator');
const { WebhookInboxService } = require('../src/webhooks/WebhookInboxService');

const NOW = 1780000000;
const clock = () => NOW * 1000;
const paymentA = {
  id: 'p-a', empresa_id: 'empresa-a', unidade_id: 'unidade-a',
  provider: 'stripe_connect', provider_account_id: 'conta-a', provider_intent_id: 'cobranca-1',
  amount_cents: '5010', fee_cents: '0', net_cents: '0', status: 'confirmed', last_provider_event_ts: '0'
};
const paymentB = { ...paymentA, id: 'p-b', empresa_id: 'empresa-b', unidade_id: 'unidade-b', provider_account_id: 'conta-b' };
const paymentPix = { ...paymentA, id: 'p-pix', provider: 'pix_psp' };
const paymentPlatform = {
  ...paymentA, id: 'p-platform', provider: 'stripe_b2b', unidade_id: null, provider_account_id: 'cliente-plataforma'
};
const sources = {
  platform: { accountId: 'cliente-plataforma', accountScope: 'platform', provider: 'stripe_b2b', secret: 'fixture-platform', empresaId: 'empresa-a' },
  a: { accountId: 'conta-a', accountScope: 'connect', provider: 'stripe_connect', secret: 'fixture-stripe-a', empresaId: 'empresa-a' },
  b: { accountId: 'conta-b', accountScope: 'connect', provider: 'stripe_connect', secret: 'fixture-stripe-b', empresaId: 'empresa-b' },
  pix: { accountId: 'conta-a', accountScope: 'pix', provider: 'pix_psp', secret: 'fixture-pix', empresaId: 'empresa-a' }
};

function delivery(endpoint = 'a', extra = {}, signedAt = NOW) {
  const source = sources[endpoint];
  const rawBody = Buffer.from(JSON.stringify({
    eventId: 'evt-001', intentId: 'cobranca-1', type: 'settlement', targetStatus: 'settled',
    timestamp: NOW, amountCents: 5010, feeCents: 110,
    accountId: source.accountId, provider: source.provider, accountScope: source.accountScope, ...extra
  }));
  const mac = createHmac('sha256', source.secret).update(String(signedAt) + '.').update(rawBody).digest('hex');
  const headers = source.provider === 'pix_psp'
    ? { 'x-pix-timestamp': String(signedAt), 'x-pix-signature': mac }
    : { 'stripe-signature': 't=' + signedAt + ',v1=' + mac };
  return { endpoint, rawBody, headers };
}

function setup() {
  const store = new MemoryFlowStore({
    empresas: [{ id: 'empresa-a' }, { id: 'empresa-b' }],
    unidades: [{ id: 'unidade-a', empresa_id: 'empresa-a' }, { id: 'unidade-b', empresa_id: 'empresa-b' }],
    payment_intents: [paymentA, paymentB, paymentPix, paymentPlatform]
  }, clock);
  const ledger = new LedgerService(store);
  const orchestrator = new PaymentOrchestrator({ store, ledger, clock });
  const calls = { parses: 0, fail: false };
  const endpoints = Object.fromEntries(Object.entries(sources).map(([route, source]) => [
    route, { ...source, normalizeEvent(body) { calls.parses++; return body; } }
  ]));
  const inbox = new WebhookInboxService({
    store, endpoints, clock,
    async applyTransition(tx, payment, event) {
      const financial = await orchestrator.applyTransition(tx, payment, event);
      if (calls.fail) throw Error('falha transitória após lançamento');
      return financial;
    }
  });
  return { store, calls, inbox };
}

test('três entregas simultâneas geram uma liquidação e um evento da mesma unidade', async () => {
  const { store, inbox } = setup();
  // A empresa/unidade do JSON não podem substituir o destino localizado pela conta verificada.
  const req = delivery('a', { empresa_id: 'empresa-b', unidade_id: 'unidade-b' });
  const result = await Promise.all([inbox.handle(req), inbox.handle(req), inbox.handle(req)]);
  assert.deepEqual(result.map(r => r.status).sort(), ['ignored_duplicate', 'ignored_duplicate', 'processed']);
  const s = store.state;
  assert.equal(s.webhook_inbox_events.length, 1);
  assert.equal(s.webhook_inbox_events[0].status, 'processed');
  assert.deepEqual(s.cash_flow_ledger.map(r => [r.empresa_id, r.unidade_id, r.gross_cents, r.mdr_fee_cents, r.net_cents]),
    [['empresa-a', 'unidade-a', '5010', '110', '4900']]);
  assert.deepEqual(s.domain_events.map(e => [e.empresa_id, e.aggregate_id, e.event_type]), [['empresa-a', 'p-a', 'payment.settled']]);
  assert.equal(s.payment_intents[0].status, 'settled');
  assert.equal(s.payment_intents[0].net_cents, '4900');
  assert.deepEqual(s.payment_intents[1], paymentB);
});

test('assinatura é verificada sobre bytes originais antes do parser e expira em ambas as direções', async () => {
  const { store, calls, inbox } = setup();
  const req = delivery();
  for (const bad of [
    { ...req, rawBody: Buffer.concat([req.rawBody, Buffer.from(' ')]) },
    { ...req, rawBody: Buffer.from('{') },
    { ...req, headers: { 'stripe-signature': 't=' + NOW + ',v1=z' } },
    { ...req, headers: { 'stripe-signature': 't=' + NOW + ',' + req.headers['stripe-signature'] } },
    { ...req, endpoint: 'b' }, delivery('a', {}, NOW - 301), delivery('a', {}, NOW + 301),
    { ...delivery('pix'), headers: req.headers }
  ]) {
    await assert.rejects(inbox.handle(bad), { code: 'WEBHOOK_SIGNATURE_INVALID' });
  }
  assert.equal(calls.parses, 0);
  await assert.rejects(inbox.handle({ ...req, rawBody: Buffer.alloc(256 * 1024 + 1) }), { statusCode: 413 });
  await assert.rejects(inbox.handle(delivery('a', { accountId: 'conta-b' })), { statusCode: 401 });
  await assert.rejects(inbox.handle(delivery('a', { intentId: 'inexistente' })), { statusCode: 404 });
  assert.deepEqual(store.state.webhook_inbox_events, []);
  assert.deepEqual(store.state.domain_events, []);
});

test('mesmo id do provedor em outra conta ou no PIX segue isolado', async () => {
  const { store, inbox } = setup();
  for (const endpoint of ['a', 'b', 'pix']) assert.equal((await inbox.handle(delivery(endpoint))).status, 'processed');
  assert.deepEqual(store.state.cash_flow_ledger.map(r => r.payment_intent_id), ['p-a', 'p-b', 'p-pix']);
  assert.equal(new Set(store.state.webhook_inbox_events.map(r => r.event_id)).size, 3);
});

test('liquidação B2B autentica a plataforma e conserva o escopo de empresa sem caixa de unidade', async () => {
  const { inbox, store } = setup();
  const req = delivery('platform');
  await assert.rejects(inbox.handle({ ...req, endpoint: 'a' }), { statusCode: 401 });
  assert.equal((await inbox.handle(req)).status, 'processed');
  assert.equal(store.state.webhook_inbox_events[0].account_scope, 'platform');
  assert.equal(store.state.domain_events[0].unidade_id, null);
  assert.equal(store.state.payment_intents.find(p => p.id === 'p-platform').net_cents, '4900');
  assert.equal(store.state.cash_flow_ledger?.length ?? 0, 0);
});

test('evento anterior e regressão são ignorados; transição válida no mesmo segundo é processada uma vez', async () => {
  const { store, inbox } = setup();
  await inbox.handle(delivery());
  const anterior = await inbox.handle(delivery('a', { eventId: 'r-old', timestamp: NOW - 1, targetStatus: 'refunded' }));
  assert.equal(anterior.status, 'ignored_out_of_order');
  const refund = delivery('a', { eventId: 'r-equal', targetStatus: 'refunded' });
  assert.equal((await inbox.handle(refund)).status, 'processed');
  assert.equal((await inbox.handle(refund)).status, 'ignored_duplicate');
  const invalid = await inbox.handle(delivery('a', { eventId: 'r-next', timestamp: NOW + 1, targetStatus: 'authorized' }));
  assert.equal(invalid.status, 'ignored_transition');
  assert.equal(store.state.payment_intents[0].last_provider_event_ts, String(NOW));
  assert.equal(store.state.payment_intents[0].status, 'refunded');
  assert.equal(store.state.cash_flow_ledger.length, 1);
  assert.equal(store.state.domain_events.length, 2);
});

test('falha após lançamento desfaz inbox, estado, ledger e outbox; repetição completa a liquidação', async () => {
  const { store, calls, inbox } = setup();
  const before = structuredClone(store.state);
  await assert.rejects(inbox.handle(delivery('a', { amountCents: 5009 })), /Liquidação divergente/);
  assert.deepEqual(store.state, before);
  calls.fail = true;
  await assert.rejects(inbox.handle(delivery()), /falha transitória/);
  assert.deepEqual(store.state, before);
  calls.fail = false;
  assert.equal((await inbox.handle(delivery())).status, 'processed');
  assert.equal(store.state.cash_flow_ledger.length, 1);
  assert.equal(store.state.domain_events.length, 1);
});
