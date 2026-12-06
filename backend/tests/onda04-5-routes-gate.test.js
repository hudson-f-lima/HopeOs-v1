const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');

process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = 'fixture-local';
const { app } = require('../src/app');
const { fixture, company, other } = require('./helpers/saas-fixture');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { setAuthProvider } = require('../src/auth/provider');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { gerarToken, hashToken } = require('../src/services/AcessoAgendamento');
const { setRelogioParaTestes } = require('../src/routes/publicBooking');
const { defaultPolicy } = require('../src/growth/NoShowGovernanceService');
const clock = require('../src/config/clock');

const time = Date.parse('2026-06-01T12:00:00Z');
const expiry = '2026-06-01T12:15:00.000Z';
const unit = randomUUID(), neighbor = randomUUID(), otherUnit = randomUUID();
const units = [[company, unit], [company, neighbor], [other, otherUnit]].map(([empresa_id, id]) => ({
  id, empresa_id, nome: id, ativo: true, created_at: '2026-05-01'
}));
const users = { admin: randomUUID(), recepcao: randomUUID(), outra: randomUUID() };
const member = randomUUID();
const ownToken = gerarToken(), otherToken = gerarToken();
const auditId = randomUUID(), expiredAudit = randomUUID(), source = randomUUID(), target = randomUUID();
const booking = randomUUID(), secondBooking = randomUUID(), otherClient = randomUUID();
const userLink = '/api/public/meu-agendamento/sinal';
let db, flow, server, base;

async function request(path, { actor, token, headers, method = 'GET', body } = {}) {
  const bearer = actor ? 'header.' + actor + '.signature' : token;
  const response = await fetch(base + path, {
    method, headers: {
      ...(bearer && { authorization: 'Bearer ' + bearer }),
      ...(body && { 'content-type': 'application/json' }), ...headers
    }, body: body && JSON.stringify(body)
  });
  return { status: response.status, json: await response.json() };
}

before(async () => {
  setAuthProvider({ async getUser(token) {
    const id = users[token.split('.')[1]];
    assert.ok(id);
    return { id };
  } });
  setIdentityStore(createMemoryIdentityStore({
    app_users: Object.values(users).map(id => ({ id, ativo: true })),
    empresas: [company, other].map(id => ({ id, nome: id })),
    unidades: units,
    empresa_memberships: Object.entries(users).map(([name, id]) => ({
      id: name === 'recepcao' ? member : randomUUID(), empresa_id: name === 'outra' ? other : company,
      role: name === 'recepcao' ? name : 'admin', user_id: id, status: 'ativo'
    })),
    membership_units: [{ membership_id: member, unit_id: unit }]
  }));
  clock.definirRelogio(() => new Date(time));
  setRelogioParaTestes(() => new Date(time));
  const audits = [auditId, expiredAudit].map((id, i) => ({
    id, empresa_id: company, unidade_id: unit, source_client_id: source, target_client_id: target,
    snapshot_before_json: { merged_into_client_id: null, nome: 'privado-do-snapshot' },
    created_at: new Date(time - (i ? 24 : 1) * 3600_000).toISOString(), undone_at: null
  }));
  db = installMemoryBackend({
    empresas: [company, other].map(id => ({ id, nome: id })), unidades: units,
    clientes: [{ id: source, empresa_id: company, ativo: true, merged_into_client_id: target },
      { id: target, empresa_id: company, ativo: true }, { id: otherClient, empresa_id: other, ativo: true }],
    client_merge_audit: audits,
    agendamentos: [[company, booking, 'pending'], [other, secondBooking, 'paid']].map(([empresa_id, id, deposit_status]) => ({
      id, empresa_id, cliente_id: empresa_id === company ? source : otherClient, data: '2026-06-02', horario: '12:30',
      unidade_id: empresa_id === company ? unit : otherUnit,
      status: deposit_status === 'pending' ? 'agendado' : 'confirmado',
      deposit_status, deposit_amount_required_cents: 2500, deposit_expires_at: expiry, deposit_payment_intent_id: 'pagamento-interno-privado'
    })),
    agendamento_acessos: [[company, booking, ownToken], [other, secondBooking, otherToken]].map(([empresa_id, agendamento_id, token]) => ({
      id: randomUUID(), empresa_id, agendamento_id, token_hash: hashToken(token), expira_em: '2026-06-03T12:00:00Z'
    })),
    comandos: [{ id: randomUUID(), empresa_id: company, cliente_id: source, total_recebido_centavos: 4025 }]
  });
  flow = fixture({
    unidades: units, saas_plans: [{ id: 'plano', code: 'plano-a', name: 'Plano A', included_units: 1,
      is_active: true, base_price_monthly_cents: '10000', extra_unit_price_cents: '3000', included_features_json: { caixa: true } }],
    tenant_subscriptions: [company, other].map(empresa_id => ({
      id: randomUUID(), empresa_id, plan_id: 'plano', status: 'active', current_period_start: '2026-06-01',
      current_period_end: '2026-07-01', last_provider_event_ts: '0'
    })),
    tenant_wallets: [company, other].map((empresa_id, i) => ({ empresa_id,
      sms_credits_cents: i ? '59000' : '1234', whatsapp_credits_cents: '0', reserved_credits_cents: '0' }))
  });
  app.locals.saasBusiness = { store: flow.store, wallet: flow.wallet, clock: () => time };
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  delete app.locals.saasBusiness;
  clock.definirRelogio(null);
  setRelogioParaTestes(null);
  setIdentityStore(null);
  setAuthProvider(null);
});

test('overview requer gestão e calcula plano/unidades/carteira na empresa autenticada', async () => {
  const path = '/api/saas/overview';
  assert.equal((await request(path)).status, 401);
  assert.equal((await request(path, { actor: 'recepcao' })).status, 403);
  assert.equal((await request(path, { actor: 'admin', headers: { 'x-empresa-id': other } })).status, 403);
  const { status, json } = await request(path, { actor: 'admin' });
  assert.equal(status, 200);
  assert.equal(json.data.active_units, 2);
  assert.equal(json.data.included_units, 1);
  assert.equal(String(json.data.monthly_estimate_cents), '13000');
  assert.equal(json.data.entitlements.caixa, true);
  assert.equal(String(json.data.wallet.sms_credits_cents), '1234');
  assert.equal(json.data.dunning.status, 'active');
  const outra = await request(path, { actor: 'outra' });
  assert.equal(outra.status, 200);
  assert.equal(outra.json.data.active_units, 1);
  assert.equal(outra.json.data.wallet.sms_credits_cents, '59000');
});

test('aviso de dunning para recepção expõe apenas o estado da própria empresa', async () => {
  const result = await request('/api/saas/dunning', { actor: 'recepcao' });
  assert.equal(result.status, 200);
  assert.deepEqual(result.json.data, { status: 'active' });
});

test('recarga cria intenção idempotente sem creditar a carteira', async () => {
  const path = '/api/saas/wallet/recharge-intent';
  const body = { channel: 'sms', method: 'pix', amount_cents: '4500', requestKey: 'recarga-gate-1' };
  const headers = { actor: 'admin', method: 'POST', body };
  assert.equal((await request(path, { ...headers, actor: 'recepcao' })).status, 403);
  const first = await request(path, headers);
  assert.equal(first.status, 201);
  const replay = await request(path, headers);
  assert.equal(replay.status, 201);
  assert.equal(first.json.data.id, replay.json.data.id);
  assert.equal(first.json.data.status, 'created');
  assert.equal(flow.store.state.payment_intents.length, 1);
  assert.equal(flow.store.state.payment_intents[0].empresa_id, company);
  assert.equal(flow.store.state.tenant_credit_ledger?.length || 0, 0);
  assert.equal((await flow.wallet.getBalance({ empresa_id: company })).sms_credits_cents, '1234');
});

test('política por unidade permanece isolada do padrão e da unidade vizinha', async () => {
  const path = '/api/noshow/policy?scope=unidade';
  const options = { method: 'PUT', actor: 'admin', body: { ...defaultPolicy, deposit_pct: 45 }, headers: { 'x-unidade-id': unit } };
  assert.equal((await request(path, { ...options, actor: 'recepcao' })).status, 403);
  assert.equal((await request(path, { ...options, headers: { 'x-unidade-id': otherUnit } })).status, 403);
  assert.equal((await request(path, options)).status, 200);
  const get = id => request(path, { actor: 'admin', headers: { 'x-unidade-id': id } });
  assert.equal((await get(unit)).json.data.policy.deposit_pct, 45);
  assert.equal((await get(neighbor)).json.data.policy.deposit_pct, defaultPolicy.deposit_pct);
});

test('desfazer mescla confere unidade, tenant e limite de 24h, preservando comandas', async () => {
  const path = id => '/api/clientes/merge/' + id + '/undo';
  const options = { method: 'POST', actor: 'admin', headers: { 'x-unidade-id': unit }, body: {} };
  const historico = structuredClone(db.comandos);
  assert.equal((await request(path(auditId), { ...options, actor: 'recepcao' })).status, 403);
  assert.equal((await request(path(auditId), { ...options, actor: 'outra', headers: { 'x-unidade-id': otherUnit } })).status, 404);
  assert.equal((await request(path(auditId), { ...options, headers: { 'x-unidade-id': neighbor } })).status, 404);
  assert.equal((await request(path(expiredAudit), options)).status, 409);
  assert.equal(db.clientes[0].merged_into_client_id, target);
  const undone = await request(path(auditId), options);
  assert.equal(undone.status, 200);
  assert.equal(db.clientes[0].merged_into_client_id, null);
  assert.ok(db.client_merge_audit[0].undone_at);
  assert.deepEqual(db.comandos, historico);
});

test('consulta pública do sinal só lê o agendamento do titular do link', async () => {
  const baseline = structuredClone(db.agendamentos);
  assert.equal((await request(userLink)).status, 404);
  assert.equal((await request(userLink, { token: gerarToken() })).status, 404);
  const options = { token: ownToken };
  const pending = await request(userLink, options);
  assert.equal(pending.status, 200);
  assert.deepEqual(pending.json.data, {
    status: 'agendado', deposit_status: 'pending', deposit_amount_required_cents: '2500',
    deposit_expires_at: expiry, expires_at: expiry
  });
  assert.equal((await request(userLink, { token: otherToken })).json.data.deposit_status, 'paid');
  const viaPost = await request(userLink, { ...options, method: 'POST', body: { deposit_status: 'paid' } });
  assert.equal(viaPost.status, 404);
  assert.deepEqual(db.agendamentos, baseline);
});


test('recepção e gestão aguardam o webhook antes de confirmar a reserva com sinal', async () => {
  for (const actor of ['admin', 'recepcao']) {
    const result = await request('/api/agenda/' + booking + '/status', {
      actor, method: 'PATCH', headers: { 'x-unidade-id': unit }, body: { novoStatus: 'confirmado' }
    });
    assert.equal(result.status, 409);
    assert.equal(result.json.error.code, 'AGENDA_SINAL_PROTEGIDO');
  }
  assert.equal(db.agendamentos.find(a => a.id === booking).status, 'agendado');
});
