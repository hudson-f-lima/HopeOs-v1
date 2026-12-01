// Saúde financeira Gate (P2, D-105): cascata do faturamento à contribuição antes de despesas sobre a
// fixture da P0 financeira (ledger gravado pelos motores reais), assinatura pela cobrança paga com taxa e
// comissão próprias, taxas por pagador, despesas/tributos/resultado indisponíveis; HTTP com RBAC e tenant.
process.env.API_ACCESS_TOKEN = process.env.API_ACCESS_TOKEN || 'legacy-saude-token';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const assert = require('assert');
const http = require('http');
const clock = require('../src/config/clock');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { computeSaudeFinanceira, MOTIVO_DESPESAS, MOTIVO_TRIBUTOS, MOTIVO_RESULTADO } = require('../src/engines/insights/saudeFinanceira');
const { computeDesempenhoSalao } = require('../src/engines/insights/desempenhoSalao');
const { createAppError } = require('../src/errors');
const F = require('./p0-financeiro-fixture');
const { app } = require('../src/app');

const tests = [];
const test = (n, f) => tests.push({ n, f });
const clonar = x => JSON.parse(JSON.stringify(x));

// Comandas de novembro (fixture P0, conta à mão no cabeçalho dela), de 01 a 29/11:
//   faturamento 26.000 − 15.000 = 11.000; comissões 9.591 − 5.825 = 3.766; taxas dos itens 428 + 150 = 578;
//   custo dos produtos 1.600 + 800 = 2.400; parte do salão 4.256; diferença 0.
//   Taxa das gorjetas vendidas (profissional): 22 + 15 = 37. Taxa da gorjeta devolvida (K4): 15.
//   Recebido: 20.000 + 2.000 + 5.500 − (8.000 + 2.000 + 5.500) = 12.000.
// Assinaturas (pela cobrança paga em novembro):
//   A1 plano rateio 40%, 100,00 no crédito (3% = 300) → líquido 9.700; pool 3.880 dividido 2:1 entre P1 e P2.
//   A2 mesmo plano, 50,00 no Pix, sem atendimento → comissão 0 (o pool de 2.000 fica com o salão).
//   A3 plano "tabela", 150,00 no Pix, 1 atendimento de 100,00 de tabela no item K1-i1 (40%) → comissão 4.000.
//   Outubro (A1, 05/10) fica fora. Bruto 30.000; taxa 300; líquido 29.700; comissão 7.880; margem 21.820.
// Contribuição = 4.256 + 21.820 = 26.076. Receita total = 11.000 + 30.000 = 41.000 → 63,6%.
const db = F.cenarioPrincipal();
const PLANOS = [
  { id: 'PLR', empresa_id: F.E, nome: 'Clube', periodicidade: 'mensal', preco_centavos: 10000, comissao_regra: 'rateio', comissao_percentual: 40, comissao_fixa_centavos: null },
  { id: 'PLT', empresa_id: F.E, nome: 'Tabela', periodicidade: 'mensal', preco_centavos: 15000, comissao_regra: 'tabela', comissao_percentual: null, comissao_fixa_centavos: null }
];
const ASSINATURAS = [
  { id: 'A1', empresa_id: F.E, plano_id: 'PLR', cliente_id: 'c1', inicio: '2026-10-01', status: 'ativa' },
  { id: 'A2', empresa_id: F.E, plano_id: 'PLR', cliente_id: 'c2', inicio: '2026-11-01', status: 'ativa' },
  { id: 'A3', empresa_id: F.E, plano_id: 'PLT', cliente_id: 'c3', inicio: '2026-11-01', status: 'ativa' }
];
const cob = (id, assinatura_id, ciclo_inicio, pago_em, valor, forma, extra = {}) => ({ id, empresa_id: F.E, assinatura_id, ciclo_inicio, estado: 'paga', pago_em, valor_centavos: valor, forma, ...extra });
const regraA1 = { comissao_regra: 'rateio', comissao_percentual: 40, comissao_fixa_centavos: null, taxa_pct: 3, taxa_fixa_centavos: 0, regra_origem: 'pagamento' };
const COBRANCAS = [
  cob('b0', 'A1', '2026-10-01', '2026-10-05', 10000, 'credito', regraA1),
  cob('b1', 'A1', '2026-11-01', '2026-11-05', 10000, 'credito', regraA1),
  cob('b2', 'A2', '2026-11-01', '2026-11-20', 5000, 'pix', { comissao_regra: 'rateio', comissao_percentual: 40, comissao_fixa_centavos: null, taxa_pct: 0, taxa_fixa_centavos: 0, regra_origem: 'pagamento' }),
  cob('b3', 'A3', '2026-11-01', '2026-11-10', 15000, 'pix') // sem regra gravada: provisória
];
const uso = (id, assinatura_id, profissional_id, extra = {}) => ({ id, empresa_id: F.E, assinatura_id, ciclo_inicio: '2026-11-01', tipo: 'coberto', profissional_id, ...extra });
const USOS = [
  uso('u1', 'A1', F.P1), uso('u2', 'A1', F.P1), uso('u3', 'A1', F.P2),
  uso('u4', 'A3', F.P1, { comando_id: 'K1', comando_item_id: 'K1-i1', valor_tabela_centavos: 10000 })
];
const FORMAS = F.FORMAS.map(f => ({ ...f, empresa_id: F.E }));
const assinatura = (hoje = F.HOJE) => ({ planos: PLANOS, assinaturas: ASSINATURAS, cobrancas: COBRANCAS, usos: USOS, usosEstornos: [], formasPagamento: FORMAS, comandoItens: db.comando_itens, hoje });
const entrada = (extra = {}) => ({ de: '2026-11-01', ate: F.HOJE, comandos: db.comandos, estornos: db.comanda_estornos, estornoItens: db.comanda_estorno_itens, assinatura: assinatura(), ...extra });
const valor = (r, chave) => (r.cascata.find(l => l.chave === chave) || {}).centavos;

test('S01 cascata das comandas: 11.000 − 3.766 − 578 − 2.400 = 4.256; fecha em zero; sem linha de diferença', () => {
  const r = computeSaudeFinanceira(entrada());
  assert.deepStrictEqual(['faturamento', 'comissoes', 'taxas_salao', 'custo_produtos', 'parte_salao'].map(k => valor(r, k)), [11000, -3766, -578, -2400, 4256]);
  assert.strictEqual(r.fechaCentavos, 0);
  assert.ok(!r.cascata.some(l => l.chave === 'diferenca'), 'ledger íntegro: sem diferença');
});

test('S02 mesma parte do salão do Desempenho (fonte única, sem dedução dupla)', () => {
  const d = computeDesempenhoSalao({ inicio: '2026-11-01', fim: F.HOJE, comandos: db.comandos, comandoItens: db.comando_itens, estornos: db.comanda_estornos, estornoItens: db.comanda_estorno_itens, agendamentos: [], profissionais: [], empresa: {} });
  const r = computeSaudeFinanceira(entrada());
  assert.strictEqual(valor(r, 'parte_salao'), d.resultadoFinanceiro.parteSalaoCentavos);
  // Controle negativo: deduzir de novo comissão, taxa e custo da parte do salão daria −2.488, não 4.256.
  assert.notStrictEqual(valor(r, 'parte_salao'), 4256 - 3766 - 578 - 2400);
});

test('S03 assinatura pela cobrança paga no mês: taxa e comissão próprias; rateio sem uso fica com o salão; regra "tabela" usa o item', () => {
  const a = computeSaudeFinanceira(entrada()).assinatura;
  assert.deepStrictEqual(
    [a.cobrancas, a.brutoCentavos, a.taxaCentavos, a.liquidoCentavos, a.comissaoCentavos, a.naoDistribuidoCentavos, a.margemCentavos],
    [3, 30000, 300, 29700, 7880, 2000, 21820]
  );
  assert.deepStrictEqual([a.provisorio, a.ciclosAbertos, a.regraProvisoria], [true, 3, true], 'ciclos de novembro abertos; A3 sem regra gravada');
  // Controle negativo: sem o item do uso, a comissão da regra "tabela" some (prova que o item é lido).
  const sem = computeSaudeFinanceira(entrada({ assinatura: { ...assinatura(), comandoItens: [] } })).assinatura;
  assert.strictEqual(sem.comissaoCentavos, 3880);
});

test('S04 contribuição = parte do salão + margem da assinatura; margem 63,6% da receita total', () => {
  const r = computeSaudeFinanceira(entrada());
  assert.deepStrictEqual([valor(r, 'assinatura_liquida'), valor(r, 'assinatura_comissao'), valor(r, 'contribuicao')], [29700, -7880, 26076]);
  assert.deepStrictEqual([r.contribuicaoCentavos, r.receitaTotalCentavos, r.margemContribuicaoPct], [26076, 41000, 63.6]);
});

test('S05 despesas, tributos e resultado indisponíveis com motivo; o caixa nunca é lucro', () => {
  const r = computeSaudeFinanceira(entrada());
  const ind = r.cascata.filter(l => l.tipo === 'indisponivel');
  assert.deepStrictEqual(ind.map(l => [l.chave, l.centavos, l.motivo]), [['despesas', null, MOTIVO_DESPESAS], ['tributos', null, MOTIVO_TRIBUTOS], ['resultado', null, MOTIVO_RESULTADO]]);
  assert.strictEqual(r.caixa.recebidoCentavos, 12000);
  assert.match(r.caixa.nota, /Não é lucro/);
  assert.ok(!r.cascata.some(l => /lucro/i.test(l.rotulo) && l.centavos !== null), 'nenhuma linha com valor se chama lucro');
});

test('S06 taxas por pagador: salão 578 + 300; profissional 37 (gorjetas); gorjeta devolvida 15 à parte', () => {
  const t = computeSaudeFinanceira(entrada()).taxasPorPagador;
  assert.deepStrictEqual([t.salao.itensCentavos, t.salao.assinaturasCentavos, t.salao.totalCentavos, t.profissional.gorjetasCentavos, t.gorjetaDevolvidaCentavos], [578, 300, 878, 37, 15]);
});

test('S07 controles negativos: cabeçalho torto vira "Diferença a conferir" e a cascata ainda fecha; ciclo encerrado não é provisório', () => {
  const torto = db.comandos.map(c => (c.id === 'K1' ? { ...c, taxa_servico_centavos: c.taxa_servico_centavos + 100 } : c));
  const r = computeSaudeFinanceira(entrada({ comandos: torto }));
  assert.deepStrictEqual([valor(r, 'taxas_salao'), valor(r, 'diferenca'), valor(r, 'parte_salao'), r.fechaCentavos], [-678, 100, 4256, 0]);
  const dez = computeSaudeFinanceira(entrada({ assinatura: assinatura('2026-12-05') })).assinatura;
  assert.deepStrictEqual([dez.provisorio, dez.ciclosAbertos], [false, 0]);
});

test('S08 sem dados: zeros onde a conta é zero, nada inventado e nenhuma exceção', () => {
  const r = computeSaudeFinanceira({ de: '2026-11-01', ate: '2026-11-29' });
  assert.deepStrictEqual([valor(r, 'faturamento'), valor(r, 'contribuicao'), r.margemContribuicaoPct, r.assinatura.cobrancas], [0, 0, null, 0]);
});

// ---------- HTTP ----------
const U = { admin: 'c0000000-0000-4000-8000-00000000f5a1', gestor: 'c0000000-0000-4000-8000-00000000f5a2', recep: 'c0000000-0000-4000-8000-00000000f5a3', prof: 'c0000000-0000-4000-8000-00000000f5a4', adminB: 'c0000000-0000-4000-8000-00000000f5a5' };
const UNIT = 'f0000000-0000-4000-8000-00000000f5a1';
setIdentityStore(createMemoryIdentityStore({
  app_users: Object.values(U).map(id => ({ id, email: `${id}@t`, nome: id, ativo: true })),
  unidades: [{ id: UNIT, empresa_id: F.E, nome: 'U', ativo: true }],
  empresa_memberships: [
    { id: 'm1', empresa_id: F.E, user_id: U.admin, role: 'admin', status: 'ativo' },
    { id: 'm2', empresa_id: F.E, user_id: U.gestor, role: 'gestor', status: 'ativo' },
    { id: 'm3', empresa_id: F.E, user_id: U.recep, role: 'recepcao', status: 'ativo' },
    { id: 'm4', empresa_id: F.E, user_id: U.prof, role: 'profissional', status: 'ativo', profissional_id: F.P1 },
    { id: 'm5', empresa_id: F.EB, user_id: U.adminB, role: 'admin', status: 'ativo' }
  ],
  membership_units: ['m2', 'm3', 'm4'].map(membership_id => ({ membership_id, unit_id: UNIT }))
}));
const tokens = { 'h.admin.s': U.admin, 'h.gestor.s': U.gestor, 'h.recep.s': U.recep, 'h.prof.s': U.prof, 'h.adminb.s': U.adminB };
setAuthProvider({ async getUser(t) { if (!tokens[t]) throw createAppError('UNAUTHENTICATED', 'x', 401); return { id: tokens[t] }; } });
const dbB = F.novoBanco(F.EB);
F.gravarVenda(dbB, { id: 'KB', data: '2026-11-20', itens: [F.servico('SB', F.PB, 77700, { pct: 0 })], payments: [{ formaCode: 'pix', valorCentavos: 77700 }] });
const juntar = t => clonar(db[t]).concat(clonar(dbB[t]));
installMemoryBackend({
  empresas: [{ id: F.E, nome: 'A' }, { id: F.EB, nome: 'B' }],
  comandos: juntar('comandos'), comando_itens: juntar('comando_itens'), comanda_estornos: juntar('comanda_estornos'), comanda_estorno_itens: juntar('comanda_estorno_itens'),
  assinatura_planos: clonar(PLANOS), assinaturas: clonar(ASSINATURAS), assinatura_cobrancas: clonar(COBRANCAS), assinatura_usos: clonar(USOS), assinatura_usos_estornos: [],
  formas_pagamento: clonar(FORMAS).concat(F.FORMAS.map(f => ({ ...f, empresa_id: F.EB }))), produtos: []
});
clock.definirRelogio(() => new Date('2026-11-29T15:00:00Z')); // 12h em São Paulo

let base;
function request(path, token = 'h.admin.s') {
  return new Promise((resolve, reject) => {
    http.get(base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} }, res => {
      let raw = ''; res.on('data', c => { raw += c; });
      res.on('end', () => { let data = null; try { data = JSON.parse(raw); } catch (_) {} resolve({ status: res.statusCode, data }); });
    }).on('error', reject);
  });
}

test('S09 HTTP: admin e gestor recebem a mesma conta do motor (colunas lidas bastam)', async () => {
  const esperado = computeSaudeFinanceira(entrada());
  for (const t of ['h.admin.s', 'h.gestor.s']) {
    const r = await request('/api/cockpit/saude', t);
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    const d = r.data.data;
    assert.strictEqual(d.mes, '2026-11');
    assert.deepStrictEqual([d.cascata, d.assinatura, d.taxasPorPagador, d.caixa], [esperado.cascata, esperado.assinatura, esperado.taxasPorPagador, esperado.caixa], t);
  }
});

test('S10 HTTP: recepção e profissional 403; sem token 401; empresa B só vê a própria conta', async () => {
  assert.strictEqual((await request('/api/cockpit/saude', 'h.recep.s')).status, 403);
  assert.strictEqual((await request('/api/cockpit/saude', 'h.prof.s')).status, 403);
  assert.strictEqual((await request('/api/cockpit/saude', null)).status, 401);
  const b = await request(`/api/cockpit/saude?empresa_id=${F.E}`, 'h.adminb.s');
  assert.strictEqual(b.status, 200);
  const fat = b.data.data.cascata.find(l => l.chave === 'faturamento').centavos;
  assert.deepStrictEqual([fat, b.data.data.assinatura.cobrancas], [77700, 0]);
});

test('S11 HTTP mês: inválido ou futuro 422; outubro só com a venda e a cobrança de outubro', async () => {
  for (const q of ['mes=2026-13', 'mes=2026-12', 'mes=x']) assert.strictEqual((await request('/api/cockpit/saude?' + q)).status, 422, q);
  const out = await request('/api/cockpit/saude?mes=2026-10');
  const d = out.data.data;
  assert.deepStrictEqual([d.mes, d.ate, d.cascata.find(l => l.chave === 'faturamento').centavos, d.assinatura.cobrancas, d.assinatura.brutoCentavos], ['2026-10', '2026-10-31', 8000, 1, 10000]);
});

(async () => {
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const oe = console.error; const ow = console.warn; console.error = () => {}; console.warn = () => {};
  let passed = 0; let failed = 0;
  for (const t of tests) {
    try { await t.f(); passed++; process.stdout.write(`✓ ${t.n}\n`); }
    catch (err) { failed++; process.stdout.write(`✗ ${t.n}\n  ${err.message}\n`); }
  }
  clock.definirRelogio();
  console.error = oe; console.warn = ow;
  server.close();
  console.log(`\nSaúde financeira Gate: ${passed}/${tests.length} testes verdes.`);
  if (failed) process.exit(1);
})();
