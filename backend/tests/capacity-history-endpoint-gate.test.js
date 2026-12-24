// Gate focal — HOPE-CAPACITY-NEXT: endpoint GET /api/insights/capacity-history.
// Testa RBAC (painel:financeiro), escopo empresa/unidade verificada, janela até 6 meses,
// somente leitura (zero escrita), desconhecido=null e testes negativos concretos para lacunas de unidade.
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
const PROF_1 = 'dddddddd-1111-4111-8111-111111111111';
const FUSO = 'America/Sao_Paulo';
const SEG = '2026-11-23';
const HOJE = '2026-11-25';

function runMiddleware(mw, req) {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const res = {
      statusCode: 200,
      body: null,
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
      chamadas.push({ metodo: 'list', tabela, filtro, campos: opcoes.campos || null });
      if (tabela === 'agendamentos') return agendamentos;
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
  // Padrão sem query: hoje..hoje.
  assert.deepEqual(validarJanelaCapacidadeHistorica({}, HOJE), { from: HOJE, to: HOJE });

  // Controles negativos: 6 meses + 1 dia, futuro, invertida, inválida, array tampering.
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
  // Header X-Unidade-Id já validado prevalece quando query não envia unidadeId.
  assert.deepEqual(resolverEscopoCapacidadeHistorica({ ...adminAll, unit_id: UNI_2 }, {}), {
    empresaId: EMP_A, unidadeId: UNI_2, escopo: 'unidade', verificarUnidadeNoBanco: false
  });

  // Controles negativos: tentativa de forjar empresa_id, unidade não autorizada, conflito header/query, array tampering, acesso parcial multi-unidade.
  assert.throws(() => resolverEscopoCapacidadeHistorica(adminAll, { empresa_id: EMP_A }), { statusCode: 422, code: 'INVALID_SCOPE' });
  assert.throws(() => resolverEscopoCapacidadeHistorica(adminAll, { empresaId: EMP_A }), { statusCode: 422, code: 'INVALID_SCOPE' });
  assert.throws(() => resolverEscopoCapacidadeHistorica(adminAll, { unidadeId: UNI_OUTRA }), { statusCode: 403, code: 'UNIT_NOT_AUTHORIZED' });
  assert.throws(() => resolverEscopoCapacidadeHistorica({ ...adminAll, unit_id: UNI_1 }, { unidadeId: UNI_2 }), { statusCode: 403, code: 'UNIT_NOT_AUTHORIZED' });
  assert.throws(() => resolverEscopoCapacidadeHistorica(adminAll, { unidadeId: [UNI_1] }), { statusCode: 400, code: 'INVALID_UNIT_ID' });
  assert.throws(() => resolverEscopoCapacidadeHistorica(adminAll, { unidadeId: 'nao-uuid' }), { statusCode: 400, code: 'INVALID_UNIT_ID' });

  // Usuário com acesso parcial (1 de 2 unidades) não pode consultar escopo empresa; fica restrito à única unidade.
  const parcial1 = { principal_type: 'user', empresa_id: EMP_A, role: 'gestor', unit_ids: [UNI_1], unit_total: 2, unit_id: null };
  assert.deepEqual(resolverEscopoCapacidadeHistorica(parcial1, {}), {
    empresaId: EMP_A, unidadeId: UNI_1, escopo: 'unidade', verificarUnidadeNoBanco: false
  });
  // Usuário com acesso parcial a 2 de 3 unidades precisa escolher unidade explícita (422 UNIT_REQUIRED).
  const parcial2 = { principal_type: 'user', empresa_id: EMP_A, role: 'gestor', unit_ids: [UNI_1, UNI_2], unit_total: 3, unit_id: null };
  assert.throws(() => resolverEscopoCapacidadeHistorica(parcial2, {}), { statusCode: 422, code: 'UNIT_REQUIRED' });
});

test('controle negativo de contrato de unidade: sem unidade_id em 013/comandos não inventa capacidade (D=0, razões null, contratoUnidadeConfiavel=false)', async () => {
  // Cenário real do schema atual do HopeOs: disponibilidade_semanal (013) com unidade_id=null,
  // disponibilidade_eventos (013) sem unidade_id, comandos (001) sem unidade_id e agendamentos mistos.
  const { repo, chamadas, mutacoes } = makeReadOnlyRepo({
    profissionais: [{ id: PROF_1, nome: 'Ana', ativo: true, escala_publicada_em: '2026-01-01T00:00:00Z' }],
    empresa: {
      id: EMP_A, slot_padrao: 30,
      disponibilidade: {
        semanal: [
          { empresa_id: EMP_A, unidade_id: null, profissional_id: null, dia_semana: 1, inicio: '09:00', fim: '17:00' },
          { empresa_id: EMP_A, unidade_id: null, profissional_id: PROF_1, dia_semana: 1, inicio: '09:00', fim: '17:00' }
        ],
        excecoes: []
      }
    },
    eventos: [
      { acao: 'excecao_criar', profissional_id: PROF_1, created_at: '2026-11-01T12:00:00Z', antes: [] }
    ],
    agendamentos: [
      { id: 'a1', empresa_id: EMP_A, unidade_id: UNI_1, data: SEG, status: 'concluido', profissional_id: PROF_1, servico_id: 's1', cliente_id: 'c1', horario: '09:00', duracao_min: 60 },
      { id: 'a2', empresa_id: EMP_A, unidade_id: null, data: SEG, status: 'concluido', profissional_id: PROF_1, servico_id: 's1', cliente_id: 'c2', horario: '10:00', duracao_min: 60 }
    ],
    comandos: [
      { id: 'cmd1', empresa_id: EMP_A, data: SEG, status: 'fechado', cliente_id: 'c1' }
    ],
    comandoItens: [
      { id: 'it1', comando_id: 'cmd1', tipo: 'servico', profissional_id: PROF_1, servico_id: 's1', duracao_min: 60, quantidade: 1 }
    ]
  });

  const data = await executarDiagnosticoCapacidadeHistorica(repo, SEG, SEG, { unidadeId: UNI_1, hoje: HOJE });

  // Zero escrita em banco e não anexa trilha empresarial (disponibilidade_eventos) em escopo de unidade.
  assert.deepEqual(mutacoes, []);
  assert.equal(chamadas.some(c => c.metodo === 'anexarEscalaHistorica'), false);
  // Nunca solicita coluna inexistente comandos.unidade_id.
  const chamadaComandos = chamadas.find(c => c.metodo === 'list' && c.tabela === 'comandos');
  assert.ok(chamadaComandos && !String(chamadaComandos.campos || '').includes('unidade_id'));
  // Solicita agendamentos.unidade_id (040).
  const chamadaAgendas = chamadas.find(c => c.metodo === 'list' && c.tabela === 'agendamentos');
  assert.ok(chamadaAgendas && String(chamadaAgendas.campos || '').includes('unidade_id'));

  // Desconhecido = null; zero inferência de escala ou unidade.
  assert.equal(data.totais.D, 0);
  assert.equal(data.totais.razoes.ocupacaoGrade, null);
  assert.equal(data.totais.razoes.folga, null);
  assert.equal(data.totais.razoes.ocupacaoExecutada, null);
  assert.equal(data.diagnostico.escopo, 'unidade');
  assert.equal(data.diagnostico.escopoUnidade, UNI_1);
  assert.equal(data.diagnostico.unidadeInferida, false);
  assert.equal(data.diagnostico.ausenciaUnidade, true);
  assert.equal(data.diagnostico.coberturaIncompleta, true);
  assert.equal(data.diagnostico.contratoUnidadeConfiavel, false);
  assert.ok(data.diagnostico.lacunasContratoUnidade.includes('disponibilidade_eventos_sem_unidade_id'));
  assert.ok(data.diagnostico.lacunasContratoUnidade.includes('regras_escala_sem_unidade_id'));
  assert.ok(data.diagnostico.lacunasContratoUnidade.includes('comandos_sem_unidade_id'));
  assert.ok(data.diagnostico.lacunasContratoUnidade.includes('agendamentos_sem_unidade_id'));
});

test('escopo empresa reutiliza escalaHistorica e handler retorna { ok: true, data } sem escrita em banco', async () => {
  const { repo, chamadas, mutacoes } = makeReadOnlyRepo({
    profissionais: [{ id: PROF_1, nome: 'Ana', ativo: true, escala_publicada_em: '2026-01-01T00:00:00Z' }],
    empresa: {
      id: EMP_A, slot_padrao: 30,
      disponibilidade: {
        semanal: [
          { empresa_id: EMP_A, unidade_id: UNI_1, profissional_id: null, dia_semana: 1, inicio: '09:00', fim: '17:00' },
          { empresa_id: EMP_A, unidade_id: UNI_1, profissional_id: PROF_1, dia_semana: 1, inicio: '09:00', fim: '17:00' }
        ],
        excecoes: [
          { empresa_id: EMP_A, unidade_id: UNI_1, profissional_id: PROF_1, tipo: 'bloqueio', data_inicio: SEG, data_fim: SEG, inicio: '12:00', fim: '13:00' }
        ]
      }
    },
    eventos: [
      { acao: 'excecao_criar', profissional_id: PROF_1, created_at: '2026-11-01T12:00:00Z', antes: [] }
    ],
    agendamentos: [
      { id: 'a1', empresa_id: EMP_A, unidade_id: UNI_1, data: SEG, status: 'concluido', profissional_id: PROF_1, servico_id: 's1', cliente_id: 'c1', horario: '09:00', duracao_min: 180 },
      { id: 'a2', empresa_id: EMP_A, unidade_id: UNI_1, data: SEG, status: 'confirmado', profissional_id: PROF_1, servico_id: 's1', cliente_id: 'c2', horario: '13:00', duracao_min: 120 }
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

test('fiação da rota GET /insights/capacity-history em routes/index.js e loadCapacityHistory em InsightsService.js', () => {
  const routesSrc = readFileSync(resolve(__dirname, '../src/routes/index.js'), 'utf8');
  const serviceSrc = readFileSync(resolve(__dirname, '../src/services/InsightsService.js'), 'utf8');
  assert.match(routesSrc, /router\.get\('\/insights\/capacity-history',\s*authorize\('painel:financeiro'\)/);
  assert.match(serviceSrc, /async loadCapacityHistory\(dataFrom,\s*dataTo,\s*opcoes = \{\}\)/);
  assert.match(serviceSrc, /executarDiagnosticoCapacidadeHistorica\(this\.repo,\s*dataFrom,\s*dataTo,\s*opcoes\)/);
});

test('revisão: bloqueia bypass Date.UTC (0001..1901), valida bordas 31/08 e 29/02, bloqueia unidade_id[] e recorta hoje por minutoAtual', async () => {
  // Controle negativo crítico: anos < 1970 (ex. 0001-01-01..1901-06-30) nunca burlando teto de 6 meses.
  assert.throws(() => validarJanelaCapacidadeHistorica({ from: '0001-01-01', to: '1901-06-30' }, HOJE), { statusCode: 400, code: 'INVALID_DATES' });
  assert.throws(() => validarJanelaCapacidadeHistorica({ from: '0000-01-01', to: '0000-01-02' }, HOJE), { statusCode: 400, code: 'INVALID_DATES' });

  // Bordas civis: 31/08 + 6m -> 28/02 (27/02 aceito, 28/02 rejeitado) e 29/02 bissexto.
  assert.deepEqual(validarJanelaCapacidadeHistorica({ from: '2026-08-31', to: '2027-02-27' }, '2027-03-01'), { from: '2026-08-31', to: '2027-02-27' });
  assert.throws(() => validarJanelaCapacidadeHistorica({ from: '2026-08-31', to: '2027-02-28' }, '2027-03-01'), { statusCode: 422, code: 'RANGE_TOO_LONG' });
  assert.deepEqual(validarJanelaCapacidadeHistorica({ from: '2024-02-29', to: '2024-08-28' }, '2026-11-25'), { from: '2024-02-29', to: '2024-08-28' });
  assert.throws(() => validarJanelaCapacidadeHistorica({ from: '2024-02-29', to: '2024-08-29' }, '2026-11-25'), { statusCode: 422, code: 'RANGE_TOO_LONG' });

  // Coexistência unidadeId + unidade_id[] deve ser rejeitada (400 INVALID_UNIT_ID), nunca aceita via String().
  const adminAll = { principal_type: 'user', empresa_id: EMP_A, role: 'admin', unit_ids: [UNI_1], unit_total: 1, unit_id: null };
  assert.throws(() => resolverEscopoCapacidadeHistorica(adminAll, { unidadeId: UNI_1, unidade_id: [UNI_1] }), { statusCode: 400, code: 'INVALID_UNIT_ID' });

  // from === hoje com minutoAtual = 600 (10:00) recorta R reservável em occupancy.analisarGrade (09:00-12:00 => R=120, F=180).
  const { repo } = makeReadOnlyRepo({
    profissionais: [{ id: PROF_1, nome: 'Ana', ativo: true, escala_publicada_em: '2026-01-01T00:00:00Z' }],
    empresa: {
      id: EMP_A, slot_padrao: 30,
      disponibilidade: {
        semanal: [
          { empresa_id: EMP_A, unidade_id: UNI_1, profissional_id: null, dia_semana: 1, inicio: '09:00', fim: '12:00' },
          { empresa_id: EMP_A, unidade_id: UNI_1, profissional_id: PROF_1, dia_semana: 1, inicio: '09:00', fim: '12:00' }
        ],
        excecoes: []
      }
    }
  });
  const diaAtual = await executarDiagnosticoCapacidadeHistorica(repo, SEG, SEG, { hoje: SEG, minutoAtual: 600 });
  assert.deepEqual([diaAtual.totais.D, diaAtual.totais.F, diaAtual.totais.R], [180, 180, 120]);
});

