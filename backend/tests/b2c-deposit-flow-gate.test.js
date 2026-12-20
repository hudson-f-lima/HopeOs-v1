const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const test = require('node:test');
const { MemoryFlowStore } = require('../src/repositories/FlowStore');
const { PaymentOrchestrator } = require('../src/flow/PaymentOrchestrator');
const { BookingDepositService } = require('../src/flow/BookingDepositService');
const { LedgerService } = require('../src/flow/LedgerService');
const { NoShowGovernanceService } = require('../src/growth/NoShowGovernanceService');
const { PixAdapter } = require('../src/flow/adapters/PixAdapter');
const { StripeAdapter } = require('../src/flow/adapters/StripeAdapter');
const { previewCheckout } = require('../src/engines/FinanceEngine');
const { computeCotaParte } = require('../src/engines/insights/cotaParte');

const scope = { empresa_id: 'rede', unidade_id: 'filial' };
const secret = 'fixture-b2c';
const day = '2030-01-15';

function fixture(provider = 'pix_psp', startTime = day + 'T12:00:00Z') {
  let now = Date.parse(startTime);
  const clock = () => now;
  const expiration = new Date(now + 15 * 60_000).toISOString();
  const starts = new Date(now + 2 * 3600_000).toISOString();
  const account = provider === 'pix_psp' ? 'psp-filial' : 'connect-filial';
  const accountScope = provider === 'pix_psp' ? 'pix' : 'connect';
  const store = new MemoryFlowStore({
    empresas: [{ id: 'rede', stripe_b2b_customer_id: 'holding' }],
    unidades: [
      { ...scope, id: 'filial', pix_psp_account_id: 'psp-filial', stripe_connect_account_id: 'connect-filial', stripe_charges_enabled: true },
      { empresa_id: 'rede', id: 'vizinha', pix_psp_account_id: 'psp-vizinha', stripe_connect_account_id: 'connect-vizinha' }
    ],
    clientes: [{ id: 'cliente', empresa_id: 'rede', no_show_trust_level: 3 }],
    profissionais: [{ id: 'profissional', empresa_id: 'rede' }],
    agendamentos: [{
      ...scope, id: 'vaga', cliente_id: 'cliente', profissional_id: 'profissional', status: 'agendado',
      valor_centavos: 10000, data: day, horario: '11:00', deposit_provider: provider,
      deposit_status: 'pending', deposit_amount_required_cents: '3000', deposit_expires_at: expiration,
      deposit_booking_starts_at: starts
    }]
  }, clock);
  const transportCalls = [];
  const adapter = provider === 'pix_psp' ? new PixAdapter({ async createPix(request) {
    transportCalls.push(request);
    return { id: 'pix-filial' };
  } }) : new StripeAdapter({ async createConnect(request) {
    transportCalls.push(request);
    return { id: 'stripe-filial' };
  } });
  const ledger = new LedgerService(store);
  const payments = new PaymentOrchestrator({ store, adapters: { [provider]: adapter }, ledger, clock });
  const deposits = new BookingDepositService({ store, payments, ledger, clock });
  const inbox = deposits.createWebhook({ payment: {
    provider, accountScope, accountId: account, secret, normalizeEvent: body => body
  } });
  function delivery(payment, patch = {}) {
    const timestamp = Math.floor(now / 1000);
    const rawBody = Buffer.from(JSON.stringify({
      provider, accountScope, accountId: account, eventId: 'liquidado-1',
      intentId: payment.provider_intent_id, timestamp,
      type: provider === 'pix_psp' ? 'pix.settled' : 'payment_intent.succeeded',
      targetStatus: 'settled', amountCents: '3000', feeCents: 25, ...patch
    }));
    const sig = createHmac('sha256', secret).update(timestamp + '.').update(rawBody).digest('hex');
    const headers = provider === 'pix_psp'
      ? { 'x-pix-timestamp': String(timestamp), 'x-pix-signature': sig }
      : { 'stripe-signature': 't=' + timestamp + ',v1=' + sig };
    return inbox.handle({ endpoint: 'payment', rawBody, headers });
  }
  return { store, deposits, ledger, delivery, transportCalls, clock, advance: ms => { now += ms; } };
}

test('PIX dentro do TTL exige assinatura e registra um único lançamento após três entregas', async () => {
  const f = fixture();
  await assert.rejects(f.deposits.createBookingDepositIntent({ ...scope, unidade_id: 'vizinha' }, 'vaga'), /indisponível/);
  const payment = await f.deposits.createBookingDepositIntent(scope, 'vaga');
  assert.equal(f.transportCalls[0].accountId, 'psp-filial');
  assert.equal(payment.provider_account_id, 'psp-filial');
  assert.equal(f.store.state.agendamentos[0].status, 'agendado');
  await assert.rejects(f.delivery(payment, { amountCents: '3001' }), /divergente/);
  await assert.rejects(f.delivery(payment, { feeCents: '3001' }), /divergente/);
  assert.equal(f.store.state.appointment_deposits_ledger, undefined);
  assert.equal(f.store.state.webhook_inbox_events.length, 0);
  const results = await Promise.all(Array.from({ length: 3 }, () => f.delivery(payment)));
  assert.deepEqual(results.map(r => r.status).sort(), ['ignored_duplicate','ignored_duplicate','processed']);
  assert.equal(f.store.state.agendamentos[0].status, 'confirmado');
  assert.equal(f.store.state.agendamentos[0].deposit_status, 'paid');
  assert.deepEqual(f.store.state.appointment_deposits_ledger.map(r => [r.tx_type,r.amount_cents]), [['pix_received','3000']]);
  assert.equal(f.store.state.cash_flow_ledger.length, 1);
});

test('Connect na filial e crédito tardio preservam o horário realocado', async () => {
  const f = fixture('stripe_connect');
  const payment = await f.deposits.createBookingDepositIntent(scope, 'vaga');
  assert.deepEqual([f.transportCalls[0].accountId,f.transportCalls[0].paymentMethod], ['connect-filial','pix']);
  f.advance(15 * 60_000);
  assert.equal(await f.deposits.expirePendingDeposits(scope), 0);
  f.advance(1000);
  assert.equal(await f.deposits.expirePendingDeposits(scope), 1);
  assert.equal(await f.deposits.expirePendingDeposits(scope), 0);
  const replacement = { ...scope, id: 'nova-vaga', cliente_id: 'outra-pessoa', status: 'confirmado', data: day, horario: '11:00' };
  f.store.state.agendamentos.push(replacement);
  await f.delivery(payment);
  await f.delivery(payment);
  const s = f.store.state;
  assert.deepEqual(s.agendamentos[1], replacement);
  assert.equal(s.agendamentos[0].status, 'cancelado');
  assert.equal(s.agendamentos[0].deposit_status, 'late_payment_credited');
  assert.deepEqual(s.appointment_deposits_ledger.map(r => r.tx_type), ['late_payment_wallet_credit']);
  assert.deepEqual(s.client_wallet_ledger.map(r => [r.bucket_type,r.amount_cents,r.expires_at]),
    [['free_credit_non_expiring','3000',null]]);
  const types = s.domain_events.map(e => e.event_type);
  assert.ok(types.includes('booking.deposit_slot_released'));
  assert.ok(types.includes('booking.deposit_late_credit'));
});

test('cancelamento no prazo credita somente uma vez com evidência de resultado', async () => {
  const f = fixture();
  const payment = await f.deposits.createBookingDepositIntent(scope, 'vaga');
  await f.delivery(payment);
  f.store.state.agendamentos[0].status = 'cancelado';
  const governance = new NoShowGovernanceService({ store: f.store, deposits: f.deposits, clock: f.clock });
  const input = { ...scope, agendamento: { id: 'vaga' }, outcome: 'canceled_on_time' };
  await governance.recordAttendanceOutcome(input);
  assert.equal((await governance.recordAttendanceOutcome(input)).status, 'ignored_duplicate');
  assert.equal(f.store.state.agendamentos[0].deposit_status, 'refunded_on_time');
  assert.equal(f.store.state.client_wallet_ledger[0].amount_cents, '3000');
  assert.deepEqual(f.store.state.appointment_deposits_ledger.map(r => r.tx_type), ['pix_received','refunded_on_time']);
});

test('checkout usa o sinal como pagamento e preserva preço de tabela na cota-parte', async () => {
  const f = fixture();
  const payment = await f.deposits.createBookingDepositIntent(scope, 'vaga');
  await f.delivery(payment);
  const close = { appointmentId: 'vaga', orderId: 'comanda', totalCents: '11000', async fecharCheckout(tx, amounts) {
    const total = Number(amounts.servicePriceCents);
    assert.deepEqual([amounts.depositCents,amounts.balanceDueCents], ['3000','8000']);
    const preview = previewCheckout({
      itens: [{ _trustedSource: 'server_catalog', tipo: 'servico', precoUnitarioCentavos: total, comissaoPct: 50,
        profissionalId: 'profissional' }],
      formasPagamento: [{ code: amounts.depositPaymentCode }, { code: 'pix-balcao' }],
      payments: [{ formaCode: amounts.depositPaymentCode, valorCentavos: Number(amounts.depositCents) },
        { formaCode: 'pix-balcao', valorCentavos: Number(amounts.balanceDueCents) }],
      gorjetaCentavos: 1000
    });
    tx.state.comandos = [{
      id: 'comanda', ...scope, data: day, status: 'fechado', cliente_id: 'cliente',
      snapshot: { request: { raw: { agendamentoId: amounts.appointmentId } }, preview },
      subtotal_servicos_centavos: preview.totals.subtotalServicosCentavos,
      total_recebido_centavos: preview.totals.totalRecebidoCentavos
    }];
    tx.state.comando_itens = preview.itens.map(item => ({ comando_id: 'comanda', profissional_id: item.profissionalId,
      valor_liquido_centavos: item.valorLiquidoCentavos, receita_empresa_centavos: item.receitaEmpresaCentavos,
      comissao_centavos: item.comissaoCentavos }));
  } };
  await assert.rejects(f.deposits.applyDepositAtCheckout(scope, { ...close, async fecharCheckout() {
    throw new Error('checkout não gravado');
  } }), /checkout não gravado/);
  assert.equal(f.store.state.agendamentos[0].deposit_status, 'paid');
  await assert.rejects(f.deposits.applyDepositAtCheckout(scope, { ...close, async fecharCheckout() {} }), /diverge/);
  await f.deposits.applyDepositAtCheckout(scope, close);
  assert.equal((await f.deposits.applyDepositAtCheckout(scope, close)).status, 'already_applied');
  const { comandos, comando_itens: comandoItens } = f.store.state;
  const report = computeCotaParte({ comandos, comandoItens, mes: '2030-01' });
  assert.equal(report.valorItensCentavos, 10000);
  assert.equal(report.cotaParteProfissionaisCentavos, 5000);
  assert.deepEqual(f.store.state.appointment_deposits_ledger.map(r => r.tx_type), ['pix_received','applied_checkout']);
});

test('falta retém sinal como indenização idempotente no ledger do parceiro', async () => {
  const f = fixture();
  const payment = await f.deposits.createBookingDepositIntent(scope, 'vaga');
  await f.delivery(payment);
  const input = { appointmentId: 'vaga', professionalQuotaBps: 3333 };
  await assert.rejects(f.deposits.forfeitDepositOnNoShow(scope, input), /Falta/);
  f.store.state.agendamentos[0].status = 'no_show';
  assert.equal((await f.deposits.forfeitDepositOnNoShow(scope, input)).professionalShareCents, '1000');
  assert.equal((await f.deposits.forfeitDepositOnNoShow(scope, input)).status, 'already_forfeited');
  assert.deepEqual(f.store.state.professional_wallet_ledger.map(r => [r.tax_classification,r.net_cents]),
    [['indemnity_no_show','1000']]);
  assert.deepEqual(f.store.state.appointment_deposits_ledger.map(r => r.tx_type), ['pix_received','forfeited_no_show']);
});

test('liquidação conserva o dia civil do evento na virada do mês em São Paulo', async () => {
  for (const [instante, diaEsperado] of [
    ['2030-02-01T02:59:59Z', '2030-01-31'],
    ['2030-02-01T03:00:00Z', '2030-02-01']
  ]) {
    const f = fixture('pix_psp', instante);
    const payment = await f.deposits.createBookingDepositIntent(scope, 'vaga');
    await f.delivery(payment);
    assert.equal(f.store.state.cash_flow_ledger[0].settlement_date, diaEsperado);
  }
});
