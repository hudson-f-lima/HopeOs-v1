// Gate HTTP/FlowStore (HOPE-N2-PREVIA-SEMANAL-01): prévia semanal somente leitura em GET /contas/equipe/lotes.
// Prova: (1) fixture sintética 5000+500-1000=4500 movimento vs 6500 saldo (abertura anterior 2000),
// (2) assinatura já registrada uma única vez sem estimar fora de plano, (3) isolamento empresa/unidade A1/A2/B
// e RBAC (comissoes:pagar), (4) período cruzando mês (APP_TIMEZONE), (5) duas consultas consecutivas são
// estritamente read-only sem alterar ledger/lotes/contas e (6) controle negativo de ambiguidade nunca inventa zero.
const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'fixture-local';
process.env.EQUIPE_PAGAMENTOS_LIBERADOS = 'false';
process.env.APP_TIMEZONE = 'America/Sao_Paulo';

const { app } = require('../src/app');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { setAuthProvider } = require('../src/auth/provider');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { MemoryFlowStore } = require('../src/repositories/FlowStore');
const { configurarFluxoFinanceiro } = require('../src/services/configurarFluxoFinanceiro');
const clock = require('../src/config/clock');

const NOW = Date.parse('2026-09-07T15:00:00Z');
const E_A = randomUUID();
const E_B = randomUUID();
const U_A1 = randomUUID();
const U_A2 = randomUUID();
const U_B1 = randomUUID();
const ANA = randomUUID();
const BRUNO = randomUUID();
const CARLA_B = randomUUID();
const users = { adminA1: randomUUID(), adminA2: randomUUID(), adminB: randomUUID(), profA1: randomUUID(), recepcaoA1: randomUUID() };

let server;
let base;
let flowStore;

async function req(path, { actor } = {}) {
  const r = await fetch(base + path, {
    headers: actor ? { authorization: `Bearer h.${actor}.s`, 'x-unidade-id': actor === 'adminB' ? U_B1 : actor === 'adminA2' ? U_A2 : U_A1 } : {}
  });
  return { status: r.status, json: await r.json() };
}

const mkLedger = ({ empresa_id, unidade_id, professional_id, source_type, tax_classification, net_cents, created_at, key }) => ({
  id: randomUUID(),
  empresa_id,
  unidade_id,
  professional_id,
  source_type,
  source_id: randomUUID(),
  reference_ledger_id: null,
  settlement_batch_id: null,
  gross_cents: String(net_cents),
  gateway_fee_cents: '0',
  supply_cost_cents: '0',
  net_cents: String(net_cents),
  balance_after_cents: String(net_cents),
  status: 'posted',
  tax_classification,
  idempotency_key: key,
  created_at
});

before(async () => {
  clock.definirRelogio(() => new Date(NOW));
  const mProf = randomUUID();
  const mRec = randomUUID();
  setIdentityStore(createMemoryIdentityStore({
    app_users: Object.values(users).map(id => ({ id, ativo: true })),
    empresas: [{ id: E_A, nome: 'Salão A' }, { id: E_B, nome: 'Salão B' }],
    unidades: [
      { id: U_A1, empresa_id: E_A, nome: 'Unidade A1', ativo: true },
      { id: U_A2, empresa_id: E_A, nome: 'Unidade A2', ativo: true },
      { id: U_B1, empresa_id: E_B, nome: 'Unidade B1', ativo: true }
    ],
    empresa_memberships: [
      { id: randomUUID(), empresa_id: E_A, user_id: users.adminA1, role: 'admin', status: 'ativo' },
      { id: randomUUID(), empresa_id: E_A, user_id: users.adminA2, role: 'admin', status: 'ativo' },
      { id: randomUUID(), empresa_id: E_B, user_id: users.adminB, role: 'admin', status: 'ativo' },
      { id: mProf, empresa_id: E_A, user_id: users.profA1, role: 'profissional', profissional_id: ANA, status: 'ativo' },
      { id: mRec, empresa_id: E_A, user_id: users.recepcaoA1, role: 'recepcao', status: 'ativo' }
    ],
    membership_units: [{ membership_id: mProf, unit_id: U_A1 }, { membership_id: mRec, unit_id: U_A1 }]
  }));
  setAuthProvider({
    async getUser(token) {
      const id = users[String(token || '').split('.')[1]];
      assert.ok(id);
      return { id };
    }
  });

  installMemoryBackend({
    empresas: [{ id: E_A, nome: 'Salão A' }, { id: E_B, nome: 'Salão B' }],
    unidades: [
      { id: U_A1, empresa_id: E_A, nome: 'Unidade A1' },
      { id: U_A2, empresa_id: E_A, nome: 'Unidade A2' },
      { id: U_B1, empresa_id: E_B, nome: 'Unidade B1' }
    ],
    profissionais: [
      { id: ANA, empresa_id: E_A, nome: 'Ana', ativo: true },
      { id: BRUNO, empresa_id: E_A, nome: 'Bruno', ativo: true },
      { id: CARLA_B, empresa_id: E_B, nome: 'Carla B', ativo: true }
    ]
  });

  flowStore = new MemoryFlowStore({
    empresas: [{ id: E_A }, { id: E_B }],
    unidades: [{ id: U_A1, empresa_id: E_A }, { id: U_A2, empresa_id: E_A }, { id: U_B1, empresa_id: E_B }],
    profissionais: [
      { id: ANA, empresa_id: E_A, nome: 'Ana', ativo: true },
      { id: BRUNO, empresa_id: E_A, nome: 'Bruno', ativo: true },
      { id: CARLA_B, empresa_id: E_B, nome: 'Carla B', ativo: true }
    ],
    professional_wallet_accounts: [],
    professional_settlement_batches: [],
    cash_flow_ledger: [],
    professional_wallet_ledger: [
      // A1 · Ana: abertura anterior 2000; semana 2026-08-30..2026-09-05 com comissão 5000, gorjeta 500, vale -1000 => 4500 movimento vs 6500 saldo
      mkLedger({ empresa_id: E_A, unidade_id: U_A1, professional_id: ANA, source_type: 'opening_balance', tax_classification: 'opening_balance', net_cents: 2000, created_at: '2026-08-20T12:00:00Z', key: 'ab-ana-a1' }),
      mkLedger({ empresa_id: E_A, unidade_id: U_A1, professional_id: ANA, source_type: 'comando_item', tax_classification: 'partner_quota', net_cents: 5000, created_at: '2026-08-31T01:30:00Z', key: 'com-ana-a1' }),
      mkLedger({ empresa_id: E_A, unidade_id: U_A1, professional_id: ANA, source_type: 'order_tip', tax_classification: 'tip_exempt', net_cents: 500, created_at: '2026-09-02T15:00:00Z', key: 'tip-ana-a1' }),
      mkLedger({ empresa_id: E_A, unidade_id: U_A1, professional_id: ANA, source_type: 'professional_advance', tax_classification: 'advance_offset', net_cents: -1000, created_at: '2026-09-05T15:00:00Z', key: 'adv-ana-a1' }),
      // A1 · Bruno: assinatura já registrada uma vez (1200) + comissão avulsa (800) => 2000
      mkLedger({ empresa_id: E_A, unidade_id: U_A1, professional_id: BRUNO, source_type: 'subscription_cycle', tax_classification: 'partner_quota', net_cents: 1200, created_at: '2026-09-01T14:00:00Z', key: 'sub-bruno-a1' }),
      mkLedger({ empresa_id: E_A, unidade_id: U_A1, professional_id: BRUNO, source_type: 'comando_item', tax_classification: 'partner_quota', net_cents: 800, created_at: '2026-09-04T14:00:00Z', key: 'com-bruno-a1' }),
      // A2 · Ana (outra unidade da mesma empresa A): não pode vazar para A1
      mkLedger({ empresa_id: E_A, unidade_id: U_A2, professional_id: ANA, source_type: 'comando_item', tax_classification: 'partner_quota', net_cents: 9900, created_at: '2026-09-02T14:00:00Z', key: 'com-ana-a2' }),
      // B1 · Carla (outra empresa): não pode vazar para A1/A2
      mkLedger({ empresa_id: E_B, unidade_id: U_B1, professional_id: CARLA_B, source_type: 'comando_item', tax_classification: 'partner_quota', net_cents: 7700, created_at: '2026-09-02T14:00:00Z', key: 'com-carla-b1' })
    ]
  }, () => NOW);
  configurarFluxoFinanceiro(app, { store: flowStore, clock: () => NOW });

  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  delete app.locals.onda05;
  delete app.locals.saasBusiness;
  clock.definirRelogio(null);
  setIdentityStore(null);
  setAuthProvider(null);
});

test('N2-HTTP-01 prévia semanal (cruzando mês 2026-08-30..2026-09-05): 4500 movimento vs 6500 saldo, assinatura 1x e sem alterar lote/elegibilidade', async () => {
  const antes = JSON.stringify(flowStore.state);
  const r1 = await req('/api/contas/equipe/lotes?inicio=2026-08-30&fim=2026-09-05', { actor: 'adminA1' });
  const r2 = await req('/api/contas/equipe/lotes?inicio=2026-08-30&fim=2026-09-05', { actor: 'adminA1' });
  assert.equal(r1.status, 200, JSON.stringify(r1.json));
  assert.equal(r2.status, 200);
  assert.deepEqual(r2.json.data, r1.json.data);
  assert.equal(JSON.stringify(flowStore.state), antes, 'duas consultas GET não modificam ledger, lotes ou contas');

  const d = r1.json.data;
  assert.equal(d.liberado, false);
  assert.deepEqual(d.lote, { total_centavos: '0', quantidade: 0, bloqueios: [] });
  assert.equal(d.previa_periodo.disponivel, true);
  assert.equal(d.previa_periodo.base_data, 'created_at');
  assert.equal(d.previa_periodo.somente_leitura, true);
  assert.equal(d.previa_periodo.assinatura_estimada, false);
  assert.equal(d.previa_periodo.total_movimento_periodo_centavos, '6500');
  assert.equal(d.previa_periodo.total_saldo_atual_centavos, '8500');

  const ana = d.linhas.find(l => l.profissional_id === ANA);
  assert.equal(ana.situacao, 'SEM_LOTE');
  assert.equal(ana.lote, null);
  assert.equal(ana.saldo_centavos, '6500');
  assert.equal(ana.previa_periodo.movimento_periodo_centavos, '4500');
  assert.equal(ana.previa_periodo.comissao_centavos, '5000');
  assert.equal(ana.previa_periodo.gorjetas_centavos, '500');
  assert.equal(ana.previa_periodo.vales_centavos, '-1000');
  assert.equal(ana.previa_periodo.assinatura_registrada_centavos, '0');

  const bruno = d.linhas.find(l => l.profissional_id === BRUNO);
  assert.equal(bruno.saldo_centavos, '2000');
  assert.equal(bruno.previa_periodo.comissao_centavos, '2000');
  assert.equal(bruno.previa_periodo.assinatura_registrada_centavos, '1200');
  assert.equal(bruno.previa_periodo.movimento_periodo_centavos, '2000');
});

test('N2-HTTP-02 isolamento empresa/unidade A1/A2/B e RBAC (comissoes:pagar)', async () => {
  assert.equal((await req('/api/contas/equipe/lotes?inicio=2026-08-30&fim=2026-09-05')).status, 401);
  assert.equal((await req('/api/contas/equipe/lotes?inicio=2026-08-30&fim=2026-09-05', { actor: 'profA1' })).status, 403);
  assert.equal((await req('/api/contas/equipe/lotes?inicio=2026-08-30&fim=2026-09-05', { actor: 'recepcaoA1' })).status, 403);
  assert.equal((await req(`/api/contas/equipe/lotes?inicio=2026-08-30&fim=2026-09-05&unidade_id=${U_A2}`, { actor: 'adminA1' })).status, 422);

  const a2 = await req('/api/contas/equipe/lotes?inicio=2026-08-30&fim=2026-09-05', { actor: 'adminA2' });
  assert.equal(a2.status, 200);
  assert.equal(a2.json.data.unidade_id, U_A2);
  assert.equal(a2.json.data.previa_periodo.total_movimento_periodo_centavos, '9900');
  assert.equal(a2.json.data.linhas.find(l => l.profissional_id === BRUNO).previa_periodo.movimento_periodo_centavos, '0');

  const b1 = await req('/api/contas/equipe/lotes?inicio=2026-08-30&fim=2026-09-05', { actor: 'adminB' });
  assert.equal(b1.status, 200);
  assert.equal(b1.json.data.unidade_id, U_B1);
  assert.equal(b1.json.data.previa_periodo.total_movimento_periodo_centavos, '7700');
  assert.ok(!b1.json.data.linhas.some(l => l.profissional_id === ANA || l.profissional_id === BRUNO));
});

test('N2-HTTP-03 controle negativo: entrada sem data válida no ledger expõe indisponível sem inventar zero', async () => {
  const corrompida = mkLedger({
    empresa_id: E_A,
    unidade_id: U_A2,
    professional_id: BRUNO,
    source_type: 'comando_item',
    tax_classification: 'partner_quota',
    net_cents: 1000,
    created_at: '',
    key: 'sem-data-bruno-a2'
  });
  flowStore.state.professional_wallet_ledger.push(corrompida);
  try {
    const res = await req('/api/contas/equipe/lotes?inicio=2026-08-30&fim=2026-09-05', { actor: 'adminA2' });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.previa_periodo.disponivel, false);
    assert.equal(res.json.data.previa_periodo.total_movimento_periodo_centavos, null);
    const bruno = res.json.data.linhas.find(l => l.profissional_id === BRUNO);
    assert.equal(bruno.previa_periodo.disponivel, false);
    assert.equal(bruno.previa_periodo.movimento_periodo_centavos, null);
  } finally {
    flowStore.state.professional_wallet_ledger.pop();
  }
});

test('N2-HTTP-04 lote de profissional inativo preserva o bloqueio de saldo', async () => {
  const profissional = flowStore.state.profissionais.find(p => p.id === ANA);
  profissional.ativo = false;
  flowStore.state.professional_settlement_batches.push({
    id: randomUUID(), empresa_id: E_A, unidade_id: U_A1, professional_id: ANA, status: 'draft',
    period_start: '2026-08-30', period_end: '2026-09-05', net_payout_cents: '500'
  });
  try {
    const res = await req('/api/contas/equipe/lotes?inicio=2026-08-30&fim=2026-09-05', { actor: 'adminA1' });
    assert.equal(res.status, 200);
    const linha = res.json.data.linhas.find(l => l.profissional_id === ANA);
    assert.equal(linha.situacao, 'ACIMA_DO_SALDO');
    assert.equal(linha.saldo_centavos, '0');
    assert.equal(res.json.data.lote.quantidade, 0);
    assert.equal(res.json.data.previa_periodo.total_saldo_atual_centavos, '2000');
    assert.equal(res.json.data.previa_periodo.total_saldo_atual_centavos,
      res.json.data.linhas.reduce((s, l) => s + BigInt(l.saldo_centavos), 0n).toString());
    assert.equal(linha.previa_periodo, null, 'lote de inativo não pertence à prévia da equipe ativa');
    assert.equal(res.json.data.previa_periodo.disponivel, false);
    assert.equal(res.json.data.previa_periodo.total_movimento_periodo_centavos, null);
    assert.ok(res.json.data.previa_periodo.ambiguidades.some(a =>
      a.codigo === 'PROFISSIONAL_FORA_DA_EQUIPE_ATIVA' && a.bloqueante));
  } finally {
    profissional.ativo = true;
    flowStore.state.professional_settlement_batches.pop();
  }
});


test('N2-HTTP-05 centavos inválidos no ledger não permitem saldo parcial nem lote elegível', async () => {
  const corrompida = mkLedger({
    empresa_id: E_A, unidade_id: U_A1, professional_id: ANA,
    source_type: 'professional_advance', tax_classification: 'advance_offset',
    net_cents: '-1200.5', created_at: '2026-09-05T15:00:00Z', key: 'centavos-invalidos-ana-a1'
  });
  flowStore.state.professional_wallet_ledger.push(corrompida);
  flowStore.state.professional_settlement_batches.push({
    id: randomUUID(), empresa_id: E_A, unidade_id: U_A1, professional_id: ANA, status: 'draft',
    period_start: '2026-08-30', period_end: '2026-09-05', net_payout_cents: '6500'
  });
  try {
    const antes = JSON.stringify(flowStore.state);
    const res = await req('/api/contas/equipe/lotes?inicio=2026-08-30&fim=2026-09-05', { actor: 'adminA1' });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    assert.notEqual(res.json.ok, true);
    assert.equal(JSON.stringify(flowStore.state), antes);
  } finally {
    flowStore.state.professional_wallet_ledger.pop();
    flowStore.state.professional_settlement_batches.pop();
  }
});
