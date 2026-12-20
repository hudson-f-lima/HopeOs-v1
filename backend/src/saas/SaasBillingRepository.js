const { assertWritable } = require('../repositories/readOnlyTransaction');
const { randomUUID } = require('node:crypto');

async function subscription(tx, empresaId) {
  assertWritable(tx);
  if (!empresaId) throw new TypeError('Empresa obrigatória');
  const sub = tx.state
    ? tx.state.tenant_subscriptions?.find(s => s.empresa_id === empresaId)
    : await tx.one('select * from public.tenant_subscriptions where empresa_id=$1 for update', [empresaId]);
  if (!sub) throw new Error('Assinatura da empresa ausente');
  return sub;
}

async function pricing(tx, sub) {
  const pendingApplies = sub.pending_plan_id && sub.pending_plan_effective_at &&
    new Date(sub.pending_plan_effective_at) <= new Date(sub.current_period_start);
  const planId = pendingApplies ? sub.pending_plan_id : sub.plan_id;
  if (tx.state) {
    const plan = tx.state.saas_plans.find(p => p.id === planId);
    const units = tx.state.unidades.filter(u => u.empresa_id === sub.empresa_id && u.ativo);
    const addons = (tx.state.tenant_feature_flags || []).filter(f =>
      f.empresa_id === sub.empresa_id && f.source_type === 'addon_recurring' && f.is_active);
    return { plan, units, addons };
  }
  const plan = await tx.one('select * from public.saas_plans where id=$1', [planId]);
  const units = await tx.client.query('select id,created_at from public.unidades where empresa_id=$1 and ativo', [sub.empresa_id]);
  const addons = await tx.client.query(
    "select * from public.tenant_feature_flags where empresa_id=$1 and source_type='addon_recurring' and is_active",
    [sub.empresa_id]);
  return { plan, units: units.rows, addons: addons.rows };
}

async function cycleInvoices(tx, sub, period) {
  if (tx.state) return (tx.state.saas_invoices || []).filter(i =>
    i.empresa_id === sub.empresa_id && i.subscription_id === sub.id && i.period_start === period);
  const { rows } = await tx.client.query(
    'select * from public.saas_invoices where empresa_id=$1 and subscription_id=$2 and period_start=$3',
    [sub.empresa_id, sub.id, period]);
  return rows;
}

async function saveInvoice(tx, sub, period, detail, billingKey = 'monthly') {
  assertWritable(tx);
  const status = detail.total_cents === '0' ? 'paid' : 'open';
  if (tx.state) {
    const record = { id: randomUUID(), subscription_id: sub.id, empresa_id: sub.empresa_id, period_start: period,
      billing_key: billingKey, amount_cents: detail.total_cents, breakdown_json: detail, status };
    (tx.state.saas_invoices ||= []).push(record);
    return record;
  }
  return tx.one(`insert into public.saas_invoices(empresa_id,subscription_id,period_start,amount_cents,breakdown_json,status,billing_key)
    values ($1,$2,$3,$4,$5,$6,$7) returning *`, [sub.empresa_id, sub.id, period, detail.total_cents, detail, status, billingKey]);
}

async function invoiceForPayment(tx, sub, payment) {
  assertWritable(tx);
  const invoice = tx.state
    ? tx.state.saas_invoices?.find(i => i.id === payment.origin_id && i.empresa_id === sub.empresa_id && i.subscription_id === sub.id)
    : await tx.one('select * from public.saas_invoices where empresa_id=$1 and subscription_id=$2 and id=$3 for update',
      [sub.empresa_id, sub.id, payment.origin_id]);
  if (!invoice || BigInt(invoice.amount_cents) !== BigInt(payment.amount_cents)) throw new Error('Fatura divergente');
  return invoice;
}

async function markInvoice(tx, invoice, status) {
  assertWritable(tx);
  if (!tx.state) await tx.client.query('update public.saas_invoices set status=$3 where empresa_id=$1 and id=$2',
    [invoice.empresa_id, invoice.id, status]);
  invoice.status = status;
}

async function hasArrears(tx, sub) {
  if (tx.state) return tx.state.saas_invoices.some(i => i.empresa_id === sub.empresa_id &&
    i.subscription_id === sub.id && i.status === 'past_due');
  return Boolean(await tx.one("select id from public.saas_invoices where empresa_id=$1 and subscription_id=$2 and status='past_due' limit 1",
    [sub.empresa_id, sub.id]));
}

async function updateSubscription(tx, sub, status, since, timestamp) {
  assertWritable(tx);
  if (!tx.state) await tx.client.query(`update public.tenant_subscriptions set status=$3,overdue_since=$4,
    last_provider_event_ts=$5,updated_at=now() where empresa_id=$1 and id=$2`, [sub.empresa_id,sub.id,status,since,timestamp]);
  Object.assign(sub, { status, overdue_since: since, last_provider_event_ts: timestamp });
}

async function recordTransition(tx, sub, to, reason, eventId) {
  assertWritable(tx);
  if (tx.state) (tx.state.saas_dunning_events ||= []).push({ id: randomUUID(), empresa_id: sub.empresa_id,
    subscription_id: sub.id, from_status: sub.status, to_status: to, reason, event_id: eventId, created_at: tx.now });
  else await tx.client.query(`insert into public.saas_dunning_events(empresa_id,subscription_id,from_status,to_status,reason,event_id)
    values($1,$2,$3,$4,$5,$6)`, [sub.empresa_id,sub.id,sub.status,to,reason,eventId]);
}

module.exports = { subscription, pricing, cycleInvoices, saveInvoice, invoiceForPayment, markInvoice,
  hasArrears, updateSubscription, recordTransition };
