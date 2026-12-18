// Gate: os GET de resumo de conta (cliente e colaborador) são leitura pura.
// - No Postgres: transação READ ONLY (repeatable read), sem FOR UPDATE, INSERT, UPDATE, DELETE nem COMMIT.
// - Colaborador sem conta: resumo zerado com os padrões da criação, sem criar linha.
// - No espelho em memória: o estado não muda e as funções "ForUpdate" não são chamadas no GET.
// - Controle: os fluxos de escrita (vale do colaborador, resgate do cliente) continuam travando e gravando.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const repo = require('../src/repositories/Onda05Repository');
const { PostgresFlowStore, MemoryFlowStore } = require('../src/repositories/FlowStore');
const { LedgerService } = require('../src/flow/LedgerService');
const { ClientAccountService } = require('../src/flow/ClientAccountService');
const { ProfessionalAccountService } = require('../src/flow/ProfessionalAccountService');

const NOW = Date.parse('2026-07-15T12:00:00Z');
const E1 = '11111111-1111-4111-8111-111111111111';
const U1 = '22222222-2222-4222-8222-222222222222';
const CLI = '33333333-3333-4333-8333-333333333333';
const PROF1 = '44444444-4444-4444-8444-444444444444';
const PROF2 = '55555555-5555-4555-8555-555555555555';
const scope = { empresa_id: E1, unidade_id: U1 };

const ESCRITA_OU_TRAVA = /\bfor\s+update\b|^\s*(insert|update|delete|commit)\b/i;

// Pool falso: registra cada SQL e responde pelo assunto da consulta.
function poolEspiao(responder) {
  const sql = [];
  const client = {
    async query(text, values) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      sql.push(t);
      return { rows: responder(t, values) || [] };
    },
    release() {}
  };
  return { sql, pool: { async connect() { return client; } } };
}

function servicos(store) {
  const ledger = new LedgerService(store);
  return {
    clientAccount: new ClientAccountService({ store, ledger, clock: () => NOW }),
    professionalAccount: new ProfessionalAccountService({ store, ledger, clock: () => NOW })
  };
}

function conferirSomenteLeitura(sql) {
  assert.match(sql[0], /^start transaction isolation level repeatable read, read only$/i, 'abre transação READ ONLY');
  assert.equal(sql[sql.length - 1], 'rollback', 'encerra sem commit');
  const proibidos = sql.filter(s => ESCRITA_OU_TRAVA.test(s));
  assert.deepEqual(proibidos, [], 'nenhuma escrita, trava ou commit');
}

test('Postgres: GET da conta do cliente é READ ONLY, sem FOR UPDATE, com payload e extrato preservados', async () => {
  const extrato = [
    { id: 'b', amount_cents: '2000', created_at: '2026-07-10T10:00:00Z' },
    { id: 'a', amount_cents: '3000', created_at: '2026-07-10T10:00:00Z' }
  ];
  const { sql, pool } = poolEspiao(t => {
    if (/from public\.clientes/.test(t)) return [{ id: CLI, nome: 'Cliente', debt_balance_cents: '1500', credit_limit_cents: '10000', avg_return_cycle_days: 21 }];
    if (/as available/.test(t)) return [
      { id: 'lote-1', bucket_type: 'cashback_expiring', available: '2000', expires_at: '2026-08-01T00:00:00Z', created_at: '2026-07-01T00:00:00Z' },
      { id: 'lote-2', bucket_type: 'free_credit_non_expiring', available: '3000', expires_at: null, created_at: '2026-07-02T00:00:00Z' }
    ];
    if (/order by created_at desc, id desc limit 20/.test(t)) return extrato;
    return [];
  });
  const { clientAccount } = servicos(new PostgresFlowStore(pool));
  const r = await clientAccount.getAccountSummary(scope, CLI);
  conferirSomenteLeitura(sql);
  assert.ok(sql.some(s => /^select \* from public\.clientes where empresa_id=\$1 and id=\$2$/.test(s)), 'cliente lido sem trava');
  assert.ok(sql.some(s => /order by created_at desc, id desc limit 20/.test(s)), 'extrato com a ordem determinística');
  assert.deepEqual(r, {
    cliente_id: CLI, nome: 'Cliente', unidade_id: U1,
    expiring_cashback_cents: '2000', free_credit_cents: '3000', total_available_cents: '5000',
    debt_balance_cents: '1500', credit_limit_cents: '10000', remaining_credit_limit_cents: '8500',
    avg_return_cycle_days: 21,
    expiring_lots: [{ id: 'lote-1', available_cents: '2000', expires_at: '2026-08-01T00:00:00Z', created_at: '2026-07-01T00:00:00Z' }],
    entries: extrato
  });
});

test('Postgres: cliente inexistente segue 404 e a transação READ ONLY é desfeita', async () => {
  const { sql, pool } = poolEspiao(() => []);
  const { clientAccount } = servicos(new PostgresFlowStore(pool));
  await assert.rejects(clientAccount.getAccountSummary(scope, CLI), e => e.code === 'CLIENT_NOT_FOUND' && e.statusCode === 404);
  conferirSomenteLeitura(sql);
});

test('Postgres: GET do colaborador sem conta não cria linha nem trava, e devolve o resumo zerado', async () => {
  const { sql, pool } = poolEspiao(() => []);
  const { professionalAccount } = servicos(new PostgresFlowStore(pool));
  const r = await professionalAccount.getAccountSummary(scope, PROF2, {});
  conferirSomenteLeitura(sql);
  assert.ok(sql.some(s => /^select \* from public\.professional_wallet_accounts where empresa_id=\$1 and unidade_id=\$2 and professional_id=\$3$/.test(s)));
  assert.deepEqual(r.account, {
    id: null, empresa_id: E1, unidade_id: U1, professional_id: PROF2,
    available_balance_cents: '0', pending_balance_cents: '0', open_vales_balance_cents: '0',
    min_guarantee_monthly_cents: '0', max_advance_pct: 80, tax_regime: 'salao_parceiro_cnpj', updated_at: null
  });
  assert.equal(r.produced_base_cents, '0');
  assert.equal(r.remaining_advance_allowance_cents, '0');
  assert.deepEqual(r.totals_cents, { partner_quota: '0', bonus: '0', tip_exempt: '0', indemnity_no_show: '0', advance_offset: '0' });
  assert.deepEqual([r.advances, r.batches, r.entries], [[], [], []]);
});

test('Postgres: GET do colaborador usa saldo do ledger, sem confiar no snapshot nem gravar', async () => {
  const { sql, pool } = poolEspiao(t => {
    if (/from public\.professional_wallet_accounts/.test(t)) return [{
      id: 'acc', empresa_id: E1, unidade_id: U1, professional_id: PROF1, available_balance_cents: '999999',
      pending_balance_cents: '0', open_vales_balance_cents: '2000', min_guarantee_monthly_cents: '0', max_advance_pct: 80,
      tax_regime: 'salao_parceiro_cnpj', updated_at: '2026-07-01T00:00:00Z'
    }];
    if (/from public\.professional_wallet_ledger/.test(t)) return [{net_cents:'8000',tax_classification:'partner_quota',created_at:'2026-07-01T00:00:00Z'}];
    return [];
  });
  const { professionalAccount } = servicos(new PostgresFlowStore(pool));
  const r = await professionalAccount.getAccountSummary(scope, PROF1, {});
  conferirSomenteLeitura(sql);
  // base 10000; 80% = 8000; menos 2000 em aberto = 6000 (menor que o disponível 8000).
  assert.equal(r.account.available_balance_cents,'8000');
  assert.equal(r.produced_base_cents, '10000');
  assert.equal(r.remaining_advance_allowance_cents, '6000');
});

function memoria() {
  return new MemoryFlowStore({
    empresas: [{ id: E1 }],
    unidades: [{ id: U1, empresa_id: E1, ativo: true }],
    profissionais: [
      { id: PROF1, empresa_id: E1, nome: 'Ana', ativo: true },
      { id: PROF2, empresa_id: E1, nome: 'Bruno', ativo: true }
    ],
    clientes: [{ id: CLI, empresa_id: E1, nome: 'Cliente', debt_balance_cents: '0', credit_limit_cents: '0' }],
    client_wallet_ledger: [{
      id: 'lote-livre', empresa_id: E1, unidade_id: U1, cliente_id: CLI, tx_type: 'topup', bucket_type: 'free_credit_non_expiring',
      amount_cents: '3000', balance_after_cents: '3000', expires_at: null, reference_ledger_id: null,
      idempotency_key: 'seed-1', created_at: '2026-07-01T00:00:00Z', lot_sequence: '1'
    }],
    professional_wallet_accounts: [{
      id: 'acc-ana', empresa_id: E1, unidade_id: U1, professional_id: PROF1, available_balance_cents: '10000',
      pending_balance_cents: '0', open_vales_balance_cents: '0', min_guarantee_monthly_cents: '0', max_advance_pct: 80,
      tax_regime: 'salao_parceiro_cnpj', updated_at: '2026-07-01T00:00:00Z'
    }],
    professional_wallet_ledger: [], professional_advances: [], professional_settlement_batches: []
  }, () => NOW);
}

function espiar(nomes) {
  const chamadas = Object.fromEntries(nomes.map(n => [n, 0]));
  const originais = {};
  for (const n of nomes) {
    originais[n] = repo[n];
    repo[n] = (...args) => { chamadas[n]++; return originais[n](...args); };
  }
  return { chamadas, restaurar: () => { for (const n of nomes) repo[n] = originais[n]; } };
}

test('Memória: os GET não mudam o estado nem chamam funções ForUpdate; sem conta não nasce linha', async () => {
  const store = memoria();
  const { clientAccount, professionalAccount } = servicos(store);
  const antes = JSON.stringify(store.state);
  const spy = espiar(['getClientForUpdate', 'getOrCreateProfessionalAccountForUpdate', 'listOpenAdvancesForUpdate']);
  try {
    const c = await clientAccount.getAccountSummary(scope, CLI);
    assert.equal(c.total_available_cents, '3000');
    const zero = await professionalAccount.getAccountSummary(scope, PROF2, {});
    assert.equal(zero.account.available_balance_cents, '0');
    assert.equal(zero.account.id, null);
    const ana = await professionalAccount.getAccountSummary(scope, PROF1, {});
    assert.equal(ana.account.id, 'acc-ana');
    assert.deepEqual(spy.chamadas, { getClientForUpdate: 0, getOrCreateProfessionalAccountForUpdate: 0, listOpenAdvancesForUpdate: 0 });
  } finally { spy.restaurar(); }
  assert.equal(JSON.stringify(store.state), antes, 'estado idêntico depois das consultas');
  assert.equal(store.state.professional_wallet_accounts.filter(a => a.professional_id === PROF2).length, 0, 'GET não cria conta');
});

test('Memória: colaborador de outra empresa segue recusado no GET', async () => {
  const { professionalAccount } = servicos(memoria());
  await assert.rejects(professionalAccount.getAccountSummary(scope, '66666666-6666-4666-8666-666666666666', {}),
    e => e.code === 'PROFESSIONAL_NOT_FOUND');
});

test('Controle: vale e resgate continuam usando as funções ForUpdate e gravando', async () => {
  const store = memoria();
  const { clientAccount, professionalAccount } = servicos(store);
  store.state.professional_wallet_ledger.push({
    ...scope, professional_id: PROF1, source_type: 'comando_item', source_id: 'comanda-fixture',
    gross_cents: '12000', gateway_fee_cents: '0', supply_cost_cents: '0', net_cents: '12000',
    status: 'posted', tax_classification: 'partner_quota', idempotency_key: 'saldo-ana-antes-do-vale'
  });
  const lancamentosAntes = store.state.client_wallet_ledger.length;
  const spy = espiar(['getClientForUpdate', 'getOrCreateProfessionalAccountForUpdate']);
  try {
    await professionalAccount.postLedgerEntry(scope, {
      professional_id: PROF2, source_type: 'comando_item', source_id: '77777777-7777-4777-8777-777777777777', gross_cents: '5000', gateway_fee_cents: '0',
      supply_cost_cents: '0', net_cents: '2500', status: 'posted', tax_classification: 'partner_quota', idempotency_key: 'comissao-gate'
    });
    await professionalAccount.requestAdvance(scope, { professional_id: PROF1, total_amount_cents: '2000', installments_total: 2, idempotency_key: 'vale-gate' });
    await clientAccount.redeemFifo(scope, { cliente_id: CLI, amount_cents: '1000', idempotency_key: 'resgate-gate' });
    assert.ok(spy.chamadas.getOrCreateProfessionalAccountForUpdate >= 1, 'vale trava a conta');
    assert.ok(spy.chamadas.getClientForUpdate >= 1, 'resgate trava o cliente');
  } finally { spy.restaurar(); }
  assert.equal(store.state.professional_advances.filter(a => a.idempotency_key === 'vale-gate').length, 1, 'vale gravado');
  assert.equal(store.state.professional_wallet_accounts.find(a => a.professional_id === PROF1).open_vales_balance_cents, '2000');
  assert.ok(store.state.client_wallet_ledger.length > lancamentosAntes, 'resgate gravado');
  assert.ok(store.state.professional_wallet_accounts.some(a => a.professional_id === PROF2), 'escrita cria a conta quando precisa');
});
