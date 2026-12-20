const { assertWritable } = require('./readOnlyTransaction');
// Uma leitura consistente do plano e das concessões da empresa, inclusive durante mudança de ciclo.
async function loadFeature(tx, empresaId, featureKey) {
  if (tx.client) {
    const { rows } = await tx.client.query(
      `select s.*, p.included_features_json -> $2::text as included,
              n.included_features_json -> $2::text as pending_included,
              coalesce((select jsonb_agg(jsonb_build_object(
                'source_type', f.source_type, 'plan_id', f.plan_id, 'is_active', f.is_active,
                'starts_at', f.starts_at, 'expires_at', f.expires_at))
                from public.tenant_feature_flags f
                where f.empresa_id = s.empresa_id and f.feature_key = $2), '[]'::jsonb) as flags
         from public.tenant_subscriptions s
         join public.saas_plans p on p.id = s.plan_id
         left join public.saas_plans n on n.id = s.pending_plan_id
        where s.empresa_id = $1`, [empresaId, featureKey]);
    return rows[0];
  }
  const s = tx.state.tenant_subscriptions?.find(row => row.empresa_id === empresaId);
  if (!s) return undefined;
  const features = id => tx.state.saas_plans?.find(p => p.id === id)?.included_features_json;
  const includes = json => json && Object.hasOwn(json, featureKey) && json[featureKey] === true;
  return {
    ...s, included: includes(features(s.plan_id)), pending_included: includes(features(s.pending_plan_id)),
    flags: (tx.state.tenant_feature_flags || []).filter(f => f.empresa_id === empresaId && f.feature_key === featureKey)
  };
}

async function lockSubscription(tx, empresaId) {
  assertWritable(tx);
  if (!tx.client) return tx.state.tenant_subscriptions?.find(s => s.empresa_id === empresaId);
  const { rows } = await tx.client.query(
    'select * from public.tenant_subscriptions where empresa_id = $1 for update', [empresaId]);
  return rows[0];
}

async function readPlans(tx, ids) {
  if (!tx.client) return (tx.state.saas_plans || []).filter(p => ids.includes(p.id));
  const { rows } = await tx.client.query('select * from public.saas_plans where id = any($1::uuid[])', [ids]);
  return rows;
}

async function setPendingPlan(tx, subscription, nextPlanId) {
  assertWritable(tx);
  if (!tx.client) {
    subscription.pending_plan_id = nextPlanId;
    subscription.pending_plan_effective_at = subscription.current_period_end;
    return subscription;
  }
  const { rows } = await tx.client.query(
    `update public.tenant_subscriptions
        set pending_plan_id = $3, pending_plan_effective_at = current_period_end
      where id = $1 and empresa_id = $2 returning *`, [subscription.id, subscription.empresa_id, nextPlanId]);
  return rows[0];
}

async function activePlans(tx) {
  if (tx.client) {
    const { rows } = await tx.client.query(
      `select id, code, name, base_price_monthly_cents, included_units, extra_unit_price_cents,
              included_features_json from public.saas_plans where is_active
         order by base_price_monthly_cents, code`);
    return rows;
  }
  return (tx.state.saas_plans || []).filter(p => p.is_active).sort((a, b) => {
    const left = BigInt(a.base_price_monthly_cents), right = BigInt(b.base_price_monthly_cents);
    if (left !== right) return left < right ? -1 : 1;
    return String(a.code).localeCompare(String(b.code));
  });
}

module.exports = { loadFeature, lockSubscription, readPlans, setPendingPlan, activePlans };
