const assert = require('node:assert/strict');
const { test } = require('node:test');
const { fixture, company, other } = require('./helpers/saas-fixture');
const scope = {empresa_id:company};

async function topup(f, method, amount, key, channel = 'sms') {
  const payment = await f.wallet.createTopup(scope,{method,channel,requestKey:key,amount_cents:amount});
  assert.equal(payment.status,'created');
  const event = f.delivery(payment,'invoice.paid',key);
  const replies = await Promise.all([f.inbox.handle(event),f.inbox.handle(event),f.inbox.handle(event)]);
  assert.deepEqual(replies.map(r=>r.status).sort(),['ignored_duplicate','ignored_duplicate','processed']);
  return payment;
}

test('PIX e cartão por empresa acumulam créditos apenas na liquidação idempotente', async () => {
  const f = fixture();
  await topup(f,'pix',500,'PIX-1');
  await topup(f,'card',200,'CARD-2');
  await topup(f,'card',100,'WA-3','whatsapp');
  assert.deepEqual(f.calls.map(r=>r.paymentMethod),['pix','card','card']);
  assert.equal((await f.wallet.getBalance(scope)).sms_credits_cents,'700');
  assert.equal((await f.wallet.getBalance(scope)).whatsapp_credits_cents,'100');
  f.setTime('2028-06-01');
  assert.equal((await f.wallet.getBalance(scope)).sms_credits_cents,'700');
  assert.equal((await f.wallet.getBalance({empresa_id:other})).sms_credits_cents,'0');
  assert.equal(f.store.state.tenant_credit_ledger.length,3);
  await assert.rejects(f.wallet.createTopup(scope,{method:'card',channel:'sms',requestKey:'PIX-1',amount_cents:500}),/divergente/);
  await assert.rejects(f.wallet.createTopup(scope,{method:'card',channel:'sms',requestKey:'float',amount_cents:1.5}),/centavos/);
});

test('reserva concorrente não cria saldo negativo: confirma uma vez ou libera e sinaliza T1', async () => {
  const f = fixture();
  await topup(f,'pix',500,'funding');
  const reserve = (requestKey,cost_cents,ttlSeconds) => f.wallet.reserveCredits(scope,{requestKey,channel:'sms',cost_cents,ttlSeconds});
  const [a,b] = await Promise.all([reserve('charge',400),reserve('excess',400)]);
  assert.equal(a.status,'reserved');
  assert.deepEqual(b,{fallback:'T1',status:'insufficient'});
  assert.equal((await f.wallet.getBalance(scope)).reserved_credits_cents,'400');
  await f.wallet.commitReservedCredits(scope,'charge');
  assert.equal((await f.wallet.commitReservedCredits(scope,'charge')).status,'committed');
  assert.equal(f.store.state.tenant_credit_ledger.length,2);
  assert.equal(f.store.state.tenant_credit_ledger[1].amount_cents,'-400');
  await reserve('failure',50);
  assert.equal((await f.wallet.releaseReservedCredits(scope,'failure')).status,'released');
  assert.equal((await reserve('failure',50)).fallback,'T1');
  await reserve('expires',100,1);
  f.setTime('2026-06-01T12:00:02Z');
  assert.equal((await f.wallet.commitReservedCredits(scope,'expires')).status,'released');
  const balance = await f.wallet.getBalance(scope);
  assert.equal(balance.sms_credits_cents,'100');
  assert.equal(balance.reserved_credits_cents,'0');
  assert.equal(f.store.state.tenant_credit_ledger.length,2);
});
