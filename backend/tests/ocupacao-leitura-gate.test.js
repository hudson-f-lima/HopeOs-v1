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
// D-107: todas as impressões foram regravadas porque a ocupação ganhou `coberturaEscala` (soma) e `fonteEscala`
// (linha por profissional×dia), e o Desempenho, `contribuicaoPorHoraDisponivel`. Conferido: tirando só esses três campos da saída nova, as 16 impressões voltam a
// ser exatamente as anteriores (nenhum número mudou; nesta fixture não há trilha, então a escala segue estimada).
const REFERENCIA = {
  principal: {
    'ocupacao 2026-11-01..2026-11-29': 'f0d787d98d69c5a41d65146f132a3c8f70da02bd47b87c4192555a905d82d550',
    'ocupacao 2026-10-01..2026-10-31': 'fdb45e17361822b0102f35c74868471445a938f6b758671326925341fd368f11',
    'ocupacao 2026-11-20..2026-11-20': 'f406698ce14da51d9431c429af6ca0df8bc567ccc9f7fa51ee989af01a5b4350',
    'ocupacao 2026-11-23..2026-12-05': '56e1da4dcdda4c1cc8cf62754fdae8a9279f4a89f3c63bcbd881c8bac7bd3063',
    'ocupacao 2026-06-01..2026-08-31': '821a5d1a936404072b5993dc6cab7cfdd5037ec028b9f10a3c45f5d3b0684084',
    'desempenho {"mes":"atual"}': '6b82520c35a06f1da4cbc81a736616ececdf07666fa86a6fb7513865a258568f',
    'desempenho {"mes":"anterior"}': 'ca6a500d536262bda698c89015cd293d1d18358b03ec0f51a4560d06513a8c96',
    'desempenho {"inicio":"2026-09-15","fim":"2026-11-10"}': '250d1991de09a79a230ce20af4d129444470126083e26bc07db0d19906379c9c'
  },
  lojaNova: {
    'ocupacao 2026-11-01..2026-11-29': '72ceacbcebdc50474b80628fe297de64d848a510debc923010f90c492021432d',
    'ocupacao 2026-10-01..2026-10-31': '319f490ec2134715a0f0811ae0664c4ba939a7eab8749840e39a5cf6ae3393e9',
    'ocupacao 2026-11-20..2026-11-20': '501568a0b804f6900c97c2298ed99d7327a3c30e7b347e1c712b346aa5639fd0',
    'ocupacao 2026-11-23..2026-12-05': 'e9d6d3f9c410bd46ba48d7c0bd2e4abf051e26bf1f07bdaf5b7bc4ff5f271d46',
    'ocupacao 2026-06-01..2026-08-31': 'f676587a28f04efe3b8d055a8354812c914c9ea3a3d488ff5b9b16d46a57aff8',
    'desempenho {"mes":"atual"}': 'e7cef281747380b9f5d71a12c3268741becccd580c4c041ce4802d7fb22fd22d',
    'desempenho {"mes":"anterior"}': 'd0049155bebe768c3f0947806d28bb3f62da8e2008210e9b76bf0a77a41257a2',
    'desempenho {"inicio":"2026-09-15","fim":"2026-11-10"}': 'e555a8f2a52f6c24429aa03486ec65ebc7ad7b788136704e954a93e2efc10610'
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

test('L06 migration 033 (D-096/D-117): acima do teto, RPC comandas_por_agendamentos devolve o MESMO sha256 sem ilike e cobre recibo agrupado (agendamentoIds[])', async () => {
  const instalarRpc033 = (tabelas, chamadasRpc) => S => {
    const P = S.prototype;
    P.comandasPorAgendamentos = async function ({ agendamentoIds = [], comandaIds = [], inicio = null, fim = null }) {
      chamadasRpc.push({ empresaId: this.empresaId, agendamentoIds: agendamentoIds.length, comandaIds: comandaIds.length });
      const agSet = new Set(agendamentoIds.map(id => String(id).trim().toLowerCase()).filter(Boolean));
      const cmdSet = new Set(comandaIds);
      return tabelas.comandos
        .filter(c => {
          if (c.empresa_id !== this.empresaId) return false;
          if (inicio && fim && c.data >= inicio && c.data <= fim) return false;
          const raw = c.snapshot?.request?.raw;
          const unico = typeof raw?.agendamentoId === 'string' ? raw.agendamentoId.trim().toLowerCase() : null;
          const grupo = Array.isArray(raw?.agendamentoIds) ? raw.agendamentoIds.map(x => String(x).trim().toLowerCase()) : [];
          return cmdSet.has(c.id) || (unico != null && agSet.has(unico)) || grupo.some(x => agSet.has(x));
        })
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map(c => ({
          id: c.id,
          empresa_id: c.empresa_id,
          data: c.data,
          status: c.status,
          cliente_id: c.cliente_id ?? null,
          agendamento_checkout: JSON.stringify(c.snapshot?.request?.raw?.agendamentoId) ?? null,
          agendamentos_checkout: c.snapshot?.request?.raw?.agendamentoIds ? JSON.stringify(c.snapshot.request.raw.agendamentoIds) : null
        }));
    };
  };

  producao.LIMITES.teto = 10;
  const orig = SupabaseRepository.prototype.comandasPorAgendamentos;
  try {
    // 1) Mesmo sha256 nas 16 impressões (principal + lojaNova) usando o caminho da RPC 033.
    for (const [nome, fx] of Object.entries(FIXTURES)) {
      const chamadasRpc = [];
      const res = await calcularImpressoes(fx.tabelas, { antes: instalarRpc033(fx.tabelas, chamadasRpc) });
      assert.deepEqual(res, REFERENCIA[nome], `${nome} via RPC 033`);
      assert.ok(chamadasRpc.length > 0, `${nome} acionou RPC 033`);
    }

    // 2) Acima do teto, nenhuma chamada com vinculosAgenda (ilike) é emitida quando a RPC 033 responde.
    const chamadasList = [];
    const chamadasRpc = [];
    await fontesDoPeriodo(
      FIXTURES.principal.tabelas, '2026-11-01', '2026-11-29',
      producao.carregarVinculosDeProducao, chamadasList,
      instalarRpc033(FIXTURES.principal.tabelas, chamadasRpc)
    );
    assert.equal(chamadasRpc.length, 1, '1 chamada RPC 033 substitui todos os lotes ilike');
    assert.equal(chamadasList.filter(c => c.opcoes.includes('vinculosAgenda')).length, 0, 'zero chamadas ilike');

    // 3) Recibo agrupado (Etapa 1A: agendamentoIds[]) fora da janela é encontrado pela RPC 033.
    const fxGrupo = structuredClone(FIXTURES.principal.tabelas);
    const agAlvo = fxGrupo.agendamentos.find(a => a.empresa_id === EMPRESA && a.data >= '2026-11-01' && a.data <= '2026-11-29' && a.status === 'concluido');
    const cmdGrupoId = '99999999-9999-4999-8999-999999999033';
    fxGrupo.comandos.push({
      id: cmdGrupoId, empresa_id: EMPRESA, data: '2026-12-05', status: 'fechado', cliente_id: agAlvo.cliente_id,
      snapshot: { request: { raw: { agendamentoId: '00000000-0000-4000-8000-000000000099', agendamentoIds: ['00000000-0000-4000-8000-000000000099', agAlvo.id.toUpperCase()] } } }
    });
    const rGrupo = await fontesDoPeriodo(
      fxGrupo, '2026-11-01', '2026-11-29',
      producao.carregarVinculosDeProducao, [],
      instalarRpc033(fxGrupo, [])
    );
    assert.ok(rGrupo.comandos.some(c => c.id === cmdGrupoId), 'recibo agrupado fora da janela encontrado via RPC 033');
  } finally {
    SupabaseRepository.prototype.comandasPorAgendamentos = orig;
    producao.LIMITES.teto = TETO_PADRAO;
  }
});

