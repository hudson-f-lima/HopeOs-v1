// PR 6 — prova em PostgreSQL real de listUnitSettlementBatchesReadOnly (leitura de "Pagar a equipe").
// Banco descartável com shim + migrations 001–045, como o gate onda05. Executar pelo runner
// scripts/run-onda05-postgres-gate.mjs (KORTEX_TEST_DB_DISPOSABLE=true, KORTEX_TEST_DATABASE_URL loopback).
// Fixtures sintéticas e append-only: UUIDs novos a cada execução, sem limpeza e sem desligar gatilhos.
process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = 'pr6-postgres-fixture';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { opcoesPoolPostgres } = require('../src/db/postgresPool');
const { PostgresFlowStore } = require('../src/repositories/FlowStore');
const repo = require('../src/repositories/Onda05Repository');

const INICIO = '2026-07-05';
const FIM = '2026-07-11';
let pool;
let store;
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
    const lote = async (nome, { empresa, unidade, prof, ini, fim, status, liquido, pagoEm = null, user = null, criadoEm }) => {
      const pago = ['paid', 'reversed'].includes(status);
      const cash = pago ? await caixa(empresa, unidade, ini, liquido) : null;
      const { rows } = await c.query(
        `insert into public.professional_settlement_batches
          (empresa_id,unidade_id,professional_id,period_start,period_end,pure_commission_cents,net_payout_cents,
           status,idempotency_key,created_at,paid_at,paid_by_user_id,cash_flow_entry_id)
         values($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$10,$11,$12) returning id`,
        [empresa, unidade, prof, ini, fim, liquido, status, 'pr6-pg/' + randomUUID(), criadoEm, pago ? pagoEm : null, pago ? user : null, cash]);
      f.lotes[nome] = rows[0].id;
    };
    const A1 = { empresa: f.empA, unidade: f.unA1 };
    // Unidade A1: o que deve aparecer.
    await lote('rascunhoPeriodo', { ...A1, prof: f.profA, ini: INICIO, fim: FIM, status: 'draft', liquido: 5000, criadoEm: '2026-07-12T10:00:00Z' });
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
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally { c.release(); }
  return f;
}

const ler = (scope, inicio = INICIO, fim = FIM, limite) =>
  store.readOnly(tx => repo.listUnitSettlementBatchesReadOnly(tx, scope, inicio, fim, limite));

before(async () => {
  const { postgresIntegrationEnv } = await import('../../scripts/run-onda05-postgres-gate.mjs');
  const localEnv = postgresIntegrationEnv(process.env);
  pool = new Pool(opcoesPoolPostgres(localEnv.DATABASE_URL));
  const v = await pool.query("select current_setting('server_version_num')::int as version");
  assert.ok(Math.floor(v.rows[0].version / 10000) >= 16, 'O gate exige PostgreSQL 16 ou superior');
  store = new PostgresFlowStore(pool);
  fx = await seed();
});

after(async () => { await pool?.end(); });

test('PR6-PG-01: escopo A1 devolve lotes do período e pagos/estornados, ordenados por pagamento', async () => {
  const rows = await ler({ empresa_id: fx.empA, unidade_id: fx.unA1 });
  assert.deepEqual(rows.map(r => r.id), [
    fx.lotes.pagoAntigo, // paid_at 13/07
    fx.lotes.rascunhoPeriodo, // created_at 12/07 10h
    fx.lotes.aprovadoPeriodo, // created_at 12/07 09h
    fx.lotes.estornado // paid_at 29/06
  ]);
  const porId = new Map(rows.map(r => [r.id, r]));
  assert.equal(porId.get(fx.lotes.pagoAntigo).status, 'paid');
  assert.equal(porId.get(fx.lotes.estornado).status, 'reversed');
  assert.equal(porId.get(fx.lotes.rascunhoPeriodo).period_start, INICIO, 'period_start sai como texto YYYY-MM-DD');
  assert.equal(porId.get(fx.lotes.rascunhoPeriodo).period_end, FIM);
  assert.equal(String(porId.get(fx.lotes.pagoAntigo).net_payout_cents), '4000', 'centavos inteiros preservados');
  for (const r of rows) {
    assert.equal(r.empresa_id, fx.empA);
    assert.equal(r.unidade_id, fx.unA1);
  }
  assert.ok(!porId.has(fx.lotes.rascunhoOutroPeriodo), 'rascunho de outro período não entra');
});

test('PR6-PG-02: isolamento por unidade e por empresa', async () => {
  const a2 = await ler({ empresa_id: fx.empA, unidade_id: fx.unA2 });
  assert.deepEqual(a2.map(r => r.id), [fx.lotes.pagoA2]);
  const b1 = await ler({ empresa_id: fx.empB, unidade_id: fx.unB1 });
  assert.deepEqual(b1.map(r => r.id), [fx.lotes.pagoB1]);
  // Combinação cruzada: empresa B com unidade de A (e vice-versa) não vaza nada.
  assert.deepEqual(await ler({ empresa_id: fx.empB, unidade_id: fx.unA1 }), []);
  assert.deepEqual(await ler({ empresa_id: fx.empA, unidade_id: fx.unB1 }), []);
});

test('PR6-PG-03: limite respeitado e leitura roda em transação READ ONLY sem FOR UPDATE', async () => {
  const dois = await ler({ empresa_id: fx.empA, unidade_id: fx.unA1 }, INICIO, FIM, 2);
  assert.deepEqual(dois.map(r => r.id), [fx.lotes.pagoAntigo, fx.lotes.rascunhoPeriodo]);
  // Controle: a mesma transação READ ONLY recusa escrita, logo a leitura acima não escreveu nem travou linhas.
  await assert.rejects(store.readOnly(tx => tx.client.query(
    "update public.professional_settlement_batches set nfse_reference='x' where id=$1", [fx.lotes.rascunhoPeriodo])),
  e => e.code === '25006');
});
