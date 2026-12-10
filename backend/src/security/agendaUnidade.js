// Isolamento por unidade na agenda (Red Team 2026-12-10, P1). Quem está vinculado só a parte das
// unidades da empresa lê e altera apenas agendamentos dessas unidades. O seletor X-Unidade-Id
// (já validado no requireAuth) restringe a uma unidade. Agendamento sem unidade (legado, anterior
// à 040, ou criado sem unidade resolvível) fica com quem cobre todas as unidades ativas ou com a
// empresa de até uma unidade ativa; nenhum registro antigo é alterado (D-013).
// Integração (credencial fixa na empresa) segue sem recorte de unidade: comportamento anterior.
const { createAppError } = require('../errors');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function escopoUnidadeAgenda(auth) {
  if (!auth || auth.principal_type !== 'user' || !Array.isArray(auth.unit_ids)) return null;
  const ids = (auth.unit_id ? [auth.unit_id] : auth.unit_ids).filter(id => UUID.test(String(id)));
  const total = Number.isInteger(auth.unit_total) ? auth.unit_total : auth.unit_ids.length;
  const cobreTodas = !auth.unit_id && auth.unit_ids.length >= total;
  return { unidadeIds: ids, incluirSemUnidade: total <= 1 || cobreTodas };
}

function podeUnidadeDoAgendamento(auth, ag) {
  const escopo = escopoUnidadeAgenda(auth);
  if (!escopo || !ag) return true;
  return ag.unidade_id ? escopo.unidadeIds.includes(ag.unidade_id) : escopo.incluirSemUnidade;
}

function assertUnidadeDoAgendamento(auth, ag) {
  if (!podeUnidadeDoAgendamento(auth, ag)) {
    throw createAppError('UNIT_NOT_AUTHORIZED', 'Unidade fora do acesso do usuário.', 403);
  }
}

// Opções de repo.list para ler agendamentos dentro do escopo (vazio para integração).
function filtroUnidadeAgenda(auth) {
  const escopo = escopoUnidadeAgenda(auth);
  return escopo ? { unidadeIds: escopo.unidadeIds, incluirSemUnidade: escopo.incluirSemUnidade } : {};
}

// Unidade gravada num agendamento novo: a do recurso, a do profissional, a selecionada, a única
// do usuário ou a única da empresa. Profissional ou unidade fora do escopo: 403.
function unidadeDoNovoAgendamento(auth, { profissional, recursoUnidadeId } = {}) {
  const escopo = escopoUnidadeAgenda(auth);
  const candidata = recursoUnidadeId || profissional?.unidade_id || null;
  if (!escopo) return candidata;
  if (candidata) {
    if (!escopo.unidadeIds.includes(candidata)) throw createAppError('UNIT_NOT_AUTHORIZED', 'Unidade fora do acesso do usuário.', 403);
    return candidata;
  }
  if (escopo.unidadeIds.length === 1) return escopo.unidadeIds[0];
  if (escopo.incluirSemUnidade) return null;
  throw createAppError('UNIT_REQUIRED', 'Escolha a unidade do agendamento (envie X-Unidade-Id).', 422);
}

module.exports = { escopoUnidadeAgenda, podeUnidadeDoAgendamento, assertUnidadeDoAgendamento, filtroUnidadeAgenda, unidadeDoNovoAgendamento };
