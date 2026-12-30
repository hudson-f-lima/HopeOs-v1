// Pagamento de comissão e operação de caixa (D-017, migration 010).
// Tudo é lançamento imutável com autor humano (userOnly no RBAC): corrigir é estornar
// (comissão) ou fechar o dia de novo (caixa). Tenant e autor vêm só do req.auth.
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { createAppError } = require('../errors');
const { authorize, assertOwn, assertNaoProprioDinheiro, pode } = require('../auth/rbac');
const { criarStoreLimiteJanela } = require('../security/rateLimit');
const { TROCO_MAX_CENTAVOS } = require('../flow/CarteiraNoFechamento');
const { env, pagamentosEquipeLiberados } = require('../config/env');
const clock = require('../config/clock');
const { agoraNoFuso } = require('../engines/SlotEngine');
const { SupabaseRepository } = require('../repositories/SupabaseRepository');
const onda05Repo = require('../repositories/Onda05Repository');
const { validateUUID } = require('../validators/cadastros.validator');
const { computeSaldoComissao } = require('../engines/ComissaoPagamentos');
const { lancarComissoes } = require('../flow/FechamentoLedger');
const { buildFechamentoCaixa, aplicarAjustesCaixa } = require('../engines/CaixaEngine');

const router = express.Router();
const VALOR_MAX_CENTAVOS = 100000000; // R$ 1.000.000,00 por lançamento
const CAMPOS_PROIBIDOS = ['empresa_id', 'empresaId', 'unidade_id', 'unidadeId', 'actor_id', 'actorId', 'created_at', 'id'];

const hoje = () => agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data;
const invalido = (campo, msg) => createAppError('INVALID_FIELD', msg, 422, { field: campo });

function corpo(req, permitidos) {
  const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  for (const k of Object.keys(b)) {
    if (CAMPOS_PROIBIDOS.includes(k)) throw createAppError('FORBIDDEN_FIELD', `Campo não permitido: ${k}.`, 422, { field: k });
    if (!permitidos.includes(k)) throw invalido(k, `Campo desconhecido: ${k}.`);
  }
  return b;
}
function centavos(v, campo, { min = 1 } = {}) {
  if (!Number.isInteger(v) || v < min || v > VALOR_MAX_CENTAVOS) throw invalido(campo, `${campo} deve ser inteiro em centavos entre ${min} e ${VALOR_MAX_CENTAVOS}.`);
  return v;
}
function chave(v) {
  if (typeof v !== 'string' || v.length < 1 || v.length > 200) throw invalido('idempotencyKey', 'idempotencyKey é obrigatória (1 a 200 caracteres).');
  return v;
}
function texto(v, campo, { min = 0, max }) {
  if (v === undefined || v === null || v === '') { if (min > 0) throw invalido(campo, `${campo} é obrigatório.`); return null; }
  if (typeof v !== 'string') throw invalido(campo, `${campo} deve ser texto.`);
  const t = v.trim();
  if (t.length < min || t.length > max) throw invalido(campo, `${campo} deve ter entre ${min} e ${max} caracteres.`);
  return t;
}
function dataValida(v, campo = 'data') {
  const s = String(v);
  const d = new Date(`${s}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) throw createAppError('INVALID_DATE', `${campo} deve estar no formato YYYY-MM-DD.`, 422, { field: campo });
  return s;
}

// Mesma chave + mesmo pedido = devolve o que já foi gravado; mesma chave + pedido diferente = 409.
async function idempotente(repo, tabela, key, igual) {
  const [existente] = await repo.list(tabela, { empresa_id: repo.empresaId, idempotency_key: key });
  if (!existente) return null;
  if (!igual(existente)) throw createAppError('IDEMPOTENCY_MISMATCH', 'idempotencyKey já usada com outro pedido.', 409);
  return existente;
}
// Corrida entre duas requisições iguais: o índice único do banco decide; relê e devolve.
async function gravar(repo, tabela, linha, igual) {
  try { return { linha: await repo.insert(tabela, linha), repetido: false }; }
  catch (err) {
    if (err && err.code === '23505') {
      const existente = await idempotente(repo, tabela, linha.idempotency_key, igual);
      if (existente) return { linha: existente, repetido: true };
      throw createAppError('ALREADY_REVERSED', 'Este lançamento já foi estornado.', 409);
    }
    throw err;
  }
}

async function dadosDoSaldo(repo) {
  const filtro = { empresa_id: repo.empresaId };
  const [comandos, comandoItens, gorjetas, estornos, estornoItens, estornoGorjetas, pagamentos] = await Promise.all([
    repo.list('comandos', filtro), repo.list('comando_itens', filtro), repo.list('comando_gorjetas', filtro),
    repo.list('comanda_estornos', filtro), repo.list('comanda_estorno_itens', filtro), repo.list('comanda_estorno_gorjetas', filtro),
    repo.list('comissao_pagamentos', filtro)
  ]);
  // Comissão dos atendimentos de assinatura (D-044) entra no saldo a pagar.
  const assinatura = await require('../services/AssinaturaDados').dadosDeAssinatura(repo);
  return { comandos, comandoItens, gorjetas, estornos, estornoItens, estornoGorjetas, pagamentos, assinatura };
}
async function profissionalDaEmpresa(repo, id) {
  const [p] = id ? await repo.list('profissionais', { empresa_id: repo.empresaId, id }) : [];
  if (!p) throw createAppError('PROFESSIONAL_NOT_FOUND', 'Profissional não encontrado.', 404);
  return p;
}
const publico = p => ({ id: p.id, profissionalId: p.profissional_id, tipo: p.tipo, valorCentavos: p.valor_centavos, data: String(p.data), referenciaMes: p.referencia_mes || null, observacao: p.observacao || null, estornaId: p.estorna_id || null });

// ---------- Comissão ----------
router.get('/comissoes/pagamentos', authorize('ganhos:ver'), async (req, res, next) => {
  try {
    const profissionalId = req.authz.own ? req.authz.profissionalId : String(req.query.profissionalId || '');
    if (!profissionalId) throw createAppError('PROFESSIONAL_REQUIRED', 'Informe profissionalId.', 422);
    assertOwn(req, profissionalId);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const prof = await profissionalDaEmpresa(repo, profissionalId);
    res.json({ ok: true, data: { ...computeSaldoComissao({ ...(await dadosDoSaldo(repo)), profissionalId }), nome: prof.nome } });
  } catch (err) { next(err); }
});

// D-137 (PR 5): pagamento e vale da equipe saem só pelo ledger (/contas/equipe/.../pagamentos). O POST legado
// responde 410 depois do RBAC, sem gravar, para não pagar em dobro na virada. GET segue como histórico.
router.post('/comissoes/pagamentos', authorize('comissoes:pagar'), (req, res, next) => {
  next(createAppError('LEGACY_PAYMENT_GONE', 'Pagamentos da equipe agora saem pelo fechamento do período em Contas da equipe (/contas/equipe/:profissionalId/pagamentos).', 410));
});

router.post('/comissoes/pagamentos/:id/estorno', authorize('comissoes:pagar'), async (req, res, next) => {
  try {
    const b = corpo(req, ['observacao', 'idempotencyKey']);
    const key = chave(b.idempotencyKey);
    const observacao = texto(b.observacao, 'observacao', { min: 3, max: 500 });
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const [original] = await repo.list('comissao_pagamentos', { empresa_id: repo.empresaId, id: req.params.id });
    if (!original) throw createAppError('PAYMENT_NOT_FOUND', 'Lançamento não encontrado.', 404);
    if (original.tipo === 'estorno') throw createAppError('INVALID_REVERSAL', 'Estorno não pode ser estornado.', 422);
    assertNaoProprioDinheiro(req, [original.profissional_id]);
    const igual = e => e.tipo === 'estorno' && e.estorna_id === original.id;
    const ja = await idempotente(repo, 'comissao_pagamentos', key, igual);
    if (ja) return res.json({ ok: true, data: { ...publico(ja), idempotente: true } });
    const [jaEstornado] = await repo.list('comissao_pagamentos', { empresa_id: repo.empresaId, estorna_id: original.id });
    if (jaEstornado) throw createAppError('ALREADY_REVERSED', 'Este lançamento já foi estornado.', 409);
    const { linha, repetido } = await gravar(repo, 'comissao_pagamentos', { profissional_id: original.profissional_id, tipo: 'estorno', valor_centavos: original.valor_centavos, data: hoje(), referencia_mes: original.referencia_mes || null, observacao, estorna_id: original.id, idempotency_key: key, actor_id: req.auth.actor_id }, igual);
    res.status(repetido ? 200 : 201).json({ ok: true, data: { ...publico(linha), idempotente: repetido } });
  } catch (err) { next(err); }
});

// ---------- Caixa ----------
// Recebimentos de carteira (D-131) do caixa, pelo FlowStore em leitura pura. Unidade em uso, se houver
// (decisão 4 da D-131); sem unidade em uso, as da empresa, como o resto do caixa. Sem fluxo financeiro
// configurado não há como gravar recebimento, então a lista é vazia.
async function recebimentosCarteiraDoPeriodo(req, inicio, fim, { daEmpresa = false } = {}) {
  const svc = req.app && req.app.locals && req.app.locals.onda05;
  if (!svc || !svc.store) return [];
  const empresaId = req.auth && req.auth.empresa_id;
  const permitidas = Array.isArray(req.auth && req.auth.unit_ids) ? req.auth.unit_ids : [];
  const unidadeEmUso = (req.auth && req.auth.unit_id) || (permitidas.length === 1 ? permitidas[0] : null);
  const filtro = { empresa_id: empresaId, unidade_id: !daEmpresa && unidadeEmUso && permitidas.includes(unidadeEmUso) ? unidadeEmUso : null };
  const run = tx => onda05Repo.listCashReceiptsReadOnly(tx, filtro, { inicio, fim });
  return typeof svc.store.readOnly === 'function' ? svc.store.readOnly(run) : svc.store.transaction(run);
}

async function resumoDoDia(repo, data, { fundoTrocoCentavos = 0, contadoDinheiroCentavos, recebimentos = [] } = {}) {
  const filtro = { empresa_id: repo.empresaId, data };
  const [comandos, movimentos, formasPagamento, ajustes] = await Promise.all([
    repo.list('comandos', filtro), repo.list('caixa_movimentos', filtro), repo.list('formas_pagamento', { empresa_id: repo.empresaId }), repo.list('caixa_ajustes', filtro)
  ]);
  const pagamentos = await repo.listPagamentosDasComandas(comandos.map(c => c.id));
  return aplicarAjustesCaixa(buildFechamentoCaixa({ data, comandos, pagamentos, movimentos, formasPagamento }), { ajustes, fundoTrocoCentavos, contadoDinheiroCentavos, recebimentos, formasPagamento });
}

// Recuperação de tentativas do caixa. A mesma chave só devolve o já gravado se o lançamento for o mesmo por
// inteiro (autor, dia, valores e texto); senão, 409 com o que está gravado, para a pessoa decidir.
// `caixaNaoGravado` é a prova de que ESTE envio não gravou: só sai depois de conferir a chave no banco.
const ajustePublico = a => ({ id: a.id, data: String(a.data), tipo: a.tipo, valorCentavos: a.valor_centavos, motivo: a.motivo });
const semGravar = extra => ({ caixaNaoGravado: true, ...extra });

async function repetirOuGravar({ req, repo, tabela, key, igual, publicar, montar, ehDaPessoa }) {
  const mesma = e => e.actor_id === req.auth.actor_id && igual(e);
  try {
    const ja = await idempotente(repo, tabela, key, mesma);
    if (ja) return { linha: ja, repetido: true };
    return await gravar(repo, tabela, { ...(await montar()), idempotency_key: key, actor_id: req.auth.actor_id }, mesma);
  } catch (err) {
    // A guarda recusa a chave sem dizer de quem é. Só quem abriu a tentativa sabe que ela não é mais aceita.
    if (err?.code === 'CAIXA_TENTATIVA_NAO_ACEITA') {
      if (await ehDaPessoa()) throw err;
    } else if (!err || err.code !== 'IDEMPOTENCY_MISMATCH') throw err;
    const [e] = await repo.list(tabela, { empresa_id: repo.empresaId, idempotency_key: key, actor_id: req.auth.actor_id });
    throw createAppError('IDEMPOTENCY_MISMATCH', 'Esta tentativa já foi gravada com outros dados. Confira o que está lançado antes de lançar de novo.', 409, { lancamento: e ? publicar(e) : null });
  }
}

// Limite das rotas de tentativa via express-rate-limit 8.7.6 (já instalado em backend/package.json;
// mesmo padrão de HOPE-RATE-LIMIT-STANDARD-249) sobre o store deslizante em memória (sem Redis/dependência
// nova): por pessoa, empresa e família, para que esgotar uma não trave as outras. Os POSTs que gravam ficam
// de fora: reenviar a mesma tentativa resolve mesmo com a consulta limitada. Recusado, nada é lido nem
// gravado, e o aparelho mantém a tentativa. HIPÓTESE a homologar antes do deploy: 60/min por consulta e
// 30/min no cancelamento. PARCIAL: em memória, por instância; zera no restart.
const JANELA_LIMITE_CAIXA_MS = 60_000;
const agoraCaixaMs = () => clock.agora().getTime();

function atorTentativaCaixa(auth) {
  const { principal_type: tipo, empresa_id: empresa, user_id: usuario, credential_id: credencial } = auth || {};
  const ator = tipo === 'user' ? usuario : tipo === 'integration' ? credencial : null;
  if (typeof empresa !== 'string' || !empresa || typeof ator !== 'string' || !ator) return null;
  return `${tipo}|${empresa}|${ator}`;
}
function exigirAtorTentativaCaixa(req, res, next) {
  if (atorTentativaCaixa(req.auth)) return next();
  return next(createAppError('UNAUTHENTICATED', 'Sessão inválida.', 401));
}
function chaveAtorTentativaCaixa(req) {
  return atorTentativaCaixa(req.auth);
}
function recusarExcessoTentativaCaixa(req, res, next) {
  return next(createAppError('API_RATE_LIMITED', 'Muitas requisições seguidas. Aguarde um instante e tente de novo.', 429));
}

const storeConsultaAjuste = criarStoreLimiteJanela({ max: 60, janelaMs: JANELA_LIMITE_CAIXA_MS, clock: agoraCaixaMs });
const storeConsultaFechamento = criarStoreLimiteJanela({ max: 60, janelaMs: JANELA_LIMITE_CAIXA_MS, clock: agoraCaixaMs });
const storeCancelamento = criarStoreLimiteJanela({ max: 30, janelaMs: JANELA_LIMITE_CAIXA_MS, clock: agoraCaixaMs });

const limiteConsultaAjuste = rateLimit({
  windowMs: JANELA_LIMITE_CAIXA_MS,
  limit: 60,
  keyGenerator: chaveAtorTentativaCaixa,
  store: storeConsultaAjuste,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  passOnStoreError: false,
  handler: recusarExcessoTentativaCaixa
});
const limiteConsultaFechamento = rateLimit({
  windowMs: JANELA_LIMITE_CAIXA_MS,
  limit: 60,
  keyGenerator: chaveAtorTentativaCaixa,
  store: storeConsultaFechamento,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  passOnStoreError: false,
  handler: recusarExcessoTentativaCaixa
});
const limiteCancelamento = rateLimit({
  windowMs: JANELA_LIMITE_CAIXA_MS,
  limit: 30,
  keyGenerator: chaveAtorTentativaCaixa,
  store: storeCancelamento,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  passOnStoreError: false,
  handler: recusarExcessoTentativaCaixa
});
function limparLimitesCaixa() { for (const s of [storeConsultaAjuste, storeConsultaFechamento, storeCancelamento]) s.resetAll(); }

// Só leitura: diz se a tentativa da própria pessoa foi gravada. "Não gravado" vale para o instante da consulta.
async function consultarTentativa(req, res, tabela, publicar) {
  const key = chave(req.query.idempotencyKey);
  const repo = new SupabaseRepository(req.auth.empresa_id);
  const [e] = await repo.list(tabela, { empresa_id: repo.empresaId, idempotency_key: key, actor_id: req.auth.actor_id });
  res.set('Cache-Control', 'no-store').json({ ok: true, data: { gravado: Boolean(e), lancamento: e ? publicar(e) : null, hoje: hoje() } });
}

router.get('/caixa/ajustes/tentativa', exigirAtorTentativaCaixa, limiteConsultaAjuste, authorize('caixa:movimentar'), async (req, res, next) => {
  try { await consultarTentativa(req, res, 'caixa_ajustes', ajustePublico); } catch (err) { next(err); }
});

router.post('/caixa/ajustes', authorize('caixa:movimentar'), async (req, res, next) => {
  try {
    const b = corpo(req, ['tipo', 'valorCentavos', 'motivo', 'data', 'idempotencyKey']);
    const key = chave(b.idempotencyKey);
    if (!['sangria', 'suprimento'].includes(b.tipo)) throw invalido('tipo', 'tipo deve ser sangria ou suprimento.');
    const valor = centavos(b.valorCentavos, 'valorCentavos');
    const motivo = texto(b.motivo, 'motivo', { min: 3, max: 300 });
    // Dia em que a pessoa pediu o lançamento. O ajuste continua sendo só do dia corrente: se o dia virou
    // antes de gravar, recusa em vez de lançar no dia errado. Sem o campo (PWA antiga), vale hoje.
    const data = b.data === undefined ? null : dataValida(b.data);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const { linha, repetido } = await repetirOuGravar({
      req, repo, tabela: 'caixa_ajustes', key, publicar: ajustePublico,
      igual: e => e.tipo === b.tipo && e.valor_centavos === valor && e.motivo === motivo && (data === null || String(e.data) === data),
      montar: () => {
        const dia = hoje();
        if (data !== null && data !== dia) throw createAppError('CAIXA_DIA_DIFERENTE', `O dia do caixa agora é ${dia.split('-').reverse().join('/')}. Nada foi lançado.`, 409, semGravar({ hoje: dia }));
        return { data: dia, tipo: b.tipo, valor_centavos: valor, motivo };
      }
    });
    res.status(repetido ? 200 : 201).json({ ok: true, data: { ...ajustePublico(linha), idempotente: repetido } });
  } catch (err) { next(err); }
});

const fechamentoPublico = f => ({ id: f.id, data: String(f.data), fundoTrocoCentavos: f.fundo_troco_centavos, esperadoDinheiroCentavos: f.esperado_dinheiro_centavos, contadoDinheiroCentavos: f.contado_dinheiro_centavos, diferencaCentavos: f.diferenca_centavos, totalBrutoCentavos: f.total_bruto_centavos, quantidadeComandas: f.quantidade_comandas, observacao: f.observacao || null, fechadoEm: f.created_at || null });

// Contagem cega (D-099): quem não tem a gestão do caixa (painel:financeiro) recebe do fechamento só o
// resultado da conferência (esperado, contado e diferença), sem o total bruto do dia.
const fechamentoCego = f => { const { totalBrutoCentavos, ...resto } = fechamentoPublico(f); return resto; };

// Justificativa obrigatória com diferença (D-099), gravada em caixa_fechamentos.observacao (500 caracteres
// pela migration 010). Quem fecha às cegas só fica sabendo que há diferença, sem o valor; para que a recusa
// não sirva de teste para achar o esperado, depois de MAX_RECUSAS_CEGAS recusas no mesmo dia a justificativa
// passa a ser exigida sempre, com ou sem diferença. PARCIAL: a contagem fica em memória (zera no restart e
// não é compartilhada entre instâncias), como o rate limit do login.
const JUSTIFICATIVA_MIN = 5;
const MAX_RECUSAS_CEGAS = 3;
const recusasCegas = new Map();
function resetRecusasCegas() { recusasCegas.clear(); }
const exigirJustificativa = () => createAppError('JUSTIFICATIVA_OBRIGATORIA', `Há diferença entre o dinheiro contado e o esperado. Escreva a justificativa (de ${JUSTIFICATIVA_MIN} a 500 caracteres) para fechar o caixa.`, 422, semGravar({ field: 'observacao' }));

const saidaFechamento = req => (pode(req.auth, 'painel:financeiro') ? fechamentoPublico : fechamentoCego);

router.get('/caixa/fechamentos/tentativa', exigirAtorTentativaCaixa, limiteConsultaFechamento, authorize('caixa:fechar'), async (req, res, next) => {
  try { await consultarTentativa(req, res, 'caixa_fechamentos', saidaFechamento(req)); } catch (err) { next(err); }
});

// O mesmo pedido vale para fechar e para cancelar a tentativa: validação e normalização num lugar só.
function pedidoDeFechamento(req, { exigirData = false } = {}) {
  const b = corpo(req, ['data', 'contadoDinheiroCentavos', 'fundoTrocoCentavos', 'observacao', 'idempotencyKey']);
  const key = chave(b.idempotencyKey);
  const data = b.data === undefined && !exigirData ? hoje() : dataValida(b.data);
  if (data > hoje()) throw createAppError('INVALID_DATE', 'Não é possível fechar um dia futuro.', 422, { field: 'data' });
  const contado = centavos(b.contadoDinheiroCentavos, 'contadoDinheiroCentavos', { min: 0 });
  const fundo = b.fundoTrocoCentavos === undefined ? 0 : centavos(b.fundoTrocoCentavos, 'fundoTrocoCentavos', { min: 0 });
  return { key, data, contado, fundo, observacao: texto(b.observacao, 'observacao', { max: 500 }) };
}
const mesmoFechamento = (e, p) => String(e.data) === p.data && e.contado_dinheiro_centavos === p.contado && e.fundo_troco_centavos === p.fundo && (e.observacao || null) === (p.observacao || null);

const cancelarNoBanco = (repo, req, p) => repo.cancelarFechamentoCaixa({ actorId: req.auth.actor_id, chave: p.key, data: p.data, contado: p.contado, fundo: p.fundo, observacao: p.observacao });
// Só depois de o banco recusar a chave por já estar cancelada: o desfecho é imutável, e repetir o cancelamento
// não muda nada, apenas confere pessoa e pedido.
async function canceladaPelaPessoa(repo, req, p) {
  try { return (await cancelarNoBanco(repo, req, p)) === 'CANCELADA'; }
  catch (err) { if (err.code === 'CAIXA_TENTATIVA_DIVERGENTE') return false; throw err; }
}

// Pede ao banco o desfecho único da tentativa: EFETIVADA (já gravada; nada muda) ou CANCELADA (nenhum envio com
// esta chave grava mais). Qualquer outra resposta é erro, e a tentativa continua pendente no aparelho. O pedido
// volta na resposta para a tela conferir que o desfecho é dela. Sem esperado nem diferença (D-099).
router.post('/caixa/fechamentos/tentativa/cancelar', exigirAtorTentativaCaixa, limiteCancelamento, authorize('caixa:fechar'), async (req, res, next) => {
  try {
    const p = pedidoDeFechamento(req, { exigirData: true });
    const { empresa_id: empresaId, actor_id: atorId } = req.auth;
    const repo = new SupabaseRepository(empresaId);
    const estado = await cancelarNoBanco(repo, req, p);
    let lancamento = null;
    if (estado === 'EFETIVADA') {
      const [e] = await repo.list('caixa_fechamentos', { empresa_id: empresaId, idempotency_key: p.key, actor_id: atorId });
      if (e && mesmoFechamento(e, p)) lancamento = { id: e.id, data: String(e.data), contadoDinheiroCentavos: e.contado_dinheiro_centavos, fundoTrocoCentavos: e.fundo_troco_centavos, observacao: e.observacao || null };
    }
    if (estado !== 'CANCELADA' && !lancamento) throw createAppError('CAIXA_DESFECHO_NAO_CONFIRMADO', 'O servidor não confirmou o resultado desta tentativa. Tente de novo.', 503);
    const pedido = { empresaId, atorId, idempotencyKey: p.key, data: p.data, contadoDinheiroCentavos: p.contado, fundoTrocoCentavos: p.fundo, observacao: p.observacao || null };
    res.set('Cache-Control', 'no-store').json({ ok: true, data: { estado, pedido, lancamento } });
  } catch (err) { next(err); }
});

router.post('/caixa/fechamentos', authorize('caixa:fechar'), async (req, res, next) => {
  try {
    const pedido = pedidoDeFechamento(req);
    const { key, data, contado, fundo, observacao } = pedido;
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const cego = !pode(req.auth, 'painel:financeiro');
    const saida = saidaFechamento(req);
    const { linha, repetido } = await repetirOuGravar({
      req, repo, tabela: 'caixa_fechamentos', key, publicar: saida,
      igual: e => mesmoFechamento(e, pedido), ehDaPessoa: () => canceladaPelaPessoa(repo, req, pedido),
      montar: async () => {
        // O esperado é calculado AQUI, na hora: o cliente só informa o contado e o fundo.
        const r = await resumoDoDia(repo, data, { fundoTrocoCentavos: fundo, contadoDinheiroCentavos: contado, recebimentos: await recebimentosCarteiraDoPeriodo(req, data, data) });
        const chaveRecusa = `${repo.empresaId}|${req.auth.actor_id}|${data}`;
        const semJustificativa = !observacao || observacao.length < JUSTIFICATIVA_MIN;
        if (semJustificativa && cego && (recusasCegas.get(chaveRecusa) || 0) >= MAX_RECUSAS_CEGAS) throw exigirJustificativa();
        if (semJustificativa && r.dinheiro.diferencaCentavos !== 0) {
          if (cego) {
            if (recusasCegas.size > 10000) recusasCegas.clear();
            recusasCegas.set(chaveRecusa, (recusasCegas.get(chaveRecusa) || 0) + 1);
          }
          throw exigirJustificativa();
        }
        return {
          data, fundo_troco_centavos: fundo, esperado_dinheiro_centavos: r.dinheiro.esperadoCentavos, contado_dinheiro_centavos: contado, diferenca_centavos: r.dinheiro.diferencaCentavos,
          total_bruto_centavos: r.totalBrutoCentavos, quantidade_comandas: r.quantidadeComandas, observacao,
          snapshot: { porForma: r.porForma, estornos: r.estornos, ajustes: r.ajustes, saldoDoDiaCentavos: r.saldoDoDiaCentavos, ledgerConsistente: r.ledger.consistente }
        };
      }
    });
    res.status(repetido ? 200 : 201).json({ ok: true, data: { ...saida(linha), idempotente: repetido } });
  } catch (err) { next(err); }
});

// ---------- Onda 05: Ecossistema Financeiro (M11 / M14 / M15 / M16) ----------
function getOnda05(req) {
  const svc = req.app && req.app.locals && req.app.locals.onda05;
  if (!svc) throw createAppError('ONDA05_UNAVAILABLE', 'Serviço de contas financeiras indisponível.', 503);
  return svc;
}

function resolverEscopoUnidade(req) {
  const empresaId = req.auth && req.auth.empresa_id;
  const permitidas = Array.isArray(req.auth && req.auth.unit_ids) ? req.auth.unit_ids : [];
  const unidadeId = (req.auth && req.auth.unit_id) || (permitidas.length === 1 ? permitidas[0] : null);
  if (!empresaId || !unidadeId || !permitidas.includes(unidadeId)) {
    throw createAppError('UNIT_REQUIRED', 'Selecione uma unidade autorizada.', 403);
  }
  return { empresa_id: empresaId, unidade_id: unidadeId };
}

function queryPermitida(req, permitidos) {
  const q = req.query && typeof req.query === 'object' ? req.query : {};
  for (const k of Object.keys(q)) {
    if (CAMPOS_PROIBIDOS.includes(k)) throw createAppError('FORBIDDEN_FIELD', `Campo não permitido: ${k}.`, 422, { field: k });
    if (!permitidos.includes(k)) throw invalido(k, `Parâmetro desconhecido: ${k}.`);
  }
  return q;
}

function validarGorjetas(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 20) {
    throw invalido('gorjetas', 'gorjetas deve ser uma lista com até 20 lançamentos.');
  }
  return raw.map((g, idx) => {
    if (!g || typeof g !== 'object' || Array.isArray(g)) throw invalido(`gorjetas[${idx}]`, 'Gorjeta inválida.');
    for (const k of Object.keys(g)) {
      if (CAMPOS_PROIBIDOS.includes(k)) throw createAppError('FORBIDDEN_FIELD', `Campo não permitido: ${k}.`, 422, { field: k });
      if (!['profissionalId', 'valorCentavos'].includes(k)) throw invalido(k, `Campo desconhecido em gorjetas: ${k}.`);
    }
    return {
      profissionalId: validateUUID(g.profissionalId, `gorjetas[${idx}].profissionalId`),
      valorCentavos: centavos(g.valorCentavos, `gorjetas[${idx}].valorCentavos`, { min: 1 })
    };
  });
}

router.get('/contas/cliente/:clienteId', authorize('comanda:fechar'), async (req, res, next) => {
  try {
    queryPermitida(req, []);
    const scope = resolverEscopoUnidade(req);
    const clienteId = validateUUID(req.params.clienteId, 'clienteId');
    const data = await getOnda05(req).clientAccount.getAccountSummary(scope, clienteId, { comVersaoDoLimite: true });
    res.set('Cache-Control', 'no-store').json({ ok: true, data: { ...data, troco_max_cents: String(TROCO_MAX_CENTAVOS) } });
  } catch (err) { next(err); }
});

// ---------- D-131 (044): ajuste compensatório e recebimentos de carteira ----------
const BALDES = { livre: 'free_credit_non_expiring', cashback: 'cashback_expiring' };
function semAlcanceProprio(req) {
  // Profissional (alcance "próprio" de comanda:fechar) não recebe dinheiro de cliente nem ajusta carteira.
  if (req.authz && req.authz.own) throw createAppError('INSUFFICIENT_ROLE', 'Sem permissão para esta ação.', 403);
  if (!req.auth || !req.auth.actor_id) throw createAppError('ACTOR_REQUIRED', 'Operação manual exige usuário autenticado.', 403);
}
function publicoReceb(r) {
  return { id: r.id, data: String(r.data).slice(0, 10), operacao: r.operation_type, formaCode: r.forma_code,
    valorCentavos: String(r.amount_cents), fiadoQuitadoCentavos: String(r.debt_settled_cents), creditoCentavos: String(r.credit_added_cents) };
}

// Ajuste compensatório auditado: só a gestão (comissoes:pagar). Não movimenta o caixa.
router.post('/contas/cliente/:clienteId/ajustes', authorize('comissoes:pagar'), async (req, res, next) => {
  try {
    semAlcanceProprio(req);
    const scope = resolverEscopoUnidade(req);
    const clienteId = validateUUID(req.params.clienteId, 'clienteId');
    const b = corpo(req, ['valorCentavos', 'bucket', 'validade', 'loteId', 'motivo', 'idempotencyKey']);
    if (!Number.isInteger(b.valorCentavos) || b.valorCentavos === 0 || Math.abs(b.valorCentavos) > VALOR_MAX_CENTAVOS) {
      throw invalido('valorCentavos', `valorCentavos deve ser inteiro diferente de zero, até ${VALOR_MAX_CENTAVOS} em módulo.`);
    }
    if (!Object.hasOwn(BALDES, b.bucket)) throw invalido('bucket', 'bucket deve ser livre ou cashback.');
    const loteId = b.loteId === undefined || b.loteId === null ? null : validateUUID(b.loteId, 'loteId');
    const svc = getOnda05(req).clientAccount;
    const out = await svc.manualAdjust(scope, {
      cliente_id: clienteId, amount_cents: b.valorCentavos, bucket_type: BALDES[b.bucket],
      expires_at: b.validade === undefined ? null : b.validade, reference_ledger_id: loteId,
      reason: b.motivo, idempotency_key: chave(b.idempotencyKey), actor_id: req.auth.actor_id
    });
    const conta = await svc.getAccountSummary(scope, clienteId, { comVersaoDoLimite: true });
    res.set('Cache-Control', 'no-store').status(out.idempotent ? 200 : 201)
      .json({ ok: true, data: { idempotente: out.idempotent, valorCentavos: out.amount_cents, lancamentos: out.entries.length, conta } });
  } catch (err) { next(err); }
});

// Limite de fiado do cliente (D-151): só a gestão (comissoes:pagar). Não mexe em dívida nem no caixa.
// Contagem por pessoa e por processo, antes da autorização: segura laço de tela ou de script.
const rateLimitLimiteFiado = rateLimit({
  windowMs: 60000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false,
  keyGenerator: req => `${req.auth?.empresa_id || '-'}|${req.auth?.actor_id || '-'}`,
  handler: (req, res, next) => next(createAppError('API_RATE_LIMITED', 'Muitas mudanças de limite em sequência. Espere um minuto e tente de novo.', 429))
});
router.post('/contas/cliente/:clienteId/limite-fiado', rateLimitLimiteFiado, authorize('comissoes:pagar'), async (req, res, next) => {
  try {
    semAlcanceProprio(req);
    const scope = resolverEscopoUnidade(req);
    const clienteId = validateUUID(req.params.clienteId, 'clienteId');
    const b = corpo(req, ['limiteCentavos', 'versaoLimite']);
    if (!Number.isSafeInteger(b.versaoLimite) || b.versaoLimite < 0) throw invalido('versaoLimite', 'versaoLimite deve ser inteiro a partir de 0.');
    const svc = getOnda05(req).clientAccount;
    const out = await svc.setCreditLimit(scope, {
      cliente_id: clienteId, limit_cents: centavos(b.limiteCentavos, 'limiteCentavos', { min: 0 }),
      versao: b.versaoLimite, actor_id: req.auth.actor_id
    });
    const conta = await svc.getAccountSummary(scope, clienteId, { comVersaoDoLimite: true });
    res.set('Cache-Control', 'no-store').json({ ok: true, data: { mudou: out.changed, conta } });
  } catch (err) { next(err); }
});

// Crédito avulso e quitação de fiado: recepção e gestão (comanda:fechar, alcance total). Entram no caixa do dia.
function rotaRecebimento(operacao) {
  return async (req, res, next) => {
    try {
      semAlcanceProprio(req);
      const scope = resolverEscopoUnidade(req);
      const clienteId = validateUUID(req.params.clienteId, 'clienteId');
      const b = corpo(req, ['valorCentavos', 'formaCode', 'motivo', 'idempotencyKey']);
      const valor = centavos(b.valorCentavos, 'valorCentavos');
      if (typeof b.formaCode !== 'string' || !/^[a-z0-9_-]{1,40}$/i.test(b.formaCode)) throw invalido('formaCode', 'formaCode é obrigatória.');
      const svc = getOnda05(req).clientAccount;
      const out = await svc.receiveCash(scope, {
        cliente_id: clienteId, operation_type: operacao, amount_cents: valor, forma_code: b.formaCode, data: hoje(),
        reason: b.motivo, idempotency_key: chave(b.idempotencyKey), actor_id: req.auth.actor_id
      });
      const conta = await svc.getAccountSummary(scope, clienteId, { comVersaoDoLimite: true });
      res.set('Cache-Control', 'no-store').status(out.idempotent ? 200 : 201)
        .json({ ok: true, data: { idempotente: out.idempotent, recebimento: publicoReceb(out.receipt), conta } });
    } catch (err) { next(err); }
  };
}
router.post('/contas/cliente/:clienteId/creditos', authorize('comanda:fechar'), rotaRecebimento('credit_deposit'));
router.post('/contas/cliente/:clienteId/quitar-fiado', authorize('comanda:fechar'), rotaRecebimento('debt_settlement'));

router.post('/contas/cliente/:clienteId/simular-resgate', authorize('comanda:fechar'), async (req, res, next) => {
  try {
    const scope = resolverEscopoUnidade(req);
    const clienteId = validateUUID(req.params.clienteId, 'clienteId');
    const b = corpo(req, ['valorCentavos', 'totalComandaCentavos']);
    const valor = centavos(b.valorCentavos, 'valorCentavos', { min: 0 });
    const orderTotal = b.totalComandaCentavos === undefined || b.totalComandaCentavos === null
      ? null
      : centavos(b.totalComandaCentavos, 'totalComandaCentavos', { min: 0 });
    const data = await getOnda05(req).clientAccount.simulateRedemption(scope, {
      cliente_id: clienteId,
      amount_cents: valor,
      order_total_cents: orderTotal
    });
    res.set('Cache-Control', 'no-store').json({ ok: true, data });
  } catch (err) { next(err); }
});

router.post('/contas/checkout/ecossistema', authorize('comanda:fechar'), async (req, res, next) => {
  try {
    const scope = resolverEscopoUnidade(req);
    const onda05 = getOnda05(req);
    const b = corpo(req, [
      'comandoId', 'clienteId', 'resgateCarteiraCentavos', 'valorRecebidoCentavos',
      'gorjetas', 'cashbackOffPeak', 'idempotencyKey'
    ]);
    const comandoId = validateUUID(b.comandoId, 'comandoId');
    const key = chave(b.idempotencyKey);
    const clienteId = b.clienteId === undefined || b.clienteId === null || b.clienteId === ''
      ? null
      : validateUUID(b.clienteId, 'clienteId');
    const resgate = b.resgateCarteiraCentavos === undefined || b.resgateCarteiraCentavos === null
      ? 0
      : centavos(b.resgateCarteiraCentavos, 'resgateCarteiraCentavos', { min: 0 });
    const recebido = b.valorRecebidoCentavos === undefined || b.valorRecebidoCentavos === null
      ? null
      : centavos(b.valorRecebidoCentavos, 'valorRecebidoCentavos', { min: 0 });
    if (b.cashbackOffPeak !== undefined && typeof b.cashbackOffPeak !== 'boolean') {
      throw invalido('cashbackOffPeak', 'cashbackOffPeak deve ser booleano.');
    }
    const cashbackEnabled = b.cashbackOffPeak !== false;
    const gorjetas = validarGorjetas(b.gorjetas);

    const data = await onda05.store.transaction(async (tx) => {
      const order = await onda05Repo.getOrder(tx, scope.empresa_id, comandoId, scope.unidade_id);
      if (!order) throw createAppError('ORDER_NOT_FOUND', 'Comanda não encontrada.', 404);
      if (!['fechado', 'paid'].includes(order.status)) {
        throw createAppError('ORDER_NOT_PAID', 'Comanda precisa estar fechada/paga.', 422, { status: order.status });
      }
      const items = await onda05Repo.listOrderItems(tx, scope.empresa_id, comandoId);

      if (req.authz && req.authz.own) {
        const servicos = items.filter(it => it.tipo === 'servico');
        if (!servicos.length) throw createAppError('NOT_OWN_RESOURCE', 'Comanda sem atendimento do próprio profissional.', 403);
        for (const it of items) {
          if (it.tipo === 'servico' || it.profissional_id) assertOwn(req, it.profissional_id);
        }
        for (const g of gorjetas) assertOwn(req, g.profissionalId);
      }

      if (order.cliente_id && clienteId && order.cliente_id !== clienteId) {
        throw createAppError('ORDER_CLIENT_MISMATCH', 'Comanda pertence a outro cliente.', 422);
      }
      const effectiveClientId = order.cliente_id || clienteId || null;
      const orderTotal = BigInt(order.total_recebido_centavos ?? 0);

      // D-146: crédito, fiado e troco só saem dentro do fechamento, na mesma transação da comanda. Aqui ela já
      // está gravada com o valor total.
      if (resgate > 0 || (recebido !== null && BigInt(recebido) !== orderTotal)) {
        throw createAppError('CARTEIRA_NO_FECHAMENTO', 'A comanda já foi fechada com o valor total. Crédito, fiado e troco agora são lançados junto com o fechamento: atualize o app e, se precisar corrigir, estorne e refaça a comanda.', 409);
      }

      let tipsRes = null;
      // Hotfix H: o fechamento já lançou a gorjeta paga (chave close-tip:). A mesma divisão é só repetição;
      // outra divisão é recusada em vez de ignorada (D-146).
      const tipsDoFechamento = gorjetas.length > 0
        ? (await onda05Repo.listOrderTips(tx, scope, { order_id: comandoId })).filter(t => String(t.idempotency_key).startsWith('close-tip:'))
        : [];
      if (tipsDoFechamento.length) {
        const porProfissional = (lista, id, valor) => JSON.stringify(Object.entries(lista.reduce((o, g) => ({ ...o, [g[id]]: (o[g[id]] || 0) + Number(g[valor]) }), {})).sort());
        if (porProfissional(gorjetas, 'profissionalId', 'valorCentavos') !== porProfissional(tipsDoFechamento, 'professional_id', 'amount_cents')) {
          throw createAppError('GORJETA_JA_DIVIDIDA', 'A gorjeta desta comanda já foi lançada no fechamento, com outra divisão. Nada mudou.', 409);
        }
        tipsRes = { order_id: comandoId, tips: tipsDoFechamento, salon_revenue_cents: '0', tax_classification: 'tip_exempt', jaLancadas: true };
      } else if (gorjetas.length > 0) {
        // D-146: a gorjeta lançada é a que entrou no pagamento da comanda.
        const pedida = gorjetas.reduce((soma, g) => soma + BigInt(g.valorCentavos), 0n);
        if (pedida > BigInt(order.gorjeta_bruta_centavos ?? 0)) {
          throw createAppError('GORJETA_NAO_PAGA', 'Esta gorjeta não entrou no pagamento da comanda, por isso não foi lançada para o profissional.', 409);
        }
        tipsRes = await onda05.professionalAccount.recordOrderTips(scope, {
          order_id: comandoId,
          tips: gorjetas.map((g, i) => ({
            professional_id: g.profissionalId,
            amount_cents: g.valorCentavos,
            idempotency_key: `eco-tip:${key}:${i}:${g.profissionalId}`
          }))
        }, { tx });
      }

      let cashbackRes = null;
      // Sob a trava do estorno: comanda já estornada não gera cashback atrasado.
      await onda05Repo.lockEstorno(tx, scope.empresa_id, comandoId);
      const estornada = await onda05Repo.comandaTemEstorno(tx, scope.empresa_id, comandoId);
      if (effectiveClientId && cashbackEnabled && items.length > 0 && !estornada) {
        const cashbackItems = items.map(it => ({
          fullPriceCents: it.valor_liquido_centavos ?? it.valor_bruto_centavos ?? it.total_venda_centavos ?? 0,
          commissionCents: it.comissao_centavos ?? 0,
          gatewayFeeCents: it.taxa_item_centavos ?? 0,
          supplyCostCents: it.total_custo_centavos ?? 0,
          itemScope: it.tipo === 'produto' ? 'retail_product_vip' : 'off_peak_service'
        }));
        cashbackRes = await onda05.cashbackYield.creditCashbackForPaidOrder(scope, {
          order_id: comandoId,
          cliente_id: effectiveClientId,
          items: cashbackItems,
          idempotency_key: `eco-cb:${key}`
        }, { tx });
      }

      // Mesma função e mesmas chaves do fechamento (eco-comm:<comanda>:<item>): replay é idempotente.
      const comissoesCredited = await lancarComissoes(onda05.professionalAccount, scope, comandoId, items, tx);

      return {
        comandoId,
        unidadeId: scope.unidade_id,
        orderTotalCents: orderTotal.toString(),
        gorjetas: tipsRes,
        cashback: cashbackRes,
        comissoesCredited
      };
    });

    res.set('Cache-Control', 'no-store').status(201).json({ ok: true, data });
  } catch (err) { next(err); }
});

router.get('/contas/colaborador/:profissionalId', authorize('ganhos:ver'), async (req, res, next) => {
  try {
    const q = queryPermitida(req, ['inicio', 'fim']);
    const scope = resolverEscopoUnidade(req);
    const targetId = req.params.profissionalId === 'eu'
      ? (req.authz.profissionalId || req.auth.profissional_id || '')
      : validateUUID(req.params.profissionalId, 'profissionalId');
    if (!targetId) throw createAppError('PROFESSIONAL_REQUIRED', 'Usuário sem vínculo profissional.', 403);
    assertOwn(req, targetId);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    await profissionalDaEmpresa(repo, targetId);
    const inicio = q.inicio ? dataValida(q.inicio, 'inicio') : null;
    const fim = q.fim ? dataValida(q.fim, 'fim') : null;
    const data = await getOnda05(req).professionalAccount.getAccountSummary(scope, targetId, {
      period_start: inicio,
      period_end: fim
    });
    res.set('Cache-Control', 'no-store').json({ ok: true, data: { ...data, pagamentos_liberados: pagamentosEquipeLiberados() } });
  } catch (err) { next(err); }
});

// Consolidado da equipe na unidade em uso (Onda 07A, PR 4a): somente leitura, uma consulta, sem trava.
// Gestão (comissoes:pagar); o profissional comum recebe 403 do authorize.
router.get('/contas/equipe', authorize('comissoes:pagar'), async (req, res, next) => {
  try {
    queryPermitida(req, []);
    const scope = resolverEscopoUnidade(req);
    const data = await getOnda05(req).professionalAccount.getTeamSummary(scope);
    res.set('Cache-Control', 'no-store').json({ ok: true, data });
  } catch (err) { next(err); }
});

router.post('/contas/colaborador/:profissionalId/vales', authorize('comissoes:pagar'), async (req, res, next) => {
  try {
    const scope = resolverEscopoUnidade(req);
    const targetId = validateUUID(req.params.profissionalId, 'profissionalId');
    const b = corpo(req, ['valorCentavos', 'parcelas', 'idempotencyKey']);
    const valor = centavos(b.valorCentavos, 'valorCentavos', { min: 1 });
    const parcelas = b.parcelas === undefined || b.parcelas === null ? 1 : Number(b.parcelas);
    if (!Number.isInteger(parcelas) || parcelas < 1 || parcelas > 60) {
      throw invalido('parcelas', 'parcelas deve ser inteiro entre 1 e 60.');
    }
    const key = chave(b.idempotencyKey);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    await profissionalDaEmpresa(repo, targetId);
    assertNaoProprioDinheiro(req, [targetId]);
    const out = await getOnda05(req).professionalAccount.requestAdvance(scope, {
      professional_id: targetId,
      total_amount_cents: valor,
      installments_total: parcelas,
      idempotency_key: key
    });
    res.set('Cache-Control', 'no-store').status(out.idempotent ? 200 : 201).json({ ok: true, data: out });
  } catch (err) { next(err); }
});

router.post('/contas/colaborador/:profissionalId/fechamentos', authorize('comissoes:pagar'), async (req, res, next) => {
  try {
    const scope = resolverEscopoUnidade(req);
    const targetId = validateUUID(req.params.profissionalId, 'profissionalId');
    const b = corpo(req, ['periodoInicio', 'periodoFim', 'nfseReferencia', 'diasProRata', 'totalDiasPeriodo', 'idempotencyKey']);
    const periodoInicio = dataValida(b.periodoInicio, 'periodoInicio');
    const periodoFim = dataValida(b.periodoFim, 'periodoFim');
    const nfse = texto(b.nfseReferencia, 'nfseReferencia', { max: 120 });
    const diasProRata = b.diasProRata === undefined || b.diasProRata === null ? null : Number(b.diasProRata);
    const totalDiasPeriodo = b.totalDiasPeriodo === undefined || b.totalDiasPeriodo === null ? null : Number(b.totalDiasPeriodo);
    if (diasProRata !== null && (!Number.isInteger(diasProRata) || diasProRata < 0 || diasProRata > 366)) {
      throw invalido('diasProRata', 'diasProRata inválido.');
    }
    if (totalDiasPeriodo !== null && (!Number.isInteger(totalDiasPeriodo) || totalDiasPeriodo < 1 || totalDiasPeriodo > 366)) {
      throw invalido('totalDiasPeriodo', 'totalDiasPeriodo inválido.');
    }
    const key = chave(b.idempotencyKey);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    await profissionalDaEmpresa(repo, targetId);
    assertNaoProprioDinheiro(req, [targetId]);
    exigirPagamentosLiberados();
    const out = await getOnda05(req).professionalAccount.generateSettlementBatch(scope, {
      professional_id: targetId,
      period_start: periodoInicio,
      period_end: periodoFim,
      nfse_reference: nfse,
      pro_rata_days: diasProRata,
      period_total_days: totalDiasPeriodo,
      idempotency_key: key
    });
    res.set('Cache-Control', 'no-store').status(out.idempotent ? 200 : 201).json({ ok: true, data: out });
  } catch (err) { next(err); }
});

// ---------- 045 (D-140): pagar a equipe, estornar pagamento e NFSe do lote pago (PR 3) ----------
// Rotas finas: validam forma, escopo e ator; a regra mora em ProfessionalAccountService. Preparar a rota não
// libera o uso real: a ativação depende do corte D-137 e da paridade dos PRs 4–6 (SPEC §4.3).
// A conferência pré-virada permite consultar o plano. Fechar, pagar e estornar exigem liberação.
function exigirPagamentosLiberados() {
  if (!pagamentosEquipeLiberados()) {
    throw createAppError('PAGAMENTOS_NAO_LIBERADOS', 'Pagamentos da equipe ainda não liberados nesta instalação. O proprietário libera na virada.', 409);
  }
}

function corpoPagamento(req) {
  const b = corpo(req, ['periodoInicio', 'periodoFim', 'valorRevisadoCentavos', 'idempotencyKey', 'lotesRevisados']);
  if (!Array.isArray(b.lotesRevisados) || !b.lotesRevisados.length) {
    throw invalido('lotesRevisados', 'Informe os lotes revisados antes de confirmar o pagamento.');
  }
  const expectedBatches = b.lotesRevisados.map((lote, index) => {
    const campo = `lotesRevisados[${index}]`;
    if (!lote || typeof lote !== 'object' || Array.isArray(lote) ||
        Object.keys(lote).some(chave => !['loteId', 'profissionalId', 'valorCentavos'].includes(chave))) {
      throw invalido(campo, 'Informe loteId, profissionalId e valorCentavos.');
    }
    return {
      batch_id: validateUUID(lote.loteId, `${campo}.loteId`),
      professional_id: validateUUID(lote.profissionalId, `${campo}.profissionalId`),
      amount_cents: centavos(lote.valorCentavos, `${campo}.valorCentavos`)
    };
  });
  return {
    period_start: dataValida(b.periodoInicio, 'periodoInicio'),
    period_end: dataValida(b.periodoFim, 'periodoFim'),
    expected_total_cents: centavos(b.valorRevisadoCentavos, 'valorRevisadoCentavos', { min: 1 }),
    expected_batches: expectedBatches,
    idempotency_key: chave(b.idempotencyKey),
    actor_user_id: req.auth.actor_id,
    guard: ids => assertNaoProprioDinheiro(req, ids)
  };
}

router.post('/contas/equipe/:profissionalId/pagamentos', authorize('comissoes:pagar'), async (req, res, next) => {
  try {
    const scope = resolverEscopoUnidade(req);
    const targetId = validateUUID(req.params.profissionalId, 'profissionalId');
    const input = corpoPagamento(req);
    await profissionalDaEmpresa(new SupabaseRepository(req.auth.empresa_id), targetId);
    assertNaoProprioDinheiro(req, [targetId]);
    exigirPagamentosLiberados();
    const out = await getOnda05(req).professionalAccount.payBatches(scope, { ...input, professional_id: targetId });
    res.set('Cache-Control', 'no-store').status(out.idempotent ? 200 : 201).json({ ok: true, data: out });
  } catch (err) { next(err); }
});

router.post('/contas/equipe/pagamentos', authorize('comissoes:pagar'), async (req, res, next) => {
  try {
    const scope = resolverEscopoUnidade(req);
    const input = corpoPagamento(req);
    exigirPagamentosLiberados();
    const out = await getOnda05(req).professionalAccount.payBatches(scope, input);
    res.set('Cache-Control', 'no-store').status(out.idempotent ? 200 : 201).json({ ok: true, data: out });
  } catch (err) { next(err); }
});

// PR 6 ("Pagar a equipe"): plano do período e histórico de lotes pagos, somente leitura. Marca quem a sessão
// não pode pagar (próprio dinheiro) com a mesma regra da escrita; o lote fica bloqueado nesse caso.
router.get('/contas/equipe/lotes', authorize('comissoes:pagar'), async (req, res, next) => {
  try {
    const q = queryPermitida(req, ['inicio', 'fim']);
    const scope = resolverEscopoUnidade(req);
    const data = await getOnda05(req).professionalAccount.getPaymentPlan(scope, {
      period_start: dataValida(q.inicio, 'inicio'), period_end: dataValida(q.fim, 'fim')
    });
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const unidade = (await repo.list('unidades', { empresa_id: repo.empresaId })).find(u => u.id === scope.unidade_id);
    data.unidade_nome = unidade?.nome || null;
    data.liberado = pagamentosEquipeLiberados();
    for (const l of data.linhas) {
      try { assertNaoProprioDinheiro(req, [l.profissional_id]); l.proprio_bloqueado = false; } catch (_) { l.proprio_bloqueado = true; }
      if (l.proprio_bloqueado && l.situacao === 'PAGAVEL') data.lote.bloqueios.push({ profissional_id: l.profissional_id, code: 'OWN_MONEY_FORBIDDEN' });
    }
    res.set('Cache-Control', 'no-store').json({ ok: true, data });
  } catch (err) { next(err); }
});

router.post('/contas/equipe/lotes/:loteId/estorno', authorize('comissoes:pagar'), async (req, res, next) => {
  try {
    const scope = resolverEscopoUnidade(req);
    const loteId = validateUUID(req.params.loteId, 'loteId');
    const b = corpo(req, ['motivo', 'idempotencyKey']);
    const motivo = texto(b.motivo, 'motivo', { min: 1, max: 500 });
    const key = chave(b.idempotencyKey);
    exigirPagamentosLiberados();
    const out = await getOnda05(req).professionalAccount.reverseBatchPayment(scope, {
      batch_id: loteId, reason: motivo, idempotency_key: key, actor_user_id: req.auth.actor_id,
      guard: ids => assertNaoProprioDinheiro(req, ids)
    });
    res.set('Cache-Control', 'no-store').status(out.idempotent ? 200 : 201).json({ ok: true, data: out });
  } catch (err) { next(err); }
});

router.post('/contas/equipe/lotes/:loteId/nfse', authorize('comissoes:pagar'), async (req, res, next) => {
  try {
    const scope = resolverEscopoUnidade(req);
    const loteId = validateUUID(req.params.loteId, 'loteId');
    const b = corpo(req, ['nfseReferencia', 'idempotencyKey']);
    const nfse = texto(b.nfseReferencia, 'nfseReferencia', { min: 1, max: 120 });
    chave(b.idempotencyKey);
    const out = await getOnda05(req).professionalAccount.setBatchNfse(scope, { batch_id: loteId, nfse_reference: nfse });
    res.set('Cache-Control', 'no-store').status(200).json({ ok: true, data: out });
  } catch (err) { next(err); }
});

// ---------- PR 4: comissão de assinatura no ledger e saldo de abertura (zero migration) ----------
// Unidade atribuível = a única unidade ativa da empresa. Assinatura, cobrança e uso não guardam unidade;
// com mais de uma unidade ativa nada é inferido (SPEC §4.3): o ciclo e a sugestão ficam bloqueados.
async function unidadeAtribuivel(repo) {
  const ativas = (await repo.list('unidades', { empresa_id: repo.empresaId })).filter(u => u.ativo !== false);
  return ativas.length === 1 ? ativas[0].id : null;
}

router.post('/contas/equipe/assinaturas/sincronizar', authorize('comissoes:pagar'), async (req, res, next) => {
  try {
    const scope = resolverEscopoUnidade(req);
    chave(corpo(req, ['idempotencyKey']).idempotencyKey);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const { unidadesDeComissao } = require('../engines/AssinaturaComissaoEngine');
    const dados = await require('../services/AssinaturaDados').dadosDeAssinatura(repo);
    const comandoItens = await repo.list('comando_itens', { empresa_id: repo.empresaId });
    const unidades = unidadesDeComissao({ ...dados, comandoItens });
    const out = await getOnda05(req).professionalAccount.syncSubscriptionCommissions(scope, {
      unidades, unidade_atribuivel: await unidadeAtribuivel(repo),
      guard: ids => assertNaoProprioDinheiro(req, ids)
    });
    res.set('Cache-Control', 'no-store').status(out.lancados.length ? 201 : 200).json({ ok: true, data: out });
  } catch (err) { next(err); }
});

router.post('/contas/equipe/:profissionalId/saldo-abertura', authorize('comissoes:pagar'), async (req, res, next) => {
  try {
    const scope = resolverEscopoUnidade(req);
    const targetId = validateUUID(req.params.profissionalId, 'profissionalId');
    const b = corpo(req, ['valorCentavos', 'referenciaCorte', 'idempotencyKey']);
    if (!Number.isInteger(b.valorCentavos) || b.valorCentavos === 0 || Math.abs(b.valorCentavos) > VALOR_MAX_CENTAVOS) {
      throw invalido('valorCentavos', `valorCentavos deve ser inteiro diferente de zero, até ${VALOR_MAX_CENTAVOS} em módulo.`);
    }
    const key = chave(b.idempotencyKey);
    await profissionalDaEmpresa(new SupabaseRepository(req.auth.empresa_id), targetId);
    assertNaoProprioDinheiro(req, [targetId]);
    const out = await getOnda05(req).professionalAccount.postOpeningBalance(scope, {
      professional_id: targetId, amount_cents: b.valorCentavos, cut_reference: b.referenciaCorte,
      idempotency_key: key, actor_user_id: req.auth.actor_id
    });
    res.set('Cache-Control', 'no-store').status(out.idempotent ? 200 : 201).json({ ok: true, data: out });
  } catch (err) { next(err); }
});

// Quadro de conferência do corte (somente leitura, sem nomes): legado da empresa × ledger da unidade.
router.get('/contas/equipe/corte', authorize('comissoes:pagar'), async (req, res, next) => {
  try {
    queryPermitida(req, []);
    const scope = resolverEscopoUnidade(req);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const [dados, profissionais, atribuivel] = await Promise.all([
      dadosDoSaldo(repo), repo.list('profissionais', { empresa_id: repo.empresaId }), unidadeAtribuivel(repo)
    ]);
    const ledger = await getOnda05(req).professionalAccount.getLedgerCutSnapshot(scope);
    const linhas = profissionais.map(p => {
      const legado = BigInt(computeSaldoComissao({ ...dados, profissionalId: p.id }).saldoCentavos);
      const l = ledger.get(p.id) || { ledger_cents: 0n, abertura: false };
      const status = l.abertura ? 'ABERTURA_JA_LANCADA' : atribuivel !== scope.unidade_id ? 'UNIDADE_NAO_ATRIBUIDA' : 'CONFERIR';
      return {
        profissional_id: p.id, legado_centavos: legado.toString(), ledger_centavos: l.ledger_cents.toString(),
        opening_balance_sugerido_centavos: status === 'CONFERIR' ? (legado - l.ledger_cents).toString() : null, status
      };
    });
    res.set('Cache-Control', 'no-store').json({ ok: true, data: { unidade_id: scope.unidade_id, escopo_legado: 'empresa', linhas } });
  } catch (err) { next(err); }
});

module.exports = { resolverEscopoUnidade, financeiroOpsRouter: router, resumoDoDia, recebimentosCarteiraDoPeriodo, fechamentoPublico, dataValida, resetRecusasCegas, limparLimitesCaixa, MAX_RECUSAS_CEGAS };
