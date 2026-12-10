// Cockpit Gate (D-064): motor puro com números calculados à mão + HTTP (RBAC, isolamento, empresa_id
// da query ignorado). Hoje = domingo 2026-11-22; mês = 2026-11 (22 de 30 dias decorridos).
process.env.API_ACCESS_TOKEN = process.env.API_ACCESS_TOKEN || 'legacy-cockpit-token';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const assert = require('assert');
const http = require('http');
const { env } = require('../src/config/env');
const clock = require('../src/config/clock');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');
// Conserva o paginador real antes da instalação do repositório em memória.
const { list, listDasComandas } = SupabaseRepository.prototype;
const { computeCockpit } = require('../src/engines/insights/cockpit');
const { createAppError } = require('../src/errors');
const { app } = require('../src/app');

const tests = [];
const test = (n, f) => tests.push({ n, f });

const E = env.DEFAULT_EMPRESA_ID;
const EB = 'e0000000-0000-4000-8000-0000000000dd';
const P1 = 'a0000000-0000-4000-8000-0000000000d1';
const P2 = 'a0000000-0000-4000-8000-0000000000d2';
const UNIT = 'f0000000-0000-4000-8000-0000000000d1';
const HOJE = '2026-11-22';
const C = n => `d0000000-0000-4000-8000-00000000000${n}`;

// Comandas (itens líquidos / receita do salão / recebido / taxa):
//   k1 05/11 C1 10000/6000/10000/300   k2 10/11 C1 5000/3000/5000/200   k3 20/11 C2 8000/5000/8000/400
//   k4 15/10 C3 20000/12000/20000/200 (mês anterior, dentro de 1–22)   k5 25/10 9999 (fora de 1–22 de outubro)
//   kb: empresa B (não pode aparecer).
// Estorno e1 em 21/11 de parte de k3 (item de P1): itens 2000, receita 1200, reembolso 2000.
// Novembro: receita 10000+5000+8000−2000 = 21000; receita do salão 6000+3000+5000−1200 = 12800 → 61,0%.
//   Recebido 23000−2000 = 21000; taxas 900 → 4,3%. Outubro 1–22: receita 20000; taxas 200/20000 = 1,0%.
//   Variação (21000−20000)/20000 = 5,0%. Projeção 21000/22×30 = 28636.
// Metas de novembro: P1 faturamento 15000 + P1 produtos 5000 + P2 faturamento 10000 = 30000 → 70,0%.
//   P1: serviços 10000 (k1) + 8000 (k3) − 2000 (estorno de 21/11) = 16000 / 15000 = 106,7%. P2: 5000/10000 = 50,0%.
const comanda = (id, data, cliente, itens, receita, recebido, taxa, empresa_id = E) => ({ id, empresa_id, data, cliente_id: cliente, itens_liquidos_centavos: itens, receita_empresa_centavos: receita, total_recebido_centavos: recebido, taxa_total_centavos: taxa });
const COMANDOS = [
  comanda('k1', '2026-11-05', C(1), 10000, 6000, 10000, 300), comanda('k2', '2026-11-10', C(1), 5000, 3000, 5000, 200),
  comanda('k3', '2026-11-20', C(2), 8000, 5000, 8000, 400), comanda('k4', '2026-10-15', C(3), 20000, 12000, 20000, 200),
  comanda('k5', '2026-10-25', C(3), 9999, 5000, 9999, 0), comanda('kb', '2026-11-05', C(9), 77700, 50000, 77700, 0, EB)
];
const ITENS = [
  { id: 'i1', empresa_id: E, comando_id: 'k1', tipo: 'servico', profissional_id: P1, valor_liquido_centavos: 10000 },
  { id: 'i2', empresa_id: E, comando_id: 'k2', tipo: 'servico', profissional_id: P2, valor_liquido_centavos: 5000 },
  { id: 'i3', empresa_id: E, comando_id: 'k3', tipo: 'servico', profissional_id: P1, valor_liquido_centavos: 8000 }
];
const ESTORNOS = [{ id: 'e1', empresa_id: E, comando_id: 'k3', data: '2026-11-21', itens_centavos: 2000, receita_empresa_centavos: 1200, reembolso_centavos: 2000 }];
// D-101: a parte do salão tira o estorno pelos itens; o item estornado grava a receita do salão (1200), como o RPC 009.
const ESTORNO_ITENS = [{ id: 'x1', empresa_id: E, estorno_id: 'e1', comando_item_id: 'i3', valor_liquido_centavos: 2000, receita_empresa_centavos: 1200 }];
const METAS = [
  { empresa_id: E, profissional_id: P1, mes: '2026-11', tipo: 'faturamento', valor_alvo: 15000 },
  { empresa_id: E, profissional_id: P1, mes: '2026-11', tipo: 'produtos', valor_alvo: 5000 },
  { empresa_id: E, profissional_id: P2, mes: '2026-11', tipo: 'faturamento', valor_alvo: 10000 },
  { empresa_id: E, profissional_id: P1, mes: '2026-10', tipo: 'faturamento', valor_alvo: 99999 }
];
// Agenda: só terça aberta, 13h–18h (300 min) × 2 profissionais. Janela 25/10–21/11 tem 4 terças → 2400 min.
//   P1 às 13h (60 min, concluído) nas 4 terças = 240 vendidos → 10,0%. Tarde (13–17h): hora 13 = 240/480 = 50%,
//   14–17 = 0% → média 10% (< 50%: gargalo). Ociosos 2160 → 540 por semana (9 h).
//   Receita da janela: 10000+5000+8000+9999−2000 = 30999 / 240 min = 129,1625 c/min → 540 × = 69748 por semana.
//   Faltas em 30 dias: 10/11 e 17/11, 60 min cada = 120 min → 120 × 129,1625 = 15500 (arredondado).
const TER = { ativo: true, inicio: '13:00', fim: '18:00' };
const fechado = { ativo: false };
const EMPRESA = { id: E, nome: 'A', slot_padrao: 30, horario_por_dia: { dom: fechado, seg: fechado, ter: TER, qua: fechado, qui: fechado, sex: fechado, sab: fechado } };
const ag = (id, prof, data, horario, status, cliente = C(1)) => ({ id, empresa_id: E, profissional_id: prof, cliente_id: cliente, data, horario, duracao_min: 60, status });
const AGENDA = [
  ...['2026-10-27', '2026-11-03', '2026-11-10', '2026-11-17'].map((d, i) => ag('g' + i, P1, d, '13:00:00', 'concluido')),
  ag('f1', P1, '2026-11-10', '15:00:00', 'no_show'), ag('f2', P1, '2026-11-17', '14:00:00', 'no_show')
];
// Assinaturas. PL1 mensal 9490; PL2 anual 120000 (10000/mês); PL3 arquivado 5000 (não conta como "à venda").
//   A1 (C4, PL1, desde 01/11, paga) e A2 (C5, PL2, desde 10/01, paga) vigentes → 2 ativos, MRR 9490+10000 = 19490.
//   A3 (C6, PL1, desde 01/10, outubro pago, novembro não): 21 dias de atraso > tolerância 7 → suspensa; 9490 em aberto.
//   A4 (C7) cancelada em 05/11 → churn 1/(2+1) = 33,3%. Recorrência / receita = 19490/21000 = 92,8%.
// Avulsos frequentes (2+ comandas em 30 dias, sem assinatura vigente): só C1 → 1 × 9490 (PL1 é o mais barato à venda).
const plano = (id, preco, periodicidade, extra = {}) => ({ id, empresa_id: E, nome: id, preco_centavos: preco, periodicidade, tipo_vencimento: 'base_contratacao', dia_vencimento: null, cobranca: 'manual', tolerancia_dias: 7, disponivel_venda: true, arquivado_em: null, ...extra });
const PLANOS = [plano('PL1', 9490, 'mensal'), plano('PL2', 120000, 'anual'), plano('PL3', 5000, 'mensal', { arquivado_em: '2026-09-01T00:00:00Z' })];
const ass = (id, cliente, plano_id, inicio, extra = {}) => ({ id, empresa_id: E, cliente_id: cliente, plano_id, status: 'ativa', inicio, pausada_em: null, cancelar_no_fim_do_ciclo: false, cancelada_em: null, ...extra });
const ASSINATURAS = [ass('A1', C(4), 'PL1', '2026-11-01'), ass('A2', C(5), 'PL2', '2026-01-10'), ass('A3', C(6), 'PL1', '2026-10-01'), ass('A4', C(7), 'PL1', '2026-09-01', { status: 'cancelada', cancelada_em: '2026-11-05' })];
const paga = (assinatura_id, ciclo_inicio, valor) => ({ id: assinatura_id + ciclo_inicio, empresa_id: E, assinatura_id, ciclo_inicio, vencimento: ciclo_inicio, valor_centavos: valor, estado: 'paga', pago_em: ciclo_inicio });
const COBRANCAS = [paga('A1', '2026-11-01', 9490), paga('A2', '2026-01-10', 120000), paga('A3', '2026-10-01', 9490),
  paga('A4', '2026-09-01', 9490), paga('A4', '2026-10-01', 9490)];
const CLIENTES = [1, 2, 3, 4, 5, 6, 7].map(n => ({ id: C(n), empresa_id: E, nome: 'Cliente ' + n, ativo: true }));
const PROFS = [{ id: P1, empresa_id: E, nome: 'Ana', ativo: true }, { id: P2, empresa_id: E, nome: 'Bia', ativo: true }];

const dados = {
  hoje: HOJE, comandos: COMANDOS.filter(c => c.empresa_id === E), estornos: ESTORNOS, estornoItens: ESTORNO_ITENS, metas: METAS,
  agendamentos: AGENDA, profissionais: PROFS, empresa: EMPRESA, assinaturas: ASSINATURAS, planos: PLANOS, cobrancas: COBRANCAS,
  clientes: CLIENTES, listaEspera: [], comandoItens: ITENS
};

test('K01 faturamento × meta: 210,00 de 300,00 (70%), +5% vs. outubro 1–22, projeção 286,36', () => {
  const r = computeCockpit(dados);
  assert.deepStrictEqual([r.faturamento.realizadoCentavos, r.faturamento.metaCentavos, r.faturamento.metaPct], [21000, 30000, 70]);
  assert.deepStrictEqual([r.faturamento.mesmoPeriodoAnteriorCentavos, r.faturamento.variacaoPct, r.faturamento.projecaoCentavos], [20000, 5, 28636]);
});

test('K02 margem real 128,00 (61,0%) e taxas 4,3% do recebido (antes 1,0%)', () => {
  const r = computeCockpit(dados);
  assert.deepStrictEqual([r.margem.margemCentavos, r.margem.margemPct, r.margem.taxasPctDoRecebido, r.margem.taxasPctAnterior], [12800, 61, 4.3, 1]);
});

test('K03 ocupação 10,0% nas 4 semanas; terça à tarde 10% (gargalo); 2160 min ociosos', () => {
  const r = computeCockpit(dados);
  assert.deepStrictEqual([r.ocupacao.ocupacaoPct, r.ocupacao.minutosDisponiveis, r.ocupacao.minutosVendidos, r.ocupacao.minutosOciosos], [10, 2400, 240, 2160]);
  const ter = r.ocupacao.porDia.find(d => d.dow === 2);
  assert.deepStrictEqual([ter.aberto, ter.ocupacaoPct, ter.tardePct], [true, 10, 10]);
  assert.ok(r.ocupacao.porDia.filter(d => d.dow !== 2).every(d => d.aberto === false && d.ocupacaoPct === null), 'dia fechado não vira 0%');
});

test('K03b salão que só abre de manhã: o gargalo usa o dia inteiro (antes: sumia sem a tarde)', () => {
  // Terça 09h–12h (180 min) × 2 profissionais × 4 terças = 1440; P1 às 09h 60 min × 4 = 240 → 16,7%.
  const manha = { ...EMPRESA, horario_por_dia: { ...EMPRESA.horario_por_dia, ter: { ativo: true, inicio: '09:00', fim: '12:00' } } };
  const agenda = ['2026-10-27', '2026-11-03', '2026-11-10', '2026-11-17'].map((d, i) => ag('m' + i, P1, d, '09:00:00', 'concluido'));
  const r = computeCockpit({ ...dados, empresa: manha, agendamentos: agenda });
  const ter = r.ocupacao.porDia.find(d => d.dow === 2);
  assert.deepStrictEqual([ter.ocupacaoPct, ter.tardePct], [16.7, null]);
  const g = r.alertas.find(a => a.id === 'gargalo_ocupacao');
  assert.ok(g, 'gargalo ausente');
  assert.strictEqual(g.titulo, 'Terça: 16,7% ocupada');
  assert.match(g.porque, /o dia inteiro/);
});

test('K04 recorrência: 2 ativos, MRR 194,90, 1 suspenso (94,90 em aberto), churn 33,3%, 92,8% da receita', () => {
  const r = computeCockpit(dados).recorrencia;
  assert.deepStrictEqual([r.ativos, r.mrrCentavos, r.atrasados, r.valorEmAbertoCentavos, r.canceladasNoMes, r.churnPct, r.pctDaReceita], [2, 19490, 1, 9490, 1, 33.3, 92.8]);
});

test('K05 alertas na ordem certa, com impacto calculado e ação real', () => {
  const r = computeCockpit(dados);
  assert.deepStrictEqual(r.alertas.map(a => a.id), ['gargalo_ocupacao', 'assinantes_atrasados', 'avulsos_frequentes', 'taxas_subiram', 'faltas']);
  const [gargalo, atrasados, avulsos, , faltas] = r.alertas;
  assert.deepStrictEqual([gargalo.nivel, gargalo.impactoCentavos, gargalo.acao.destino, gargalo.acao.dow], ['alta', 69748, 'agenda', 2]);
  assert.match(gargalo.titulo, /^Terça à tarde: 10% ocupada$/);
  assert.match(gargalo.porque, /9 h livres por semana/);
  assert.deepStrictEqual([atrasados.nivel, atrasados.impactoCentavos, atrasados.clientes.map(c => c.nome)], ['alta', 9490, ['Cliente 6']]);
  assert.deepStrictEqual([avulsos.impactoCentavos, avulsos.clientes.map(c => [c.nome, c.visitas])], [9490, [['Cliente 1', 2]]]);
  assert.match(avulsos.porque, /PL1/, 'plano arquivado (mais barato) não é oferecido');
  assert.deepStrictEqual([faltas.nivel, faltas.impactoCentavos], ['info', 15500]);
  assert.strictEqual(r.saude, 'atencao');
});

test('K06 equipe: meta de P1 106,7% (estorno do mês descontado), P2 50,0%; simulador com as bases', () => {
  const r = computeCockpit(dados);
  assert.deepStrictEqual(r.equipe.map(e => [e.nome, e.ocupacaoPct, e.metaPct]), [['Ana', 20, 106.7], ['Bia', 0, 50]]);
  assert.deepStrictEqual(r.simulador, { avulsosFrequentes: 1, planoMaisBaratoMensalCentavos: 9490, minutosOciosos28d: 2160, minutosFalta30d: 120, receitaPorMinutoCentavos: 129.16 });
});

test('K07 profissional saturado: 90%+ e alguém esperando por ele → alerta para a escala', () => {
  const cheia = ['2026-10-27', '2026-11-03', '2026-11-10', '2026-11-17'].flatMap((d, i) => ['13', '14', '15', '16', '17'].map(h => ag(`p2${i}${h}`, P2, d, `${h}:00:00`, 'concluido')));
  const r = computeCockpit({ ...dados, agendamentos: AGENDA.concat(cheia), listaEspera: [{ id: 'w1', empresa_id: E, profissional_id: P2, status: 'aguardando' }] });
  const a = r.alertas.find(x => x.id === 'profissional_saturado:' + P2);
  assert.ok(a, 'alerta ausente');
  assert.deepStrictEqual([a.titulo, a.acao.destino], ['Bia: 100% ocupado e 1 na espera', 'escalas']);
  const semEspera = computeCockpit({ ...dados, agendamentos: AGENDA.concat(cheia) });
  assert.ok(!semEspera.alertas.some(x => x.id.startsWith('profissional_saturado')), 'sem espera não há alerta');
});

test('K07b trabalho fora da escala não satura nem esconde ociosidade: alertas usam só a grade', () => {
  // P2 trabalha 08h–13h nas 4 terças (5 × 60 min), antes da escala de 13h–18h, com alguém na espera.
  //   Realizada de P2: 1200 ÷ 1200 = 100%. Preenchimento da grade: 0 ÷ 1200 = 0% → sem "saturado".
  //   Terça (dia da semana): a grade continua 240 ÷ 2400 = 10% → o gargalo segue igual ao da base (K-série).
  const cedo = ['2026-10-27', '2026-11-03', '2026-11-10', '2026-11-17'].flatMap((d, i) => ['08', '09', '10', '11', '12'].map(h => ag(`c2${i}${h}`, P2, d, `${h}:00:00`, 'concluido')));
  const base = computeCockpit(dados);
  const r = computeCockpit({ ...dados, agendamentos: AGENDA.concat(cedo), listaEspera: [{ id: 'w1', empresa_id: E, profissional_id: P2, status: 'aguardando' }] });
  const bia = r.equipe.find(e => e.profissionalId === P2);
  assert.deepStrictEqual([bia.ocupacaoRealizadaPct, bia.ocupacaoPct], [100, 0]);
  assert.ok(!r.alertas.some(x => x.id.startsWith('profissional_saturado')), 'fora da escala não pode gerar alerta de saturado');
  const terca = l => l.ocupacao.porDia.find(d => d.dow === 2);
  assert.strictEqual(terca(r).ocupacaoPct, terca(base).ocupacaoPct);
  const gargalo = l => l.alertas.find(x => x.id === 'gargalo_ocupacao');
  assert.ok(gargalo(r) && gargalo(base), 'gargalo deve continuar');
  assert.strictEqual(gargalo(r).titulo, gargalo(base).titulo);
});

test('K08 sem dados: nada inventado — sem alertas, sem meta, ocupação e churn nulos, saúde "ok"', () => {
  const r = computeCockpit({ hoje: HOJE });
  assert.deepStrictEqual(r.alertas, []);
  assert.strictEqual(r.saude, 'ok');
  assert.deepStrictEqual([r.faturamento.metaCentavos, r.faturamento.metaPct, r.faturamento.variacaoPct, r.ocupacao.ocupacaoPct, r.recorrencia.churnPct, r.margem.margemPct], [null, null, null, null, null, null]);
  assert.strictEqual(r.simulador.receitaPorMinutoCentavos, null);
  const cedo = computeCockpit({ ...dados, hoje: '2026-11-05' });
  assert.strictEqual(cedo.faturamento.projecaoCentavos, null, 'antes do dia 7 não projeta');
  assert.match(cedo.faturamento.projecaoNota, /amostra pequena/);
});

// ---------- HTTP ----------
const U = { admin: 'c0000000-0000-4000-8000-0000000000d1', gestor: 'c0000000-0000-4000-8000-0000000000d2', recep: 'c0000000-0000-4000-8000-0000000000d3', prof: 'c0000000-0000-4000-8000-0000000000d4', adminB: 'c0000000-0000-4000-8000-0000000000d5' };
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
  empresas: [EMPRESA, { id: EB, nome: 'B' }],
  profissionais: PROFS.concat([{ id: 'a0000000-0000-4000-8000-0000000000db', empresa_id: EB, nome: 'Zeca', ativo: true }]),
  comandos: COMANDOS, comando_itens: ITENS, comanda_estornos: ESTORNOS, comanda_estorno_itens: ESTORNO_ITENS, metas: METAS,
  agendamentos: AGENDA, assinatura_planos: PLANOS, assinaturas: ASSINATURAS, assinatura_cobrancas: COBRANCAS, clientes: CLIENTES, lista_espera: []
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

test('K09 HTTP: admin e gestor recebem o mesmo cockpit do motor', async () => {
  for (const t of ['h.admin.s', 'h.gestor.s']) {
    const r = await request('/api/cockpit', t);
    assert.strictEqual(r.status, 200, t);
    assert.deepStrictEqual([r.data.data.hoje, r.data.data.faturamento.realizadoCentavos, r.data.data.alertas.length], [HOJE, 21000, 5], t);
  }
});

test('K10 isolamento: empresa B não vê A; empresa_id na query é ignorado', async () => {
  const b = await request(`/api/cockpit?empresa_id=${E}`, 'h.adminb.s');
  assert.strictEqual(b.status, 200);
  assert.strictEqual(b.data.data.faturamento.realizadoCentavos, 77700, 'só a comanda da própria empresa');
  assert.ok(!JSON.stringify(b.data).includes('Cliente 1'), 'nenhum nome de cliente de A');
});

test('K11 RBAC: recepção e profissional 403; sem token 401', async () => {
  assert.strictEqual((await request('/api/cockpit', 'h.recep.s')).status, 403);
  assert.strictEqual((await request('/api/cockpit', 'h.prof.s')).status, 403);
  assert.strictEqual((await request('/api/cockpit', null)).status, 401);
});

// D-092: o Painel pede o Cockpit do mês do fim do período. Mês passado = o mesmo motor no último dia dele.
// Outubro: k4 20000 + k5 9999 = 29999 (k5 é de 25/10: fora de "1–22", dentro do mês inteiro); meta de outubro 99999 → 30,0%.
test('K12 HTTP ?mes=: mês passado inteiro pelo mesmo motor; mês atual = padrão; futuro e inválido 422', async () => {
  const out = await request('/api/cockpit?mes=2026-10');
  assert.strictEqual(out.status, 200);
  const motor = computeCockpit({ ...dados, hoje: '2026-10-31', minutoAtual: 1440 });
  assert.deepStrictEqual([out.data.data.hoje, out.data.data.faturamento.realizadoCentavos, out.data.data.faturamento.metaCentavos, out.data.data.faturamento.metaPct],
    ['2026-10-31', 29999, 99999, 30], 'outubro inteiro, com a meta de outubro');
  assert.strictEqual(JSON.stringify(out.data.data.faturamento), JSON.stringify(motor.faturamento), 'nenhuma regra nova: é o motor com outro "hoje"');
  assert.deepStrictEqual([out.data.data.ocupacaoMes.de, out.data.data.ocupacaoMes.ate], ['2026-10-01', '2026-10-31']);
  const atual = await request('/api/cockpit?mes=2026-11');
  const padrao = await request('/api/cockpit');
  assert.strictEqual(JSON.stringify(atual.data.data), JSON.stringify(padrao.data.data), 'mês atual = sem parâmetro');
  for (const q of ['mes=2026-12', 'mes=2026-13', 'mes=11-2026', 'mes=abc']) {
    const r = await request('/api/cockpit?' + q);
    assert.strictEqual(r.status, 422, q);
  }
  assert.strictEqual((await request('/api/cockpit?mes=2026-10', 'h.recep.s')).status, 403, 'a permissão não muda');
  const b = await request('/api/cockpit?mes=2026-10&empresa_id=' + E, 'h.adminb.s');
  assert.strictEqual(b.data.data.faturamento.realizadoCentavos, 0, 'empresa B: outubro sem comandas; tenant do token');
});

const pathDesempenho = '/api/cockpit/desempenho';

test('D01 desempenho: RBAC, tenant do token, mês até hoje local e limites de período', async () => {
  clock.definirRelogio(() => new Date('2026-12-01T01:15:00Z')); // ainda é 30/11 em São Paulo
  try {
    for (const token of ['h.admin.s', 'h.gestor.s']) {
      const r = await request(pathDesempenho, token);
      assert.strictEqual(r.status, 200);
      assert.deepStrictEqual([r.data.data.inicio, r.data.data.fim], ['2026-11-01', '2026-11-30']);
    }
    const b = await request(pathDesempenho + '?empresa_id=' + E, 'h.adminb.s');
    assert.strictEqual(b.data.data.faturamentoCentavos, 77700);
    assert.strictEqual(b.data.data.resultadoFinanceiro.diferencaConciliacaoCentavos, 27700, 'divergência preservada em vez de inventar um custo');
    assert.strictEqual((await request(pathDesempenho, null)).status, 401);
    for (const token of ['h.recep.s', 'h.prof.s']) assert.strictEqual((await request(pathDesempenho, token)).status, 403);
    for (const q of ['fim=2026-02-30', 'inicio=2026-11-20&fim=2026-11-19', 'fim=2026-12-01', 'inicio=2024-01-01']) {
      assert.strictEqual((await request(pathDesempenho + '?' + q)).status, 422, q);
    }
  } finally { clock.definirRelogio(() => new Date('2026-11-22T15:00:00Z')); }
});

test('D02 desempenho reconcilia o ledger misto, conta visitas identificadas e divide pelas horas de toda a escala', async () => {
  const dia = '2026-11-17'; // terça, 5 horas por profissional
  const venda = (id, cliente_id, valor, comissao, taxa, custo) => ({
    id, empresa_id: E, cliente_id, data: dia, status: 'fechado', itens_liquidos_centavos: valor,
    total_comissao_centavos: comissao, taxa_servico_centavos: taxa, total_custo_produtos_centavos: custo,
    receita_empresa_centavos: valor - comissao - taxa - custo, gorjeta_bruta_centavos: 100, taxa_gorjeta_centavos: 8
  });
  const item = (id, comando_id, tipo, quantidade, receita_empresa_centavos) =>
    ({ id, empresa_id: E, comando_id, tipo, quantidade, receita_empresa_centavos });
  const visita = (id, data, cliente, status, minutos) => ({ ...ag(id, P1, data, '13:00:00', status, cliente), duracao_min: minutos });
  installMemoryBackend({
    empresas: [EMPRESA], profissionais: PROFS, agendamentos: [
      visita('anterior', '2025-11-18', C(1), 'concluido', 20), visita('recente', '2026-11-01', C(1), 'fechado', 20),
      visita('fora-da-janela', '2025-11-17', C(2), 'concluido', 20), visita('dentro', '2026-09-11', C(2), 'fechado', 20),
      visita('primeiro', dia, C(1), 'concluido', 20), visita('segundo', dia, C(1), 'fechado', 30),
      visita('outro', dia, C(2), 'concluido', 30), visita('marcado', dia, C(3), 'confirmado', 15),
      visita('faltou', dia, C(4), 'no_show', 60)
    ],
    comandos: [venda('mista', C(1), 16000, 3400, 300, 1500), venda('sem-cliente', null, 0, 0, 0, 0),
      venda('assinante', C(4), 0, 0, 0, 0), venda('so-produto', C(3), 2000, 0, 0, 500), { ...venda('antiga', C(4), 2000, 400, 0, 500), data: '2025-01-01' }],
    comando_itens: [item('s', 'mista', 'servico', 1, 6800), item('p', 'mista', 'produto', 3, 4000),
      item('s0', 'sem-cliente', 'servico', 1, 0), item('coberto', 'assinante', 'servico', 1, 0), item('p1', 'so-produto', 'produto', 1, 1500), item('p2', 'antiga', 'produto', 1, 1100)],
    comanda_estornos: [
      { id: 'es', empresa_id: E, comando_id: 'mista', tipo: 'parcial', data: dia, itens_centavos: 4000, comissao_centavos: 1200, receita_empresa_centavos: 2800 },
      { id: 'ep', empresa_id: E, comando_id: 'antiga', tipo: 'total', data: dia, itens_centavos: 2000, comissao_centavos: 400, receita_empresa_centavos: 1600 },
      { id: 'ef', empresa_id: E, comando_id: 'so-produto', tipo: 'total', data: '2026-11-18', itens_centavos: 2000, comissao_centavos: 0, receita_empresa_centavos: 2000 }
    ],
    comanda_estorno_itens: [
      { id: 'xs', empresa_id: E, estorno_id: 'es', comando_id: 'mista', comando_item_id: 's', quantidade: 1, receita_empresa_centavos: 2800 },
      { id: 'xp', empresa_id: E, estorno_id: 'ep', comando_id: 'antiga', comando_item_id: 'p2', quantidade: 1, receita_empresa_centavos: 1600, devolve_estoque: false },
      { id: 'xf', empresa_id: E, estorno_id: 'ef', comando_id: 'so-produto', comando_item_id: 'p1', quantidade: 1, receita_empresa_centavos: 2000 }
    ]
  });
  const relatorio = async (inicio, fim) => {
    const r = await request(pathDesempenho + '?inicio=' + inicio + '&fim=' + fim);
    assert.strictEqual(r.status, 200);
    return r.data.data;
  };
  const r = await relatorio(dia, dia);
  const esperado = {
    // Ticket da coorte (D-071): (16000 + 0 + 0 + 2000 − 4000 do estorno parcial da própria "mista") ÷ 4 = 3500.
    // O estorno de "antiga" (venda de 2025) não entra no ticket: aparece em estornosVendasAnteriores (2000).
    // Antes da D-071 o ticket era 12000 ÷ 4 = 3000, puxado para baixo por aquele estorno antigo.
    inicio: dia, fim: dia, faturamentoCentavos: 12000, comandas: 4, ticketMedioCentavos: 3500, estornosVendasAnterioresCentavos: 2000,
    visitasIdentificadas: 3, atendimentosSemCliente: true, produtosUnidades: 3,
    minutosOcupados: 30, minutosDisponiveis: 600, minutosForaDaEscala: 0, ocupacaoPct: 5, clientesIdentificados: 3, clientesFieis: 1,
    minutosRealizados: 80, minutosSobrepostos: 30, ocupacaoRealizadaPct: 13.3, preenchimentoGradePct: 5,
    parteSalaoServicosCentavos: 4000, parteSalaoServicosPorHoraCentavos: 400,
    resultadoFinanceiro: { faturamentoCentavos: 12000, parteSalaoCentavos: 7900, comissoesCentavos: 1800,
      taxasItensCentavos: 300, custoProdutosVendidosCentavos: 2000, diferencaConciliacaoCentavos: 0,
      taxaGorjetaEstornadaCentavos: 0, outraDiferencaCentavos: 0 }
  };
  for (const [campo, valor] of Object.entries(esperado)) assert.deepStrictEqual(r[campo], valor, campo);
  const soEstorno = await relatorio('2026-11-18', '2026-11-18');
  assert.deepStrictEqual([soEstorno.faturamentoCentavos, soEstorno.produtosUnidades, soEstorno.comandas, soEstorno.ticketMedioCentavos,
    soEstorno.minutosDisponiveis, soEstorno.parteSalaoServicosPorHoraCentavos, soEstorno.atendimentosSemCliente],
    [-2000, -1, 0, null, 0, null, false]);
  assert.strictEqual(soEstorno.estornosVendasAnterioresCentavos, 2000, 'estorno do dia 18 é de venda do dia 17');
  // 17 a 18: "so-produto" foi estornada por inteiro dentro do período e sai da coorte.
  // Ticket = (16000 + 0 + 0 − 4000) ÷ 3 = 4000 (antes da D-071: 10000 ÷ 3 = 3333).
  const incluiEstornoTotal = await relatorio(dia, '2026-11-18');
  assert.deepStrictEqual([incluiEstornoTotal.faturamentoCentavos, incluiEstornoTotal.comandas, incluiEstornoTotal.ticketMedioCentavos,
    incluiEstornoTotal.estornosVendasAnterioresCentavos], [10000, 3, 4000, 2000]);
});

test('D04 fonte única (D-071): Cockpit e Desempenho mostram o mesmo faturamento e a mesma ocupação no mesmo período', async () => {
  installMemoryBackend({
    empresas: [EMPRESA], profissionais: PROFS, comandos: COMANDOS, comando_itens: ITENS, comanda_estornos: ESTORNOS,
    comanda_estorno_itens: ESTORNO_ITENS, metas: METAS, agendamentos: AGENDA, assinatura_planos: PLANOS, assinaturas: ASSINATURAS,
    assinatura_cobrancas: COBRANCAS, clientes: CLIENTES, lista_espera: []
  });
  const ck = (await request('/api/cockpit')).data.data;
  const de = (await request(pathDesempenho)).data.data; // padrão: 1º do mês até hoje
  assert.deepStrictEqual([de.inicio, de.fim], ['2026-11-01', '2026-11-22']);
  assert.deepStrictEqual([ck.ocupacaoMes.de, ck.ocupacaoMes.ate], [de.inicio, de.fim], 'mesmo período');
  // Faturamento 1–22/11: 10000 + 5000 + 8000 − 2000 (estorno de 21/11) = 21000.
  assert.strictEqual(ck.faturamento.realizadoCentavos, 21000);
  assert.strictEqual(de.faturamentoCentavos, ck.faturamento.realizadoCentavos);
  // Ocupação 1–22/11: terças 03, 10 e 17 × 300 min × 2 profissionais = 1800 min; ocupados 3 × 60 = 180 → 10,0%.
  // As faltas (no_show) não ocupam a cadeira.
  assert.deepStrictEqual([ck.ocupacaoMes.minutosOcupados, ck.ocupacaoMes.minutosDisponiveis, ck.ocupacaoMes.ocupacaoPct], [180, 1800, 10]);
  assert.deepStrictEqual([de.minutosOcupados, de.minutosDisponiveis, de.ocupacaoPct],
    [ck.ocupacaoMes.minutosOcupados, ck.ocupacaoMes.minutosDisponiveis, ck.ocupacaoMes.ocupacaoPct]);
  // Ticket da coorte: (10000 + 5000 + 8000 − 2000 do estorno parcial de k3) ÷ 3 = 7000.
  assert.deepStrictEqual([de.comandas, de.ticketMedioCentavos, de.estornosVendasAnterioresCentavos], [3, 7000, 0]);
});

test('D05 conciliação: parte do salão pelos itens (D-101); a taxa da gorjeta devolvida aparece à parte, fora da parte do salão', async () => {
  const d = '2026-11-17';
  installMemoryBackend({
    empresas: [EMPRESA], profissionais: PROFS, agendamentos: [],
    comandos: [{ id: 'g', empresa_id: E, cliente_id: C(1), data: d, status: 'fechado', itens_liquidos_centavos: 10000,
      total_comissao_centavos: 4000, taxa_servico_centavos: 300, total_custo_produtos_centavos: 0, receita_empresa_centavos: 5700 }],
    comando_itens: [{ id: 'gi', empresa_id: E, comando_id: 'g', tipo: 'servico', quantidade: 1, receita_empresa_centavos: 5700 }],
    // Estorno total: itens 10000, comissão 4000, gorjeta bruta 1000 com taxa 50 → receita do estorno 10000 − 4000 + 50 = 6050.
    comanda_estornos: [{ id: 'ge', empresa_id: E, comando_id: 'g', tipo: 'total', data: d, itens_centavos: 10000, comissao_centavos: 4000, receita_empresa_centavos: 6050,
      gorjeta_bruta_centavos: 1000, gorjeta_liquida_centavos: 950 }],
    comanda_estorno_itens: [{ id: 'gx', empresa_id: E, estorno_id: 'ge', comando_id: 'g', comando_item_id: 'gi', quantidade: 1, receita_empresa_centavos: 6000 }]
  });
  const r = (await request(pathDesempenho + '?inicio=' + d + '&fim=' + d)).data.data.resultadoFinanceiro;
  // D-101: parte do salão pelos itens = 5700 − 6000 = −300 (a taxa de 300 não volta); comissão 0; taxas 300.
  // Diferença = 0 − (−300) − 0 − 300 − 0 = 0. A taxa da gorjeta devolvida (50) é linha explicada, fora da ponte (R-08).
  assert.deepStrictEqual([r.faturamentoCentavos, r.parteSalaoCentavos, r.comissoesCentavos, r.taxasItensCentavos],
    [0, -300, 0, 300]);
  assert.deepStrictEqual([r.diferencaConciliacaoCentavos, r.taxaGorjetaEstornadaCentavos, r.outraDiferencaCentavos], [0, 50, 0]);
});

test('D05b conciliação: estorno sem itens gravados não fecha a ponte; a falta vira divergência, nunca taxa de gorjeta (D-101)', async () => {
  const d = '2026-11-17';
  installMemoryBackend({
    empresas: [EMPRESA], profissionais: PROFS, agendamentos: [], comando_itens: [], comanda_estorno_itens: [],
    comandos: [{ id: 'h', empresa_id: E, cliente_id: C(1), data: d, status: 'fechado', itens_liquidos_centavos: 10000,
      total_comissao_centavos: 4000, taxa_servico_centavos: 300, total_custo_produtos_centavos: 0, receita_empresa_centavos: 5700 }],
    // O cabeçalho do estorno diz 6080, mas nenhum item estornado foi gravado: pelos itens o salão não perdeu nada,
    // parte 5700, e a ponte fica 0 − 5700 − 0 − 300 − 0 = −6000 sem causa. A taxa da gorjeta (50) não cobre a falta.
    comanda_estornos: [{ id: 'he', empresa_id: E, comando_id: 'h', tipo: 'total', data: d, itens_centavos: 10000, comissao_centavos: 4000, receita_empresa_centavos: 6080,
      gorjeta_bruta_centavos: 1000, gorjeta_liquida_centavos: 950 }]
  });
  const r = (await request(pathDesempenho + '?inicio=' + d + '&fim=' + d)).data.data.resultadoFinanceiro;
  assert.deepStrictEqual([r.diferencaConciliacaoCentavos, r.taxaGorjetaEstornadaCentavos, r.outraDiferencaCentavos], [-6000, 50, -6000]);
});

test('D06 atendimento em domingo fechado entra na produção e deixa a grade de segunda livre', async () => {
  // Cenário da revisão do PR #63: segunda 23/11 com 60 min de escala e nenhum atendimento; domingo 22/11
  // fechado com um atendimento concluído de 30 min. Antes: 30 ocupados ÷ 60 disponíveis = 50%.
  const SEG = { ativo: true, inicio: '09:00', fim: '10:00' };
  const empresa = { id: E, nome: 'A', slot_padrao: 30, horario_por_dia: { dom: fechado, seg: SEG, ter: fechado, qua: fechado, qui: fechado, sex: fechado, sab: fechado } };
  const { ocupacaoDoPeriodo } = require('../src/engines/insights/metricasPeriodo');
  const r = ocupacaoDoPeriodo({
    empresa, profissionais: [{ id: P1, empresa_id: E, nome: 'Ana', ativo: true }],
    agendamentos: [{ ...ag('dom', P1, '2026-11-22', '10:00:00', 'concluido'), duracao_min: 30 }]
  }, '2026-11-22', '2026-11-23');
  assert.deepStrictEqual([r.ocupacaoRealizadaPct, r.preenchimentoGradePct, r.minutosRealizados, r.minutosDisponiveis, r.minutosForaDaEscala], [50, 0, 30, 60, 30]);
});

test('D07 ticket igual no quadro Margem e no Desempenho: venda com gorjeta e estorno de venda do mês anterior', async () => {
  const d = '2026-11-17';
  installMemoryBackend({
    empresas: [EMPRESA], profissionais: PROFS, agendamentos: [], comando_gorjetas: [], comanda_estorno_gorjetas: [], comanda_estorno_itens: [],
    comandos: [
      // Venda de novembro: itens 10000, recebido 11000 (gorjeta de 1000).
      { id: 'n1', empresa_id: E, cliente_id: C(1), data: d, status: 'fechado', itens_liquidos_centavos: 10000, total_recebido_centavos: 11000 },
      // Venda de outubro, estornada em novembro.
      { id: 'o1', empresa_id: E, cliente_id: C(2), data: '2026-10-20', status: 'fechado', itens_liquidos_centavos: 4000, total_recebido_centavos: 4000 }
    ],
    comando_itens: [], comando_pagamentos: [],
    comanda_estornos: [{ id: 'eo', empresa_id: E, comando_id: 'o1', tipo: 'total', data: d, itens_centavos: 4000, comissao_centavos: 0, receita_empresa_centavos: 4000, reembolso_centavos: 4000 }],
    comanda_estorno_pagamentos: [{ id: 'eop', empresa_id: E, estorno_id: 'eo', comando_id: 'o1', forma_code: 'pix', valor_centavos: 4000 }]
  });
  const { InsightsService } = require('../src/services/InsightsService');
  const margem = await new InsightsService(E).loadMarginInsights('2026-11-01', '2026-11-22');
  const desempenho = (await request(pathDesempenho)).data.data;
  // Coorte de novembro: só n1, sem gorjeta → 10000. Antes, a Margem dava (11000 − 4000) ÷ 1 = 7000.
  assert.strictEqual(desempenho.ticketMedioCentavos, 10000);
  assert.strictEqual(margem.ticketMedioCentavos, desempenho.ticketMedioCentavos);
});

test('D08 Cockpit e Desempenho entregam 150% realizados, 100% preenchidos e 15 min em cada diagnóstico', async () => {
  const dia = '2026-11-01'; // domingo, 1º dia do mês: mesma janela nas duas rotas
  const escala = Object.fromEntries(Object.keys(EMPRESA.horario_por_dia).map(d => [d, fechado]));
  escala.dom = { ativo: true, inicio: '09:00', fim: '10:00' };
  installMemoryBackend({
    empresas: [{ ...EMPRESA, horario_por_dia: escala }], profissionais: [PROFS[0]],
    agendamentos: ['09:00:00', '09:30:00'].map((hora, i) => ({
      ...ag('encaixe' + i, P1, dia, hora, 'concluido'), duracao_min: 45
    }))
  });
  clock.definirRelogio(() => new Date('2026-11-01T16:00:00Z'));
  try {
    for (const path of ['/api/cockpit', pathDesempenho]) {
      const resposta = await request(path);
      assert.strictEqual(resposta.status, 200, path);
      const dados = resposta.data.data;
      const o = dados.ocupacaoMes || dados;
      assert.deepStrictEqual([o.ocupacaoRealizadaPct, o.preenchimentoGradePct, o.minutosSobrepostos, o.minutosForaDaEscala], [150, 100, 15, 15], path);
    }
  } finally { clock.definirRelogio(() => new Date('2026-11-22T15:00:00Z')); }
});

test('D09 Margem e Desempenho distinguem ausência de comandas de uma cortesia de valor zero', async () => {
  const dia = '2026-11-17';
  for (const [comandos, esperado] of [[[], null], [[{ ...comanda('cortesia', dia, C(1), 0, 0, 0, 0), status: 'fechado' }], 0]]) {
    installMemoryBackend({ empresas: [EMPRESA], profissionais: PROFS, comandos });
    for (const path of [pathDesempenho + '?inicio=' + dia + '&fim=' + dia, '/api/insights/margin?from=' + dia + '&to=' + dia]) {
      const resposta = await request(path);
      assert.strictEqual(resposta.status, 200, path);
      assert.strictEqual(resposta.data.data.ticketMedioCentavos, esperado, path);
    }
  }
});

test('D10 mês anterior usa o fuso do salão em cada consulta, inclusive após a virada', async () => {
  installMemoryBackend({ empresas: [EMPRESA], profissionais: PROFS });
  try {
    for (const [hora, inicio, fim] of [
      ['2026-12-01T02:55:00Z', '2026-10-01', '2026-10-31'],
      ['2026-12-01T03:05:00Z', '2026-11-01', '2026-11-30'],
      ['2028-03-01T03:05:00Z', '2028-02-01', '2028-02-29']
    ]) {
      clock.definirRelogio(() => new Date(hora));
      const r = await request(pathDesempenho + '?mes=anterior');
      assert.strictEqual(r.status, 200);
      assert.deepStrictEqual([r.data.data.inicio, r.data.data.fim, r.data.data.periodoPredefinido], [inicio, fim, 'anterior']);
    }
    assert.strictEqual((await request(pathDesempenho + '?mes=anterior&inicio=2026-11-01')).status, 422);
  } finally { clock.definirRelogio(() => new Date('2026-11-22T15:00:00Z')); }
});

test('D03 o repositório pagina mais de 1000 itens do mesmo lote, em ordem e com tenant', async () => {
  const itens = Array.from({ length: 1207 }, (_, id) => ({ id, empresa_id: E, comando_id: 'k' }));
  const paginas = [];
  const supabase = { from(t) {
    assert.strictEqual(t, 'comando_itens');
    return {
      select(campos) { assert.strictEqual(campos, 'id,comando_id'); return this; },
      eq(coluna, valor) { assert.deepStrictEqual([coluna, valor], ['empresa_id', E]); return this; },
      in(coluna, ids) { assert.deepStrictEqual([coluna, ids], ['comando_id', ['k']]); return this; },
      order(coluna) { assert.strictEqual(coluna, 'id'); return this; },
      range(de, ate) { paginas.push([de, ate]); return { data: itens.slice(de, ate + 1) }; }
    };
  } };
  const resultado = await listDasComandas.call({ empresaId: E, supabase, list }, 'comando_itens', ['k', 'k'], 'id,comando_id');
  assert.deepStrictEqual(paginas, [[0, 999], [1000, 1999]]);
  assert.deepStrictEqual(resultado, itens);
});

test('K UI listeners reais: resultado em centavos ou dados insuficientes', async () => {
  await require('./helpers/simuladores-ui').painel();
});
test('K UI controle negativo: remover feedback é detectado', async () => {
  await assert.rejects(() => require('./helpers/simuladores-ui').painel(s => s.replace('  simular();\n}', '  // listener sem estado inicial\n}')), { name: 'AssertionError' });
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
  console.log(`\nCockpit Gate: ${passed}/${tests.length} testes verdes.`);
  if (failed) process.exit(1);
})();
