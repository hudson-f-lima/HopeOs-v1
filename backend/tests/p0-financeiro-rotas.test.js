// P0 financeira, rotas com o banco em memória (Blueprint 6.0 E03/E10): recepção sem acesso financeiro,
// isolamento entre empresas e o mesmo número do motor puro na rota. Ledger da p0-financeiro-fixture.js.
// Empresa B: uma comanda de 77.700 (serviço do Zeca) em 05/11, que A nunca pode ver.
process.env.API_ACCESS_TOKEN = process.env.API_ACCESS_TOKEN || 'legacy-p0-financeiro';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const clock = require('../src/config/clock');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');
const { previewCheckout } = require('../src/engines/FinanceEngine');
const { createAppError } = require('../src/errors');
const F = require('./p0-financeiro-fixture');
const { app } = require('../src/app');

const UNIT = 'f0000000-0000-4000-8000-00000000f0c1';
const U = { admin: 'c0000000-0000-4000-8000-00000000f001', recep: 'c0000000-0000-4000-8000-00000000f002', prof: 'c0000000-0000-4000-8000-00000000f003', adminB: 'c0000000-0000-4000-8000-00000000f004' };
setIdentityStore(createMemoryIdentityStore({
  app_users: Object.values(U).map(id => ({ id, email: `${id}@t`, nome: id, ativo: true })),
  unidades: [{ id: UNIT, empresa_id: F.E, nome: 'U', ativo: true }],
  empresa_memberships: [
    { id: 'm1', empresa_id: F.E, user_id: U.admin, role: 'admin', status: 'ativo' },
    { id: 'm2', empresa_id: F.E, user_id: U.recep, role: 'recepcao', status: 'ativo' },
    { id: 'm3', empresa_id: F.E, user_id: U.prof, role: 'profissional', status: 'ativo', profissional_id: F.P1 },
    { id: 'm4', empresa_id: F.EB, user_id: U.adminB, role: 'admin', status: 'ativo' }
  ],
  membership_units: ['m2', 'm3'].map(membership_id => ({ membership_id, unit_id: UNIT }))
}));
const tokens = { 'h.admin.s': U.admin, 'h.recep.s': U.recep, 'h.prof.s': U.prof, 'h.adminb.s': U.adminB };
setAuthProvider({ async getUser(t) { if (!tokens[t]) throw createAppError('UNAUTHENTICATED', 'x', 401); return { id: tokens[t] }; } });

const a = F.cenarioPrincipal();
const b = F.novoBanco(F.EB);
F.gravarVenda(b, { id: 'KB', data: '2026-11-05', itens: [F.servico('SB', F.PB, 77700, { pct: 40 })], payments: [{ formaCode: 'pix', valorCentavos: 77700 }] });
const juntar = t => a[t].concat(b[t]);
const TABELAS = ['comandos', 'comando_itens', 'comando_gorjetas', 'comando_pagamentos', 'caixa_movimentos', 'comanda_estornos', 'comanda_estorno_itens', 'comanda_estorno_gorjetas', 'comanda_estorno_pagamentos', 'produtos'];
installMemoryBackend({
  empresas: [{ id: F.E, nome: 'A' }, { id: F.EB, nome: 'B' }],
  profissionais: [{ id: F.P1, empresa_id: F.E, nome: 'Ana', ativo: true }, { id: F.P2, empresa_id: F.E, nome: 'Bia', ativo: true }, { id: F.PB, empresa_id: F.EB, nome: 'Zeca', ativo: true }],
  formas_pagamento: F.FORMAS.map(f => ({ ...f, empresa_id: F.E })).concat(F.FORMAS.map(f => ({ ...f, empresa_id: F.EB }))),
  ...Object.fromEntries(TABELAS.map(t => [t, juntar(t)]))
});
clock.definirRelogio(() => new Date('2026-11-29T15:00:00Z')); // 12h em São Paulo

let server; let base;
test.before(async () => { server = http.createServer(app); await new Promise(r => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());
const get = (p, token = 'h.admin.s') => new Promise((resolve, reject) => {
  http.get(base + p, { headers: token ? { authorization: `Bearer ${token}` } : {} }, res => {
    let raw = ''; res.on('data', c => { raw += c; });
    res.on('end', () => { let data = null; try { data = JSON.parse(raw); } catch (_) {} resolve({ status: res.statusCode, data }); });
  }).on('error', reject);
});

const FINANCEIRAS = ['/api/financeiro/resumo', '/api/snapshot', '/api/cockpit', '/api/cockpit/composicao', '/api/cockpit/desempenho', '/api/cockpit/ritmo',
  '/api/relatorios/cota-parte?mes=2026-11', '/api/relatorios/servicos-prestados?mes=2026-11', '/api/insights/margin', '/api/insights/cashflow',
  `/api/relatorios/meus-ganhos?mes=2026-11&profissionalId=${F.P1}`, `/api/comissoes/pagamentos?profissionalId=${F.P1}`, '/api/assinaturas/relatorio?mes=2026-11'];

test('H01 recepção sem acesso financeiro: 403 em todas as rotas de valores; o admin recebe 200 (controle negativo)', async () => {
  for (const p of FINANCEIRAS) {
    assert.equal((await get(p, 'h.recep.s')).status, 403, p);
    assert.equal((await get(p, 'h.admin.s')).status, 200, p);
  }
});

test('H02 recepção no /dashboard: só o indicador operacional, nenhum valor em centavos', async () => {
  const r = await get('/api/dashboard', 'h.recep.s');
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.data.data), ['kpis']);
  assert.ok(!/Centavos/.test(JSON.stringify(r.data)));
});

test('H03 recepção confere o caixa do dia às cegas (D-099): sem recebido nem taxa; o admin recebe os dois (controle negativo)', async () => {
  const r = await get('/api/caixa/fechamento?data=2026-11-10', 'h.recep.s');
  assert.equal(r.status, 200);
  assert.equal(r.data.data.contagemCega, true);
  assert.deepEqual([r.data.data.totalBrutoCentavos, r.data.data.taxaTotalCentavos], [undefined, undefined]);
  const g = await get('/api/caixa/fechamento?data=2026-11-10');
  assert.deepEqual([g.data.data.totalBrutoCentavos, g.data.data.taxaTotalCentavos], [20000, 450]);
});

test('H04 isolamento: empresa B só vê o dela em resumo, cota-parte e desempenho; empresa_id na query é ignorado', async () => {
  const resumoB = await get(`/api/financeiro/resumo?empresa_id=${F.E}`, 'h.adminb.s');
  assert.deepEqual([resumoB.data.data.totals.itensLiquidosCentavos, resumoB.data.data.totals.comandos], [77700, 1]);
  const cotaB = await get(`/api/relatorios/cota-parte?mes=2026-11&empresa_id=${F.E}`, 'h.adminb.s');
  assert.equal(cotaB.data.data.valorItensCentavos, 77700);
  assert.ok(!/Ana|Bia/.test(JSON.stringify(cotaB.data)));
  const cotaA = await get(`/api/relatorios/cota-parte?mes=2026-11&empresa_id=${F.EB}`, 'h.admin.s');
  assert.equal(cotaA.data.data.valorItensCentavos, 11000);
  // Profissional de A pedido pela empresa B: 404 (não confirma que existe).
  assert.equal((await get(`/api/relatorios/meus-ganhos?mes=2026-11&profissionalId=${F.P1}`, 'h.adminb.s')).status, 404);
});

test('H05 profissional só vê os próprios ganhos: o id da colega na query é ignorado (recebe os dele); extrato do contador, 403', async () => {
  const meu = await get('/api/relatorios/meus-ganhos?mes=2026-11', 'h.prof.s');
  assert.equal(meu.status, 200);
  assert.equal(meu.data.data.totalCentavos, 1604);
  const colega = await get(`/api/relatorios/meus-ganhos?mes=2026-11&profissionalId=${F.P2}`, 'h.prof.s');
  assert.deepEqual([colega.status, colega.data.data.totalCentavos, colega.data.data.nome], [200, 1604, 'Ana'], 'nunca os 3.140 da Bia');
  assert.equal((await get('/api/relatorios/servicos-prestados?mes=2026-11', 'h.prof.s')).status, 403);
});

test('H06 rota = motor puro: desempenho de novembro fecha a ponte em zero com parte do salão 4.256, a mesma da cota-parte (D-101)', async () => {
  const d = (await get('/api/cockpit/desempenho?inicio=2026-11-01&fim=2026-11-29')).data.data.resultadoFinanceiro;
  assert.deepEqual([d.faturamentoCentavos, d.parteSalaoCentavos, d.comissoesCentavos, d.taxasItensCentavos, d.custoProdutosVendidosCentavos, d.diferencaConciliacaoCentavos, d.outraDiferencaCentavos, d.taxaGorjetaEstornadaCentavos],
    [11000, 4256, 3766, 578, 2400, 0, 0, 15]);
  const c = (await get('/api/relatorios/cota-parte?mes=2026-11')).data.data;
  assert.equal(c.cotaParteSalaoCentavos, 4256);
});

test('H07 [INCONSISTENTE] banco em memória grava o cabeçalho da comanda sem as colunas que a RPC 002 grava (taxa dos itens, custo, desconto)', async () => {
  installMemoryBackend({ empresas: [{ id: F.E, nome: 'A' }], produtos: [] });
  const preview = previewCheckout({ itens: [F.servico('S1', F.P1, 10000, { pct: 40 })], payments: [{ formaCode: 'credito', valorCentavos: 10000 }], formasPagamento: F.FORMAS, descontoCentavos: 0 });
  const repo = new SupabaseRepository(F.E);
  const r = await repo.saveCheckoutClose({ payload: { data: '2026-11-10' }, preview });
  const [cab] = await repo.list('comandos', { empresa_id: F.E, id: r.comandoId });
  assert.equal(cab.taxa_total_centavos, 300);
  for (const coluna of ['taxa_servico_centavos', 'taxa_gorjeta_centavos', 'total_custo_produtos_centavos', 'desconto_centavos']) {
    assert.ok(!(coluna in cab), `${coluna} ausente no banco em memória (a 002 grava)`);
  }
});
