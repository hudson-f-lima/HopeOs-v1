// Hotfix H Gate: fechamento da comanda -> professional_wallet_ledger na mesma transação,
// gorjeta espelhada uma vez (order_tips + tip_exempt), replay idempotente, rollback do Postgres
// quando o ledger falha, plano fora da vitrine no balcão (gestão sim, recepção 403) e leitura de
// 2.000 clientes sintéticos. HTTP real contra o app; banco, identidade e fluxo financeiro em memória.
// Relógio fixo: 2026-11-17 15:00Z (terça, 12h em America/Sao_Paulo).
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { performance } = require('node:perf_hooks');
const { env } = require('../src/config/env');
const clock = require('../src/config/clock');
const { app } = require('../src/app');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { createAppError } = require('../src/errors');
const { MemoryFlowStore, PostgresFlowStore } = require('../src/repositories/FlowStore');
const { configurarFluxoFinanceiro } = require('../src/services/configurarFluxoFinanceiro');
const { fecharComLedger, lancarFechamentoNoLedger } = require('../src/flow/FechamentoLedger');
const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');
// Antes do installMemoryBackend: a versão real (Postgres) da gravação, usada no H04.
const saveCheckoutCloseReal = SupabaseRepository.prototype.saveCheckoutClose;

const AGORA = new Date('2026-11-17T15:00:00Z');
const A = env.DEFAULT_EMPRESA_ID;
const UNIT = 'f0000000-0000-4000-8000-000000000001';
const CORTE = 'b0000000-0000-4000-8000-000000000001';
const ANA = 'a0000000-0000-4000-8000-0000000000a1';
const BRUNO = 'a0000000-0000-4000-8000-0000000000a2';
const CLI1 = 'd0000000-0000-4000-8000-0000000000a1';
const FORA = 'f0000000-0000-4000-8000-0000000000f1';
const ADMIN = 'c0000000-0000-4000-8000-0000000000a1';
const RECEP = 'c0000000-0000-4000-8000-0000000000a2';
const BARBEIRO = 'c0000000-0000-4000-8000-0000000000a3';
const tokens = { 'h.admin.a': ADMIN, 'h.recep.a': RECEP, 'h.barbeiro.a': BARBEIRO };

let server;
let base;
let db;
let flow;

async function req(method, url, { token, body } = {}) {
  const r = await fetch(base + url, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const raw = await r.text();
  let data = null; try { data = JSON.parse(raw); } catch (_) { /* vazio */ }
  return { status: r.status, data, raw };
}
const code = r => r.data && r.data.error && r.data.error.code;
const ledger = () => flow.state.professional_wallet_ledger || [];
const tips = () => flow.state.order_tips || [];
const doComando = (rows, id, campo = 'comando_id') => rows.filter(r => r[campo] === id);

// Corte R$ 60,00 com 40% de cota-parte e Pix sem taxa: cota-parte da Ana = 6000 × 40% = 2400.
// Gorjeta de R$ 10,00 pelo Pix sem taxa, regra automática, um só profissional: líquida 1000.
// Pagamento = 6000 + 1000 = 7000.
const fechamento = (idempotencyKey, extra = {}) => ({
  idempotencyKey,
  itens: [{ tipo: 'servico', servicoId: CORTE, profissionalId: ANA }],
  payments: [{ formaCode: 'pix', valorCentavos: 7000 }],
  gorjetaCentavos: 1000,
  ...extra
});

before(async () => {
  clock.definirRelogio(() => AGORA);
  setIdentityStore(createMemoryIdentityStore({
    app_users: [ADMIN, RECEP, BARBEIRO].map(id => ({ id, email: `${id}@t`, nome: id, ativo: true })),
    unidades: [{ id: UNIT, empresa_id: A, nome: 'U', ativo: true }],
    empresa_memberships: [
      { id: 'm1', empresa_id: A, user_id: ADMIN, role: 'admin', status: 'ativo' },
      { id: 'm2', empresa_id: A, user_id: RECEP, role: 'recepcao', status: 'ativo' },
      { id: 'm3', empresa_id: A, user_id: BARBEIRO, role: 'profissional', status: 'ativo', profissional_id: BRUNO }
    ],
    membership_units: [{ membership_id: 'm1', unit_id: UNIT }, { membership_id: 'm2', unit_id: UNIT }, { membership_id: 'm3', unit_id: UNIT }]
  }));
  setAuthProvider({ async getUser(t) { if (!tokens[t]) throw createAppError('UNAUTHENTICATED', 'Credencial ausente ou invalida.', 401); return { id: tokens[t] }; } });
  const clientes = [{ id: CLI1, empresa_id: A, nome: 'Cliente Um', ativo: true }];
  for (let i = 0; i < 2000; i += 1) {
    clientes.push({ id: `d1000000-0000-4000-8000-${String(i).padStart(12, '0')}`, empresa_id: A, nome: `Sintético ${String(i).padStart(4, '0')}`, ativo: true });
  }
  db = installMemoryBackend({
    empresas: [{ id: A, nome: 'Salão Gate H' }],
    unidades: [{ id: UNIT, empresa_id: A, nome: 'U', ativo: true }],
    servicos: [{ id: CORTE, empresa_id: A, nome: 'Corte', valor_centavos: 6000, duracao_min: 30, comissao_pct: 40, ativo: true }],
    profissionais: [
      { id: ANA, empresa_id: A, nome: 'Ana', ativo: true, overrides: {} },
      { id: BRUNO, empresa_id: A, nome: 'Bruno', ativo: true, overrides: {} }
    ],
    formas_pagamento: [{ code: 'pix', empresa_id: A, label: 'Pix', ativo: true, taxa_pct: 0, taxa_fixa_centavos: 0, dias_recebimento: 0 }],
    clientes,
    assinatura_planos: [{ id: FORA, empresa_id: A, nome: 'Plano Conrado', preco_centavos: 9000, periodicidade: 'mensal', tipo_vencimento: 'base_contratacao',
      dia_vencimento: null, cobranca: 'manual', disponivel_venda: false, tolerancia_dias: 7, comissao_regra: 'rateio', comissao_percentual: 50,
      fora_regra_acao: 'cobrar_percentual_consumir', fora_regra_percentual: 50, fora_regra_teto_ciclo: 2, fora_regra_exige_aprovacao: false, arquivado_em: null }],
    assinatura_plano_itens: [], assinatura_plano_profissionais: []
  });
  flow = new MemoryFlowStore({
    empresas: [{ id: A }],
    unidades: [{ id: UNIT, empresa_id: A, ativo: true }],
    profissionais: [{ id: ANA, empresa_id: A, nome: 'Ana', ativo: true }, { id: BRUNO, empresa_id: A, nome: 'Bruno', ativo: true }]
  }, () => AGORA.getTime());
  configurarFluxoFinanceiro(app, { store: flow, clock: () => AGORA.getTime() });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  if (server) await new Promise(r => server.close(r));
  delete app.locals.onda05;
  delete app.locals.saasBusiness;
  clock.definirRelogio(null);
  setIdentityStore(null);
  setAuthProvider(null);
});

let walkIn;
test('H01 comanda sem cliente lança cota-parte e gorjeta no ledger no próprio fechamento', async () => {
  const r = await req('POST', '/checkout/close', { token: 'h.recep.a', body: fechamento('h-walkin-1') });
  assert.equal(r.status, 201, r.raw);
  walkIn = r.data.data.saved.comandoId;
  const [comanda] = doComando(db.comandos, walkIn, 'id');
  assert.equal(comanda.cliente_id ?? null, null);
  const doFechamento = ledger().filter(l => l.idempotency_key.includes(walkIn));
  const quota = doFechamento.filter(l => l.tax_classification === 'partner_quota');
  const gorjeta = doFechamento.filter(l => l.tax_classification === 'tip_exempt');
  assert.deepEqual(quota.map(l => [l.professional_id, String(l.net_cents), l.unidade_id]), [[ANA, '2400', UNIT]]);
  assert.deepEqual(gorjeta.map(l => [l.professional_id, String(l.net_cents)]), [[ANA, '1000']]);
  assert.deepEqual(doComando(tips(), walkIn, 'order_id').map(t => String(t.amount_cents)), ['1000']);
  // Legado mantido de propósito: saldo, relatórios e estorno ainda leem comando_gorjetas (D-137).
  // O ledger espelha exatamente o valor líquido gravado ali; não existe segunda repartição.
  const legado = doComando(db.comando_gorjetas, walkIn);
  assert.deepEqual(legado.map(g => g.valor_liquido_centavos), [1000]);
  const conta = flow.state.professional_wallet_accounts.find(a => a.professional_id === ANA);
  assert.equal(String(conta.available_balance_cents), '3400');
});

test('H02 replay do fechamento e da rota ecossistema não duplica comissão nem gorjeta', async () => {
  const antes = [ledger().length, tips().length];
  const replay = await req('POST', '/checkout/close', { token: 'h.recep.a', body: fechamento('h-walkin-1') });
  assert.equal(replay.status, 201, replay.raw);
  assert.equal(replay.data.data.saved.comandoId, walkIn);
  const eco = await req('POST', '/contas/checkout/ecossistema', { token: 'h.recep.a', body: {
    comandoId: walkIn, idempotencyKey: 'eco:h-walkin-1', gorjetas: [{ profissionalId: ANA, valorCentavos: 1000 }]
  } });
  assert.equal(eco.status, 201, eco.raw);
  assert.equal(eco.data.data.comissoesCredited, 0);
  assert.equal(eco.data.data.gorjetas.jaLancadas, true);
  assert.deepEqual([ledger().length, tips().length], antes);
});

test('H03 falha no ledger em memória desfaz os lançamentos do fluxo (nada parcial)', async () => {
  const comandoId = 'c0000000-0000-4000-8000-00000000f001';
  const seed = {
    empresas: [{ id: A }], unidades: [{ id: UNIT, empresa_id: A, ativo: true }],
    profissionais: [{ id: ANA, empresa_id: A, ativo: true }, { id: BRUNO, empresa_id: A, ativo: true }],
    comandos: [{ id: comandoId, empresa_id: A, status: 'fechado', total_recebido_centavos: 9000, tips_total_cents: '0' }],
    comando_itens: [
      { id: 'i1', empresa_id: A, comando_id: comandoId, profissional_id: ANA, comissao_centavos: 2400 },
      { id: 'i2', empresa_id: A, comando_id: comandoId, profissional_id: BRUNO, comissao_centavos: 1200 }
    ],
    comando_gorjetas: []
  };
  const store = new MemoryFlowStore(seed, () => AGORA.getTime());
  const { ProfessionalAccountService } = require('../src/flow/ProfessionalAccountService');
  const { LedgerService } = require('../src/flow/LedgerService');
  const real = new ProfessionalAccountService({ store, ledger: new LedgerService(store) });
  let chamadas = 0;
  const quebrado = { postLedgerEntry: async (...a) => { chamadas += 1; if (chamadas === 2) throw new Error('LEDGER_FORA'); return real.postLedgerEntry(...a); } };
  await assert.rejects(fecharComLedger(store, {
    persistir: async () => ({ comandoId }),
    lancar: (tx, f) => lancarFechamentoNoLedger({ professionalAccount: quebrado }, { empresa_id: A, unidade_id: UNIT }, f.comandoId, { tx })
  }), /LEDGER_FORA/);
  assert.equal(chamadas, 2, 'o 1º lançamento foi feito antes da falha');
  assert.equal((store.state.professional_wallet_ledger || []).length, 0);
  assert.equal((store.state.professional_wallet_accounts || []).length, 0);
});

test('H04 Postgres: RPC do fechamento e ledger no mesmo BEGIN; ledger falhou -> ROLLBACK, sem COMMIT', async () => {
  const sql = [];
  const client = {
    async query(texto) {
      sql.push(String(texto).trim().split(/\s+/).slice(0, 3).join(' '));
      if (/checkout_close_autoria/.test(texto)) return { rows: [{ data: { idempotent: false, comandoId: 'x' } }] };
      if (/pg_advisory_xact_lock/.test(texto)) throw new Error('LEDGER_INDISPONIVEL');
      return { rows: [] };
    },
    release() {}
  };
  const store = new PostgresFlowStore({ connect: async () => client });
  const { ProfessionalAccountService } = require('../src/flow/ProfessionalAccountService');
  const { LedgerService } = require('../src/flow/LedgerService');
  const pa = new ProfessionalAccountService({ store, ledger: new LedgerService(store) });
  const repo = new SupabaseRepository(A);
  await assert.rejects(fecharComLedger(store, {
    persistir: tx => saveCheckoutCloseReal.call(repo, { payload: { idempotencyKey: 'k' }, resolved: {}, preview: {}, transactionClient: tx.client }),
    lancar: async (tx, f) => {
      // Item com comissão: o 1º postLedgerEntry pede o lock do escopo e falha.
      tx.client.query = (q => async (texto, v) => (/from public\.comando_itens/.test(texto)
        ? { rows: [{ id: 'i1', profissional_id: ANA, comissao_centavos: 2400 }] } : q(texto, v)))(tx.client.query.bind(tx.client));
      return lancarFechamentoNoLedger({ professionalAccount: pa }, { empresa_id: A, unidade_id: UNIT }, f.comandoId, { tx });
    }
  }), /LEDGER_INDISPONIVEL/);
  assert.equal(sql[0], 'begin');
  assert.ok(sql.some(s => s.startsWith('select public.checkout_close_autoria')), sql.join(' | '));
  assert.equal(sql.at(-1), 'rollback');
  assert.ok(!sql.includes('commit'));
});

test('H05 RBAC: barbeiro não fecha comanda de outro; fecha a própria e só credita a si', async () => {
  const alheia = await req('POST', '/checkout/close', { token: 'h.barbeiro.a', body: fechamento('h-barb-alheia') });
  assert.equal(alheia.status, 403, alheia.raw);
  const antes = ledger().length;
  const propria = await req('POST', '/checkout/close', { token: 'h.barbeiro.a', body: fechamento('h-barb-propria', {
    itens: [{ tipo: 'servico', servicoId: CORTE, profissionalId: BRUNO }]
  }) });
  assert.equal(propria.status, 201, propria.raw);
  const novos = ledger().slice(antes);
  assert.deepEqual([...new Set(novos.map(l => l.professional_id))], [BRUNO]);
  assert.deepEqual(novos.map(l => [l.tax_classification, String(l.net_cents)]).sort(), [['partner_quota', '2400'], ['tip_exempt', '1000']]);
  assert.equal(code(await req('POST', '/checkout/close', { body: fechamento('h-sem-token') })), 'UNAUTHENTICATED');
});

test('H06 plano fora da vitrine: gestão contrata no balcão; recepção recebe 403', async () => {
  const recep = await req('POST', '/assinaturas', { token: 'h.recep.a', body: { clienteId: CLI1, planoId: FORA } });
  assert.deepEqual([recep.status, code(recep)], [403, 'PLANO_FORA_DE_VENDA']);
  const gestao = await req('POST', '/assinaturas', { token: 'h.admin.a', body: { clienteId: CLI1, planoId: FORA } });
  assert.equal(gestao.status, 201, gestao.raw);
  assert.equal(gestao.data.data.planoId ?? FORA, FORA);
});

test('H07 base sintética de 2.000 clientes: lista do autocomplete sem degradação crítica', async () => {
  const medidas = [];
  let lidos = 0;
  for (let i = 0; i < 5; i += 1) {
    const t0 = performance.now();
    const r = await req('GET', '/clientes', { token: 'h.recep.a' });
    medidas.push(performance.now() - t0);
    assert.equal(r.status, 200, r.raw);
    lidos = r.data.data.length;
  }
  const mediana = medidas.sort((a, b) => a - b)[2];
  assert.ok(lidos >= 2001, `lidos ${lidos}`);
  assert.ok(mediana < 1500, `mediana ${mediana.toFixed(1)} ms`);
  console.log(`# H07 GET /clientes 2001 registros: mediana ${mediana.toFixed(1)} ms`);
});
