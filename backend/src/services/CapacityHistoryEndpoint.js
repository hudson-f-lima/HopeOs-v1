// Endpoint GET /api/insights/capacity-history (HOPE-CAPACITY-NEXT / HOPE-CAPACITY-249-SECURITY-FIX).
// Somente leitura; reutiliza diagnosticarCapacidadeHistorica (#246), InsightsService e express-rate-limit (na rota).
// Janela até 6 meses civis; desconhecido = null; isolamento estrito por unidade sem vazar dados globais/U2.
const { createAppError } = require('../errors');
const { escopoUnidadeAgenda } = require('../security/agendaUnidade');
const { diagnosticarCapacidadeHistorica } = require('../engines/insights/capacityHistory');
const { CAMPOS_AGENDA_PRODUCAO, CAMPOS_COMANDA_PRODUCAO, CAMPOS_ITEM_PRODUCAO } = require('../engines/insights/eventosProducao');
const { addDays } = require('../engines/insights/retention');
const { carregarVinculosDeProducao, agendamentosLongosAnteriores } = require('../repositories/producaoPeriodo');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATA_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ANO_MINIMO_HISTORICO = 1970;
const MAX_MESES_JANELA = 6;
const RATE_LIMIT_MAX_PADRAO = 30;
const RATE_LIMIT_JANELA_MS_PADRAO = 60000;
const CAMPOS_AGENDA_CAPACIDADE = `${CAMPOS_AGENDA_PRODUCAO},unidade_id`;

function parseDataCivil(valor) {
  if (Array.isArray(valor) || typeof valor !== 'string') return null;
  const m = DATA_RE.exec(valor);
  if (!m) return null;
  const ano = Number(m[1]);
  const mes = Number(m[2]);
  const dia = Number(m[3]);
  if (ano < ANO_MINIMO_HISTORICO) return null;
  const dt = new Date(0);
  dt.setUTCFullYear(ano, mes - 1, dia);
  if (dt.getUTCFullYear() !== ano || dt.getUTCMonth() !== mes - 1 || dt.getUTCDate() !== dia) return null;
  return { ano, mes, dia };
}

function adicionarMesesCivis(dataIso, meses) {
  const p = parseDataCivil(dataIso);
  if (!p) throw createAppError('INVALID_DATES', 'Datas devem estar em formato YYYY-MM-DD.', 400);
  const alvoMes = (p.mes - 1) + meses;
  const alvoAno = p.ano + Math.floor(alvoMes / 12);
  const mesNorm = ((alvoMes % 12) + 12) % 12;
  const ultimo = new Date(0);
  ultimo.setUTCFullYear(alvoAno, mesNorm + 1, 0);
  const diaClamp = Math.min(p.dia, ultimo.getUTCDate());
  const alvo = new Date(0);
  alvo.setUTCFullYear(alvoAno, mesNorm, diaClamp);
  return `${String(alvo.getUTCFullYear()).padStart(4, '0')}-${String(alvo.getUTCMonth() + 1).padStart(2, '0')}-${String(alvo.getUTCDate()).padStart(2, '0')}`;
}

function validarJanelaCapacidadeHistorica(query = {}, hoje) {
  const q = query && typeof query === 'object' ? query : {};
  if (!parseDataCivil(hoje)) {
    throw createAppError('INVALID_DATES', 'Data de referência inválida.', 500);
  }
  const from = q.from === undefined || q.from === '' ? hoje : q.from;
  const to = q.to === undefined || q.to === '' ? hoje : q.to;
  if (Array.isArray(from) || typeof from !== 'string' || Array.isArray(to) || typeof to !== 'string') {
    throw createAppError('INVALID_DATES', 'Datas devem estar em formato YYYY-MM-DD.', 400);
  }
  if (!parseDataCivil(from) || !parseDataCivil(to)) {
    throw createAppError('INVALID_DATES', 'Datas devem estar em formato YYYY-MM-DD.', 400);
  }
  if (from > to) {
    throw createAppError('INVALID_DATES', 'from não pode ser depois de to.', 400);
  }
  if (to > hoje) {
    throw createAppError('INVALID_PERIOD', 'Diagnóstico histórico aceita datas somente até hoje.', 422);
  }
  const limiteExclusivo = adicionarMesesCivis(from, MAX_MESES_JANELA);
  if (to >= limiteExclusivo) {
    throw createAppError('RANGE_TOO_LONG', `Escolha um período de até ${MAX_MESES_JANELA} meses.`, 422, { maxMeses: MAX_MESES_JANELA });
  }
  return { from, to };
}

function resolverEscopoCapacidadeHistorica(auth, query = {}) {
  if (!auth || typeof auth.empresa_id !== 'string' || !auth.empresa_id) {
    throw createAppError('UNAUTHENTICATED', 'Sessão inválida.', 401);
  }
  const q = query && typeof query === 'object' ? query : {};
  if (q.empresa_id !== undefined || q.empresaId !== undefined) {
    throw createAppError('INVALID_SCOPE', 'empresa_id vem exclusivamente da sessão autenticada.', 422);
  }

  const temCamel = q.unidadeId !== undefined && q.unidadeId !== '';
  const temSnake = q.unidade_id !== undefined && q.unidade_id !== '';
  if ((temCamel && (Array.isArray(q.unidadeId) || typeof q.unidadeId !== 'string'))
    || (temSnake && (Array.isArray(q.unidade_id) || typeof q.unidade_id !== 'string'))) {
    throw createAppError('INVALID_UNIT_ID', 'unidadeId deve ser um UUID válido.', 400);
  }
  if (temCamel && temSnake && q.unidadeId.toLowerCase() !== q.unidade_id.toLowerCase()) {
    throw createAppError('INVALID_UNIT_ID', 'Parâmetros unidadeId e unidade_id divergentes.', 400);
  }
  const rawUnidade = temCamel ? q.unidadeId : (temSnake ? q.unidade_id : null);

  if (rawUnidade !== null) {
    if (!UUID_RE.test(rawUnidade)) {
      throw createAppError('INVALID_UNIT_ID', 'unidadeId deve ser um UUID válido.', 400);
    }
    const alvoLower = rawUnidade.toLowerCase();
    if (auth.unit_id && String(auth.unit_id).toLowerCase() !== alvoLower) {
      throw createAppError('UNIT_NOT_AUTHORIZED', 'Unidade fora do acesso do usuário.', 403);
    }
    if (auth.principal_type === 'user') {
      const permitidas = Array.isArray(auth.unit_ids) ? auth.unit_ids : [];
      const match = permitidas.find(id => typeof id === 'string' && id.toLowerCase() === alvoLower);
      if (!match) {
        throw createAppError('UNIT_NOT_AUTHORIZED', 'Unidade fora do acesso do usuário.', 403);
      }
      return { empresaId: auth.empresa_id, unidadeId: match, escopo: 'unidade', verificarUnidadeNoBanco: false };
    }
    return { empresaId: auth.empresa_id, unidadeId: rawUnidade, escopo: 'unidade', verificarUnidadeNoBanco: true };
  }

  if (auth.unit_id) {
    return { empresaId: auth.empresa_id, unidadeId: auth.unit_id, escopo: 'unidade', verificarUnidadeNoBanco: false };
  }

  const escopo = escopoUnidadeAgenda(auth);
  if (escopo && !escopo.incluirSemUnidade) {
    if (escopo.unidadeIds.length === 1) {
      return { empresaId: auth.empresa_id, unidadeId: escopo.unidadeIds[0], escopo: 'unidade', verificarUnidadeNoBanco: false };
    }
    throw createAppError('UNIT_REQUIRED', 'Informe uma unidade autorizada (unidadeId ou X-Unidade-Id).', 422);
  }

  return { empresaId: auth.empresa_id, unidadeId: null, escopo: 'empresa', verificarUnidadeNoBanco: false };
}

// Ator efetivo da sessão. Sem IP, query, header ou chave substituta: incompleto é 401.
function atorCapacidadeHistorica(auth) {
  const { principal_type: tipo, empresa_id: empresa, user_id: usuario, credential_id: credencial } = auth || {};
  const ator = tipo === 'user' ? usuario : tipo === 'integration' ? credencial : null;
  if (typeof empresa !== 'string' || !empresa || typeof ator !== 'string' || !ator) return null;
  return [tipo, empresa, ator];
}

function exigirAtorCapacidadeHistorica(req, res, next) {
  if (atorCapacidadeHistorica(req.auth)) return next();
  return next(createAppError('UNAUTHENTICATED', 'Sessão inválida.', 401));
}

// Só usar depois de exigirAtorCapacidadeHistorica.
function chaveLimiteCapacidadeHistorica(req) {
  return JSON.stringify(atorCapacidadeHistorica(req.auth));
}

// O express-rate-limit já definiu Retry-After quando chama este handler.
function recusarExcessoCapacidadeHistorica(req, res, next) {
  next(createAppError('API_RATE_LIMITED', 'Muitas consultas de diagnóstico em sequência. Aguarde um instante.', 429));
}

function marcarDiagnosticoUnidade(item) {
  return {
    ...item,
    // O recorte suprime registros sem unidade: a partição da jornada não pode ser afirmada.
    decomposicao: {
      ...item.decomposicao,
      ocupadoMin: null,
      bloqueadoMin: null,
      livreMin: null,
      ocupadoPct: null,
      bloqueadoPct: null,
      livrePct: null,
      sobreposicaoExecutadaMin: null,
      sobreposicaoAgendaMin: null,
      agendaUnicaMin: null,
      sobreposicaoAgendaPct: null,
      foraEscalaMin: null,
      motivoIndisponivel: 'unidade_nao_comprovada'
    },
    diagnostico: {
      ...item.diagnostico,
      coberturaIncompleta: true,
      ausenciaUnidade: true
    }
  };
}

function projetarEscopoUnidadeEstrito({ agendamentos, profissionais, config, unidadeId }) {
  const porId = new Map();
  for (const a of agendamentos || []) {
    if (a && a.unidade_id === unidadeId && a.id && !porId.has(a.id)) porId.set(a.id, a);
  }
  const agendamentosUnidade = [...porId.values()];

  let empresaUnidade;
  let temEscalaUnidade = false;
  if (config && config.disponibilidade) {
    const semanal = (config.disponibilidade.semanal || []).filter(r => r && r.unidade_id === unidadeId);
    const excecoes = (config.disponibilidade.excecoes || []).filter(e => e && e.unidade_id === unidadeId);
    temEscalaUnidade = semanal.length > 0 || excecoes.length > 0;
    empresaUnidade = { ...config, disponibilidade: { semanal, excecoes } };
  } else {
    temEscalaUnidade = Boolean(config && config.unidade_id === unidadeId);
    empresaUnidade = temEscalaUnidade
      ? config
      : { ...(config || {}), horario_por_dia: {}, horario_inicio: null, horario_fim: null };
  }

  // Somente profissionais com vínculo comprovado com a unidade entram na projeção (nunca enumerar U2/globais).
  const profsComprovados = new Set();
  for (const a of agendamentosUnidade) if (a.profissional_id) profsComprovados.add(a.profissional_id);
  if (empresaUnidade.disponibilidade) {
    for (const r of empresaUnidade.disponibilidade.semanal) if (r.profissional_id) profsComprovados.add(r.profissional_id);
    for (const e of empresaUnidade.disponibilidade.excecoes) if (e.profissional_id) profsComprovados.add(e.profissional_id);
  }
  const profissionaisUnidade = (profissionais || []).filter(
    p => p && (p.unidade_id === unidadeId || profsComprovados.has(p.id))
  );

  // Lacunas estruturais derivadas apenas do contrato e da própria unidade (zero vazamento de contagens globais).
  const lacunasContratoUnidade = [
    'disponibilidade_eventos_sem_unidade_id',
    'comandos_sem_unidade_id',
    'profissionais_sem_unidade_id',
    'agendamentos_sem_unidade_id_suprimidos'
  ];
  if (!temEscalaUnidade) lacunasContratoUnidade.push('regras_escala_sem_unidade_id');

  return { agendamentosUnidade, profissionaisUnidade, empresaUnidade, lacunasContratoUnidade };
}

async function executarDiagnosticoCapacidadeHistorica(repo, dataFrom, dataTo, opcoes = {}) {
  const unidadeId = typeof opcoes.unidadeId === 'string' && opcoes.unidadeId.trim() ? opcoes.unidadeId.trim() : null;
  const hoje = opcoes.hoje || dataTo;
  const minutoAtual = Number.isFinite(opcoes.minutoAtual) ? opcoes.minutoAtual : 0;

  let unidadeVerificada = unidadeId;
  if (unidadeId && opcoes.verificarUnidadeNoBanco) {
    const unidades = await repo.list('unidades', { empresa_id: repo.empresaId }, { campos: 'id,ativo', ordem: 'id' });
    const encontrada = (unidades || []).find(
      u => u && typeof u.id === 'string' && u.id.toLowerCase() === unidadeId.toLowerCase() && u.ativo !== false
    );
    if (!encontrada) throw createAppError('UNIT_NOT_FOUND', 'Unidade não encontrada.', 404);
    unidadeVerificada = encontrada.id;
  }

  const filtro = { empresa_id: repo.empresaId };
  const inicio = addDays(dataFrom, -1);

  if (unidadeVerificada) {
    const filtroUnidade = { unidadeIds: [unidadeVerificada], incluirSemUnidade: false };
    const [agenda, profissionais, config] = await Promise.all([
      repo.list('agendamentos', filtro, { ...filtroUnidade, inicio, fim: addDays(dataTo, 1), ordem: 'id', campos: CAMPOS_AGENDA_CAPACIDADE }),
      repo.list('profissionais', filtro, { ordem: 'id', campos: 'id,nome,ativo,horario,escala_publicada_em' }),
      repo.empresaComDisponibilidade()
    ]);
    const longos = await agendamentosLongosAnteriores(repo, inicio, (config && config.buffer_min) || 0, CAMPOS_AGENDA_CAPACIDADE, filtroUnidade);
    const {
      agendamentosUnidade,
      profissionaisUnidade,
      empresaUnidade,
      lacunasContratoUnidade
    } = projetarEscopoUnidadeEstrito({
      agendamentos: agenda.concat(longos),
      profissionais,
      config,
      unidadeId: unidadeVerificada
    });

    const resultado = diagnosticarCapacidadeHistorica(
      { agendamentos: agendamentosUnidade, comandos: [], comandoItens: [], profissionais: profissionaisUnidade, empresa: empresaUnidade },
      dataFrom,
      dataTo,
      { unidadeId: unidadeVerificada, hoje, minutoAtual }
    );

    return {
      ...resultado,
      porProfissionalDia: resultado.porProfissionalDia.map(marcarDiagnosticoUnidade),
      porProfissional: resultado.porProfissional.map(marcarDiagnosticoUnidade),
      porDiaSemana: resultado.porDiaSemana.map(marcarDiagnosticoUnidade),
      porFaixaHora: resultado.porFaixaHora.map(marcarDiagnosticoUnidade),
      porDiaSemanaFaixaHora: resultado.porDiaSemanaFaixaHora.map(marcarDiagnosticoUnidade),
      totais: marcarDiagnosticoUnidade(resultado.totais),
      diagnostico: {
        ...resultado.diagnostico,
        escopo: 'unidade',
        escopoUnidade: unidadeVerificada,
        unidadeInferida: false,
        ausenciaUnidade: true,
        coberturaIncompleta: true,
        contratoUnidadeConfiavel: false,
        lacunasContratoUnidade,
        contadores: {
          ...resultado.diagnostico.contadores,
          agendamentosSemUnidade: null,
          comandosSemUnidade: null,
          regrasEscalaSemUnidade: null
        }
      }
    };
  }

  const [agenda, vendas, profissionais, config] = await Promise.all([
    repo.list('agendamentos', filtro, { inicio, fim: addDays(dataTo, 1), ordem: 'id', campos: CAMPOS_AGENDA_CAPACIDADE }),
    repo.list('comandos', filtro, { inicio, fim: dataTo, ordem: 'id', campos: CAMPOS_COMANDA_PRODUCAO }),
    repo.list('profissionais', filtro, { ordem: 'id', campos: 'id,nome,ativo,horario,escala_publicada_em' }),
    repo.empresaComDisponibilidade()
  ]);

  const empresa = (await repo.anexarEscalaHistorica(config)) || {};
  const fontes = await carregarVinculosDeProducao(
    repo, agenda, vendas, inicio, dataTo, { inicio, fim: dataTo }, empresa.buffer_min || 0, CAMPOS_AGENDA_CAPACIDADE
  );
  const comandoItens = await repo.listDasComandas('comando_itens', fontes.comandos.map(c => c.id), CAMPOS_ITEM_PRODUCAO);

  const resultado = diagnosticarCapacidadeHistorica(
    { agendamentos: fontes.agendamentos, comandos: fontes.comandos, comandoItens, profissionais, empresa },
    dataFrom,
    dataTo,
    { unidadeId: null, hoje, minutoAtual }
  );

  return {
    ...resultado,
    diagnostico: {
      ...resultado.diagnostico,
      escopo: 'empresa',
      contratoUnidadeConfiavel: null,
      lacunasContratoUnidade: []
    }
  };
}

function criarHandlerCapacidadeHistorica({ criarServico, agora }) {
  return async function handleCapacityHistory(req, res, next) {
    try {
      const { data: hoje, minuto: minutoAtual } = agora();
      const { from, to } = validarJanelaCapacidadeHistorica(req.query, hoje);
      const escopo = resolverEscopoCapacidadeHistorica(req.auth, req.query);
      const service = criarServico(escopo.empresaId);
      const data = await service.loadCapacityHistory(from, to, {
        unidadeId: escopo.unidadeId,
        verificarUnidadeNoBanco: escopo.verificarUnidadeNoBanco,
        hoje,
        minutoAtual
      });
      res.json({ ok: true, data });
    } catch (err) { next(err); }
  };
}

module.exports = {
  MAX_MESES_JANELA,
  RATE_LIMIT_MAX_PADRAO,
  RATE_LIMIT_JANELA_MS_PADRAO,
  CAMPOS_AGENDA_CAPACIDADE,
  validarJanelaCapacidadeHistorica,
  resolverEscopoCapacidadeHistorica,
  exigirAtorCapacidadeHistorica,
  chaveLimiteCapacidadeHistorica,
  recusarExcessoCapacidadeHistorica,
  executarDiagnosticoCapacidadeHistorica,
  criarHandlerCapacidadeHistorica
};
