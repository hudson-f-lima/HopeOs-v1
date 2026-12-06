const { createHmac } = require('node:crypto');
const { MemoryFlowStore } = require('../../src/repositories/FlowStore');
const { PaymentOrchestrator } = require('../../src/flow/PaymentOrchestrator');
const { StripeAdapter } = require('../../src/flow/adapters/StripeAdapter');
const { LedgerService } = require('../../src/flow/LedgerService');
const { TenantWalletService } = require('../../src/saas/TenantWalletService');
const { DunningLifecycleService } = require('../../src/saas/DunningLifecycleService');
const { SaasBillingService } = require('../../src/saas/SaasBillingService');
const { createSaasWebhook } = require('../../src/saas/createSaasWebhook');

const company = '10000000-0000-4000-8000-000000000001';
const other = '10000000-0000-4000-8000-000000000002';
function fixture(seed = {}, observabilityFactory) {
  let now = Date.parse('2026-06-01T12:00:00Z');
  const clock = () => now;
  const store = new MemoryFlowStore({
    empresas: [{ id:company, stripe_b2b_customer_id:'cus_fixture' }, { id:other, stripe_b2b_customer_id:'cus_other' }],
    saas_plans: [{ id:'plano', included_units:1, base_price_monthly_cents:'10000', extra_unit_price_cents:'3000' }],
    tenant_subscriptions: [{ id:'assinatura', empresa_id:company, plan_id:'plano', status:'active',
      current_period_start:'2026-06-01', current_period_end:'2026-07-01', last_provider_event_ts:'0' }],
    unidades: [{ id:'U1', empresa_id:company, ativo:true, created_at:'2026-05-01' }],
    ...seed
  }, clock);
  const calls = [];
  const billingAdapter = new StripeAdapter({ async createBilling(request) {
    calls.push(request);
    return { id:'in_' + request.paymentId };
  }});
  const ledger = new LedgerService(store);
  const payments = new PaymentOrchestrator({store,adapters:{stripe_b2b:billingAdapter},ledger,clock});
  const wallet = new TenantWalletService({store,ledger,payments});
  const dunning = new DunningLifecycleService({store,clock});
  const billing = new SaasBillingService({store,payments,clock});
  const source = {provider:'stripe_b2b',accountId:'cus_fixture',accountScope:'platform',empresaId:company,
    secret:'segredo-sintetico',normalizeEvent:body=>body};
  const observability = observabilityFactory?.(store);
  const inbox = createSaasWebhook({store,payments,wallet,dunning,endpoints:{billing:source},observability,clock});
  function delivery(payment, type, eventId, eventParams = {}) {
    const issued = Math.floor(now/1000);
    const rawBody = Buffer.from(JSON.stringify({ eventId,type,timestamp:issued,intentId:payment.provider_intent_id,
      targetStatus:type === 'invoice.payment_failed' ? 'failed' : 'settled', provider:source.provider,
      accountId:source.accountId, accountScope:source.accountScope, amountCents:payment.amount_cents, feeCents:'0', ...eventParams }));
    const mac = createHmac('sha256',source.secret).update(issued+'.').update(rawBody).digest('hex');
    return {endpoint:'billing',rawBody,headers:{'stripe-signature':'t='+issued+',v1='+mac}};
  }
  return {store,wallet,billing,dunning,inbox,delivery,calls,observability,setTime:time=>{ now=Date.parse(time); }};
}

module.exports = { fixture, company, other };
