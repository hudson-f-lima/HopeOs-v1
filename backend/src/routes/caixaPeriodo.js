// Caixa por período (D-155, migration 049): abrir, conferir sem fechar, fechar, reabrir e desfazer.
// O fundo é o que foi contado ao abrir; o esperado, a trava e a idempotência vivem nas RPCs.
// Contagem cega (D-099): sem painel:financeiro, nada do esperado sai antes de o caixa fechar.
const express = require('express');
const { createAppError } = require('../errors');
const { authorize, exigirTambem, pode } = require('../auth/rbac');
const { getIdentityStore } = require('../auth/identityStore');
const { SupabaseRepository } = require('../repositories/SupabaseRepository');
const { validateUUID } = require('../validators/cadastros.validator');
const { maiorOrdem, vigente, movimentosDaGaveta, foraDaGaveta } = require('../engines/CaixaPeriodoEngine');
const { corpo, centavos, chave, texto, hoje, dataValida, idempotente, gravar, resolverEscopoUnidade } = require('./financeiroOps');

const router = express.Router();
const GESTAO_CAIXA = 'painel:financeiro';
const MAX_TENTATIVAS_CEGAS = 3; // D-099: depois disto, quem conta às cegas só fecha escrevendo o motivo.

async function nomesDe(ids) {
  const unicos = [...new Set(ids.filter(Boolean))];
  const usuarios = await Promise.all(unicos.map(id => getIdentityStore().getAppUser(id)));
  return new Map(unicos.map((id, i) => [id, usuarios[i]?.nome || null]));
}
// Caixa de outra unidade responde como inexistente.
async function periodoDaUnidade(req, repo) {
  const id = validateUUID(req.params.periodoId, 'periodoId');
  const [p] = await repo.list('caixa_periodos', { empresa_id: repo.empresaId, id });
  if (!p || p.unidade_id !== resolverEscopoUnidade(req).unidade_id) throw createAppError('CAIXA_NAO_ENCONTRADO', 'Caixa não encontrado.', 404);
  return p;
}
const semCache = res => res.set('Cache-Control', 'no-store');

router.get('/caixa/atual', authorize('caixa:conferir'), async (req, res, next) => {
  try {
    const { unidade_id } = resolverEscopoUnidade(req);
    const gestao = pode(req.auth, GESTAO_CAIXA);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const E = { empresa_id: repo.empresaId };
    const recentes = await repo.list('caixa_periodos', { ...E, unidade_id }, { ordem: { coluna: 'aberto_em', ascending: false }, limite: 2 });
    const p = recentes.find(x => !x.fechado_em) || maiorOrdem(recentes);
    const base = { unidadeId: unidade_id, hoje: hoje(), contagemCega: !gestao };
    if (!p) return semCache(res).json({ ok: true, data: { ...base, situacao: 'nunca_aberto', periodo: null, ultimoFechamento: null, sugeridoCentavos: null } });

    const doPeriodo = { ...E, caixa_periodo_id: p.id };
    const [fechamentos, reaberturas] = await Promise.all([repo.list('caixa_fechamentos', doPeriodo), repo.list('caixa_reaberturas', { ...E, periodo_id: p.id })]);
    if (p.fechado_em) {
      const f = vigente(fechamentos, reaberturas);
      const nomes = await nomesDe([p.aberto_por, f.actor_id]);
      return semCache(res).json({ ok: true, data: { ...base, situacao: 'fechado', periodo: null, sugeridoCentavos: f.fica_centavos,
        ultimoFechamento: { periodoId: p.id, abertoEm: p.aberto_em, abertoPor: nomes.get(p.aberto_por), fechadoEm: p.fechado_em, fechadoPor: nomes.get(f.actor_id),
          fundoCentavos: p.fundo_centavos, contadoCentavos: f.contado_dinheiro_centavos, primeiraContagemCentavos: f.primeira_contagem_centavos,
          esperadoCentavos: f.esperado_dinheiro_centavos, diferencaCentavos: f.diferenca_centavos, ficaCentavos: f.fica_centavos,
          saiCentavos: f.contado_dinheiro_centavos - f.fica_centavos, destino: f.destino, motivo: f.observacao || null, podeReabrir: gestao && pode(req.auth, 'caixa:fechar') } } });
    }

    const [movimentos, ajustes, contagens, recebimentos, comandos, esperadoCentavos] = await Promise.all([
      gestao ? repo.list('caixa_movimentos', doPeriodo) : [], repo.list('caixa_ajustes', doPeriodo), repo.list('caixa_contagens', { ...E, periodo_id: p.id }),
      gestao ? repo.list('caixa_recebimentos_carteira', doPeriodo) : [], repo.list('comandos', doPeriodo, { campos: 'id' }), gestao ? repo.esperadoDoCaixa(p.id) : null
    ]);
    const todos = movimentosDaGaveta({ movimentos, ajustes, recebimentos, contagens, fechamentos, reaberturas });
    // Quem conta às cegas vê só o que lançou, sem o resultado das conferências nem o que saiu num fechamento reaberto.
    const vistos = gestao ? todos : todos.filter(m => m.tipo === 'reabertura' || (m.autorId === req.auth.actor_id && m.tipo !== 'saida_fechamento'))
      .map(({ diferencaCentavos, ...m }) => m);
    const nomes = await nomesDe([p.aberto_por, ...vistos.map(m => m.autorId)]);
    semCache(res).json({ ok: true, data: { ...base, situacao: 'aberto', ultimoFechamento: null, sugeridoCentavos: null,
      periodo: { id: p.id, cicloId: maiorOrdem(reaberturas)?.id || p.id, fundoCentavos: p.fundo_centavos, abertoEm: p.aberto_em, abertoPor: nomes.get(p.aberto_por),
        reaberto: reaberturas.length > 0, quantidadeComandas: comandos.length,
        ...(gestao ? { esperadoCentavos, foraDaGavetaCentavos: foraDaGaveta({ movimentos, recebimentos }) } : {}),
        movimentos: vistos.map(({ autorId, ...m }) => ({ ...m, autor: nomes.get(autorId) || null, meu: Boolean(autorId) && autorId === req.auth.actor_id })) } } });
  } catch (err) { next(err); }
});

router.post('/caixa/periodos', authorize('caixa:fechar'), async (req, res, next) => {
  try {
    const { unidade_id } = resolverEscopoUnidade(req);
    const b = corpo(req, ['contadoCentavos', 'motivo', 'idempotencyKey']);
    const r = await new SupabaseRepository(req.auth.empresa_id).abrirCaixa({
      unidadeId: unidade_id, contado: centavos(b.contadoCentavos, 'contadoCentavos', { min: 0 }),
      motivo: texto(b.motivo, 'motivo', { max: 500 }), chave: chave(b.idempotencyKey), actorId: req.auth.actor_id
    });
    res.status(r.idempotent ? 200 : 201).json({ ok: true, data: { periodoId: r.periodoId, cicloId: r.cicloId, idempotente: r.idempotent } });
  } catch (err) { next(err); }
});

router.post('/caixa/periodos/:periodoId/contagens', authorize('caixa:fechar'), async (req, res, next) => {
  try {
    const b = corpo(req, ['contadoCentavos', 'idempotencyKey']);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const p = await periodoDaUnidade(req, repo);
    const r = await repo.conferirCaixa({ periodoId: p.id, contado: centavos(b.contadoCentavos, 'contadoCentavos', { min: 0 }), chave: chave(b.idempotencyKey), actorId: req.auth.actor_id });
    const visto = pode(req.auth, GESTAO_CAIXA) ? { esperadoCentavos: r.esperadoCentavos, diferencaCentavos: r.diferencaCentavos } : {};
    semCache(res).status(r.idempotent ? 200 : 201).json({ ok: true, data: { ...visto, idempotente: r.idempotent } });
  } catch (err) { next(err); }
});

router.post('/caixa/periodos/:periodoId/fechamento', authorize('caixa:fechar'), async (req, res, next) => {
  try {
    const b = corpo(req, ['cicloId', 'data', 'contadoCentavos', 'ficaCentavos', 'destino', 'motivo', 'idempotencyKey']);
    const key = chave(b.idempotencyKey);
    // O dia vem da tela e acompanha o reenvio: recalcular aqui mudaria o pedido na virada da meia-noite.
    const data = dataValida(b.data);
    if (data > hoje()) throw createAppError('INVALID_DATE', 'Não é possível fechar um dia futuro.', 422, { field: 'data' });
    const pedido = { cicloId: validateUUID(b.cicloId, 'cicloId'), data, chave: key, actorId: req.auth.actor_id, contado: centavos(b.contadoCentavos, 'contadoCentavos', { min: 0 }),
      fica: centavos(b.ficaCentavos, 'ficaCentavos', { min: 0 }), destino: b.destino ?? null, motivo: texto(b.motivo, 'motivo', { max: 500 }) };
    if (pedido.fica > pedido.contado) throw createAppError('INVALID_FIELD', 'O que fica na gaveta não pode passar do contado.', 422, { field: 'ficaCentavos' });
    if (pedido.destino !== null && !['cofre', 'banco', 'dono'].includes(pedido.destino)) throw createAppError('INVALID_FIELD', 'destino deve ser cofre, banco ou dono.', 422, { field: 'destino' });
    if ((pedido.destino !== null) !== (pedido.fica < pedido.contado)) throw createAppError('INVALID_FIELD', 'Informe para onde vai o dinheiro que sai da gaveta.', 422, { field: 'destino' });
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const p = await periodoDaUnidade(req, repo);
    const gestao = pode(req.auth, GESTAO_CAIXA);
    if (!gestao && !p.fechado_em && (pedido.motivo || '').length < 3) {
      const contagens = await repo.list('caixa_contagens', { empresa_id: repo.empresaId, periodo_id: p.id, tipo: 'fechamento' });
      const doCiclo = contagens.filter(c => c.pedido_fechamento?.cicloId === pedido.cicloId);
      if (!doCiclo.some(c => c.chave === key) && doCiclo.length >= MAX_TENTATIVAS_CEGAS) {
        throw createAppError('CAIXA_MOTIVO_OBRIGATORIO', 'Escreva o motivo para fechar o caixa.', 422, { field: 'motivo' });
      }
    }
    const r = await repo.fecharCaixa({ periodoId: p.id, ...pedido });
    const fechou = r.resultado === 'fechado';
    // Antes de fechar, a recepção só sabe que não bateu (D-099).
    const visto = gestao || fechou ? { esperadoCentavos: r.esperadoCentavos, diferencaCentavos: r.diferencaCentavos } : {};
    semCache(res).status(fechou && !r.idempotent ? 201 : 200).json({ ok: true, data: { resultado: r.resultado, ...(fechou ? { fechamentoId: r.fechamentoId } : {}), ...visto, idempotente: r.idempotent } });
  } catch (err) { next(err); }
});

// Reabrir é exceção de gestão (contrato #344): quem só opera pede à gestão.
router.post('/caixa/periodos/:periodoId/reabertura', authorize('caixa:fechar'), async (req, res, next) => {
  try {
    exigirTambem(req, GESTAO_CAIXA);
    const b = corpo(req, ['motivo', 'idempotencyKey']);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const p = await periodoDaUnidade(req, repo);
    const r = await repo.reabrirCaixa({ periodoId: p.id, motivo: texto(b.motivo, 'motivo', { min: 3, max: 500 }), chave: chave(b.idempotencyKey), actorId: req.auth.actor_id });
    res.status(r.idempotent ? 200 : 201).json({ ok: true, data: { periodoId: r.periodoId, cicloId: r.cicloId, idempotente: r.idempotent } });
  } catch (err) { next(err); }
});

// Desfazer não apaga: grava o lançamento inverso no mesmo caixa, uma vez.
router.post('/caixa/ajustes/:id/desfazer', authorize('caixa:movimentar'), async (req, res, next) => {
  try {
    const key = chave(corpo(req, ['idempotencyKey']).idempotencyKey);
    const id = validateUUID(req.params.id, 'id');
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const [o] = await repo.list('caixa_ajustes', { empresa_id: repo.empresaId, id });
    if (!o || (!pode(req.auth, GESTAO_CAIXA) && o.actor_id !== req.auth.actor_id)) throw createAppError('AJUSTE_NOT_FOUND', 'Lançamento não encontrado.', 404);
    const igual = e => e.desfaz_id === id;
    const ja = await idempotente(repo, 'caixa_ajustes', key, igual);
    const { linha, repetido } = ja ? { linha: ja, repetido: true } : await gravar(repo, 'caixa_ajustes', { data: hoje(), tipo: o.tipo === 'sangria' ? 'suprimento' : 'sangria',
      valor_centavos: o.valor_centavos, motivo: `Desfeito: ${o.motivo}`.slice(0, 300), desfaz_id: id, idempotency_key: key, actor_id: req.auth.actor_id }, igual);
    res.status(repetido ? 200 : 201).json({ ok: true, data: { id: linha.id, desfazId: id, idempotente: repetido } });
  } catch (err) { next(err); }
});

module.exports = { caixaPeriodoRouter: router };
