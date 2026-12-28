// PR 6 — leituras de "Pagar a equipe" e replay do fechamento em PostgreSQL 17 real.
// Banco descartável com shim + migrations 001–045, como o gate onda05. Executar pelo runner
// scripts/run-onda05-postgres-gate.mjs (KORTEX_TEST_DB_DISPOSABLE=1, KORTEX_TEST_DATABASE_URL loopback).
// Fixtures sintéticas e append-only: UUIDs novos a cada execução, sem limpeza e sem desligar gatilhos.
process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = 'pr6-postgres-fixture';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { opcoesPoolPostgres } = require('../src/db/postgresPool');
const { PostgresFlowStore } = require('../src/repositories/FlowStore');
const { LedgerService } = require('../src/flow/LedgerService');
const { ProfessionalAccountService } = require('../src/flow/ProfessionalAccountService');
const repo = require('../src/repositories/Onda05Repository');
const { provasFinanceiras } = require('./fixtures/fase-b-m16');

const INICIO = '2026-07-05';
const FIM = '2026-07-11';
let pool;
let store;
let contas;
let fx;

async function seed() {
  const id = () => randomUUID();
  const f = {
    empA: id(), empB: id(), unA1: id(), unA2: id(), unB1: id(),
    profA: id(), profA2: id(), profB: id(), userA: id(), userB: id(),
    lotes: {}
  };
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('insert into public.empresas(id,nome) values($1,$2),($3,$4)', [f.empA, 'Empresa A sintética', f.empB, 'Empresa B sintética']);
    await c.query('insert into public.unidades(id,empresa_id,nome) values($1,$2,$3),($4,$2,$5),($6,$7,$8)',
      [f.unA1, f.empA, 'A1', f.unA2, 'A2', f.unB1, f.empB, 'B1']);
    await c.query('insert into public.profissionais(id,empresa_id,nome) values($1,$2,$3),($4,$2,$5),($6,$7,$8)',
      [f.profA, f.empA, 'Prof A', f.profA2, 'Prof A2', f.profB, f.empB, 'Prof B']);
    await c.query('insert into public.app_users(id,nome) values($1,$2),($3,$4)', [f.userA, 'Gestor A', f.userB, 'Gestor B']);
    await c.query(`insert into public.empresa_memberships(empresa_id,user_id,role) values($1,$2,'admin'),($3,$4,'admin')`,
      [f.empA, f.userA, f.empB, f.userB]);

    const caixa = async (empresa, unidade, data, valor) => (await c.query(
      `insert into public.cash_flow_ledger(empresa_id,unidade_id,settlement_date,direction,gross_cents,mdr_fee_cents,net_cents,status,idempotency_key)
       values($1,$2,$3,'outflow',$4,0,$4,'settled',$5) returning id`, [empresa, unidade, data, valor, 'pr6-pg/' + randomUUID()])).rows[0].id;
    const lote = async (nome, { loteId = id(), empresa, unidade, prof, ini, fim, status, liquido, pagoEm = null, user = null, criadoEm }) => {
      const pago = ['paid', 'reversed'].includes(status);
      const cash = pago ? await caixa(empresa, unidade, ini, liquido) : null;
      const { rows } = await c.query(
        `insert into public.professional_settlement_batches
          (id,empresa_id,unidade_id,professional_id,period_start,period_end,pure_commission_cents,net_payout_cents,
           status,idempotency_key,created_at,paid_at,paid_by_user_id,cash_flow_entry_id)
         values($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10,$11,$12,$13) returning id`,
        [loteId, empresa, unidade, prof, ini, fim, liquido, status, 'pr6-pg/' + id(), criadoEm, pago ? pagoEm : null, pago ? user : null, cash]);
      f.lotes[nome] = rows[0].id;
    };
    const A1 = { empresa: f.empA, unidade: f.unA1 };
    const [estornoMenor, rascunho, estornoMaior] = [id(), id(), id()].sort();
    const empate = '2026-07-12T10:00:00Z';
    await lote('estornoMenor', { ...A1, loteId: estornoMenor, prof: f.profA, ini: INICIO, fim: FIM, status: 'reversed', liquido: 3500,
      pagoEm: '2026-07-12T12:00:00Z', user: f.userA, criadoEm: empate });
    await lote('rascunhoPeriodo', { ...A1, loteId: rascunho, prof: f.profA, ini: INICIO, fim: FIM, status: 'draft', liquido: 5000, criadoEm: empate });
    await lote('estornoMaior', { ...A1, loteId: estornoMaior, prof: f.profA, ini: INICIO, fim: FIM, status: 'reversed', liquido: 3000,
      pagoEm: '2026-07-12T11:00:00Z', user: f.userA, criadoEm: empate });
    await lote('aprovadoPeriodo', { ...A1, prof: f.profA2, ini: INICIO, fim: FIM, status: 'approved', liquido: 2500, criadoEm: '2026-07-12T09:00:00Z' });
    await lote('pagoAntigo', { ...A1, prof: f.profA, ini: '2026-06-28', fim: '2026-07-04', status: 'paid', liquido: 4000,
      pagoEm: '2026-07-13T12:00:00Z', user: f.userA, criadoEm: '2026-07-05T08:00:00Z' });
    await lote('estornado', { ...A1, prof: f.profA, ini: '2026-06-21', fim: '2026-06-27', status: 'reversed', liquido: 3000,
      pagoEm: '2026-06-29T12:00:00Z', user: f.userA, criadoEm: '2026-06-28T08:00:00Z' });
    // Unidade A1, fora do período e sem pagamento: não aparece.
    await lote('rascunhoOutroPeriodo', { ...A1, prof: f.profA, ini: '2026-06-14', fim: '2026-06-20', status: 'draft', liquido: 1000, criadoEm: '2026-06-21T08:00:00Z' });
    // Outra unidade da mesma empresa e outra empresa: nunca aparecem no escopo A1.
    await lote('pagoA2', { empresa: f.empA, unidade: f.unA2, prof: f.profA, ini: INICIO, fim: FIM, status: 'paid', liquido: 7000,
      pagoEm: '2026-07-14T12:00:00Z', user: f.userA, criadoEm: '2026-07-12T08:00:00Z' });
    await lote('pagoB1', { empresa: f.empB, unidade: f.unB1, prof: f.profB, ini: INICIO, fim: FIM, status: 'paid', liquido: 9000,
      pagoEm: '2026-07-14T13:00:00Z', user: f.userB, criadoEm: '2026-07-12T08:00:00Z' });

    await c.query(`with caixa as (
      insert into public.cash_flow_ledger
        (empresa_id,unidade_id,settlement_date,direction,gross_cents,mdr_fee_cents,net_cents,status,idempotency_key)
      select $1,$2,date '2025-01-01'+n,'outflow',100,0,100,'settled',$5 || '/caixa/' || n
      from generate_series(1,197) n returning id,settlement_date
    )
    insert into public.professional_settlement_batches
      (empresa_id,unidade_id,professional_id,period_start,period_end,pure_commission_cents,net_payout_cents,
       status,idempotency_key,created_at,paid_at,paid_by_user_id,cash_flow_entry_id)
    select $1,$2,$3,settlement_date,settlement_date,100,100,'paid',$5 || '/lote/' || id,
      '2026-07-15T10:00:00Z','2026-07-15T11:00:00Z',$4,id from caixa`,
    [f.empA, f.unA1, f.profA, f.userA, 'pr6-pg/' + id()]);
    await c.query(`insert into public.professional_wallet_ledger
      (empresa_id,unidade_id,professional_id,source_type,source_id,gross_cents,gateway_fee_cents,
       supply_cost_cents,net_cents,balance_after_cents,status,tax_classification,idempotency_key,created_at)
      select $1,$2,prof,'comando_item',gen_random_uuid()::text,10000,0,0,10000,10000,'posted','partner_quota',
        'pr6-pg/' || gen_random_uuid(),'2026-07-06T12:00:00Z'
      from unnest(array[$3,$4]::uuid[]) prof`, [f.empA, f.unA1, f.profA, f.profA2]);
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally { c.release(); }
  return f;
}

const lerPeriodo = (scope, inicio = INICIO, fim = FIM) =>
  store.readOnly(tx => repo.listUnitPeriodBatchesReadOnly(tx, scope, inicio, fim));
const lerHistorico = (scope, limite) => store.readOnly(tx => repo.listUnitSettlementHistoryReadOnly(tx, scope, limite));
const ids = rows => rows.map(row => row.id);

before(async () => {
  const { assertPostgres17, postgresIntegrationEnv } = await import('../../scripts/run-onda05-postgres-gate.mjs');
  const localEnv = postgresIntegrationEnv(process.env);
  pool = new Pool(opcoesPoolPostgres(localEnv.DATABASE_URL));
  await assertPostgres17(pool);
  store = new PostgresFlowStore(pool);
  contas = new ProfessionalAccountService({ store, ledger: new LedgerService(store), clock: () => Date.parse('2026-08-23T12:00:00Z') });
  fx = await seed();
});

after(async () => { await pool?.end(); });

test('PR6-PG-01: lote do período exato inclui estornos e desempata criação pelo id decrescente', async () => {
  const scope = { empresa_id: fx.empA, unidade_id: fx.unA1 };
  const rows = await lerPeriodo(scope);
  const { estornoMaior, rascunhoPeriodo, estornoMenor, aprovadoPeriodo } = fx.lotes;
  assert.deepEqual(ids(rows), [estornoMaior, rascunhoPeriodo, estornoMenor, aprovadoPeriodo]);
  assert.deepEqual(rows.map(r => r.status), ['reversed', 'draft', 'reversed', 'approved']);
  assert.deepEqual(rows.map(r => r.net_payout_cents), ['3000', '5000', '3500', '2500']);
  for (const row of rows) {
    assert.equal(row.empresa_id, fx.empA);
    assert.equal(row.unidade_id, fx.unA1);
    assert.equal(row.period_start, INICIO);
    assert.equal(row.period_end, FIM);
  }
  const legado = await store.readOnly(tx => repo.listSettlementBatches(tx, scope, fx.profA));
  assert.deepEqual(ids(legado.slice(197, 200)), [estornoMaior, rascunhoPeriodo, estornoMenor]);
  assert.deepEqual(legado.slice(197, 200).map(r => [r.period_start, r.period_end]), Array(3).fill([INICIO, FIM]));
  assert.deepEqual(await lerPeriodo(scope, '2026-07-06', FIM), []);
});

test('PR6-PG-02: isolamento por unidade e por empresa', async () => {
  for (const ler of [lerPeriodo, lerHistorico]) {
    assert.deepEqual(ids(await ler({ empresa_id: fx.empA, unidade_id: fx.unA2 })), [fx.lotes.pagoA2]);
    assert.deepEqual(ids(await ler({ empresa_id: fx.empB, unidade_id: fx.unB1 })), [fx.lotes.pagoB1]);
    assert.deepEqual(await ler({ empresa_id: fx.empB, unidade_id: fx.unA1 }), []);
    assert.deepEqual(await ler({ empresa_id: fx.empA, unidade_id: fx.unB1 }), []);
  }
});

test('PR6-PG-03: limite respeitado e leitura roda em transação READ ONLY sem FOR UPDATE', async () => {
  const scope = { empresa_id: fx.empA, unidade_id: fx.unA1 };
  const historico = await lerHistorico(scope);
  assert.equal(historico.length, 200);
  assert.ok(historico.every(row => ['paid', 'reversed'].includes(row.status)));
  const primeiros = ids(historico.slice(0, 197));
  assert.deepEqual(primeiros, [...primeiros].sort().reverse());
  assert.deepEqual(ids(await lerHistorico(scope, 2)), primeiros.slice(0, 2));
  assert.deepEqual(ids(historico.slice(197)), [fx.lotes.estornoMaior, fx.lotes.estornoMenor, fx.lotes.pagoAntigo]);
  assert.equal(historico.at(-1).net_payout_cents, '4000');
  assert.deepEqual(ids((await lerHistorico(scope, 201)).slice(200)), [fx.lotes.estornado]);
  await assert.rejects(store.readOnly(tx => tx.client.query(
    "update public.professional_settlement_batches set nfse_reference='x' where id=$1", [fx.lotes.rascunhoPeriodo])),
  e => e.code === '25006');
});

test('PR6-14: histórico no limite preserva lotes elegíveis e contadores no plano real', async () => {
  const scope = { empresa_id: fx.empA, unidade_id: fx.unA1 };
  const plano = await contas.getPaymentPlan(scope, { period_start: INICIO, period_end: FIM });
  const porProfissional = new Map(plano.linhas.map(linha => [linha.profissional_id, linha]));
  assert.equal(porProfissional.get(fx.profA)?.lote?.id, fx.lotes.rascunhoPeriodo);
  assert.equal(porProfissional.get(fx.profA)?.estornados_no_periodo, 2);
  assert.equal(porProfissional.get(fx.profA2)?.lote?.id, fx.lotes.aprovadoPeriodo);
  assert.deepEqual(plano.lote, { total_centavos: '7500', quantidade: 2, bloqueios: [] });
  assert.deepEqual(plano.historico.map(row => row.lote_id), ids(await lerHistorico(scope, 20)));
});

test('PR6-15: fechamento repete datas civis e consome uma única parcela no PostgreSQL', async () => {
  const scope = { empresa_id: fx.empA, unidade_id: fx.unA2 };
  const pedido = {
    professional_id: fx.profA, period_start: '2026-07-12', period_end: '2026-07-18', idempotency_key: randomUUID()
  };
  await store.transaction(async tx => {
    await tx.client.query(`insert into public.professional_wallet_ledger
      (empresa_id,unidade_id,professional_id,source_type,source_id,gross_cents,gateway_fee_cents,
       supply_cost_cents,net_cents,balance_after_cents,status,tax_classification,idempotency_key,created_at)
      values ($1,$2,$3,'comando_item',$4,1200,0,0,1200,1200,'posted','partner_quota',$4,'2026-07-13T15:00:00Z'),
             ($1,$2,$3,'comando_item',$5,1200,0,0,1200,2400,'posted','partner_quota',$5,'2026-07-20T15:00:00Z')`,
    [scope.empresa_id, scope.unidade_id, fx.profA, randomUUID(), randomUUID()]);
    await repo.getOrCreateProfessionalAccountForUpdate(tx, scope, fx.profA, { available_balance_cents: '2400' });
  });
  const { advance: vale } = await contas.requestAdvance(scope, {
    professional_id: fx.profA, total_amount_cents: '1200', installments_total: 2, idempotency_key: randomUUID()
  });
  const primeiro = await contas.generateSettlementBatch(scope, pedido);
  assert.equal(primeiro.idempotent, false);
  assert.equal(primeiro.batch.period_start, pedido.period_start);
  assert.equal(primeiro.batch.period_end, pedido.period_end);
  assert.equal(primeiro.batch.advances_offset_cents, '600');

  const repetido = await contas.generateSettlementBatch(scope, pedido);
  assert.equal(repetido.idempotent, true);
  assert.deepEqual(repetido.batch, primeiro.batch);
  await assert.rejects(contas.generateSettlementBatch(scope, { ...pedido, period_start: '2026-07-13' }),
    { code: 'IDEMPOTENCY_CONFLICT', statusCode: 409 });
  await assert.rejects(contas.generateSettlementBatch(scope, {
    ...pedido, period_start: '2026-07-13', idempotency_key: randomUUID()
  }), { code: 'SETTLEMENT_PERIOD_OVERLAP', statusCode: 409 });

  const rows = await lerPeriodo(scope, pedido.period_start, pedido.period_end);
  assert.deepEqual(ids(rows), [primeiro.batch.id]);
  const [persistido] = await store.readOnly(tx => repo.listAdvances(tx, scope, fx.profA));
  assert.equal(persistido.id, vale.id);
  assert.equal(persistido.installments_paid, 1);
  assert.equal(persistido.remaining_amount_cents, '600');
  assert.equal(persistido.status, 'open');
});

test('PR6-16: replay de pagamento recupera o plano completo pelo ledger PostgreSQL', async () => {
  const scope = { empresa_id: fx.empA, unidade_id: fx.unA1 };
  const esperado = [
    { professional_id: fx.profA, batch_id: fx.lotes.rascunhoPeriodo, amount_cents: '5000' },
    { professional_id: fx.profA2, batch_id: fx.lotes.aprovadoPeriodo, amount_cents: '2500' }
  ];
  const prefixo = randomUUID();
  const pedido = {
    period_start: INICIO, period_end: FIM, expected_batches: esperado, expected_total_cents: '7500',
    idempotency_key: `${prefixo}/equipe`, actor_user_id: fx.userA
  };
  const primeiro = await contas.payBatches(scope, pedido);
  assert.equal(primeiro.idempotent, false);
  assert.equal(primeiro.paid.length, 2);
  const repetido = await contas.payBatches(scope, pedido);
  assert.equal(repetido.idempotent, true);
  assert.deepEqual(repetido.paid, primeiro.paid);
  assert.deepEqual(await store.readOnly(tx => repo.listUnitPayoutsForKey(tx, scope, prefixo)), []);
  await assert.rejects(contas.payBatches(scope, {
    ...pedido, professional_id: fx.profA, expected_batches: [esperado[0]], expected_total_cents: '5000'
  }), { code: 'IDEMPOTENCY_CONFLICT', statusCode: 409 });

  await contas.reverseBatchPayment(scope, {
    batch_id: fx.lotes.rascunhoPeriodo, reason: 'Estorno da fixture', idempotency_key: randomUUID(), actor_user_id: fx.userA
  });
  const aposEstorno = await contas.payBatches(scope, pedido);
  assert.equal(aposEstorno.idempotent, true);
  assert.deepEqual(aposEstorno.paid, primeiro.paid.map(pago => ({
    ...pago, status: pago.batch_id === fx.lotes.rascunhoPeriodo ? 'reversed' : 'paid'
  })));
  const pagamentos = await store.readOnly(tx => repo.listUnitPayoutsForKey(tx, scope, pedido.idempotency_key));
  assert.deepEqual(ids(pagamentos), primeiro.paid.map(pago => pago.payout_ledger_id));
});

const retratoEscopoN2 = async empresas => {
  const ler = tabela => pool.query(`select * from public.${tabela} where empresa_id = any($1::uuid[]) order by id`, [empresas]).then(r => r.rows);
  const [ledger, lotes, contasCarteira, vales, caixa] = await Promise.all([
    ler('professional_wallet_ledger'),
    ler('professional_settlement_batches'),
    ler('professional_wallet_accounts'),
    ler('professional_advances'),
    ler('cash_flow_ledger')
  ]);
  return { ledger, lotes, contasCarteira, vales, caixa };
};

test('N2-PG-01: prévia semanal somente leitura no PostgreSQL 17 real (composição, assinatura, cruzamento de mês, isolamento e zero escrita)', async () => {
  const id = () => randomUUID();
  const empA = id(); const empB = id();
  const unA1 = id(); const unA2 = id(); const unB1 = id();
  const ana = id(); const bruno = id(); const carlaA2 = id(); const diegoB1 = id();
  const inicio = '2026-10-26'; const fim = '2026-11-01';

  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('insert into public.empresas(id,nome) values($1,$2),($3,$4)', [empA, 'N2 Empresa A', empB, 'N2 Empresa B']);
    await c.query('insert into public.unidades(id,empresa_id,nome) values($1,$2,$3),($4,$2,$5),($6,$7,$8)',
      [unA1, empA, 'N2 A1', unA2, 'N2 A2', unB1, empB, 'N2 B1']);
    await c.query('insert into public.profissionais(id,empresa_id,nome) values($1,$2,$3),($4,$2,$5),($6,$2,$7),($8,$9,$10)',
      [ana, empA, 'Ana N2', bruno, 'Bruno N2', carlaA2, 'Carla A2', diegoB1, empB, 'Diego B1']);

    const lancar = (empresa, unidade, prof, sourceType, taxClass, net, criadoEm) => c.query(
      `insert into public.professional_wallet_ledger
        (empresa_id,unidade_id,professional_id,source_type,source_id,gross_cents,gateway_fee_cents,
         supply_cost_cents,net_cents,balance_after_cents,status,tax_classification,idempotency_key,created_at)
       values ($1,$2,$3,$4,$5,$6,0,0,$6,$6,'posted',$7,$8,$9)`,
      [empresa, unidade, prof, sourceType, id(), net, taxClass, 'n2-pg/' + id(), criadoEm]);

    // Ana (A1): abertura anterior 2000 + semana cruzando mês (5000 comissão + 500 gorjeta - 1000 vale = 4500; saldo = 6500).
    await lancar(empA, unA1, ana, 'opening_balance', 'opening_balance', 2000, '2026-10-20T15:00:00Z');
    await lancar(empA, unA1, ana, 'comando_item', 'partner_quota', 5000, '2026-10-28T15:00:00Z');
    await lancar(empA, unA1, ana, 'order_tip', 'tip_exempt', 500, '2026-10-31T15:00:00Z');
    await lancar(empA, unA1, ana, 'professional_advance', 'advance_offset', -1000, '2026-11-01T15:00:00Z');
    // Bruno (A1): assinatura já registrada no ledger conta uma única vez (sem estimar fora de plano).
    await lancar(empA, unA1, bruno, 'subscription_cycle', 'partner_quota', 3000, '2026-10-29T16:00:00Z');
    // Outra unidade da mesma empresa (A2) e outra empresa (B1): estritamente isoladas.
    await lancar(empA, unA2, carlaA2, 'comando_item', 'partner_quota', 7700, '2026-10-28T15:00:00Z');
    await lancar(empB, unB1, diegoB1, 'comando_item', 'partner_quota', 9900, '2026-10-28T15:00:00Z');
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally { c.release(); }

  const antes = await retratoEscopoN2([empA, empB]);

  const planoA1 = await contas.getPaymentPlan({ empresa_id: empA, unidade_id: unA1 }, { period_start: inicio, period_end: fim });
  const planoA1Repetido = await contas.getPaymentPlan({ empresa_id: empA, unidade_id: unA1 }, { period_start: inicio, period_end: fim });
  assert.deepEqual(planoA1Repetido, planoA1);
  assert.deepEqual(await retratoEscopoN2([empA, empB]), antes);
  assert.equal(antes.lotes.length, 0);

  assert.equal(planoA1.previa_periodo.disponivel, true);
  assert.equal(planoA1.previa_periodo.somente_leitura, true);
  assert.equal(planoA1.previa_periodo.assinatura_estimada, false);
  assert.equal(planoA1.previa_periodo.base_data, 'created_at');
  assert.equal(planoA1.previa_periodo.total_movimento_periodo_centavos, '7500');
  assert.equal(planoA1.previa_periodo.total_saldo_atual_centavos, '9500');
  assert.deepEqual(planoA1.lote, { total_centavos: '0', quantidade: 0, bloqueios: [] });

  const porProfA1 = new Map(planoA1.linhas.map(l => [l.profissional_id, l]));
  const linhaAna = porProfA1.get(ana);
  assert.equal(linhaAna?.situacao, 'SEM_LOTE');
  assert.equal(linhaAna?.lote, null);
  assert.equal(linhaAna?.saldo_centavos, '6500');
  assert.equal(linhaAna?.previa_periodo?.movimento_periodo_centavos, '4500');
  assert.equal(linhaAna?.previa_periodo?.comissao_centavos, '5000');
  assert.equal(linhaAna?.previa_periodo?.gorjetas_centavos, '500');
  assert.equal(linhaAna?.previa_periodo?.vales_centavos, '-1000');

  const linhaBruno = porProfA1.get(bruno);
  assert.equal(linhaBruno?.situacao, 'SEM_LOTE');
  assert.equal(linhaBruno?.saldo_centavos, '3000');
  assert.equal(linhaBruno?.previa_periodo?.movimento_periodo_centavos, '3000');
  assert.equal(linhaBruno?.previa_periodo?.assinatura_registrada_centavos, '3000');
  assert.equal(porProfA1.get(carlaA2)?.saldo_centavos, '0');
  assert.equal(porProfA1.get(carlaA2)?.previa_periodo?.movimento_periodo_centavos, '0');

  // Isolamento unidade A2 e empresa B1.
  const planoA2 = await contas.getPaymentPlan({ empresa_id: empA, unidade_id: unA2 }, { period_start: inicio, period_end: fim });
  assert.equal(planoA2.previa_periodo.total_movimento_periodo_centavos, '7700');
  assert.equal(planoA2.previa_periodo.total_saldo_atual_centavos, '7700');
  const planoB1 = await contas.getPaymentPlan({ empresa_id: empB, unidade_id: unB1 }, { period_start: inicio, period_end: fim });
  assert.deepEqual(planoB1.linhas.map(l => l.profissional_id), [diegoB1]);
  assert.equal(planoB1.previa_periodo.total_movimento_periodo_centavos, '9900');
  assert.equal(planoB1.previa_periodo.total_saldo_atual_centavos, '9900');
  assert.deepEqual(await retratoEscopoN2([empA, empB]), antes);
});

test('N2-PG-02: controle negativo no PostgreSQL 17 real — movimento de profissional inativo fora do plano marca prévia indisponível sem inventar zero', async () => {
  const id = () => randomUUID();
  const empNeg = id(); const unNeg = id(); const profAtivo = id(); const profInativo = id();
  const inicio = '2026-10-26'; const fim = '2026-11-01';

  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('insert into public.empresas(id,nome) values($1,$2)', [empNeg, 'N2 Negativo']);
    await c.query('insert into public.unidades(id,empresa_id,nome) values($1,$2,$3)', [unNeg, empNeg, 'N2 Un Neg']);
    await c.query('insert into public.profissionais(id,empresa_id,nome,ativo) values($1,$2,$3,true),($4,$2,$5,false)',
      [profAtivo, empNeg, 'Ativo N2', profInativo, 'Inativo N2']);
    await c.query(
      `insert into public.professional_wallet_ledger
        (empresa_id,unidade_id,professional_id,source_type,source_id,gross_cents,gateway_fee_cents,
         supply_cost_cents,net_cents,balance_after_cents,status,tax_classification,idempotency_key,created_at)
       values
        ($1,$2,$3,'comando_item',$5,5000,0,0,5000,5000,'posted','partner_quota',$6,'2026-10-28T15:00:00Z'),
        ($1,$2,$4,'comando_item',$7,1200,0,0,1200,1200,'posted','partner_quota',$8,'2026-10-29T15:00:00Z')`,
      [empNeg, unNeg, profAtivo, profInativo, id(), 'n2-neg/' + id(), id(), 'n2-neg/' + id()]);
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally { c.release(); }

  const antesNeg = await retratoEscopoN2([empNeg]);
  const plano = await contas.getPaymentPlan({ empresa_id: empNeg, unidade_id: unNeg }, { period_start: inicio, period_end: fim });
  assert.deepEqual(await retratoEscopoN2([empNeg]), antesNeg);
  assert.equal(plano.previa_periodo.disponivel, false);
  assert.equal(plano.previa_periodo.total_movimento_periodo_centavos, null);
  assert.equal(plano.previa_periodo.total_saldo_atual_centavos, '5000');
  assert.ok(plano.previa_periodo.ambiguidades.some(a => a.codigo === 'PROFISSIONAL_FORA_DA_EQUIPE_ATIVA' && a.bloqueante === true));
  await pool.query(
    `insert into public.professional_settlement_batches
       (empresa_id,unidade_id,professional_id,period_start,period_end,pure_commission_cents,net_payout_cents,status,idempotency_key)
     values ($1,$2,$3,$4,$5,500,500,'draft',$6)`,
    [empNeg, unNeg, profInativo, inicio, fim, 'n2-inativo/' + id()]);
  const comLote = await contas.getPaymentPlan({ empresa_id: empNeg, unidade_id: unNeg }, { period_start: inicio, period_end: fim });
  const linha = comLote.linhas.find(l => l.profissional_id === profInativo);
  assert.equal(linha.situacao, 'ACIMA_DO_SALDO');
  assert.equal(linha.saldo_centavos, '0');
  assert.equal(comLote.lote.quantidade, 0);
  assert.equal(comLote.previa_periodo.total_saldo_atual_centavos, '5000');
  assert.equal(linha.previa_periodo, null);
  assert.equal(comLote.previa_periodo.disponivel, false);
  assert.ok(comLote.previa_periodo.ambiguidades.some(a => a.codigo === 'PROFISSIONAL_FORA_DA_EQUIPE_ATIVA' && a.bloqueante));
});

provasFinanceiras(test, () => store);
