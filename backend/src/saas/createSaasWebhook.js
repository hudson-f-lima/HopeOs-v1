const { WebhookInboxService } = require('../webhooks/WebhookInboxService');
const repo = require('./SaasBillingRepository');

const paidEvents = new Set(['invoice.paid', 'invoice.payment_succeeded', 'payment_intent.succeeded']);
const unpaid = 'invoice.payment_failed';

function settlementPlan(status) {
  const chain = ['created', 'authorized', 'confirmed', 'settled'];
  const index = chain.indexOf(status);
  return index < 0 || status === 'settled' ? null : chain.slice(index + 1);
}

function createSaasWebhook({ store, endpoints, payments, wallet, dunning, observability, clock }) {
  const billing = p => p.provider === 'stripe_b2b' && p.origin_type === 'saas_billing';
  const topup = p => p.provider === 'stripe_b2b' && p.origin_type === 'tenant_wallet_topup';
  return new WebhookInboxService({
    store, endpoints, clock,
    onFailure: observability && (scope => observability.recordWebhookFailure(scope)),
    async planTransition(tx, payment, event) {
      if ((billing(payment) || topup(payment)) && (paidEvents.has(event.type) || event.type === unpaid)) {
        if (billing(payment)) {
          const sub = await repo.subscription(tx, payment.empresa_id);
          if (BigInt(event.timestamp) <= BigInt(sub.last_provider_event_ts ?? 0)) return 'ignored_out_of_order';
          const invoice = await repo.invoiceForPayment(tx, sub, payment);
          if (event.type === unpaid && (sub.status === 'canceled' || invoice.status === 'paid')) return null;
        }
        return event.type === unpaid ? [] : settlementPlan(payment.status);
      }
      return [event.targetStatus];
    },
    async applyTransition(tx, payment, event, plan) {
      const targetStatus = plan.at(-1);
      const normalized = { ...event, targetStatus };
      const financial = targetStatus ? await payments.applyTransition(tx, payment, normalized) : {};
      if (topup(payment) && targetStatus === 'settled') await wallet.applyTopup(tx, payment, normalized);
      if (billing(payment) && (targetStatus === 'settled' || (event.type === unpaid && plan.length === 0))) {
        const sub = await repo.subscription(tx, payment.empresa_id);
        if (BigInt(event.timestamp) > BigInt(sub.last_provider_event_ts ?? 0)) {
          const invoice = await repo.invoiceForPayment(tx, sub, payment);
          await dunning.applyInvoice(tx, sub, invoice, event, targetStatus === 'settled');
        }
      }
      return financial;
    }
  });
}

module.exports = { createSaasWebhook };
