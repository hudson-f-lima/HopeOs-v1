// PR 3 da saída App Barber (D-140/045): pagar a equipe, estornar pagamento e NFSe do lote pago.
// Prova os invariantes do serviço, das rotas e do espelho da 045 em memória. Relógio e fixtures fixos.
const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'fixture-local';
// Trava operacional ligada no preparo (auditoria #210); o controle negativo desliga e religa no PR 6.
process.env.EQUIPE_PAGAMENTOS_LIBERADOS = 'true';

const { app } = require('../src/app');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { setAuthProvider } = require('../src/auth/provider');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { MemoryFlowStore } = require('../src/repositories/FlowStore');
const { LedgerService } = require('../src/flow/LedgerService');
const repo = require('../src/repositories/Onda05Repository');
const { configurarFluxoFinanceiro } = require('../src/services/configurarFluxoFinanceiro');
const clock = require('../src/config/clock');

// 2026-07-22 15:00 UTC = 12:00 em São Paulo: o caixa do pagamento cai em 2026-07-22.
const NOW = Date.parse('2026-07-22T15:00:00Z');
const E1 = randomUUID();
const E2 = randomUUID();
const U1 = randomUUID();
const U2 = randomUUID();
const PROF1 = randomUUID();
const PROF2 = randomUUID();
const PROF3 = randomUUID();
const PROF_B = randomUUID();
const users = { admin: randomUUID(), adminB: randomUUID(), gestorSelf: randomUUID(), recepcao: randomUUID(), prof1: randomUUID() };
const INICIO = '2026-07-01';
const FIM = '2026-07-07';

let server;
let base;
let flowStore;

async function req(path, { actor, method = 'GET', body } = {}) {
  const r = await fetch(base + path, {
    method,
    headers: { ...(actor ? { authorization: `Bearer h.${actor}.s` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: r.status, json: await r.json() };
}

const ledger = pid => (flowStore.state.professional_wallet_ledger || []).filter(r => r.professional_id === pid);
const saldo = pid => ledger(pid).reduce((t, r) => t + BigInt(r.net_cents), 0n);
const lote = (pid, status) => (flowStore.state.professional_settlement_batches || [])
  .find(b => b.professional_id === pid && (!status || b.status === status));
const loteRevisado = (pid, valor) => ({
  loteId: (lote(pid, 'draft') || lote(pid)).id, profissionalId: pid, valorCentavos: valor
});
const caixa = () => flowStore.state.cash_flow_ledger || [];
const conta = pid => flowStore.state.professional_wallet_accounts.find(a => a.professional_id === pid);
const entrada = (pid, cls, net, dia, key) => ({
  id: randomUUID(), empresa_id: E1, unidade_id: U1, professional_id: pid, source_type: 'fixture', source_id: randomUUID(),
  reference_ledger_id: null, settlement_batch_id: null, gross_cents: String(net), gateway_fee_cents: '0', supply_cost_cents: '0',
  net_cents: String(net), balance_after_cents: String(net), status: 'posted', tax_classification: cls, idempotency_key: key,
  created_at: `${dia}T12:00:00Z`
});
const fechar = (pid, key, inicio = INICIO, fim = FIM) => req(`/api/contas/colaborador/${pid}/fechamentos`, {
  actor: 'admin', method: 'POST', body: { periodoInicio: inicio, periodoFim: fim, diasProRata: 7, totalDiasPeriodo: 31, idempotencyKey: key }
});
const pagar = (pid, valor, key, actor = 'admin') => req(`/api/contas/equipe/${pid}/pagamentos`, {
  actor, method: 'POST', body: { periodoInicio: INICIO, periodoFim: FIM, valorRevisadoCentavos: valor, lotesRevisados: [loteRevisado(pid, valor)], idempotencyKey: key }
});
const pagarEquipe = (lotesRevisados, key, actor = 'admin') => req('/api/contas/equipe/pagamentos', {
  actor, method: 'POST', body: {
    periodoInicio: INICIO, periodoFim: FIM, valorRevisadoCentavos: lotesRevisados.reduce((total, l) => total + l.valorCentavos, 0),
    lotesRevisados, idempotencyKey: key
  }
});

before(async () => {
  clock.definirRelogio(() => new Date(NOW));
  setAuthProvider({ async getUser(token) { const id = users[token.split('.')[1]]; assert.ok(id); return { id }; } });
  const mRec = randomUUID();
  const mProf = randomUUID();
  const memberships = [
    { id: randomUUID(), empresa_id: E1, user_id: users.admin, role: 'admin', status: 'ativo' },
    { id: randomUUID(), empresa_id: E2, user_id: users.adminB, role: 'admin', status: 'ativo' },
    { id: randomUUID(), empresa_id: E1, user_id: users.gestorSelf, role: 'gestor', profissional_id: PROF1, status: 'ativo' },
    { id: mRec, empresa_id: E1, user_id: users.recepcao, role: 'recepcao', status: 'ativo' },
    { id: mProf, empresa_id: E1, user_id: users.prof1, role: 'profissional', profissional_id: PROF1, status: 'ativo' }
  ];
  setIdentityStore(createMemoryIdentityStore({
    app_users: Object.values(users).map(id => ({ id, ativo: true })),
    empresas: [{ id: E1, nome: 'Salao A' }, { id: E2, nome: 'Salao B' }],
    unidades: [{ id: U1, empresa_id: E1, nome: 'Matriz', ativo: true }, { id: U2, empresa_id: E2, nome: 'Filial B', ativo: true }],
    empresa_memberships: memberships,
    membership_units: [{ membership_id: mRec, unit_id: U1 }, { membership_id: mProf, unit_id: U1 }]
  }));
  const profissionais = [
    { id: PROF1, empresa_id: E1, nome: 'Ana', ativo: true },
    { id: PROF2, empresa_id: E1, nome: 'Bruno', ativo: true },
    { id: PROF3, empresa_id: E1, nome: 'Caio', ativo: true },
    { id: PROF_B, empresa_id: E2, nome: 'Duda', ativo: true }
  ];
  installMemoryBackend({
    empresas: [{ id: E1, nome: 'Salao A' }, { id: E2, nome: 'Salao B' }],
    unidades: [{ id: U1, empresa_id: E1, ativo: true }, { id: U2, empresa_id: E2, ativo: true }],
    profissionais
  });
  const contaDe = (pid, disponivel) => ({
    id: randomUUID(), empresa_id: E1, unidade_id: U1, professional_id: pid, available_balance_cents: String(disponivel),
    pending_balance_cents: '0', open_vales_balance_cents: '0', min_guarantee_monthly_cents: '0', max_advance_pct: 80,
    tax_regime: 'salao_parceiro_cnpj', updated_at: '2026-07-01T00:00:00Z'
  });
  // Saldos à mão (SUM net_cents):
  //   Ana   = 6000 (cota) + 1000 (bônus)            = 7000; lote 01–07/07 = 6000 + 1000 = 7000.
  //   Bruno = 4000 (cota)                            = 4000; lote = 4000.
  //   Caio  = 2500 (cota) − 1000 (abatimento 20/07)  = 1500; lote = 2500 (abatimento fora do período).
  flowStore = new MemoryFlowStore({
    empresas: [{ id: E1 }, { id: E2 }],
    unidades: [{ id: U1, empresa_id: E1, ativo: true }, { id: U2, empresa_id: E2, ativo: true }],
    empresa_memberships: memberships.map(({ empresa_id, user_id }) => ({ empresa_id, user_id })),
    profissionais,
    professional_wallet_accounts: [contaDe(PROF1, 7000), contaDe(PROF2, 4000), contaDe(PROF3, 1500)],
    professional_wallet_ledger: [
      entrada(PROF1, 'partner_quota', 6000, '2026-07-03', 'fx-ana-cota'),
      entrada(PROF1, 'bonus', 1000, '2026-07-04', 'fx-ana-bonus'),
      entrada(PROF2, 'partner_quota', 4000, '2026-07-05', 'fx-bruno-cota'),
      entrada(PROF3, 'partner_quota', 2500, '2026-07-06', 'fx-caio-cota'),
      entrada(PROF3, 'advance_offset', -1000, '2026-07-20', 'fx-caio-abate')
    ],
    professional_settlement_batches: [],
    cash_flow_ledger: []
  }, () => NOW);
  configurarFluxoFinanceiro(app, { store: flowStore, clock: () => NOW });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
  for (const [pid, key, esperado] of [[PROF1, 'lote-ana', '7000'], [PROF2, 'lote-bruno', '4000'], [PROF3, 'lote-caio', '2500']]) {
    const r = await fechar(pid, key);
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.data.batch.net_payout_cents, esperado);
  }
});

after(async () => {
  if (server) await new Promise(r => server.close(r));
  delete app.locals.onda05;
  delete app.locals.saasBusiness;
  clock.definirRelogio(null);
  setIdentityStore(null);
  setAuthProvider(null);
});

test('RBAC, próprio dinheiro e isolamento por empresa/unidade', async () => {
  const revisados = [loteRevisado(PROF1, 7000), loteRevisado(PROF2, 4000), loteRevisado(PROF3, 2500)];
  assert.equal((await pagar(PROF2, 4000, 'sem-token', null)).status, 401);
  assert.equal((await pagar(PROF2, 4000, 'rbac-rec', 'recepcao')).status, 403);
  assert.equal((await pagarEquipe(revisados, 'rbac-prof', 'prof1')).status, 403);
  const proprio = await pagar(PROF1, 7000, 'rbac-gestor', 'gestorSelf');
  assert.equal(proprio.status, 403);
  assert.equal(proprio.json.error.code, 'OWN_MONEY_FORBIDDEN');
  // Equipe com o próprio gestor elegível: recusa sob trava, antes de escrever.
  assert.equal((await pagarEquipe(revisados, 'rbac-gestor-equipe', 'gestorSelf')).status, 403);
  // Empresa B não paga nem estorna lote da empresa A.
  assert.equal((await pagar(PROF1, 7000, 'rbac-b', 'adminB')).status, 404);
  const ana = lote(PROF1);
  assert.equal((await req(`/api/contas/equipe/lotes/${ana.id}/estorno`, {
    actor: 'adminB', method: 'POST', body: { motivo: 'x', idempotencyKey: 'rbac-b-est' }
  })).status, 404);
  // Corpo não confere autoridade: empresa_id no corpo é recusado.
  const intruso = await req(`/api/contas/equipe/${PROF2}/pagamentos`, {
    actor: 'admin', method: 'POST', body: { periodoInicio: INICIO, periodoFim: FIM, valorRevisadoCentavos: 4000, lotesRevisados: [loteRevisado(PROF2, 4000)], idempotencyKey: 'rbac-tenant', empresa_id: E2 }
  });
  assert.equal(intruso.status, 422);
  assert.equal((await pagar(PROF2, 4000, '')).status, 422); // idempotencyKey obrigatória
  assert.equal(ledger(PROF1).length + ledger(PROF2).length, 3);
  assert.equal(caixa().length, 0);
});

test('pagamento individual zera o líquido e gera saída de caixa 1:1; replay não duplica', async () => {
  const pago = await pagar(PROF2, 4000, 'pay-bruno');
  assert.equal(pago.status, 201, JSON.stringify(pago.json));
  const b = lote(PROF2);
  assert.equal(b.status, 'paid');
  assert.equal(b.paid_by_user_id, users.admin);
  assert.equal(b.paid_at, new Date(NOW).toISOString());
  const payout = ledger(PROF2).find(r => r.tax_classification === 'payout');
  assert.equal(payout.net_cents, '-4000');
  assert.equal(payout.settlement_batch_id, b.id);
  const saida = caixa().find(c => c.id === b.cash_flow_entry_id);
  assert.deepEqual([saida.direction, saida.gross_cents, saida.net_cents, saida.settlement_date], ['outflow', '4000', '4000', '2026-07-22']);
  assert.equal(saldo(PROF2), 0n); // 4000 − 4000
  assert.equal(conta(PROF2).available_balance_cents, '0'); // dual-write legado
  const replay = await pagar(PROF2, 4000, 'pay-bruno');
  assert.equal(replay.status, 200);
  assert.equal(replay.json.data.idempotent, true);
  assert.equal(caixa().length, 1);
  // Mesma chave com valor revisado divergente não vira outro pagamento.
  assert.equal((await pagar(PROF2, 3999, 'pay-bruno')).status, 409);
});

test('segundo pagamento do mesmo lote e plano alterado são recusados sem escrita', async () => {
  const outra = await pagar(PROF2, 4000, 'pay-bruno-2');
  assert.equal(outra.status, 409);
  assert.equal(outra.json.error.code, 'BATCH_ALREADY_PAID');
  const plano = await pagar(PROF1, 6999, 'pay-ana-plano');
  assert.equal(plano.status, 409);
  assert.equal(plano.json.error.code, 'PAYMENT_PLAN_CHANGED');
  assert.equal(lote(PROF1).status, 'draft');
  assert.equal(caixa().length, 1);
});

test('pagamento acima do saldo desfaz o lote inteiro; depois paga os elegíveis e pula quem já está pago', async () => {
  // Elegíveis: Ana 7000 + Caio 2500 = 9500 (Bruno já pago vira exceção). Caio tem saldo 1500 < 2500.
  const revisados = [loteRevisado(PROF1, 7000), loteRevisado(PROF3, 2500)];
  const acima = await pagarEquipe(revisados, 'team-1');
  assert.equal(acima.status, 422);
  assert.equal(acima.json.error.code, 'PAYMENT_EXCEEDS_BALANCE');
  assert.equal(lote(PROF1).status, 'draft'); // tudo ou nada: Ana não ficou paga
  assert.equal(ledger(PROF1).some(r => r.tax_classification === 'payout'), false);
  assert.equal(caixa().length, 1);
  // Bônus de 1000 em 21/07 (fora do período): saldo do Caio = 1500 + 1000 = 2500.
  flowStore.state.professional_wallet_ledger.push(entrada(PROF3, 'bonus', 1000, '2026-07-21', 'fx-caio-bonus'));
  const equipe = await pagarEquipe(revisados, 'team-2');
  assert.equal(equipe.status, 201, JSON.stringify(equipe.json));
  assert.deepEqual(equipe.json.data.paid.map(p => p.professional_id).sort(), [PROF1, PROF3].sort());
  assert.deepEqual(equipe.json.data.exceptions, [{ professional_id: PROF2, batch_id: lote(PROF2).id, code: 'BATCH_ALREADY_PAID' }]);
  assert.equal(saldo(PROF1), 0n); // 7000 − 7000
  assert.equal(saldo(PROF3), 0n); // 2500 − 2500
  const saidas = caixa().filter(c => c.direction === 'outflow').map(c => c.net_cents).sort();
  assert.deepEqual(saidas, ['2500', '4000', '7000']);
  assert.equal((await pagarEquipe(revisados, 'team-2')).status, 200); // replay
  const nada = await pagarEquipe(revisados, 'team-3');
  assert.equal(nada.status, 409);
  assert.equal(caixa().length, 3);
});

test('estorno devolve saldo e caixa uma única vez; lote reversed libera novo lote no mesmo período', async () => {
  const b = lote(PROF2, 'paid');
  const semMotivo = await req(`/api/contas/equipe/lotes/${b.id}/estorno`, { actor: 'admin', method: 'POST', body: { idempotencyKey: 'rev-0' } });
  assert.equal(semMotivo.status, 422);
  // Antes do estorno, o período continua ocupado: lote cruzado é recusado.
  const cruzado = await fechar(PROF2, 'lote-bruno-cruzado', '2026-07-05', '2026-07-10');
  assert.equal(cruzado.status, 409);
  assert.equal(cruzado.json.error.code, 'SETTLEMENT_PERIOD_OVERLAP');
  const est = await req(`/api/contas/equipe/lotes/${b.id}/estorno`, { actor: 'admin', method: 'POST', body: { motivo: 'Pix devolvido', idempotencyKey: 'rev-1' } });
  assert.equal(est.status, 201, JSON.stringify(est.json));
  assert.equal(lote(PROF2).status, 'reversed');
  const payout = ledger(PROF2).find(r => r.tax_classification === 'payout');
  const rev = ledger(PROF2).find(r => r.tax_classification === 'payout_reversal');
  assert.equal(rev.net_cents, '4000');
  assert.equal(rev.reference_ledger_id, payout.id);
  assert.equal(saldo(PROF2), 4000n); // 4000 − 4000 + 4000
  assert.equal(conta(PROF2).available_balance_cents, '4000');
  const entradaCaixa = caixa().find(c => c.direction === 'inflow');
  assert.deepEqual([entradaCaixa.gross_cents, entradaCaixa.net_cents], ['4000', '4000']);
  const evento = flowStore.state.domain_events.find(e => e.event_type === 'equipe.pagamento_estornado');
  // Outbox só com metadados estruturados: o texto livre do motivo nunca sai para destino externo.
  assert.deepEqual(Object.keys(evento.payload_json).sort(), ['actor_user_id', 'amount_cents', 'batch_id', 'professional_id', 'reversal_ledger_id']);
  assert.deepEqual([evento.payload_json.actor_user_id, evento.payload_json.amount_cents, evento.payload_json.professional_id], [users.admin, '4000', PROF2]);
  assert.equal(JSON.stringify(flowStore.state.domain_events).includes('Pix devolvido'), false);
  assert.equal((await req(`/api/contas/equipe/lotes/${b.id}/estorno`, { actor: 'admin', method: 'POST', body: { motivo: 'Pix devolvido', idempotencyKey: 'rev-1' } })).status, 200);
  const segundo = await req(`/api/contas/equipe/lotes/${b.id}/estorno`, { actor: 'admin', method: 'POST', body: { motivo: 'de novo', idempotencyKey: 'rev-2' } });
  assert.equal(segundo.status, 409);
  assert.equal(segundo.json.error.code, 'PAYOUT_ALREADY_REVERSED');
  assert.equal(caixa().filter(c => c.direction === 'inflow').length, 1);
  // Re-pagamento: novo lote (nova chave) no mesmo período é aceito e pago de novo.
  const novo = await fechar(PROF2, 'lote-bruno-2');
  assert.equal(novo.status, 201, JSON.stringify(novo.json));
  assert.equal(novo.json.data.batch.net_payout_cents, '4000');
  const repago = await pagar(PROF2, 4000, 'pay-bruno-3');
  assert.equal(repago.status, 201, JSON.stringify(repago.json));
  assert.equal(saldo(PROF2), 0n);
});

test('nfse_reference aceita preenchimento único em lote pago e recusa vazio, sobrescrita e lote não pago', async () => {
  const ana = lote(PROF1, 'paid');
  const nfse = (id, valor, key) => req(`/api/contas/equipe/lotes/${id}/nfse`, { actor: 'admin', method: 'POST', body: { nfseReferencia: valor, idempotencyKey: key } });
  assert.equal((await nfse(ana.id, '   ', 'nf-0')).status, 422);
  const ok = await nfse(ana.id, 'NFSE-2026-0701', 'nf-1');
  assert.equal(ok.status, 200);
  assert.equal(lote(PROF1, 'paid').nfse_reference, 'NFSE-2026-0701');
  assert.equal((await nfse(ana.id, 'NFSE-2026-0701', 'nf-1')).json.data.idempotent, true);
  const sobrescrita = await nfse(ana.id, 'NFSE-OUTRA', 'nf-2');
  assert.equal(sobrescrita.status, 409);
  assert.equal(sobrescrita.json.error.code, 'NFSE_ALREADY_SET');
  const revertido = lote(PROF2, 'reversed');
  assert.equal((await nfse(revertido.id, 'NFSE-X', 'nf-3')).json.error.code, 'BATCH_NOT_PAID');
});

test('espelho da 045 em memória: trigger do lote, unicidades e forma do payout no ledger', async () => {
  const scope = { empresa_id: E1, unidade_id: U1 };
  const ledgerSvc = new LedgerService(flowStore);
  const codigo = async work => {
    try { await flowStore.transaction(work); return 'OK'; } catch (err) { return repo.traduzirErro045(err).code || err.code; }
  };
  const ana = lote(PROF1, 'paid');
  const revertido = lote(PROF2, 'reversed');
  // Trigger: paid só aceita nfse uma vez; snapshot imutável; reversed é terminal.
  assert.equal(await codigo(tx => repo.updateSettlementBatch045(tx, scope, ana.id, { nfse_reference: 'OUTRA' })), 'NFSE_ALREADY_SET');
  assert.equal(await codigo(tx => repo.updateSettlementBatch045(tx, scope, ana.id, { status: 'approved' })), 'BATCH_IMMUTABLE');
  assert.equal(await codigo(tx => repo.updateSettlementBatch045(tx, scope, revertido.id, { status: 'paid' })), 'BATCH_REVERSED');
  // Período ativo: igual (23505) e cruzado (23P01) traduzem para o mesmo erro de domínio.
  const novoLote = (inicio, fim) => tx => repo.insertSettlementBatch(tx, scope, {
    professional_id: PROF1, period_start: inicio, period_end: fim, pure_commission_cents: 0, min_guarantee_topup_cents: 0,
    bonus_cents: 0, tips_cents: 0, indemnity_no_show_cents: 0, advances_offset_cents: 0, net_payout_cents: 0, idempotency_key: 'm-' + inicio + fim
  });
  assert.equal(await codigo(novoLote(INICIO, FIM)), 'SETTLEMENT_PERIOD_OVERLAP');
  assert.equal(await codigo(novoLote('2026-07-07', '2026-07-09')), 'SETTLEMENT_PERIOD_OVERLAP');
  // Ledger: segundo payout no mesmo lote, payout positivo e segunda abertura da conta.
  const payout = (net, key) => tx => ledgerSvc.append(scope, [{ table: 'professional_wallet_ledger', record: {
    professional_id: PROF1, source_type: 'settlement_batch', source_id: ana.id, reference_ledger_id: null, settlement_batch_id: ana.id,
    gross_cents: String(net), gateway_fee_cents: '0', supply_cost_cents: '0', net_cents: String(net), status: 'posted',
    tax_classification: 'payout', idempotency_key: key } }], { tx });
  assert.equal(await codigo(payout(-1, 'm-payout-dup')), 'BATCH_ALREADY_PAID');
  assert.equal(await codigo(payout(1, 'm-payout-pos')), '23514');
  const abertura = key => tx => ledgerSvc.append(scope, [{ table: 'professional_wallet_ledger', record: {
    professional_id: PROF3, source_type: 'opening_balance', source_id: 'corte', reference_ledger_id: null, settlement_batch_id: null,
    gross_cents: '0', gateway_fee_cents: '0', supply_cost_cents: '0', net_cents: '0', status: 'posted',
    tax_classification: 'opening_balance', idempotency_key: key } }], { tx });
  assert.equal(await codigo(abertura('m-abre-1')), 'OK');
  assert.equal(await codigo(abertura('m-abre-2')), 'OPENING_BALANCE_ALREADY_EXISTS');
});
