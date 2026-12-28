const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'fixture-local';

const { app } = require('../src/app');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { setAuthProvider } = require('../src/auth/provider');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { MemoryFlowStore } = require('../src/repositories/FlowStore');
const { configurarFluxoFinanceiro } = require('../src/services/configurarFluxoFinanceiro');
const { lancarCarteiraNoFechamento } = require('../src/flow/CarteiraNoFechamento');
const clock = require('../src/config/clock');

const NOW = Date.parse('2026-07-10T15:00:00Z');
const E1 = randomUUID();
const E2 = randomUUID();
const U1 = randomUUID();
const U2 = randomUUID();
const CLI1 = randomUUID();
const CLI2 = randomUUID();
const PROF1 = randomUUID();
const PROF2 = randomUUID();
const ORD_PAID = randomUUID();
const ORD_OVER = randomUUID();
const ORD_FIADO = randomUUID();
const ORD_LIMIT = randomUUID();
const ORD_OTHER = randomUUID();
const ITEM1 = randomUUID();
const ITEM2 = randomUUID();

const users = {
  recepcao: randomUUID(),
  prof1: randomUUID(),
  admin: randomUUID(),
  otherAdmin: randomUUID()
};

let server;
let base;
let flowStore;

async function req(path, { actor, method = 'GET', body, headers } = {}) {
  const bearer = actor ? `h.${actor}.s` : null;
  const r = await fetch(base + path, {
    method,
    headers: {
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...headers
    },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: r.status, json: await r.json() };
}

// D-146: resgate, fiado e troco só existem dentro da transação do fechamento. Aqui a mesma função é exercida
// sobre comandas prontas; o fechamento por HTTP está no onda07a-pr4b.
const lancar = (comandoId, totalCentavos, carteira) => flowStore.transaction(tx => lancarCarteiraNoFechamento(app.locals.onda05.clientAccount,
  { empresa_id: E1, unidade_id: U1 }, { comandoId, clienteId: CLI1, totalCentavos, actorId: users.recepcao, data: '2026-07-10',
    carteira: { resgateCentavos: 0, fiadoCentavos: 0, trocoCentavos: 0, trocoFormaCode: null, ...carteira } }, { tx }));
const doCliente = () => flowStore.state.clientes.find(c => c.id === CLI1);

before(async () => {
  clock.definirRelogio(() => new Date(NOW));
  setAuthProvider({
    async getUser(token) {
      const id = users[token.split('.')[1]];
      assert.ok(id);
      return { id };
    }
  });
  const mRec = randomUUID();
  const mProf = randomUUID();
  setIdentityStore(createMemoryIdentityStore({
    app_users: Object.values(users).map(id => ({ id, ativo: true })),
    empresas: [{ id: E1, nome: 'E1' }, { id: E2, nome: 'E2' }],
    unidades: [
      { id: U1, empresa_id: E1, nome: 'U1', ativo: true },
      { id: U2, empresa_id: E2, nome: 'U2', ativo: true }
    ],
    empresa_memberships: [
      { id: mRec, empresa_id: E1, user_id: users.recepcao, role: 'recepcao', status: 'ativo' },
      { id: mProf, empresa_id: E1, user_id: users.prof1, role: 'profissional', profissional_id: PROF1, status: 'ativo' },
      { id: randomUUID(), empresa_id: E1, user_id: users.admin, role: 'admin', status: 'ativo' },
      { id: randomUUID(), empresa_id: E2, user_id: users.otherAdmin, role: 'admin', status: 'ativo' }
    ],
    membership_units: [
      { membership_id: mRec, unit_id: U1 },
      { membership_id: mProf, unit_id: U1 }
    ]
  }));
  installMemoryBackend({
    empresas: [{ id: E1, nome: 'E1' }, { id: E2, nome: 'E2' }],
    unidades: [{ id: U1, empresa_id: E1, ativo: true }, { id: U2, empresa_id: E2, ativo: true }],
    profissionais: [
      { id: PROF1, empresa_id: E1, nome: 'Ana', ativo: true },
      { id: PROF2, empresa_id: E1, nome: 'Bruno', ativo: true }
    ]
  });
  flowStore = new MemoryFlowStore({
    empresas: [{ id: E1 }, { id: E2 }],
    unidades: [{ id: U1, empresa_id: E1, ativo: true }, { id: U2, empresa_id: E2, ativo: true }],
    profissionais: [
      { id: PROF1, empresa_id: E1, nome: 'Ana', ativo: true },
      { id: PROF2, empresa_id: E1, nome: 'Bruno', ativo: true }
    ],
    clientes: [
      { id: CLI1, empresa_id: E1, nome: 'Cliente FIFO', wallet_balance_cents: '4500', debt_balance_cents: '0', credit_limit_cents: '5000', avg_return_cycle_days: 20 },
      { id: CLI2, empresa_id: E2, nome: 'Cliente Outro Tenant', wallet_balance_cents: '9000', debt_balance_cents: '0', credit_limit_cents: '10000' }
    ],
    comandos: [
      { id: ORD_PAID, empresa_id: E1, cliente_id: CLI1, status: 'fechado', total_recebido_centavos: 10000 },
      { id: ORD_OVER, empresa_id: E1, cliente_id: CLI1, status: 'fechado', total_recebido_centavos: 5000 },
      { id: ORD_FIADO, empresa_id: E1, cliente_id: CLI1, status: 'fechado', total_recebido_centavos: 7000 },
      { id: ORD_LIMIT, empresa_id: E1, cliente_id: CLI1, status: 'fechado', total_recebido_centavos: 20000 },
      { id: ORD_OTHER, empresa_id: E1, cliente_id: CLI1, status: 'fechado', total_recebido_centavos: 5000 }
    ],
    comando_itens: [
      { id: ITEM1, empresa_id: E1, comando_id: ORD_PAID, tipo: 'servico', profissional_id: PROF1, valor_liquido_centavos: 10000, comissao_centavos: 5000, taxa_item_centavos: 0, total_custo_centavos: 0 },
      { id: ITEM2, empresa_id: E1, comando_id: ORD_OTHER, tipo: 'servico', profissional_id: PROF2, valor_liquido_centavos: 5000, comissao_centavos: 2500, taxa_item_centavos: 0, total_custo_centavos: 0 }
    ],
    formas_pagamento: [{ id: randomUUID(), empresa_id: E1, code: 'dinheiro', label: 'Dinheiro', ativo: true }],
    dynamic_pricing_rules: [{
      id: randomUUID(), empresa_id: E1, unidade_id: U1, rule_type: 'off_peak_cashback',
      eligible_scope: 'off_peak_service', cashback_type: 'pct', cashback_value_cents_or_bps: '1000',
      min_margin_floor_bps: 2000, expiration_fallback_days: 30, is_active: true, created_at: '2026-07-01T00:00:00Z'
    }],
    client_wallet_ledger: [
      // Expirado (deve ser ignorado pelo FIFO)
      {
        id: randomUUID(), empresa_id: E1, unidade_id: U1, cliente_id: CLI1,
        tx_type: 'off_peak_cashback', bucket_type: 'cashback_expiring', amount_cents: '9999',
        balance_after_cents: '9999', expires_at: '2026-07-09T00:00:00Z',
        idempotency_key: 'exp-0', created_at: '2026-06-01T00:00:00Z', lot_sequence: '1'
      },
      // Lote livre criado antes, mas FIFO obriga gastar cashback que expira mais cedo primeiro!
      {
        id: randomUUID(), empresa_id: E1, unidade_id: U1, cliente_id: CLI1,
        tx_type: 'overpayment_credit', bucket_type: 'free_credit_non_expiring', amount_cents: '1000',
        balance_after_cents: '1000', expires_at: null,
        idempotency_key: 'free-1', created_at: '2026-06-15T00:00:00Z', lot_sequence: '2'
      },
      // Cashback que expira mais tarde (2026-07-25)
      {
        id: randomUUID(), empresa_id: E1, unidade_id: U1, cliente_id: CLI1,
        tx_type: 'off_peak_cashback', bucket_type: 'cashback_expiring', amount_cents: '1500',
        balance_after_cents: '2500', expires_at: '2026-07-25T00:00:00Z',
        idempotency_key: 'exp-later', created_at: '2026-06-20T00:00:00Z', lot_sequence: '3'
      },
      // Cashback que expira mais cedo (2026-07-15) -> DEVE sair 100% primeiro
      {
        id: randomUUID(), empresa_id: E1, unidade_id: U1, cliente_id: CLI1,
        tx_type: 'off_peak_cashback', bucket_type: 'cashback_expiring', amount_cents: '2000',
        balance_after_cents: '4500', expires_at: '2026-07-15T00:00:00Z',
        idempotency_key: 'exp-first', created_at: '2026-06-25T00:00:00Z', lot_sequence: '4'
      }
    ]
  }, () => NOW);
  configurarFluxoFinanceiro(app, { store: flowStore, clock: () => NOW });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  if (server) await new Promise(r => server.close(r));
  delete app.locals.onda05;
  delete app.locals.saasBusiness;
  clock.definirRelogio(null);
  setIdentityStore(null);
  setAuthProvider(null);
});

test('simulação e resgate FIFO consome lote com vencimento mais próximo primeiro e gera cashback no preço cheio', async () => {
  assert.equal((await req(`/api/contas/cliente/${CLI1}`)).status, 401);
  assert.equal((await req(`/api/contas/cliente/${CLI2}`, { actor: 'admin' })).status, 404); // cross-tenant bloqueado
  assert.equal((await req(`/api/contas/cliente/${CLI1}`, { actor: 'admin', headers: { 'x-unidade-id': U2 } })).status, 403);

  const sim = await req(`/api/contas/cliente/${CLI1}/simular-resgate`, {
    actor: 'recepcao',
    method: 'POST',
    body: { valorCentavos: 3000, totalComandaCentavos: 10000 }
  });
  assert.equal(sim.status, 200);
  assert.equal(sim.json.data.redeemable_cents, '3000');
  assert.equal(sim.json.data.expiring_used_cents, '3000');
  assert.equal(sim.json.data.free_used_cents, '0');
  assert.equal(sim.json.data.allocations[0].amount_cents, '2000');
  assert.equal(sim.json.data.allocations[1].amount_cents, '1000');

  const antes = flowStore.state.client_wallet_ledger.length;
  await lancar(ORD_PAID, 10000, { resgateCentavos: 3000 });
  const debitos = flowStore.state.client_wallet_ledger.slice(antes).filter(l => l.tx_type === 'debit');
  assert.deepEqual(debitos.map(l => [l.bucket_type, String(l.amount_cents), l.created_by_user_id]),
    [['cashback_expiring', '-2000', users.recepcao], ['cashback_expiring', '-1000', users.recepcao]]);

  const closeEco = await req('/api/contas/checkout/ecossistema', {
    actor: 'recepcao',
    method: 'POST',
    body: { comandoId: ORD_PAID, clienteId: CLI1, cashbackOffPeak: true, idempotencyKey: 'eco-fifo-1' }
  });
  assert.equal(closeEco.status, 201);
  assert.equal(closeEco.json.data.cashback.cashback_cents, '1000'); // 10% sobre R$ 100 cheios
  assert.equal(closeEco.json.data.comissoesCredited, 1);

  // Repetir não debita de novo; a mesma comanda com outro valor é recusada.
  const depois = flowStore.state.client_wallet_ledger.length;
  await lancar(ORD_PAID, 10000, { resgateCentavos: 3000 });
  assert.equal(flowStore.state.client_wallet_ledger.length, depois);
  await assert.rejects(lancar(ORD_PAID, 10000, { resgateCentavos: 2500 }), e => e.statusCode === 409 || e.status === 409);
});

test('troco gera crédito livre não expirável e fiado dentro do limite grava debt_ledger preservando 100% comissão', async () => {
  const credito = BigInt(doCliente().wallet_balance_cents);
  await lancar(ORD_OVER, 5000, { trocoCentavos: 1500, trocoFormaCode: 'dinheiro' });
  assert.equal(BigInt(doCliente().wallet_balance_cents) - credito, 1500n);
  const troco = flowStore.state.client_wallet_ledger.at(-1);
  assert.deepEqual([troco.bucket_type, String(troco.amount_cents), troco.expires_at ?? null], ['free_credit_non_expiring', '1500', null]);

  const comissoes = JSON.stringify(flowStore.state.professional_wallet_ledger || []);
  // Enquanto há crédito, o fiado é recusado (D-153); usado o crédito inteiro, o resto fica fiado.
  await assert.rejects(lancar(ORD_FIADO, 7000, { fiadoCentavos: 4000 }), e => e.code === 'CREDITO_DISPONIVEL');
  const escopo = { empresa_id: E1, unidade_id: U1 };
  const { clientAccount } = app.locals.onda05;
  const { total_available_cents } = await clientAccount.getAccountSummary(escopo, CLI1);
  await clientAccount.redeemFifo(escopo, { cliente_id: CLI1, amount_cents: Number(total_available_cents) - 1000, idempotency_key: 'usa-antes' });
  await lancar(ORD_FIADO, 7000, { resgateCentavos: 1000, fiadoCentavos: 4000 });
  const fiado = flowStore.state.client_wallet_ledger.at(-1);
  assert.deepEqual([fiado.tx_type, fiado.bucket_type, String(fiado.amount_cents), fiado.unidade_id], ['checkout_fiado', 'debt_ledger', '-4000', U1]);
  assert.equal(String(doCliente().debt_balance_cents), '4000');
  assert.equal(JSON.stringify(flowStore.state.professional_wallet_ledger || []), comissoes);
});

test('controles negativos: fiado acima do limite bloqueia transação, campo unidade_id é proibido e escopo own bloqueia colega', async () => {
  const beforeLedgerLen = flowStore.state.client_wallet_ledger.length;
  const beforeDebt = flowStore.state.clientes.find(c => c.id === CLI1).debt_balance_cents;

  // Fiado restante de limite = 1000 (já deve 4000 de limite 5000). Pedir fiado de 20000 excede.
  await assert.rejects(lancar(ORD_LIMIT, 20000, { fiadoCentavos: 20000 }), e => e.code === 'CREDIT_LIMIT_EXCEEDED');
  assert.equal(flowStore.state.client_wallet_ledger.length, beforeLedgerLen);
  assert.equal(flowStore.state.clientes.find(c => c.id === CLI1).debt_balance_cents, beforeDebt);

  const forbiddenField = await req('/api/contas/checkout/ecossistema', {
    actor: 'admin',
    method: 'POST',
    body: { comandoId: ORD_OVER, unidade_id: U2, idempotencyKey: 'eco-forb' }
  });
  assert.equal(forbiddenField.status, 422);
  assert.equal(forbiddenField.json.error.code, 'FORBIDDEN_FIELD');

  // Profissional prof1 tentando fechar ecossistema de comanda do PROF2 -> 403
  const ownFail = await req('/api/contas/checkout/ecossistema', {
    actor: 'prof1',
    method: 'POST',
    body: { comandoId: ORD_OTHER, idempotencyKey: 'eco-own-fail' }
  });
  assert.equal(ownFail.status, 403);
});

test('regressão RT-O5-01/02: bloqueia segundo ajuste na mesma comanda com chave nova e comanda de outra unidade', async () => {
  const walletBefore = flowStore.state.clientes.find(c => c.id === CLI1).wallet_balance_cents;
  await assert.rejects(lancar(ORD_FIADO, 7000, { fiadoCentavos: 1000 }), e => e.code === 'IDEMPOTENCY_CONFLICT' || e.status === 409 || e.statusCode === 409);
  const dup = await req('/api/contas/checkout/ecossistema', {
    actor: 'recepcao',
    method: 'POST',
    body: { comandoId: ORD_OVER, clienteId: CLI1, resgateCarteiraCentavos: 0, valorRecebidoCentavos: 6500, cashbackOffPeak: false, idempotencyKey: 'eco-over-other-key' }
  });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.error.code, 'CARTEIRA_NO_FECHAMENTO');
  assert.equal(flowStore.state.clientes.find(c => c.id === CLI1).wallet_balance_cents, walletBefore);

  const ordUnitOther = randomUUID();
  flowStore.state.comandos.push({ id: ordUnitOther, empresa_id: E1, unidade_id: U2, cliente_id: CLI1, status: 'fechado', total_recebido_centavos: 5000 });
  const crossUnit = await req('/api/contas/checkout/ecossistema', {
    actor: 'admin',
    headers: { 'x-unidade-id': U1 },
    method: 'POST',
    body: { comandoId: ordUnitOther, clienteId: CLI1, idempotencyKey: 'eco-cross-unit' }
  });
  assert.equal(crossUnit.status, 404);
});
