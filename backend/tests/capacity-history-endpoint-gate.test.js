// Gate focal — HOPE-CAPACITY-NEXT / HOPE-CAPACITY-249-SECURITY-FIX:
// endpoint GET /api/insights/capacity-history.
// Testa RBAC (painel:financeiro), escopo empresa/unidade
// verificada, não-interferência estrita U1 vs U2/empresa, janela até 6 meses, somente leitura e desconhecido=null.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

const { authorize } = require('../src/auth/rbac');
const { criarEscalaHistorica } = require('../src/engines/escalaHistorica');
const {
  validarJanelaCapacidadeHistorica,
  resolverEscopoCapacidadeHistorica,
  executarDiagnosticoCapacidadeHistorica,
  criarHandlerCapacidadeHistorica
} = require('../src/services/CapacityHistoryEndpoint');

const EMP_A = '11111111-1111-4111-8111-111111111111';
const UNI_1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const UNI_2 = 'bbbbbbbb-2222-4222-8222-222222222222';
const UNI_OUTRA = 'cccccccc-3333-4333-8333-333333333333';
const PROF_U1 = 'dddddddd-1111-4111-8111-111111111111';
const PROF_U2 = 'eeeeeeee-2222-4222-8222-222222222222';
const PROF_SEM_UNI = 'ffffffff-3333-4333-8333-333333333333';
const FUSO = 'America/Sao_Paulo';
const SEG = '2026-11-23';
const HOJE = '2026-11-25';

function runMiddleware(mw, req) {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const headers = {};
    const res = {
      statusCode: 200,
      body: null,
      headers,
      setHeader(k, v) { headers[k] = v; },
      json(payload) {
        if (!settled) { settled = true; this.body = payload; resolvePromise({ res: this }); }
      }
    };
    const next = err => {
      if (settled) return;
      settled = true;
      if (err) rejectPromise(err);
      else resolvePromise({ next: true, res });
    };
    Promise.resolve(mw(req, res, next)).catch(err => {
      if (!settled) { settled = true; rejectPromise(err); }
    });
  });
}

function makeReadOnlyRepo({ agendamentos = [], comandos = [], comandoItens = [], profissionais = [], empresa = {}, eventos = [], unidades = [] }) {
  const chamadas = [];
  const mutacoes = [];
  const repo = {
    empresaId: EMP_A,
    async list(tabela, filtro, opcoes = {}) {
      chamadas.push({
        metodo: 'list',
        tabela,
        filtro,
        campos: opcoes.campos || null,
        unidadeIds: opcoes.unidadeIds || null,
        incluirSemUnidade: opcoes.incluirSemUnidade ?? null
      });
      if (tabela === 'agendamentos') {
        return agendamentos.filter(a => {
          if (!opcoes.unidadeIds) return true;
          return a.unidade_id ? opcoes.unidadeIds.includes(a.unidade_id) : Boolean(opcoes.incluirSemUnidade);
        });
      }
      if (tabela === 'comandos') return comandos;
      if (tabela === 'profissionais') return profissionais;
      if (tabela === 'unidades') return unidades;
      return [];
    },
    async listDasComandas(tabela, ids, campos) {
      chamadas.push({ metodo: 'listDasComandas', tabela, ids, campos });
      const set = new Set(ids || []);
      return comandoItens.filter(i => set.has(i.comando_id));
    },
    async empresaComDisponibilidade() {
      chamadas.push({ metodo: 'empresaComDisponibilidade' });
      return empresa;
    },
    async anexarEscalaHistorica(emp) {
      chamadas.push({ metodo: 'anexarEscalaHistorica' });
      if (!emp || !emp.disponibilidade) return emp;
      const historico = criarEscalaHistorica({ semanal: emp.disponibilidade.semanal, eventos, fuso: FUSO, empresaId: EMP_A });
      return { ...emp, disponibilidade: { ...emp.disponibilidade, historico } };
    },
    insert() { mutacoes.push('insert'); throw new Error('ESCRITA_PROIBIDA'); },
    update() { mutacoes.push('update'); throw new Error('ESCRITA_PROIBIDA'); },
    delete() { mutacoes.push('delete'); throw new Error('ESCRITA_PROIBIDA'); },
    rpc() { mutacoes.push('rpc'); throw new Error('ESCRITA_PROIBIDA'); }
  };
  return { repo, chamadas, mutacoes };
}

test('RBAC: authorize(painel:financeiro) libera admin/gestor e bloqueia profissional/recepcao com 403', async () => {
  const mw = authorize('painel:financeiro');
  for (const role of ['admin', 'gestor']) {
    const out = await runMiddleware(mw, { auth: { principal_type: 'user', empresa_id: EMP_A, role, unit_ids: [UNI_1], unit_total: 1 } });
    assert.equal(out.next, true, `${role} deve passar em painel:financeiro`);
  }
  for (const role of ['profissional', 'recepcao']) {
    await assert.rejects(
      () => runMiddleware(mw, { auth: { principal_type: 'user', empresa_id: EMP_A, role, unit_ids: [UNI_1], unit_total: 1 } }),
      err => err && err.statusCode === 403
    );
  }
});

test('janela até 6 meses: aceita até 6 meses civis e rejeita >6 meses, invertida, inválida ou futura', () => {
  assert.deepEqual(
    validarJanelaCapacidadeHistorica({ from: '2026-01-01', to: '2026-06-30' }, '2026-12-31'),
    { from: '2026-01-01', to: '2026-06-30' }
  );
  assert.deepEqual(
    validarJanelaCapacidadeHistorica({ from: '2026-07-01', to: '2026-12-31' }, '2026-12-31'),
    { from: '2026-07-01', to: '2026-12-31' }
  );
  assert.deepEqual(validarJanelaCapacidadeHistorica({}, HOJE), { from: HOJE, to: HOJE });

  assert.throws(() => validarJanelaCapacidadeHistorica({ from: '2026-01-01', to: '2026-07-01' }, '2026-12-31'), { statusCode: 422, code: 'RANGE_TOO_LONG' });
  assert.throws(() => validarJanelaCapacidadeHistorica({ from: '2026-11-01', to: '2026-11-26' }, HOJE), { statusCode: 422, code: 'INVALID_PERIOD' });
  assert.throws(() => validarJanelaCapacidadeHistorica({ from: '2026-11-20', to: '2026-11-10' }, HOJE), { statusCode: 400, code: 'INVALID_DATES' });
  assert.throws(() => validarJanelaCapacidadeHistorica({ from: '2026-02-30', to: '2026-03-01' }, HOJE), { statusCode: 400, code: 'INVALID_DATES' });
  assert.throws(() => validarJanelaCapacidadeHistorica({ from: ['2026-11-01'], to: HOJE }, HOJE), { statusCode: 400, code: 'INVALID_DATES' });
});

test('escopo empresa/unidade verificada: tenant só de req.auth, bloqueia unidade alheia, array e vazamento multi-unidade', () => {
  const adminAll = { principal_type: 'user', empresa_id: EMP_A, role: 'admin', unit_ids: [UNI_1, UNI_2], unit_total: 2, unit_id: null };
  assert.deepEqual(resolverEscopoCapacidadeHistorica(adminAll, {}), {
    empresaId: EMP_A, unidadeId: null, escopo: 'empresa', verificarUnidadeNoBanco: false
  });
  assert.deepEqual(resolverEscopoCapacidadeHistorica(adminAll, { unidadeId: UNI_1 }), {
    empresaId: EMP_A, unidadeId: UNI_1, escopo: 'unidade', verificarUnidadeNoBanco: false
  });
  assert.deepEqual(resolverEscopoCapacidadeHistorica({ ...adminAll, unit_id: UNI_2 }, {}), {
    empresaId: EMP_A, unidadeId: UNI_2, escopo: 'unidade', verificarUnidadeNoBanco: false
  });

  assert.throws(() => resolverEscopoCapacidadeHistorica(adminAll, { empresa_id: EMP_A }), { statusCode: 422, code: 'INVALID_SCOPE' });
  assert.throws(() => resolverEscopoCapacidadeHistorica(adminAll, { empresaId: EMP_A }), { statusCode: 422, code: 'INVALID_SCOPE' });
  assert.throws(() => resolverEscopoCapacidadeHistorica(adminAll, { unidadeId: UNI_OUTRA }), { statusCode: 403, code: 'UNIT_NOT_AUTHORIZED' });
  assert.throws(() => resolverEscopoCapacidadeHistorica({ ...adminAll, unit_id: UNI_1 }, { unidadeId: UNI_2 }), { statusCode: 403, code: 'UNIT_NOT_AUTHORIZED' });
  assert.throws(() => resolverEscopoCapacidadeHistorica(adminAll, { unidadeId: [UNI_1] }), { statusCode: 400, code: 'INVALID_UNIT_ID' });
  assert.throws(() => resolverEscopoCapacidadeHistorica(adminAll, { unidadeId: 'nao-uuid' }), { statusCode: 400, code: 'INVALID_UNIT_ID' });

  const parcial1 = { principal_type: 'user', empresa_id: EMP_A, role: 'gestor', unit_ids: [UNI_1], unit_total: 2, unit_id: null };
  assert.deepEqual(resolverEscopoCapacidadeHistorica(parcial1, {}), {
    empresaId: EMP_A, unidadeId: UNI_1, escopo: 'unidade', verificarUnidadeNoBanco: false
  });
  const parcial2 = { principal_type: 'user', empresa_id: EMP_A, role: 'gestor', unit_ids: [UNI_1, UNI_2], unit_total: 3, unit_id: null };
  assert.throws(() => resolverEscopoCapacidadeHistorica(parcial2, {}), { statusCode: 422, code: 'UNIT_REQUIRED' });
});

test('P1 isolamento estrito U1 vs U2 e registros sem unidade: não-interferência, suprime contadores globais (null) e omite profissionais sem vínculo', async () => {
  // Mundo 1: somente dados da U1 (PROF_U1 com agendamento em U1, sem escala por unidade).
  const mundo1 = makeReadOnlyRepo({
    profissionais: [{ id: PROF_U1, nome: 'Ana U1', ativo: true, escala_publicada_em: '2026-01-01T00:00:00Z' }],
    empresa: { id: EMP_A, slot_padrao: 30, disponibilidade: { semanal: [], excecoes: [] } },
    agendamentos: [
      { id: 'a-u1', empresa_id: EMP_A, unidade_id: UNI_1, data: SEG, status: 'concluido', profissional_id: PROF_U1, servico_id: 's1', cliente_id: 'c1', horario: '09:00', duracao_min: 60 }
    ]
  });

  // Mundo 2: mesmos dados da U1 + dados pesados de U2 (PROF_U2), profissional sem vínculo (PROF_SEM_UNI),
  // agendamentos sem unidade, comandas globais e regras 013 sem unidade_id + eventos empresariais.
  const mundo2 = makeReadOnlyRepo({
    profissionais: [
      { id: PROF_U1, nome: 'Ana U1', ativo: true, escala_publicada_em: '2026-01-01T00:00:00Z' },
      { id: PROF_U2, nome: 'Bia U2', ativo: true, escala_publicada_em: '2026-01-01T00:00:00Z' },
      { id: PROF_SEM_UNI, nome: 'Caio Global', ativo: true, escala_publicada_em: '2026-01-01T00:00:00Z' }
    ],
    empresa: {
      id: EMP_A, slot_padrao: 30,
      disponibilidade: {
        semanal: [
          { empresa_id: EMP_A, unidade_id: null, profissional_id: null, dia_semana: 1, inicio: '09:00', fim: '17:00' },
          { empresa_id: EMP_A, unidade_id: null, profissional_id: PROF_U1, dia_semana: 1, inicio: '09:00', fim: '17:00' },
          { empresa_id: EMP_A, unidade_id: UNI_2, profissional_id: PROF_U2, dia_semana: 1, inicio: '09:00', fim: '17:00' }
        ],
        excecoes: []
      }
    },
    eventos: [{ acao: 'excecao_criar', profissional_id: PROF_U1, created_at: '2026-11-01T12:00:00Z', antes: [] }],
    agendamentos: [
      { id: 'a-u1', empresa_id: EMP_A, unidade_id: UNI_1, data: SEG, status: 'concluido', profissional_id: PROF_U1, servico_id: 's1', cliente_id: 'c1', horario: '09:00', duracao_min: 60 },
      { id: 'a-u2', empresa_id: EMP_A, unidade_id: UNI_2, data: SEG, status: 'concluido', profissional_id: PROF_U2, servico_id: 's1', cliente_id: 'c2', horario: '10:00', duracao_min: 90 },
      { id: 'a-null', empresa_id: EMP_A, unidade_id: null, data: SEG, status: 'concluido', profissional_id: PROF_SEM_UNI, servico_id: 's1', cliente_id: 'c3', horario: '11:00', duracao_min: 45 }
    ],
    comandos: [
      { id: 'cmd1', empresa_id: EMP_A, data: SEG, status: 'fechado', cliente_id: 'c1' },
      { id: 'cmd2', empresa_id: EMP_A, data: SEG, status: 'fechado', cliente_id: 'c2' }
    ],
    comandoItens: [
      { id: 'it1', comando_id: 'cmd1', tipo: 'servico', profissional_id: PROF_U1, servico_id: 's1', duracao_min: 60, quantidade: 1 },
      { id: 'it2', comando_id: 'cmd2', tipo: 'servico', profissional_id: PROF_U2, servico_id: 's1', duracao_min: 90, quantidade: 1 }
    ]
  });

  const r1 = await executarDiagnosticoCapacidadeHistorica(mundo1.repo, SEG, SEG, { unidadeId: UNI_1, hoje: HOJE });
  const r2 = await executarDiagnosticoCapacidadeHistorica(mundo2.repo, SEG, SEG, { unidadeId: UNI_1, hoje: HOJE });

  // Não-interferência exata: dados de U2 e registros sem unidade não alteram um único campo da resposta de U1.
  assert.deepEqual(r2, r1);

  // Zero escrita, zero anexarEscalaHistorica, zero consulta global de comandos, agendamentos filtrados no repo.
  assert.deepEqual(mundo2.mutacoes, []);
  assert.equal(mundo2.chamadas.some(c => c.metodo === 'anexarEscalaHistorica'), false);
  assert.equal(mundo2.chamadas.some(c => c.metodo === 'list' && c.tabela === 'comandos'), false);
  const chamadasAgendas = mundo2.chamadas.filter(c => c.metodo === 'list' && c.tabela === 'agendamentos');
  assert.equal(chamadasAgendas.length, 2);
  for (const ch of chamadasAgendas) {
    assert.deepEqual(ch.unidadeIds, [UNI_1]);
    assert.equal(ch.incluirSemUnidade, false);
  }

  // Profissionais sem vínculo comprovado com U1 (PROF_U2 e PROF_SEM_UNI) nunca aparecem.
  const idsExpostos = r2.porProfissionalDia.map(l => l.profissionalId);
  assert.deepEqual(idsExpostos, [PROF_U1]);
  assert.equal(idsExpostos.includes(PROF_U2), false);
  assert.equal(idsExpostos.includes(PROF_SEM_UNI), false);

  // Contadores empresariais não atribuíveis são suprimidos como null (nunca números globais).
  assert.equal(r2.diagnostico.contadores.agendamentosSemUnidade, null);
  assert.equal(r2.diagnostico.contadores.comandosSemUnidade, null);
  assert.equal(r2.diagnostico.contadores.regrasEscalaSemUnidade, null);

  // Desconhecido = null e lacunas de contrato explícitas.
  assert.equal(r2.totais.D, 0);
  assert.equal(r2.totais.razoes.ocupacaoGrade, null);
  assert.equal(r2.totais.razoes.folga, null);
  assert.equal(r2.diagnostico.escopo, 'unidade');
  assert.equal(r2.diagnostico.escopoUnidade, UNI_1);
  assert.equal(r2.diagnostico.unidadeInferida, false);
  assert.equal(r2.diagnostico.ausenciaUnidade, true);
  assert.equal(r2.diagnostico.coberturaIncompleta, true);
  assert.equal(r2.diagnostico.contratoUnidadeConfiavel, false);
  assert.ok(r2.diagnostico.lacunasContratoUnidade.includes('disponibilidade_eventos_sem_unidade_id'));
  assert.ok(r2.diagnostico.lacunasContratoUnidade.includes('comandos_sem_unidade_id'));
  assert.ok(r2.diagnostico.lacunasContratoUnidade.includes('profissionais_sem_unidade_id'));
  assert.ok(r2.diagnostico.lacunasContratoUnidade.includes('regras_escala_sem_unidade_id'));
  assert.ok(r2.diagnostico.lacunasContratoUnidade.includes('agendamentos_sem_unidade_id_suprimidos'));
});

test('escopo empresa reutiliza escalaHistorica e handler retorna { ok: true, data } sem escrita em banco', async () => {
  const { repo, chamadas, mutacoes } = makeReadOnlyRepo({
    profissionais: [{ id: PROF_U1, nome: 'Ana', ativo: true, escala_publicada_em: '2026-01-01T00:00:00Z' }],
    empresa: {
      id: EMP_A, slot_padrao: 30,
      disponibilidade: {
        semanal: [
          { empresa_id: EMP_A, unidade_id: UNI_1, profissional_id: null, dia_semana: 1, inicio: '09:00', fim: '17:00' },
          { empresa_id: EMP_A, unidade_id: UNI_1, profissional_id: PROF_U1, dia_semana: 1, inicio: '09:00', fim: '17:00' }
        ],
        excecoes: [
          { empresa_id: EMP_A, unidade_id: UNI_1, profissional_id: PROF_U1, tipo: 'bloqueio', data_inicio: SEG, data_fim: SEG, inicio: '12:00', fim: '13:00' }
        ]
      }
    },
    eventos: [
      { acao: 'excecao_criar', profissional_id: PROF_U1, created_at: '2026-11-01T12:00:00Z', antes: [] }
    ],
    agendamentos: [
      { id: 'a1', empresa_id: EMP_A, unidade_id: UNI_1, data: SEG, status: 'concluido', profissional_id: PROF_U1, servico_id: 's1', cliente_id: 'c1', horario: '09:00', duracao_min: 180 },
      { id: 'a2', empresa_id: EMP_A, unidade_id: UNI_1, data: SEG, status: 'confirmado', profissional_id: PROF_U1, servico_id: 's1', cliente_id: 'c2', horario: '13:00', duracao_min: 120 }
    ]
  });

  const handler = criarHandlerCapacidadeHistorica({
    criarServico: empresaId => {
      assert.equal(empresaId, EMP_A);
      return { loadCapacityHistory: (from, to, opts) => executarDiagnosticoCapacidadeHistorica(repo, from, to, opts) };
    },
    agora: () => ({ data: HOJE, minuto: 600 })
  });

  const { res } = await runMiddleware(handler, {
    auth: { principal_type: 'user', empresa_id: EMP_A, role: 'admin', unit_ids: [UNI_1], unit_total: 1, unit_id: null },
    query: { from: SEG, to: SEG }
  });
  assert.deepEqual(mutacoes, []);
  assert.equal(chamadas.some(c => c.metodo === 'anexarEscalaHistorica'), true);
  assert.equal(res.body.ok, true);
  assert.deepEqual(
    [res.body.data.totais.J, res.body.data.totais.B, res.body.data.totais.D, res.body.data.totais.G, res.body.data.totais.F, res.body.data.totais.R],
    [480, 60, 420, 300, 120, 120]
  );
  assert.equal(res.body.data.diagnostico.escopo, 'empresa');
  assert.equal(res.body.data.diagnostico.fonteEscala, 'reconstruida');
  assert.equal(res.body.data.diagnostico.contratoUnidadeConfiavel, null);
});

test('integração verificada: unidade inexistente para principal de integração retorna 404 UNIT_NOT_FOUND', async () => {
  const { repo } = makeReadOnlyRepo({ unidades: [{ id: UNI_1, empresa_id: EMP_A, ativo: true }] });
  await assert.rejects(
    () => executarDiagnosticoCapacidadeHistorica(repo, SEG, SEG, { unidadeId: UNI_OUTRA, verificarUnidadeNoBanco: true, hoje: HOJE }),
    err => err && err.statusCode === 404 && err.code === 'UNIT_NOT_FOUND'
  );
});

test('fiação da rota GET /insights/capacity-history em routes/index.js (ator + rate-limit + authorize) e loadCapacityHistory em InsightsService.js', () => {
  const routesSrc = readFileSync(resolve(__dirname, '../src/routes/index.js'), 'utf8');
  const serviceSrc = readFileSync(resolve(__dirname, '../src/services/InsightsService.js'), 'utf8');
  assert.match(routesSrc, /router\.get\('\/insights\/capacity-history',\s*exigirAtorCapacidadeHistorica,\s*rateLimitCapacityHistory,\s*authorize\('painel:financeiro'\),\s*handleCapacityHistory\)/);
  assert.match(serviceSrc, /async loadCapacityHistory\(dataFrom,\s*dataTo,\s*opcoes = \{\}\)/);
  assert.match(serviceSrc, /executarDiagnosticoCapacidadeHistorica\(this\.repo,\s*dataFrom,\s*dataTo,\s*opcoes\)/);
});

test('revisão: bloqueia bypass Date.UTC (0001..1901), valida bordas 31/08 e 29/02, bloqueia unidade_id[] e recorta hoje por minutoAtual', async () => {
  assert.throws(() => validarJanelaCapacidadeHistorica({ from: '0001-01-01', to: '1901-06-30' }, HOJE), { statusCode: 400, code: 'INVALID_DATES' });
  assert.throws(() => validarJanelaCapacidadeHistorica({ from: '0000-01-01', to: '0000-01-02' }, HOJE), { statusCode: 400, code: 'INVALID_DATES' });

  assert.deepEqual(validarJanelaCapacidadeHistorica({ from: '2026-08-31', to: '2027-02-27' }, '2027-03-01'), { from: '2026-08-31', to: '2027-02-27' });
  assert.throws(() => validarJanelaCapacidadeHistorica({ from: '2026-08-31', to: '2027-02-28' }, '2027-03-01'), { statusCode: 422, code: 'RANGE_TOO_LONG' });
  assert.deepEqual(validarJanelaCapacidadeHistorica({ from: '2024-02-29', to: '2024-08-28' }, '2026-11-25'), { from: '2024-02-29', to: '2024-08-28' });
  assert.throws(() => validarJanelaCapacidadeHistorica({ from: '2024-02-29', to: '2024-08-29' }, '2026-11-25'), { statusCode: 422, code: 'RANGE_TOO_LONG' });

  const adminAll = { principal_type: 'user', empresa_id: EMP_A, role: 'admin', unit_ids: [UNI_1], unit_total: 1, unit_id: null };
  assert.throws(() => resolverEscopoCapacidadeHistorica(adminAll, { unidadeId: UNI_1, unidade_id: [UNI_1] }), { statusCode: 400, code: 'INVALID_UNIT_ID' });

  const { repo } = makeReadOnlyRepo({
    profissionais: [{ id: PROF_U1, nome: 'Ana', ativo: true, escala_publicada_em: '2026-01-01T00:00:00Z' }],
    empresa: {
      id: EMP_A, slot_padrao: 30,
      disponibilidade: {
        semanal: [
          { empresa_id: EMP_A, unidade_id: UNI_1, profissional_id: null, dia_semana: 1, inicio: '09:00', fim: '12:00' },
          { empresa_id: EMP_A, unidade_id: UNI_1, profissional_id: PROF_U1, dia_semana: 1, inicio: '09:00', fim: '12:00' }
        ],
        excecoes: []
      }
    }
  });
  const diaAtual = await executarDiagnosticoCapacidadeHistorica(repo, SEG, SEG, { hoje: SEG, minutoAtual: 600 });
  assert.deepEqual([diaAtual.totais.D, diaAtual.totais.F, diaAtual.totais.R], [180, 180, 120]);
});

test('HOPE-CAPACITY-COVERAGE-01 (#249): escopo unidade mantém diasDistintosComprovados=false/diasComDados=null; empresa reconstruída expõe dias comprovados', async () => {
  const semanal = [
    { empresa_id: EMP_A, unidade_id: UNI_1, profissional_id: null, dia_semana: 1, inicio: '09:00', fim: '13:00' },
    { empresa_id: EMP_A, unidade_id: UNI_1, profissional_id: PROF_U1, dia_semana: 1, inicio: '09:00', fim: '13:00' }
  ];
  const excecoes = [
    { empresa_id: EMP_A, unidade_id: UNI_1, profissional_id: PROF_U1, tipo: 'bloqueio', data_inicio: SEG, data_fim: SEG, inicio: '12:00', fim: '13:00' }
  ];
  const { repo, mutacoes } = makeReadOnlyRepo({
    profissionais: [{ id: PROF_U1, nome: 'Ana', ativo: true, escala_publicada_em: '2026-01-01T00:00:00Z' }],
    empresa: { id: EMP_A, slot_padrao: 30, disponibilidade: { semanal, excecoes } },
    eventos: [{ acao: 'excecao_criar', profissional_id: PROF_U1, created_at: '2026-11-01T12:00:00Z', antes: [] }],
    agendamentos: [
      { id: 'a1', empresa_id: EMP_A, unidade_id: UNI_1, data: SEG, status: 'concluido', profissional_id: PROF_U1, servico_id: 's1', cliente_id: 'c1', horario: '09:00', duracao_min: 60 }
    ]
  });

  // Escopo unidade real (#249): permanece conservador e sem prova de dias distintos.
  const outUni = await executarDiagnosticoCapacidadeHistorica(repo, SEG, SEG, { unidadeId: UNI_1, hoje: HOJE });
  assert.equal(outUni.diagnostico.escopo, 'unidade');
  assert.equal(outUni.diagnostico.contratoUnidadeConfiavel, false);
  assert.equal(outUni.diagnostico.ausenciaUnidade, true);
  assert.ok(outUni.porDiaSemanaFaixaHora.length > 0);
  // HOPE-CAPACITY-DECOMP-01: escopo unidade suprime registros, então a partição não é afirmada.
  for (const linha of [outUni.totais, ...outUni.porProfissionalDia, ...outUni.porProfissional, ...outUni.porDiaSemana, ...outUni.porFaixaHora, ...outUni.porDiaSemanaFaixaHora]) {
    assert.equal(linha.decomposicao.motivoIndisponivel, 'unidade_nao_comprovada');
    assert.deepEqual([linha.decomposicao.ocupadoPct, linha.decomposicao.livreMin, linha.decomposicao.foraEscalaMin,
      linha.decomposicao.agendaUnicaMin, linha.decomposicao.sobreposicaoAgendaPct], [null, null, null, null, null]);
    assert.equal(linha.diagnostico.ausenciaUnidade, true);
  }
  for (const f of outUni.porDiaSemanaFaixaHora) {
    assert.equal(f.diasComDados, null);
    assert.equal(f.diagnostico.diasDistintosComprovados, false);
  }

  // Escopo empresa real (#249): expõe diasComDados comprovados em faixas abertas (D_h>0) e []/false em 12h bloqueada.
  const outEmp = await executarDiagnosticoCapacidadeHistorica(repo, SEG, SEG, { unidadeId: null, hoje: HOJE });
  assert.equal(outEmp.diagnostico.escopo, 'empresa');
  assert.equal(outEmp.diagnostico.contratoUnidadeConfiavel, null);
  const f9 = outEmp.porDiaSemanaFaixaHora.find(f => f.diaSemana === 1 && f.hora === 9);
  const f12 = outEmp.porDiaSemanaFaixaHora.find(f => f.diaSemana === 1 && f.hora === 12);
  assert.deepEqual(f9.diasComDados, [SEG]);
  assert.equal(f9.diagnostico.diasDistintosComprovados, true);
  assert.deepEqual(f12.diasComDados, []);
  assert.equal(f12.diagnostico.diasDistintosComprovados, false);
  assert.deepEqual(mutacoes, []);
});
