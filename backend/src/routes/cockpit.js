const { cachePainel } = require('../middleware/painelCache');
// Cockpit do gestor (D-064): indicadores, alertas com o porquê e a próxima ação, equipe e bases do
// simulador. Só leitura, calculado na hora a partir do que está gravado; nada é gravado aqui.
// Gestão (painel:financeiro): mostra receita, margem e valores de assinatura.
const express = require('express');
const { authorize, pode } = require('../auth/rbac');
const { carregarAlertasFinanceiros } = require('../services/alertasFinanceiros');
const { env } = require('../config/env');
const clock = require('../config/clock');
const { agoraNoFuso } = require('../engines/SlotEngine');
const { createAppError } = require('../errors');
const { dataValida } = require('./financeiroOps');
const { addDays, daysBetween } = require('../engines/insights/retention');
const { FIDELIDADE_JANELA_DIAS } = require('../engines/insights/piloto');
const { computeDesempenhoSalao } = require('../engines/insights/desempenhoSalao');
const { computeCockpit, recorrencia } = require('../engines/insights/cockpit');
const { computeComposicaoReceita } = require('../engines/insights/composicaoReceita');
const { mesesAnteriores } = require('../engines/insights/gamificacao');
const { computeRitmoDia } = require('../engines/insights/ritmoDia');
const { computeDinheiroMes } = require('../engines/insights/dinheiroMes');
const { computeSaudeFinanceira } = require('../engines/insights/saudeFinanceira');
const { CAMPOS_AGENDA_PRODUCAO, CAMPOS_COMANDA_PRODUCAO, CAMPOS_ITEM_PRODUCAO } = require('../engines/insights/eventosProducao');
const { carregarVinculosDeProducao } = require('../repositories/producaoPeriodo');
const { SupabaseRepository } = require('../repositories/SupabaseRepository');
const { anexarCarteira } = require('../repositories/carteiraDasComandas');
const { getIdentityStore } = require('../auth/identityStore');

const router = express.Router();

router.get(['/painel/metricas', '/cockpit/metricas', '/cockpit', '/cockpit/desempenho'], authorize('painel:financeiro'), cachePainel.leitura, async (req, res, next) => {
  if (req.path === '/cockpit' || req.path === '/cockpit/desempenho') {
    if (req.query.start_date === undefined && req.query.end_date === undefined) return next();
  }
  try {
    const { dataValida } = require('./financeiroOps');
    const { daysBetween } = require('../engines/insights/retention');
    const inicio = dataValida(req.query.start_date, 'start_date');
    const fim = dataValida(req.query.end_date, 'end_date');
    const hoje = agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data;
    if (inicio > fim || fim > hoje || daysBetween(inicio, fim) >= 366) {
      throw createAppError('INVALID_PERIOD', 'Escolha até 366 dias, em ordem, até hoje.', 422);
    }
    const { InsightsService } = require('../services/InsightsService');
    const data = await new InsightsService(req.auth.empresa_id).loadMetricasPeriodo(inicio, fim);
    res.json({ ok: true, data });
  } catch (err) { next(err); }
});

// Nome de quem gravou (app_users), para o alerta de diferença de caixa. Sem nome, fica o e-mail; sem
// conta, o alerta diz "alguém da equipe". Só ids que vieram de linhas da própria empresa.
async function nomesDosAutores(ids) {
  const store = getIdentityStore();
  const out = {};
  await require('../utils/mapLimit').mapLimit([...new Set(ids.filter(Boolean))].slice(0, 20), 4, async id => {
    const u = await store.getAppUser(id).catch(() => null);
    if (u) out[id] = u.nome || u.email || 'alguém da equipe';
  });
  return out;
}

// Mês do Painel (D-092): sem `mes` (ou com o mês atual), a conta é a de sempre, até hoje e agora.
// Mês passado: o mesmo motor, como se fosse o último dia daquele mês já encerrado (minuto 1440).
// Só muda o "hoje" que o motor recebe; nenhuma regra nova. Mês futuro ou inválido: 422.
function hojeDoCockpit(query) {
  const agora = agoraNoFuso(env.APP_TIMEZONE, clock.agora());
  if (query.mes === undefined || query.mes === '') return { hoje: agora.data, minutoAtual: agora.minuto };
  const mes = String(query.mes);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes) || mes > agora.data.slice(0, 7)) {
    throw createAppError('INVALID_MONTH', 'mes deve ser AAAA-MM, até o mês atual.', 422);
  }
  if (mes === agora.data.slice(0, 7)) return { hoje: agora.data, minutoAtual: agora.minuto };
  const ultimo = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).toISOString().slice(0, 10);
  return { hoje: ultimo, minutoAtual: 1440 };
}

// Alertas financeiros acionáveis (Onda 07A, PR 5): só leitura, em lote, pelo FlowStore.readOnly. Recorte por
// permissão no servidor: fiado e cashback para quem fecha comanda (alcance total) ou vê o financeiro;
// repasse da equipe para quem paga comissão ou vê o financeiro. Profissional: 403 (sem painel operacional).
router.get('/cockpit/alertas-financeiros', authorize('painel:operacional'), async (req, res, next) => {
  try {
    for (const k of Object.keys(req.query || {})) throw createAppError('INVALID_FIELD', `Parâmetro desconhecido: ${k}.`, 422, { field: k });
    const financeiro = pode(req.auth, 'painel:financeiro');
    const verFiadoCashback = financeiro || pode(req.auth, 'comanda:fechar');
    const verRepasse = financeiro || pode(req.auth, 'comissoes:pagar');
    const svc = req.app && req.app.locals && req.app.locals.onda05;
    if (!svc || !svc.store || (!verFiadoCashback && !verRepasse)) {
      return res.set('Cache-Control', 'no-store').json({ ok: true, data: { alertas_financeiros: null } });
    }
    const permitidas = Array.isArray(req.auth.unit_ids) ? req.auth.unit_ids : [];
    const emUso = req.auth.unit_id || (permitidas.length === 1 ? permitidas[0] : null);
    const unidadeId = emUso && permitidas.includes(emUso) ? emUso : null;
    const alertas = await carregarAlertasFinanceiros(svc.store, { empresa_id: req.auth.empresa_id, unidade_id: unidadeId },
      { agora: clock.agora().getTime(), verFiadoCashback, verRepasse });
    res.set('Cache-Control', 'no-store').json({ ok: true, data: { unidade_id: unidadeId, alertas_financeiros: alertas } });
  } catch (err) { next(err); }
});

router.get('/cockpit', authorize('painel:financeiro'), cachePainel.leitura, async (req, res, next) => {
  try {
    const { hoje, minutoAtual } = hojeDoCockpit(req.query);
    // Tenant só do token; empresa_id de query ou corpo é ignorado.
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const f = { empresa_id: repo.empresaId };
    const [comandos, estornos, metas, agendamentos, profissionais, empresa, assinaturas, planos, cobrancas, clientes, listaEspera, comandoItens, estornoItens] = await Promise.all([
      repo.list('comandos', f), repo.list('comanda_estornos', f), repo.list('metas', f), repo.list('agendamentos', f),
      repo.list('profissionais', f), repo.empresaComEscalaHistorica(), repo.list('assinaturas', f), repo.list('assinatura_planos', f),
      repo.list('assinatura_cobrancas', f), repo.list('clientes', f, { campos: 'id,nome' }), repo.list('lista_espera', f, { campos: 'id,profissional_id,status' }), repo.list('comando_itens', f),
      repo.list('comanda_estorno_itens', f)
    ]);
    // D-099: fechamentos de caixa dos últimos 7 dias e o nome de quem fechou com diferença.
    const caixaFechamentos = await repo.list('caixa_fechamentos', f, { inicio: addDays(hoje, -6), fim: hoje });
    const autores = await nomesDosAutores(caixaFechamentos.filter(x => Number(x.diferenca_centavos) !== 0).map(x => x.actor_id));
    res.json({ ok: true, data: computeCockpit({
      hoje, minutoAtual, ...await anexarCarteira(repo, { comandos, estornos }), metas, agendamentos, profissionais, empresa: empresa || {}, assinaturas, planos, cobrancas,
      clientes, listaEspera, comandoItens, estornoItens, caixaFechamentos, autores
    }) });
  } catch (err) { next(err); }
});

router.get('/cockpit/desempenho', authorize('painel:financeiro'), cachePainel.leitura, async (req, res, next) => {
  try {
    const hoje = agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data;
    const { mes } = req.query;
    if (mes !== undefined && (!['atual', 'anterior'].includes(mes) || req.query.inicio !== undefined || req.query.fim !== undefined)) {
      throw createAppError('INVALID_PERIOD', 'Escolha um mês predefinido ou envie as datas do período.', 422);
    }
    const fimPadrao = mes === 'anterior' ? addDays(hoje.slice(0, 7) + '-01', -1) : hoje;
    const fim = dataValida(req.query.fim ?? fimPadrao, 'fim');
    const inicio = dataValida(req.query.inicio ?? (fim.slice(0, 7) + '-01'), 'inicio');
    if (fim > hoje || inicio > fim || daysBetween(inicio, fim) + 1 > 366) {
      throw createAppError('INVALID_PERIOD', 'Escolha até 366 dias, em ordem, com término até hoje.', 422);
    }
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const filtro = { empresa_id: repo.empresaId };
    const corte = addDays(fim, 1 - FIDELIDADE_JANELA_DIAS);
    const vespera = addDays(inicio, -1);
    const historico = { inicio: vespera < corte ? vespera : corte, fim, ordem: 'id' };
    const [comandos, agendamentos, estornos, profissionais, empresa] = await Promise.all([
      repo.list('comandos', filtro, { ...historico, campos: CAMPOS_COMANDA_PRODUCAO + ',itens_liquidos_centavos,receita_empresa_centavos,total_comissao_centavos,taxa_servico_centavos,total_custo_produtos_centavos' }),
      repo.list('agendamentos', filtro, { ...historico, campos: CAMPOS_AGENDA_PRODUCAO }),
      repo.list('comanda_estornos', filtro, { inicio, fim, ordem: 'id', campos: 'id,data,tipo,comando_id,itens_centavos,receita_empresa_centavos,comissao_centavos,gorjeta_bruta_centavos,gorjeta_liquida_centavos' }),
      repo.list('profissionais', filtro, { ordem: 'id' }), repo.empresaComEscalaHistorica()
    ]);
    const producao = await carregarVinculosDeProducao(repo, agendamentos, comandos, vespera, fim, historico);
    const devolvidas = estornos.map(e => e.comando_id);
    // A venda original pode anteceder a janela histórica. O tipo do item estornado
    // vem dessa venda; devolve_estoque não muda o número de unidades vendidas.
    const [comandoItens, estornoItens] = await Promise.all([
      repo.listDasComandas('comando_itens', producao.comandos.map(c => c.id).concat(devolvidas), CAMPOS_ITEM_PRODUCAO + ',receita_empresa_centavos'),
      repo.listDasComandas('comanda_estorno_itens', devolvidas, 'estorno_id,comando_item_id,quantidade,receita_empresa_centavos')
    ]);
    const data = computeDesempenhoSalao({ inicio, fim, producao: { ...producao, comandoItens }, comandos, agendamentos, estornos, profissionais, empresa: empresa || {}, comandoItens, estornoItens });
    if (mes !== undefined) data.periodoPredefinido = mes;
    res.json({ ok: true, data });
  } catch (err) { next(err); }
});

// Composição da receita do mês (assinatura / avulso / produtos) e ticket médio contra o alvo (D-091).
// O alvo vem do mês anterior, então a consulta pega os dois meses; só as colunas que o motor lê.
router.get('/cockpit/composicao', authorize('painel:financeiro'), cachePainel.leitura, async (req, res, next) => {
  try {
    const hoje = agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data;
    const mes = req.query.mes === undefined ? hoje.slice(0, 7) : String(req.query.mes);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes) || mes > hoje.slice(0, 7)) {
      throw createAppError('INVALID_MONTH', 'mes deve ser AAAA-MM, até o mês atual.', 422);
    }
    const anterior = mesesAnteriores(mes, 1)[0];
    const inicio = `${anterior}-01`;
    const fim = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).toISOString().slice(0, 10);
    // Tenant só do token; empresa_id de query ou corpo é ignorado.
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const filtro = { empresa_id: repo.empresaId };
    const [comandos, estornos, profissionais, planos, assinaturas, cobrancas, usos, usosEstornos, formasPagamento] = await Promise.all([
      repo.list('comandos', filtro, { inicio, fim, ordem: 'id', campos: 'id,data,status,itens_liquidos_centavos' }),
      repo.list('comanda_estornos', filtro, { inicio, fim, ordem: 'id', campos: 'id,data,comando_id,itens_centavos' }),
      repo.list('profissionais', filtro, { ordem: 'id', campos: 'id,nome,ativo' }),
      repo.list('assinatura_planos', filtro, { ordem: 'id', campos: 'id,nome,periodicidade,comissao_regra,comissao_percentual,comissao_fixa_centavos' }),
      repo.list('assinaturas', filtro, { ordem: 'id', campos: 'id,plano_id,cliente_id,inicio' }),
      // Só as cobranças pagas e os usos cobertos entram na conta; o uso do ciclo pode ser de meses antes (plano anual).
      repo.list('assinatura_cobrancas', { ...filtro, estado: 'paga' }, { ordem: 'id', campos: 'id,assinatura_id,ciclo_inicio,estado,pago_em,valor_centavos,forma,comissao_regra,comissao_percentual,comissao_fixa_centavos,taxa_pct,taxa_fixa_centavos,regra_origem' }),
      repo.list('assinatura_usos', { ...filtro, tipo: 'coberto' }, { ordem: 'id', campos: 'id,assinatura_id,ciclo_inicio,tipo,profissional_id' }),
      repo.list('assinatura_usos_estornos', filtro, { ordem: 'id', campos: 'id,uso_id' }),
      repo.list('formas_pagamento', filtro, { campos: 'code,taxa_pct,taxa_fixa_centavos,dias_recebimento' })
    ]);
    // O estorno do mês pode ser de uma venda anterior: o tipo e o profissional vêm do item original.
    const idsDasComandas = [...new Set(comandos.map(c => c.id).concat(estornos.map(e => e.comando_id)))];
    const [comandoItens, estornoItens] = await Promise.all([
      repo.listDasComandas('comando_itens', idsDasComandas, 'id,comando_id,tipo,profissional_id,quantidade,valor_liquido_centavos'),
      repo.listDasComandas('comanda_estorno_itens', estornos.map(e => e.comando_id), 'estorno_id,comando_item_id,quantidade,valor_liquido_centavos')
    ]);
    res.json({ ok: true, data: computeComposicaoReceita({
      mes, comandos, estornos, comandoItens, estornoItens, profissionais,
      assinatura: { planos, assinaturas, cobrancas, usos, usosEstornos, formasPagamento, hoje }
    }) });
  } catch (err) { next(err); }
});

// Dinheiro do mês (P1, D-102): série diária do faturamento, realizado acumulado × meta acumulada pela
// escala, categorias que somam e o que fica ao lado. Só leitura; mês corrente até hoje, mês passado inteiro.
router.get('/cockpit/dinheiro', authorize('painel:financeiro'), cachePainel.leitura, async (req, res, next) => {
  try {
    const { hoje } = hojeDoCockpit(req.query);
    const mes = hoje.slice(0, 7);
    const inicio = `${mes}-01`;
    const agoraIso = clock.agora().toISOString();
    // Tenant só do token; empresa_id de query ou corpo é ignorado.
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const f = { empresa_id: repo.empresaId };
    const periodo = { inicio, fim: hoje, ordem: 'id' };
    const [comandos, estornos, metas, profissionais, empresa, planos, assinaturas, cobrancas, usos, usosEstornos, formasPagamento] = await Promise.all([
      repo.list('comandos', f, { ...periodo, campos: 'id,data,status,itens_liquidos_centavos' }),
      repo.list('comanda_estornos', f, { ...periodo, campos: 'id,data,comando_id,itens_centavos' }),
      repo.list('metas', { ...f, mes }, { campos: 'profissional_id,mes,tipo,valor_alvo' }),
      repo.list('profissionais', f, { ordem: 'id', campos: 'id,nome,ativo,horario,escala_publicada_em' }),
      repo.empresaComDisponibilidade(),
      repo.list('assinatura_planos', f, { ordem: 'id' }),
      repo.list('assinaturas', f, { ordem: 'id' }),
      repo.list('assinatura_cobrancas', f, { ordem: 'id' }),
      repo.list('assinatura_usos', { ...f, tipo: 'coberto' }, { ordem: 'id', campos: 'id,assinatura_id,ciclo_inicio,tipo,profissional_id' }),
      repo.list('assinatura_usos_estornos', f, { ordem: 'id', campos: 'id,uso_id' }),
      repo.list('formas_pagamento', f, { campos: 'code,taxa_pct,taxa_fixa_centavos,dias_recebimento' })
    ]);
    // O estorno do mês pode ser de uma venda anterior: o item estornado vem da venda original.
    const [comandoItens, estornoItens] = await Promise.all([
      repo.listDasComandas('comando_itens', comandos.map(c => c.id), 'id,comando_id,tipo,valor_liquido_centavos'),
      repo.listDasComandas('comanda_estorno_itens', estornos.map(e => e.comando_id), 'estorno_id,comando_item_id,valor_liquido_centavos')
    ]);
    const mesCorrente = mes === agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data.slice(0, 7);
    res.json({ ok: true, data: computeDinheiroMes({
      mes, ate: hoje, mesCorrente, geradoEm: agoraIso, comandos, estornos, comandoItens, estornoItens, metas, profissionais, empresa: empresa || {},
      assinatura: { planos, assinaturas, cobrancas, usos, usosEstornos, formasPagamento, hoje },
      recorrencia: mesCorrente ? recorrencia({ assinaturas, planos, cobrancas }, mes, hoje) : null
    }) });
  } catch (err) { next(err); }
});

// Saúde financeira do mês (P2, D-105): do faturamento à contribuição antes de despesas, com a assinatura
// pela cobrança paga, taxas por pagador e despesas/tributos indisponíveis. Só leitura.
router.get('/cockpit/saude', authorize('painel:financeiro'), cachePainel.leitura, async (req, res, next) => {
  try {
    const { hoje } = hojeDoCockpit(req.query);
    const inicio = `${hoje.slice(0, 7)}-01`;
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const f = { empresa_id: repo.empresaId };
    const periodo = { inicio, fim: hoje, ordem: 'id' };
    const [comandos, estornos, planos, assinaturas, cobrancas, usos, usosEstornos, formasPagamento] = await Promise.all([
      repo.list('comandos', f, { ...periodo, campos: 'id,data,status,itens_liquidos_centavos,receita_empresa_centavos,total_comissao_centavos,taxa_servico_centavos,taxa_gorjeta_centavos,total_custo_produtos_centavos,total_recebido_centavos' }),
      repo.list('comanda_estornos', f, { ...periodo, campos: 'id,data,comando_id,itens_centavos,comissao_centavos,reembolso_centavos,gorjeta_bruta_centavos,gorjeta_liquida_centavos' }),
      repo.list('assinatura_planos', f, { ordem: 'id', campos: 'id,nome,periodicidade,comissao_regra,comissao_percentual,comissao_fixa_centavos' }),
      repo.list('assinaturas', f, { ordem: 'id', campos: 'id,plano_id,cliente_id,inicio' }),
      repo.list('assinatura_cobrancas', { ...f, estado: 'paga' }, { ordem: 'id', campos: 'id,assinatura_id,ciclo_inicio,estado,pago_em,valor_centavos,forma,comissao_regra,comissao_percentual,comissao_fixa_centavos,taxa_pct,taxa_fixa_centavos,regra_origem' }),
      repo.list('assinatura_usos', { ...f, tipo: 'coberto' }, { ordem: 'id', campos: 'id,assinatura_id,ciclo_inicio,tipo,profissional_id,comando_id,comando_item_id,valor_tabela_centavos' }),
      repo.list('assinatura_usos_estornos', f, { ordem: 'id', campos: 'id,uso_id' }),
      repo.list('formas_pagamento', f, { campos: 'code,taxa_pct,taxa_fixa_centavos,dias_recebimento' })
    ]);
    // O item estornado vem do estorno; o % de comissão do item (regra "tabela" da assinatura) vem do item do uso.
    const [estornoItens, itensDosUsos] = await Promise.all([
      repo.listDasComandas('comanda_estorno_itens', estornos.map(e => e.comando_id), 'estorno_id,comando_item_id,receita_empresa_centavos'),
      repo.listDasComandas('comando_itens', [...new Set(usos.map(u => u.comando_id).filter(Boolean))], 'id,comando_id,comissao_pct')
    ]);
    res.json({ ok: true, data: { mes: hoje.slice(0, 7), ...computeSaudeFinanceira({
      de: inicio, ate: hoje, ...await anexarCarteira(repo, { comandos, estornos }), estornoItens,
      assinatura: { planos, assinaturas, cobrancas, usos, usosEstornos, formasPagamento, comandoItens: itensDosUsos, hoje }
    }) } });
  } catch (err) { next(err); }
});

// Ritmo do dia (D-094): meta do dia derivada da meta do mês, o que já foi feito e o que já está na
// agenda. Só leitura; só o mês da data e o dia da agenda são lidos. Padrão: hoje no fuso do salão.
router.get('/cockpit/ritmo', authorize('painel:financeiro'), cachePainel.leitura, async (req, res, next) => {
  try {
    const agora = agoraNoFuso(env.APP_TIMEZONE, clock.agora());
    const data = dataValida(req.query.data ?? agora.data, 'data');
    // Hoje: a hora real. Dia passado: o dia já acabou. Dia futuro: ainda nada começou.
    const agoraMinuto = data === agora.data ? agora.minuto : (data < agora.data ? 1440 : 0);
    const mes = data.slice(0, 7);
    const repo = new SupabaseRepository(req.auth.empresa_id);
    const f = { empresa_id: repo.empresaId };
    const periodo = { inicio: `${mes}-01`, fim: data, ordem: 'id' };
    const [comandos, estornos, metas, agendamentos, profissionais, empresa] = await Promise.all([
      repo.list('comandos', f, { ...periodo, campos: CAMPOS_COMANDA_PRODUCAO + ',itens_liquidos_centavos' }),
      repo.list('comanda_estornos', f, { ...periodo, campos: 'id,data,comando_id,itens_centavos' }),
      repo.list('metas', { ...f, mes }, { campos: 'profissional_id,mes,tipo,valor_alvo' }),
      repo.list('agendamentos', f, { inicio: data, fim: data, ordem: 'id', campos: 'id,data,horario,status,profissional_id,servico_id,cliente_id,valor_centavos' }),
      repo.list('profissionais', f, { ordem: 'id', campos: 'id,nome,ativo,overrides,horario,escala_publicada_em' }),
      repo.empresaComDisponibilidade()
    ]);
    const comMeta = new Set(metas.filter(m => m.tipo === 'faturamento' || m.tipo === 'produtos').map(m => m.profissional_id));
    const idsServico = [...new Set(agendamentos.map(a => a.servico_id).filter(Boolean))];
    const idsVenda = comandos.map(c => c.id);
    const idsEstornadas = estornos.map(e => e.comando_id);
    // Itens só quando algum profissional tem meta (é a única conta que precisa deles).
    const [servicos, comandoItens, estornoItens] = await Promise.all([
      idsServico.length ? repo.list('servicos', f, { ids: idsServico, campos: 'id,valor_centavos' }) : [],
      comMeta.size ? repo.listDasComandas('comando_itens', idsVenda.concat(idsEstornadas), 'id,comando_id,tipo,profissional_id,valor_liquido_centavos') : [],
      comMeta.size ? repo.listDasComandas('comanda_estorno_itens', idsEstornadas, 'estorno_id,comando_item_id,valor_liquido_centavos') : []
    ]);
    res.json({ ok: true, data: computeRitmoDia({
      hoje: data, agoraMinuto, empresaId: repo.empresaId, comandos, estornos, metas, agendamentos, profissionais, servicos,
      empresa: empresa || {}, comandoItens, estornoItens
    }) });
  } catch (err) { next(err); }
});

module.exports = { cockpitRouter: router };
