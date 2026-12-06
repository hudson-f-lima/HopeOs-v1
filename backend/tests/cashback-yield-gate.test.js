const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'fixture-local';

const { MemoryFlowStore } = require('../src/repositories/FlowStore');
const { LedgerService } = require('../src/flow/LedgerService');
const { CashbackYieldService, calculateEligibleCashback, computeExpiration } = require('../src/growth/CashbackYieldService');

const T0 = '2026-07-01T14:00:00.000Z';
const FIXED_NOW = Date.parse(T0);

function makeEnv(seed = {}) {
  const emp = randomUUID();
  const uni = randomUUID();
  const cli = randomUUID();
  const ord = randomUUID();
  const store = new MemoryFlowStore({
    empresas: [{ id: emp }],
    unidades: [{ id: uni, empresa_id: emp, ativo: true }],
    clientes: [{
      id: cli, empresa_id: emp, nome: 'Cliente Yield',
      wallet_balance_cents: '0', debt_balance_cents: '0', credit_limit_cents: '10000',
      avg_return_cycle_days: seed.avgReturnCycleDays !== undefined ? seed.avgReturnCycleDays : 18,
      cashback_frozen_until: seed.frozenUntil || null
    }],
    comandos: [{ id: ord, empresa_id: emp, cliente_id: cli, status: seed.orderStatus || 'fechado', total_recebido_centavos: 10000 }],
    dynamic_pricing_rules: seed.rules || [{
      id: randomUUID(), empresa_id: emp, unidade_id: uni, rule_type: 'off_peak_cashback',
      eligible_scope: 'off_peak_service', cashback_type: 'pct', cashback_value_cents_or_bps: '2000',
      min_margin_floor_bps: 3000, expiration_fallback_days: 30, is_active: true, created_at: T0
    }],
    client_b2c_subscriptions: seed.subscriptions || [],
    assinaturas: seed.legacySubs || [],
    client_wallet_ledger: []
  }, () => FIXED_NOW);
  const ledger = new LedgerService(store);
  const service = new CashbackYieldService({ store, ledger, clock: () => FIXED_NOW });
  return { scope: { empresa_id: emp, unidade_id: uni }, emp, uni, cli, ord, store, service };
}

test('cashback off-peak preserva preço cheio, respeita piso de margem e credita ledger idempotente', async () => {
  const { scope, cli, ord, store, service } = makeEnv();
  // Preço R$ 100,00 (10000), comissão R$ 50,00 (5000), taxa 200, insumo 300 -> contribuição 4500.
  // Piso 30% (3000) => máx cashback = 4500 - 3000 = 1500 (regra pede 20% = 2000 -> travado em 1500!).
  const res = await service.creditCashbackForPaidOrder(scope, {
    order_id: ord,
    cliente_id: cli,
    items: [{
      fullPriceCents: 10000,
      commissionCents: 5000,
      gatewayFeeCents: 200,
      supplyCostCents: 300,
      itemScope: 'off_peak_service'
    }],
    idempotency_key: 'cb-gate-1'
  });

  assert.equal(res.idempotent, false);
  assert.equal(res.cashback_cents, '1500');
  assert.equal(res.preserved_full_price_cents, '10000');
  assert.equal(res.ttl_days, 28); // avg_return_cycle_days(18) + 10
  assert.equal(res.used_return_cycle, true);
  assert.equal(store.state.clientes[0].wallet_balance_cents, '1500');
  assert.equal(store.state.comandos[0].cashback_generated_cents, '1500');
  assert.equal(store.state.client_wallet_ledger.length, 1);

  const replay = await service.creditCashbackForPaidOrder(scope, {
    order_id: ord,
    cliente_id: cli,
    items: [{ fullPriceCents: 10000, commissionCents: 5000, gatewayFeeCents: 200, supplyCostCents: 300 }],
    idempotency_key: 'cb-gate-1'
  });
  assert.equal(replay.idempotent, true);
  assert.equal(replay.cashback_cents, '1500');
  assert.equal(store.state.client_wallet_ledger.length, 1);
});

test('controle negativo: piso de margem zera cashback e comanda não paga é rejeitada', async () => {
  // Margem abaixo do piso (contribuição 2000 <= piso 3000): concede 0.
  const calc = calculateEligibleCashback({
    fullPriceCents: 10000,
    commissionCents: 7500,
    gatewayFeeCents: 500,
    supplyCostCents: 0,
    rule: { rule_type: 'off_peak_cashback', eligible_scope: 'off_peak_service', cashback_type: 'pct', cashback_value_cents_or_bps: 1500, min_margin_floor_bps: 3000, is_active: true }
  });
  assert.equal(calc.eligible, false);
  assert.equal(calc.cashback_cents, '0');
  assert.equal(calc.reason, 'MARGIN_FLOOR_REACHED');

  const envUnpaid = makeEnv({ orderStatus: 'aberto' });
  await assert.rejects(
    () => envUnpaid.service.creditCashbackForPaidOrder(envUnpaid.scope, {
      order_id: envUnpaid.ord,
      cliente_id: envUnpaid.cli,
      items: [{ fullPriceCents: 10000, commissionCents: 3000 }],
      idempotency_key: 'cb-unpaid'
    }),
    err => err.code === 'ORDER_NOT_PAID' && err.statusCode === 422
  );
  assert.equal(envUnpaid.store.state.client_wallet_ledger.length, 0);
});

test('assinante ativo: bloqueado no serviço base off-peak e elegível em upsell_addon e retail_product_vip', async () => {
  const subEnv = makeEnv();
  subEnv.store.state.client_b2c_subscriptions.push({
    id: randomUUID(), empresa_id: subEnv.emp, cliente_id: subEnv.cli, status: 'active',
    current_period_end: '2026-08-01T00:00:00Z'
  });

  const baseTry = await subEnv.service.creditCashbackForPaidOrder(subEnv.scope, {
    order_id: subEnv.ord,
    cliente_id: subEnv.cli,
    items: [
      { fullPriceCents: 10000, commissionCents: 3000, itemScope: 'off_peak_service' },
      { fullPriceCents: 5000, commissionCents: 1000, itemScope: 'upsell_addon' },
      { fullPriceCents: 4000, commissionCents: 400, itemScope: 'retail_product_vip' }
    ],
    idempotency_key: 'cb-sub-mix'
  });

  assert.equal(baseTry.items[0].reason, 'SUBSCRIBER_BASE_BLOCKED');
  assert.equal(baseTry.items[0].cashback_cents, '0');
  assert.equal(baseTry.items[1].cashback_cents, '1000'); // 20% de 5000
  assert.equal(baseTry.items[2].cashback_cents, '800');  // 20% de 4000
  assert.equal(baseTry.cashback_cents, '1800');
});

test('expiração usa fallback de 30d sem ciclo médio e cliente congelado recebe 0', async () => {
  const noCycle = computeExpiration({ avgReturnCycleDays: null, fallbackDays: 30, now: T0 });
  assert.equal(noCycle.ttlDays, 30);
  assert.equal(noCycle.usedReturnCycle, false);
  assert.equal(noCycle.expiresAt, '2026-07-31T14:00:00.000Z');

  const frozenEnv = makeEnv({ frozenUntil: '2026-07-16T00:00:00Z', avgReturnCycleDays: null });
  const out = await frozenEnv.service.creditCashbackForPaidOrder(frozenEnv.scope, {
    order_id: frozenEnv.ord,
    cliente_id: frozenEnv.cli,
    items: [{ fullPriceCents: 10000, commissionCents: 2000 }],
    idempotency_key: 'cb-frozen'
  });
  assert.equal(out.cashback_cents, '0');
  assert.equal(out.items[0].reason, 'CASHBACK_FROZEN');
});

test('regressão RT-O5-01/06: bloqueia segundo cashback na mesma comanda e chave reaproveitada em outra comanda', async () => {
  const { scope, cli, emp, ord, store, service } = makeEnv();
  const ord2 = randomUUID();
  store.state.comandos.push({ id: ord2, empresa_id: emp, cliente_id: cli, status: 'fechado', total_recebido_centavos: 10000 });

  await service.creditCashbackForPaidOrder(scope, {
    order_id: ord,
    cliente_id: cli,
    items: [{ fullPriceCents: 10000, commissionCents: 5000 }],
    idempotency_key: 'cb-unique-1'
  });

  await assert.rejects(
    () => service.creditCashbackForPaidOrder(scope, {
      order_id: ord,
      cliente_id: cli,
      items: [{ fullPriceCents: 10000, commissionCents: 5000 }],
      idempotency_key: 'cb-unique-2'
    }),
    err => err.code === 'ORDER_CASHBACK_ALREADY_CREDITED' && err.statusCode === 409
  );

  await assert.rejects(
    () => service.creditCashbackForPaidOrder(scope, {
      order_id: ord2,
      cliente_id: cli,
      items: [{ fullPriceCents: 10000, commissionCents: 5000 }],
      idempotency_key: 'cb-unique-1'
    }),
    err => err.code === 'IDEMPOTENCY_CONFLICT' && err.statusCode === 409
  );
});
