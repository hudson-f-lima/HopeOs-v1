// Disponibilidade e escalas (D-033, migration 013). Horário da unidade, escala dos profissionais
// e exceções por data. O cálculo é o DisponibilidadeEngine; a gravação, as funções do banco (com
// trilha imutável). Alteração que deixa agendamentos fora da disponibilidade não é gravada sem
// decisão de quem tem escala:conflitos: nada é cancelado ou movido sozinho.
const express = require('express');
const { createAppError } = require('../errors');
const { authorize, authorizePor, assertOwn, pode, exigirTambem } = require('../auth/rbac');
const { SupabaseRepository } = require('../repositories/SupabaseRepository');
const { disponibilidadeDoDia, cabe, estadoDaUnidade } = require('../engines/DisponibilidadeEngine');
const { timeToMinutes, INACTIVE_STATUSES } = require('../engines/ScheduleEngine');
const { agoraNoFuso } = require('../engines/SlotEngine');
const { env } = require('../config/env');
const clock = require('../config/clock');
const { createHash } = require('crypto');
const { getIdentityStore } = require('../auth/identityStore');
const { mapLimit } = require('../utils/mapLimit');

const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const invalido = (field, msg) => createAppError('INVALID_FIELD', msg, 422, { field });
const hoje = () => agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data;
const hhmm = t => String(t).slice(0, 5);
const exigirDataAtualOuFutura = data => {
  if (data < hoje()) throw createAppError('DATA_PASSADA', 'A data inicial precisa ser hoje ou depois.', 400, { field: 'dataInicio' });
};

function dataValida(v, field) {
  const s = String(v || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) !== s) throw invalido(field, `${field} deve ser AAAA-MM-DD.`);
  return s;
}

function corpo(req, campos) {
  const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  for (const k of Object.keys(b)) if (!campos.includes(k)) throw invalido(k, `Campo desconhecido: ${k}.`);
  return b;
}

// Períodos de um dia: HH:MM, fim depois do início, sem sobreposição.
function periodosValidos(lista, { comDia }) {
  if (!Array.isArray(lista) || lista.length > 100) throw invalido('periodos', 'periodos deve ser uma lista (até 100).');
  const out = lista.map((x, i) => {
    if (!x || typeof x !== 'object') throw invalido('periodos', `Período ${i + 1} inválido.`);
    if (!HORA.test(String(x.inicio)) || !HORA.test(String(x.fim)) || x.fim <= x.inicio) throw invalido('periodos', `Período ${i + 1}: horário inválido (HH:MM, fim depois do início).`);
    const p = { inicio: x.inicio, fim: x.fim };
    if (comDia) {
      if (!Number.isInteger(x.diaSemana) || x.diaSemana < 0 || x.diaSemana > 6) throw invalido('periodos', `Período ${i + 1}: diaSemana de 0 (domingo) a 6.`);
      p.diaSemana = x.diaSemana;
      // Semanas alternadas (a_cada_semanas > 1) seguem no banco e no motor, mas a API não as aceita:
      // sem tela nem teste, e a âncora fora do dia da semana inverte a semana A/B. Só semanal comum.
      for (const n of [x.aCadaSemanas, x.a_cada_semanas]) {
        if (n === undefined) continue;
        if (Number(n) > 1) throw createAppError('SEMANAS_ALTERNADAS_DESABILITADAS', `Período ${i + 1}: escalas em semanas alternadas ainda não estão habilitadas.`, 400, { field: 'periodos' });
        if (n !== 1) throw invalido('periodos', `Período ${i + 1}: aCadaSemanas deve ser 1.`);
      }
    }
    return p;
  });
  const chave = p => (comDia ? p.diaSemana : 0);
  const ord = [...out].sort((a, b) => chave(a) - chave(b) || a.inicio.localeCompare(b.inicio));
  for (let i = 1; i < ord.length; i++) {
    if (chave(ord[i]) === chave(ord[i - 1]) && ord[i].inicio < ord[i - 1].fim) {
      throw invalido('periodos', 'Há períodos sobrepostos no mesmo dia.');
    }
  }
  return out;
}

function exigirUsuario(req) {
  if (!req.auth || req.auth.principal_type !== 'user' || !req.auth.actor_id) {
    throw createAppError('USER_PRINCIPAL_REQUIRED', 'Mudar escala exige login de uma pessoa.', 403);
  }
}

// Só os nomes dos clientes pedidos, em lotes de 100 (a URL do PostgREST tem limite). Sem id, sem leitura.
async function nomesDosClientes(repo, clienteIds) {
  const ids = [...new Set(clienteIds.filter(Boolean))];
  const lotes = Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) => ids.slice(i * 100, (i + 1) * 100));
  const linhas = await mapLimit(lotes, 4, lote => repo.list('clientes', { empresa_id: repo.empresaId }, { ids: lote, campos: 'id,nome', ordem: 'id' }));
  return new Map(linhas.flat().map(c => [c.id, c.nome]));
}

// Agendamentos futuros que cabiam antes e deixam de caber depois da mudança. O período vai para o
// banco: a agenda histórica não é lida. Empate de data e horário sai em ordem de id.
async function afetados(repo, { antes, depois, profissionalIds, de, ate }) {
  const desde = de && de > hoje() ? de : hoje();
  const [agendamentos, profissionais] = await Promise.all([
    repo.list('agendamentos', { empresa_id: repo.empresaId }, { inicio: desde, fim: ate || undefined, campos: 'id,data,horario,duracao_min,status,profissional_id,cliente_id', ordem: 'id' }),
    repo.list('profissionais', { empresa_id: repo.empresaId })
  ]);
  const prof = new Map(profissionais.map(p => [p.id, p]));
  const lista = agendamentos
    .filter(a => !INACTIVE_STATUSES.includes(a.status) && a.data >= desde && (!ate || a.data <= ate))
    .filter(a => !profissionalIds || profissionalIds.includes(a.profissional_id))
    .filter(a => {
      const p = prof.get(a.profissional_id);
      if (!p) return false;
      const ini = timeToMinutes(hhmm(a.horario));
      const dur = Number(a.duracao_min) || 30;
      const cabiaAntes = cabe(disponibilidadeDoDia({ data: a.data, ...antes, profissional: p }).periodos, ini, dur);
      const publicados = [].concat(depois.publicar || []);
      const cabeDepois = cabe(disponibilidadeDoDia({ data: a.data, semanal: depois.semanal, excecoes: depois.excecoes, profissional: publicados.includes(p.id) ? { ...p, escala_publicada_em: 'agora' } : p }).periodos, ini, dur);
      return cabiaAntes && !cabeDepois;
    })
    .sort((x, y) => `${x.data}${x.horario}`.localeCompare(`${y.data}${y.horario}`));
  const nomeCliente = await nomesDosClientes(repo, lista.map(a => a.cliente_id));
  return lista.map(a => ({ agendamentoId: a.id, data: a.data, horario: hhmm(a.horario), profissional: (prof.get(a.profissional_id) || {}).nome || null, cliente: nomeCliente.get(a.cliente_id) || null, status: a.status }));
}

// Depois de gravar a escala (D-058): um agendamento que entrou ENTRE a leitura dos afetados e a
// gravação não teve decisão. A reserva já é recusada pelo banco quando a escala muda antes dela
// (026); aqui cobre o outro lado — a reserva gravou primeiro. Não mexe nela: devolve a lista para
// a tela mostrar (e a grade já marca o conflito).
async function afetadosDepois(repo, args, decisoes) {
  const decididos = new Set((decisoes || []).map(d => d.agendamentoId));
  try { return (await afetados(repo, args)).filter(a => !decididos.has(a.agendamentoId)); } catch (_) { return []; }
}
const comDepois = lista => (lista.length ? { afetadosDepois: lista } : {});

// Sem decisão para cada agendamento afetado, nada é gravado (409 com a lista).
function decisoesPara(req, lista, decisoes) {
  if (!lista.length) return [];
  const dadas = Array.isArray(decisoes) ? decisoes : [];
  const porId = new Map(dadas.filter(d => d && typeof d === 'object').map(d => [d.agendamentoId, d.decisao]));
  const faltam = lista.filter(a => porId.get(a.agendamentoId) !== 'manter');
  if (faltam.length) {
    throw createAppError('CONFLITOS_PENDENTES', `${faltam.length} agendamento(s) ficariam fora da disponibilidade. Remarque ou cancele antes, ou confirme que ficam mantidos.`, 409, { afetados: lista });
  }
  if (!pode(req.auth, 'escala:conflitos')) {
    throw createAppError('INSUFFICIENT_ROLE', 'Há agendamentos afetados: peça a quem resolve conflitos de escala.', 403, { action: 'escala:conflitos', afetados: lista });
  }
  return lista.map(a => ({ agendamentoId: a.agendamentoId, data: a.data, horario: a.horario, decisao: 'manter' }));
}

const publicoSemanal = r => ({ diaSemana: r.dia_semana, inicio: hhmm(r.inicio), fim: hhmm(r.fim), aCadaSemanas: r.a_cada_semanas || 1, semanaAncora: r.semana_ancora || null });
// D-046: bloqueio ou ausência que o próprio profissional marcou é dele. Só ele remove; gestão e
// recepção veem, mas não mexem (prova de autonomia sobre o próprio tempo, Lei 13.352/2016). O
// autor é o created_by gravado pelo banco (nunca vem da tela), comparado ao profissional do login.
const TIPOS_DO_PROFISSIONAL = ['bloqueio', 'ausencia'];
async function autoresProfissionais(empresaId) {
  const ms = await getIdentityStore().listMembershipsByEmpresa(empresaId);
  return new Map((ms || []).filter(m => m.profissional_id).map(m => [m.user_id, m.profissional_id]));
}
// Onda 1: profissional com login ativo no app (membership ativa ligada a ele). Sem login, ninguém
// pode aceitar a escala dele: a tela mostra status neutro em vez de "Aguardando aceite" eterno.
async function profissionaisComLogin(empresaId) {
  const ms = await getIdentityStore().listMembershipsByEmpresa(empresaId);
  return new Set((ms || []).filter(m => m.profissional_id && (m.status === undefined || m.status === 'ativo')).map(m => m.profissional_id));
}
const marcadoPeloProfissional = (e, autores) => Boolean(e.profissional_id && TIPOS_DO_PROFISSIONAL.includes(e.tipo)
  && e.created_by && autores.get(e.created_by) === e.profissional_id);

const publicoExcecao = (e, autores = new Map()) => ({ id: e.id, profissionalId: e.profissional_id || null, tipo: e.tipo, dataInicio: String(e.data_inicio).slice(0, 10), dataFim: String(e.data_fim).slice(0, 10), inicio: e.inicio ? hhmm(e.inicio) : null, fim: e.fim ? hhmm(e.fim) : null, motivo: e.motivo || null, marcadoPeloProfissional: marcadoPeloProfissional(e, autores) });

// Dias anteriores a hoje são o denominador histórico de horas disponíveis (Ocupação, Rendimento/
// Hora): exceção que cobre um dia passado não é removida, e encurtar não pode mudar esses dias.
// Hoje no fuso da operação (APP_TIMEZONE; o schema não tem fuso por unidade).
const ontemDe = d => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };
const excecaoPassada = msg => createAppError('EXCECAO_PASSADA', msg, 409);
function assertNaoApagaPassado(exc) {
  if (String(exc.data_inicio).slice(0, 10) < hoje()) {
    throw excecaoPassada('Esta exceção cobre dias que já passaram e fica no histórico. Para encerrar antes, encurte a data final.');
  }
}
function assertEncurtarPreservaPassado(exc, { dataInicio, dataFim, inicio, fim }) {
  const h = hoje();
  const ini = String(exc.data_inicio).slice(0, 10);
  if (ini >= h) return;
  if (String(exc.data_fim).slice(0, 10) < h) throw excecaoPassada('Esta exceção já passou e fica no histórico: não pode ser alterada.');
  const horasMudam = exc.tipo === 'bloqueio' && (inicio !== hhmm(exc.inicio) || fim !== hhmm(exc.fim));
  if (dataInicio !== ini || dataFim < ontemDe(h) || horasMudam) {
    throw excecaoPassada('Os dias que já passaram ficam como estavam: mantenha o início e encurte só a partir de hoje.');
  }
}

async function carregar(repo) {
  const disp = await repo.carregarDisponibilidade();
  if (!disp) throw createAppError('NOT_AVAILABLE', 'Escalas ainda não disponíveis neste banco (migration 013).', 503);
  return disp;
}

// ---------- Leitura ----------
router.get('/disponibilidade', authorize('escala:ver'), async (req, res, next) => {
  try {
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const de = req.query.de ? dataValida(req.query.de, 'de') : hoje();
    const [disp, profissionais, autores, eventos, comLogin] = await Promise.all([carregar(repo), repo.list('profissionais', { empresa_id: repo.empresaId }), autoresProfissionais(repo.empresaId),
      repo.list('disponibilidade_eventos', { empresa_id: repo.empresaId }), profissionaisComLogin(repo.empresaId)]);
    const visiveis = profissionais.filter(p => p.ativo !== false && (!req.authz.own || p.id === req.authz.profissionalId));
    const ids = new Set(visiveis.map(p => p.id));
    res.json({
      ok: true,
      data: {
        unidade: { semanal: disp.semanal.filter(r => !r.profissional_id).map(publicoSemanal) },
        excecoes: disp.excecoes.filter(e => String(e.data_fim).slice(0, 10) >= de && (!e.profissional_id || ids.has(e.profissional_id))).map(e => publicoExcecao(e, autores))
          .sort((a, b) => a.dataInicio.localeCompare(b.dataInicio)),
        profissionais: visiveis.map(p => ({
          id: p.id, nome: p.nome, escalaPublicada: Boolean(p.escala_publicada_em), temLogin: comLogin.has(p.id),
          semanal: disp.semanal.filter(r => r.profissional_id === p.id).map(publicoSemanal),
          aceite: aceiteDa(eventos, disp.semanal, p.id)
        })).sort((a, b) => String(a.nome).localeCompare(String(b.nome), 'pt-BR'))
      }
    });
  } catch (err) { next(err); }
});

// Disponibilidade efetiva e a origem da regra (para "por que não há horário?").
router.get('/disponibilidade/dia', authorize('escala:ver'), async (req, res, next) => {
  try {
    const data = dataValida(req.query.data, 'data');
    const profissionalId = String(req.query.profissionalId || '');
    if (!UUID.test(profissionalId)) throw invalido('profissionalId', 'profissionalId inválido.');
    assertOwn(req, profissionalId);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const [disp, [p]] = await Promise.all([carregar(repo), repo.list('profissionais', { empresa_id: repo.empresaId, id: profissionalId })]);
    if (!p) throw createAppError('PROFESSIONAL_NOT_FOUND', 'Profissional não encontrado.', 404);
    const d = disponibilidadeDoDia({ data, ...disp, profissional: p });
    res.json({ ok: true, data: { data, profissionalId, codigo: d.codigo, origem: d.origem, periodos: d.periodos.map(x => ({ inicio: `${String(Math.floor(x.start / 60)).padStart(2, '0')}:${String(x.start % 60).padStart(2, '0')}`, fim: `${String(Math.floor(x.end / 60)).padStart(2, '0')}:${String(x.end % 60).padStart(2, '0')}` })) } });
  } catch (err) { next(err); }
});

// Grade da agenda (D-047): para o dia, o horário de trabalho de cada profissional visível, SEM
// tirar os bloqueios (eles são desenhados à parte). O resto do dia a tela pinta como "fora da escala".
const HHMM = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
router.get('/disponibilidade/grade', authorize('escala:ver'), async (req, res, next) => {
  try {
    const data = dataValida(req.query.data, 'data');
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const [disp, profissionais] = await Promise.all([carregar(repo), repo.list('profissionais', { empresa_id: repo.empresaId })]);
    const excecoes = disp.excecoes.filter(e => e.tipo !== 'bloqueio');
    const visiveis = profissionais.filter(p => p.ativo !== false && (!req.authz.own || p.id === req.authz.profissionalId));
    res.json({
      ok: true,
      data: {
        data,
        profissionais: visiveis.map(p => {
          const d = disponibilidadeDoDia({ data, semanal: disp.semanal, excecoes, profissional: p });
          return { profissionalId: p.id, codigo: d.codigo, origem: d.origem, periodos: d.periodos.map(x => ({ inicio: HHMM(x.start), fim: HHMM(x.end) })) };
        })
      }
    });
  } catch (err) { next(err); }
});

// ---------- Dia especial (Onda 1) ----------
// Impacto humano de abrir (ou estender) a unidade numa data: quem atende, se a equipe fica vazia,
// quem já tem folga/férias (preservado) e a escala de sábado de cada um ("Copiar escala de sábado").
// Mesmo cálculo da agenda (DisponibilidadeEngine); escopo da empresa do login; o profissional vê só a sua linha.
const cobreData = (e, data) => String(e.data_inicio).slice(0, 10) <= data && data <= String(e.data_fim).slice(0, 10);
const comAberturaDaUnidade = (excecoes, data, periodos) => [...excecoes,
  ...periodos.map(x => ({ profissional_id: null, tipo: 'horario', data_inicio: data, data_fim: data, inicio: x.inicio, fim: x.fim }))];
function impactoDoDia({ data, disp, profissionais, excecoes = disp.excecoes, autores = new Map() }) {
  const equipe = profissionais.map(p => {
    const d = disponibilidadeDoDia({ data, semanal: disp.semanal, excecoes, profissional: p });
    const ausencia = disp.excecoes.find(e => e.profissional_id === p.id && e.tipo === 'ausencia' && cobreData(e, data));
    const sabado = disp.semanal.filter(r => r.profissional_id === p.id && Number(r.dia_semana) === 6 && Number(r.a_cada_semanas || 1) === 1)
      .map(r => ({ inicio: hhmm(r.inicio), fim: hhmm(r.fim) })).sort((a, b) => a.inicio.localeCompare(b.inicio));
    return {
      profissionalId: p.id, nome: p.nome, codigo: d.codigo, atende: d.codigo === 'OK', periodos: d.periodos.map(x => ({ inicio: HHMM(x.start), fim: HHMM(x.end) })),
      marcadoPeloProfissional: disp.excecoes.some(e => e.profissional_id === p.id && cobreData(e, data) && marcadoPeloProfissional(e, autores)),
      ausente: Boolean(ausencia), motivoAusencia: ausencia ? ausencia.motivo || null : null, escalaPublicada: Boolean(p.escala_publicada_em), sabado
    };
  }).sort((a, b) => String(a.nome).localeCompare(String(b.nome), 'pt-BR'));
  const u = estadoDaUnidade({ data, semanal: disp.semanal, excecoes });
  return { data, diaSemana: new Date(`${data}T12:00:00Z`).getUTCDay(), unidade: { estado: u.estado, periodos: u.periodos.map(x => ({ inicio: HHMM(x.start), fim: HHMM(x.end) })) },
    equipeVazia: !equipe.some(x => x.atende), atendem: equipe.filter(x => x.atende).length, profissionais: equipe };
}
const lerPeriodosQuery = v => (v === undefined || v === '' ? [] : periodosValidos(String(v).split(',').slice(0, 10).map(t => {
  const [inicio, fim] = t.split('-'); return { inicio, fim };
}), { comDia: false }));

// GET /disponibilidade/previa?data=AAAA-MM-DD&periodos=09:00-18:00[,14:00-20:00]: sem gravar nada.
router.get('/disponibilidade/previa', authorize('escala:ver'), async (req, res, next) => {
  try {
    const data = dataValida(req.query.data, 'data');
    const periodos = lerPeriodosQuery(req.query.periodos);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const [disp, profissionais] = await Promise.all([carregar(repo), repo.list('profissionais', { empresa_id: repo.empresaId })]);
    const visiveis = profissionais.filter(p => p.ativo !== false && (!req.authz.own || p.id === req.authz.profissionalId));
    res.json({ ok: true, data: impactoDoDia({ data, disp, profissionais: visiveis, autores: await autoresProfissionais(repo.empresaId), excecoes: comAberturaDaUnidade(disp.excecoes, data, periodos) }) });
  } catch (err) { next(err); }
});

// POST /disponibilidade/dia-especial: abre (ou estende) a unidade numa data e, na mesma gravação
// (disponibilidade_lote, 015), o horário de quem vai atender. Quem já tem folga/férias na data é
// preservado: o servidor recusa sobrescrever (a tela nem oferece). Conflitos: mesma regra das exceções.
router.post('/disponibilidade/dia-especial', authorize('unidade:horario'), async (req, res, next) => {
  try {
    exigirUsuario(req);
    const b = corpo(req, ['data', 'periodos', 'equipe', 'motivo', 'decisoes']);
    const data = dataValida(b.data, 'data');
    if (data < hoje()) throw invalido('data', 'O dia especial precisa ser hoje ou depois.');
    const periodos = periodosValidos(b.periodos, { comDia: false });
    if (!periodos.length) throw invalido('periodos', 'Informe o horário da unidade.');
    const motivo = b.motivo === undefined || b.motivo === null ? null : String(b.motivo).trim().slice(0, 200) || null;
    const lista = b.equipe === undefined ? [] : b.equipe;
    if (!Array.isArray(lista) || lista.length > 100) throw invalido('equipe', 'equipe deve ser uma lista (até 100).');
    const equipe = lista.map((x, i) => {
      if (!x || typeof x !== 'object' || typeof x.profissionalId !== 'string' || !UUID.test(x.profissionalId)) throw invalido('equipe', `Profissional ${i + 1} inválido.`);
      const desligar = x.ativo === false || x.desligar === true;
      const ps = desligar ? [] : periodosValidos(x.periodos, { comDia: false });
      if (!desligar && !ps.length) throw invalido('equipe', `Profissional ${i + 1}: informe o horário.`);
      return { profissionalId: x.profissionalId, periodos: ps, desligar };
    });
    if (new Set(equipe.map(x => x.profissionalId)).size !== equipe.length) throw invalido('equipe', 'Profissional repetido na equipe.');
    if (equipe.some(x => !x.desligar)) exigirTambem(req, 'escala:editar');
    if (equipe.some(x => x.desligar)) exigirTambem(req, 'escala:bloquear');
    equipe.forEach(x => assertOwn(req, x.profissionalId));
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const [disp, profissionais] = await Promise.all([carregar(repo), repo.list('profissionais', { empresa_id: repo.empresaId })]);
    const porId = new Map(profissionais.filter(p => p.ativo !== false).map(p => [p.id, p]));
    const fora = equipe.filter(x => !porId.has(x.profissionalId));
    if (fora.length) throw createAppError('PROFESSIONAL_NOT_FOUND', 'Profissional não encontrado ou inativo nesta empresa.', 404);
    const autores = await autoresProfissionais(repo.empresaId);
    if (equipe.some(x => disp.excecoes.some(e => e.profissional_id === x.profissionalId && cobreData(e, data)
      && marcadoPeloProfissional(e, autores) && req.auth.profissional_id !== e.profissional_id))) {
      throw createAppError('BLOQUEIO_DO_PROFISSIONAL', 'A marcação do profissional é preservada; somente ele pode alterá-la.', 403);
    }
    const ausentes = equipe.filter(x => disp.excecoes.some(e => e.profissional_id === x.profissionalId && e.tipo === 'ausencia' && cobreData(e, data)));
    if (ausentes.length) {
      throw createAppError('PROFISSIONAL_AUSENTE', 'Há profissional com folga ou férias nesta data: a ausência é preservada. Tire-o da equipe.', 409,
        { profissionais: ausentes.map(x => ({ profissionalId: x.profissionalId, nome: porId.get(x.profissionalId).nome })) });
    }
    const excecoes = [
      ...periodos.map(x => ({ profissionalId: null, tipo: 'horario', dataInicio: data, dataFim: data, inicio: x.inicio, fim: x.fim, motivo })),
      ...equipe.flatMap(m => m.desligar
        ? [{ profissionalId: m.profissionalId, tipo: 'ausencia', dataInicio: data, dataFim: data, motivo }]
        : m.periodos.map(x => ({ profissionalId: m.profissionalId, tipo: 'horario', dataInicio: data, dataFim: data, inicio: x.inicio, fim: x.fim, motivo })))
    ];
    const depois = { semanal: disp.semanal, excecoes: [...disp.excecoes, ...excecoes.map(x => ({ profissional_id: x.profissionalId, tipo: x.tipo, data_inicio: x.dataInicio, data_fim: x.dataFim, inicio: x.inicio, fim: x.fim, motivo }))] };
    const alvo = { antes: disp, depois, profissionalIds: null, de: data, ate: data };
    const decisoes = decisoesPara(req, await afetados(repo, alvo), b.decisoes);
    await repo.aplicarLoteDisponibilidade({ semanais: [], excecoes, actorId: req.auth.actor_id, decisoes });
    const impacto = impactoDoDia({ data, disp: depois, profissionais: [...porId.values()] });
    res.status(201).json({ ok: true, data: { data, excecoes: excecoes.length, impacto: { equipeVazia: impacto.equipeVazia, atendem: impacto.atendem }, decisoes, ...comDepois(await afetadosDepois(repo, alvo, decisoes)) } });
  } catch (err) { next(err); }
});

// ---------- Dia de escala inteiro (D-130, migration 043) ----------
// A folha única do dia: para 1–92 datas, o estado da unidade e/ou de cada profissional passa a ser o
// enviado, numa transação só. Por alvo: 'padrao' (volta à escala semanal), 'horario' (1..N períodos),
// 'fechamento' (só unidade) ou 'ausencia' (só profissional). 'bloqueio' não passa por aqui. O banco
// fatia intervalos que atravessam a data, recusa o passado e preserva o que o profissional marcou.
const TIPOS_DIA = { unidade: ['padrao', 'horario', 'fechamento'], profissional: ['padrao', 'horario', 'ausencia'] };
const GERENCIADOS_DIA = { unidade: ['horario', 'fechamento'], profissional: ['horario', 'ausencia'] };
const somarDia = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

// Como o banco deixa as exceções gerenciadas depois de tirar as datas escolhidas (para o cálculo de conflitos).
function fatiarForaDasDatas(excecoes, alvos, datas) {
  const escolhidas = new Set(datas);
  const gerencia = e => alvos.some(a => (e.profissional_id || null) === a.profissionalId
    && GERENCIADOS_DIA[a.profissionalId ? 'profissional' : 'unidade'].includes(e.tipo));
  const out = [];
  for (const e of excecoes) {
    const ini = String(e.data_inicio).slice(0, 10); const fim = String(e.data_fim).slice(0, 10);
    if (!gerencia(e) || !datas.some(d => ini <= d && d <= fim)) { out.push(e); continue; }
    let pedacoIni = null;
    for (let d = ini; d <= fim; d = somarDia(d, 1)) {
      if (escolhidas.has(d)) { if (pedacoIni) out.push({ ...e, data_inicio: pedacoIni, data_fim: somarDia(d, -1) }); pedacoIni = null; }
      else if (!pedacoIni) pedacoIni = d;
    }
    if (pedacoIni) out.push({ ...e, data_inicio: pedacoIni, data_fim: fim });
  }
  return out;
}

// Permissão pelo que muda (como nas exceções): alvo unidade → unidade:horario; horário de profissional →
// escala:editar; folga/ausência → escala:bloquear (a recepção usa a folha só para isso). Corpo
// malformado cai na permissão mais forte e é recusado no handler.
const permissaoDosDias = body => {
  const alvos = body && Array.isArray(body.alvos) ? body.alvos : null;
  if (!alvos || alvos.some(a => !a || typeof a !== 'object' || (a.profissionalId !== undefined && a.profissionalId !== null && typeof a.profissionalId !== 'string'))) return 'unidade:horario';
  if (alvos.some(a => !a.profissionalId)) return 'unidade:horario';
  return alvos.some(a => a.tipo === 'horario') ? 'escala:editar' : 'escala:bloquear';
};

router.put('/disponibilidade/dias', authorizePor(req => permissaoDosDias(req.body), 'unidade:horario|escala:editar|escala:bloquear'), async (req, res, next) => {
  try {
    exigirUsuario(req);
    const b = corpo(req, ['datas', 'alvos', 'motivo', 'decisoes']);
    if (!Array.isArray(b.datas) || !b.datas.length || b.datas.length > 92) throw invalido('datas', 'Escolha de 1 a 92 datas.');
    const datas = b.datas.map((d, i) => dataValida(d, `datas[${i}]`)).sort();
    if (new Set(datas).size !== datas.length) throw invalido('datas', 'Data repetida.');
    if (datas[0] < hoje()) throw createAppError('DATA_PASSADA', 'Não dá para mudar a escala de um dia que já passou.', 400, { field: 'datas' });
    const motivo = b.motivo === undefined || b.motivo === null ? null : String(b.motivo).trim().slice(0, 200) || null;
    if (!Array.isArray(b.alvos) || !b.alvos.length || b.alvos.length > 50) throw invalido('alvos', 'Informe de 1 a 50 alvos.');
    const alvos = b.alvos.map((x, i) => {
      if (!x || typeof x !== 'object') throw invalido('alvos', `Alvo ${i + 1} inválido.`);
      if (x.profissionalId !== undefined && x.profissionalId !== null && (typeof x.profissionalId !== 'string' || !UUID.test(x.profissionalId))) {
        throw invalido('alvos', `Alvo ${i + 1}: profissionalId inválido.`);
      }
      const profissionalId = x.profissionalId || null;
      const qual = profissionalId ? 'profissional' : 'unidade';
      if (!TIPOS_DIA[qual].includes(x.tipo)) throw invalido('alvos', `Alvo ${i + 1}: tipo deve ser ${TIPOS_DIA[qual].join(', ')}.`);
      const periodos = x.tipo === 'horario' ? periodosValidos(x.periodos, { comDia: false }) : [];
      if (x.tipo === 'horario' && (!periodos.length || periodos.length > 12)) throw invalido('alvos', `Alvo ${i + 1}: informe de 1 a 12 períodos.`);
      if (x.tipo !== 'horario' && x.periodos !== undefined && (!Array.isArray(x.periodos) || x.periodos.length)) throw invalido('alvos', `Alvo ${i + 1}: ${x.tipo} não tem períodos.`);
      return { profissionalId, tipo: x.tipo, periodos };
    });
    if (new Set(alvos.map(a => a.profissionalId || 'unidade')).size !== alvos.length) throw invalido('alvos', 'Alvo repetido.');

    const repo = new SupabaseRepository(req.auth.empresa_id);
    const [disp, profissionais, autores] = await Promise.all([carregar(repo), repo.list('profissionais', { empresa_id: repo.empresaId }), autoresProfissionais(repo.empresaId)]);
    const porId = new Map(profissionais.map(p => [p.id, p]));
    if (alvos.some(a => a.profissionalId && !porId.has(a.profissionalId))) throw createAppError('PROFESSIONAL_NOT_FOUND', 'Profissional não encontrado nesta empresa.', 404);
    // Permissão por tudo que muda, inclusive o que sai: tirar horário de profissional exige escala:editar;
    // criar ou tirar folga exige escala:bloquear; unidade, unidade:horario. O profissional, só o seu.
    if (alvos.some(a => !a.profissionalId)) exigirTambem(req, 'unidade:horario');
    const cobreAlguma = e => datas.some(d => cobreData(e, d));
    const existe = (a, tipo) => disp.excecoes.some(e => e.profissional_id === a.profissionalId && e.tipo === tipo && cobreAlguma(e));
    const profs = alvos.filter(a => a.profissionalId);
    if (profs.some(a => a.tipo === 'horario' || existe(a, 'horario'))) exigirTambem(req, 'escala:editar');
    if (profs.some(a => a.tipo === 'ausencia' || existe(a, 'ausencia'))) exigirTambem(req, 'escala:bloquear');
    alvos.forEach(a => { if (a.profissionalId) assertOwn(req, a.profissionalId); });
    // D-046: ausência que o próprio profissional marcou só ele muda (o banco confere de novo).
    if (alvos.some(a => a.profissionalId && req.auth.profissional_id !== a.profissionalId && disp.excecoes.some(e => e.profissional_id === a.profissionalId
      && e.tipo === 'ausencia' && cobreAlguma(e) && marcadoPeloProfissional(e, autores)))) {
      throw createAppError('BLOQUEIO_DO_PROFISSIONAL', 'Há folga marcada pelo próprio profissional numa dessas datas: só ele pode alterá-la.', 403);
    }

    const paraBanco = alvos.map(a => ({
      profissionalId: a.profissionalId,
      excecoes: a.tipo === 'padrao' ? []
        : a.tipo === 'horario' ? a.periodos.map(p => ({ tipo: 'horario', inicio: p.inicio, fim: p.fim, motivo }))
        : [{ tipo: a.tipo, motivo }]
    }));
    const novas = datas.flatMap(d => paraBanco.flatMap(a => a.excecoes.map(x => ({ profissional_id: a.profissionalId, tipo: x.tipo, data_inicio: d, data_fim: d, inicio: x.inicio || null, fim: x.fim || null, motivo }))));
    const depois = { semanal: disp.semanal, excecoes: [...fatiarForaDasDatas(disp.excecoes, paraBanco, datas), ...novas] };
    const alvo = { antes: disp, depois, profissionalIds: alvos.some(a => !a.profissionalId) ? null : alvos.map(a => a.profissionalId), de: datas[0], ate: datas[datas.length - 1] };
    const decisoes = decisoesPara(req, await afetados(repo, alvo), b.decisoes);
    const r = await repo.substituirDiasDisponibilidade({ hoje: hoje(), datas, alvos: paraBanco, actorId: req.auth.actor_id, decisoes });
    const ativos = profissionais.filter(p => p.ativo !== false);
    const ninguem = alvos.some(a => !a.profissionalId && a.tipo === 'horario')
      ? datas.filter(data => impactoDoDia({ data, disp: depois, profissionais: ativos }).equipeVazia) : [];
    res.json({ ok: true, data: {
      datas, mudou: Boolean(r && r.mudou), versao: Number((r && r.versao) || 0),
      removidas: ((r && r.removidas) || []).length, gravadas: ((r && r.criadas) || []).length, decisoes,
      ...(ninguem.length ? { avisos: [{ codigo: 'NINGUEM_ATENDE', datas: ninguem, mensagem: `Em ${ninguem.length} data(s) a unidade abre e nenhum profissional trabalha.` }] } : {}),
      ...comDepois(await afetadosDepois(repo, alvo, decisoes))
    } });
  } catch (err) { next(err); }
});

// Calendário do mês (D-050): por dia, o estado da unidade (aberta, fechada, especial, sem horário),
// quantos agendamentos ativos e quantos estão em CONFLITO (fora da disponibilidade do profissional,
// inclusive sobre bloqueio: ficaram por decisão "manter" ou encaixe). Respeita o escopo: o
// profissional vê só os próprios; `profissionalIds` (vírgulas) filtra.
const ATIVOS_MES = ['agendado', 'confirmado', 'aguardando', 'em_atendimento'];
router.get('/disponibilidade/mes', authorize('escala:ver'), async (req, res, next) => {
  try {
    const mes = String(req.query.mes || '');
    if (!/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(mes)) throw invalido('mes', 'mes deve ser AAAA-MM.');
    let filtro = req.query.profissionalIds ? String(req.query.profissionalIds).split(',').filter(Boolean) : null;
    if (filtro && (filtro.length > 100 || filtro.some(x => !UUID.test(x)))) throw invalido('profissionalIds', 'profissionalIds inválido.');
    if (req.authz.own) filtro = [req.authz.profissionalId];
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const dias = datasEntre(`${mes}-01`, `${mes}-31`).filter(d => d.startsWith(mes));
    // `fim` é o último dia real do mês: o banco recusa datas como 2026-02-31.
    const [disp, profissionais, agendamentos] = await Promise.all([
      carregar(repo), repo.list('profissionais', { empresa_id: repo.empresaId }),
      repo.list('agendamentos', { empresa_id: repo.empresaId }, { inicio: dias[0], fim: dias[dias.length - 1], campos: 'id,data,horario,duracao_min,status,profissional_id', ordem: 'id' })
    ]);
    const profPorId = new Map(profissionais.map(p => [p.id, p]));
    const doMes = agendamentos.filter(a => String(a.data).slice(0, 7) === mes && ATIVOS_MES.includes(a.status) && (!filtro || filtro.includes(a.profissional_id)));
    const cache = new Map();
    const dispDe = (prof, data) => {
      const k = `${prof.id}|${data}`;
      if (!cache.has(k)) cache.set(k, disponibilidadeDoDia({ data, ...disp, profissional: prof }));
      return cache.get(k);
    };
    const resultado = dias.map(data => {
      const u = estadoDaUnidade({ data, ...disp });
      const ags = doMes.filter(a => String(a.data).slice(0, 10) === data);
      const conflitos = ags.filter(a => {
        const p = profPorId.get(a.profissional_id);
        if (!p) return false;
        const [h, m] = String(a.horario).slice(0, 5).split(':').map(Number);
        return !cabe(dispDe(p, data).periodos, h * 60 + m, Number(a.duracao_min) || 30);
      });
      const ausencias = disp.excecoes.filter(e => e.profissional_id && (!filtro || filtro.includes(e.profissional_id)) && ['ausencia', 'bloqueio'].includes(e.tipo)
        && String(e.data_inicio).slice(0, 10) <= data && data <= String(e.data_fim).slice(0, 10)).length;
      return { data, unidade: u.estado, motivo: u.motivo, agendamentos: ags.length, conflitos: conflitos.length, ausencias };
    });
    res.json({ ok: true, data: { mes, dias: resultado } });
  } catch (err) { next(err); }
});

// ---------- Escala semanal ----------
router.put('/disponibilidade/unidade/semanal', authorize('unidade:horario'), async (req, res, next) => {
  try {
    exigirUsuario(req);
    const b = corpo(req, ['periodos', 'decisoes']);
    const periodos = periodosValidos(b.periodos, { comDia: true });
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const disp = await carregar(repo);
    const depois = { semanal: [...disp.semanal.filter(r => r.profissional_id), ...periodos.map(x => ({ profissional_id: null, dia_semana: x.diaSemana, inicio: x.inicio, fim: x.fim, a_cada_semanas: x.aCadaSemanas || 1, semana_ancora: x.semanaAncora || null }))], excecoes: disp.excecoes };
    const decisoes = decisoesPara(req, await afetados(repo, { antes: disp, depois }), b.decisoes);
    const r = await repo.definirDisponibilidadeSemanal({ profissionalId: null, periodos, actorId: req.auth.actor_id, decisoes });
    res.json({ ok: true, data: { ...r, decisoes, ...comDepois(await afetadosDepois(repo, { antes: disp, depois }, decisoes)) } });
  } catch (err) { next(err); }
});

router.put('/disponibilidade/profissionais/:id/semanal', authorize('escala:editar'), async (req, res, next) => {
  try {
    exigirUsuario(req);
    const id = String(req.params.id || '');
    if (!UUID.test(id)) throw invalido('id', 'id inválido.');
    const b = corpo(req, ['periodos', 'publicar', 'decisoes']);
    const periodos = periodosValidos(b.periodos, { comDia: true });
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const [disp, [p]] = await Promise.all([carregar(repo), repo.list('profissionais', { empresa_id: repo.empresaId, id })]);
    if (!p) throw createAppError('PROFESSIONAL_NOT_FOUND', 'Profissional não encontrado.', 404);
    const publicar = b.publicar !== false;
    const depois = {
      semanal: [...disp.semanal.filter(r => r.profissional_id !== id), ...periodos.map(x => ({ profissional_id: id, dia_semana: x.diaSemana, inicio: x.inicio, fim: x.fim, a_cada_semanas: x.aCadaSemanas || 1, semana_ancora: x.semanaAncora || null }))],
      excecoes: disp.excecoes,
      publicar: publicar ? id : null
    };
    const decisoes = decisoesPara(req, await afetados(repo, { antes: disp, depois, profissionalIds: [id] }), b.decisoes);
    const r = await repo.definirDisponibilidadeSemanal({ profissionalId: id, periodos, publicar, actorId: req.auth.actor_id, decisoes });
    res.json({ ok: true, data: { ...r, publicada: publicar || Boolean(p.escala_publicada_em), decisoes, ...comDepois(await afetadosDepois(repo, { antes: disp, depois, profissionalIds: [id] }, decisoes)) } });
  } catch (err) { next(err); }
});

// ---------- Exceções por data ----------
// Permissão pelo alvo e pelo tipo: unidade → unidade:horario; horário excepcional do
// profissional → escala:editar; ausência e bloqueio → escala:bloquear (o profissional, só o seu).
// profissionalId que não seja texto (lista, número, objeto) cai na permissão mais forte e é
// recusado no handler: a escolha da permissão e o alvo gravado nunca divergem (Red Team D-033).
const permissaoDaExcecao = x => {
  const id = x && x.profissionalId;
  if (id !== undefined && id !== null && typeof id !== 'string') return 'unidade:horario';
  return !id ? 'unidade:horario' : x.tipo === 'horario' ? 'escala:editar' : 'escala:bloquear';
};

// Abrir ou mudar o horário da UNIDADE não libera ninguém: sem horário próprio, o profissional não
// atende. Devolve as datas em que ninguém atende (até 62), para a tela avisar (Onda 1).
function avisosDaAbertura(tipo, profissionalId, de, ate, depois, profissionais) {
  if (profissionalId || tipo !== 'horario') return {};
  const ativos = profissionais.filter(p => p.ativo !== false);
  const datas = datasEntre(de, ate).slice(0, 62).filter(data => impactoDoDia({ data, disp: depois, profissionais: ativos }).equipeVazia);
  return datas.length ? { avisos: [{ codigo: 'NINGUEM_ATENDE', datas, mensagem: `Em ${datas.length} data(s) a unidade abre e nenhum profissional trabalha.` }] } : {};
}

router.post('/disponibilidade/excecoes', authorizePor(req => permissaoDaExcecao(req.body), 'unidade:horario|escala:editar|escala:bloquear'), async (req, res, next) => {
  try {
    exigirUsuario(req);
    const b = corpo(req, ['profissionalId', 'tipo', 'dataInicio', 'dataFim', 'periodos', 'motivo', 'decisoes']);
    if (b.profissionalId !== undefined && b.profissionalId !== null && typeof b.profissionalId !== 'string') throw invalido('profissionalId', 'profissionalId deve ser texto.');
    const profissionalId = b.profissionalId || null;
    if (profissionalId && !UUID.test(profissionalId)) throw invalido('profissionalId', 'profissionalId inválido.');
    const tipos = profissionalId ? ['horario', 'ausencia', 'bloqueio'] : ['horario', 'fechamento'];
    if (!tipos.includes(b.tipo)) throw invalido('tipo', `tipo deve ser ${tipos.join(', ')}.`);
    const dataInicio = dataValida(b.dataInicio, 'dataInicio');
    exigirDataAtualOuFutura(dataInicio);
    const dataFim = dataValida(b.dataFim || b.dataInicio, 'dataFim');
    if (dataFim < dataInicio) throw invalido('dataFim', 'dataFim antes de dataInicio.');
    if ((Date.parse(dataFim) - Date.parse(dataInicio)) / 864e5 > 366) throw invalido('dataFim', 'Intervalo de no máximo 1 ano.');
    const motivo = b.motivo === undefined || b.motivo === null ? null : String(b.motivo).trim().slice(0, 200) || null;
    const periodos = b.periodos === undefined ? [] : periodosValidos(b.periodos, { comDia: false });
    if (['horario', 'bloqueio'].includes(b.tipo) && !periodos.length) throw invalido('periodos', 'Informe ao menos um período.');
    if (b.tipo === 'ausencia' && periodos.length) throw invalido('periodos', 'Ausência é o dia inteiro; para parte do dia, use bloqueio.');
    if (profissionalId) assertOwn(req, profissionalId);

    const repo = new SupabaseRepository(req.auth.empresa_id);
    const disp = await carregar(repo);
    if (profissionalId) {
      const [p] = await repo.list('profissionais', { empresa_id: repo.empresaId, id: profissionalId });
      if (!p) throw createAppError('PROFESSIONAL_NOT_FOUND', 'Profissional não encontrado.', 404);
    }
    const base = { profissionalId, tipo: b.tipo, dataInicio, dataFim, motivo };
    const excecoes = periodos.length ? periodos.map(x => ({ ...base, inicio: x.inicio, fim: x.fim })) : [{ ...base }];
    const depois = { semanal: disp.semanal, excecoes: [...disp.excecoes, ...excecoes.map(x => ({ profissional_id: x.profissionalId, tipo: x.tipo, data_inicio: x.dataInicio, data_fim: x.dataFim, inicio: x.inicio || null, fim: x.fim || null, motivo }))] };
    const alvo = { antes: disp, depois, profissionalIds: profissionalId ? [profissionalId] : null, de: dataInicio, ate: dataFim };
    const decisoes = decisoesPara(req, await afetados(repo, alvo), b.decisoes);
    const r = await repo.criarExcecoesDisponibilidade({ excecoes, actorId: req.auth.actor_id, decisoes });
    res.status(201).json({ ok: true, data: { ids: r.ids, decisoes, ...avisosDaAbertura(b.tipo, profissionalId, dataInicio, dataFim, depois, await repo.list('profissionais', { empresa_id: repo.empresaId })), ...comDepois(await afetadosDepois(repo, alvo, decisoes)) } });
  } catch (err) { next(err); }
});

// A permissão para remover é a mesma de criar: decidida pela exceção gravada.
router.delete('/disponibilidade/excecoes/:id', authorize('escala:ver'), async (req, res, next) => {
  try {
    exigirUsuario(req);
    const id = String(req.params.id || '');
    if (!UUID.test(id)) throw invalido('id', 'id inválido.');
    const b = corpo(req, ['decisoes']);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const disp = await carregar(repo);
    const exc = disp.excecoes.find(e => e.id === id);
    if (!exc) throw createAppError('NOT_FOUND', 'Exceção não encontrada.', 404);
    const { authorizeAuth } = require('../auth/rbac');
    req.authz = authorizeAuth(req.auth, permissaoDaExcecao({ profissionalId: exc.profissional_id, tipo: exc.tipo }));
    if (exc.profissional_id) assertOwn(req, exc.profissional_id);
    if (marcadoPeloProfissional(exc, await autoresProfissionais(repo.empresaId)) && req.auth.profissional_id !== exc.profissional_id) {
      throw createAppError('BLOQUEIO_DO_PROFISSIONAL', 'Este bloqueio foi marcado pelo próprio profissional: só ele pode remover.', 403);
    }
    assertNaoApagaPassado(exc);
    const depois = { semanal: disp.semanal, excecoes: disp.excecoes.filter(e => e.id !== id) };
    const alvoRem = { antes: disp, depois, profissionalIds: exc.profissional_id ? [exc.profissional_id] : null, de: String(exc.data_inicio).slice(0, 10), ate: String(exc.data_fim).slice(0, 10) };
    const decisoes = decisoesPara(req, await afetados(repo, alvoRem), b.decisoes);
    await repo.removerExcecaoDisponibilidade({ id, actorId: req.auth.actor_id, decisoes });
    res.json({ ok: true, data: { removida: id, decisoes, ...comDepois(await afetadosDepois(repo, alvoRem, decisoes)) } });
  } catch (err) { next(err); }
});

// Encurtar (D-046, 023): bloqueio ou ausência do profissional fica menor, dentro do original. Mesma
// permissão de remover; o que o profissional marcou só ele encurta. Liberar horário não cria conflito.
router.post('/disponibilidade/excecoes/:id/encurtar', authorize('escala:ver'), async (req, res, next) => {
  try {
    exigirUsuario(req);
    const id = String(req.params.id || '');
    if (!UUID.test(id)) throw invalido('id', 'id inválido.');
    const b = corpo(req, ['dataInicio', 'dataFim', 'inicio', 'fim']);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const [disp, autores] = await Promise.all([carregar(repo), autoresProfissionais(repo.empresaId)]);
    const exc = disp.excecoes.find(e => e.id === id);
    if (!exc) throw createAppError('NOT_FOUND', 'Exceção não encontrada.', 404);
    const { authorizeAuth } = require('../auth/rbac');
    req.authz = authorizeAuth(req.auth, permissaoDaExcecao({ profissionalId: exc.profissional_id, tipo: exc.tipo }));
    if (!exc.profissional_id || !TIPOS_DO_PROFISSIONAL.includes(exc.tipo)) throw invalido('id', 'Só bloqueio ou ausência de profissional pode ser encurtado.');
    assertOwn(req, exc.profissional_id);
    if (marcadoPeloProfissional(exc, autores) && req.auth.profissional_id !== exc.profissional_id) {
      throw createAppError('BLOQUEIO_DO_PROFISSIONAL', 'Este bloqueio foi marcado pelo próprio profissional: só ele pode encurtar.', 403);
    }
    const dataInicio = dataValida(b.dataInicio || String(exc.data_inicio).slice(0, 10), 'dataInicio');
    const dataFim = dataValida(b.dataFim || String(exc.data_fim).slice(0, 10), 'dataFim');
    let inicio = null; let fim = null;
    if (exc.tipo === 'bloqueio') {
      inicio = String(b.inicio === undefined ? hhmm(exc.inicio) : b.inicio);
      fim = String(b.fim === undefined ? hhmm(exc.fim) : b.fim);
      if (!HORA.test(inicio) || !HORA.test(fim)) throw invalido('fim', 'Horário deve ser HH:MM.');
    } else if (b.inicio !== undefined || b.fim !== undefined) throw invalido('inicio', 'Ausência é o dia inteiro: encurte pelas datas.');
    assertEncurtarPreservaPassado(exc, { dataInicio, dataFim, inicio, fim });
    const r = await repo.encurtarExcecaoDisponibilidade({ id, dataInicio, dataFim, inicio, fim, actorId: req.auth.actor_id });
    res.json({ ok: true, data: { antes: publicoExcecao(r.antes, autores), depois: publicoExcecao(r.depois, autores) } });
  } catch (err) { next(err); }
});

// ---------- Histórico de bloqueios e da escala (D-046) ----------
// Lido da trilha imutável (disponibilidade_eventos): cada bloqueio ou ausência marcado, encurtado e
// removido, e cada escala semanal definida e aceita; quando (hora do servidor), por quem e a origem
// (o próprio profissional ou a equipe). O profissional vê só o seu. Vem em CSV com o SHA-256 do
// arquivo e o último elo da corrente da trilha (023): guardado fora do sistema, prova o estado do
// registro naquele momento.
const CSV_COLUNAS = ['evento', 'seq', 'hash', 'quando', 'acao', 'profissional', 'tipo', 'data_inicio', 'data_fim', 'inicio', 'fim', 'motivo', 'detalhe', 'feito_por', 'origem'];
const celulaCsv = v => {
  let t = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; // fórmula em planilha
  return /[",\n\r;]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
const ordemEventos = (a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0) || String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id));
const DIA_CURTO = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const resumoPeriodos = linhas => (Array.isArray(linhas) ? linhas : [])
  .map(r => ({ d: r.dia_semana !== undefined ? r.dia_semana : r.diaSemana, i: hhmm(r.inicio), f: hhmm(r.fim) }))
  .sort((a, b) => a.d - b.d || a.i.localeCompare(b.i))
  .map(r => `${DIA_CURTO[r.d] || r.d} ${r.i}–${r.f}`).join('; ') || 'sem horário';
const faixa = r => `${String(r.data_inicio).slice(0, 10)}${String(r.data_fim).slice(0, 10) !== String(r.data_inicio).slice(0, 10) ? ` a ${String(r.data_fim).slice(0, 10)}` : ''}${r.inicio ? ` ${hhmm(r.inicio)}–${hhmm(r.fim)}` : ''}`;

// Escala semanal: a última definida para o profissional e se ele já a aceitou.
function aceiteDa(eventos, semanal, profId) {
  const doProf = eventos.filter(e => e.profissional_id === profId).sort(ordemEventos);
  const def = doProf.filter(e => e.acao === 'semanal_definir').pop();
  if (!def) return { situacao: semanal.some(r => r.profissional_id === profId) ? 'sem_registro' : 'sem_escala' };
  const ac = doProf.find(e => e.acao === 'semanal_aceitar' && Array.isArray(e.depois) && e.depois[0] && e.depois[0].eventoId === def.id);
  return { situacao: ac ? 'aceita' : 'pendente', eventoId: def.id, definidaEm: new Date(def.created_at).toISOString(), aceitaEm: ac ? new Date(ac.created_at).toISOString() : null };
}

async function conferirCadeia(repo) {
  try { return await repo.conferirCadeiaDisponibilidade(); } catch (err) {
    if (['42883', 'PGRST202'].includes(err && err.code)) return null; // banco sem a 023
    throw err;
  }
}

router.get('/disponibilidade/bloqueios/historico', authorize('escala:ver'), async (req, res, next) => {
  try {
    exigirUsuario(req);
    let alvo = req.query.profissionalId ? String(req.query.profissionalId) : null;
    if (alvo && !UUID.test(alvo)) throw invalido('profissionalId', 'profissionalId inválido.');
    if (req.authz.own) alvo = req.authz.profissionalId;
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const [eventos, profissionais, autores, cadeia] = await Promise.all([
      repo.list('disponibilidade_eventos', { empresa_id: repo.empresaId }),
      repo.list('profissionais', { empresa_id: repo.empresaId }),
      autoresProfissionais(repo.empresaId),
      conferirCadeia(repo)
    ]);
    const nomeProf = id => (profissionais.find(p => p.id === id) || {}).nome || 'Profissional';
    const store = getIdentityStore();
    const nomes = new Map();
    const nomeUsuario = async id => {
      if (!nomes.has(id)) { const u = await store.getAppUser(id).catch(() => null); nomes.set(id, (u && (u.nome || u.email)) || 'Usuário'); }
      return nomes.get(id);
    };
    const itens = [];
    const item = async (ev, profId, extra) => itens.push({
      eventoId: ev.id, seq: ev.seq || null, hash: ev.hash || null, quando: new Date(ev.created_at).toISOString(),
      profissionalId: profId, profissional: nomeProf(profId), feitoPor: await nomeUsuario(ev.actor_id),
      origem: ev.origem || (autores.get(ev.actor_id) === profId ? 'profissional' : 'equipe'),
      tipo: null, dataInicio: null, dataFim: null, inicio: null, fim: null, motivo: null, detalhe: null, ...extra
    });
    const doBloqueio = r => ({ tipo: r.tipo, dataInicio: String(r.data_inicio).slice(0, 10), dataFim: String(r.data_fim).slice(0, 10),
      inicio: r.inicio ? hhmm(r.inicio) : null, fim: r.fim ? hhmm(r.fim) : null, motivo: r.motivo || null });
    for (const ev of [...eventos].sort(ordemEventos)) {
      if (ev.acao === 'semanal_definir' || ev.acao === 'semanal_aceitar') {
        if (!ev.profissional_id || (alvo && ev.profissional_id !== alvo)) continue;
        const periodos = ev.acao === 'semanal_definir' ? ev.depois : ev.depois && ev.depois[0] && ev.depois[0].periodos;
        await item(ev, ev.profissional_id, { acao: ev.acao === 'semanal_definir' ? 'definiu_escala' : 'aceitou_escala', tipo: 'escala', detalhe: resumoPeriodos(periodos) });
        continue;
      }
      if (!['excecao_criar', 'excecao_remover', 'excecao_encurtar'].includes(ev.acao)) continue;
      const linhas = ev.acao === 'excecao_remover' ? ev.antes : ev.depois;
      for (const [n, r] of (Array.isArray(linhas) ? linhas : []).entries()) {
        if (!r || !r.profissional_id || !TIPOS_DO_PROFISSIONAL.includes(r.tipo)) continue;
        if (alvo && r.profissional_id !== alvo) continue;
        const antes = ev.acao === 'excecao_encurtar' && Array.isArray(ev.antes) ? ev.antes[n] : null;
        await item(ev, r.profissional_id, { acao: { excecao_criar: 'marcou', excecao_remover: 'removeu', excecao_encurtar: 'encurtou' }[ev.acao], ...doBloqueio(r),
          detalhe: antes ? `era ${faixa(antes)}` : null });
      }
    }
    itens.sort((a, b) => b.quando.localeCompare(a.quando) || (b.seq || 0) - (a.seq || 0) || a.eventoId.localeCompare(b.eventoId));
    const linhasCsv = [CSV_COLUNAS.join(','), ...itens.map(i => [i.eventoId, i.seq, i.hash, i.quando, i.acao, i.profissional, i.tipo, i.dataInicio, i.dataFim, i.inicio, i.fim, i.motivo, i.detalhe, i.feitoPor, i.origem].map(celulaCsv).join(','))];
    if (cadeia) linhasCsv.push(`# trilha ${cadeia.ok ? 'íntegra' : 'com quebra'}: ${cadeia.total} eventos encadeados; último elo seq ${cadeia.ultimoSeq || cadeia.quebraEm || 0} hash ${cadeia.ultimoHash || '-'}`);
    const csv = linhasCsv.join('\r\n') + '\r\n';
    const sha256 = createHash('sha256').update(csv, 'utf8').digest('hex');
    res.json({ ok: true, data: { itens, csv, sha256, cadeia, geradoEm: clock.agora().toISOString() } });
  } catch (err) { next(err); }
});

// Conferência da corrente da trilha (023): íntegra ou onde quebrou.
router.get('/disponibilidade/cadeia', authorize('escala:ver'), async (req, res, next) => {
  try {
    exigirUsuario(req);
    const cadeia = await conferirCadeia(new SupabaseRepository(req.auth.empresa_id));
    if (!cadeia) throw createAppError('NOT_AVAILABLE', 'Conferência da trilha ainda não disponível neste banco (migration 023).', 503);
    res.json({ ok: true, data: cadeia });
  } catch (err) { next(err); }
});

// ---------- Aceite da escala (D-046, 023) ----------
// Só o próprio profissional aceita, e só a última escala definida para ele.
router.post('/disponibilidade/escala/aceitar', authorize('escala:ver'), async (req, res, next) => {
  try {
    exigirUsuario(req);
    const b = corpo(req, ['eventoId']);
    const eventoId = String(b.eventoId || '');
    if (!UUID.test(eventoId)) throw invalido('eventoId', 'eventoId inválido.');
    if (!req.auth.profissional_id) throw createAppError('SO_O_PROFISSIONAL', 'Só o próprio profissional aceita a escala dele.', 403);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const r = await repo.aceitarEscalaDisponibilidade({ profissionalId: req.auth.profissional_id, eventoId, actorId: req.auth.actor_id });
    res.json({ ok: true, data: r });
  } catch (err) { next(err); }
});

// ---------- Modelos de escala (D-035, migration 015) ----------
// Períodos por dia da semana, reutilizáveis. Aplicar copia; mudar o modelo não muda o aplicado.
const publicoModelo = m => ({ id: m.id, nome: m.nome, periodos: Array.isArray(m.conteudo) ? m.conteudo : [], arquivado: Boolean(m.arquivado_em) });
const nomeValido = v => {
  const n = String(v === undefined || v === null ? '' : v).trim();
  if (!n || n.length > 80) throw invalido('nome', 'Nome do modelo: de 1 a 80 caracteres.');
  return n;
};
async function nomeLivre(repo, nome, ignorarId = null) {
  const modelos = await repo.list('escala_modelos', { empresa_id: repo.empresaId });
  if (modelos.some(m => !m.arquivado_em && m.id !== ignorarId && m.nome.trim().toLowerCase() === nome.toLowerCase())) {
    throw createAppError('MODEL_NAME_EXISTS', 'Já existe um modelo ativo com esse nome.', 409);
  }
}
async function modeloDaEmpresa(repo, id) {
  if (!UUID.test(String(id || ''))) throw invalido('id', 'id inválido.');
  const [m] = await repo.list('escala_modelos', { empresa_id: repo.empresaId, id });
  if (!m) throw createAppError('NOT_FOUND', 'Modelo não encontrado.', 404);
  return m;
}
const gravarModelo = async (repo, fn) => {
  try { return await fn(); } catch (err) {
    if (err && err.code === '23505') throw createAppError('MODEL_NAME_EXISTS', 'Já existe um modelo ativo com esse nome.', 409);
    if (['42P01', 'PGRST205'].includes(err && err.code)) throw createAppError('NOT_AVAILABLE', 'Modelos ainda não disponíveis neste banco (migration 015).', 503);
    throw err;
  }
};

router.get('/disponibilidade/modelos', authorize('escala:modelos'), async (req, res, next) => {
  try {
    exigirUsuario(req);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const modelos = await gravarModelo(repo, () => repo.list('escala_modelos', { empresa_id: repo.empresaId }));
    const todos = req.query.arquivados === '1';
    res.json({ ok: true, data: modelos.filter(m => todos || !m.arquivado_em).map(publicoModelo).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')) });
  } catch (err) { next(err); }
});

router.post('/disponibilidade/modelos', authorize('escala:modelos'), async (req, res, next) => {
  try {
    exigirUsuario(req);
    const b = corpo(req, ['nome', 'periodos']);
    const nome = nomeValido(b.nome);
    const periodos = periodosValidos(b.periodos || [], { comDia: true });
    const repo = new SupabaseRepository(req.auth.empresa_id);
    await nomeLivre(repo, nome);
    const m = await gravarModelo(repo, () => repo.insertScoped('escala_modelos', { nome, conteudo: periodos, created_by: req.auth.actor_id, updated_by: req.auth.actor_id }));
    res.status(201).json({ ok: true, data: publicoModelo(m) });
  } catch (err) { next(err); }
});

router.patch('/disponibilidade/modelos/:id', authorize('escala:modelos'), async (req, res, next) => {
  try {
    exigirUsuario(req);
    const b = corpo(req, ['nome', 'periodos', 'arquivado']);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const atual = await modeloDaEmpresa(repo, req.params.id);
    const patch = { updated_at: new Date().toISOString(), updated_by: req.auth.actor_id };
    if (b.nome !== undefined) patch.nome = nomeValido(b.nome);
    if (b.periodos !== undefined) patch.conteudo = periodosValidos(b.periodos, { comDia: true });
    if (b.arquivado !== undefined) {
      if (typeof b.arquivado !== 'boolean') throw invalido('arquivado', 'arquivado deve ser verdadeiro ou falso.');
      patch.arquivado_em = b.arquivado ? (atual.arquivado_em || new Date().toISOString()) : null;
    }
    const ficaAtivo = patch.arquivado_em === undefined ? !atual.arquivado_em : !patch.arquivado_em;
    if (ficaAtivo) await nomeLivre(repo, patch.nome || atual.nome, atual.id);
    const m = await gravarModelo(repo, () => repo.updateScoped('escala_modelos', atual.id, patch));
    res.json({ ok: true, data: publicoModelo(m) });
  } catch (err) { next(err); }
});

router.post('/disponibilidade/modelos/:id/duplicar', authorize('escala:modelos'), async (req, res, next) => {
  try {
    exigirUsuario(req);
    const b = corpo(req, ['nome']);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const origem = await modeloDaEmpresa(repo, req.params.id);
    const nome = nomeValido(b.nome || `${origem.nome} (cópia)`.slice(0, 80));
    await nomeLivre(repo, nome);
    const m = await gravarModelo(repo, () => repo.insertScoped('escala_modelos', { nome, conteudo: origem.conteudo || [], created_by: req.auth.actor_id, updated_by: req.auth.actor_id }));
    res.status(201).json({ ok: true, data: publicoModelo(m) });
  } catch (err) { next(err); }
});

// ---------- Alteração em lote (D-035) ----------
// Alvos: a unidade e/ou profissionais. O que fazer: semana padrão igual para todos, data especial
// (horário, ausência, bloqueio, fechamento) ou um modelo (como semana padrão ou num período).
// simular: true devolve a prévia (quem, o quê, agendamentos afetados, itens inválidos) sem gravar.
const LOTE_TIPOS_PROF = ['semanal', 'horario', 'ausencia', 'bloqueio'];
const LOTE_TIPOS_UNIDADE = ['semanal', 'horario', 'fechamento'];
const ROTULO_LOTE = { semanal: 'Semana padrão', horario: 'Horário excepcional', ausencia: 'Ausência', bloqueio: 'Bloqueio', fechamento: 'Fechamento' };
const datasEntre = (de, ate) => { const out = []; for (let d = de; d <= ate && out.length < 400; ) { out.push(d); const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); d = x.toISOString().slice(0, 10); } return out; };

router.post('/disponibilidade/lote', authorize('escala:lote'), async (req, res, next) => {
  try {
    exigirUsuario(req);
    const b = corpo(req, ['incluirUnidade', 'profissionalIds', 'operacao', 'simular', 'decisoes']);
    const ids = b.profissionalIds === undefined ? [] : b.profissionalIds;
    if (!Array.isArray(ids) || ids.length > 100 || ids.some(x => typeof x !== 'string' || !UUID.test(x))) throw invalido('profissionalIds', 'profissionalIds deve ser uma lista de ids (até 100).');
    const incluirUnidade = b.incluirUnidade === true;
    if (!incluirUnidade && !ids.length) throw invalido('profissionalIds', 'Escolha a unidade ou ao menos um profissional.');
    const op = b.operacao && typeof b.operacao === 'object' && !Array.isArray(b.operacao) ? b.operacao : null;
    if (!op) throw invalido('operacao', 'operacao obrigatória.');

    const repo = new SupabaseRepository(req.auth.empresa_id);
    const [disp, profissionais] = await Promise.all([carregar(repo), repo.list('profissionais', { empresa_id: repo.empresaId })]);
    const profPorId = new Map(profissionais.map(p => [p.id, p]));
    const invalidos = [];
    const alvosProf = [...new Set(ids)].filter(id => {
      const p = profPorId.get(id);
      if (!p || p.ativo === false) { invalidos.push({ alvo: id, motivo: 'Profissional não encontrado ou inativo nesta empresa' }); return false; }
      return true;
    });

    // O que fazer: tipo explícito ou modelo.
    let tipo; let periodos = []; let dataInicio = null; let dataFim = null; let porData = null; let descricao; let datasAvulsas = null;
    const motivo = op.motivo === undefined || op.motivo === null ? null : String(op.motivo).trim().slice(0, 200) || null;
    if (op.modeloId !== undefined) {
      const m = await gravarModelo(repo, () => modeloDaEmpresa(repo, op.modeloId));
      if (m.arquivado_em) throw invalido('modeloId', 'Modelo arquivado: reative antes de aplicar.');
      const conteudo = periodosValidos(m.conteudo || [], { comDia: true });
      if (op.modo === 'semanal') { tipo = 'semanal'; periodos = conteudo; descricao = `Modelo "${m.nome}" como semana padrão`; }
      else if (op.modo === 'periodo') {
        tipo = 'horario';
        dataInicio = dataValida(op.dataInicio, 'dataInicio'); exigirDataAtualOuFutura(dataInicio); dataFim = dataValida(op.dataFim || op.dataInicio, 'dataFim');
        if (dataFim < dataInicio || datasEntre(dataInicio, dataFim).length > 62) throw invalido('dataFim', 'Período de 1 a 62 dias.');
        porData = datasEntre(dataInicio, dataFim).map(d => ({ data: d, periodos: conteudo.filter(x => x.diaSemana === new Date(`${d}T12:00:00Z`).getUTCDay()) })).filter(x => x.periodos.length);
        if (!porData.length) throw invalido('modeloId', 'O modelo não tem horário em nenhum dia desse período.');
        descricao = `Modelo "${m.nome}" de ${dataInicio} a ${dataFim}`;
      } else throw invalido('modo', 'modo deve ser semanal ou periodo.');
    } else {
      tipo = op.tipo;
      if (![...LOTE_TIPOS_PROF, ...LOTE_TIPOS_UNIDADE].includes(tipo)) throw invalido('tipo', 'tipo deve ser semanal, horario, ausencia, bloqueio ou fechamento.');
      if (tipo === 'semanal') periodos = periodosValidos(op.periodos || [], { comDia: true });
      else if (op.datas !== undefined) {
        // Datas não consecutivas (D-050): cada data vira uma exceção do dia; prévia de dataInicio a dataFim.
        if (!Array.isArray(op.datas) || !op.datas.length || op.datas.length > 62) throw invalido('datas', 'Escolha de 1 a 62 datas.');
        datasAvulsas = [...new Set(op.datas.map((d, i) => dataValida(d, `datas[${i}]`)))].sort();
        dataInicio = datasAvulsas[0]; exigirDataAtualOuFutura(dataInicio); dataFim = datasAvulsas[datasAvulsas.length - 1];
        periodos = op.periodos === undefined ? [] : periodosValidos(op.periodos, { comDia: false });
        if (['horario', 'bloqueio'].includes(tipo) && !periodos.length) throw invalido('periodos', 'Informe ao menos um período.');
        if (tipo === 'ausencia' && periodos.length) throw invalido('periodos', 'Ausência é o dia inteiro.');
      } else {
        dataInicio = dataValida(op.dataInicio, 'dataInicio'); exigirDataAtualOuFutura(dataInicio); dataFim = dataValida(op.dataFim || op.dataInicio, 'dataFim');
        if (dataFim < dataInicio || datasEntre(dataInicio, dataFim).length > 366) throw invalido('dataFim', 'Período de no máximo 1 ano.');
        periodos = op.periodos === undefined ? [] : periodosValidos(op.periodos, { comDia: false });
        if (['horario', 'bloqueio'].includes(tipo) && !periodos.length) throw invalido('periodos', 'Informe ao menos um período.');
        if (tipo === 'ausencia' && periodos.length) throw invalido('periodos', 'Ausência é o dia inteiro.');
      }
      descricao = `${ROTULO_LOTE[tipo]}${datasAvulsas ? ` em ${datasAvulsas.length} data(s): ${datasAvulsas.map(d => d.slice(8, 10) + '/' + d.slice(5, 7)).join(', ')}` : dataInicio ? ` de ${dataInicio} a ${dataFim}` : ''}${periodos.length ? ` (${periodos.map(x => `${x.diaSemana !== undefined ? ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'][x.diaSemana] + ' ' : ''}${x.inicio}–${x.fim}`).join(', ')})` : ''}`;
    }
    if (incluirUnidade && !LOTE_TIPOS_UNIDADE.includes(tipo)) invalidos.push({ alvo: 'Unidade', motivo: `${ROTULO_LOTE[tipo]} não se aplica à unidade` });
    if (tipo === 'fechamento' && alvosProf.length) invalidos.push({ alvo: 'Profissionais', motivo: 'Fechamento vale só para a unidade; para profissional use ausência' });
    const unidade = incluirUnidade && LOTE_TIPOS_UNIDADE.includes(tipo);
    const profsValidos = tipo === 'fechamento' ? [] : alvosProf;

    // Monta as operações e o "depois" para a prévia e os conflitos.
    const semanais = []; const excecoes = [];
    const alvos = [...(unidade ? [null] : []), ...profsValidos];
    for (const alvo of alvos) {
      if (tipo === 'semanal') semanais.push({ profissionalId: alvo, periodos, publicar: Boolean(alvo) });
      else if (porData) porData.forEach(d => d.periodos.forEach(x => excecoes.push({ profissionalId: alvo, tipo: 'horario', dataInicio: d.data, dataFim: d.data, inicio: x.inicio, fim: x.fim, motivo })));
      else if (datasAvulsas) datasAvulsas.forEach(d => (periodos.length ? periodos : [{}]).forEach(x => excecoes.push({ profissionalId: alvo, tipo, dataInicio: d, dataFim: d, ...(x.inicio ? { inicio: x.inicio, fim: x.fim } : {}), motivo })));
      else if (periodos.length) periodos.forEach(x => excecoes.push({ profissionalId: alvo, tipo, dataInicio, dataFim, inicio: x.inicio, fim: x.fim, motivo }));
      else excecoes.push({ profissionalId: alvo, tipo, dataInicio, dataFim, motivo });
    }
    const trocados = new Set(semanais.map(x => x.profissionalId || 'unidade'));
    const depois = {
      semanal: [
        ...disp.semanal.filter(r => !trocados.has(r.profissional_id || 'unidade')),
        ...semanais.flatMap(s => s.periodos.map(x => ({ profissional_id: s.profissionalId, dia_semana: x.diaSemana, inicio: x.inicio, fim: x.fim, a_cada_semanas: x.aCadaSemanas || 1, semana_ancora: x.semanaAncora || null })))
      ],
      excecoes: [...disp.excecoes, ...excecoes.map(x => ({ profissional_id: x.profissionalId, tipo: x.tipo, data_inicio: x.dataInicio, data_fim: x.dataFim, inicio: x.inicio || null, fim: x.fim || null }))],
      publicar: semanais.filter(x => x.publicar).map(x => x.profissionalId)
    };
    const alvoAfetados = { antes: disp, depois, profissionalIds: unidade ? null : profsValidos, de: dataInicio || undefined, ate: dataFim || undefined };
    const lista = await afetados(repo, alvoAfetados);
    const previa = {
      alteracao: descricao,
      alvos: alvos.map(a => ({ profissionalId: a, nome: a ? profPorId.get(a).nome : 'Unidade' })),
      operacoes: { semanais: semanais.length, excecoes: excecoes.length },
      afetados: lista,
      invalidos
    };
    if (b.simular === true) return res.json({ ok: true, data: { simulado: true, ...previa } });
    if (invalidos.length) throw createAppError('LOTE_INVALIDO', 'Há itens inválidos no lote; revise a seleção.', 422, { invalidos });
    if (!alvos.length) throw invalido('profissionalIds', 'Nada a aplicar.');
    const decisoes = decisoesPara(req, lista, b.decisoes);
    const r = await repo.aplicarLoteDisponibilidade({ semanais, excecoes, actorId: req.auth.actor_id, decisoes });
    res.json({ ok: true, data: { ...previa, aplicado: r, decisoes, ...comDepois(await afetadosDepois(repo, alvoAfetados, decisoes)) } });
  } catch (err) { next(err); }
});

module.exports = { disponibilidadeRouter: router };
