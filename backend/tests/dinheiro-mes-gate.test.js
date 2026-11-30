// Dinheiro do mês Gate (P1, D-102): motor puro com números calculados à mão + HTTP (RBAC, tenant do
// token, validação do mês). Hoje = quinta-feira 2026-11-26, 12h em São Paulo; mês = 2026-11.
process.env.API_ACCESS_TOKEN = process.env.API_ACCESS_TOKEN || 'legacy-dinheiro-token';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const assert = require('assert');
const http = require('http');
const { env } = require('../src/config/env');
const clock = require('../src/config/clock');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { computeDinheiroMes, MOTIVO_SEM_META, MOTIVO_PACOTES, MOTIVO_TAXA_CLIENTE, MOTIVO_MRR_PASSADO } = require('../src/engines/insights/dinheiroMes');
const { financeiroDoIntervalo } = require('../src/engines/insights/metricasPeriodo');
const { recorrencia } = require('../src/engines/insights/cockpit');
const { createAppError } = require('../src/errors');
const { app } = require('../src/app');

const tests = [];
const test = (nome, f) => tests.push({ nome, f });
const clonar = x => JSON.parse(JSON.stringify(x));

const E = env.DEFAULT_EMPRESA_ID;
const EB = 'e0000000-0000-4000-8000-0000000000fe';
const UNIT = 'f0000000-0000-4000-8000-0000000000f1';
const P1 = 'a0000000-0000-4000-8000-0000000000f1'; // Ana: escala qui, sex, sáb
const P2 = 'a0000000-0000-4000-8000-0000000000f2'; // Bia: sem horário próprio
const P3 = 'a0000000-0000-4000-8000-0000000000f3'; // Caio: sem horário próprio
const HOJE = '2026-11-26';
const MES = '2026-11';

// Unidade seg–sáb 09–18 (540 min), domingo fechado. Peso de cada dia (minutos de trabalho do salão):
//   domingo 0; seg–qua: Bia + Caio (expediente) = 1080; qui–sáb: Ana + Bia + Caio = 1620.
// Novembro/2026 começa num domingo: 5 segundas, 4 de cada outro dia útil.
//   total = 13 × 1080 + 12 × 1620 = 33480;  até 26/11 (qui): 12 × 1080 + 10 × 1620 = 29160.
const aberto = { ativo: true, inicio: '09:00', fim: '18:00' };
const fechado = { ativo: false };
const HORARIO = { dom: fechado, seg: aberto, ter: aberto, qua: aberto, qui: aberto, sex: aberto, sab: aberto };
const EMPRESA = { id: E, nome: 'A', slot_padrao: 30, horario_por_dia: HORARIO };
const PROFS = [
  { id: P1, empresa_id: E, nome: 'Ana', ativo: true, horario: { dom: fechado, seg: fechado, ter: fechado, qua: fechado, qui: aberto, sex: aberto, sab: aberto } },
  { id: P2, empresa_id: E, nome: 'Bia', ativo: true, horario: {} },
  { id: P3, empresa_id: E, nome: 'Caio', ativo: true, horario: {} }
];
// Metas de novembro: Ana 150000 + 30000, Caio 80000 → salão 260000. Atendimentos e outubro não contam.
const meta = (profissional_id, tipo, valor_alvo, mes = MES) => ({ empresa_id: E, profissional_id, mes, tipo, valor_alvo });
const METAS = [meta(P1, 'faturamento', 150000), meta(P1, 'produtos', 30000), meta(P3, 'faturamento', 80000), meta(P2, 'atendimentos', 40), meta(P2, 'faturamento', 99999, '2026-10')];
// Comandas: c1 03/11 30000 (serviço), c2 10/11 20000 (produto 5000 + serviço 15000), c3 20/11 10000, c4 26/11 8000;
//   c5 30/10 fora do mês; c6 26/11 aberta (não conta). Estornos: e1 25/11 4000 (do i1), e2 26/11 1000 (do i3).
// Realizado até 26/11: 30000 + 20000 + 10000 + 8000 − 4000 − 1000 = 63000.
// Categorias: serviços 30000 + 15000 + 10000 + 8000 = 63000; produtos 5000; estornos −5000. Soma 63000.
const cmd = (id, data, itens, extra = {}) => ({ id, empresa_id: E, data, status: 'fechado', cliente_id: 'cl1', itens_liquidos_centavos: itens, receita_empresa_centavos: itens, total_recebido_centavos: itens, taxa_total_centavos: 0, ...extra });
const COMANDOS = [
  cmd('c1', '2026-11-03', 30000), cmd('c2', '2026-11-10', 20000), cmd('c3', '2026-11-20', 10000), cmd('c4', HOJE, 8000),
  cmd('c5', '2026-10-30', 99999), cmd('c6', HOJE, 5000, { status: 'aberta' })
];
const item = (id, comando_id, tipo, profissional_id, valor) => ({ id, empresa_id: E, comando_id, tipo, profissional_id, quantidade: 1, valor_liquido_centavos: valor });
const ITENS = [
  item('i1', 'c1', 'servico', P1, 30000), item('i2', 'c2', 'produto', P1, 5000), item('i3', 'c2', 'servico', P3, 15000),
  item('i4', 'c3', 'servico', P3, 10000), item('i5', 'c4', 'servico', P1, 8000), item('i6', 'c5', 'servico', P1, 99999), item('i7', 'c6', 'servico', P1, 5000)
];
const ESTORNOS = [
  { id: 'e1', empresa_id: E, comando_id: 'c1', data: '2026-11-25', itens_centavos: 4000, receita_empresa_centavos: 4000, reembolso_centavos: 4000 },
  { id: 'e2', empresa_id: E, comando_id: 'c2', data: HOJE, itens_centavos: 1000, receita_empresa_centavos: 1000, reembolso_centavos: 1000 }
];
const ESTORNO_ITENS = [
  { id: 'x1', empresa_id: E, estorno_id: 'e1', comando_id: 'c1', comando_item_id: 'i1', quantidade: 1, valor_liquido_centavos: 4000 },
  { id: 'x2', empresa_id: E, estorno_id: 'e2', comando_id: 'c2', comando_item_id: 'i3', quantidade: 1, valor_liquido_centavos: 1000 }
];
// Assinatura (ao lado, não soma): b1 10000 no cartão (2% → 9800) + b2 5000 no Pix = 14800 líquido; b0 é de outubro.
const PLANOS = [{ id: 'PLA', empresa_id: E, nome: 'Plano A', periodicidade: 'mensal', preco_centavos: 10000, comissao_regra: 'rateio', comissao_percentual: 40, comissao_fixa_centavos: 0, ativo: true }];
const ASSINATURAS = [
  { id: 'A1', empresa_id: E, plano_id: 'PLA', cliente_id: 'cl1', inicio: '2026-10-01', status: 'ativa' },
  { id: 'A2', empresa_id: E, plano_id: 'PLA', cliente_id: 'cl2', inicio: '2026-11-01', status: 'ativa' }
];
const cobranca = (id, assinatura_id, ciclo_inicio, estado, pago_em, valor, forma) => ({ id, empresa_id: E, assinatura_id, ciclo_inicio, estado, pago_em, valor_centavos: valor, forma });
const COBRANCAS = [
  cobranca('b1', 'A1', '2026-11-01', 'paga', '2026-11-05', 10000, 'cartao'), cobranca('b2', 'A2', '2026-11-01', 'paga', '2026-11-20', 5000, 'pix'),
  cobranca('b0', 'A1', '2026-10-01', 'paga', '2026-10-05', 10000, 'cartao')
];
const FORMAS = [
  { empresa_id: E, code: 'cartao', taxa_pct: 2, taxa_fixa_centavos: 0, dias_recebimento: 30 },
  { empresa_id: E, code: 'pix', taxa_pct: 0, taxa_fixa_centavos: 0, dias_recebimento: 0 }
];
const ASSINATURA = { planos: PLANOS, assinaturas: ASSINATURAS, cobrancas: COBRANCAS, usos: [], usosEstornos: [], formasPagamento: FORMAS, hoje: HOJE };
const dados = {
  mes: MES, ate: HOJE, mesCorrente: true, comandos: COMANDOS, estornos: ESTORNOS, comandoItens: ITENS, estornoItens: ESTORNO_ITENS,
  metas: METAS, profissionais: PROFS, empresa: EMPRESA, assinatura: ASSINATURA,
  recorrencia: recorrencia({ assinaturas: ASSINATURAS, planos: PLANOS, cobrancas: COBRANCAS }, MES, HOJE)
};
const ponto = (r, d) => r.serie.find(p => p.data === d);
const aoLado = (r, chave) => r.aoLado.find(x => x.chave === chave);

test('D01 realizado 630,00 contra a meta até hoje pesada pela escala (2264,52 de 2600,00)', () => {
  const r = computeDinheiroMes(dados);
  // metaAte = round(260000 × 29160 / 33480) = round(226451,6) = 226452.
  assert.deepStrictEqual(
    [r.realizadoCentavos, r.meta.metaMesCentavos, r.meta.metaAteHojeCentavos, r.meta.diferencaCentavos, r.meta.percentualDaMetaAteHoje, r.meta.fonte, r.meta.estimativa],
    [63000, 260000, 226452, 63000 - 226452, 27.8, 'escala', true]
  );
  assert.strictEqual(r.serie.length, 30, 'todos os dias do mês');
  assert.match(r.meta.nota, /minutos da escala/);
});

test('D02 série do realizado: base única, cai no dia do estorno, para depois de hoje', () => {
  const r = computeDinheiroMes(dados);
  assert.strictEqual(ponto(r, HOJE).realizadoAcumCentavos, financeiroDoIntervalo({ comandos: COMANDOS, estornos: ESTORNOS }, `${MES}-01`, HOJE).receita, 'último ponto = receita do Cockpit');
  assert.deepStrictEqual([ponto(r, '2026-11-24').realizadoAcumCentavos, ponto(r, '2026-11-25').realizadoDiaCentavos, ponto(r, '2026-11-25').realizadoAcumCentavos], [60000, -4000, 56000]);
  assert.deepStrictEqual([ponto(r, HOJE).realizadoDiaCentavos, ponto(r, '2026-11-27').realizadoAcumCentavos], [7000, null], 'c6 aberta não conta; amanhã ainda não existe');
});

test('D03 meta acumulada: monótona, domingo não anda, último dia fecha exatamente na meta', () => {
  const r = computeDinheiroMes(dados);
  for (let k = 1; k < r.serie.length; k++) assert.ok(r.serie[k].metaAcumCentavos >= r.serie[k - 1].metaAcumCentavos, r.serie[k].data);
  assert.strictEqual(ponto(r, '2026-11-01').metaAcumCentavos, 0, 'domingo fechado: peso 0');
  assert.strictEqual(ponto(r, '2026-11-08').metaAcumCentavos, ponto(r, '2026-11-07').metaAcumCentavos);
  assert.strictEqual(r.serie[r.serie.length - 1].metaAcumCentavos, 260000);
  assert.deepStrictEqual([ponto(r, '2026-11-02').pesoMinutos, ponto(r, '2026-11-05').pesoMinutos], [1080, 1620]);
});

test('D04 controle negativo da ponderação: mudar a escala da Ana muda a meta até hoje; dias iguais dariam outro número', () => {
  const r = computeDinheiroMes(dados);
  // Ana em todos os dias úteis: seg–sáb = 1620 todos. Até 26/11: 22 dias úteis de 25 → round(260000 × 22/25) = 228800.
  const todaSemana = PROFS.map(p => (p.id === P1 ? { ...p, horario: HORARIO } : p));
  const r2 = computeDinheiroMes({ ...dados, profissionais: todaSemana });
  assert.strictEqual(r2.meta.metaAteHojeCentavos, 228800);
  assert.notStrictEqual(r2.meta.metaAteHojeCentavos, r.meta.metaAteHojeCentavos);
  // Profissional inativo não pesa (a meta dele continua somando, D-101).
  const anaInativa = PROFS.map(p => (p.id === P1 ? { ...p, ativo: false } : p));
  const r3 = computeDinheiroMes({ ...dados, profissionais: anaInativa });
  assert.deepStrictEqual([r3.meta.metaMesCentavos, r3.meta.metaAteHojeCentavos], [260000, 228800], 'só Bia e Caio: todos os dias úteis pesam igual');
});

test('D05 sem escala nem expediente: dias corridos, dito na nota', () => {
  const r = computeDinheiroMes({ ...dados, profissionais: [], empresa: { id: E, horario_por_dia: { dom: fechado, seg: fechado, ter: fechado, qua: fechado, qui: fechado, sex: fechado, sab: fechado } } });
  assert.deepStrictEqual([r.meta.fonte, r.meta.metaAteHojeCentavos, ponto(r, HOJE).pesoMinutos], ['dias_corridos', Math.round(260000 * 26 / 30), null]);
  assert.match(r.meta.nota, /igualmente pelos dias/);
});

test('D06 sem meta: motivo, nenhuma linha de meta; o realizado continua', () => {
  const r = computeDinheiroMes({ ...dados, metas: [] });
  assert.deepStrictEqual([r.meta.metaMesCentavos, r.meta.metaAteHojeCentavos, r.meta.motivo, r.realizadoCentavos], [null, null, MOTIVO_SEM_META, 63000]);
  assert.ok(r.serie.every(p => p.metaAcumCentavos === null));
});

test('D07 categorias somam o realizado; diferença real aparece (controle negativo)', () => {
  const r = computeDinheiroMes(dados);
  assert.deepStrictEqual(r.categorias.itens.map(i => [i.chave, i.centavos]), [['servicos', 63000], ['produtos', 5000], ['estornos', -5000]]);
  assert.deepStrictEqual([r.categorias.totalCentavos, r.categorias.conciliacao.diferencaCentavos], [63000, 0]);
  // Cabeçalho da c3 diferente dos itens: a diferença não é escondida.
  const torto = COMANDOS.map(c => (c.id === 'c3' ? { ...c, itens_liquidos_centavos: 10500 } : c));
  const r2 = computeDinheiroMes({ ...dados, comandos: torto });
  assert.strictEqual(r2.categorias.conciliacao.diferencaCentavos, 500);
});

test('D08 ao lado: assinatura não soma no faturamento; MRR só no mês corrente; pacotes e taxa sem fonte', () => {
  const r = computeDinheiroMes(dados);
  const ass = aoLado(r, 'assinatura_recebida');
  assert.deepStrictEqual([ass.centavos, ass.brutoCentavos, ass.cobrancas], [14800, 15000, 2]);
  assert.strictEqual(r.realizadoCentavos, 63000, 'a assinatura recebida não entra no realizado');
  assert.strictEqual(aoLado(r, 'mrr').centavos, dados.recorrencia.mrrCentavos);
  assert.ok(aoLado(r, 'mrr').centavos > 0);
  assert.deepStrictEqual([aoLado(r, 'pacotes').centavos, aoLado(r, 'pacotes').motivo], [null, MOTIVO_PACOTES]);
  assert.deepStrictEqual([aoLado(r, 'taxa_cliente').centavos, aoLado(r, 'taxa_cliente').motivo], [null, MOTIVO_TAXA_CLIENTE]);
  const passado = computeDinheiroMes({ ...dados, mesCorrente: false, recorrencia: null });
  assert.deepStrictEqual([aoLado(passado, 'mrr').centavos, aoLado(passado, 'mrr').motivo], [null, MOTIVO_MRR_PASSADO]);
});

test('D09 sem dados nenhum: nada inventado e nenhuma exceção', () => {
  const r = computeDinheiroMes({ mes: MES, ate: HOJE });
  assert.deepStrictEqual([r.realizadoCentavos, r.meta.motivo, r.categorias.totalCentavos, aoLado(r, 'assinatura_recebida').centavos], [0, MOTIVO_SEM_META, 0, 0]);
});

// ---------- HTTP ----------
const U = { admin: 'c0000000-0000-4000-8000-0000000000f1', gestor: 'c0000000-0000-4000-8000-0000000000f2', recep: 'c0000000-0000-4000-8000-0000000000f3', prof: 'c0000000-0000-4000-8000-0000000000f4', adminB: 'c0000000-0000-4000-8000-0000000000f5' };
setIdentityStore(createMemoryIdentityStore({
  app_users: Object.values(U).map(id => ({ id, email: `${id}@t`, nome: id, ativo: true })),
  unidades: [{ id: UNIT, empresa_id: E, nome: 'U', ativo: true }],
  empresa_memberships: [
    { id: 'm1', empresa_id: E, user_id: U.admin, role: 'admin', status: 'ativo' },
    { id: 'm2', empresa_id: E, user_id: U.gestor, role: 'gestor', status: 'ativo' },
    { id: 'm3', empresa_id: E, user_id: U.recep, role: 'recepcao', status: 'ativo' },
    { id: 'm4', empresa_id: E, user_id: U.prof, role: 'profissional', status: 'ativo', profissional_id: P1 },
    { id: 'm5', empresa_id: EB, user_id: U.adminB, role: 'admin', status: 'ativo' }
  ],
  membership_units: ['m2', 'm3', 'm4'].map(membership_id => ({ membership_id, unit_id: UNIT }))
}));
const tokens = { 'h.admin.s': U.admin, 'h.gestor.s': U.gestor, 'h.recep.s': U.recep, 'h.prof.s': U.prof, 'h.adminb.s': U.adminB };
setAuthProvider({ async getUser(t) { if (!tokens[t]) throw createAppError('UNAUTHENTICATED', 'x', 401); return { id: tokens[t] }; } });
const PB = 'a0000000-0000-4000-8000-0000000000fb';
installMemoryBackend(clonar({
  empresas: [EMPRESA, { id: EB, nome: 'B', horario_por_dia: HORARIO }],
  profissionais: PROFS.concat([{ id: PB, empresa_id: EB, nome: 'Zeca', ativo: true, horario: {} }]),
  comandos: COMANDOS.concat([cmd('cb', HOJE, 77700, { empresa_id: EB })]), comando_itens: ITENS.concat([{ ...item('ib', 'cb', 'servico', PB, 77700), empresa_id: EB }]),
  comanda_estornos: ESTORNOS, comanda_estorno_itens: ESTORNO_ITENS,
  metas: METAS.concat([{ empresa_id: EB, profissional_id: PB, mes: MES, tipo: 'faturamento', valor_alvo: 555000 }]),
  assinatura_planos: PLANOS, assinaturas: ASSINATURAS, assinatura_cobrancas: COBRANCAS, assinatura_usos: [], assinatura_usos_estornos: [], formas_pagamento: FORMAS,
  agendamentos: [], clientes: []
}));
clock.definirRelogio(() => new Date('2026-11-26T15:00:00Z')); // 12h em São Paulo

let base;
function request(path, token = 'h.admin.s') {
  return new Promise((resolve, reject) => {
    http.get(base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} }, res => {
      let raw = ''; res.on('data', c => { raw += c; });
      res.on('end', () => { let data = null; try { data = JSON.parse(raw); } catch (_) {} resolve({ status: res.statusCode, data }); });
    }).on('error', reject);
  });
}
const semHora = r => { const x = clonar(r); delete x.geradoEm; return x; };

test('D10 HTTP: admin e gestor recebem o mesmo resultado do motor (colunas lidas bastam)', async () => {
  const esperado = semHora(computeDinheiroMes(dados));
  for (const t of ['h.admin.s', 'h.gestor.s']) {
    const r = await request('/api/cockpit/dinheiro', t);
    assert.strictEqual(r.status, 200, t);
    assert.strictEqual(r.data.data.geradoEm, '2026-11-26T15:00:00.000Z', 'hora da leitura (§29)');
    assert.deepStrictEqual(semHora(r.data.data), esperado, t);
  }
});

test('D11 HTTP RBAC: recepção e profissional 403; sem token 401', async () => {
  assert.strictEqual((await request('/api/cockpit/dinheiro', 'h.recep.s')).status, 403);
  assert.strictEqual((await request('/api/cockpit/dinheiro', 'h.prof.s')).status, 403);
  assert.strictEqual((await request('/api/cockpit/dinheiro', null)).status, 401);
});

test('D12 HTTP isolamento: empresa B só vê o próprio dinheiro; empresa_id na query é ignorado', async () => {
  const b = await request(`/api/cockpit/dinheiro?empresa_id=${E}`, 'h.adminb.s');
  assert.strictEqual(b.status, 200);
  assert.deepStrictEqual([b.data.data.realizadoCentavos, b.data.data.meta.metaMesCentavos, b.data.data.aoLado[0].centavos], [77700, 555000, 0]);
  const a = await request(`/api/cockpit/dinheiro?empresa_id=${EB}`);
  assert.deepStrictEqual([a.data.data.realizadoCentavos, a.data.data.meta.metaMesCentavos], [63000, 260000]);
});

test('D13 HTTP mês: inválido ou futuro 422; mês passado vai até o último dia, sem MRR', async () => {
  for (const q of ['mes=2026-13', 'mes=11/2026', 'mes=2026-12', 'mes=abc']) {
    const r = await request('/api/cockpit/dinheiro?' + q);
    assert.strictEqual(r.status, 422, q);
  }
  const out = await request('/api/cockpit/dinheiro?mes=2026-10');
  assert.strictEqual(out.status, 200);
  const d = out.data.data;
  assert.deepStrictEqual([d.mes, d.ate, d.mesCorrente, d.realizadoCentavos, d.meta.motivo, d.serie.length], ['2026-10', '2026-10-31', false, 99999, null, 31]);
  assert.deepStrictEqual([d.aoLado.find(x => x.chave === 'mrr').centavos, d.aoLado.find(x => x.chave === 'assinatura_recebida').centavos], [null, 9800]);
  assert.strictEqual(d.serie[30].realizadoAcumCentavos, 99999);
});

(async () => {
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const oe = console.error; const ow = console.warn; console.error = () => {}; console.warn = () => {};
  let passed = 0; let failed = 0;
  for (const t of tests) {
    try { await t.f(); passed++; process.stdout.write(`✓ ${t.nome}\n`); }
    catch (err) { failed++; process.stdout.write(`✗ ${t.nome}\n  ${err.message}\n`); }
  }
  console.error = oe; console.warn = ow;
  server.close();
  console.log(`\nDinheiro do mês Gate: ${passed}/${tests.length} testes verdes.`);
  if (failed) process.exit(1);
})();
