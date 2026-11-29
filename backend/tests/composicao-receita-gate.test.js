// Composição da receita e ticket × alvo (D-091, parte 1): motor puro com números calculados à mão + HTTP
// (RBAC, isolamento, empresa_id da query ignorado, colunas só as necessárias). Hoje = domingo 2026-11-22;
// mês = 2026-11, mês anterior (base do alvo) = 2026-10.
process.env.API_ACCESS_TOKEN = process.env.API_ACCESS_TOKEN || 'legacy-composicao-token';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const assert = require('assert');
const http = require('http');
const { env } = require('../src/config/env');
const clock = require('../src/config/clock');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { createAppError } = require('../src/errors');
const { computeDesempenho } = require('../src/engines/insights/gamificacao');
const { computeComposicaoReceita, calcularAlvoTicket } = require('../src/engines/insights/composicaoReceita');
const { app } = require('../src/app');

const tests = [];
const test = (n, f) => tests.push({ n, f });

const E = env.DEFAULT_EMPRESA_ID;
const EB = 'e0000000-0000-4000-8000-0000000000ee';
const UNIT = 'f0000000-0000-4000-8000-0000000000e1';
const P1 = 'a0000000-0000-4000-8000-0000000000e1';
const P2 = 'a0000000-0000-4000-8000-0000000000e2';
const HOJE = '2026-11-22';
const MES = '2026-11';

// ---------- Cenário principal (2 profissionais, assinatura, estornos) ----------
// Comandas (cabeçalho = soma dos itens): c1 11/11 serviço P1 10000 + produto P1 2000 (12000); c2 12/11 serviço P2
//   6000; c3 13/11 produto SEM vendedor 1500; kx 18/11 ABERTA (serviço P2 9999: não conta). Outubro: o1 03/10 serviço
//   P1 5000; o2 04/10 serviço P2 7000.
// Estornos: e1 14/11 do serviço de c1: 3000; e2 15/11 do produto de c1: 500; e3 02/12 (outro mês, ignorado): 100.
//   Avulso de novembro = 10000 + 6000 − 3000 = 13000. Produtos = 2000 + 1500 − 500 = 3000.
// Assinatura (plano mensal, rateio 40%): A1 ciclo 01/11 paga em 05/11, R$ 100,00 no cartão (taxa 2% = 200) → líquido 9800;
//   usos cobertos no ciclo: u1 e u2 de P1, u3 de P2, u4 de P2 ESTORNADO (não conta), u5 de P1 fora da regra (não conta).
//   P1 2/3 e P2 1/3 de 9800: 6533,33 e 3266,67 → 6533 e 3267 (o centavo que sobra vai a quem tem a maior fração).
//   A2 ciclo 01/11 paga em 20/11, R$ 50,00 no pix (taxa 0), sem nenhum uso → 5000 ficam com o salão.
//   A1 ciclo 01/10 paga em 05/10 (9800) é de outubro: fora de novembro. Cobrança de dezembro ainda pendente: não conta.
//   Assinatura do salão = 9800 + 5000 = 14800. Total = 14800 + 13000 + 3000 = 30800.
// Por profissional: P1 assinatura 6533, avulso 10000 − 3000 = 7000, produtos 2000 − 500 = 1500 → 15033; 1 comanda, ticket 8500.
//   P2 assinatura 3267, avulso 6000, produtos 0 → 9267; 1 comanda (a aberta não entra), ticket 6000.
//   Não atribuído = 30800 − (15033 + 9267) = 6500 = 5000 (ciclo sem uso) + 1500 (produto sem vendedor).
// Cockpit (só comandas): itens 12000 + 6000 + 1500 = 19500 − estornos do mês (3000 + 500) = 16000 = avulso + produtos.
//   Total 30800 = Cockpit 16000 + assinatura 14800.
// Alvo (outubro): P2 7000 e P1 5000, ambos com 1 comanda → média dos tickets (5000 + 7000) / 2 = 6000, n = 2.
//   P1 em novembro: 8500 / 6000 = 141,7% → no_alvo. P2: 6000 / 6000 = 100% → no_alvo.
const itemC = (id, comando_id, tipo, profissional_id, valor, empresa_id = E) => ({ id, empresa_id, comando_id, tipo, profissional_id, quantidade: 1, valor_liquido_centavos: valor });
const comandaC = (id, data, itens, status, empresa_id = E) => ({ id, empresa_id, data, status, itens_liquidos_centavos: itens });
const COMANDOS = [
  comandaC('c1', '2026-11-11', 12000, 'fechado'), comandaC('c2', '2026-11-12', 6000, 'fechado'), comandaC('c3', '2026-11-13', 1500, 'fechado'),
  comandaC('kx', '2026-11-18', 9999, 'aberta'), comandaC('o1', '2026-10-03', 5000, 'fechado'), comandaC('o2', '2026-10-04', 7000, 'fechado')
];
const ITENS = [
  itemC('i1', 'c1', 'servico', P1, 10000), itemC('i2', 'c1', 'produto', P1, 2000), itemC('i3', 'c2', 'servico', P2, 6000),
  itemC('i4', 'c3', 'produto', null, 1500), itemC('ix', 'kx', 'servico', P2, 9999), itemC('io1', 'o1', 'servico', P1, 5000), itemC('io2', 'o2', 'servico', P2, 7000)
];
const ESTORNOS = [
  { id: 'e1', empresa_id: E, comando_id: 'c1', data: '2026-11-14', itens_centavos: 3000 },
  { id: 'e2', empresa_id: E, comando_id: 'c1', data: '2026-11-15', itens_centavos: 500 },
  { id: 'e3', empresa_id: E, comando_id: 'c2', data: '2026-12-02', itens_centavos: 100 }
];
const ESTORNO_ITENS = [
  { id: 'x1', empresa_id: E, estorno_id: 'e1', comando_id: 'c1', comando_item_id: 'i1', quantidade: 1, valor_liquido_centavos: 3000 },
  { id: 'x2', empresa_id: E, estorno_id: 'e2', comando_id: 'c1', comando_item_id: 'i2', quantidade: 1, valor_liquido_centavos: 500 },
  { id: 'x3', empresa_id: E, estorno_id: 'e3', comando_id: 'c2', comando_item_id: 'i3', quantidade: 1, valor_liquido_centavos: 100 }
];
const PROFS = [{ id: P1, empresa_id: E, nome: 'Ana', ativo: true }, { id: P2, empresa_id: E, nome: 'Bia', ativo: true }];
const PLANOS = [{ id: 'PLA', empresa_id: E, nome: 'Plano A', periodicidade: 'mensal', comissao_regra: 'rateio', comissao_percentual: 40, comissao_fixa_centavos: 0 }];
const ASSINATURAS = [
  { id: 'A1', empresa_id: E, plano_id: 'PLA', cliente_id: 'cl1', inicio: '2026-10-01' },
  { id: 'A2', empresa_id: E, plano_id: 'PLA', cliente_id: 'cl2', inicio: '2026-11-01' }
];
const cobranca = (id, assinatura_id, ciclo_inicio, estado, pago_em, valor, forma) => ({ id, empresa_id: E, assinatura_id, ciclo_inicio, estado, pago_em, valor_centavos: valor, forma });
const COBRANCAS = [
  cobranca('b1', 'A1', '2026-11-01', 'paga', '2026-11-05', 10000, 'cartao'), cobranca('b2', 'A2', '2026-11-01', 'paga', '2026-11-20', 5000, 'pix'),
  cobranca('b0', 'A1', '2026-10-01', 'paga', '2026-10-05', 10000, 'cartao'), cobranca('b3', 'A1', '2026-12-01', 'pendente', null, 10000, null)
];
const uso = (id, profissional_id, tipo) => ({ id, empresa_id: E, assinatura_id: 'A1', ciclo_inicio: '2026-11-01', profissional_id, tipo });
const USOS = [uso('u1', P1, 'coberto'), uso('u2', P1, 'coberto'), uso('u3', P2, 'coberto'), uso('u4', P2, 'coberto'), uso('u5', P1, 'fora_da_regra')];
const USOS_ESTORNOS = [{ id: 'ue1', empresa_id: E, uso_id: 'u4' }];
const FORMAS = [
  { empresa_id: E, code: 'cartao', taxa_pct: 2, taxa_fixa_centavos: 0, dias_recebimento: 30 },
  { empresa_id: E, code: 'pix', taxa_pct: 0, taxa_fixa_centavos: 0, dias_recebimento: 0 }
];
const dados = {
  mes: MES, comandos: COMANDOS, comandoItens: ITENS, estornos: ESTORNOS, estornoItens: ESTORNO_ITENS, profissionais: PROFS,
  assinatura: { planos: PLANOS, assinaturas: ASSINATURAS, cobrancas: COBRANCAS, usos: USOS, usosEstornos: USOS_ESTORNOS, formasPagamento: FORMAS, hoje: HOJE }
};
const linha = (r, id) => r.profissionais.find(p => p.profissionalId === id);

test('R01 as três partes somam o total; o que ninguém recebe fica no salão', () => {
  const s = computeComposicaoReceita(dados).salao;
  assert.deepStrictEqual([s.assinaturaCentavos, s.avulsoCentavos, s.produtosCentavos, s.totalCentavos], [14800, 13000, 3000, 30800]);
  assert.strictEqual(s.assinaturaCentavos + s.avulsoCentavos + s.produtosCentavos, s.totalCentavos);
  assert.deepStrictEqual([s.assinaturaBrutaCentavos, s.assinaturaTaxaCentavos, s.cobrancasPagas], [15000, 200, 2]);
  const r = computeComposicaoReceita(dados);
  assert.strictEqual(r.profissionais.reduce((t, p) => t + p.totalCentavos, 0) + s.naoAtribuidoCentavos, s.totalCentavos);
  assert.strictEqual(s.naoAtribuidoCentavos, 6500);
  for (const p of r.profissionais) assert.strictEqual(p.assinaturaAtribuidaCentavos + p.avulsoCentavos + p.produtosCentavos, p.totalCentavos, p.nome);
});

test('R02 estorno reduz a parte certa (serviço no avulso, produto em produtos); estorno de outro mês e comanda aberta não entram', () => {
  const s = computeComposicaoReceita(dados).salao;
  assert.strictEqual(s.avulsoCentavos, 10000 + 6000 - 3000);
  assert.strictEqual(s.produtosCentavos, 2000 + 1500 - 500);
  const semEstorno = computeComposicaoReceita({ ...dados, estornos: [], estornoItens: [] }).salao;
  assert.deepStrictEqual([semEstorno.avulsoCentavos, semEstorno.produtosCentavos], [16000, 3500]);
  const so1 = computeComposicaoReceita({ ...dados, estornos: ESTORNOS.filter(e => e.id === 'e1'), estornoItens: ESTORNO_ITENS.filter(x => x.estorno_id === 'e1') }).salao;
  assert.deepStrictEqual([so1.avulsoCentavos, so1.produtosCentavos], [13000, 3500], 'o estorno do serviço não mexe nos produtos');
  const p1 = linha(computeComposicaoReceita(dados), P1);
  assert.deepStrictEqual([p1.avulsoCentavos, p1.produtosCentavos], [7000, 1500]);
});

test('R03 a assinatura é dividida pelos usos entre 2 profissionais (6533 + 3267 = 9800); o ciclo sem uso fica no salão', () => {
  const r = computeComposicaoReceita(dados);
  assert.deepStrictEqual([linha(r, P1).assinaturaAtribuidaCentavos, linha(r, P2).assinaturaAtribuidaCentavos], [6533, 3267]);
  assert.strictEqual(linha(r, P1).assinaturaAtribuidaCentavos + linha(r, P2).assinaturaAtribuidaCentavos, 9800, 'sem sobra nem falta de centavo');
  assert.strictEqual(r.salao.assinaturaCentavos - 9800, 5000, 'A2 pagou e ninguém usou');
});

test('R04 uso estornado e uso fora da regra não contam na divisão', () => {
  const com = computeComposicaoReceita(dados);
  assert.deepStrictEqual([linha(com, P1).assinaturaAtribuidaCentavos, linha(com, P2).assinaturaAtribuidaCentavos], [6533, 3267]);
  // Sem o estorno de u4: P1 2 usos, P2 2 usos → 4900 cada.
  const sem = computeComposicaoReceita({ ...dados, assinatura: { ...dados.assinatura, usosEstornos: [] } });
  assert.deepStrictEqual([linha(sem, P1).assinaturaAtribuidaCentavos, linha(sem, P2).assinaturaAtribuidaCentavos], [4900, 4900]);
  // Estornar também o u3: só P1 recebe os 9800.
  const so1 = computeComposicaoReceita({ ...dados, assinatura: { ...dados.assinatura, usosEstornos: [{ uso_id: 'u3' }, { uso_id: 'u4' }] } });
  assert.deepStrictEqual([linha(so1, P1).assinaturaAtribuidaCentavos, linha(so1, P2).assinaturaAtribuidaCentavos], [9800, 0]);
});

test('R05 conciliação com o Cockpit: total = receita do Cockpit (só comandas) + assinatura; diferença real não é escondida', () => {
  const c = computeComposicaoReceita(dados).salao.conciliacaoCockpit;
  assert.deepStrictEqual([c.receitaCockpitCentavos, c.avulsoMaisProdutosCentavos, c.diferencaCentavos], [16000, 16000, 0]);
  assert.strictEqual(computeComposicaoReceita(dados).salao.totalCentavos, c.receitaCockpitCentavos + 14800);
  // Cabeçalho da comanda 100 acima da soma dos itens: a diferença aparece, não vira igualdade falsa.
  const torta = computeComposicaoReceita({ ...dados, comandos: COMANDOS.map(k => (k.id === 'c2' ? { ...k, itens_liquidos_centavos: 6100 } : k)) }).salao.conciliacaoCockpit;
  assert.deepStrictEqual([torta.receitaCockpitCentavos, torta.diferencaCentavos], [16100, -100]);
});

test('R06 por profissional: comandas e ticket médio são os do ranking (gamificacao), sem a assinatura', () => {
  const r = computeComposicaoReceita(dados);
  assert.deepStrictEqual([linha(r, P1).comandas, linha(r, P1).ticketMedioCentavos, linha(r, P2).comandas, linha(r, P2).ticketMedioCentavos], [1, 8500, 1, 6000]);
  const rank = computeDesempenho({ comandos: COMANDOS.filter(c => c.status === 'fechado'), comandoItens: ITENS, estornos: ESTORNOS, estornoItens: ESTORNO_ITENS, profissionais: PROFS, mes: MES });
  for (const d of rank) {
    const p = linha(r, d.profissionalId);
    assert.deepStrictEqual([p.comandas, p.ticketMedioCentavos, p.avulsoCentavos, p.produtosCentavos], [d.comandas, d.ticketMedioCentavos, d.faturamentoCentavos, d.produtosCentavos], d.nome);
  }
  assert.deepStrictEqual(r.profissionais.map(p => p.nome), ['Ana', 'Bia'], 'ordenado pelo total (15033 e 9267)');
});

// ---------- Alvo do ticket ----------
// Outubro, 6 profissionais (R1..R6). Cada comanda tem um serviço; ticket = total ÷ comandas:
//   R4: 2 comandas de 7000 (total 14000, ticket 7000)  R1: 10000  R2: 9000  R3: 8000  R5: 6000  R6: 1000.
//   Por total: R4 14000, R1 10000, R2 9000, R3 8000, R5 6000, R6 1000. Os 5 primeiros: R4, R1, R2, R3, R5 →
//   tickets 7000 + 10000 + 9000 + 8000 + 6000 = 40000 / 5 = 8000 (com R6 seria 41000 / 6 = 6833: o corte importa).
const R = n => `a0000000-0000-4000-8000-00000000${n}`;
const RS = [1, 2, 3, 4, 5, 6].map(n => ({ id: R(`00r${n}`), empresa_id: E, nome: `R${n}`, ativo: true }));
const rid = n => R(`00r${n}`);
function cenarioAlvo({ outubro, novembro = {} }) {
  const comandos = []; const itens = [];
  const venda = (mes, n, prof, valor, k) => {
    const id = `${mes}-${n}-${k}`;
    comandos.push({ id, empresa_id: E, data: `${mes}-10`, status: 'fechado', itens_liquidos_centavos: valor });
    itens.push({ id: 'it' + id, empresa_id: E, comando_id: id, tipo: 'servico', profissional_id: rid(prof), quantidade: 1, valor_liquido_centavos: valor });
  };
  for (const [prof, valores] of Object.entries(outubro)) valores.forEach((v, k) => venda('2026-10', prof, Number(prof), v, k));
  for (const [prof, valores] of Object.entries(novembro)) valores.forEach((v, k) => venda('2026-11', prof, Number(prof), v, k));
  return { mes: MES, comandos, comandoItens: itens, estornos: [], estornoItens: [], profissionais: RS, assinatura: { planos: [], assinaturas: [], cobrancas: [], usos: [], usosEstornos: [], formasPagamento: [], hoje: HOJE } };
}
const OUT6 = { 1: [10000], 2: [9000], 3: [8000], 4: [7000, 7000], 5: [6000], 6: [1000] };

test('R07 alvo com 5 ou mais: média do ticket dos 5 de maior total do mês anterior (o 6º fica de fora)', () => {
  const a = computeComposicaoReceita(cenarioAlvo({ outubro: OUT6 })).alvo;
  assert.deepStrictEqual([a.centavos, a.baseMes, a.n, a.motivo], [8000, '2026-10', 5, null]);
});

test('R08 alvo com 3: usa todos que tiveram comanda (10000, 9000, 8000 → 9000)', () => {
  const a = computeComposicaoReceita(cenarioAlvo({ outubro: { 1: [10000], 2: [9000], 3: [8000] } })).alvo;
  assert.deepStrictEqual([a.centavos, a.baseMes, a.n, a.motivo], [9000, '2026-10', 3, null]);
});

test('R09 alvo com 1 (ou nenhum) profissional: sem alvo, com o motivo; todas as faixas ficam sem_dado', () => {
  const um = computeComposicaoReceita(cenarioAlvo({ outubro: { 1: [10000] }, novembro: { 1: [5000], 2: [4000] } }));
  assert.deepStrictEqual([um.alvo.centavos, um.alvo.n, um.alvo.baseMes], [null, 1, '2026-10']);
  assert.match(um.alvo.motivo, /Sem base suficiente/);
  assert.ok(um.profissionais.every(p => p.faixa === 'sem_dado' && p.percentualDoAlvo === null));
  const nenhum = computeComposicaoReceita(cenarioAlvo({ outubro: {}, novembro: { 1: [5000] } }));
  assert.deepStrictEqual([nenhum.alvo.centavos, nenhum.alvo.n], [null, 0]);
  assert.match(nenhum.alvo.motivo, /Sem base suficiente/);
});

test('R10 faixas nos limites exatos: 85% (6800) é perto, 6799 é abaixo; 100% (8000) é no alvo, 7999 é perto; sem comanda: sem_dado', () => {
  // Alvo 8000 (R07). 85% = 6800; 100% = 8000.
  const r = computeComposicaoReceita(cenarioAlvo({ outubro: OUT6, novembro: { 1: [6799], 2: [6800], 3: [7999], 4: [8000], 5: [9000] } }));
  assert.strictEqual(r.alvo.centavos, 8000);
  const faixa = n => linha(r, rid(n));
  assert.deepStrictEqual(['abaixo', 'perto', 'perto', 'no_alvo', 'no_alvo', 'sem_dado'].map((f, i) => [i + 1, f]), [1, 2, 3, 4, 5, 6].map(n => [n, faixa(n).faixa]));
  assert.deepStrictEqual([faixa(2).percentualDoAlvo, faixa(4).percentualDoAlvo, faixa(6).percentualDoAlvo], [85, 100, null]);
});

test('R11 controle negativo: se o alvo saísse do mês atual (e não do anterior), o valor mudaria e as asserções acima cairiam', () => {
  const novembro = { 1: [6799], 2: [6800], 3: [7999], 4: [8000], 5: [9000] };
  const r = computeComposicaoReceita(cenarioAlvo({ outubro: OUT6, novembro }));
  const errado = calcularAlvoTicket(r.profissionais, MES);
  assert.notStrictEqual(errado.centavos, 8000, 'com novembro como base o alvo seria outro');
  assert.strictEqual(errado.centavos, Math.round((6799 + 6800 + 7999 + 8000 + 9000) / 5));
  assert.notStrictEqual(r.alvo.baseMes, MES);
});

// ---------- HTTP ----------
const U = { admin: 'c0000000-0000-4000-8000-0000000000e1', gestor: 'c0000000-0000-4000-8000-0000000000e2', recep: 'c0000000-0000-4000-8000-0000000000e3', prof: 'c0000000-0000-4000-8000-0000000000e4', adminB: 'c0000000-0000-4000-8000-0000000000e5' };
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
installMemoryBackend({
  empresas: [{ id: E, nome: 'A' }, { id: EB, nome: 'B' }],
  profissionais: PROFS.concat([{ id: 'a0000000-0000-4000-8000-0000000000eb', empresa_id: EB, nome: 'Zeca', ativo: true }]),
  // Empresa B: uma comanda de novembro de 77700 (serviço do Zeca), que A nunca pode ver.
  comandos: COMANDOS.concat([{ id: 'kb', empresa_id: EB, data: '2026-11-05', status: 'fechado', itens_liquidos_centavos: 77700 }]),
  comando_itens: ITENS.concat([itemC('ib', 'kb', 'servico', 'a0000000-0000-4000-8000-0000000000eb', 77700, EB)]),
  comanda_estornos: ESTORNOS, comanda_estorno_itens: ESTORNO_ITENS,
  assinatura_planos: PLANOS, assinaturas: ASSINATURAS, assinatura_cobrancas: COBRANCAS, assinatura_usos: USOS, assinatura_usos_estornos: USOS_ESTORNOS, formas_pagamento: FORMAS
});
clock.definirRelogio(() => new Date('2026-11-22T15:00:00Z')); // 12h em São Paulo

let base;
function request(path, token = 'h.admin.s') {
  return new Promise((resolve, reject) => {
    http.get(base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} }, res => {
      let raw = ''; res.on('data', c => { raw += c; });
      res.on('end', () => { let data = null; try { data = JSON.parse(raw); } catch (_) {} resolve({ status: res.statusCode, data }); });
    }).on('error', reject);
  });
}
const CAMINHO = '/api/cockpit/composicao';

test('R12 HTTP: admin e gestor recebem o mesmo que o motor (padrão = mês atual em São Paulo)', async () => {
  const esperado = computeComposicaoReceita(dados);
  for (const t of ['h.admin.s', 'h.gestor.s']) {
    for (const q of ['', '?mes=2026-11']) {
      const r = await request(CAMINHO + q, t);
      assert.strictEqual(r.status, 200, t + q);
      assert.strictEqual(r.data.data.mes, MES);
      assert.deepStrictEqual(r.data.data.salao, esperado.salao, t + q);
      assert.deepStrictEqual(r.data.data.profissionais, esperado.profissionais, t + q);
      assert.deepStrictEqual(r.data.data.alvo, { centavos: 6000, baseMes: '2026-10', n: 2, motivo: null });
    }
  }
});

test('R13 HTTP: o mês do alvo é o anterior, ainda com o relógio na virada (30/11 à noite em São Paulo)', async () => {
  clock.definirRelogio(() => new Date('2026-12-01T01:15:00Z')); // ainda 30/11 em São Paulo
  try {
    const r = await request(CAMINHO);
    assert.strictEqual(r.data.data.mes, MES);
    assert.strictEqual(r.data.data.alvo.baseMes, '2026-10');
  } finally { clock.definirRelogio(() => new Date('2026-11-22T15:00:00Z')); }
});

test('R14 RBAC: recepção e profissional recebem 403; sem token 401', async () => {
  assert.strictEqual((await request(CAMINHO, 'h.recep.s')).status, 403);
  assert.strictEqual((await request(CAMINHO, 'h.prof.s')).status, 403);
  assert.strictEqual((await request(CAMINHO, null)).status, 401);
});

test('R15 isolamento: empresa B vê só o dela e empresa_id na query é ignorado', async () => {
  const b = await request(`${CAMINHO}?empresa_id=${E}`, 'h.adminb.s');
  assert.strictEqual(b.status, 200);
  assert.deepStrictEqual([b.data.data.salao.avulsoCentavos, b.data.data.salao.assinaturaCentavos, b.data.data.salao.totalCentavos], [77700, 0, 77700]);
  assert.ok(!JSON.stringify(b.data).includes('Ana') && !JSON.stringify(b.data).includes('Bia'), 'nenhum profissional de A');
  const a = await request(`${CAMINHO}?empresa_id=${EB}`, 'h.admin.s');
  assert.strictEqual(a.data.data.salao.totalCentavos, 30800, 'admin de A continua vendo A');
});

test('R16 mês inválido ou futuro: 422 INVALID_MONTH', async () => {
  for (const q of ['2026-13', '2026-1', 'novembro', '2026-12', '2027-01', '']) {
    const r = await request(`${CAMINHO}?mes=${q}`);
    assert.strictEqual(r.status, 422, q);
    assert.strictEqual(r.data.error.code, 'INVALID_MONTH', q);
  }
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
  console.error = oe; console.warn = ow;
  server.close();
  console.log(`\nComposição da receita Gate: ${passed}/${tests.length} testes verdes.`);
  if (failed) process.exit(1);
})();
