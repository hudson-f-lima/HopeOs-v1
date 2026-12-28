// Integração com PostgreSQL 17 descartável, já preparado com shim e migrations 001–045.
// Executar pelo runner scripts/run-onda05-postgres-gate.mjs. As fixtures financeiras
// permanecem append-only no banco descartável, sem desligar gatilhos para limpeza.
process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = 'onda05-postgres-fixture';
process.env.DATABASE_URL = process.env.KORTEX_TEST_DATABASE_URL || '';

const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { Pool } = require('pg');
const { env } = require('../src/config/env');
const { app } = require('../src/app');
const { iniciarServidor } = require('../src/server');
const { opcoesPoolPostgres } = require('../src/db/postgresPool');
const { PostgresFlowStore, MemoryFlowStore } = require('../src/repositories/FlowStore');
const { configurarFluxoFinanceiro } = require('../src/services/configurarFluxoFinanceiro');
const repo = require('../src/repositories/Onda05Repository');
const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { setAuthProvider } = require('../src/auth/provider');
const clock = require('../src/config/clock');

const NOW = Date.parse('2030-06-03T12:00:00Z');
const financeFields = ['tips_total_cents', 'received_amount_cents', 'balance_delta_cents', 'cashback_generated_cents'];
let fixturePool;
let server;
let base;
let runtimeStore;
let httpFixture;
let originalList;
let shutdownPromise;
let shutdownCount = 0;

async function seedFixture() {
  const empresa = { id: randomUUID(), nome: 'Empresa sintética' };
  const unidade = { id: randomUUID(), empresa_id: empresa.id, nome: 'Unidade sintética', ativo: true };
  const cliente = { id: randomUUID(), empresa_id: empresa.id, nome: 'Cliente sintético',
    wallet_balance_cents: '500', debt_balance_cents: '0', credit_limit_cents: '10000' };
  const profissional = { id: randomUUID(), empresa_id: empresa.id, nome: 'Profissional sintético', ativo: true };
  const servico = { id: randomUUID(), empresa_id: empresa.id, nome: 'Serviço sintético' };
  const order = { id: randomUUID(), empresa_id: empresa.id, cliente_id: cliente.id,
    data: '2030-06-03', status: 'fechado', total_recebido_centavos: 1000,
    ...Object.fromEntries(financeFields.map(name => [name, '0'])) };
  const itemId = randomUUID();
  const client = await fixturePool.connect();
  try {
    await client.query('begin');
    await client.query('insert into public.empresas(id,nome) values($1,$2)', [empresa.id, empresa.nome]);
    await client.query('insert into public.unidades(id,empresa_id,nome) values($1,$2,$3)',
      [unidade.id, empresa.id, unidade.nome]);
    await client.query(`insert into public.clientes(id,empresa_id,nome,wallet_balance_cents,credit_limit_cents)
      values($1,$2,$3,500,10000)`, [cliente.id, empresa.id, cliente.nome]);
    await client.query('insert into public.profissionais(id,empresa_id,nome) values($1,$2,$3)',
      [profissional.id, empresa.id, profissional.nome]);
    await client.query('insert into public.servicos(id,empresa_id,nome,valor_centavos) values($1,$2,$3,1000)',
      [servico.id, empresa.id, servico.nome]);
    await client.query(`insert into public.comandos(id,empresa_id,cliente_id,data,status,total_recebido_centavos,gorjeta_bruta_centavos)
      values($1,$2,$3,$4,'fechado',1000,50)`, [order.id, empresa.id, cliente.id, order.data]);
    await client.query(`insert into public.comando_itens
      (id,empresa_id,comando_id,tipo,servico_id,profissional_id,descricao,
       valor_bruto_centavos,valor_liquido_centavos,comissao_centavos,receita_empresa_centavos)
      values($1,$2,$3,'servico',$4,$5,'Serviço sintético',1000,1000,200,800)`,
    [itemId, empresa.id, order.id, servico.id, profissional.id]);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally { client.release(); }
  return { empresa, unidade, cliente, profissional, order,
    scope: { empresa_id: empresa.id, unidade_id: unidade.id } };
}

async function creditFixture(services, fixture) {
  await services.ledger.append(fixture.scope, [{ table: 'client_wallet_ledger', record: {
    cliente_id: fixture.cliente.id, tx_type: 'fixture_credit', bucket_type: 'free_credit_non_expiring',
    amount_cents: '500', idempotency_key: 'pg-fixture/' + fixture.empresa.id
  } }]);
}

async function request(path, body) {
  const response = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: 'Bearer h.postgres-fixture.s',
      'x-empresa-id': httpFixture.empresa.id, 'x-unidade-id': httpFixture.unidade.id,
      ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await response.json();
  assert.ok(response.status < 300, path + ' retornou ' + response.status + ' ' + (json.error?.code || ''));
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return json.data;
}

before(async () => {
  const { assertPostgres17, postgresIntegrationEnv } = await import('../../scripts/run-onda05-postgres-gate.mjs');
  const localEnv = postgresIntegrationEnv(process.env);
  env.DATABASE_URL = localEnv.DATABASE_URL;
  env.PORT = 0;
  env.LEMBRETES_INTERVALO_MS = 0;
  mock.method(Date, 'now', () => NOW);
  clock.definirRelogio(() => new Date(NOW));
  fixturePool = new Pool(opcoesPoolPostgres(localEnv.DATABASE_URL));
  await assertPostgres17(fixturePool);
  httpFixture = await seedFixture();
  const userId = randomUUID();
  setIdentityStore(createMemoryIdentityStore({
    app_users: [{ id: userId, ativo: true }], empresas: [httpFixture.empresa], unidades: [httpFixture.unidade],
    empresa_memberships: [{ id: randomUUID(), empresa_id: httpFixture.empresa.id,
      user_id: userId, role: 'admin', status: 'ativo' }]
  }));
  setAuthProvider({ async getUser() { return { id: userId }; } });
  // A autenticação é sintética. A leitura auxiliar do profissional usa o mesmo PG real.
  originalList = SupabaseRepository.prototype.list;
  SupabaseRepository.prototype.list = async function (table, filters) {
    assert.equal(table, 'profissionais');
    return (await fixturePool.query('select * from public.profissionais where empresa_id=$1 and id=$2',
      [this.empresaId, filters.id])).rows;
  };
  server = iniciarServidor(); // Sem argumento e sem injeção de store/provedor financeiro.
  await once(server, 'listening');
  runtimeStore = app.locals.onda05.store;
  assert.ok(runtimeStore instanceof PostgresFlowStore);
  assert.equal(app.locals.saasBusiness.store, runtimeStore);
  assert.notEqual(runtimeStore.pool, fixturePool, 'O boot deve possuir seu próprio pool');
  const endPool = runtimeStore.pool.end.bind(runtimeStore.pool);
  runtimeStore.pool.end = () => {
    shutdownCount++;
    shutdownPromise = endPool();
    return shutdownPromise;
  };
  base = 'http://127.0.0.1:' + server.address().port + '/api';
  await creditFixture(app.locals.onda05, httpFixture);
});

after(async () => {
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  await shutdownPromise;
  if (originalList) SupabaseRepository.prototype.list = originalList;
  await fixturePool?.end();
  clock.definirRelogio();
  mock.restoreAll();
  if (server) {
    assert.equal(shutdownCount, 1, 'O pool do boot deve encerrar uma vez');
    assert.equal(app.locals.onda05, undefined);
  }
});

test('boot real por DATABASE_URL atende as quatro rotas financeiras e persiste sem DI', async () => {
  const fixture = httpFixture;
  const account = await request('/contas/cliente/' + fixture.cliente.id);
  assert.equal(account.total_available_cents, '500');
  const simulation = await request('/contas/cliente/' + fixture.cliente.id + '/simular-resgate', {
    valorCentavos: 100, totalComandaCentavos: 1000
  });
  assert.equal(simulation.redeemable_cents, '100');
  assert.equal(simulation.remaining_wallet_cents, '400');
  const checkoutBody = { comandoId: fixture.order.id, clienteId: fixture.cliente.id,
    resgateCarteiraCentavos: 0, valorRecebidoCentavos: 1000, cashbackOffPeak: false,
    gorjetas: [{ profissionalId: fixture.profissional.id, valorCentavos: 50 }],
    idempotencyKey: 'pg-http/' + fixture.order.id };
  const checkout = await request('/contas/checkout/ecossistema', checkoutBody);
  assert.equal(checkout.comissoesCredited, 1);
  const professional = await request('/contas/colaborador/' + fixture.profissional.id);
  assert.equal(professional.totals_cents.partner_quota, '200');
  assert.equal(professional.totals_cents.tip_exempt, '50');
  assert.equal(professional.account.available_balance_cents, '250');
  // Extrato: a consulta de origem roda no PG real e liga cada linha à comanda.
  const hora = (await fixturePool.query("select to_char(hora, 'HH24:MI') as h from public.comandos where id=$1", [fixture.order.id])).rows[0].h;
  const comanda = { comanda_id: fixture.order.id, comanda_data: fixture.order.data, comanda_hora: hora, motivo_codigo: null };
  assert.deepEqual(Object.fromEntries(professional.entries.map(e => [e.source_type, e.origem])), {
    comando_item: { descricao: 'Serviço sintético', ...comanda }, order_tip: { descricao: null, ...comanda }
  });
  const before = await runtimeStore.transaction(tx => tx.ledger.rows(fixture.scope,
    'client_wallet_ledger', { cliente_id: fixture.cliente.id }));
  const replay = await request('/contas/checkout/ecossistema', checkoutBody);
  assert.equal(replay.comissoesCredited, 0);
  const after = await runtimeStore.transaction(tx => tx.ledger.rows(fixture.scope,
    'client_wallet_ledger', { cliente_id: fixture.cliente.id }));
  assert.equal(after.length, before.length);
  // D-146: depois da comanda gravada a carteira não muda; nada é lançado no banco.
  for (const carteira of [{ resgateCarteiraCentavos: 100, valorRecebidoCentavos: 900 }, { valorRecebidoCentavos: 5000 }]) {
    const recusa = await fetch(base + '/contas/checkout/ecossistema', { method: 'POST',
      headers: { authorization: 'Bearer fixture.admin.token', 'content-type': 'application/json' },
      body: JSON.stringify({ ...checkoutBody, resgateCarteiraCentavos: 0, ...carteira, idempotencyKey: randomUUID() }) });
    assert.deepEqual([recusa.status, (await recusa.json()).error.code], [409, 'CARTEIRA_NO_FECHAMENTO']);
  }
  const persisted = await fixturePool.query(`select count(*)::int as n from public.client_wallet_ledger
    where empresa_id=$1 and order_id=$2`, [fixture.empresa.id, fixture.order.id]);
  assert.equal(persisted.rows[0].n, 0);
});

async function exerciseAccount(services, fixture, received, redeemed) {
  const { scope, cliente, profissional, order } = fixture;
  await services.clientAccount.redeemFifo(scope, { cliente_id: cliente.id, amount_cents: redeemed,
    order_id: order.id, idempotency_key: 'redeem/' + order.id });
  await services.professionalAccount.recordOrderTips(scope, { order_id: order.id,
    tips: [{ professional_id: profissional.id, amount_cents: 50, idempotency_key: 'tip/' + order.id }] });
  await services.clientAccount.applyCheckoutBalanceDelta(scope, { cliente_id: cliente.id, order_id: order.id,
    order_total_cents: 1000, received_amount_cents: received, wallet_redeemed_cents: redeemed,
    idempotency_key: 'delta/' + order.id });
  await services.cashbackYield.creditCashbackForPaidOrder(scope, { order_id: order.id, cliente_id: cliente.id,
    items: [{ fullPriceCents: 1000, commissionCents: 200, gatewayFeeCents: 0, supplyCostCents: 0,
      itemScope: 'off_peak_service' }], idempotency_key: 'cashback/' + order.id });
}

async function accountProjection(store, services, fixture) {
  const projected = await store.transaction(tx => repo.getOrder(tx, fixture.empresa.id,
    fixture.order.id, fixture.unidade.id));
  const account = await services.clientAccount.getAccountSummary(fixture.scope, fixture.cliente.id);
  const entries = await store.transaction(tx => tx.ledger.rows(fixture.scope,
    'client_wallet_ledger', { cliente_id: fixture.cliente.id }));
  return { fields: Object.fromEntries(financeFields.map(name => [name, String(projected[name])])),
    available: account.total_available_cents, debt: account.debt_balance_cents, entries: entries.length };
}

for (const [name, received, redeemed, delta, available, debt] of [
  ['pagamento exato', 900, 100, '0', '500', '0'],
  ['crédito excedente', 1050, 100, '150', '650', '0'],
  ['fiado, com o crédito todo usado antes (D-153)', 300, 500, '-200', '100', '200']
]) {
  test('PostgreSQL e memória preservam projeção e replay em ' + name, async () => {
    const fixture = await seedFixture();
    const memory = new MemoryFlowStore({ empresas: [fixture.empresa], unidades: [fixture.unidade],
      clientes: [fixture.cliente], profissionais: [fixture.profissional], comandos: [fixture.order],
      assinaturas: [], client_b2c_subscriptions: [], payment_intents: [] });
    const projections = [];
    for (const store of [runtimeStore, memory]) {
      const services = store === runtimeStore ? app.locals.onda05
        : configurarFluxoFinanceiro({ locals: {} }, { store, clock: () => NOW });
      await creditFixture(services, fixture);
      await store.transaction(tx => repo.savePricingRule(tx, fixture.scope, {
        eligible_scope: 'off_peak_service', cashback_type: 'fixed', cashback_value_cents_or_bps: '100',
        min_margin_floor_bps: 0, expiration_fallback_days: 30
      }));
      await exerciseAccount(services, fixture, received, redeemed);
      const first = await accountProjection(store, services, fixture);
      await exerciseAccount(services, fixture, received, redeemed);
      const replay = await accountProjection(store, services, fixture);
      assert.deepEqual(replay, first, 'Repetição não deve criar lançamento financeiro adicional');
      projections.push(replay);
    }
    assert.deepEqual(projections[0], projections[1]);
    assert.deepEqual(projections[0].fields, { tips_total_cents: '50', received_amount_cents: String(received),
      balance_delta_cents: delta, cashback_generated_cents: '100' });
    assert.equal(projections[0].available, available);
    assert.equal(projections[0].debt, debt);
    const raw = await fixturePool.query(`select tips_total_cents, received_amount_cents,
      balance_delta_cents, cashback_generated_cents from public.comandos where empresa_id=$1 and id=$2`,
    [fixture.empresa.id, fixture.order.id]);
    assert.ok(Object.values(raw.rows[0]).every(value => value === '0'), 'A comanda deve permanecer imutável');
    // Controle negativo real da 009. O antigo UPDATE do repositório seria recusado aqui.
    await assert.rejects(fixturePool.query('update public.comandos set tips_total_cents=1 where id=$1',
      [fixture.order.id]), error => error.code === 'P0001');
  });
}
