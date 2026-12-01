// Metas mensais e ranking (D-019, migration 011). Gestão define as metas; o
// profissional vê as próprias. Ranking: gestão sempre; equipe só se o salão ligar
// `ranking_visivel_equipe`, e sem o valor em reais dos colegas.
const express = require('express');
const { createAppError } = require('../errors');
const { authorize, assertNaoProprioDinheiro } = require('../auth/rbac');
const { SupabaseRepository } = require('../repositories/SupabaseRepository');
const { env } = require('../config/env');
const clock = require('../config/clock');
const { agoraNoFuso } = require('../engines/SlotEngine');
const { computeDesempenho, computeMetas, computeRanking, computeMetaSalao, sugerirMetas, mesesAnteriores, CRITERIOS } = require('../engines/insights/gamificacao');
const { diaCorteDe, exigeMotivo, comOriginal, linhaDoTempo } = require('../engines/insights/metasHistorico');
const { getIdentityStore } = require('../auth/identityStore');

const router = express.Router();
const ALVO_MAX = { faturamento: 1000000000, atendimentos: 100000, produtos: 1000000000 }; // R$ 10 mi; 100 mil atendimentos
const CAMPOS_PROIBIDOS = ['empresa_id', 'empresaId', 'created_by', 'updated_by', 'actor_id', 'id'];

// Mês fechado (D-103): todo mês anterior ao mês atual no fuso do salão. A meta dele não muda mais:
// nem alterar nem remover. Mês atual e futuros continuam editáveis.
const hojeDoSalao = () => agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data;
const mesAtualDoSalao = () => hojeDoSalao().slice(0, 7);
const mesFechado = mes => mes < mesAtualDoSalao();

function mesValido(v) {
  const mes = String(v || '');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) throw createAppError('INVALID_MONTH', 'mes deve ser YYYY-MM.', 422);
  return mes;
}

async function empresaDe(repo) {
  return (await repo.list('empresas', { id: repo.empresaId }))[0] || null;
}

// Histórico do mês (030). Banco sem a 030 (janela do deploy): lista vazia, sem derrubar a tela.
async function historicoDoMes(repo, mes, filtro = {}) {
  try { return await repo.list('metas_historico', { empresa_id: repo.empresaId, mes, ...filtro }); } catch (_) { return []; }
}

async function nomesDosAutores(ids) {
  const store = getIdentityStore();
  const out = {};
  for (const id of [...new Set(ids.filter(Boolean))].slice(0, 50)) {
    const u = await store.getAppUser(id).catch(() => null);
    if (u) out[id] = u.nome || u.email || 'alguém da equipe';
  }
  return out;
}

async function dadosDeDesempenho(repo) {
  const filtro = { empresa_id: repo.empresaId };
  const [comandos, comandoItens, estornos, estornoItens, profissionais] = await Promise.all([
    repo.list('comandos', filtro), repo.list('comando_itens', filtro), repo.list('comanda_estornos', filtro), repo.list('comanda_estorno_itens', filtro), repo.list('profissionais', filtro)
  ]);
  return { comandos, comandoItens, estornos, estornoItens, profissionais };
}

async function desempenhoDoMes(repo, mes) {
  return computeDesempenho({ ...(await dadosDeDesempenho(repo)), mes });
}

// Sugestão de meta para `mes`: média dos 3 meses fechados anteriores + incremento.
// Só leitura; a gestão decide e grava pelo PUT /metas.
router.get('/metas/sugestao', authorize('metas:definir'), async (req, res, next) => {
  try {
    const mes = mesValido(req.query.mes);
    const incrementoPct = req.query.incrementoPct === undefined ? 5 : Number(req.query.incrementoPct);
    if (!Number.isFinite(incrementoPct) || incrementoPct < 0 || incrementoPct > 100) {
      throw createAppError('INVALID_FIELD', 'incrementoPct deve estar entre 0 e 100.', 422, { field: 'incrementoPct' });
    }
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const dados = await dadosDeDesempenho(repo);
    const base = mesesAnteriores(mes, 3);
    const sugestoes = sugerirMetas({ desempenhoPorMes: base.map(m => ({ mes: m, desempenho: computeDesempenho({ ...dados, mes: m }) })), incrementoPct });
    res.json({ ok: true, data: { mes, incrementoPct, mesesBase: base, sugestoes } });
  } catch (err) { next(err); }
});

router.get('/metas', authorize('metas:ver'), async (req, res, next) => {
  try {
    const mes = mesValido(req.query.mes);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const [desempenho, metas, historico, empresa] = await Promise.all([
      desempenhoDoMes(repo, mes), repo.list('metas', { empresa_id: repo.empresaId, mes }), historicoDoMes(repo, mes), empresaDe(repo)
    ]);
    let lista = comOriginal(computeMetas({ metas, desempenho, mes }), historico);
    if (req.authz.own) lista = lista.filter(m => m.profissionalId === req.authz.profissionalId);
    const diaCorte = diaCorteDe(empresa);
    res.json({ ok: true, data: { mes, mesFechado: mesFechado(mes), diaCorte, exigeMotivo: exigeMotivo({ mes, hoje: hojeDoSalao(), diaCorte }), metas: lista } });
  } catch (err) { next(err); }
});

// Meta do salão (D-027; definição única da D-101): reconhecimento sem valor para admin, gestão e profissional.
// Só totais; nenhum nome, nenhum valor por pessoa.
router.get('/gamificacao/meta-salao', authorize('metas:ver'), async (req, res, next) => {
  try {
    const mes = mesValido(req.query.mes);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const filtro = { empresa_id: repo.empresaId };
    const [comandos, estornos, metas] = await Promise.all([repo.list('comandos', filtro), repo.list('comanda_estornos', filtro), repo.list('metas', { ...filtro, mes })]);
    res.json({ ok: true, data: computeMetaSalao({ metas, comandos, estornos, mes }) });
  } catch (err) { next(err); }
});

// Define, altera ou remove (valorAlvo null ou 0) a meta de um profissional no mês.
router.put('/metas', authorize('metas:definir'), async (req, res, next) => {
  try {
    const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    for (const k of Object.keys(b)) {
      if (CAMPOS_PROIBIDOS.includes(k)) throw createAppError('FORBIDDEN_FIELD', `Campo não permitido: ${k}.`, 422, { field: k });
      if (!['profissionalId', 'mes', 'tipo', 'valorAlvo', 'motivo'].includes(k)) throw createAppError('INVALID_FIELD', `Campo desconhecido: ${k}.`, 422, { field: k });
    }
    const mes = mesValido(b.mes);
    if (!Object.keys(ALVO_MAX).includes(b.tipo)) throw createAppError('INVALID_FIELD', 'tipo deve ser faturamento, atendimentos ou produtos.', 422, { field: 'tipo' });
    if (mesFechado(mes)) {
      throw createAppError('MES_FECHADO', `Mês fechado: a meta de ${mes} não pode mais ser alterada nem removida.`, 422, { field: 'mes' });
    }
    if (b.motivo !== undefined && b.motivo !== null && (typeof b.motivo !== 'string' || b.motivo.trim().length > 500)) {
      throw createAppError('INVALID_FIELD', 'motivo deve ser texto de até 500 caracteres.', 422, { field: 'motivo' });
    }
    const motivo = typeof b.motivo === 'string' && b.motivo.trim() ? b.motivo.trim() : null;
    const remover = b.valorAlvo === null || b.valorAlvo === 0;
    if (!remover && (!Number.isInteger(b.valorAlvo) || b.valorAlvo < 1 || b.valorAlvo > ALVO_MAX[b.tipo])) {
      throw createAppError('INVALID_FIELD', `valorAlvo deve ser inteiro entre 1 e ${ALVO_MAX[b.tipo]} (centavos para faturamento e produtos).`, 422, { field: 'valorAlvo' });
    }
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const [prof] = b.profissionalId ? await repo.list('profissionais', { empresa_id: repo.empresaId, id: String(b.profissionalId) }) : [];
    if (!prof) throw createAppError('PROFESSIONAL_NOT_FOUND', 'Profissional não encontrado.', 404);
    assertNaoProprioDinheiro(req, [prof.id]);
    const [[atual], empresa] = await Promise.all([
      repo.list('metas', { empresa_id: repo.empresaId, profissional_id: prof.id, mes, tipo: b.tipo }), empresaDe(repo)
    ]);
    const novo = remover ? null : b.valorAlvo;
    // Nada muda (mesmo valor, ou remover o que não existe): nada é gravado e o motivo não é pedido.
    if ((atual ? atual.valor_alvo : null) === novo) {
      return res.json({ ok: true, data: { id: atual ? atual.id : null, profissionalId: prof.id, mes, tipo: b.tipo, alvo: novo, acao: 'nenhuma' } });
    }
    // D-104: no mês atual, depois do dia de corte, toda mudança pede motivo.
    const diaCorte = diaCorteDe(empresa);
    if (!motivo && exigeMotivo({ mes, hoje: hojeDoSalao(), diaCorte })) {
      throw createAppError('MOTIVO_OBRIGATORIO', `Depois do dia ${diaCorte}, mudar a meta do mês exige um motivo.`, 422, { field: 'motivo' });
    }
    const r = await repo.definirMeta({ profissionalId: prof.id, mes, tipo: b.tipo, valorAlvo: novo, motivo, actorId: req.auth.actor_id });
    res.status(r.acao === 'criacao' ? 201 : 200).json({ ok: true, data: { id: r.id, profissionalId: prof.id, mes, tipo: b.tipo, alvo: r.alvo ?? null, acao: r.acao } });
  } catch (err) { next(err); }
});

// Histórico das metas do mês (D-104): quem mudou, quando, de quanto para quanto e por quê. A gestão vê
// todos (ou um profissional); o profissional vê só o dele.
router.get('/metas/historico', authorize('metas:ver'), async (req, res, next) => {
  try {
    const mes = mesValido(req.query.mes);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    let alvo = req.query.profissionalId ? String(req.query.profissionalId) : null;
    if (req.authz.own) alvo = req.authz.profissionalId;
    const [historico, empresa, profissionais] = await Promise.all([
      historicoDoMes(repo, mes, alvo ? { profissional_id: alvo } : {}), empresaDe(repo),
      repo.list('profissionais', { empresa_id: repo.empresaId }, { campos: 'id,nome' })
    ]);
    const nomes = await nomesDosAutores(historico.map(h => h.actor_id));
    const diaCorte = diaCorteDe(empresa);
    res.json({ ok: true, data: { mes, diaCorte, eventos: linhaDoTempo({ historico, diaCorte, fuso: env.APP_TIMEZONE, nomes, profissionais }) } });
  } catch (err) { next(err); }
});

router.get('/gamificacao/ranking', authorize('ranking:ver'), async (req, res, next) => {
  try {
    const mes = mesValido(req.query.mes);
    const criterio = req.query.criterio === undefined ? 'servicos' : String(req.query.criterio);
    if (!CRITERIOS[criterio]) throw createAppError('INVALID_FIELD', 'criterio deve ser servicos, produtos ou total.', 422, { field: 'criterio' });
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const [empresa] = await repo.list('empresas', { id: repo.empresaId });
    const visivelEquipe = Boolean(empresa && empresa.ranking_visivel_equipe);
    // Equipe só vê se o salão ligou. Desligado = resposta normal e vazia (a tela esconde o
    // bloco); não é erro, para não gerar um 403 a cada abertura da aba.
    if (req.authz.own && !visivelEquipe) return res.json({ ok: true, data: { mes, criterio, visivelEquipe: false, ranking: [] } });
    const ranking = computeRanking({ desempenho: await desempenhoDoMes(repo, mes), criterio, comValores: !req.authz.own, destaqueId: req.authz.own ? req.authz.profissionalId : null });
    res.json({ ok: true, data: { mes, criterio, visivelEquipe, ranking } });
  } catch (err) { next(err); }
});

module.exports = { gamificacaoRouter: router };
