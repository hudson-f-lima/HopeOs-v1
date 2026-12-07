const { createAppError } = require('../errors');
const { validateUUID } = require('../validators/cadastros.validator');
const { disponibilidadeRecursoDoDia, cabe } = require('../engines/DisponibilidadeEngine');
const { timeToMinutes } = require('../engines/ScheduleEngine');

async function carregarRecursoDaAgenda(repo, { resourceId, unidadeId, profissional, auth } = {}) {
  if (!resourceId) return null;
  const id = validateUUID(resourceId, 'resourceId');
  const unidadePedida = unidadeId ? validateUUID(unidadeId, 'unidadeId') : null;
  const recurso = await repo.getByIdScoped('unit_resources', id);
  if (!recurso || recurso.ativo === false || recurso.empresa_id !== repo.empresaId
      || (unidadePedida && recurso.unidade_id !== unidadePedida)
      || (profissional?.unidade_id && profissional.unidade_id !== recurso.unidade_id)) {
    throw createAppError('RESOURCE_NOT_FOUND', 'Recurso indisponível nesta unidade.', 404);
  }
  if (auth?.principal_type === 'user' && (!auth.unit_ids?.includes(recurso.unidade_id)
      || (auth.unit_id && auth.unit_id !== recurso.unidade_id))) {
    throw createAppError('UNIT_NOT_AUTHORIZED', 'Unidade fora do acesso do usuário.', 403);
  }
  const unidade = await repo.getByIdScoped('unidades', recurso.unidade_id);
  if (!unidade || unidade.ativo === false || unidade.empresa_id !== repo.empresaId) {
    throw createAppError('RESOURCE_NOT_FOUND', 'Recurso indisponível nesta unidade.', 404);
  }
  return recurso;
}

async function agendaDoRecurso(repo, recurso, agendamentos = [], ignorarId = null) {
  if (!recurso) return agendamentos;
  const outrasReservas = await repo.list('agendamentos', { empresa_id: repo.empresaId, resource_id: recurso.id });
  return [...new Map([...agendamentos, ...outrasReservas].filter(a => a.id !== ignorarId).map(a => [a.id, a])).values()];
}

async function assertRecursoLivre(repo, { recurso, data, horario, duracaoMin, ignorarId }) {
  if (!recurso) return;
  const inicio = timeToMinutes(horario);
  const agendamentos = await agendaDoRecurso(repo, recurso, [], ignorarId);
  const periodos = disponibilidadeRecursoDoDia({
    data, recurso, empresaId: repo.empresaId, agendamentos,
    periodos: [{ start: inicio, end: inicio + duracaoMin }]
  });
  if (!cabe(periodos, inicio, duracaoMin)) {
    throw createAppError('SCHEDULE_CONFLICT', 'Horário não está mais disponível', 409);
  }
}

const camposDoRecurso = recurso => recurso ? { unidade_id: recurso.unidade_id, resource_id: recurso.id } : {};
module.exports = { carregarRecursoDaAgenda, agendaDoRecurso, assertRecursoLivre, camposDoRecurso };
