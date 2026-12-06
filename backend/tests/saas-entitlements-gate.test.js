const assert = require('node:assert/strict');
const { test } = require('node:test');
const { MemoryFlowStore } = require('../src/repositories/FlowStore');
const { EntitlementService } = require('../src/saas/EntitlementService');

const end = '2026-07-01T00:00:00Z';
const before = '2026-06-30T23:59:59.999Z';
function fixture() {
  const store = new MemoryFlowStore({
    saas_plans: [
      {id:'p1',is_active:true,base_price_monthly_cents:'2000',included_features_json:{box:true}},
      {id:'p2',is_active:true,base_price_monthly_cents:'1000',included_features_json:{basic:true}}
    ],
    tenant_subscriptions: ['a','b'].map((empresa_id, i) => ({
      id:'s'+i,empresa_id,plan_id: i ? 'p2' : 'p1',status:'restricted',current_period_start:'2026-06-01',current_period_end:end
    })),
    tenant_feature_flags: [
      {empresa_id:'a',feature_key:'plus',source_type:'addon_recurring',is_active:true,starts_at:'2026-06-02'},
      {empresa_id:'a',feature_key:'trial',source_type:'trial',is_active:true,expires_at:end},
      {empresa_id:'a',feature_key:'plan_flag',source_type:'plan',plan_id:'p1',is_active:true}
    ]
  });
  return {store, service:new EntitlementService(store)};
}

test('concessões são por empresa e por vigência, independentes de RBAC e de restrição operacional', async () => {
  const {service} = fixture();
  assert.deepEqual((await service.listPlans()).map(p=>p.id),['p2','p1']);
  assert.equal(await service.hasFeature('a','box',before),true);
  assert.equal(await service.hasFeature('b','box',before),false);
  assert.equal(await service.hasFeature('a','plus','2026-06-01'),false);
  assert.equal(await service.hasFeature('a','plus',before),true);
  assert.equal(await service.hasFeature('b','plus',before),false);
  assert.equal(await service.hasFeature('a','trial',before),true);
  assert.equal(await service.hasFeature('a','trial',end),false);
  assert.equal(await service.hasFeature('a','constructor',end),false);
});

test('downgrade agendado preserva plano, flags e histórico até o fim do ciclo', async () => {
  const {service,store} = fixture();
  await service.scheduleDowngrade('a','p2',before);
  await service.scheduleDowngrade('a','p2',before);
  assert.equal(store.state.domain_events.length,1);
  assert.equal(store.state.tenant_subscriptions[0].plan_id,'p1');
  assert.equal(await service.hasFeature('a','box',before),true);
  assert.equal(await service.hasFeature('a','plan_flag',before),true);
  assert.equal(await service.hasFeature('a','box',end),false);
  assert.equal(await service.hasFeature('a','plan_flag',end),false);
  assert.equal(await service.hasFeature('a','plus',end),true);
  assert.equal(await service.hasFeature('a','basic',end),true);
  assert.equal(store.state.tenant_feature_flags.length,3);
  await assert.rejects(service.scheduleDowngrade('b','p1',before),/downgrade inválido/);
});
