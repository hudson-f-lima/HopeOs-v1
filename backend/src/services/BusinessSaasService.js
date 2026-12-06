const { randomUUID } = require('node:crypto');
const { createAppError } = require('../errors');
const { SupabaseRepository } = require('../repositories/SupabaseRepository');
const { calculateInvoice } = require('../saas/SaasBillingService');
const { EntitlementService } = require('../saas/EntitlementService');
const { ObservabilityService } = require('../saas/ObservabilityService');
const { defaultPolicy } = require('../growth/NoShowGovernanceService');

const unavailable = () => createAppError('SAAS_UNAVAILABLE', 'Serviço de gestão indisponível.', 503);
const policyKeys = Object.keys(defaultPolicy);
const fields = {
  tenant_subscriptions: 'id,empresa_id,plan_id,pending_plan_id,pending_plan_effective_at,status,current_period_start,current_period_end,cancel_at_period_end',
  saas_plans: 'id,code,name,base_price_monthly_cents,included_units,extra_unit_price_cents,included_features_json',
  unidades: 'id,empresa_id,ativo,created_at',
  tenant_feature_flags: 'empresa_id,plan_id,feature_key,is_active,source_type,starts_at,expires_at,unit_price_monthly_cents',
  tenant_wallets: 'empresa_id,sms_credits_cents,whatsapp_credits_cents,reserved_credits_cents',
  webhook_inbox_events: 'empresa_id,event_id,status',
  saas_webhook_failures: 'empresa_id,event_id',
  domain_events: 'empresa_id,status',
  reconciliation_ledger: 'id,empresa_id,payment_intent_id,order_id,created_at,status',
  no_show_governance_policies: ['id','empresa_id','unidade_id','is_active',...policyKeys].join(',')
};

// Identificadores vêm exclusivamente das chamadas abaixo. Valores são parametrizados.
async function readRows(tx, repo, table, filters) {
  if (tx?.state) return (tx.state[table] || []).filter(r => Object.entries(filters).every(([k,v]) => r[k] === v));
  if (!tx?.client) {
    const campos = fields[table].split(',').map(c => c.endsWith('_cents') ? c + '::text' : c).join(',');
    return repo.list(table, filters, { campos });
  }
  const keys = Object.keys(filters);
  return (await tx.client.query(`select ${fields[table]} from public.${table} where ${keys.map((k,i) => k + '=$' + (i+1)).join(' and ')}`, Object.values(filters))).rows;
}

function readModel(runtime, empresa, work) {
  return runtime?.store ? runtime.store.transaction(tx => work(tx, null)) : work(null, new SupabaseRepository(empresa));
}

async function subscription(tx, repo, empresa) {
  const [row] = await readRows(tx, repo, 'tenant_subscriptions', { empresa_id: empresa });
  if (!row) throw createAppError('SAAS_NOT_CONFIGURED', 'Assinatura indisponível para esta empresa.', 404);
  return row;
}

function dunning(runtime, empresa) {
  return readModel(runtime, empresa, async (tx, repo) => {
    const [row] = await readRows(tx, repo, 'tenant_subscriptions', { empresa_id: empresa });
    return { status: row?.status ?? null };
  });
}

async function overview(runtime, empresa) {
  const now = new Date((runtime?.clock || Date.now)());
  const snapshot = await readModel(runtime, empresa, async (tx, repo) => {
    const sub = await subscription(tx, repo, empresa);
    const planIds = [...new Set([sub.plan_id,sub.pending_plan_id].filter(Boolean))];
    const state = { tenant_subscriptions: [sub] };
    const tables = ['unidades','tenant_feature_flags','tenant_wallets'];
    if (!runtime?.store) tables.push('webhook_inbox_events','saas_webhook_failures','domain_events','reconciliation_ledger');
    const plans = Promise.all(planIds.map(id => readRows(tx, repo, 'saas_plans', { id })));
    await Promise.all(tables.map(async table => {
      const filters = { empresa_id: empresa };
      if (table === 'domain_events') filters.status = 'dead_letter';
      state[table] = await readRows(tx, repo, table, filters);
    }));
    state.saas_plans = (await plans).flat();
    return state;
  });
  const sub = snapshot.tenant_subscriptions[0];
  const pending = sub.pending_plan_id && sub.pending_plan_effective_at && new Date(sub.pending_plan_effective_at) <= now;
  const plan = snapshot.saas_plans.find(p => p.id === (pending ? sub.pending_plan_id : sub.plan_id));
  if (!plan) throw unavailable();
  const invoice = calculateInvoice({ plan, units: snapshot.unidades, addons: snapshot.tenant_feature_flags,
    periodStart: sub.current_period_start, periodEnd: sub.current_period_end, asOf: now });
  // Visão somente leitura das linhas já filtradas pela empresa. Reutiliza as mesmas regras de vigência.
  const view = { transaction: fn => fn({ state: snapshot }) };
  const features = new Set([...Object.keys(plan.included_features_json || {}), ...snapshot.tenant_feature_flags.map(f => f.feature_key)]);
  const evaluator = new EntitlementService(view);
  const entitlements = Object.fromEntries(await Promise.all([...features].map(async key => [key, await evaluator.hasFeature(empresa, key, now)])));
  const balance = snapshot.tenant_wallets[0];
  const wallet = Object.fromEntries(['sms_credits_cents','whatsapp_credits_cents','reserved_credits_cents'].map(k => [k, String(balance?.[k] ?? 0)]));
  const health = await new ObservabilityService({ store: runtime?.store || view }).health(empresa);
  return { plan: { code: plan.code, name: plan.name }, active_units: invoice.active_units, included_units: invoice.included_units,
    monthly_estimate_cents: invoice.total_cents, entitlements, dunning: { status: sub.status }, wallet, health };
}

function effective(rows, unitId, scope) {
  const row = (unitId && rows.find(r => r.unidade_id === unitId)) || rows.find(r => r.unidade_id == null);
  const policy = Object.fromEntries(policyKeys.map(k => [k, row?.[k] ?? defaultPolicy[k]]));
  return { scope, source: row ? (row.unidade_id ? 'unidade' : 'empresa') : 'default', policy };
}

function readPolicy(runtime, empresa, unitId, scope) {
  return readModel(runtime, empresa, async (tx,repo) => effective(
    await readRows(tx, repo, 'no_show_governance_policies', { empresa_id: empresa, is_active: true }), unitId, scope));
}

async function writePolicy(runtime, empresa, unitId, scope, patch) {
  if (!Object.keys(patch).length || !Object.keys(patch).every(key => policyKeys.includes(key))) {
    throw createAppError('INVALID_FIELD', 'Campos de política inválidos.', 422);
  }
  return readModel(runtime, empresa, async (tx,repo) => {
    const table = 'no_show_governance_policies';
    // Serializa criação de um override e alterações concorrentes antes de herdar o padrão.
    if (tx?.client) await tx.client.query('select pg_advisory_xact_lock(hashtextextended($1,0))', ['no-show/' + empresa]);
    const rows = await readRows(tx, repo, table, { empresa_id: empresa, is_active: true });
    const previous = rows.find(r => (r.unidade_id ?? null) === unitId);
    const policy = { ...effective(rows, unitId, scope).policy, ...patch };
    if (tx?.state) {
      const policies = tx.state[table] ||= [];
      if (previous) Object.assign(previous, patch);
      else policies.push({ id: randomUUID(), empresa_id: empresa, unidade_id: unitId, is_active: true, ...policy });
    } else if (tx?.client) {
      const keys = Object.keys(patch);
      if (previous) await tx.client.query(`update public.no_show_governance_policies set ${keys.map((k,i) => k + '=$' + (i+3)).join(',')} where empresa_id=$1 and id=$2`, [empresa,previous.id,...Object.values(patch)]);
      else await tx.client.query(`insert into public.no_show_governance_policies (empresa_id,unidade_id,${policyKeys}) values ($1,$2,${policyKeys.map((_,i) => '$' + (i+3))})`, [empresa, unitId, ...policyKeys.map(k => policy[k])]);
    } else {
      // PostgREST faz uma única escrita; o índice 040 arbitra duas criações simultâneas.
      let query = previous
        ? repo.supabase.from(table).update(patch).eq('empresa_id',empresa).eq('id',previous.id).eq('is_active',true)
        : repo.supabase.from(table).insert({ empresa_id: empresa, unidade_id: unitId, ...policy });
      const {data,error} = await query.select(fields[table]).maybeSingle();
      if (error?.code === '23505' || (!error && !data)) throw createAppError('POLICY_CONFLICT','Política alterada em outra sessão. Recarregue e tente novamente.',409);
      if (error) throw error;
      return effective([data],unitId,scope);
    }
    return { scope, source: scope, policy };
  });
}

module.exports = { dunning, overview, readPolicy, writePolicy, policyKeys, unavailable };
