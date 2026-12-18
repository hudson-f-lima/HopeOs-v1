const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { MemoryFlowStore } = require('../../src/repositories/FlowStore');
const { LedgerService } = require('../../src/flow/LedgerService');
const { ProfessionalAccountService } = require('../../src/flow/ProfessionalAccountService');
const repo = require('../../src/repositories/Onda05Repository');

const semana1 = { period_start: '2026-07-05', period_end: '2026-07-11' };
const semana2 = { period_start: '2026-07-12', period_end: '2026-07-18' };

async function contaFaseB(postgres, garantia = '0') {
  const scope = { empresa_id: randomUUID(), unidade_id: randomUUID() };
  const professional_id = randomUUID();
  const actor_user_id = randomUUID();
  // A garantia lançada neste instante fica dentro da primeira semana na memória.
  // A data da fixture de produção é explícita em ambos os bancos.
  const clock = () => Date.parse('2026-07-10T15:00:00Z');
  const store = postgres || new MemoryFlowStore({
    professional_wallet_ledger: [],
    empresas: [{ id: scope.empresa_id }],
    unidades: [{ id: scope.unidade_id, empresa_id: scope.empresa_id, ativo: true }],
    profissionais: [{ id: professional_id, empresa_id: scope.empresa_id }],
    empresa_memberships: [{ empresa_id: scope.empresa_id, user_id: actor_user_id }]
  }, clock);
  await store.transaction(async tx => {
    if (!tx.state) {
      await tx.client.query("insert into public.empresas(id,nome) values($1,'Fixture M16')", [scope.empresa_id]);
      await tx.client.query("insert into public.unidades(empresa_id,id,nome) values($1,$2,'Fixture M16')", [scope.empresa_id, scope.unidade_id]);
      await tx.client.query("insert into public.profissionais(empresa_id,id,nome) values($1,$2,'Fixture M16')", [scope.empresa_id, professional_id]);
      await tx.client.query("insert into public.app_users(id,nome) values($1,'Fixture M16')", [actor_user_id]);
      await tx.client.query("insert into public.empresa_memberships(empresa_id,user_id,role) values($1,$2,'admin')", [scope.empresa_id, actor_user_id]);
    }
    await repo.getOrCreateProfessionalAccountForUpdate(tx, scope, professional_id, { min_guarantee_monthly_cents: garantia });
  });
  const service = new ProfessionalAccountService({ store, ledger: new LedgerService(store), clock });
  const lancar = (data, valor, source_type = 'comando_item') => store.transaction(async tx => {
    const key = randomUUID();
    const registro = {
      ...scope, professional_id, source_type, source_id: key, gross_cents: String(valor),
      gateway_fee_cents: '0', supply_cost_cents: '0', net_cents: String(valor),
      balance_after_cents: '0', status: 'posted', tax_classification: 'partner_quota',
      idempotency_key: key, created_at: data + 'T15:00:00Z'
    };
    if (tx.state) tx.state.professional_wallet_ledger.push({ ...registro, id: randomUUID() });
    else {
      await tx.client.query(`insert into public.professional_wallet_ledger
        (${Object.keys(registro).join(',')}) values (${Object.keys(registro).map((_, i) => '$' + (i + 1)).join(',')})`,
      Object.values(registro));
    }
    const saldo = await tx.ledger.balance(scope, 'professional_wallet_ledger', professional_id);
    await repo.updateProfessionalAccount(tx, scope, professional_id, { available_balance_cents: saldo.toString() });
  });
  const fechar = async (periodo = semana1, campos = {}) => (await service.generateSettlementBatch(scope, {
    ...periodo, professional_id, idempotency_key: randomUUID(), ...campos
  })).batch;
  const pagar = batch => service.payBatches(scope, {
    period_start: batch.period_start, period_end: batch.period_end, professional_id,
    expected_total_cents: batch.net_payout_cents, expected_batches: [
      { batch_id: batch.id, professional_id, amount_cents: batch.net_payout_cents }
    ], idempotency_key: randomUUID(), actor_user_id
  });
  return {
    store, scope, professional_id, lancar, fechar, pagar,
    concederVale: (idempotency_key = randomUUID(), total_amount_cents = 2000, installments_total = 2) =>
      service.requestAdvance(scope, { professional_id, total_amount_cents, installments_total, idempotency_key }),
    estornar: batch => service.reverseBatchPayment(scope, {
      batch_id: batch.id, reason: 'Devolução sintética', idempotency_key: randomUUID(), actor_user_id
    }),
    saldo: async () => (await service.getProfessionalLedgerBalance(scope, professional_id)).toString(),
    lotes: periodo => store.readOnly(tx => repo.listUnitPeriodBatchesReadOnly(tx, scope, periodo.period_start, periodo.period_end)),
    vales: () => store.readOnly(tx => repo.listAdvances(tx, scope, professional_id)),
    ledger: () => store.readOnly(tx => tx.ledger.rows(scope, 'professional_wallet_ledger', { professional_id })),
    caixa: () => store.readOnly(tx => tx.ledger.rows(scope, 'cash_flow_ledger'))
  };
}

function provasFinanceiras(test, pg = () => null) {
  test('BUG-08: estorno retroativo negativo retorna 422 de domínio e garantia zero não complementa', async () => {
    const c = await contaFaseB(pg());
    await c.lancar('2026-06-10', 1700);
    await c.lancar('2026-07-09', -1700, 'comanda_estorno_item');
    await assert.rejects(c.fechar(), { statusCode: 422, code: 'NEGATIVE_PERIOD_COMMISSION' });
    assert.deepEqual(await c.lotes(semana1), []);
    assert.deepEqual(await c.caixa(), []);
    assert.equal((await c.ledger()).filter(r => r.source_type === 'min_guarantee_topup').length, 0);
    assert.equal(await c.saldo(), '0');

    const lote = await c.fechar(semana2);
    assert.equal(lote.pure_commission_cents, '0');
    assert.equal(lote.min_guarantee_topup_cents, '0');
    await assert.rejects(c.store.transaction(tx => repo.insertSettlementBatch(tx, c.scope, {
      ...lote, ...semana1, idempotency_key: randomUUID(), pure_commission_cents: '-100', net_payout_cents: '-100'
    })), { code: '23514' }, 'escrita direta prova o CHECK original em ambos os stores');
  });

  test('BUG-09: fechar, pagar, estornar e refechar reusa apropriação sem duplicar vale ou garantia', async () => {
    const c = await contaFaseB(pg(), '34100'); // 7/31 = 7700; crédito de garantia = 700.
    await c.lancar('2026-07-08', 7000);
    await c.lancar('2026-07-14', 1000); // saldo para respeitar as duas parcelas convencionadas
    await c.concederVale();
    const primeiro = await c.fechar();
    assert.deepEqual([primeiro.min_guarantee_topup_cents, primeiro.advances_offset_cents, primeiro.net_payout_cents],
      ['700', '1000', '6700']);
    const garantia = (await c.ledger()).filter(r => r.source_type === 'min_guarantee_topup');
    assert.equal(garantia.length, 1);
    assert.equal(garantia[0].idempotency_key,
      `guarantee-topup/${c.scope.empresa_id}/${c.scope.unidade_id}/${c.professional_id}/2026-07-05/2026-07-11`);
    const valesAntes = await c.vales();
    assert.equal(valesAntes[0].installments_paid, 1);
    await c.pagar(primeiro);
    await c.estornar(primeiro);
    assert.equal(await c.saldo(), '6700');

    const refeito = await c.fechar();
    assert.notEqual(refeito.id, primeiro.id);
    assert.deepEqual([refeito.min_guarantee_topup_cents, refeito.advances_offset_cents, refeito.net_payout_cents],
      ['700', '1000', '6700']);
    assert.deepEqual(await c.vales(), valesAntes);
    assert.deepEqual((await c.ledger()).filter(r => r.source_type === 'min_guarantee_topup'), garantia);
    const estados = (await c.lotes(semana1)).map(b => b.status).sort();
    assert.deepEqual(estados, ['draft', 'reversed']);
    await c.pagar(refeito);
    assert.equal(await c.saldo(), '0');
    assert.deepEqual((await c.caixa()).map(r => r.direction).sort(), ['inflow', 'outflow', 'outflow']);
    await c.estornar(refeito);
    await assert.rejects(c.fechar(), { statusCode: 409, code: 'SETTLEMENT_REOPEN_REVIEW_REQUIRED' });
    assert.deepEqual(await c.vales(), valesAntes);
  });

  test('BUG-10: vale de 2000 em 2x mantém repasses dentro do ledger e termina dois ciclos com saldo zero', async () => {
    const c = await contaFaseB(pg());
    await c.lancar('2026-07-08', 10000);
    const chave = randomUUID();
    const vale = await c.concederVale(chave);
    const replay = await c.concederVale(chave);
    assert.equal(replay.idempotent, true);
    assert.equal(replay.advance.id, vale.advance.id);
    assert.equal(await c.saldo(), '8000');

    const primeiro = await c.fechar();
    assert.deepEqual([primeiro.advances_offset_cents, primeiro.net_payout_cents], ['2000', '8000']);
    const plano = await c.pagar(primeiro);
    assert.equal(plano.total_cents, '8000');
    assert.equal(await c.saldo(), '0');
    await c.lancar('2026-07-14', 10000);
    const segundo = await c.fechar(semana2);
    assert.deepEqual([segundo.advances_offset_cents, segundo.net_payout_cents], ['0', '10000']);
    await c.pagar(segundo);

    const ledger = await c.ledger();
    assert.deepEqual(ledger.filter(r => r.source_type === 'professional_advance').map(r => r.net_cents), ['-2000']);
    assert.equal((await c.vales())[0].remaining_amount_cents, '0');
    assert.equal(await c.saldo(), '0');
    assert.deepEqual((await c.caixa()).map(c => c.net_cents).sort(), ['10000', '8000']);
  });

  test('BUG-10: parcela arredondada a zero avança o contador e preserva o centavo residual', async () => {
    const c = await contaFaseB(pg());
    await c.lancar('2026-07-08', 100);
    await c.lancar('2026-07-14', 100);
    await c.concederVale(randomUUID(), 1);
    const primeira = await c.fechar();
    assert.equal(primeira.advances_offset_cents, '0');
    assert.equal((await c.vales())[0].installments_paid, 1);
    await c.pagar(primeira);
    const segunda = await c.fechar(semana2);
    assert.equal(segunda.advances_offset_cents, '1');
    await c.pagar(segunda);
    assert.equal(await c.saldo(), '0');
  });
}

module.exports = { contaFaseB, provasFinanceiras };
