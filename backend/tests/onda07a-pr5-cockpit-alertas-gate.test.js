// Gate Onda 07A PR 5 — alertas financeiros acionáveis do Cockpit (GET /api/cockpit/alertas-financeiros).
// Leitura pura (READ ONLY, 3 consultas em lote, sem FOR UPDATE nem escrita); fiado da empresa, cashback a
// vencer em até 7 dias e repasse da equipe na unidade; recorte por papel; isolamento de empresa e unidade.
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
const { carregarAlertasFinanceiros } = require('../src/services/alertasFinanceiros');
const clock = require('../src/config/clock');

const NOW = Date.parse('2026-07-15T12:00:00Z');
const dia = n => new Date(NOW + n * 864e5).toISOString();
const E1 = randomUUID(); const E2 = randomUUID();
const U1 = randomUUID(); const U2 = randomUUID();
const [ANA, BRUNO, CARLA, FORA] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
const [C_GRANDE, C_ACIMA, C_PEQ, C_SEM, C_OUTRA_EMP, C_INATIVO] = Array.from({ length: 6 }, () => randomUUID());
const users = { admin: randomUUID(), recepcao: randomUUID(), prof1: randomUUID() };
const ESCRITA_OU_TRAVA = /\bfor\s+update\b|^\s*(insert|update|delete|commit)\b/i;

let server; let base; let flowStore;

const cli = (id, empresa, nome, debt, limit, extra = {}) => ({ id, empresa_id: empresa, nome, ativo: true,
  debt_balance_cents: String(debt), credit_limit_cents: String(limit), wallet_balance_cents: '0', ...extra });
const lote = (id, cliente, unidade, valor, expira, extra = {}) => ({ id, empresa_id: E1, unidade_id: unidade, cliente_id: cliente,
  tx_type: 'off_peak_cashback', bucket_type: 'cashback_expiring', amount_cents: String(valor), balance_after_cents: String(valor),
  expires_at: expira, reference_ledger_id: null, order_id: null, agendamento_id: null, idempotency_key: 'lote-' + id,
  created_at: dia(-20), lot_sequence: '1', ...extra });
const conta = (prof, unidade, disp) => ({ id: randomUUID(), empresa_id: E1, unidade_id: unidade, professional_id: prof,
  available_balance_cents: String(disp), pending_balance_cents: '0', open_vales_balance_cents: '0', min_guarantee_monthly_cents: '0',
  max_advance_pct: 80, tax_regime: 'salao_parceiro_cnpj', updated_at: dia(-1) });

async function req(path, { actor, unidade = actor === 'admin' ? U1 : undefined } = {}) {
  const r = await fetch(base + path, { headers: { ...(actor ? { authorization: `Bearer h.${actor}.s` } : {}), ...(unidade ? { 'x-unidade-id': unidade } : {}) } });
  return { status: r.status, json: await r.json() };
}

before(async () => {
  clock.definirRelogio(() => new Date(NOW));
  setAuthProvider({ async getUser(token) { const id = users[token.split('.')[1]]; assert.ok(id); return { id }; } });
  const mA = randomUUID(); const mR = randomUUID(); const mP = randomUUID();
  setIdentityStore(createMemoryIdentityStore({
    app_users: Object.values(users).map(id => ({ id, ativo: true })),
    empresas: [{ id: E1, nome: 'Salao Gate' }],
    unidades: [{ id: U1, empresa_id: E1, nome: 'Matriz', ativo: true }, { id: U2, empresa_id: E1, nome: 'Filial', ativo: true }],
    empresa_memberships: [
      { id: mA, empresa_id: E1, user_id: users.admin, role: 'admin', status: 'ativo' },
      { id: mR, empresa_id: E1, user_id: users.recepcao, role: 'recepcao', status: 'ativo' },
      { id: mP, empresa_id: E1, user_id: users.prof1, role: 'profissional', profissional_id: ANA, status: 'ativo' }
    ],
    membership_units: [{ membership_id: mA, unit_id: U1 }, { membership_id: mR, unit_id: U1 }, { membership_id: mP, unit_id: U1 }]
  }));
  const clientes = [
    cli(C_GRANDE, E1, 'Grande', 9000, 20000), cli(C_ACIMA, E1, 'Acima', 5000, 5000), cli(C_PEQ, E1, 'Pequeno', 1000, 0),
    cli(C_SEM, E1, 'Sem Fiado', 0, 10000), cli(C_INATIVO, E1, 'Inativo', 7000, 0, { ativo: false }),
    cli(C_OUTRA_EMP, E2, 'Outra Empresa', 99999, 0)
  ];
  const profissionais = [
    { id: ANA, empresa_id: E1, nome: 'Ana', ativo: true }, { id: BRUNO, empresa_id: E1, nome: 'Bruno', ativo: true },
    { id: CARLA, empresa_id: E1, nome: 'Carla', ativo: true }, { id: FORA, empresa_id: E2, nome: 'De Fora', ativo: true }
  ];
  installMemoryBackend({ empresas: [{ id: E1, nome: 'Salao Gate' }], unidades: [{ id: U1, empresa_id: E1, ativo: true }],
    profissionais: profissionais.filter(p => p.empresa_id === E1), clientes: clientes.filter(c => c.empresa_id === E1) });
  flowStore = new MemoryFlowStore({
    empresas: [{ id: E1 }, { id: E2 }],
    unidades: [{ id: U1, empresa_id: E1, ativo: true }, { id: U2, empresa_id: E1, ativo: true }],
    clientes, profissionais,
    client_wallet_ledger: [
      lote('l-3d', C_SEM, U1, 1500, dia(3)),
      lote('l-6d', C_PEQ, U1, 800, dia(6)),
      lote('l-6d-uso', C_PEQ, U1, -300, dia(6), { tx_type: 'debit', reference_ledger_id: 'l-6d', idempotency_key: 'uso-1' }),
      lote('l-5d-zerado', C_GRANDE, U1, 400, dia(5)),
      lote('l-5d-zerado-uso', C_GRANDE, U1, -400, dia(5), { tx_type: 'debit', reference_ledger_id: 'l-5d-zerado', idempotency_key: 'uso-2' }),
      lote('l-10d', C_SEM, U1, 2000, dia(10)),
      lote('l-vencido', C_SEM, U1, 700, dia(-1)),
      lote('l-u2', C_SEM, U2, 9900, dia(2)),
      lote('l-livre', C_SEM, U1, 3000, null, { bucket_type: 'free_credit_non_expiring', tx_type: 'overpayment_credit' })
    ],
    professional_wallet_ledger: [
      { empresa_id: E1, unidade_id: U1, professional_id: ANA, net_cents: '12000' },
      { empresa_id: E1, unidade_id: U1, professional_id: CARLA, net_cents: '3000' },
      { empresa_id: E1, unidade_id: U2, professional_id: BRUNO, net_cents: '88800' }
    ],
    professional_wallet_accounts: [conta(ANA, U1, 12000), conta(BRUNO, U1, 0), conta(CARLA, U1, 3000), conta(BRUNO, U2, 88800)],
    comandos: [], comando_itens: []
  }, () => NOW);
  configurarFluxoFinanceiro(app, { store: flowStore, clock: () => NOW });
  server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  if (server) await new Promise(r => server.close(r));
  delete app.locals.onda05; delete app.locals.saasBusiness;
  clock.definirRelogio(null); setIdentityStore(null); setAuthProvider(null);
});

test('Postgres: os três alertas saem de 4 consultas em lote, em READ ONLY, sem FOR UPDATE nem escrita', async () => {
  const sql = [];
  const client = { async query(text) { const t = String(text).replace(/\s+/g, ' ').trim(); sql.push(t); return { rows: [] }; }, release() {} };
  const store = new PostgresFlowStore({ async connect() { return client; } });
  const r = await carregarAlertasFinanceiros(store, { empresa_id: E1, unidade_id: U1 }, { agora: NOW, verFiadoCashback: true, verRepasse: true });
  assert.match(sql[0], /^start transaction isolation level repeatable read, read only$/i);
  assert.equal(sql[sql.length - 1], 'rollback');
  assert.deepEqual(sql.filter(s => ESCRITA_OU_TRAVA.test(s)), []);
  assert.match(sql[1], /^set local statement_timeout = \d+; set local lock_timeout = \d+$/);
  assert.equal(sql.filter(s => !/^set local /.test(s)).length - 2, 4, 'quatro consultas em lote, sem N+1');
  assert.ok(sql.some(s => /from public\.clientes where empresa_id = \$1 and debt_balance_cents > 0/.test(s)));
  assert.ok(sql.some(s => /c\.bucket_type = 'cashback_expiring'.*c\.expires_at > \$3 and c\.expires_at <= \$4/.test(s)));
  assert.ok(sql.some(s => /left join public\.professional_wallet_accounts a/.test(s)));
  assert.deepEqual(r.fiado_alto, { escopo: 'empresa', total_clientes: 0, total_centavos: '0', acima_limite_count: 0, top: [] });
});

test('gestão: fiado da empresa, cashback até 7 dias e repasse na unidade, sem escrita', async () => {
  const antes = JSON.stringify(flowStore.state);
  const r = await req('/api/cockpit/alertas-financeiros', { actor: 'admin' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const a = r.json.data.alertas_financeiros;
  assert.deepEqual(a.fiado_alto, { escopo: 'empresa', total_clientes: 3, total_centavos: '15000', acima_limite_count: 1, top: [
    { cliente_id: C_GRANDE, nome: 'Grande', debt_balance_cents: '9000', credit_limit_cents: '20000' },
    { cliente_id: C_ACIMA, nome: 'Acima', debt_balance_cents: '5000', credit_limit_cents: '5000' },
    { cliente_id: C_PEQ, nome: 'Pequeno', debt_balance_cents: '1000', credit_limit_cents: '0' }
  ] }, 'sem o inativo e sem a outra empresa');
  assert.deepEqual(a.cashback_expirando, { escopo: 'unidade', janela_dias: 7, total_clientes: 2, total_centavos: '2000',
    proximo_vencimento: dia(3), top: [
      { cliente_id: C_SEM, nome: 'Sem Fiado', valor_centavos: '1500', expires_at: dia(3) },
      { cliente_id: C_PEQ, nome: 'Pequeno', valor_centavos: '500', expires_at: dia(6) }
    ] }, 'fora: 10 dias, vencido, zerado, crédito livre e a outra unidade');
  assert.deepEqual(a.passivo_repasse, { escopo: 'unidade', total_profissionais: 2, total_centavos: '15000', top: [
    { professional_id: ANA, nome: 'Ana', available_balance_cents: '12000' },
    { professional_id: CARLA, nome: 'Carla', available_balance_cents: '3000' }
  ] }, 'fora: saldo zero e a conta da outra unidade');
  assert.equal(JSON.stringify(flowStore.state), antes, 'nada gravado');
});

test('recepção vê fiado e cashback, mas não o repasse; profissional recebe 403 sem dado algum', async () => {
  const rec = await req('/api/cockpit/alertas-financeiros', { actor: 'recepcao' });
  assert.equal(rec.status, 200);
  assert.ok(rec.json.data.alertas_financeiros.fiado_alto);
  assert.ok(rec.json.data.alertas_financeiros.cashback_expirando);
  assert.equal(rec.json.data.alertas_financeiros.passivo_repasse, null);
  assert.ok(!JSON.stringify(rec.json).includes('12000'), 'nenhum saldo da equipe');
  const prof = await req('/api/cockpit/alertas-financeiros', { actor: 'prof1' });
  assert.equal(prof.status, 403);
  assert.ok(!/9000|15000|1500|12000/.test(JSON.stringify(prof.json)), 'nenhum dado financeiro no 403');
});

test('sem unidade em uso: só o fiado da empresa; os blocos da unidade vêm null', async () => {
  const r = await req('/api/cockpit/alertas-financeiros', { actor: 'admin', unidade: null });
  assert.equal(r.status, 200);
  assert.equal(r.json.data.unidade_id, null);
  assert.equal(r.json.data.alertas_financeiros.fiado_alto.total_centavos, '15000');
  assert.equal(r.json.data.alertas_financeiros.cashback_expirando, null);
  assert.equal(r.json.data.alertas_financeiros.passivo_repasse, null);
});

test('parâmetro na query (ex.: empresa_id ou unidade_id) é recusado: o escopo vem só da sessão', async () => {
  assert.equal((await req('/api/cockpit/alertas-financeiros?empresa_id=' + E2, { actor: 'admin' })).status, 422);
  assert.equal((await req('/api/cockpit/alertas-financeiros?unidade_id=' + U2, { actor: 'admin' })).status, 422);
});
