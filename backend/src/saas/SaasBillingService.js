const { cents } = require('../flow/PaymentOrchestrator');
const repo = require('./SaasBillingRepository');

const DAY_MS = 86_400_000;
function utcDay(value) {
  if (value == null) throw new TypeError('Data ausente');
  return new Date(value).toISOString().slice(0, 10);
}

function prorate(priceCents, remainingDays) {
  if (!Number.isSafeInteger(remainingDays) || remainingDays < 0 || remainingDays > 30) {
    throw new RangeError('Dias restantes fora do intervalo de 0 a 30');
  }
  return (cents(priceCents) * BigInt(remainingDays) + 15n) / 30n;
}

function calculateInvoice({ plan, units, addons, periodStart, periodEnd, asOf }) {
  if (!plan || !Number.isSafeInteger(plan.included_units) || plan.included_units < 0) throw new Error('Plano inválido');
  const start = utcDay(periodStart), end = utcDay(periodEnd);
  const instant = new Date(asOf).getTime();
  if (!Number.isFinite(instant) || end <= start) throw new RangeError('Período de cobrança inválido');
  function charge(price, activated) {
    if (!activated || utcDay(activated) <= start) return cents(price);
    const days = (Date.parse(end) - Date.parse(utcDay(activated))) / DAY_MS;
    return prorate(price, Math.min(30, Math.max(0, days)));
  }
  const activeUnits = units.filter(u => u.ativo !== false && (!u.created_at || new Date(u.created_at).getTime() <= instant))
    .sort((a,b) => (new Date(a.created_at || 0) - new Date(b.created_at || 0)) || String(a.id).localeCompare(String(b.id)));
  const extras = activeUnits.slice(plan.included_units).map(u => ({
    unit_id: u.id, amount_cents: charge(plan.extra_unit_price_cents, u.created_at).toString()
  }));
  const recurring = addons.filter(a => a.is_active !== false && (!a.source_type || a.source_type === 'addon_recurring') && (!a.starts_at || new Date(a.starts_at).getTime() <= instant) &&
    (!a.expires_at || new Date(a.expires_at).getTime() > instant)).map(a => ({
    feature_key: a.feature_key, amount_cents: charge(a.unit_price_monthly_cents, a.starts_at).toString()
  }));
  const base = cents(plan.base_price_monthly_cents);
  const total = [...extras, ...recurring].reduce((sum, line) => sum + BigInt(line.amount_cents), base);
  return { base_price_cents: base.toString(), active_units: activeUnits.length, included_units: plan.included_units,
    extra_units: extras, addons: recurring, total_cents: cents(total).toString() };
}

class SaasBillingService {
  constructor({ store, payments, clock = Date.now }) {
    Object.assign(this, { store, payments, clock });
  }

  async issueInvoice({ empresa_id }) {
    const invoice = await this.store.transaction(async tx => {
      const sub = await repo.subscription(tx, empresa_id);
      const period = utcDay(sub.current_period_start);
      const previous = (await repo.cycleInvoices(tx, sub, period)).find(i => (i.billing_key ?? 'monthly') === 'monthly');
      if (previous) return previous;
      if (sub.status === 'canceled') throw new Error('Assinatura cancelada');
      if (this.clock() >= new Date(sub.current_period_end).getTime()) throw new Error('Ciclo de cobrança encerrado');
      const prices = await repo.pricing(tx, sub);
      const detail = calculateInvoice({ ...prices, periodStart: period, periodEnd: sub.current_period_end, asOf: this.clock() });
      return repo.saveInvoice(tx, sub, period, detail);
    });
    return this.requestPayment(empresa_id, invoice);
  }

  // Emissão incremental no ciclo em andamento sem recobrar linhas já faturadas.
  async issueProratedAdjustment({ empresa_id }, requestKey) {
    if (typeof requestKey !== 'string' || !requestKey.trim() || requestKey.length > 128) throw new TypeError('Chave de ajuste inválida');
    const key = 'adjustment:' + requestKey;
    const invoice = await this.store.transaction(async tx => {
      const sub = await repo.subscription(tx, empresa_id);
      const period = utcDay(sub.current_period_start);
      const invoices = await repo.cycleInvoices(tx, sub, period);
      const previous = invoices.find(i => i.billing_key === key);
      if (previous) return previous;
      if (sub.status === 'canceled' || this.clock() >= new Date(sub.current_period_end).getTime() ||
          !invoices.some(i => (i.billing_key ?? 'monthly') === 'monthly')) throw new Error('Ciclo sem fatura mensal ativa');
      const detail = calculateInvoice({ ...await repo.pricing(tx, sub),
        periodStart: period, periodEnd: sub.current_period_end, asOf: this.clock() });
      const units = new Set(invoices.flatMap(i => i.breakdown_json.extra_units.map(u => u.unit_id)));
      const addons = new Set(invoices.flatMap(i => i.breakdown_json.addons.map(a => a.feature_key)));
      detail.extra_units = detail.extra_units.filter(u => !units.has(u.unit_id));
      detail.addons = detail.addons.filter(a => !addons.has(a.feature_key));
      detail.base_price_cents = '0';
      const total = [...detail.extra_units, ...detail.addons].reduce((sum, item) => sum + BigInt(item.amount_cents), 0n);
      detail.total_cents = cents(total).toString();
      return total === 0n ? null : repo.saveInvoice(tx, sub, period, detail, key);
    });
    return invoice ? this.requestPayment(empresa_id, invoice) : null;
  }

  async requestPayment(empresa_id, invoice) {
    if (invoice.status === 'paid') return { invoice, payment: null };
    const payment = await this.payments.createPayment({ empresa_id }, { provider: 'stripe_b2b', origin_type: 'saas_billing',
      origin_id: invoice.id, requestKey: invoice.id, amount_cents: invoice.amount_cents });
    return { invoice, payment };
  }
}

module.exports = { SaasBillingService, calculateInvoice, prorate, utcDay, DAY_MS };
