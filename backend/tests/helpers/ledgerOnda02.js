const assert = require('node:assert/strict');
const { MemoryFlowStore } = require('../../src/repositories/FlowStore');
const { LedgerService } = require('../../src/flow/LedgerService');

const scope = { empresa_id: 'salão', unidade_id: 'unidade' };
function setup() {
  const store = new MemoryFlowStore({
    empresas: [{ id: 'salão' }, { id: 'outro' }],
    unidades: [{ id: 'unidade', empresa_id: 'salão' }, { id: 'unidade-B', empresa_id: 'outro' }],
    clientes: [{ id: 'cliente', empresa_id: 'salão' }],
    profissionais: [{ id: 'pro', empresa_id: 'salão' }],
    comandos: [{ id: 'comanda', empresa_id: 'salão', status: 'fechado', data: '2026-12-01', total_recebido_centavos: 10000 }]
  });
  return { store, ledger: new LedgerService(store) };
}
function credit(id, amount, expires_at) {
  return { table: 'client_wallet_ledger', record: {
    cliente_id: 'cliente', amount_cents: amount, tx_type: 'credit', idempotency_key: id,
    bucket_type: expires_at ? 'cashback_expiring' : 'free_credit_non_expiring', expires_at
  } };
}
module.exports = function register(test) {
  test('FIFO: lotes expirados ficam fora; cashback precede crédito livre e o replay não duplica o débito', async () => {
    const { store, ledger } = setup();
    const exp = '2090-01-01T00:00:00Z', expired = '2000-01-01T00:00:00Z';
    const [, free, first, second] = await ledger.append(scope, [
      credit('vencido', 1000, expired), credit('livre', 40), credit('lote-1', 10, exp), credit('lote-2', 20, exp)
    ]);
    const request = { cliente_id: 'cliente', amount_cents: '35', idempotency_key: 'pedido-1' };
    const [a, b] = await Promise.all([ledger.spendWallet(scope, request), ledger.spendWallet(scope, request)]);
    assert.deepEqual(a, b);
    assert.deepEqual(a.map(r => [r.reference_ledger_id, r.amount_cents]), [[first.id,'-10'], [second.id,'-20'], [free.id,'-5']]);
    await assert.rejects(ledger.spendWallet(scope, { ...request, amount_cents: 36 }), /IDEMPOTENCIA_CONFLITANTE/);
    await assert.rejects(ledger.spendWallet(scope, { ...request, amount_cents: 36, idempotency_key: 'pedido-2' }), /SALDO_INSUFICIENTE/);
    assert.equal(store.state.client_wallet_ledger.length, 7);
  });

  test('cota-parte usa checkout fechado, preserva bruto e é idempotente; reconciliação mantém BIGINT exato', async () => {
    const { store, ledger } = setup();
    const closed = structuredClone(store.state.comandos[0]);
    const items = [{ empresa_id: 'salão', comando_id: 'comanda', id: 'item', profissional_id: 'pro',
      valor_liquido_centavos: 10000, receita_empresa_centavos: 6000, comissao_centavos: 4000 }];
    const original = structuredClone(items);
    store.state.comando_itens = structuredClone(items);
    await assert.rejects(ledger.postPartnerQuota(scope, closed.id), /COMANDA_FORA_DO_ESCOPO/);
    store.state.payment_intents.push({empresa_id: scope.empresa_id, unidade_id: scope.unidade_id, origin_type:'order', origin_id:closed.id});
    await ledger.postPartnerQuota(scope, closed.id);
    await ledger.postPartnerQuota(scope, closed.id);
    assert.deepEqual(store.state.comandos, [closed]);
    assert.deepEqual(store.state.comando_itens, original);
    assert.equal(store.state.professional_wallet_ledger.length, 1);
    assert.equal(store.state.professional_wallet_ledger[0].net_cents, '4000');
    const entries = [
      { table: 'reconciliation_ledger', record: { order_id: 'comanda', expected_cents: '9007199254740993',
        settled_cents: '9007199254740988', divergence_cents: '-5', status: 'divergence_open', idempotency_key: 'recon' } },
      { table: 'cash_flow_ledger', record: { order_id: 'comanda', settlement_date: '2026-12-01', direction: 'inflow',
        gross_cents: 10000, mdr_fee_cents: 200, net_cents: 9800, status: 'settled', idempotency_key: 'liquidacao' } },
      { table: 'tenant_credit_ledger', record: { channel: 'app', tx_type: 'credit', reference_id: 'ref',
        amount_cents: '9223372036854775807', unit_cost_snapshot_cents: '10', idempotency_key: 'saldo' } }
    ];
    const written = await ledger.append(scope, entries);
    assert.equal(written[0].expected_cents, '9007199254740993');
    assert.deepEqual(await ledger.append(scope, entries), written);
    await assert.rejects(ledger.append(scope, [credit('novo', 5), credit('invalid', '9223372036854775808')]), /CENTAVOS_FORA/);
    assert.equal(store.state.client_wallet_ledger, undefined);
    await assert.rejects(ledger.append({empresa_id:'outro',unidade_id:'unidade-B'}, [credit('forjado', 10)]), /REFERENCIA_FORA_DO_ESCOPO/);
  });
};
