process.env.API_ACCESS_TOKEN ||= 'ci-dummy-token';
process.env.SUPABASE_URL ||= 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY ||= 'gate-ocupacao-leitura';
process.env.APP_TIMEZONE ||= 'America/Sao_Paulo';

// D-097 — A ocupação lê as comandas fora do período uma vez só. A regra de vínculo da D-071 não muda;
// muda só a forma de leitura. Provas:
//   1. Impressões: ocupação e Desempenho do salão dão o MESMO sha256 de JSON que o código anterior
//      (gravadas rodando o commit 3285f06 sobre esta fixture, com o `list` fiel ao PostgREST), no caminho
//      novo e no de reserva (teto baixo).
//   2. Fontes: carregarVinculosDeProducao dá as mesmas agendas e comandas, NA MESMA ORDEM, que a versão
//      anterior copiada abaixo, em vários períodos, duas fixtures e três tetos.
//   3. Cobertura: a fixture tem de fato os casos que o `ilike` de substring traz.
//   4. Leituras: nenhuma busca por snapshot no caminho novo; o caminho de reserva só acima do teto.
//   5. Controles negativos: ordem trocada, recibo a menos ou fixture mudada mudam a impressão.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test, after } = require('node:test');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');
const producao = require('../src/repositories/producaoPeriodo');
const { comandoIdDoAgendamento } = require('../src/services/CheckoutReplay');
const { idAgendaDoRecibo, CAMPOS_AGENDA_PRODUCAO, CAMPOS_COMANDA_PRODUCAO } = require('../src/engines/insights/eventosProducao');
const { addDays } = require('../src/engines/insights/retention');
const { gerarFixture, instalarPostgrestFiel, calcularImpressoes, CENARIOS_OCUPACAO, EMPRESA, OUTRA_EMPRESA, HOJE } = require('./ocupacao-leitura-fixture');

const sha = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const FIXTURES = { principal: gerarFixture(), lojaNova: gerarFixture({ semente: 98, diasHistorico: 33 }) };
const TETO_PADRAO = producao.LIMITES.teto;
after(() => { producao.LIMITES.teto = TETO_PADRAO; });

// sha256 do JSON das rotas no código anterior à D-097 (commit 3285f06), mesma fixture, `list` fiel.
// D-101: as impressões do Desempenho foram regravadas porque a parte do salão passou a tirar o estorno pelos
// ITENS estornados. Nesta fixture o item estornado não traz `comando_id` (a 009 exige), a rota não o carrega
// e a ponte mostra a falta como diferença sem causa. Conferido: repondo na saída nova só parteSalao,
// diferencaConciliacao e outraDiferenca pela conta antiga do cabeçalho, o sha256 volta a ser o de 3285f06.
const REFERENCIA = {
  principal: {
    'ocupacao 2026-11-01..2026-11-29': '8e8f32c77edfa980ba6648898e01fdf3c1b2aa3b5a4b4f3d6259351ad9a6d37a',
    'ocupacao 2026-10-01..2026-10-31': '5c6c2d3af3f014677830f6a1b532375adef1bd230cd4f46c7a0df9d34f50861f',
    'ocupacao 2026-11-20..2026-11-20': 'b0ea35ef8f2fab2bc0e3d208cfd64ac2625e094b4219e689e4aca73dea0683c4',
    'ocupacao 2026-11-23..2026-12-05': '7343bc2c93c92863e38ca0480f4316f7221bc01b814b9a5386cf389b1db7708a',
    'ocupacao 2026-06-01..2026-08-31': 'd1912d2fe583fd5b64e61cc75cf754df4c3098146576784631b269913641d7d1',
    'desempenho {"mes":"atual"}': '39cc63250fff98c29823076e9f0d42413addbc74ffc8f6e15fed9a473b739528',
    'desempenho {"mes":"anterior"}': 'cc6a73f26f7be7876905ca40025a2250370ddbf399dffb03ec70042f7ecbb4cc',
    'desempenho {"inicio":"2026-09-15","fim":"2026-11-10"}': '50489a777515944456a0b294b9ef6cfb53442f2c5b0f64940f9c0417e4bbc672'
  },
  lojaNova: {
    'ocupacao 2026-11-01..2026-11-29': 'd7cd1654fcabb111b4db6cfb603e027f998167b6aa40c9f29ce20c949384106b',
    'ocupacao 2026-10-01..2026-10-31': '2a4c341d73776c972ffc5278e3177975e7dd8a66b54a15c96654d515e45a4229',
    'ocupacao 2026-11-20..2026-11-20': '35adb7d2a8591c9bef908ed126dd65c36dec7b5105ca4400506decf3bc4cb5a4',
    'ocupacao 2026-11-23..2026-12-05': 'a105dcc460a9d9a6486b58f6a212887633c641db2460ecfcf832794ea9541ee7',
    'ocupacao 2026-06-01..2026-08-31': 'b54c808f3229432a9627c97296d36ac176a57fed19af645d0b2cdfc1b08c899a',
    'desempenho {"mes":"atual"}': 'e3487afd71241cee4d29d2c2c94ef893c45a0e7404a21b7227acd3deca7f6896',
    'desempenho {"mes":"anterior"}': '26964e713e5933cb56e00ed0c2cacf9f9ffa27c14719df94d275f25dee1a794b',
    'desempenho {"inicio":"2026-09-15","fim":"2026-11-10"}': 'e2efa7a81884fc9748b927c812f88b96fbd31844ce39c7743305afbde94f2176'
  }
};

// ---- Referência: carregarVinculosDeProducao anterior à D-097, copiada como estava ----
async function porLotesAnterior(repo, tabela, campos, opcao, valores, extra = {}) {
  const linhas = [];
  for (let i = 0; i < valores.length; i += 40) {
    linhas.push(...await repo.list(tabela, { empresa_id: repo.empresaId }, {
      campos, [opcao]: valores.slice(i, i + 40), ordem: 'id', ...extra
    }));
  }
  return linhas;
}
async function recibosForaDoPeriodoAnterior(repo, vinculos, foraPeriodo) {
  if (vinculos.length > 40) {
    const limite = 50;
    const amostra = await repo.list('comandos', { empresa_id: repo.empresaId }, {
      campos: CAMPOS_COMANDA_PRODUCAO, foraPeriodo, limite, ordem: 'id'
    });
    if (amostra.length < limite) {
      const agendas = new Set(vinculos.map(v => v.agendaId));
      const comandas = new Set(vinculos.map(v => v.comandaId));
      return amostra.filter(c => agendas.has(idAgendaDoRecibo(c)) || comandas.has(c.id));
    }
  }
  return porLotesAnterior(repo, 'comandos', CAMPOS_COMANDA_PRODUCAO, 'vinculosAgenda', vinculos, { foraPeriodo });
}
async function carregarVinculosAnterior(repo, agendamentos, comandos, inicio, fim, periodoCarregado = { inicio, fim }, bufferMin = 0, foraLidas = []) {
  const longos = await producao.agendamentosLongosAnteriores(repo, inicio, bufferMin);
  const idsLongos = new Set(longos.map(a => a.id));
  const porId = new Map(agendamentos.concat(longos).map(a => [a.id, a]));
  const naJanela = r => r.data >= inicio && r.data <= fim;
  const agendasDosRecibos = new Set(comandos.filter(naJanela).map(idAgendaDoRecibo).filter(Boolean));
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const faltantes = [...agendasDosRecibos].filter(id => uuid.test(id) && !porId.has(id));
  for (const a of await porLotesAnterior(repo, 'agendamentos', CAMPOS_AGENDA_PRODUCAO, 'ids', faltantes)) porId.set(a.id, a);
  const relevantes = [...porId.values()].filter(a =>
    (a.status === 'concluido' || a.status === 'fechado') && (naJanela(a) || idsLongos.has(a.id) || agendasDosRecibos.has(a.id)));
  const vinculos = relevantes.map(a => ({ agendaId: a.id, comandaId: comandoIdDoAgendamento(repo.empresaId, a.id) }));
  const porComanda = new Map(comandos.map(c => [c.id, c]));
  for (const c of await recibosForaDoPeriodoAnterior(repo, vinculos, periodoCarregado)) {
    foraLidas.push(c);
    if (!porComanda.has(c.id)) porComanda.set(c.id, c);
  }
  return { agendamentos: [...porId.values()], comandos: [...porComanda.values()], vinculos };
}

// As mesmas leituras da ocupação (InsightsService) antes de carregarVinculosDeProducao.
async function fontesDoPeriodo(tabelas, de, ate, carregar, chamadas = [], antes = () => {}) {
  installMemoryBackend(structuredClone(tabelas));
  const desfazer = instalarPostgrestFiel(SupabaseRepository, chamadas);
  antes(SupabaseRepository);
  try {
    const repo = Object.assign(Object.create(SupabaseRepository.prototype), { empresaId: EMPRESA });
    const filtro = { empresa_id: EMPRESA }, inicio = addDays(de, -1), fim = HOJE < ate ? HOJE : ate;
    const agenda = await repo.list('agendamentos', filtro, { inicio, fim: addDays(ate, 1), ordem: 'id', campos: CAMPOS_AGENDA_PRODUCAO });
    const vendas = await repo.list('comandos', filtro, { inicio, fim, ordem: 'id', campos: CAMPOS_COMANDA_PRODUCAO });
    chamadas.length = 0;
    return await carregar(repo, agenda, vendas, inicio, fim, { inicio, fim });
  } finally { desfazer(); }
}
const PERIODOS = CENARIOS_OCUPACAO.filter(([de]) => de <= HOJE).concat([['2025-12-01', '2026-03-31'], ['2026-11-29', '2026-11-29']]);

test('L01 impressões das rotas iguais às do código anterior, no caminho novo e no de reserva', async () => {
  for (const teto of [TETO_PADRAO, 10]) {
    producao.LIMITES.teto = teto;
    for (const [nome, fx] of Object.entries(FIXTURES)) {
      assert.deepEqual(await calcularImpressoes(fx.tabelas), REFERENCIA[nome], `${nome}, teto ${teto}`);
    }
  }
  producao.LIMITES.teto = TETO_PADRAO;
});

test('L02 mesmas agendas e comandas, na mesma ordem, que a versão anterior (2 fixtures × 7 períodos × 3 tetos)', async () => {
  let comparacoes = 0;
  for (const fx of Object.values(FIXTURES)) {
    for (const [de, ate] of PERIODOS) {
      const antes = await fontesDoPeriodo(fx.tabelas, de, ate, carregarVinculosAnterior);
      delete antes.vinculos;
      for (const teto of [TETO_PADRAO, 200, 0]) {
        producao.LIMITES.teto = teto;
        const depois = await fontesDoPeriodo(fx.tabelas, de, ate, producao.carregarVinculosDeProducao);
        assert.equal(sha(depois), sha(antes), `${de}..${ate}, teto ${teto}`);
        assert.ok(depois.comandos.every(c => c.empresa_id === EMPRESA), 'nada de outra empresa');
        comparacoes++;
      }
      producao.LIMITES.teto = TETO_PADRAO;
    }
  }
  assert.equal(comparacoes, 42);
});

test('L03 a fixture tem os casos que a leitura em lotes trazia de fora do período', async () => {
  const fx = FIXTURES.principal.tabelas;
  const visto = new Map();
  for (const [de, ate] of PERIODOS) {
    const fora = [];
    await fontesDoPeriodo(fx, de, ate, (...a) => carregarVinculosAnterior(...a.concat([0, fora])));
    for (const c of fora) visto.set(c.id, { c, de, ate });
  }
  const original = new Map(fx.comandos.map(c => [c.id, c]));
  const casos = { exato: 0, caixaEEspacos: 0, substring: 0, pkEstavelSemSnapshot: 0, depoisDoPeriodo: 0, antesDoPeriodo: 0, naoFechada: 0, estornada: 0 };
  const estornadas = new Set(fx.comanda_estornos.map(e => e.comando_id));
  for (const { c, de, ate } of visto.values()) {
    const bruto = original.get(c.id).snapshot.request.raw.agendamentoId;
    if (typeof bruto === 'string' && bruto === bruto.trim().toLowerCase() && !bruto.includes(':')) casos.exato++;
    if (typeof bruto === 'string' && bruto !== bruto.trim().toLowerCase() && !bruto.includes(':')) casos.caixaEEspacos++;
    if (typeof bruto === 'string' && bruto.startsWith('ag:')) casos.substring++;
    if (bruto === undefined && c.id[14] === '8') casos.pkEstavelSemSnapshot++;
    if (c.data > (HOJE < ate ? HOJE : ate)) casos.depoisDoPeriodo++;
    if (c.data < addDays(de, -1)) casos.antesDoPeriodo++;
    if (c.status !== 'fechado') casos.naoFechada++;
    if (estornadas.has(c.id)) casos.estornada++;
  }
  for (const [caso, n] of Object.entries(casos)) assert.ok(n > 0, `${caso}: ${n}`);
  const agendas = new Map(fx.agendamentos.map(a => [a.id, a]));
  assert.ok(fx.comandos.some(c => agendas.get(idAgendaDoRecibo(c))?.status === 'cancelado'), 'recibo de agendamento cancelado');
  assert.ok(fx.comandos.some(c => c.empresa_id === OUTRA_EMPRESA), 'outra empresa com o mesmo ID no snapshot');
});

test('L04 leituras: uma varredura sem busca no snapshot; lotes só acima do teto; loja nova pelo atalho', async () => {
  const contar = chamadas => ({
    comVinculo: chamadas.filter(c => c.opcoes.includes('vinculosAgenda')).length,
    varredura: chamadas.filter(c => c.tabela === 'comandos' && c.opcoes.includes('foraPeriodo') && !c.opcoes.includes('ids') && !c.opcoes.includes('vinculosAgenda')).length
  });
  const mes = ['2026-11-01', '2026-11-29'];
  let chamadas = [];
  await fontesDoPeriodo(FIXTURES.principal.tabelas, ...mes, carregarVinculosAnterior, chamadas);
  const antes = contar(chamadas);
  assert.ok(antes.comVinculo >= 5, `antes: ${antes.comVinculo} lotes com ilike`);
  chamadas = [];
  await fontesDoPeriodo(FIXTURES.principal.tabelas, ...mes, producao.carregarVinculosDeProducao, chamadas);
  assert.deepEqual(contar(chamadas), { comVinculo: 0, varredura: 1 });
  // Acima do teto: a leitura em lotes de antes.
  producao.LIMITES.teto = 10;
  chamadas = [];
  await fontesDoPeriodo(FIXTURES.principal.tabelas, ...mes, producao.carregarVinculosDeProducao, chamadas);
  producao.LIMITES.teto = TETO_PADRAO;
  assert.deepEqual(contar(chamadas), { comVinculo: antes.comVinculo, varredura: 1 });
  // Loja nova: menos de 50 comandas fora do período e mais de 40 vínculos.
  chamadas = [];
  const fontes = await fontesDoPeriodo(FIXTURES.lojaNova.tabelas, ...mes, producao.carregarVinculosDeProducao, chamadas);
  assert.ok(fontes.comandos.length > 40);
  assert.equal(contar(chamadas).comVinculo, 0);
  // Sem vínculo nenhum (período sem atendimento concluído): nenhuma leitura de comandas.
  chamadas = [];
  await fontesDoPeriodo(FIXTURES.principal.tabelas, '2026-12-01', '2026-12-05', producao.carregarVinculosDeProducao, chamadas);
  assert.equal(chamadas.filter(c => c.tabela === 'comandos').length, 0);
});

test('L05 controles negativos: ordem trocada, recibo a menos e fixture mudada mudam a impressão', async () => {
  const ref = REFERENCIA.principal;
  const chave = 'ocupacao 2026-10-01..2026-10-31';
  const varredura = c => c && c.campos === producao.CAMPOS_VARREDURA;
  const embrulhar = mexer => S => {
    const P = S.prototype, original = P.list;
    P.list = async function (t, f, o) { const linhas = await original.call(this, t, f, o); return varredura(o) ? mexer(linhas) : linhas; };
  };
  // Ordem de chegada: a mesma leitura invertida dá as mesmas comandas em outra ordem, e a prova L02 sente.
  const antes = await fontesDoPeriodo(FIXTURES.principal.tabelas, '2026-10-01', '2026-10-31', carregarVinculosAnterior);
  delete antes.vinculos;
  const invertida = await fontesDoPeriodo(FIXTURES.principal.tabelas, '2026-10-01', '2026-10-31', producao.carregarVinculosDeProducao, [],
    embrulhar(l => [...l].reverse()));
  assert.notEqual(sha(invertida), sha(antes), 'a ordem de chegada importa e a impressão sente');
  assert.deepEqual(new Set(invertida.comandos.map(c => c.id)), new Set(antes.comandos.map(c => c.id)));
  // Um recibo de fora do período que o vínculo encontra, removido da leitura.
  const fora = [];
  await fontesDoPeriodo(FIXTURES.principal.tabelas, '2026-10-01', '2026-10-31', (...a) => carregarVinculosAnterior(...a.concat([0, fora])));
  const agendas = new Map(FIXTURES.principal.tabelas.agendamentos.map(a => [a.id, a]));
  const alvo = fora.find(c => c.status === 'fechado' && c.id[14] !== '8' && agendas.get(idAgendaDoRecibo(c))?.data >= '2026-10-01'
    && agendas.get(idAgendaDoRecibo(c)).data <= '2026-10-31').id;
  const semUm = await calcularImpressoes(FIXTURES.principal.tabelas, { antes: embrulhar(l => l.filter(c => c.id !== alvo)) });
  assert.notEqual(semUm[chave], ref[chave], 'recibo a menos muda a ocupação');
  // Fixture mudada: o mesmo recibo deixa de apontar para a agenda.
  const mudada = structuredClone(FIXTURES.principal.tabelas);
  mudada.comandos.find(c => c.id === alvo).snapshot.request.raw.agendamentoId = null;
  assert.notEqual((await calcularImpressoes(mudada))[chave], ref[chave]);
});
