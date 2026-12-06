const { randomUUID } = require('node:crypto');
const { cents } = require('../flow/PaymentOrchestrator');
const repo = require('../repositories/EntitlementRepository');

function timestamp(value) {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) throw new TypeError('Data de entitlement inválida');
  return time;
}

class EntitlementService {
  constructor(store, clock = Date.now) {
    this.store = store;
    this.clock = clock;
  }

  listPlans() { return this.store.transaction(repo.activePlans); }

  async hasFeature(empresaId, featureKey, now = this.clock()) {
    if (!empresaId || typeof featureKey !== 'string' || !featureKey.trim()) return false;
    const at = timestamp(now);
    return this.store.transaction(async tx => {
      const sub = await repo.loadFeature(tx, empresaId, featureKey);
      if (!sub || sub.status === 'canceled' || at < timestamp(sub.current_period_start) ||
          (sub.cancel_at_period_end && at >= timestamp(sub.current_period_end))) return false;
      const usePending = sub.pending_plan_id && sub.pending_plan_effective_at && at >= timestamp(sub.pending_plan_effective_at);
      const planId = usePending ? sub.pending_plan_id : sub.plan_id;
      if ((usePending ? sub.pending_included : sub.included) === true) return true;
      return sub.flags.some(flag => flag.is_active &&
        (flag.source_type === 'plan' ? flag.plan_id === planId : ['addon_recurring', 'trial'].includes(flag.source_type)) &&
        (flag.source_type !== 'trial' || flag.expires_at) &&
        (!flag.starts_at || timestamp(flag.starts_at) <= at) && (!flag.expires_at || at < timestamp(flag.expires_at)));
    });
  }

  async scheduleDowngrade(empresaId, nextPlanId, now = this.clock()) {
    if (!empresaId || !nextPlanId) throw new TypeError('Empresa e plano obrigatórios');
    const at = timestamp(now);
    return this.store.transaction(async tx => {
      const sub = await repo.lockSubscription(tx, empresaId);
      if (!sub || sub.status === 'canceled' || sub.cancel_at_period_end || at >= timestamp(sub.current_period_end)) {
        throw new Error('Assinatura sem ciclo elegível para downgrade');
      }
      if (sub.pending_plan_id === nextPlanId) return sub;
      if (sub.plan_id === nextPlanId) throw new Error('Plano já vigente');
      const plans = await repo.readPlans(tx, [sub.plan_id, nextPlanId]);
      const current = plans.find(p => p.id === sub.plan_id);
      const next = plans.find(p => p.id === nextPlanId);
      if (!current || !next?.is_active || cents(next.base_price_monthly_cents) > cents(current.base_price_monthly_cents)) {
        throw new Error('Plano de downgrade inválido');
      }
      const result = await repo.setPendingPlan(tx, sub, nextPlanId);
      await tx.appendEvent({ empresa_id: empresaId, unidade_id: null, event_type: 'saas.downgrade_scheduled',
        aggregate_type: 'tenant_subscription', aggregate_id: sub.id,
        payload_json: { from_plan_id: sub.plan_id, to_plan_id: nextPlanId, effective_at: new Date(sub.current_period_end).toISOString() },
        idempotency_key: 'saas:plan-change:' + randomUUID() });
      return result;
    });
  }
}

module.exports = { EntitlementService };
