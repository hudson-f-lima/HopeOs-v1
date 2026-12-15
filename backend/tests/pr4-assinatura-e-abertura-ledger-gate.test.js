// PR 4 da saída App Barber (D-137/D-140, zero migration): comissão de assinatura LIBERADA no ledger
// profissional e saldo de abertura (opening_balance) com quadro de corte somente leitura.
// Relógio e fixtures fixos; valores calculados à mão.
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
const clock = require('../src/config/clock');

// 2026-07-22 15:00 UTC = 12:00 em São Paulo. Ciclo de junho (01–30/06) liberado em 01/07; julho, previsto.
const NOW = Date.parse('2026-07-22T15:00:00Z');
const E1 = randomUUID();
const E2 = randomUUID();
const U1 = randomUUID();
const U2 = randomUUID();
const U3 = randomUUID();
const PROF1 = randomUUID();
const PROF2 = randomUUID();
const PROF3 = randomUUID();
const PROF_B = randomUUID();
const PLANO = randomUUID();
const PLANO_B = randomUUID();
const A1 = randomUUID(); // junho pago e liberado (rateio 50% de 12000 = 6000): Ana 2 usos, Bruno 1 uso
const A2 = randomUUID(); // junho com uso e sem cobrança: aguardando pagamento
const A3 = randomUUID(); // junho pago com 0%: comissão zero
const A4 = randomUUID(); // junho pago sem regra gravada: provisória
const B1 = randomUUID(); // empresa B com duas unidades ativas: sem unidade atribuível
const USO_BRUNO = randomUUID();
const users = { admin: randomUUID(), adminB: randomUUID(), gestorSelf: randomUUID(), recepcao: randomUUID(), prof1: randomUUID() };
const NOMES = ['Ana', 'Bruno', 'Caio', 'Duda', 'Cliente'];

let server;
let base;
let flowStore;
let agora = NOW;
const usosEstornos = [];
const cobrancas = [];
const usos = [];
const A5 = randomUUID(); // cadastrado depois do corte do Caio, liberado em 01/07: absorvido pela abertura

async function req(path, { actor, method = 'GET', body, unidade } = {}) {
  const r = await fetch(base + path, {
    method,
    headers: {
      ...(actor ? { authorization: `Bearer h.${actor}.s` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(unidade ? { 'x-unidade-id': unidade } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: r.status, json: await r.json() };
}

const ledger = pid => (flowStore.state.professional_wallet_ledger || []).filter(r => r.professional_id === pid);
const assinaturaRows = pid => ledger(pid).filter(r => r.source_type === 'subscription_cycle');
const soma = rows => rows.reduce((t, r) => t + BigInt(r.net_cents), 0n);
const conta = pid => (flowStore.state.professional_wallet_accounts || []).find(a => a.professional_id === pid);
const sincronizar = (key, actor = 'admin', unidade) => req('/api/contas/equipe/assinaturas/sincronizar', {
  actor, method: 'POST', body: { idempotencyKey: key }, unidade
});
const abrir = (pid, valor, ref, key, actor = 'admin', extra = {}) => req(`/api/contas/equipe/${pid}/saldo-abertura`, {
  actor, method: 'POST', body: { valorCentavos: valor, referenciaCorte: ref, idempotencyKey: key, ...extra }
});

const cobranca = (assinatura, extra = {}) => ({
  id: randomUUID(), empresa_id: E1, assinatura_id: assinatura, ciclo_inicio: '2026-06-01', estado: 'paga',
  pago_em: '2026-06-01T12:00:00Z', valor_centavos: 12000, forma: 'pix',
  comissao_regra: 'rateio', comissao_percentual: 50, comissao_fixa_centavos: null, taxa_pct: 0, taxa_fixa_centavos: 0, ...extra
});
const uso = (assinatura, pid, data, ciclo = '2026-06-01', extra = {}) => ({
  id: randomUUID(), empresa_id: E1, assinatura_id: assinatura, profissional_id: pid, tipo: 'coberto',
  ciclo_inicio: ciclo, data, valor_tabela_centavos: 5000, ...extra
});

before(async () => {
  clock.definirRelogio(() => new Date(agora));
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
  const unidades = [
    { id: U1, empresa_id: E1, nome: 'Matriz', ativo: true },
    { id: U2, empresa_id: E2, nome: 'Filial B', ativo: true },
    { id: U3, empresa_id: E2, nome: 'Filial C', ativo: true }
  ];
  setIdentityStore(createMemoryIdentityStore({
    app_users: Object.values(users).map(id => ({ id, ativo: true })),
    empresas: [{ id: E1, nome: 'Salao A' }, { id: E2, nome: 'Salao B' }],
    unidades,
    empresa_memberships: memberships,
    membership_units: [{ membership_id: mRec, unit_id: U1 }, { membership_id: mProf, unit_id: U1 }]
  }));
  const profissionais = [
    { id: PROF1, empresa_id: E1, nome: 'Ana', ativo: true },
    { id: PROF2, empresa_id: E1, nome: 'Bruno', ativo: true },
    { id: PROF3, empresa_id: E1, nome: 'Caio', ativo: true },
    { id: PROF_B, empresa_id: E2, nome: 'Duda', ativo: true }
  ];
  const planoBase = { periodicidade: 'mensal', comissao_regra: 'rateio', comissao_percentual: 50, preco_centavos: 12000 };
  cobrancas.push(
    cobranca(A1),
    cobranca(A1, { ciclo_inicio: '2026-07-01', pago_em: '2026-07-01T12:00:00Z' }), // julho: prevista até 01/08
    cobranca(A3, { comissao_percentual: 0 }),
    cobranca(A4, { comissao_regra: null, comissao_percentual: null, taxa_pct: null, taxa_fixa_centavos: null }),
    { ...cobranca(B1), empresa_id: E2 }
  );
  usos.push(
    uso(A1, PROF1, '2026-06-05'), uso(A1, PROF1, '2026-06-10'), { ...uso(A1, PROF2, '2026-06-12'), id: USO_BRUNO },
    uso(A1, PROF1, '2026-07-05', '2026-07-01'),
    uso(A2, PROF2, '2026-06-15'),
    uso(A3, PROF3, '2026-06-16'),
    uso(A4, PROF1, '2026-06-17'),
    { ...uso(B1, PROF_B, '2026-06-18'), empresa_id: E2 }
  );
  installMemoryBackend({
    empresas: [{ id: E1, nome: 'Salao A' }, { id: E2, nome: 'Salao B' }],
    unidades,
    profissionais,
    assinatura_planos: [{ id: PLANO, empresa_id: E1, nome: 'Plano', ...planoBase }, { id: PLANO_B, empresa_id: E2, nome: 'Plano B', ...planoBase }],
    assinaturas: [A1, A2, A3, A4, A5].map(id => ({ id, empresa_id: E1, plano_id: PLANO, cliente_id: randomUUID(), inicio: '2026-06-01', status: 'ativa' }))
      .concat([{ id: B1, empresa_id: E2, plano_id: PLANO_B, cliente_id: randomUUID(), inicio: '2026-06-01', status: 'ativa' }]),
    assinatura_cobrancas: cobrancas,
    assinatura_usos: usos,
    assinatura_usos_estornos: usosEstornos,
    formas_pagamento: [{ id: randomUUID(), empresa_id: E1, code: 'pix', dias_recebimento: 0 }, { id: randomUUID(), empresa_id: E2, code: 'pix', dias_recebimento: 0 }]
  });
  flowStore = new MemoryFlowStore({
    empresas: [{ id: E1 }, { id: E2 }],
    unidades,
    empresa_memberships: memberships.map(({ empresa_id, user_id }) => ({ empresa_id, user_id })),
    profissionais,
    professional_wallet_accounts: [],
    professional_wallet_ledger: [],
    professional_settlement_batches: [],
    cash_flow_ledger: []
  }, () => agora);
  configurarFluxoFinanceiro(app, { store: flowStore, clock: () => agora });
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

test('assinatura: só ciclo liberado entra no ledger, com o valor do motor, sem zero e sem duplicar', async () => {
  const r = await sincronizar('sync-1');
  assert.equal(r.status, 201, JSON.stringify(r.json));
  // Junho A1: 50% de 12000 = 6000; rateio 2:1 → Ana 4000, Bruno 2000. Julho previsto, A2 aguardando, A3 zero.
  assert.deepEqual(r.json.data.lancados.map(l => [l.professional_id, l.net_cents]).sort(),
    [[PROF1, '4000'], [PROF2, '2000']].sort());
  assert.deepEqual(r.json.data.exceptions, [{ assinatura_id: A4, ciclo_inicio: '2026-06-01', code: 'REGRA_PROVISORIA' }]);
  assert.equal(soma(assinaturaRows(PROF1)), 4000n);
  assert.equal(soma(assinaturaRows(PROF2)), 2000n);
  assert.equal(ledger(PROF3).length, 0, 'comissão zero não gera lançamento');
  for (const row of [...assinaturaRows(PROF1), ...assinaturaRows(PROF2)]) {
    assert.equal(row.tax_classification, 'partner_quota');
    assert.equal(row.source_id, `${A1}:2026-06-01`);
    assert.equal(row.unidade_id, U1);
  }
  // Conta atualizada na mesma transação (dual-write até a PR 5).
  assert.equal(conta(PROF1).available_balance_cents, '4000');
  assert.equal(conta(PROF2).available_balance_cents, '2000');
  // Replay (outra chave, mesmo estado): nada novo.
  const replay = await sincronizar('sync-2');
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.json.data.lancados, []);
  assert.equal(assinaturaRows(PROF1).length + assinaturaRows(PROF2).length, 2);
});

test('uso estornado depois da liberação vira lançamento compensatório (D-013), nunca edição', async () => {
  const antes = JSON.stringify(flowStore.state.professional_wallet_ledger);
  usosEstornos.push({ id: randomUUID(), empresa_id: E1, uso_id: USO_BRUNO });
  const r = await sincronizar('sync-3');
  assert.equal(r.status, 201, JSON.stringify(r.json));
  // Sem o uso do Bruno, os 6000 ficam com Ana: +2000 para Ana, −2000 para Bruno.
  assert.deepEqual(r.json.data.lancados.map(l => [l.professional_id, l.net_cents]).sort(),
    [[PROF1, '2000'], [PROF2, '-2000']].sort());
  assert.equal(soma(assinaturaRows(PROF1)), 6000n);
  assert.equal(soma(assinaturaRows(PROF2)), 0n);
  assert.equal(conta(PROF2).available_balance_cents, '0');
  // As linhas antigas continuam idênticas (append-only).
  for (const old of JSON.parse(antes)) {
    assert.deepEqual(flowStore.state.professional_wallet_ledger.find(x => x.id === old.id), old);
  }
  assert.deepEqual((await sincronizar('sync-4')).json.data.lancados, []);
});

test('empresa com mais de uma unidade ativa: ciclo liberado vira exceção, nada é lançado', async () => {
  const r = await sincronizar('sync-b', 'adminB', U2);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.data.lancados, []);
  assert.deepEqual(r.json.data.exceptions, [{ assinatura_id: B1, ciclo_inicio: '2026-06-01', code: 'UNIDADE_NAO_ATRIBUIDA' }]);
  assert.equal(ledger(PROF_B).length, 0);
  const corte = await req('/api/contas/equipe/corte', { actor: 'adminB', unidade: U2 });
  assert.equal(corte.status, 200);
  const linha = corte.json.data.linhas.find(l => l.profissional_id === PROF_B);
  assert.equal(linha.status, 'UNIDADE_NAO_ATRIBUIDA');
  assert.equal(linha.opening_balance_sugerido_centavos, null);
});

test('quadro de corte: legado − ledger por profissional, somente leitura e sem PII', async () => {
  const antes = JSON.stringify(flowStore.state);
  const r = await req('/api/contas/equipe/corte', { actor: 'admin' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const porProf = new Map(r.json.data.linhas.map(l => [l.profissional_id, l]));
  // Legado (empresa) = comissão de assinatura liberada, provisória incluída: Ana 6000 (A1) + 6000 (A4, provisória,
  // fora do ledger) = 12000; Bruno 0 (uso estornado); Caio 0 (0%). Sugerido = legado − ledger.
  assert.deepEqual(porProf.get(PROF1), { profissional_id: PROF1, legado_centavos: '12000', ledger_centavos: '6000', opening_balance_sugerido_centavos: '6000', status: 'CONFERIR' });
  assert.deepEqual(porProf.get(PROF2), { profissional_id: PROF2, legado_centavos: '0', ledger_centavos: '0', opening_balance_sugerido_centavos: '0', status: 'CONFERIR' });
  assert.deepEqual(porProf.get(PROF3), { profissional_id: PROF3, legado_centavos: '0', ledger_centavos: '0', opening_balance_sugerido_centavos: '0', status: 'CONFERIR' });
  assert.equal(porProf.has(PROF_B), false, 'outra empresa fora do quadro');
  assert.equal(r.json.data.escopo_legado, 'empresa');
  const texto = JSON.stringify(r.json);
  for (const nome of NOMES) assert.equal(texto.includes(nome), false, `sem PII: ${nome}`);
  assert.equal(JSON.stringify(flowStore.state), antes, 'GET não escreve');
  assert.equal((await req('/api/contas/equipe/corte?empresa_id=' + E2, { actor: 'admin' })).status, 422);
  assert.equal((await req('/api/contas/equipe/corte', { actor: 'recepcao' })).status, 403);
});

test('saldo de abertura: credita ledger e conta, uma vez por conta, idempotente e auditado sem texto livre', async () => {
  const r = await abrir(PROF3, -1500, 'corte-2026-07', 'ab-caio');
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal(r.json.data.entry.tax_classification, 'opening_balance');
  assert.equal(r.json.data.entry.net_cents, '-1500');
  assert.equal(soma(ledger(PROF3)), -1500n);
  assert.equal(conta(PROF3).available_balance_cents, '-1500');
  // Replay: mesma resposta, sem nova linha nem novo evento.
  const replay = await abrir(PROF3, -1500, 'corte-2026-07', 'ab-caio');
  assert.equal(replay.status, 200);
  assert.equal(replay.json.data.idempotent, true);
  assert.equal(ledger(PROF3).length, 1);
  assert.equal((await abrir(PROF3, -1500, 'corte-outro', 'ab-caio')).json.error.code, 'IDEMPOTENCY_CONFLICT');
  // Segunda abertura na mesma conta, com outra chave: 409.
  const dup = await abrir(PROF3, 700, 'corte-2026-07', 'ab-caio-2');
  assert.equal(dup.status, 409);
  assert.equal(dup.json.error.code, 'OPENING_BALANCE_ALREADY_EXISTS');
  assert.equal(ledger(PROF3).length, 1);
  // Outra conta aceita.
  assert.equal((await abrir(PROF2, 2500, 'corte-2026-07', 'ab-bruno')).status, 201);
  const eventos = flowStore.state.domain_events.filter(e => e.event_type === 'equipe.saldo_abertura_lancado');
  assert.equal(eventos.length, 2);
  for (const e of eventos) {
    assert.deepEqual(Object.keys(e.payload_json).sort(), ['actor_user_id', 'amount_cents', 'ledger_id', 'professional_id']);
    assert.equal(e.payload_json.actor_user_id, users.admin);
    assert.equal(e.unidade_id, U1);
  }
  assert.deepEqual(eventos.map(e => e.payload_json.amount_cents).sort(), ['-1500', '2500']);
  // Quadro reflete a abertura e deixa de sugerir valor.
  const corte = await req('/api/contas/equipe/corte', { actor: 'admin' });
  const caio = corte.json.data.linhas.find(l => l.profissional_id === PROF3);
  assert.deepEqual([caio.ledger_centavos, caio.status, caio.opening_balance_sugerido_centavos], ['-1500', 'ABERTURA_JA_LANCADA', null]);
});

test('saldo de abertura: validação, RBAC, próprio dinheiro e isolamento por empresa', async () => {
  const n = () => flowStore.state.professional_wallet_ledger.length;
  const antes = n();
  assert.equal((await abrir(PROF1, 100, 'corte-x', 'v-sem-token', null)).status, 401);
  assert.equal((await abrir(PROF1, 100, 'corte-x', 'v-rec', 'recepcao')).status, 403);
  assert.equal((await abrir(PROF1, 100, 'corte-x', 'v-prof', 'prof1')).status, 403);
  const proprio = await abrir(PROF1, 100, 'corte-x', 'v-gestor', 'gestorSelf');
  assert.equal(proprio.status, 403);
  assert.equal(proprio.json.error.code, 'OWN_MONEY_FORBIDDEN');
  assert.equal((await req(`/api/contas/equipe/${PROF1}/saldo-abertura`, {
    actor: 'adminB', unidade: U2, method: 'POST', body: { valorCentavos: 100, referenciaCorte: 'corte-x', idempotencyKey: 'v-b' }
  })).status, 404);
  const zero = await abrir(PROF1, 0, 'corte-x', 'v-zero');
  assert.equal(zero.status, 422);
  assert.equal((await abrir(PROF1, 1.5, 'corte-x', 'v-frac')).status, 422);
  assert.equal((await abrir(PROF1, 100, 'Ajuste combinado com a Ana', 'v-livre')).status, 422);
  assert.equal((await abrir(PROF1, 100, 'corte-x', undefined)).status, 422);
  const corpo = await abrir(PROF1, 100, 'corte-x', 'v-emp', 'admin', { empresa_id: E2 });
  assert.equal(corpo.status, 422);
  assert.equal((await sincronizar(undefined)).status, 422);
  assert.equal((await sincronizar('v-sync-rec', 'recepcao')).status, 403);
  assert.equal(n(), antes, 'nenhuma recusa escreve');
});

test('corte: abertura absorve ciclo liberado até o dia dela; ciclo liberado depois entra no ledger', async () => {
  // Ana abre com o sugerido (6000 da A4 provisória). A5 do Caio (liberada 01/07, antes da abertura dele em 22/07)
  // aparece depois: absorvida, sem lançamento. Em 02/08 o julho da A1 libera (01/08): Ana recebe 6000.
  assert.equal((await abrir(PROF1, 6000, 'corte-2026-07', 'ab-ana')).status, 201);
  cobrancas.push(cobranca(A5));
  usos.push(uso(A5, PROF3, '2026-06-20'));
  const a = await sincronizar('sync-5');
  assert.equal(a.status, 200, JSON.stringify(a.json));
  assert.deepEqual(a.json.data.lancados, []);
  assert.deepEqual(a.json.data.absorvidos, [{ assinatura_id: A5, ciclo_inicio: '2026-06-01', professional_id: PROF3 }]);
  assert.equal(assinaturaRows(PROF3).length, 0);
  agora = Date.parse('2026-08-02T15:00:00Z');
  try {
    const b = await sincronizar('sync-6');
    assert.equal(b.status, 201, JSON.stringify(b.json));
    assert.deepEqual(b.json.data.lancados.map(l => [l.assinatura_id, l.ciclo_inicio, l.professional_id, l.net_cents]),
      [[A1, '2026-07-01', PROF1, '6000']]);
    // Ledger da Ana = 6000 (junho) + 6000 (abertura) + 6000 (julho) = 18000; conta igual.
    assert.equal(soma(ledger(PROF1)), 18000n);
    assert.equal(conta(PROF1).available_balance_cents, '18000');
  } finally {
    agora = NOW;
  }
});
