const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MemoryLedgerRepository, PostgresLedgerRepository } = require('../src/repositories/LedgerRepository');
const { MemoryFlowStore } = require('../src/repositories/FlowStore');
const { ClientAccountService } = require('../src/flow/ClientAccountService');

const now = Date.parse('2026-07-10T15:00:00Z');
const scope = { empresa_id: 'empresa', unidade_id: 'unidade-a' };
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function fixture() {
  const rows = Array.from({ length: 27 }, (_, i) => ({
    ...scope, id: id(i + 1), cliente_id: 'cliente', amount_cents: '10',
    bucket_type: 'free_credit', lot_sequence: String(i + 1), created_at: new Date(now - Math.floor(i / 3) * 1000).toISOString()
  }));
  // A inserção deliberadamente difere tanto da cronologia como do desempate UUID.
  return rows.filter((_, i) => i % 2).concat(rows.filter((_, i) => !(i % 2)));
}
const expected = [3, 2, 1, 6, 5, 4, 9, 8, 7, 12, 11, 10, 15, 14, 13, 18, 17, 16, 21, 20].map(id);

test('extrato memória ordena data DESC e UUID DESC antes de limitar 20, sem mutar ledger', async () => {
  const rows = fixture();
  const original = structuredClone(rows);
  const state = { client_wallet_ledger: rows };
  const ledger = new MemoryLedgerRepository(state);
  const result = await ledger.recentClientEntries(scope, 'cliente');
  assert.deepEqual(result.map(r => r.id), expected);
  assert.deepEqual(state.client_wallet_ledger, original);
  assert.notDeepEqual(rows.slice(-20).reverse().map(r => r.id), expected, 'controle negativo: ordem física antiga não satisfaz contrato');
  const cutoffFirst = rows.slice(-20).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id.localeCompare(a.id));
  assert.notDeepEqual(cutoffFirst.map(r => r.id), expected, 'controle negativo: limitar antes de ordenar perde lançamentos recentes');
});

test('PostgreSQL aplica escopo e ORDER BY created_at DESC, id DESC antes de LIMIT 20 na consulta', async () => {
  let calls = 0;
  const ledger = new PostgresLedgerRepository({ async query(sql, params) {
    calls++;
    assert.deepEqual(params, ['empresa', 'unidade-a', 'cliente']);
    assert.match(sql, /where empresa_id=\$1 and unidade_id=\$2 and cliente_id=\$3\s+order by created_at desc, id desc limit 20\s*$/i);
    return { rows: expected.map(id => ({ id })) };
  } });
  assert.deepEqual((await ledger.recentClientEntries(scope, 'cliente')).map(r => r.id), expected);
  assert.equal(calls, 1);
});

test('resumo limita créditos e extrato à unidade, mantendo fiado/limite compartilhados pela empresa', async () => {
  const rows = fixture();
  const store = new MemoryFlowStore({
    clientes: [{ id: 'cliente', empresa_id: 'empresa', debt_balance_cents: '350', credit_limit_cents: '1000' }],
    client_wallet_ledger: [...rows,
      { ...rows[0], id: id(99), unidade_id: 'unidade-b', amount_cents: '900' },
      { ...rows[0], id: id(98), empresa_id: 'outra-empresa', amount_cents: '90000' },
      { ...rows[0], id: id(97), cliente_id: 'outro-cliente', amount_cents: '90000' }]
  }, () => now);
  const service = new ClientAccountService({ store, clock: () => now });
  const a = await service.getAccountSummary(scope, 'cliente');
  const b = await service.getAccountSummary({ ...scope, unidade_id: 'unidade-b' }, 'cliente');
  assert.deepEqual(a.entries.map(r => r.id), expected);
  assert.equal(a.total_available_cents, '270');
  assert.equal(b.total_available_cents, '900');
  assert.deepEqual(b.entries.map(r => r.id), [id(99)]);
  for (const summary of [a, b]) {
    assert.equal(summary.debt_balance_cents, '350');
    assert.equal(summary.remaining_credit_limit_cents, '650');
  }
});
