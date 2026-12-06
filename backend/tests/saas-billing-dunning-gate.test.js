const assert = require('node:assert/strict');
const { test } = require('node:test');
const { calculateInvoice, prorate } = require('../src/saas/SaasBillingService');
const { ObservabilityService } = require('../src/saas/ObservabilityService');
const { OutboxWorker } = require('../src/workers/OutboxWorker');
const { MemoryOutboxRepository } = require('../src/dev/MemoryOutboxRepository');
const { fixture, company, other } = require('./helpers/saas-fixture');
const scope = {empresa_id:company};

test('fatura mensal e pró-rata inteiros, sem recobrar unidades e add-ons já faturados', async () => {
  const f = fixture({ unidades:[
    {id:'U1',empresa_id:company,ativo:true,created_at:'2026-05-01'},
    {id:'U2',empresa_id:company,ativo:true,created_at:'2026-05-02'},
    {id:'U3',empresa_id:company,ativo:true,created_at:'2026-06-16'},
    {id:'other',empresa_id:other,ativo:true,created_at:'2026-05-02'}
  ],tenant_feature_flags:[
    {empresa_id:company,feature_key:'extra',source_type:'addon_recurring',is_active:true,starts_at:'2026-06-16',unit_price_monthly_cents:'101'}
  ] });
  const {invoice,payment} = await f.billing.issueInvoice(scope);
  assert.equal(invoice.amount_cents,'13000');
  assert.equal(payment.unidade_id,null);
  assert.equal(payment.status,'created');
  assert.equal(f.calls[0].customerId,'cus_fixture');
  f.setTime('2026-06-16T12:00:00Z');
  assert.equal((await f.billing.issueInvoice(scope)).invoice.id,invoice.id);
  const adjustment = await f.billing.issueProratedAdjustment(scope,'ativacoes');
  assert.equal(adjustment.invoice.amount_cents,'1551');
  assert.equal((await f.billing.issueProratedAdjustment(scope,'ativacoes')).invoice.id, adjustment.invoice.id);
  assert.equal(await f.billing.issueProratedAdjustment(scope,'outra-chave'),null);
  assert.equal(prorate('101',15),51n);
  assert.throws(()=>prorate(0.5,1),/centavos/);
  assert.throws(()=>calculateInvoice({plan:{included_units:0,base_price_monthly_cents:'1.5'},
    units:[],addons:[],periodStart:'2026-06-01',periodEnd:'2026-07-01',asOf:'2026-06-01'}),/centavos/);
});

test('dunning registra progressão, idade e restauração só por webhook Stripe válido', async () => {
  const f = fixture();
  const {payment} = await f.billing.issueInvoice(scope);
  const expiredTimestamp = Date.parse('2026-06-01T12:00:00Z') / 1000;
  assert.equal((await f.inbox.handle(f.delivery(payment,'invoice.payment_failed','failed'))).status,'processed');
  assert.equal(f.store.state.payment_intents[0].status,'created');
  f.setTime('2026-06-06T12:00:00Z');
  assert.equal(await f.dunning.advance(company),'pending_payment');
  f.setTime('2026-06-07T12:00:00Z');
  assert.equal(await f.dunning.advance(company),'restricted');
  assert.equal(await f.dunning.permits(company,'report.write'),false);
  assert.equal(await f.dunning.permits(company,'agenda.write'),true);
  assert.equal(await f.dunning.permits(company,'pos.write'),true);
  f.setTime('2026-06-12T12:00:00Z');
  assert.equal(await f.dunning.advance(company),'suspended');
  assert.equal(await f.dunning.permits(company,'agenda.write'),false);
  for (const action of ['fiscal.export','financial.in_progress','read','billing.regularize']) {
    assert.equal(await f.dunning.permits(company,action),true);
  }
  const stale = await f.inbox.handle(f.delivery(payment,'invoice.paid','stale',{timestamp:expiredTimestamp-1}));
  assert.equal(stale.status,'ignored_out_of_order');
  assert.equal(await f.dunning.advance(company),'suspended');
  const paid = f.delivery(payment,'invoice.paid','settled');
  assert.deepEqual((await Promise.all([f.inbox.handle(paid),f.inbox.handle(paid),f.inbox.handle(paid)]))
    .map(r=>r.status).sort(),['ignored_duplicate','ignored_duplicate','processed']);
  assert.equal(f.store.state.saas_invoices[0].status,'paid');
  assert.equal(f.store.state.payment_intents[0].status,'settled');
  assert.equal(f.store.state.domain_events.filter(e=>e.event_type==='payment.settled').length,1);
  assert.equal(await f.dunning.advance(company),'active');
  assert.deepEqual(f.store.state.saas_dunning_events.map(e=>e.to_status),
    ['pending_payment','grace_period','restricted','suspended','active']);
  const dispatched = [];
  const worker = new OutboxWorker({ repository: new MemoryOutboxRepository(f.store), dispatch: async e => dispatched.push(e) });
  assert.equal((await worker.runOnce()).dispatched,6);
  assert.equal(dispatched.filter(e=>e.event_type==='saas.dunning_changed').length,5);
});

test('saúde isola empresa e conta falha autenticada sem registrar payload no log', async () => {
  const logs = [];
  const f = fixture({ domain_events:[{empresa_id:other,status:'dead_letter'}] },
    store=>new ObservabilityService({store,sink:line=>logs.push(JSON.parse(line))}));
  const {payment} = await f.billing.issueInvoice(scope);
  await assert.rejects(f.inbox.handle(f.delivery(payment,'invoice.paid','falha',{amountCents:'1'})),/Liquidação divergente/);
  assert.equal((await f.observability.health(company)).webhooks_failed,1);
  assert.equal((await f.observability.health(company)).outbox_dead_letter,0);
  assert.equal((await f.observability.health(other)).outbox_dead_letter,1);
  assert.deepEqual(logs,[{empresa_id:company,event:'saas.webhook_failed'}]);
  await f.inbox.handle(f.delivery(payment,'invoice.paid','falha'));
  assert.equal((await f.observability.health(company)).webhooks_failed,0);
});

test('encerramento preserva a liquidação em andamento sem reativar a assinatura', async () => {
  const f = fixture();
  const { payment } = await f.billing.issueInvoice(scope);
  await f.store.transaction(tx => { tx.state.tenant_subscriptions[0].status = 'canceled'; });
  assert.equal((await f.inbox.handle(f.delivery(payment,'invoice.paid','pagamento-em-curso'))).status,'processed');
  assert.equal(f.store.state.saas_invoices[0].status,'paid');
  assert.equal(f.store.state.tenant_subscriptions[0].status,'canceled');
  assert.equal(await f.dunning.permits(company,'fiscal.export'),true);
});
