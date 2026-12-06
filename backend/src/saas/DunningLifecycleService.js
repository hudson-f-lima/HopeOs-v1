const { createHash } = require('node:crypto');
const repo = require('./SaasBillingRepository');
const { DAY_MS, utcDay } = require('./SaasBillingService');

const progression = ['active', 'pending_payment', 'grace_period', 'restricted', 'suspended'];
const always = new Set(['read', 'report.read', 'fiscal.export', 'billing.regularize', 'financial.in_progress']);
const restrictedOperations = new Set(['agenda.write', 'pos.write']);

function canOperate(status, action) {
  if (always.has(action)) return true;
  if (status === 'restricted') return restrictedOperations.has(action);
  return ['active', 'pending_payment', 'grace_period'].includes(status);
}

class DunningLifecycleService {
  constructor({ store, clock = Date.now }) { Object.assign(this, { store, clock }); }

  async change(tx, sub, next, reason, eventId, since, watermark) {
    if (sub.status !== next) {
      const prior = sub.status;
      await repo.recordTransition(tx, sub, next, reason, eventId);
      const key = createHash('sha256').update(JSON.stringify(['saas.dunning', sub.id, prior, next,
        since, eventId, watermark])).digest('hex');
      await tx.appendEvent({
        empresa_id: sub.empresa_id, unidade_id: null, event_type: 'saas.dunning_changed',
        aggregate_type: 'tenant_subscription', aggregate_id: sub.id, idempotency_key: key,
        payload_json: { from_status: prior, to_status: next, reason }
      });
    }
    await repo.updateSubscription(tx, sub, next, since, watermark);
  }

  async applyInvoice(tx, sub, invoice, event, paid) {
    const watermark = String(event.timestamp);
    if (BigInt(watermark) <= BigInt(sub.last_provider_event_ts ?? 0)) return;
    if (sub.status === 'canceled') {
      if (paid) {
        await repo.markInvoice(tx, invoice, 'paid');
        await this.change(tx, sub, 'canceled', 'invoice_paid', event.eventId, sub.overdue_since, watermark);
      }
      return;
    }
    if (paid) {
      await repo.markInvoice(tx, invoice, 'paid');
      const remains = await repo.hasArrears(tx, sub);
      return this.change(tx, sub, remains ? sub.status : 'active', 'invoice_paid', event.eventId,
        remains ? sub.overdue_since : null, watermark);
    }
    if (invoice.status === 'paid') return;
    await repo.markInvoice(tx, invoice, 'past_due');
    const since = sub.overdue_since ? utcDay(sub.overdue_since) : utcDay(event.timestamp * 1000);
    return this.change(tx, sub, sub.status === 'active' ? 'pending_payment' : sub.status, 'invoice_past_due',
      event.eventId, since, watermark);
  }

  // Dias UTC inteiros desde o vencimento. Nunca retrocede por relógio atrasado.
  advance(empresaId, at = this.clock()) {
    return this.store.transaction(async tx => {
      const sub = await repo.subscription(tx, empresaId);
      if (!sub.overdue_since || sub.status === 'canceled') return sub.status;
      const day = (Date.parse(utcDay(at)) - Date.parse(utcDay(sub.overdue_since))) / DAY_MS;
      const grace = sub.grace_until && new Date(at).getTime() < new Date(sub.grace_until).getTime();
      const target = day >= 11 ? 4 : day >= 6 ? 3 : grace ? 2 : 1;
      const from = progression.indexOf(sub.status);
      for (let i = from + 1; i <= target; i++) {
        await this.change(tx, sub, progression[i], 'days_past_due', null, sub.overdue_since, sub.last_provider_event_ts ?? '0');
      }
      return sub.status;
    });
  }

  async permits(empresaId, action) {
    if (always.has(action)) return true;
    const status = await this.advance(empresaId);
    return canOperate(status, action);
  }
}

module.exports = { DunningLifecycleService, canOperate };
