const { createAppError } = require('../errors');
const repo = require('../repositories/Onda05Repository');

const DAY_MS = 86_400_000;
const ELIGIBLE_SCOPES = new Set(['off_peak_service', 'upsell_addon', 'retail_product_vip']);
const SUBSCRIBER_ALLOWED_SCOPES = new Set(['upsell_addon', 'retail_product_vip']);

function toBigInt(value, field = 'valor') {
  if (typeof value === 'bigint') return value;
  if (Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?\d{1,19}$/.test(value.trim())) return BigInt(value.trim());
  throw createAppError('INVALID_INTEGER_CENTS', `${field} inválido.`, 422, { field });
}

function nonNeg(value, field) {
  const n = toBigInt(value ?? 0, field);
  if (n < 0n) throw createAppError('NEGATIVE_AMOUNT_NOT_ALLOWED', `${field} não pode ser negativo.`, 422, { field });
  return n;
}

function computeExpiration({ avgReturnCycleDays = null, fallbackDays = 30, now }) {
  const baseMs = Date.parse(now || new Date().toISOString());
  if (!Number.isFinite(baseMs)) throw createAppError('INVALID_TIMESTAMP', 'Instante de cálculo inválido.', 422);
  const cycle = Number.isInteger(avgReturnCycleDays) && avgReturnCycleDays > 0 ? avgReturnCycleDays : null;
  const fallback = Number.isInteger(fallbackDays) && fallbackDays > 0 ? fallbackDays : 30;
  const ttlDays = cycle !== null ? cycle + 10 : fallback;
  return {
    ttlDays,
    usedReturnCycle: cycle !== null,
    expiresAt: new Date(baseMs + ttlDays * DAY_MS).toISOString()
  };
}

function calculateEligibleCashback({
  fullPriceCents,
  commissionCents = 0,
  gatewayFeeCents = 0,
  supplyCostCents = 0,
  rule,
  isSubscriber = false,
  itemScope = 'off_peak_service',
  cashbackFrozen = false
}) {
  const fullPrice = nonNeg(fullPriceCents, 'fullPriceCents');
  const commission = nonNeg(commissionCents, 'commissionCents');
  const gatewayFee = nonNeg(gatewayFeeCents, 'gatewayFeeCents');
  const supplyCost = nonNeg(supplyCostCents, 'supplyCostCents');

  if (fullPrice === 0n) {
    return {
      eligible: false,
      cashback_cents: '0',
      max_cashback_by_margin_cents: '0',
      preserved_full_price_cents: '0',
      reason: 'ZERO_PRICE'
    };
  }
  if (cashbackFrozen) {
    return {
      eligible: false,
      cashback_cents: '0',
      max_cashback_by_margin_cents: '0',
      preserved_full_price_cents: fullPrice.toString(),
      reason: 'CASHBACK_FROZEN'
    };
  }
  if (!rule || rule.is_active === false || rule.rule_type !== 'off_peak_cashback') {
    return {
      eligible: false,
      cashback_cents: '0',
      max_cashback_by_margin_cents: '0',
      preserved_full_price_cents: fullPrice.toString(),
      reason: 'NO_ACTIVE_RULE'
    };
  }

  const effectiveScope = itemScope || rule.eligible_scope;
  if (isSubscriber && !SUBSCRIBER_ALLOWED_SCOPES.has(effectiveScope)) {
    return {
      eligible: false,
      cashback_cents: '0',
      max_cashback_by_margin_cents: '0',
      preserved_full_price_cents: fullPrice.toString(),
      reason: 'SUBSCRIBER_BASE_BLOCKED'
    };
  }
  if (!ELIGIBLE_SCOPES.has(effectiveScope)) {
    return {
      eligible: false,
      cashback_cents: '0',
      max_cashback_by_margin_cents: '0',
      preserved_full_price_cents: fullPrice.toString(),
      reason: 'INELIGIBLE_SCOPE'
    };
  }

  const floorBps = nonNeg(rule.min_margin_floor_bps ?? 0, 'min_margin_floor_bps');
  if (floorBps > 10_000n) throw createAppError('INVALID_BPS', 'min_margin_floor_bps deve ficar entre 0 e 10000.', 422);

  const contribution = fullPrice - commission - gatewayFee - supplyCost;
  const minMargin = (fullPrice * floorBps + 9999n) / 10_000n;
  const maxByMargin = contribution > minMargin ? contribution - minMargin : 0n;

  const val = nonNeg(rule.cashback_value_cents_or_bps ?? 0, 'cashback_value_cents_or_bps');
  let rawCashback = 0n;
  if (rule.cashback_type === 'fixed') {
    rawCashback = val;
  } else if (rule.cashback_type === 'pct') {
    if (val > 10_000n) throw createAppError('INVALID_BPS', 'Percentual de cashback excede 10000 bps.', 422);
    rawCashback = (fullPrice * val) / 10_000n;
  } else {
    throw createAppError('INVALID_RULE_TYPE', 'cashback_type deve ser fixed ou pct.', 422);
  }

  const granted = rawCashback < maxByMargin ? rawCashback : maxByMargin;
  return {
    eligible: granted > 0n,
    cashback_cents: granted.toString(),
    raw_cashback_cents: rawCashback.toString(),
    max_cashback_by_margin_cents: maxByMargin.toString(),
    preserved_full_price_cents: fullPrice.toString(),
    reason: granted > 0n ? 'ELIGIBLE' : 'MARGIN_FLOOR_REACHED'
  };
}

class CashbackYieldService {
  constructor({ store, ledger, clock = Date.now }) {
    this.store = store;
    this.ledger = ledger;
    this.clock = clock;
  }

  async creditCashbackForPaidOrder(scope, { order_id, cliente_id, items = [], idempotency_key, now }, { tx } = {}) {
    if (!scope?.empresa_id || !scope?.unidade_id) {
      throw createAppError('ESCOPO_OBRIGATORIO', 'empresa_id e unidade_id são obrigatórios.', 422);
    }
    if (!order_id || !cliente_id || typeof idempotency_key !== 'string' || !idempotency_key.trim()) {
      throw createAppError('INVALID_CASHBACK_INPUT', 'order_id, cliente_id e idempotency_key são obrigatórios.', 422);
    }
    if (!tx) {
      return this.store.transaction(t => this.creditCashbackForPaidOrder(scope, { order_id, cliente_id, items, idempotency_key, now }, { tx: t }));
    }

    await repo.lockScope(tx, scope);
    const instant = new Date(now ?? this.clock()).toISOString();
    const order = await repo.getOrder(tx, scope.empresa_id, order_id, scope.unidade_id);
    if (!order) throw createAppError('ORDER_NOT_FOUND', 'Comanda não encontrada neste escopo.', 404);
    if (!['paid', 'fechado'].includes(order.status)) {
      throw createAppError('ORDER_NOT_PAID', 'Cashback só pode ser creditado após comanda paga.', 422, { status: order.status });
    }
    if (order.cliente_id && order.cliente_id !== cliente_id) {
      throw createAppError('ORDER_CLIENT_MISMATCH', 'Comanda pertence a outro cliente.', 422);
    }

    const client = await repo.getClientForUpdate(tx, scope.empresa_id, cliente_id);
    if (!client) throw createAppError('CLIENT_NOT_FOUND', 'Cliente não encontrado.', 404);

    const ledgerKey = `cashback-yield/${idempotency_key}`;
    const [existingLedger] = await tx.ledger.rows(scope, 'client_wallet_ledger', { idempotency_key: ledgerKey });
    if (existingLedger) {
      if (existingLedger.order_id !== order_id || existingLedger.cliente_id !== cliente_id) {
        throw createAppError('IDEMPOTENCY_CONFLICT', 'Chave de cashback divergente.', 409);
      }
      return {
        idempotent: true,
        cashback_cents: String(existingLedger.amount_cents),
        expires_at: existingLedger.expires_at,
        preserved_full_price_cents: String(order.total_recebido_centavos ?? 0),
        subsidy_unidade_id: scope.unidade_id,
        ledger_entry: existingLedger
      };
    }

    const sameOrderCb = await tx.ledger.rows(scope, 'client_wallet_ledger', { order_id, tx_type: 'off_peak_cashback' });
    if (sameOrderCb.some(r => r.idempotency_key !== ledgerKey)) {
      throw createAppError('ORDER_CASHBACK_ALREADY_CREDITED', 'Cashback já creditado para esta comanda.', 409);
    }

    const rules = await repo.findActivePricingRules(tx, scope);
    const isSubscriber = await repo.hasActiveB2cSubscription(tx, scope.empresa_id, cliente_id, instant);
    const cashbackFrozen = client.cashback_frozen_until != null && Date.parse(client.cashback_frozen_until) > Date.parse(instant);

    let totalCashback = 0n;
    let fallbackDays = 30;
    const itemBreakdown = [];

    for (const item of items) {
      const rule = item.rule || rules.find(r => !item.rule_id || r.id === item.rule_id) || rules[0] || null;
      if (rule && Number.isInteger(rule.expiration_fallback_days)) fallbackDays = rule.expiration_fallback_days;
      const calc = calculateEligibleCashback({
        fullPriceCents: item.fullPriceCents ?? item.full_price_cents ?? 0,
        commissionCents: item.commissionCents ?? item.commission_cents ?? 0,
        gatewayFeeCents: item.gatewayFeeCents ?? item.gateway_fee_cents ?? 0,
        supplyCostCents: item.supplyCostCents ?? item.supply_cost_cents ?? 0,
        rule,
        isSubscriber,
        itemScope: item.itemScope ?? item.eligible_scope ?? rule?.eligible_scope ?? 'off_peak_service',
        cashbackFrozen
      });
      totalCashback += BigInt(calc.cashback_cents);
      itemBreakdown.push(calc);
    }

    if (totalCashback === 0n) {
      return {
        idempotent: false,
        cashback_cents: '0',
        expires_at: null,
        preserved_full_price_cents: String(order.total_recebido_centavos ?? 0),
        subsidy_unidade_id: scope.unidade_id,
        items: itemBreakdown
      };
    }

    const exp = computeExpiration({
      avgReturnCycleDays: client.avg_return_cycle_days ?? null,
      fallbackDays,
      now: instant
    });

    const [entry] = await this.ledger.append(scope, [{
      table: 'client_wallet_ledger',
      record: {
        cliente_id,
        order_id,
        tx_type: 'off_peak_cashback',
        bucket_type: 'cashback_expiring',
        amount_cents: totalCashback.toString(),
        expires_at: exp.expiresAt,
        idempotency_key: ledgerKey
      }
    }], { tx });

    const newWallet = nonNeg(client.wallet_balance_cents ?? 0, 'wallet_balance_cents') + totalCashback;
    await repo.updateClientWalletState(tx, scope.empresa_id, cliente_id, {
      wallet_balance_cents: newWallet.toString()
    });
    const orderCashback = nonNeg(order.cashback_generated_cents ?? 0, 'cashback_generated_cents') + totalCashback;
    await repo.updateOrderOnda05Fields(tx, scope.empresa_id, order_id, {
      cashback_generated_cents: orderCashback.toString()
    });

    return {
      idempotent: false,
      cashback_cents: totalCashback.toString(),
      expires_at: exp.expiresAt,
      ttl_days: exp.ttlDays,
      used_return_cycle: exp.usedReturnCycle,
      preserved_full_price_cents: String(order.total_recebido_centavos ?? 0),
      subsidy_unidade_id: scope.unidade_id,
      ledger_entry: entry,
      items: itemBreakdown
    };
  }
}

module.exports = {
  CashbackYieldService,
  calculateEligibleCashback,
  computeExpiration
};
