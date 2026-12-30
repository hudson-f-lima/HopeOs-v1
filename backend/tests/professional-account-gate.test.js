const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'fixture-local';
process.env.EQUIPE_PAGAMENTOS_LIBERADOS = 'true';

const { app } = require('../src/app');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { setAuthProvider } = require('../src/auth/provider');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { MemoryFlowStore } = require('../src/repositories/FlowStore');
const { configurarFluxoFinanceiro } = require('../src/services/configurarFluxoFinanceiro');
const { calculateNetCommissionCents, calculateAdvanceAllowanceCents } = require('../src/flow/ProfessionalAccountService');
const clock = require('../src/config/clock');

const NOW = Date.parse('2026-07-15T12:00:00Z');
const E1 = randomUUID();
const U1 = randomUUID();
const PROF1 = randomUUID();
const PROF2 = randomUUID();
const ORD1 = randomUUID();

const users = {
  admin: randomUUID(),
  gestorSelf: randomUUID(),
  recepcao: randomUUID(),
  prof1: randomUUID()
};

let server;
let base;
let flowStore;

async function req(path, { actor, method = 'GET', body } = {}) {
  const bearer = actor ? `h.${actor}.s` : null;
  const r = await fetch(base + path, {
    method,
    headers: {
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: r.status, json: await r.json() };
}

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
    empresas: [{ id: E1, nome: 'Salao Gate' }],
    unidades: [{ id: U1, empresa_id: E1, nome: 'Matriz', ativo: true }],
    empresa_memberships: [
      { id: randomUUID(), empresa_id: E1, user_id: users.admin, role: 'admin', status: 'ativo' },
      { id: randomUUID(), empresa_id: E1, user_id: users.gestorSelf, role: 'gestor', profissional_id: PROF1, status: 'ativo' },
      { id: mRec, empresa_id: E1, user_id: users.recepcao, role: 'recepcao', status: 'ativo' },
      { id: mProf, empresa_id: E1, user_id: users.prof1, role: 'profissional', profissional_id: PROF1, status: 'ativo' }
    ],
    membership_units: [
      { membership_id: mRec, unit_id: U1 },
      { membership_id: mProf, unit_id: U1 }
    ]
  }));
  installMemoryBackend({
    empresas: [{ id: E1, nome: 'Salao Gate' }],
    unidades: [{ id: U1, empresa_id: E1, ativo: true }],
    profissionais: [
      { id: PROF1, empresa_id: E1, nome: 'Ana', ativo: true },
      { id: PROF2, empresa_id: E1, nome: 'Bruno', ativo: true }
    ]
  });
  flowStore = new MemoryFlowStore({
    empresas: [{ id: E1 }],
    unidades: [{ id: U1, empresa_id: E1, ativo: true }],
    profissionais: [
      { id: PROF1, empresa_id: E1, nome: 'Ana', ativo: true },
      { id: PROF2, empresa_id: E1, nome: 'Bruno', ativo: true }
    ],
    comandos: [{ id: ORD1, empresa_id: E1, status: 'fechado', total_recebido_centavos: 10000, gorjeta_bruta_centavos: 3500 }],
    comando_itens: [],
    professional_wallet_accounts: [{
      id: randomUUID(), empresa_id: E1, unidade_id: U1, professional_id: PROF1,
      available_balance_cents: '10000', pending_balance_cents: '0', open_vales_balance_cents: '0',
      min_guarantee_monthly_cents: '30000', max_advance_pct: 80, tax_regime: 'salao_parceiro_cnpj',
      updated_at: '2026-07-01T00:00:00Z'
    }],
    professional_wallet_ledger: [
      {
        id: randomUUID(), empresa_id: E1, unidade_id: U1, professional_id: PROF1,
        source_type: 'comando_item', source_id: randomUUID(),
        gross_cents: '8000', gateway_fee_cents: '0', supply_cost_cents: '0', net_cents: '8000',
        status: 'posted', tax_classification: 'partner_quota', idempotency_key: 'p-quota-1', created_at: '2026-07-05T00:00:00Z'
      },
      // Bônus, gorjeta e indenização DEVEM ficar fora da garantia mínima pró-rata!
      {
        id: randomUUID(), empresa_id: E1, unidade_id: U1, professional_id: PROF1,
        source_type: 'bonus', source_id: randomUUID(),
        gross_cents: '5000', gateway_fee_cents: '0', supply_cost_cents: '0', net_cents: '5000',
        status: 'posted', tax_classification: 'bonus', idempotency_key: 'p-bonus-1', created_at: '2026-07-06T00:00:00Z'
      },
      {
        id: randomUUID(), empresa_id: E1, unidade_id: U1, professional_id: PROF1,
        source_type: 'noshow', source_id: randomUUID(),
        gross_cents: '3000', gateway_fee_cents: '0', supply_cost_cents: '0', net_cents: '3000',
        status: 'posted', tax_classification: 'indemnity_no_show', idempotency_key: 'p-indem-1', created_at: '2026-07-07T00:00:00Z'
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

test('cálculo puro de comissão líquida preserva regra de taxa gateway e custo de insumo em centavos', () => {
  // Bruto 10000, taxa 500 (com desconto), 50% (5000 bps) = 4750; insumo 750 -> 4000
  assert.equal(calculateNetCommissionCents({
    unit_price_cents: 10000,
    commission_pct_bps: 5000,
    gateway_fee_cents: 500,
    discount_gateway_fee: true,
    supply_cost_cents: 750,
    discount_supply_cost: true
  }), '4000');

  // Sem descontos -> 50% de 10000 = 5000
  assert.equal(calculateNetCommissionCents({
    unit_price_cents: 10000,
    commission_pct_bps: 5000,
    gateway_fee_cents: 500,
    discount_gateway_fee: false,
    supply_cost_cents: 750,
    discount_supply_cost: false
  }), '5000');
});

test('gorjetas multi-profissional gravam order_tips tip_exempt e 0 na receita do salão', async () => {
  const eco = await req('/api/contas/checkout/ecossistema', {
    actor: 'recepcao',
    method: 'POST',
    body: {
      comandoId: ORD1,
      gorjetas: [
        { profissionalId: PROF1, valorCentavos: 2000 },
        { profissionalId: PROF2, valorCentavos: 1500 }
      ],
      idempotencyKey: 'tips-eco-1'
    }
  });
  assert.equal(eco.status, 201);
  assert.equal(eco.json.data.gorjetas.salon_revenue_cents, '0');
  assert.equal(eco.json.data.gorjetas.tax_classification, 'tip_exempt');
  assert.equal(flowStore.state.order_tips.length, 2);
  assert.equal(flowStore.state.comandos[0].tips_total_cents, '3500');
});

test('laboratório #314: teto de vale por comissão pura só em acordo explícito', () => {
  const legacy = { available: 135000n, openVales: 0n, maxPct: 80n };
  assert.deepEqual(calculateAdvanceAllowanceCents(legacy), {
    producedBase: 135000n, maxAdditional: 108000n, remaining: 108000n
  });
  // Paridade da extração com a fórmula antiga em 216 combinações determinísticas.
  for (const available of [-100n, 0n, 1n, 100n, 10000n, 135000n]) {
    for (const openVales of [0n, 1n, 100n, 10000n, 135000n, 200000n]) {
      for (const maxPct of [0n, 1n, 50n, 80n, 99n, 100n]) {
        const producedBase = available + openVales;
        const maxTotal = producedBase > 0n ? producedBase * maxPct / 100n : 0n;
        const maxAdditional = maxTotal > openVales ? maxTotal - openVales : 0n;
        const remaining = maxAdditional > 0n ? (maxAdditional < available ? maxAdditional : available) : 0n;
        assert.deepEqual(calculateAdvanceAllowanceCents({ available, openVales, maxPct }),
          { producedBase, maxAdditional, remaining });
      }
    }
  }
  const acordo = { ...legacy, agreement: { pureProduced: 100000n, pureAvailable: 100000n } };
  assert.deepEqual(calculateAdvanceAllowanceCents(acordo), {
    producedBase: 100000n, maxAdditional: 80000n, remaining: 80000n
  });
  // Vale aberto é abatido do teto; não volta a ser comissão produzida.
  assert.equal(calculateAdvanceAllowanceCents({ ...acordo, openVales: 25000n,
    agreement: { pureProduced: 100000n, pureAvailable: 75000n } }).remaining, 55000n);
  // Repasse já efetuado, reserva ou estorno podem reduzir a disponibilidade comprovada.
  assert.equal(calculateAdvanceAllowanceCents({ ...acordo,
    agreement: { pureProduced: 100000n, pureAvailable: 15000n } }).remaining, 15000n);
  assert.equal(calculateAdvanceAllowanceCents({ ...acordo, available: 12000n }).remaining, 12000n);
  assert.equal(calculateAdvanceAllowanceCents({ ...acordo, available: -100n }).remaining, 0n);
  assert.equal(calculateAdvanceAllowanceCents({ ...acordo, openVales: 90000n }).remaining, 0n);
  assert.equal(calculateAdvanceAllowanceCents({ ...acordo,
    agreement: { pureProduced: 0n, pureAvailable: 0n } }).remaining, 0n);
  assert.throws(() => calculateAdvanceAllowanceCents({ ...acordo, agreement: {} }));
  assert.throws(() => calculateAdvanceAllowanceCents({ ...acordo,
    agreement: { pureProduced: 100000n, pureAvailable: 100001n } }));
  assert.throws(() => calculateAdvanceAllowanceCents({ ...acordo,
    agreement: { pureProduced: -10n, pureAvailable: 0n } }));
});

test('vales respeitam teto rígido de 80% e lote confronta garantia mínima exclusivamente contra comissão pura', async () => {
  // Pelo ledger, 8000 + 5000 + 3000 + 2000 de gorjeta = 18000.
  // O snapshot pode divergir. O teto de 80% usa o ledger (14400).
  const failVale = await req(`/api/contas/colaborador/${PROF1}/vales`, {
    actor: 'admin',
    method: 'POST',
    body: { valorCentavos: 14401, parcelas: 2, idempotencyKey: 'vale-fail-80' }
  });
  assert.equal(failVale.status, 422);
  assert.equal(failVale.json.error.code, 'ADVANCE_LIMIT_EXCEEDED');
  assert.equal(failVale.json.error.details.max_allowed_additional_cents, '14400');

  // Vale dentro de 80% (8000 em 2x) passa 201
  const okVale = await req(`/api/contas/colaborador/${PROF1}/vales`, {
    actor: 'admin',
    method: 'POST',
    body: { valorCentavos: 8000, parcelas: 2, idempotencyKey: 'vale-ok-2x' }
  });
  assert.equal(okVale.status, 201);
  assert.equal(okVale.json.data.advance.remaining_amount_cents, '8000');

  // Lote pró-rata: garantia mensal 30000, 15 de 30 dias => pró-rata 15000.
  // Comissão pura no período = 8000. Topup DEVE ser 15000 - 8000 = 7000 (NÃO abate bônus 5000, gorjeta 2000 nem ind. 3000)!
  // O vale já foi debitado integralmente. Sem outros créditos no saldo, o
  // desconto incorpora os 4000 da parcela seguinte para pagar só o saldo real.
  // net_payout = 8000 + 7000 + 5000 + 2000 + 3000 - 8000 = 17000.
  const batch = await req(`/api/contas/colaborador/${PROF1}/fechamentos`, {
    actor: 'admin',
    method: 'POST',
    body: {
      periodoInicio: '2026-07-01',
      periodoFim: '2026-07-15',
      nfseReferencia: 'NFSE-2026-77',
      diasProRata: 15,
      totalDiasPeriodo: 30,
      idempotencyKey: 'batch-1'
    }
  });
  assert.equal(batch.status, 201);
  const b = batch.json.data.batch;
  assert.equal(b.pure_commission_cents, '8000');
  assert.equal(b.min_guarantee_topup_cents, '7000');
  assert.equal(b.bonus_cents, '5000');
  assert.equal(b.tips_cents, '2000');
  assert.equal(b.indemnity_no_show_cents, '3000');
  assert.equal(b.advances_offset_cents, '8000');
  assert.equal(b.net_payout_cents, '17000');
  const disponivel = flowStore.state.professional_wallet_ledger.filter(r => r.professional_id === PROF1)
    .reduce((saldo, r) => saldo + BigInt(r.net_cents), 0n);
  assert.equal(b.net_payout_cents, disponivel.toString());
  assert.equal(b.nfse_reference, 'NFSE-2026-77');
  assert.equal(b.status, 'approved');
});

test('RBAC e regra próprio dinheiro em /contas/colaborador/*', async () => {
  assert.equal((await req('/api/contas/colaborador/eu')).status, 401);
  assert.equal((await req(`/api/contas/colaborador/${PROF1}`, { actor: 'recepcao' })).status, 403);
  assert.equal((await req(`/api/contas/colaborador/${PROF2}`, { actor: 'prof1' })).status, 403);
  assert.equal((await req('/api/contas/colaborador/eu', { actor: 'prof1' })).status, 200);
  // Gestor vinculado ao próprio profissional sem financeiro:proprio é bloqueado com 403
  assert.equal((await req(`/api/contas/colaborador/${PROF1}/vales`, {
    actor: 'gestorSelf',
    method: 'POST',
    body: { valorCentavos: 1000, parcelas: 1, idempotencyKey: 'gestor-self-vale' }
  })).status, 403);
});

test('regressão RT-O5-01/04: bloqueia lote com período sobreposto e segunda gravação de gorjetas na mesma comanda', async () => {
  const overlapBatch = await req(`/api/contas/colaborador/${PROF1}/fechamentos`, {
    actor: 'admin',
    method: 'POST',
    body: {
      periodoInicio: '2026-07-10',
      periodoFim: '2026-07-20',
      idempotencyKey: 'batch-overlap-fail'
    }
  });
  assert.equal(overlapBatch.status, 409);
  assert.equal(overlapBatch.json.error.code, 'SETTLEMENT_PERIOD_OVERLAP');

  const dupTips = await req('/api/contas/checkout/ecossistema', {
    actor: 'recepcao',
    method: 'POST',
    body: {
      comandoId: ORD1,
      gorjetas: [{ profissionalId: PROF1, valorCentavos: 1000 }],
      idempotencyKey: 'tips-eco-dup-key'
    }
  });
  assert.equal(dupTips.status, 409);
  assert.equal(dupTips.json.error.code, 'ORDER_TIPS_ALREADY_RECORDED');
});
