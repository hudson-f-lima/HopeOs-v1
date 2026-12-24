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
    await client.query(`insert into public.comandos(id,empresa_id,cliente_id,data,status,total_recebido_centavos)
      values($1,$2,$3,$4,'fechado',1000)`, [order.id, empresa.id, cliente.id, order.data]);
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
  return { empresa, unidade, cliente, profissional, servico, order,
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
    resgateCarteiraCentavos: 100, valorRecebidoCentavos: 900, cashbackOffPeak: false,
    gorjetas: [{ profissionalId: fixture.profissional.id, valorCentavos: 50 }],
    idempotencyKey: 'pg-http/' + fixture.order.id };
  const checkout = await request('/contas/checkout/ecossistema', checkoutBody);
  assert.equal(checkout.comissoesCredited, 1);
  const professional = await request('/contas/colaborador/' + fixture.profissional.id);
  assert.equal(professional.totals_cents.partner_quota, '200');
  assert.equal(professional.totals_cents.tip_exempt, '50');
  assert.equal(professional.account.available_balance_cents, '250');
  const before = await runtimeStore.transaction(tx => tx.ledger.rows(fixture.scope,
    'client_wallet_ledger', { cliente_id: fixture.cliente.id }));
  const replay = await request('/contas/checkout/ecossistema', checkoutBody);
  assert.equal(replay.comissoesCredited, 0);
  const after = await runtimeStore.transaction(tx => tx.ledger.rows(fixture.scope,
    'client_wallet_ledger', { cliente_id: fixture.cliente.id }));
  assert.equal(after.length, before.length);
  const persisted = await fixturePool.query(`select amount_cents::text from public.client_wallet_ledger
    where empresa_id=$1 and order_id=$2 and tx_type='debit'`, [fixture.empresa.id, fixture.order.id]);
  assert.deepEqual(persisted.rows, [{ amount_cents: '-100' }]);
});

async function exerciseAccount(services, fixture, received) {
  const { scope, cliente, profissional, order } = fixture;
  await services.clientAccount.redeemFifo(scope, { cliente_id: cliente.id, amount_cents: 100,
    order_id: order.id, idempotency_key: 'redeem/' + order.id });
  await services.professionalAccount.recordOrderTips(scope, { order_id: order.id,
    tips: [{ professional_id: profissional.id, amount_cents: 50, idempotency_key: 'tip/' + order.id }] });
  await services.clientAccount.applyCheckoutBalanceDelta(scope, { cliente_id: cliente.id, order_id: order.id,
    order_total_cents: 1000, received_amount_cents: received, wallet_redeemed_cents: 100,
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

for (const [name, received, delta, available, debt] of [
  ['pagamento exato', 900, '0', '500', '0'],
  ['crédito excedente', 1050, '150', '650', '0'],
  ['fiado', 700, '-200', '500', '200']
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
      await exerciseAccount(services, fixture, received);
      const first = await accountProjection(store, services, fixture);
      await exerciseAccount(services, fixture, received);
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

test('P1.6 PG17: mesma comanda HTTP, ledger automático e estorno (Auth e transporte auxiliar sintéticos)', async t => {
  const fixture = await seedFixture();
  const { empresa, unidade, cliente, profissional, servico } = fixture;
  const actor = randomUUID();
  const agendaId = randomUUID();
  const otherEmpresa = randomUUID();
  const { rows: [{ dia }] } = await fixturePool.query('select current_date::text as dia');
  // A RPC de estorno usa a data do próprio banco, não o relógio fixo do teste de carteira.
  clock.definirRelogio(() => new Date(dia + 'T12:00:00-03:00'));
  t.after(() => clock.definirRelogio(() => new Date(NOW)));
  await fixturePool.query('insert into public.empresas(id,nome) values($1,$2)', [otherEmpresa, 'Tenant sem acesso']);
  await fixturePool.query('insert into public.app_users(id,email,nome) values($1,$2,$3)', [actor, actor + '@example.invalid', 'Gestor sintético']);
  await fixturePool.query("insert into public.empresa_memberships(empresa_id,user_id,role) values($1,$2,'admin')", [empresa.id, actor]);
  await fixturePool.query('update public.servicos set comissao_pct=50 where id=$1 and empresa_id=$2', [servico.id, empresa.id]);
  await fixturePool.query('insert into public.profissional_servicos(empresa_id,profissional_id,servico_id) values($1,$2,$3)', [empresa.id, profissional.id, servico.id]);
  await fixturePool.query("insert into public.formas_pagamento(empresa_id,code,label,taxa_pct,taxa_fixa_centavos,dias_recebimento,ativo) values($1,'pix','Pix',0,0,0,true)", [empresa.id]);
  await fixturePool.query(`insert into public.agendamentos(id,empresa_id,unidade_id,cliente_id,profissional_id,servico_id,data,horario,duracao_min,status,valor_centavos)
    values($1,$2,$3,$4,$5,$6,$7,'10:00',30,'agendado',1000)`, [agendaId, empresa.id, unidade.id, cliente.id, profissional.id, servico.id, dia]);
  setIdentityStore(createMemoryIdentityStore({
    app_users: [{ id: actor, ativo: true }], empresas: [empresa], unidades: [unidade],
    empresa_memberships: [{ id: randomUUID(), empresa_id: empresa.id, user_id: actor, role: 'admin', status: 'ativo' }]
  }));
  setAuthProvider({ async getUser() { return { id: actor }; } });

  // O boot já usa PG17 para as RPCs financeiras. Sem PostgREST no runner, só as
  // leituras auxiliares e o transporte de status/evento são adaptados nesta fixture.
  // Deliberadamente restrito a tabelas/filtros conhecidos e a um tenant sintético.
  const tables = new Set(['servicos','produtos','profissionais','profissional_servicos','formas_pagamento','cargos','servico_categorias',
    'clientes','unidades','agendamentos','comandos','comando_itens','comando_gorjetas','comissao_pagamentos',
    'comanda_estornos','comanda_estorno_itens','comanda_estorno_gorjetas','assinatura_planos','assinaturas',
    'assinatura_cobrancas','assinatura_usos','assinatura_usos_estornos']);
  const keys = new Set(['empresa_id','id','idempotency_key','comando_id','profissional_id']);
  t.mock.method(SupabaseRepository.prototype, 'list', async function (table, filters = {}, options = {}) {
    assert.equal(this.empresaId, empresa.id, 'tenant fixture');
    assert.ok(tables.has(table), 'tabela auxiliar fora do escopo: ' + table);
    assert.ok(Object.keys(options).every(k => ['ids','campos','ordem'].includes(k)), 'opção auxiliar não implementada');
    const values = [empresa.id];
    const clauses = ['empresa_id=$1'];
    for (const [k,v] of Object.entries(filters)) {
      assert.ok(keys.has(k), 'filtro auxiliar não implementado: ' + k);
      if (k === 'empresa_id') { assert.equal(v, empresa.id); continue; }
      if (v === null || v === undefined) continue;
      values.push(v); clauses.push(k + '=$' + values.length);
    }
    if (options.ids) { values.push(options.ids); clauses.push('id=any($' + values.length + '::uuid[])'); }
    const { rows } = await fixturePool.query('select to_jsonb(x) as data from public.' + table + ' x where ' + clauses.join(' and '), values);
    return rows.map(r => r.data);
  });
  t.mock.method(SupabaseRepository.prototype, 'temComandaDoAgendamento', async function (id) {
    assert.equal(this.empresaId, empresa.id);
    return (await fixturePool.query('select 1 from public.checkout_agendamentos_046 where empresa_id=$1 and agendamento_id=$2', [empresa.id,id])).rowCount > 0;
  });
  t.mock.method(SupabaseRepository.prototype, 'atualizarStatusAgendamentoSe', async function (id, de, patch, atendimento) {
    assert.equal(this.empresaId, empresa.id);
    assert.equal(patch.status, 'concluido');
    const { rows } = await fixturePool.query(`update public.agendamentos set status=$3,updated_at=$4,updated_by=$5
      where empresa_id=$1 and id=$2 and status=any($6::text[]) and cliente_id is not distinct from $7::uuid and profissional_id=$8
      returning to_jsonb(agendamentos) as data`, [empresa.id,id,patch.status,patch.updated_at,patch.updated_by,de,atendimento.cliente_id,atendimento.profissional_id]);
    return rows[0]?.data ?? null;
  });
  t.mock.method(SupabaseRepository.prototype, 'registrarEventoAgenda', async function ({ agendamentoId, tipo, payload }) {
    assert.equal(this.empresaId, empresa.id);
    const { rows } = await fixturePool.query(`insert into public.agendamento_eventos(empresa_id,agendamento_id,tipo,payload)
      values($1,$2,$3,$4::jsonb) returning id`, [empresa.id,agendamentoId,tipo,JSON.stringify(payload)]);
    return rows[0];
  });

  async function http(path, body, tenant = empresa.id) {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer h.postgres-fixture.s', 'x-empresa-id': tenant,
        'x-unidade-id': unidade.id, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: response.status, json: await response.json() };
  }
  const pedido = { clienteId: cliente.id, agendamentoId: agendaId, idempotencyKey: 'p16-pg/' + agendaId,
    itens: [{ tipo: 'servico', servicoId: servico.id, profissionalId: profissional.id }],
    payments: [{ formaCode: 'pix', valorCentavos: 1100 }], gorjetaCentavos: 100 };
  const close = await http('/checkout/close', pedido);
  assert.equal(close.status, 201, JSON.stringify(close.json.error));
  const id = close.json.data.saved.comandoId;
  assert.equal(close.json.data.vinculoAgenda?.aplicado, true);
  const sql = async (statement, params = [empresa.id,id]) => (await fixturePool.query(statement, params)).rows;
  assert.deepEqual(await sql('select cliente_id from public.comandos where empresa_id=$1 and id=$2'), [{ cliente_id: cliente.id }]);
  assert.deepEqual(await sql('select agendamento_id,unidade_id from public.checkout_agendamentos_046 where empresa_id=$1 and comando_id=$2'), [{ agendamento_id: agendaId, unidade_id: unidade.id }]);
  assert.deepEqual(await sql('select status from public.agendamentos where empresa_id=$1 and id=$2', [empresa.id,agendaId]), [{ status: 'concluido' }]);
  const ledger = () => sql('select id,source_type,source_id,net_cents::text,tax_classification from public.professional_wallet_ledger where empresa_id=$1 and unidade_id=$2 and professional_id=$3 order by id', [empresa.id,unidade.id,profissional.id]);
  const caixa = () => sql('select id,valor_centavos::text from public.caixa_movimentos where empresa_id=$1 and comando_id=$2 order by id');
  const original = () => sql('select to_jsonb(x) as item from public.comando_itens x where empresa_id=$1 and comando_id=$2 order by id');
  const soma = (rows,key) => rows.reduce((n,r) => n + BigInt(r[key]), 0n);
  const before = { ledger: await ledger(), caixa: await caixa(), itens: await original() };
  assert.equal(before.itens.length, 1);
  assert.ok(before.ledger.some(l => l.source_type === 'comando_item' && l.source_id === before.itens[0].item.id && l.net_cents === '500'));
  assert.equal(soma(before.ledger,'net_cents'), 600n, 'M16 automático, antes de qualquer ecossistema');
  assert.ok(before.caixa.some(m => BigInt(m.valor_centavos) > 0n));
  const replay = await http('/checkout/close', pedido);
  assert.equal(replay.status, 201, JSON.stringify(replay.json.error));
  assert.equal(replay.json.data.saved.comandoId, id);
  const conflito = await http('/checkout/close', { ...pedido, agendamentoId: randomUUID() });
  assert.equal(conflito.status,409); assert.equal(conflito.json.error.code,'IDEMPOTENCY_MISMATCH');
  const denied = await http('/checkout/close', pedido, otherEmpresa);
  assert.ok([403,404].includes(denied.status), 'tenant sem vínculo deve ser recusado');
  assert.deepEqual({ ledger: await ledger(), caixa: await caixa(), itens: await original() }, before);
  const estornoBody = { tipo:'total', idempotencyKey:'p16-estorno/' + agendaId, motivoCodigo:'erro_lancamento', motivo:'Fixture PG17' };
  const est = await http('/comandas/' + id + '/estorno', estornoBody);
  assert.equal(est.status,201,JSON.stringify(est.json.error));
  const reversed = { ledger: await ledger(), caixa: await caixa(), itens: await original() };
  assert.deepEqual(reversed.itens,before.itens,'histórico original imutável');
  assert.ok(reversed.caixa.some(m => BigInt(m.valor_centavos) < 0n));
  assert.equal(soma(reversed.caixa,'valor_centavos'),0n);
  assert.ok(reversed.ledger.some(l => BigInt(l.net_cents) < 0n));
  assert.equal(soma(reversed.ledger,'net_cents'),0n);
  for (const row of before.ledger) assert.ok(reversed.ledger.some(r => r.id === row.id && r.net_cents === row.net_cents));
  const again = await http('/comandas/' + id + '/estorno', estornoBody);
  assert.equal(again.status,200,JSON.stringify(again.json.error));
  assert.equal(again.json.data.estornoId,est.json.data.estornoId);
  assert.deepEqual({ ledger: await ledger(), caixa: await caixa(), itens: await original() }, reversed);
  const gains = await http('/relatorios/meus-ganhos?mes=' + dia.slice(0,7) + '&profissionalId=' + profissional.id);
  assert.equal(gains.status,200,JSON.stringify(gains.json.error));
  const lines = gains.json.data.extrato.linhas.filter(l => l.comandaId === id);
  assert.ok(lines.some(l => l.lancamento === 'venda' && l.valorCentavos > 0));
  assert.ok(lines.some(l => l.lancamento === 'estorno' && l.valorCentavos < 0));
  assert.equal(lines.reduce((n,l) => n + l.valorCentavos,0),0);
  const fiscal = await http('/relatorios/servicos-prestados?mes=' + dia.slice(0,7));
  assert.equal(fiscal.status,200,JSON.stringify(fiscal.json.error));
  assert.deepEqual(fiscal.json.data.linhas.filter(l => l.comandaId === id).map(l => [l.lancamento,l.valorCentavos]).sort(), [['estorno',-1000],['venda',1000]]);
});
