// Gate Onda 07A PR 4a: consolidado read-only da equipe e simulação de resgate sem trava.
// - GET /api/contas/equipe: uma consulta (LEFT JOIN, sem N+1) em transação READ ONLY, sem FOR UPDATE nem
//   escrita; colaborador sem conta vem zerado; só a conta da unidade em uso; 403 para o profissional.
// - POST /api/contas/cliente/:id/simular-resgate: READ ONLY, sem FOR UPDATE, FIFO e payload preservados.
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
const { PostgresFlowStore, MemoryFlowStore } = require('../src/repositories/FlowStore');
const { configurarFluxoFinanceiro } = require('../src/services/configurarFluxoFinanceiro');
const { LedgerService } = require('../src/flow/LedgerService');
const { ClientAccountService } = require('../src/flow/ClientAccountService');
const { ProfessionalAccountService } = require('../src/flow/ProfessionalAccountService');
const clock = require('../src/config/clock');

const NOW = Date.parse('2026-07-15T12:00:00Z');
const E1 = randomUUID();
const E2 = randomUUID();
const U1 = randomUUID();
const U2 = randomUUID();
const ANA = randomUUID();
const BRUNO = randomUUID();
const INATIVA = randomUUID();
const DE_FORA = randomUUID();
const CLI = randomUUID();
const users = { admin: randomUUID(), recepcao: randomUUID(), prof1: randomUUID() };
const ESCRITA_OU_TRAVA = /\bfor\s+update\b|^\s*(insert|update|delete|commit)\b/i;

let server;
let base;
let flowStore;

function semente() {
  return {
    empresas: [{ id: E1 }, { id: E2 }],
    unidades: [{ id: U1, empresa_id: E1, ativo: true }, { id: U2, empresa_id: E1, ativo: true }],
    profissionais: [
      { id: BRUNO, empresa_id: E1, nome: 'Bruno', ativo: true },
      { id: ANA, empresa_id: E1, nome: 'Ana', ativo: true },
      { id: INATIVA, empresa_id: E1, nome: 'Inativa', ativo: false },
      { id: DE_FORA, empresa_id: E2, nome: 'De Fora', ativo: true }
    ],
    clientes: [{ id: CLI, empresa_id: E1, nome: 'Cliente', debt_balance_cents: '0', credit_limit_cents: '0' }],
    client_wallet_ledger: [
      { id: randomUUID(), empresa_id: E1, unidade_id: U1, cliente_id: CLI, tx_type: 'off_peak_cashback', bucket_type: 'cashback_expiring',
        amount_cents: '1000', balance_after_cents: '1000', expires_at: '2026-08-01T00:00:00Z', reference_ledger_id: null,
        idempotency_key: 'g-lote-cb', created_at: '2026-07-01T00:00:00Z', lot_sequence: '1' },
      { id: randomUUID(), empresa_id: E1, unidade_id: U1, cliente_id: CLI, tx_type: 'overpayment_credit', bucket_type: 'free_credit_non_expiring',
        amount_cents: '3000', balance_after_cents: '4000', expires_at: null, reference_ledger_id: null,
        idempotency_key: 'g-lote-livre', created_at: '2026-07-02T00:00:00Z', lot_sequence: '2' }
    ],
    professional_wallet_accounts: [
      { id: randomUUID(), empresa_id: E1, unidade_id: U1, professional_id: ANA, available_balance_cents: '8000', pending_balance_cents: '0',
        open_vales_balance_cents: '2000', min_guarantee_monthly_cents: '0', max_advance_pct: 80, tax_regime: 'salao_parceiro_cnpj', updated_at: '2026-07-01T00:00:00Z' },
      // Conta da Ana noutra unidade: não entra no consolidado da U1.
      { id: randomUUID(), empresa_id: E1, unidade_id: U2, professional_id: ANA, available_balance_cents: '99900', pending_balance_cents: '0',
        open_vales_balance_cents: '0', min_guarantee_monthly_cents: '0', max_advance_pct: 80, tax_regime: 'salao_parceiro_cnpj', updated_at: '2026-07-01T00:00:00Z' }
    ],
    professional_wallet_ledger: [{ empresa_id: E1, unidade_id: U1, professional_id: ANA, net_cents: '8000' }], professional_advances: [], professional_settlement_batches: [], comandos: [], comando_itens: []
  };
}

async function req(path, { actor, method = 'GET', body } = {}) {
  const r = await fetch(base + path, {
    method,
    headers: { ...(actor ? { authorization: `Bearer h.${actor}.s` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: r.status, json: await r.json() };
}

before(async () => {
  clock.definirRelogio(() => new Date(NOW));
  setAuthProvider({ async getUser(token) { const id = users[token.split('.')[1]]; assert.ok(id); return { id }; } });
  const mAdmin = randomUUID(); const mRec = randomUUID(); const mProf = randomUUID();
  setIdentityStore(createMemoryIdentityStore({
    app_users: Object.values(users).map(id => ({ id, ativo: true })),
    empresas: [{ id: E1, nome: 'Salao Gate' }],
    unidades: [{ id: U1, empresa_id: E1, nome: 'Matriz', ativo: true }],
    empresa_memberships: [
      { id: mAdmin, empresa_id: E1, user_id: users.admin, role: 'admin', status: 'ativo' },
      { id: mRec, empresa_id: E1, user_id: users.recepcao, role: 'recepcao', status: 'ativo' },
      { id: mProf, empresa_id: E1, user_id: users.prof1, role: 'profissional', profissional_id: ANA, status: 'ativo' }
    ],
    membership_units: [{ membership_id: mAdmin, unit_id: U1 }, { membership_id: mRec, unit_id: U1 }, { membership_id: mProf, unit_id: U1 }]
  }));
  installMemoryBackend({
    empresas: [{ id: E1, nome: 'Salao Gate' }],
    unidades: [{ id: U1, empresa_id: E1, ativo: true }],
    profissionais: semente().profissionais.filter(p => p.empresa_id === E1),
    clientes: semente().clientes
  });
  flowStore = new MemoryFlowStore(semente(), () => NOW);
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

function poolEspiao(responder) {
  const sql = [];
  const client = { async query(text, values) { const t = String(text).replace(/\s+/g, ' ').trim(); sql.push(t); return { rows: responder(t, values) || [] }; }, release() {} };
  return { sql, pool: { async connect() { return client; } } };
}
function conferirSomenteLeitura(sql) {
  assert.match(sql[0], /^start transaction isolation level repeatable read, read only$/i);
  assert.equal(sql[sql.length - 1], 'rollback');
  assert.deepEqual(sql.filter(s => ESCRITA_OU_TRAVA.test(s)), []);
}

test('Postgres: consolidado da equipe usa duas consultas em lote READ ONLY, com LEFT JOIN e escopo de empresa e unidade', async () => {
  let valores;
  const { sql, pool } = poolEspiao((t, v) => {
    if (/from public\.profissionais/.test(t)) { valores = v; return [
      { professional_id: ANA, nome: 'Ana', account_id: 'acc', available_balance_cents: '8000', open_vales_balance_cents: '2000' },
      { professional_id: BRUNO, nome: 'Bruno', account_id: null, available_balance_cents: null, open_vales_balance_cents: null }
    ]; }
    if (/from public\.professional_wallet_ledger/.test(t)) return [{ professional_id: ANA, net_cents: '8000' }];
    return [];
  });
  const store = new PostgresFlowStore(pool);
  const svc = new ProfessionalAccountService({ store, ledger: new LedgerService(store) });
  const r = await svc.getTeamSummary({ empresa_id: E1, unidade_id: U1 });
  conferirSomenteLeitura(sql);
  const consultas = sql.slice(1, -1).filter(s => !/^set local /.test(s)); // SET LOCAL não é consulta de dados
  assert.equal(consultas.length, 2, 'duas consultas em lote (sem N+1)');
  assert.match(consultas[0], /left join public\.professional_wallet_accounts a on a\.empresa_id = p\.empresa_id and a\.unidade_id = \$2/);
  assert.match(consultas[0], /where p\.empresa_id = \$1 and p\.ativo is not false/);
  assert.deepEqual(valores, [E1, U1]);
  assert.deepEqual(r.totais, { total_disponivel_centavos: '8000', total_vales_aberto_centavos: '2000', total_liquido_centavos: '8000', total_produzido_centavos: '10000' });
  assert.deepEqual(r.colaboradores[1], { profissional_id: BRUNO, nome: 'Bruno', tem_conta: false, disponivel_centavos: '0',
    vales_aberto_centavos: '0', liquido_centavos: '0', produzido_centavos: '0' });
});

test('Postgres: simular-resgate é READ ONLY, sem FOR UPDATE, com a simulação FIFO preservada', async () => {
  const { sql, pool } = poolEspiao(t => {
    if (/from public\.clientes/.test(t)) return [{ id: CLI, nome: 'Cliente' }];
    if (/as available/.test(t)) return [
      { id: 'cb', bucket_type: 'cashback_expiring', available: '1000', expires_at: '2026-08-01T00:00:00Z' },
      { id: 'livre', bucket_type: 'free_credit_non_expiring', available: '3000', expires_at: null }
    ];
    return [];
  });
  const store = new PostgresFlowStore(pool);
  const svc = new ClientAccountService({ store, ledger: new LedgerService(store), clock: () => NOW });
  const r = await svc.simulateRedemption({ empresa_id: E1, unidade_id: U1 }, { cliente_id: CLI, amount_cents: '1500', order_total_cents: '5000' });
  conferirSomenteLeitura(sql);
  assert.ok(sql.some(s => /^select \* from public\.clientes where empresa_id=\$1 and id=\$2$/.test(s)), 'cliente lido sem trava');
  assert.deepEqual(r, {
    requested_cents: '1500', redeemable_cents: '1500', shortfall_cents: '0', expiring_used_cents: '1000', free_used_cents: '500',
    remaining_wallet_cents: '2500', remaining_order_due_cents: '3500', subsidy_unit_id: U1, professional_commission_preserved_pct: 100,
    allocations: [
      { lot_id: 'cb', bucket_type: 'cashback_expiring', expires_at: '2026-08-01T00:00:00Z', amount_cents: '1000' },
      { lot_id: 'livre', bucket_type: 'free_credit_non_expiring', expires_at: null, amount_cents: '500' }
    ]
  });
});

test('HTTP: GET /api/contas/equipe — gestão vê a unidade em uso, sem conta zerada, sem escrita', async () => {
  const antes = JSON.stringify(flowStore.state);
  const r = await req('/api/contas/equipe', { actor: 'admin' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const d = r.json.data;
  assert.equal(d.unidade_id, U1);
  assert.deepEqual(d.colaboradores.map(c => [c.nome, c.disponivel_centavos, c.vales_aberto_centavos, c.tem_conta]),
    [['Ana', '8000', '2000', true], ['Bruno', '0', '0', false]], 'ordenado, só ativos da empresa, conta só desta unidade');
  assert.equal(d.totais.total_disponivel_centavos, '8000');
  assert.ok(!JSON.stringify(d).includes('99900'), 'conta de outra unidade não entra');
  assert.ok(!JSON.stringify(d).includes(DE_FORA) && !JSON.stringify(d).includes(INATIVA));
  assert.equal(JSON.stringify(flowStore.state), antes, 'estado idêntico: nenhuma conta criada');
  assert.equal(flowStore.state.professional_wallet_accounts.some(a => a.professional_id === BRUNO), false);
});

test('HTTP: profissional e recepção recebem 403 no consolidado; parâmetro desconhecido é recusado', async () => {
  assert.equal((await req('/api/contas/equipe', { actor: 'prof1' })).status, 403);
  assert.equal((await req('/api/contas/equipe', { actor: 'recepcao' })).status, 403);
  assert.equal((await req('/api/contas/equipe?unidade_id=' + U2, { actor: 'admin' })).status, 422, 'a unidade vem da sessão, não da query');
});

test('HTTP: simular-resgate segue respondendo e não muda o estado', async () => {
  const antes = JSON.stringify(flowStore.state);
  const r = await req(`/api/contas/cliente/${CLI}/simular-resgate`, { actor: 'recepcao', method: 'POST', body: { valorCentavos: 1500, totalComandaCentavos: 5000 } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.data.expiring_used_cents, '1000');
  assert.equal(r.json.data.free_used_cents, '500');
  assert.equal(JSON.stringify(flowStore.state), antes);
});

test('líquido reconcilia ledger assinado: comissão, vale, pagamento, estorno e unidade isolada', async () => {
  const seed = semente();
  seed.professional_wallet_accounts[0].available_balance_cents = '999999';
  seed.professional_wallet_ledger = [10000, -2000, -3000, 500].map((net, i) => ({
    id: 'ledger-' + i, empresa_id: E1, unidade_id: U1, professional_id: ANA,
    source_type: ['commission', 'professional_advance', 'payment', 'reversal'][i], net_cents: String(net)
  }));
  seed.professional_wallet_ledger.push({ empresa_id: E1, unidade_id: U2, professional_id: ANA, net_cents: '888888' },
    { empresa_id: E2, unidade_id: U1, professional_id: ANA, net_cents: '777777' });
  const store = new MemoryFlowStore(seed, () => NOW);
  const svc = new ProfessionalAccountService({ store, ledger: new LedgerService(store) });
  const scope = { empresa_id: E1, unidade_id: U1 };
  const original = JSON.stringify(store.state);
  const r = await svc.getTeamSummary(scope);
  assert.equal(r.totais.total_liquido_centavos, '5500');
  assert.equal(r.totais.total_produzido_centavos, '7500', 'vale não é debitado duas vezes');
  assert.equal(JSON.stringify(store.state), original, 'somente leitura');
  // Controle negativo: alterar um débito no ledger muda o valor, mesmo sem alterar a conta.
  store.state.professional_wallet_ledger[2].net_cents = '-4000';
  assert.equal((await svc.getTeamSummary(scope)).totais.total_liquido_centavos, '4500');
});
