const express = require('express');
const { authorize } = require('../auth/rbac');
const { autoriaDe } = require('../middleware/auth');
const { createAppError } = require('../errors');
const { SupabaseRepository } = require('../repositories/SupabaseRepository');
const { validateUUID } = require('../validators/cadastros.validator');
const { CascadeWaitlistService } = require('../capacity/CascadeWaitlistService');
const clock = require('../config/clock');

const capacityRouter = express.Router();
function contexto(req) {
  const permitidas = req.auth.unit_ids || [];
  const unidadeId = req.auth.unit_id || (permitidas.length === 1 ? permitidas[0] : null);
  if (!unidadeId || !permitidas.includes(unidadeId)) throw createAppError('UNIT_REQUIRED', 'Selecione uma unidade autorizada.', 403);
  return { repo: new SupabaseRepository(req.auth.empresa_id), unidadeId };
}
function corpo(req, permitidos) {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw createAppError('INVALID_FIELD', 'Corpo inválido.', 422);
  if (!Object.keys(body).length || Object.keys(body).some(k => !permitidos.includes(k))) throw createAppError('FORBIDDEN_FIELD', 'Campo não permitido.', 422);
  return body;
}
async function entidade(repo, tabela, id, unidadeId) {
  const row = await repo.getByIdScoped(tabela, id);
  if (!row || row.ativo === false || (row.unidade_id && row.unidade_id !== unidadeId)) throw createAppError('NOT_FOUND', 'Não encontrado.', 404);
  return row;
}
capacityRouter.get('/unit-resources', authorize('agenda:ver'), async (req, res, next) => {
  try {
    const { repo, unidadeId } = contexto(req);
    res.json({ ok: true, data: await repo.list('unit_resources', { empresa_id: repo.empresaId, unidade_id: unidadeId }) });
  } catch (error) { next(error); }
});
capacityRouter.post('/unit-resources', authorize('unidade:horario'), async (req, res, next) => {
  try {
    const { repo, unidadeId } = contexto(req);
    const body = corpo(req, ['nome']);
    if (typeof body.nome !== 'string' || !body.nome.trim() || body.nome.length > 200) throw createAppError('INVALID_FIELD', 'Nome obrigatório com até 200 caracteres.', 422);
    await entidade(repo, 'unidades', unidadeId, unidadeId);
    res.status(201).json({ ok: true, data: await repo.insertScoped('unit_resources', { unidade_id: unidadeId, nome: body.nome.trim(), ativo: true }) });
  } catch (error) { next(error); }
});
capacityRouter.patch('/unit-resources/:id', authorize('unidade:horario'), async (req, res, next) => {
  try {
    const { repo, unidadeId } = contexto(req);
    const id = validateUUID(req.params.id, 'id');
    const body = corpo(req, ['nome', 'ativo']);
    const row = await repo.getByIdScoped('unit_resources', id);
    if (!row || row.unidade_id !== unidadeId) throw createAppError('NOT_FOUND', 'Não encontrado.', 404);
    if (body.nome !== undefined && (typeof body.nome !== 'string' || !body.nome.trim() || body.nome.length > 200)) throw createAppError('INVALID_FIELD', 'Nome inválido.', 422);
    if (body.ativo !== undefined && typeof body.ativo !== 'boolean') throw createAppError('INVALID_FIELD', 'ativo deve ser booleano.', 422);
    res.json({ ok: true, data: await repo.updateScoped('unit_resources', id, { ...body, ...(body.nome ? { nome: body.nome.trim() } : {}) }) });
  } catch (error) { next(error); }
});
capacityRouter.get('/waitlist-entries', authorize('espera:ver'), async (req, res, next) => {
  try {
    const { repo, unidadeId } = contexto(req);
    res.json({ ok: true, data: await repo.list('waitlist_entries', { empresa_id: repo.empresaId, unidade_id: unidadeId }) });
  } catch (error) { next(error); }
});
capacityRouter.post('/waitlist-entries', authorize('espera:gerir'), async (req, res, next) => {
  try {
    const { repo, unidadeId } = contexto(req);
    const body = corpo(req, ['clienteId', 'servicoId', 'profissionalId', 'janelaInicio', 'janelaFim']);
    const clienteId = validateUUID(body.clienteId, 'clienteId');
    const servicoId = validateUUID(body.servicoId, 'servicoId');
    const profissionalId = body.profissionalId ? validateUUID(body.profissionalId, 'profissionalId') : null;
    const inicio = Date.parse(body.janelaInicio);
    const fim = Date.parse(body.janelaFim);
    if (!Number.isFinite(inicio) || !Number.isFinite(fim) || fim <= inicio) throw createAppError('INVALID_FIELD', 'Janela de espera inválida.', 422);
    await Promise.all([entidade(repo, 'unidades', unidadeId, unidadeId), entidade(repo, 'clientes', clienteId, unidadeId),
      entidade(repo, 'servicos', servicoId, unidadeId), profissionalId ? entidade(repo, 'profissionais', profissionalId, unidadeId) : null]);
    res.status(201).json({ ok: true, data: await repo.insertScoped('waitlist_entries', {
      unidade_id: unidadeId, cliente_id: clienteId, servico_id: servicoId, profissional_id: profissionalId,
      janela_inicio: new Date(inicio).toISOString(), janela_fim: new Date(fim).toISOString(),
      status: 'ativa', created_at: clock.agora().toISOString()
    }) });
  } catch (error) { next(error); }
});
capacityRouter.patch('/waitlist-entries/:id', authorize('espera:gerir'), async (req, res, next) => {
  try {
    const { repo, unidadeId } = contexto(req);
    const id = validateUUID(req.params.id, 'id');
    const body = corpo(req, ['status']);
    if (body.status !== 'cancelada') throw createAppError('INVALID_FIELD', 'Use cancelada para encerrar a espera.', 422);
    const row = await repo.getByIdScoped('waitlist_entries', id);
    if (!row || row.unidade_id !== unidadeId) throw createAppError('NOT_FOUND', 'Não encontrado.', 404);
    const updated = await repo.atualizarStatusSe('waitlist_entries', id, ['ativa'], { status: 'cancelada' });
    if (!updated) throw createAppError('WAITLIST_CHANGED', 'A espera já foi alterada.', 409);
    res.json({ ok: true, data: updated });
  } catch (error) { next(error); }
});
capacityRouter.get('/gap-fill-offers', authorize('espera:gerir'), async (req, res, next) => {
  try {
    const { repo, unidadeId } = contexto(req);
    res.json({ ok: true, data: await repo.list('gap_fill_offers', { empresa_id: repo.empresaId, unidade_id: unidadeId }) });
  } catch (error) { next(error); }
});
capacityRouter.post('/gap-fill-offers/claim', authorize('espera:gerir'), async (req, res, next) => {
  try {
    const { repo, unidadeId } = contexto(req);
    const body = corpo(req, ['slotToken', 'clienteId']);
    const clienteId = validateUUID(body.clienteId, 'clienteId');
    const { actorId } = autoriaDe(req.auth);
    const data = await new CascadeWaitlistService(repo.empresaId, { repo }).claimOffer(body.slotToken, clienteId, { unidadeId, actorId });
    res.json({ ok: true, data });
  } catch (error) { next(error); }
});
module.exports = { capacityRouter };
