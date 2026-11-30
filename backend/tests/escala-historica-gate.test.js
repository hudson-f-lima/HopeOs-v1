// Escala histórica Gate (P4, D-107): a capacidade de um dia passado usa a escala que valia naquele dia,
// reconstruída pela trilha `disponibilidade_eventos` (sem migration), com cobertura real no lugar do
// `capacidadeHistoricaEstimada` fixo; e a contribuição por hora disponível (experimental) com o mesmo escopo
// nos dois lados. Motor puro com números à mão + HTTP de /insights/occupancy.
process.env.API_ACCESS_TOKEN = process.env.API_ACCESS_TOKEN || 'legacy-escala-hist-token';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const assert = require('assert');
const http = require('http');
const { env } = require('../src/config/env');
const clock = require('../src/config/clock');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { criarEscalaHistorica } = require('../src/engines/escalaHistorica');
const { ocupacaoPorProfissionalDia, somarOcupacao } = require('../src/engines/insights/metricasPeriodo');
const { computeDesempenhoSalao } = require('../src/engines/insights/desempenhoSalao');
const { createAppError } = require('../src/errors');
const { app } = require('../src/app');

const tests = [];
const test = (n, f) => tests.push({ n, f });
const E = env.DEFAULT_EMPRESA_ID;
const FUSO = 'America/Sao_Paulo';
const ANA = 'a0000000-0000-4000-8000-0000000000c1';
const BIA = 'a0000000-0000-4000-8000-0000000000c2'; // sem escala publicada

// Unidade seg–sáb 09–18. Ana hoje: seg–qua 09–18 (desde 15/11) e, desde 20/11, só segunda.
// Antes de 15/11: seg–sex 09–18. A trilha começa em 01/11 (um bloqueio qualquer criado nesse dia).
const r = (profissional_id, dia_semana, inicio = '09:00', fim = '18:00') => ({ empresa_id: E, profissional_id, dia_semana, inicio, fim, a_cada_semanas: 1, semana_ancora: null });
const reg = (diaSemana, inicio = '09:00', fim = '18:00') => ({ diaSemana, inicio, fim, aCadaSemanas: 1, semanaAncora: null });
const UNIDADE = [1, 2, 3, 4, 5, 6].map(d => r(null, d));
const SEMANAL_HOJE = UNIDADE.concat([r(ANA, 1)]);
const EVENTOS = [
  { id: 'ev0', empresa_id: E, acao: 'excecao_criar', profissional_id: ANA, created_at: '2026-11-01T12:00:00Z', antes: [], depois: [] },
  { id: 'ev1', empresa_id: E, acao: 'semanal_definir', profissional_id: ANA, created_at: '2026-11-15T13:00:00Z', antes: [1, 2, 3, 4, 5].map(d => reg(d)), depois: [1, 2, 3].map(d => reg(d)) },
  { id: 'ev2', empresa_id: E, acao: 'semanal_definir', profissional_id: ANA, created_at: '2026-11-20T13:00:00Z', antes: [1, 2, 3].map(d => reg(d)), depois: [reg(1)] }
];
const PROFS = [
  { id: ANA, empresa_id: E, nome: 'Ana', ativo: true, escala_publicada_em: '2026-10-01T00:00:00Z' },
  { id: BIA, empresa_id: E, nome: 'Bia', ativo: true, escala_publicada_em: null }
];
const empresa = (comHistorico = true, eventos = EVENTOS) => {
  const disponibilidade = { semanal: SEMANAL_HOJE, excecoes: [] };
  if (comHistorico) disponibilidade.historico = criarEscalaHistorica({ semanal: SEMANAL_HOJE, eventos, fuso: FUSO, empresaId: E });
  return { id: E, disponibilidade };
};
const capacidade = (data, emp = empresa()) => {
  const l = ocupacaoPorProfissionalDia({ agendamentos: [], comandos: [], comandoItens: [], profissionais: PROFS, empresa: emp }, data, data).find(x => x.profissionalId === ANA);
  return [l.minutosDisponiveis, l.fonteEscala];
};

test('H01 dia antes da troca usa a escala daquela época: quinta 12/11 = 540 min (seg–sex); quinta 19/11 = 0', () => {
  assert.deepStrictEqual(capacidade('2026-11-12'), [540, 'reconstruida']);
  assert.deepStrictEqual(capacidade('2026-11-19'), [0, 'reconstruida']);
});

test('H02 controle negativo: sem a trilha, o passado recebe a escala de hoje (quinta 12/11 = 0) e fica estimado', () => {
  assert.deepStrictEqual(capacidade('2026-11-12', empresa(false)), [0, 'estimada']);
});

test('H03 duas trocas em cadeia são desfeitas da mais nova para a mais antiga', () => {
  assert.deepStrictEqual([capacidade('2026-11-18')[0], capacidade('2026-11-25')[0], capacidade('2026-11-13')[0], capacidade('2026-11-23')[0]], [540, 0, 540, 540]);
});

test('H04 a troca vale a partir do dia LOCAL do evento (23h de 14/11 em São Paulo já é a escala nova no dia 14)', () => {
  const ev = [{ acao: 'semanal_definir', profissional_id: ANA, created_at: '2026-11-15T02:00:00Z', antes: [1, 2, 3, 4, 5].map(d => reg(d)) }];
  const h = criarEscalaHistorica({ semanal: SEMANAL_HOJE, eventos: ev, fuso: FUSO, empresaId: E });
  const anaNo = data => h.semanalNaData(data).filter(x => x.profissional_id === ANA).map(x => x.dia_semana);
  assert.deepStrictEqual([anaNo('2026-11-13'), anaNo('2026-11-14')], [[1, 2, 3, 4, 5], [1]]);
});

test('H05 cobertura: antes do início da trilha é estimada; a soma diz quantos dias foram reconstruídos', () => {
  assert.deepStrictEqual(capacidade('2026-10-29'), [540, 'estimada'], 'a escala mais antiga conhecida, sem prova');
  const linhas = ocupacaoPorProfissionalDia({ agendamentos: [], comandos: [], comandoItens: [], profissionais: PROFS, empresa: empresa() }, '2026-10-26', '2026-11-13');
  const s = somarOcupacao(linhas);
  // Ana trabalha seg–sex: 26–30/10 (5 dias, antes da trilha) + 02–06/11 e 09–13/11 (10 dias, reconstruídos).
  assert.deepStrictEqual([s.coberturaEscala.diasComCapacidade, s.coberturaEscala.reconstruidos, s.coberturaEscala.estimados, s.capacidadeHistoricaEstimada], [15, 10, 5, true]);
  const soNov = somarOcupacao(ocupacaoPorProfissionalDia({ agendamentos: [], comandos: [], comandoItens: [], profissionais: PROFS, empresa: empresa() }, '2026-11-02', '2026-11-13'));
  assert.deepStrictEqual([soNov.coberturaEscala.estimados, soNov.capacidadeHistoricaEstimada], [0, false]);
  const semTrilha = somarOcupacao(ocupacaoPorProfissionalDia({ agendamentos: [], comandos: [], comandoItens: [], profissionais: PROFS, empresa: empresa(true, []) }, '2026-11-16', '2026-11-16'));
  assert.strictEqual(semTrilha.capacidadeHistoricaEstimada, true, 'trilha vazia não prova nada');
});

test('H06 a unidade também é reconstruída (troca de horário da unidade)', () => {
  const ev = [{ acao: 'semanal_definir', profissional_id: null, created_at: '2026-11-10T13:00:00Z', antes: [1, 2, 3, 4, 5, 6].map(d => reg(d, '08:00', '18:00')) }];
  const h = criarEscalaHistorica({ semanal: SEMANAL_HOJE, eventos: ev, fuso: FUSO, empresaId: E });
  const unidadeNo = data => h.semanalNaData(data).filter(x => !x.profissional_id).map(x => x.inicio);
  assert.deepStrictEqual([unidadeNo('2026-11-09')[0], unidadeNo('2026-11-10')[0]], ['08:00', '09:00']);
});

test('H07 contribuição por hora disponível: mesmo escopo nos dois lados; venda de quem não tem escala fica à parte', () => {
  // 12/11: Ana tem 540 min; Bia não tem escala. Parte do salão: Ana 9.000, Bia 3.000.
  // Por hora = 9.000 × 60 ÷ 540 = 1.000. Os 3.000 da Bia ficam fora do escopo.
  const comandos = [{ id: 'c1', data: '2026-11-12', status: 'fechado', itens_liquidos_centavos: 15000, receita_empresa_centavos: 12000 }];
  const comandoItens = [
    { id: 'i1', comando_id: 'c1', tipo: 'servico', profissional_id: ANA, quantidade: 1, valor_liquido_centavos: 10000, receita_empresa_centavos: 9000 },
    { id: 'i2', comando_id: 'c1', tipo: 'servico', profissional_id: BIA, quantidade: 1, valor_liquido_centavos: 5000, receita_empresa_centavos: 3000 }
  ];
  const d = computeDesempenhoSalao({ inicio: '2026-11-12', fim: '2026-11-12', comandos, comandoItens, estornos: [], estornoItens: [], agendamentos: [], profissionais: PROFS, empresa: empresa() });
  const y = d.contribuicaoPorHoraDisponivel;
  assert.deepStrictEqual([y.centavosPorHora, y.parteSalaoNoEscopoCentavos, y.parteSalaoForaDoEscopoCentavos, y.horasDisponiveis, y.profissionaisNoEscopo, y.experimental, y.escalaEstimada], [1000, 9000, 3000, 9, 1, true, false]);
  // Controle negativo: sem a trilha, a quinta de Ana não tem escala → sem horas, null com motivo.
  const sem = computeDesempenhoSalao({ inicio: '2026-11-12', fim: '2026-11-12', comandos, comandoItens, estornos: [], estornoItens: [], agendamentos: [], profissionais: PROFS, empresa: empresa(false) }).contribuicaoPorHoraDisponivel;
  assert.deepStrictEqual([sem.centavosPorHora, sem.parteSalaoForaDoEscopoCentavos, Boolean(sem.motivo)], [null, 12000, true]);
});

// ---------- HTTP ----------
const UADM = 'c0000000-0000-4000-8000-0000000000c1';
setIdentityStore(createMemoryIdentityStore({
  app_users: [{ id: UADM, email: 'a@t', nome: 'A', ativo: true }],
  unidades: [], empresa_memberships: [{ id: 'm1', empresa_id: E, user_id: UADM, role: 'admin', status: 'ativo' }], membership_units: []
}));
setAuthProvider({ async getUser(t) { if (t !== 'h.admin.s') throw createAppError('UNAUTHENTICATED', 'x', 401); return { id: UADM }; } });
installMemoryBackend({
  empresas: [{ id: E, nome: 'A' }], profissionais: PROFS, agendamentos: [], comandos: [], comando_itens: [],
  disponibilidade_semanal: SEMANAL_HOJE.map((x, k) => ({ id: `s${k}`, ...x })), disponibilidade_excecoes: [], disponibilidade_eventos: EVENTOS
});
clock.definirRelogio(() => new Date('2026-11-26T15:00:00Z'));

let base;
function get(path) {
  return new Promise((resolve, reject) => {
    http.get(base + path, { headers: { authorization: 'Bearer h.admin.s' } }, res => {
      let raw = ''; res.on('data', c => { raw += c; });
      res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(raw) }));
    }).on('error', reject);
  });
}

test('H08 HTTP /insights/occupancy de um dia passado mede com a escala reconstruída e diz a cobertura', async () => {
  const r12 = await get('/api/insights/occupancy?from=2026-11-12&to=2026-11-12');
  assert.strictEqual(r12.status, 200, JSON.stringify(r12.data));
  const re = r12.data.data.realizada;
  assert.deepStrictEqual([re.minutosDisponiveis, re.coberturaEscala.reconstruidos, re.capacidadeHistoricaEstimada], [540, 1, false]);
  const r19 = await get('/api/insights/occupancy?from=2026-11-19&to=2026-11-19');
  assert.strictEqual(r19.data.data.realizada.minutosDisponiveis, 0);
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
  console.log(`\nEscala histórica Gate: ${passed}/${tests.length} testes verdes.`);
  if (failed) process.exit(1);
})();
