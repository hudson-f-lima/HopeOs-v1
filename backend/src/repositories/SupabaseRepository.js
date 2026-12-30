const { randomUUID } = require('crypto');
const { getSupabase } = require('../db/supabaseClient');
const { env } = require('../config/env');
const { createAppError } = require('../errors');

// SQLSTATE HS4xx da RPC comanda_estornar → status HTTP; a mensagem é o código da API.
const ESTORNO_STATUS = { HS403: 403, HS404: 404, HS409: 409, HS422: 422 };
function mapEstornoError(error) {
  if (ESTORNO_STATUS[error.code]) return createAppError(error.message, error.details || error.message, ESTORNO_STATUS[error.code]);
  // Corrida da mesma idempotencyKey em comandas diferentes: o unique do banco decide.
  if (error.code === '23505') return createAppError('IDEMPOTENCY_MISMATCH', 'idempotencyKey já usada com outro pedido.', 409);
  if (error.code === 'P0001' && /membership/.test(error.message || '')) return createAppError('ESTORNO_FORBIDDEN', error.message, 403);
  return error;
}

const checkoutErrors = new Map([
  ['AGENDAMENTO_COMANDA_JA_FECHADA', [409, 'Agendamento já vinculado a uma comanda.']],
  ['AGENDAMENTO_ESCOPO_INVALIDO', [409, 'Origem alterada. Confira a unidade do atendimento.']],
  ['AGENDAMENTO_LISTA_INVALIDA', [422, 'Lista de agendamentos inválida.']],
  ['ASSINATURA_REGRA_ALTERADA', [409, 'A regra de cobertura mudou. Simule a comanda novamente.']],
  ['ASSINATURA_REQUER_READ_COMMITTED', [500, 'Isolamento transacional incompatível com o checkout.']]
]);
function mapCheckoutError(error) {
  const mapped = checkoutErrors.get(error?.message);
  if (!mapped) return error;
  const [status, message] = mapped;
  return createAppError(error.message, message, status);
}

// Guarda do fechamento de caixa (rascunho do PR #236): recusas do banco → erro da API. Nenhuma diz o desfecho da
// tentativa, porque a chave pode ser de outra pessoa ou de outro pedido.
const naoAceita = () => createAppError('CAIXA_TENTATIVA_NAO_ACEITA', 'O servidor não aceita mais o envio desta tentativa. Para confirmar o resultado, use "Cancelar esta tentativa".', 409);
const tentativaDivergente = () => createAppError('CAIXA_TENTATIVA_DIVERGENTE', 'O servidor não reconheceu esta tentativa com estes dados. Nada foi cancelado.', 409);
const cancelamentoErrors = {
  INTENCAO_DIVERGENTE: tentativaDivergente,
  INTENCAO_PERIODO: tentativaDivergente,
  INTENCAO_CANCELADA: tentativaDivergente,
  ATOR_SEM_VINCULO: () => createAppError('CAIXA_SEM_VINCULO', 'Seu acesso a esta empresa não está ativo. Nada foi cancelado.', 403)
};
function mapCancelamentoError(error) {
  // Sem a função, o banco não tem a guarda: cancelar aqui não impediria a gravação tardia.
  if (['PGRST202', '42883'].includes(error?.code)) return createAppError('CAIXA_CANCELAMENTO_INDISPONIVEL', 'O cancelamento de tentativas ainda não está disponível. Nada foi cancelado.', 503);
  return (error?.code === 'P0001' && cancelamentoErrors[error.message]?.()) || error;
}
const mapInsertError = (table, error) => (table === 'caixa_fechamentos' && error.code === 'P0001' && error.message === 'INTENCAO_CANCELADA' ? naoAceita() : error);

// Tabelas sem coluna `id`: a chave primária que dá ordem estável à leitura paginada.
// paginacao-estavel-gate confere este mapa contra as migrations.
const CHAVES_SEM_ID = {
  assinatura_plano_profissionais: ['plano_id', 'profissional_id'],
  checkout_agendamentos_046: ['empresa_id', 'agendamento_id'],
  cliente_contas: ['user_id'],
  formas_pagamento: ['empresa_id', 'code'],
  integration_scopes: ['integration_id', 'scope'],
  membership_units: ['membership_id', 'unit_id'],
  no_show_attendance_events: ['agendamento_id'],
  profissional_servicos: ['profissional_id', 'servico_id'],
  saas_webhook_failures: ['empresa_id', 'event_id'],
  tenant_credit_reservations: ['empresa_id', 'idempotency_key'],
  tenant_wallets: ['empresa_id'],
  webhook_inbox_events: ['event_id']
};

class SupabaseRepository {
  constructor(empresaId = env.DEFAULT_EMPRESA_ID) {
    this.supabase = getSupabase();
    this.empresaId = empresaId;
  }

  async list(table, filters = {}, { campos = '*', inicio, fim, comandoIds, ids, clienteIds, agendamentoIds, vinculosAgenda, foraPeriodo, duracaoMaiorQue, limite, ordem, unidadeIds, incluirSemUnidade } = {}) {
    // PostgREST limita a 1000 linhas por chamada por padrao. Sem paginacao aqui,
    // qualquer tabela que cresca alem disso (ex: clientes) silenciosamente perde
    // registros em toda leitura (snapshot, export, GET /catalog, etc), sem erro.
    // Recorte por unidade (isolamento da agenda): sem unidade autorizada e sem legado, nada a ler.
    if (unidadeIds && !unidadeIds.length && !incluirSemUnidade) return [];
    if (vinculosAgenda) {
      if (!vinculosAgenda.length) return [];
      const links = await this.list('checkout_agendamentos_046', { empresa_id: this.empresaId }, {
        campos: 'comando_id', agendamentoIds: vinculosAgenda.map(v => v.agendaId), ordem: 'agendamento_id'
      });
      const linked = new Set(links.map(link => link.comando_id));
      ids = ids ? ids.filter(id => linked.has(id)) : [...linked];
      if (!ids.length) return [];
    }
    const PAGE_SIZE = 1000;
    const rows = [];
    let from = 0;
    let colunas = Array.isArray(ordem) ? ordem : ordem ? [ordem] : [];
    for (;;) {
      let query = this.supabase.from(table).select(campos);
      for (const [key, value] of Object.entries(filters)) {
        if (value !== undefined && value !== null && value !== '') query = query.eq(key, value);
      }
      if (inicio) query = query.gte('data', inicio);
      if (fim) query = query.lte('data', fim);
      if (comandoIds) query = query.in('comando_id', comandoIds);
      if (ids) query = query.in('id', ids);
      if (clienteIds) query = query.in('cliente_id', clienteIds);
      if (agendamentoIds) query = query.in('agendamento_id', agendamentoIds);
      if (duracaoMaiorQue !== undefined) query = query.gt('duracao_min', duracaoMaiorQue);
      if (unidadeIds) {
        const lista = unidadeIds.filter(id => /^[0-9a-f-]{36}$/i.test(String(id)));
        if (!lista.length) query = query.is('unidade_id', null);
        else query = incluirSemUnidade ? query.or(`unidade_id.in.(${lista.join(',')}),unidade_id.is.null`) : query.in('unidade_id', lista);
      }
      if (foraPeriodo) query = query.or(`data.lt.${foraPeriodo.inicio},data.gt.${foraPeriodo.fim}`);
      for (const item of colunas) {
        query = typeof item === 'string' ? query.order(item) : query.order(item.coluna, { ascending: item.ascending });
      }
      const tamanho = limite ? Math.min(PAGE_SIZE, limite - from) : PAGE_SIZE;
      const { data, error } = await query.range(from, from + tamanho - 1);
      if (error) throw error;
      // Sem ordem, uma gravação entre duas páginas muda a posição das linhas e a leitura perde ou
      // repete registros. Página cheia: recomeça pela chave primária. Lista de uma página só não muda.
      if (!colunas.length && data?.length === PAGE_SIZE && limite !== PAGE_SIZE) {
        colunas = CHAVES_SEM_ID[table] || ['id'];
        continue;
      }
      rows.push(...(data || []));
      if (!data || data.length < tamanho || rows.length === limite) break;
      from += PAGE_SIZE;
    }
    return rows;
  }

  // Conta linhas com filtros de igualdade e `coluna >= desde`, sem trazer as linhas (D-062):
  // o teto diário do link público não pode crescer com o histórico do salão.
  async contarDesde(table, filters = {}, coluna, desde) {
    let query = this.supabase.from(table).select('*', { count: 'exact', head: true });
    for (const [key, value] of Object.entries(filters)) {
      if (value !== undefined && value !== null && value !== '') query = query.eq(key, value);
    }
    const { count, error } = await query.gte(coluna, desde);
    if (error) throw error;
    return count || 0;
  }

  // Pagamentos de um conjunto de comandas (comando_pagamentos não tem data);
  // sempre filtrado pela empresa do repositório, em lotes para não estourar a URL.
  async listPagamentosDasComandas(comandoIds) {
    const ids = [...new Set((comandoIds || []).filter(Boolean))];
    const rows = [];
    for (let i = 0; i < ids.length; i += 100) {
      const { data, error } = await this.supabase
        .from('comando_pagamentos')
        .select('*')
        .eq('empresa_id', this.empresaId)
        .in('comando_id', ids.slice(i, i + 100));
      if (error) throw error;
      rows.push(...(data || []));
    }
    return rows;
  }

  // Linhas de um conjunto de comandas em qualquer tabela com comando_id (itens,
  // pagamentos, estornos...), sempre filtradas pela empresa do repositório.
  async listDasComandas(table, comandoIds, campos = '*') {
    const ids = [...new Set((comandoIds || []).filter(Boolean))];
    const lotes = Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) => ids.slice(i * 100, (i + 1) * 100));
    return (await require('../utils/mapLimit').mapLimit(lotes, 4, lote => this.list(table, { empresa_id: this.empresaId }, {
      campos, comandoIds: lote, ordem: 'id'
    }))).flat();
  }

  async getById(table, id) {
    const { data, error } = await this.supabase.from(table).select('*').eq('id', id).single();
    if (error) throw error;
    return data;
  }

  async getByIdScoped(table, id) {
    const rows = await this.list(table, { id, empresa_id: this.empresaId });
    return rows[0] || null;
  }

  async insert(table, payload) {
    if (!this.empresaId || typeof this.empresaId !== 'string') {
      throw createAppError('TENANT_CONTEXT_MISSING', 'Contexto de tenant ausente ou invalido no repositorio; insercao bloqueada.', 500);
    }
    // empresa_id nunca vem do payload: this.empresaId (do req.auth) e a unica autoridade,
    // mesmo que um chamador futuro inclua empresa_id/empresaId no objeto.
    const { empresa_id: _ignoredEmpresaId, empresaId: _ignoredEmpresaIdCamel, ...safePayload } = payload;
    const row = { id: payload.id || randomUUID(), ...safePayload, empresa_id: this.empresaId };
    const { data, error } = await this.supabase.from(table).insert(row).select('*').single();
    if (error) throw mapInsertError(table, error);
    return data;
  }

  // Devolve EFETIVADA ou CANCELADA. Depois de CANCELADA, o banco recusa qualquer envio com esta chave.
  async cancelarFechamentoCaixa({ actorId, chave, data, contado, fundo, observacao }) {
    const { data: estado, error } = await this.supabase.rpc('caixa_fechamento_cancelar', {
      p_empresa_id: this.empresaId, p_actor_id: actorId, p_chave: chave, p_data: data, p_contado: contado, p_fundo: fundo, p_observacao: observacao
    });
    if (error) throw mapCancelamentoError(error);
    return estado;
  }

  async insertScoped(table, payload) {
    const row = { id: payload.id || randomUUID(), ...payload, empresa_id: this.empresaId };
    const { data, error } = await this.supabase.from(table).insert(row).select('*').single();
    if (error) throw error;
    return data;
  }

  async update(table, id, payload) {
    const { data, error } = await this.supabase.from(table).update(payload).eq('id', id).select('*').single();
    if (error) throw error;
    return data;
  }

  // Exclusão sempre restrita à empresa do repositório. Só para configuração (ex.: metas);
  // tabelas do ledger recusam delete por trigger e por permissão.
  async deleteScoped(table, id) {
    const { error } = await this.supabase.from(table).delete().eq('id', id).eq('empresa_id', this.empresaId);
    if (error) throw error;
  }

  async updateScoped(table, id, payload) {
    const { data, error } = await this.supabase
      .from(table)
      .update(payload)
      .eq('id', id)
      .eq('empresa_id', this.empresaId)
      .select('*')
      .single();
    // O gatilho da agenda (042) recusa horário ocupado também no update: é 409, não erro interno.
    if (error) throw table === 'agendamentos' ? erroDaAgenda(error) : error;
    return data;
  }

  // Compare-and-set do status do agendamento (sem migration): só atualiza se o
  // status atual ainda estiver em `deStatus`. Devolve a linha ou null (0 linhas).
  async atualizarStatusAgendamentoSe(id, deStatus, patch, atendimento) {
    let consulta = this.supabase
      .from('agendamentos')
      .update(patch)
      .eq('id', id)
      .eq('empresa_id', this.empresaId)
      .in('status', deStatus);
    if (atendimento) {
      consulta = consulta.eq('profissional_id', atendimento.profissional_id);
      consulta = atendimento.cliente_id === null ? consulta.is('cliente_id', null) : consulta.eq('cliente_id', atendimento.cliente_id);
    }
    const { data, error } = await consulta.select('*');
    if (error) throw error;
    return (data && data[0]) || null;
  }

  // Compare-and-set genérico (D-055): só atualiza se o status atual ainda estiver em `deStatus`.
  // Dois pedidos ao mesmo tempo: só um recebe a linha; o outro recebe null.
  // Versão da escala (D-058): o maior seq da corrente de eventos de disponibilidade (023). Sobe a
  // cada mudança de escala; agendamento_criar (026) compara com a lida antes de conferir.
  async versaoDisponibilidade() {
    const { data, error } = await this.supabase.from('disponibilidade_eventos').select('seq')
      .eq('empresa_id', this.empresaId).not('seq', 'is', null).order('seq', { ascending: false }).limit(1);
    if (error) {
      if (['42P01', 'PGRST205', '42703'].includes(error.code)) return null; // sem a 013/023: sem versão
      throw error;
    }
    return data && data[0] ? Number(data[0].seq) : 0;
  }

  async atualizarStatusSe(table, id, deStatus, patch) {
    const { data, error } = await this.supabase
      .from(table)
      .update(patch)
      .eq('id', id)
      .eq('empresa_id', this.empresaId)
      .in('status', deStatus)
      .select('*');
    if (error) throw error;
    return (data && data[0]) || null;
  }

  async upsert(table, rows, conflict = 'id') {
    const { data, error } = await this.supabase.from(table).upsert(rows, { onConflict: conflict }).select('*');
    if (error) throw error;
    return data || [];
  }

  // empresas não tem empresa_id: a linha da própria empresa é a de id = this.empresaId.
  async updateEmpresa(patch) {
    if (!this.empresaId) throw createAppError('TENANT_CONTEXT_MISSING', 'Contexto de tenant ausente.', 500);
    const { id: _ignoredId, empresa_id: _ignoredEmpresa, ...safe } = patch;
    const { data, error } = await this.supabase.from('empresas').update(safe).eq('id', this.empresaId).select('*').single();
    if (error) throw error;
    return data;
  }

  async createFormaPagamento(payload) {
    const row = { ...payload, empresa_id: this.empresaId };
    const { data, error } = await this.supabase
      .from('formas_pagamento')
      .insert(row)
      .select('*')
      .single();
    if (error) {
      if (error.code === '23505') {
        throw createAppError('PAYMENT_METHOD_ALREADY_EXISTS', `Forma de pagamento ja existe: ${payload.code}`, 409, { code: payload.code });
      }
      throw error;
    }
    return data;
  }

  async updateFormaPagamento(code, payload) {
    const { data, error } = await this.supabase
      .from('formas_pagamento')
      .update(payload)
      .eq('empresa_id', this.empresaId)
      .eq('code', code)
      .select('*')
      .single();
    if (error) throw error;
    return data;
  }

  async replaceProfissionalServicos(profissionalId, servicoIds) {
    const { data, error } = await this.supabase.rpc('profissional_servicos_replace', {
      p_empresa_id: this.empresaId,
      p_profissional_id: profissionalId,
      p_servico_ids: servicoIds
    });
    if (error) throw error;
    return data;
  }

  // autoria = { actorId, integrationId } de autoriaDe(req.auth); gravada pelo wrapper da 007.
  async createProdutoComEstoque(payload, autoria = {}) {
    const { data, error } = await this.supabase.rpc('produto_criar_com_estoque_autoria', {
      p_empresa_id: this.empresaId,
      p_produto: payload.produto,
      p_estoque_inicial: payload.estoqueInicial || 0,
      p_motivo: payload.motivo || null,
      p_actor_id: autoria.actorId || null,
      p_integration_id: autoria.integrationId || null
    });
    if (error) throw error;
    return data;
  }

  async setProfissionalServicoOverride(profissionalId, servicoId, payload) {
    const { data, error } = await this.supabase.rpc('profissional_servico_override_set', {
      p_empresa_id: this.empresaId,
      p_profissional_id: profissionalId,
      p_servico_id: servicoId,
      p_override: payload.remover ? null : payload.override,
      p_remover: !!payload.remover
    });
    if (error) throw error;
    return data;
  }

  async adjustProdutoEstoque(produtoId, payload, autoria = {}) {
    const { data, error } = await this.supabase.rpc('produto_estoque_ajuste_autoria', {
      p_empresa_id: this.empresaId,
      p_produto_id: produtoId,
      p_tipo: payload.tipo,
      p_quantidade: payload.quantidade,
      p_custo_unitario_centavos: payload.custo_unitario_centavos || 0,
      p_motivo: payload.motivo || null,
      p_actor_id: autoria.actorId || null,
      p_integration_id: autoria.integrationId || null
    });
    if (error) throw error;
    return data;
  }

  // Disponibilidade (D-033, migration 013): regras semanais e exceções da empresa. Banco ainda
  // sem a 013 (deploy da API antes da migration): null, e o cálculo usa o horário antigo.
  async carregarDisponibilidade() {
    try {
      const [semanal, excecoes] = await Promise.all([
        this.list('disponibilidade_semanal', { empresa_id: this.empresaId }),
        this.list('disponibilidade_excecoes', { empresa_id: this.empresaId })
      ]);
      return { semanal, excecoes };
    } catch (err) {
      if (['42P01', 'PGRST205', 'PGRST202'].includes(err && err.code)) return null;
      throw err;
    }
  }

  // P4 (D-107): a empresa com a disponibilidade e a escala histórica (trilha disponibilidade_eventos). Usado
  // só por quem mede capacidade de dias passados (ocupação, Cockpit, Desempenho). Sem a trilha: como antes.
  async empresaComEscalaHistorica() {
    return this.anexarEscalaHistorica(await this.empresaComDisponibilidade());
  }

  async anexarEscalaHistorica(empresa) {
    if (!empresa || !empresa.disponibilidade) return empresa;
    const eventos = await this.list('disponibilidade_eventos', { empresa_id: this.empresaId }, { campos: 'acao,profissional_id,created_at,antes' }).catch(() => []);
    const { criarEscalaHistorica } = require('../engines/escalaHistorica');
    const { env } = require('../config/env');
    const historico = criarEscalaHistorica({ semanal: empresa.disponibilidade.semanal, eventos, fuso: env.APP_TIMEZONE, empresaId: this.empresaId });
    return { ...empresa, disponibilidade: { ...empresa.disponibilidade, historico } };
  }

  // Link público (016, D-037): a empresa dona do slug, sem contexto de tenant. Só id e
  // liga/desliga; o slug chega já validado pelo formato. Nunca devolve mais de uma linha
  // (índice único), e um slug vazio nunca vira "sem filtro".
  async empresaOnlinePorSlug(slug) {
    if (typeof slug !== 'string' || !slug) return null;
    const { data, error } = await this.supabase.from('empresas').select('id, online_ativo').eq('online_slug', slug).limit(1);
    if (error) throw error;
    return (data && data[0]) || null;
  }

  // Aviso de agendamento online novo (C3, D-038): eventos de um tipo criados a partir de um
  // instante, do mais novo ao mais antigo, com teto (a recepção só precisa dos recentes).
  async eventosAgendaDesde(tipo, desdeIso, limite = 100) {
    if (!this.empresaId) throw createAppError('TENANT_CONTEXT_MISSING', 'Contexto de tenant ausente.', 500);
    const { data, error } = await this.supabase.from('agendamento_eventos').select('*')
      .eq('empresa_id', this.empresaId).eq('tipo', tipo).gte('created_at', desdeIso)
      .order('created_at', { ascending: false }).limit(limite);
    if (error) throw error;
    return data || [];
  }

  // Link pessoal do agendamento (017, D-038): o acesso pelo hash do código, sem contexto de
  // tenant (é ele que diz a empresa). Hash fora do formato nunca vira consulta.
  async acessoPorTokenHash(hash) {
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return null;
    const { data, error } = await this.supabase.from('agendamento_acessos').select('*').eq('token_hash', hash).limit(1);
    if (error) throw error;
    return (data && data[0]) || null;
  }

  // A linha da empresa com a disponibilidade anexada (fonte do SlotEngine e da ocupação).
  async empresaComDisponibilidade() {
    const [[empresa], disponibilidade] = await Promise.all([this.list('empresas', { id: this.empresaId }), this.carregarDisponibilidade()]);
    if (!empresa) return null;
    return disponibilidade ? { ...empresa, disponibilidade } : empresa;
  }

  // D-104, migration 030: meta, motivo e autor numa transação só; o gatilho grava o histórico.
  async definirMeta({ profissionalId, mes, tipo, valorAlvo, motivo = null, actorId }) {
    const { data, error } = await this.supabase.rpc('meta_definir', {
      p_empresa_id: this.empresaId, p_profissional_id: profissionalId, p_mes: mes, p_tipo: tipo,
      p_valor_alvo: valorAlvo || null, p_motivo: motivo, p_actor_id: actorId
    });
    if (error) throw error;
    return data;
  }

  async definirDisponibilidadeSemanal({ profissionalId = null, periodos, publicar = false, actorId, decisoes = [] }) {
    const { data, error } = await this.supabase.rpc('disponibilidade_semanal_definir', {
      p_empresa_id: this.empresaId, p_profissional_id: profissionalId, p_periodos: periodos, p_publicar: !!publicar, p_actor_id: actorId, p_decisoes: decisoes
    });
    if (error) throw error;
    return data;
  }

  async criarExcecoesDisponibilidade({ excecoes, actorId, decisoes = [] }) {
    const { data, error } = await this.supabase.rpc('disponibilidade_excecoes_criar', {
      p_empresa_id: this.empresaId, p_excecoes: excecoes, p_actor_id: actorId, p_decisoes: decisoes
    });
    if (error) throw error;
    return data;
  }

  // Lote (D-035, migration 015): semanais e exceções numa transação só, pelas funções da 013.
  async aplicarLoteDisponibilidade({ semanais, excecoes, actorId, decisoes = [] }) {
    const { data, error } = await this.supabase.rpc('disponibilidade_lote', {
      p_empresa_id: this.empresaId, p_semanais: semanais, p_excecoes: excecoes, p_actor_id: actorId, p_decisoes: decisoes
    });
    if (error) throw error;
    return data;
  }

  // D-130, migration 043: o dia de escala (unidade e/ou profissionais) trocado numa transação só.
  async substituirDiasDisponibilidade({ hoje, datas, alvos, actorId, decisoes = [] }) {
    const { data, error } = await this.supabase.rpc('disponibilidade_dias_substituir', {
      p_empresa_id: this.empresaId, p_actor_id: actorId, p_hoje: hoje, p_datas: datas, p_alvos: alvos, p_decisoes: decisoes
    });
    if (error) throw error;
    return data;
  }

  async removerExcecaoDisponibilidade({ id, actorId, decisoes = [] }) {
    const { data, error } = await this.supabase.rpc('disponibilidade_excecao_remover', {
      p_empresa_id: this.empresaId, p_id: id, p_actor_id: actorId, p_decisoes: decisoes
    });
    if (error) throw error;
    return data;
  }

  // D-046, migration 023: encurtar bloqueio/ausência, aceite da escala e conferência da trilha.
  async encurtarExcecaoDisponibilidade({ id, dataInicio, dataFim, inicio = null, fim = null, actorId }) {
    const { data, error } = await this.supabase.rpc('disponibilidade_excecao_encurtar', {
      p_empresa_id: this.empresaId, p_id: id, p_data_inicio: dataInicio, p_data_fim: dataFim, p_inicio: inicio, p_fim: fim, p_actor_id: actorId
    });
    if (error) throw error;
    return data;
  }

  async aceitarEscalaDisponibilidade({ profissionalId, eventoId, actorId }) {
    const { data, error } = await this.supabase.rpc('disponibilidade_escala_aceitar', {
      p_empresa_id: this.empresaId, p_profissional_id: profissionalId, p_actor_id: actorId, p_evento_id: eventoId
    });
    if (error) throw error;
    return data;
  }

  async conferirCadeiaDisponibilidade() {
    const { data, error } = await this.supabase.rpc('disponibilidade_cadeia_conferir', { p_empresa_id: this.empresaId });
    if (error) throw error;
    return data;
  }

  async loadSnapshot() {
    const [empresa, clientes, servicos, produtos, profissionais, profissionalServicos, agendamentos, formasPagamento, comandos, comandoItens, comandoPagamentos, comandoGorjetas, caixaMovimentos, estoqueMovimentos, listaEspera, eventos,
      comandaEstornos, comandaEstornoItens, comandaEstornoPagamentos, comandaEstornoGorjetas] = await Promise.all([
      this.list('empresas', { id: this.empresaId }),
      this.list('clientes', { empresa_id: this.empresaId }),
      this.list('servicos', { empresa_id: this.empresaId }),
      this.list('produtos', { empresa_id: this.empresaId }),
      this.list('profissionais', { empresa_id: this.empresaId }),
      this.list('profissional_servicos', { empresa_id: this.empresaId }),
      this.list('agendamentos', { empresa_id: this.empresaId }),
      this.list('formas_pagamento', { empresa_id: this.empresaId }),
      this.list('comandos', { empresa_id: this.empresaId }),
      this.list('comando_itens', { empresa_id: this.empresaId }),
      this.list('comando_pagamentos', { empresa_id: this.empresaId }),
      this.list('comando_gorjetas', { empresa_id: this.empresaId }),
      this.list('caixa_movimentos', { empresa_id: this.empresaId }),
      this.list('produto_estoque_movimentos', { empresa_id: this.empresaId }),
      this.list('lista_espera', { empresa_id: this.empresaId }),
      this.list('agendamento_eventos', { empresa_id: this.empresaId }),
      ...this.listEstornoTables()
    ]);
    const disponibilidade = await this.carregarDisponibilidade();

    return {
      empresa: empresa[0] ? (disponibilidade ? { ...empresa[0], disponibilidade } : empresa[0]) : null,
      clientes,
      servicos,
      produtos,
      profissionais,
      profissionalServicos,
      agendamentos,
      formasPagamento,
      comandos,
      comandoItens,
      comandoPagamentos,
      comandoGorjetas,
      caixaMovimentos,
      estoqueMovimentos,
      listaEspera,
      eventos,
      comandaEstornos,
      comandaEstornoItens,
      comandaEstornoPagamentos,
      comandaEstornoGorjetas
    };
  }

  // Estornos (migration 009): eventos e linhas, sempre da empresa do repositório.
  listEstornoTables(filters = {}) {
    const f = { ...filters, empresa_id: this.empresaId };
    return ['comanda_estornos', 'comanda_estorno_itens', 'comanda_estorno_pagamentos', 'comanda_estorno_gorjetas'].map(t => this.list(t, f));
  }

  // Estorno de comanda (D-013): tudo dentro da RPC comanda_estornar (lock, saldo,
  // papel no banco, idempotência, caixa negativo, devolução de estoque).
  async estornarComanda(comandoId, payload, actorId, { transactionClient } = {}) {
    // PR 5: com o fluxo financeiro, a RPC roda no BEGIN do ledger (estorno + compensação atômicos).
    if (transactionClient) {
      try {
        const { rows } = await transactionClient.query('select public.comanda_estornar($1,$2,$3::jsonb,$4) as data',
          [this.empresaId, comandoId, payload, actorId]);
        return rows[0].data;
      } catch (err) {
        throw mapEstornoError({ code: err.code, message: err.message, details: err.detail });
      }
    }
    const { data, error } = await this.supabase.rpc('comanda_estornar', {
      p_empresa_id: this.empresaId,
      p_comando_id: comandoId,
      p_payload: payload,
      p_actor_id: actorId
    });
    if (error) throw mapEstornoError(error);
    return data;
  }

  async loadCheckoutContext() {
    const [servicos, produtos, profissionais, profissionalServicos, formasPagamento, cargos, categorias] = await Promise.all([
      this.list('servicos', { empresa_id: this.empresaId }),
      this.list('produtos', { empresa_id: this.empresaId }),
      this.list('profissionais', { empresa_id: this.empresaId }),
      this.list('profissional_servicos', { empresa_id: this.empresaId }),
      this.list('formas_pagamento', { empresa_id: this.empresaId }),
      this.list('cargos', { empresa_id: this.empresaId }),
      this.list('servico_categorias', { empresa_id: this.empresaId })
    ]);
    return { servicos, produtos, profissionais, profissionalServicos, formasPagamento, cargos, categorias };
  }

  async temComandaDoAgendamento(agendamentoId) {
    const { data, error } = await this.supabase.from('checkout_agendamentos_046').select('comando_id')
      .eq('empresa_id', this.empresaId).eq('agendamento_id', agendamentoId)
      .limit(1);
    if (error) throw error;
    return Boolean(data?.length);
  }

  // Identificação de uma agenda sem cliente, dentro do mesmo BEGIN da venda/ledger.
  // A 046 pega FOR SHARE sobre a agenda ao vincular a comanda. Serializamos com
  // esse lock e consultamos a relação numa instrução posterior (snapshot fresco).
  async identificarClienteNoCheckout(identificacao, autoria, tx) {
    if (!identificacao) return;
    if (!tx) throw createAppError('CHECKOUT_TRANSACAO_NECESSARIA', 'Identificar este horário requer fechamento transacional. Nada foi gravado.', 503);
    const { clienteId, ag, rascunho } = identificacao;
    const recusa = () => createAppError('AGENDAMENTO_CLIENTE_ALTERADO', 'O horário mudou ou já foi fechado. Confira a agenda antes de cobrar.', 409, { identificacaoRecusada: true });
    const anteriorId = rascunho ? rascunho.anteriorId : null;
    const { rows: atuais } = await tx.query('select id, cliente_id from public.agendamentos where empresa_id=$1 and id=$2 for update', [this.empresaId, ag.id]);
    if (atuais.length !== 1) throw recusa();
    let ultimo;
    if (rascunho) {
      // Só a última identificação iniciada por este operador pode ser alterada ou desfeita.
      // O histórico e a linha são conferidos sob a mesma trava; chaves repetidas não criam outro evento.
      const { rows: eventos } = await tx.query(`select id, payload from public.agendamento_eventos
        where empresa_id=$1 and agendamento_id=$2 and tipo='cliente_identificado'
        order by created_at desc, id desc limit 1`, [this.empresaId, ag.id]);
      ultimo = eventos[0];
      const doOperador = ultimo?.payload?.origem === 'checkout_rascunho' && ultimo.payload.actor_id === autoria.actorId;
      const { rows: usados } = await tx.query(`select id from public.agendamento_eventos
        where empresa_id=$1 and agendamento_id=$2 and tipo='cliente_identificado' and payload->>'chave'=$3 limit 1`, [this.empresaId, ag.id, rascunho.chave]);
      if (usados.length) {
        if (doOperador && usados[0].id === ultimo.id && ultimo.payload.cliente_de === anteriorId &&
            ultimo.payload.cliente_para === clienteId && atuais[0].cliente_id === clienteId) return { id: ag.id, cliente_id: clienteId, eventoId: ultimo.id };
        throw recusa(); // resposta atrasada de uma escolha já desfeita não pode ressuscitá-la
      }
      if (anteriorId !== null && (!doOperador || ultimo.id !== rascunho.eventoId || ultimo.payload.cliente_para !== anteriorId)) throw recusa();
      if (anteriorId === null && clienteId === null) throw recusa();
    }
    const { rows } = await tx.query(
      `update public.agendamentos a set cliente_id=$3, updated_at=case when $12::boolean then clock_timestamp() else now() end, updated_by=$4
        where a.empresa_id=$1 and a.id=$2 and a.cliente_id is not distinct from $11::uuid and a.status=$5
          and a.profissional_id is not distinct from $6::uuid and a.unidade_id is not distinct from $7::uuid
          and a.data=$8::date and a.horario=$9::time and a.servico_id is not distinct from $10::uuid
          and a.deposit_status='none'
          and ($3::uuid is null or exists (select 1 from public.clientes c where c.empresa_id=a.empresa_id and c.id=$3 and c.ativo))
          and not exists (select 1 from public.checkout_agendamentos_046 v where v.empresa_id=a.empresa_id and v.agendamento_id=a.id)
          and (not $12::boolean or (a.grupo_id is null and not exists (select 1 from public.agendamento_acessos x
            where x.empresa_id=a.empresa_id and x.agendamento_id=a.id and x.revogado_em is null)))
        returning a.id, a.cliente_id`,
      [this.empresaId, ag.id, clienteId, autoria.actorId, ag.status, ag.profissional_id ?? null, ag.unidade_id ?? null, ag.data, ag.horario, ag.servico_id ?? null, anteriorId, Boolean(rascunho)]
    );
    if (rows.length !== 1) throw recusa();
    const evento = await tx.query('insert into public.agendamento_eventos (empresa_id, agendamento_id, tipo, payload, created_at) values ($1,$2,$3,$4::jsonb,clock_timestamp()) returning id',
      [this.empresaId, ag.id, 'cliente_identificado', JSON.stringify({ de: ag.status, para: ag.status, origem: rascunho ? 'checkout_rascunho' : 'checkout', actor_id: autoria.actorId, actor_type: 'user', cliente_de: anteriorId, cliente_para: clienteId, ...(rascunho ? { chave: rascunho.chave } : {}) })]);
    return { ...rows[0], eventoId: evento.rows[0].id };
  }

  // #327: identificar antes do fechamento usa a mesma trava da venda. A 046 verifica unidade,
  // mas não o cliente no checkout comum. Reler o titular sob FOR SHARE antes da RPC fecha a corrida.
  async conferirClienteVinculadoNoCheckout(payload, tx, clienteEsperado = payload.clienteId || payload.cliente_id || null, exclusiva = false) {
    if (!tx) return; // a identificação prévia é oferecida apenas no fluxo transacional
    const ids = [...new Set([payload.agendamentoId, ...(payload.agendamentoIds || [])].filter(Boolean))].sort();
    if (!ids.length) return;
    const { rows } = await tx.query(`select id, cliente_id from public.agendamentos where empresa_id=$1 and id=any($2::uuid[]) order by id for ${exclusiva ? 'update' : 'share'}`, [this.empresaId, ids]);
    if (rows.length !== ids.length || rows.some(a => a.cliente_id !== clienteEsperado)) {
      throw createAppError('AGENDAMENTO_CLIENTE_ALTERADO', 'O cliente do atendimento mudou. Confira a comanda antes de cobrar.', 409, { identificacaoRecusada: true });
    }
  }

  async saveCheckoutClose({ payload, resolved, preview, autoria = {}, transactionClient, unidadeOrigemId, identificacao, clienteEsperadoNoVinculo }) {
    const agendamentoIds = Array.isArray(payload.agendamentoIds) && payload.agendamentoIds.length > 1 ? payload.agendamentoIds : undefined;
    const rpcPayload = {
      id: payload.id || null,
      idempotencyKey: payload.idempotencyKey || payload.idempotency_key || null,
      clienteId: payload.clienteId || payload.cliente_id || null,
      data: payload.data || resolved.data || null,
      hora: payload.hora || resolved.hora || null,
      raw: {
        clienteId: payload.clienteId || payload.cliente_id || null,
        agendamentoId: payload.agendamentoId || null,
        ...(agendamentoIds ? { agendamentoIds } : {}),
        ...(unidadeOrigemId ? { unidadeOrigemId } : {}),
        ...(payload.carteira ? { carteira: payload.carteira } : {}),
        revisaoFinanceira: payload.revisaoFinanceira ?? null,
        itens: payload.itens,
        payments: payload.payments,
        descontoCentavos: payload.descontoCentavos ?? payload.desconto_centavos ?? 0,
        gorjetaCentavos: payload.gorjetaCentavos ?? payload.gorjeta_centavos ?? 0
      }
    };

    if (identificacao) await this.identificarClienteNoCheckout(identificacao, autoria, transactionClient);
    if (clienteEsperadoNoVinculo !== undefined) await this.conferirClienteVinculadoNoCheckout(payload, transactionClient, clienteEsperadoNoVinculo);
    if (transactionClient) {
      try {
        const { rows } = await transactionClient.query(
          'select public.checkout_close_autoria($1,$2::jsonb,$3::jsonb,$4,$5) as data',
          [this.empresaId, rpcPayload, preview, autoria.actorId || null, autoria.integrationId || null]
        );
        const salvo = rows[0].data;
        // RPC idempotente não autoriza vincular um cliente nesta transação: rollback.
        if (identificacao && salvo.idempotent) throw createAppError('CHECKOUT_CONFIRMATION_PENDING', 'Confira o fechamento anterior.', 503);
        return salvo;
      } catch (error) { throw mapCheckoutError(error); }
    }
    const { data, error } = await this.supabase.rpc('checkout_close_autoria', {
      p_empresa_id: this.empresaId,
      p_payload: rpcPayload,
      p_preview: preview,
      p_actor_id: autoria.actorId || null,
      p_integration_id: autoria.integrationId || null
    });
    if (error) throw mapCheckoutError(error);
    return data;
  }

  // Fechamento com uso de plano de assinatura (022): mesmo payload do fechamento de sempre + usos.
  async saveCheckoutCloseAssinatura({ payload, resolved, preview, autoria = {}, usos, transactionClient, unidadeOrigemId, identificacao, clienteEsperadoNoVinculo }) {
    const agendamentoIds = Array.isArray(payload.agendamentoIds) && payload.agendamentoIds.length > 1 ? payload.agendamentoIds : undefined;
    const rpcPayload = {
      id: payload.id || null,
      idempotencyKey: payload.idempotencyKey || payload.idempotency_key || null,
      clienteId: payload.clienteId || payload.cliente_id || null,
      data: payload.data || resolved.data || null,
      hora: payload.hora || resolved.hora || null,
      raw: { clienteId: payload.clienteId || payload.cliente_id || null, agendamentoId: payload.agendamentoId || null,
        ...(agendamentoIds ? { agendamentoIds } : {}),
        ...(unidadeOrigemId ? { unidadeOrigemId } : {}),
        ...(payload.carteira ? { carteira: payload.carteira } : {}),
        revisaoFinanceira: payload.revisaoFinanceira ?? null, itens: payload.itens, payments: payload.payments,
        descontoCentavos: payload.descontoCentavos ?? payload.desconto_centavos ?? 0, gorjetaCentavos: payload.gorjetaCentavos ?? payload.gorjeta_centavos ?? 0 }
    };
    const semItem = () => createAppError('ASSINATURA_USO_SEM_ITEM', 'Não foi possível ligar o uso do plano ao item da comanda; nada foi gravado.', 409);
    // Hotfix H: dentro da transação do fechamento (ledger M16 na mesma transação).
    if (identificacao) await this.identificarClienteNoCheckout(identificacao, autoria, transactionClient);
    if (clienteEsperadoNoVinculo !== undefined) await this.conferirClienteVinculadoNoCheckout(payload, transactionClient, clienteEsperadoNoVinculo);
    if (transactionClient) {
      try {
        const { rows } = await transactionClient.query(
          'select public.checkout_close_assinatura($1,$2::jsonb,$3::jsonb,$4::jsonb,$5,$6) as data',
          [this.empresaId, rpcPayload, preview, JSON.stringify(usos), autoria.actorId || null, autoria.integrationId || null]
        );
        const salvo = rows[0].data;
        // RPC idempotente não autoriza vincular um cliente nesta transação: rollback.
        if (identificacao && salvo.idempotent) throw createAppError('CHECKOUT_CONFIRMATION_PENDING', 'Confira o fechamento anterior.', 503);
        return salvo;
      } catch (err) {
        if (err && err.code === 'P0002') throw semItem();
        throw mapCheckoutError(err);
      }
    }
    const { data, error } = await this.supabase.rpc('checkout_close_assinatura', {
      p_empresa_id: this.empresaId, p_payload: rpcPayload, p_preview: preview, p_usos: usos,
      p_actor_id: autoria.actorId || null, p_integration_id: autoria.integrationId || null
    });
    if (error) {
      if (error.code === 'P0002') throw semItem();
      throw mapCheckoutError(error);
    }
    return data;
  }

  // Trilha da agenda (tabela agendamento_eventos da 001). empresa_id sempre de
  // this.empresaId via insert(); quem chama garante que o agendamento é do tenant.
  async registrarEventoAgenda({ agendamentoId, tipo, payload }) {
    return this.insert('agendamento_eventos', {
      agendamento_id: agendamentoId,
      tipo,
      payload: payload || {},
      created_at: new Date().toISOString()
    });
  }

  // Eventos de um agendamento do tenant, do mais antigo para o mais novo
  // (sort estável: empate de created_at mantém a ordem de leitura).
  async listEventosAgenda(agendamentoId) {
    const rows = await this.list('agendamento_eventos', { empresa_id: this.empresaId, agendamento_id: agendamentoId });
    return rows.slice().sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  }

  // Checagem de conflito + insert numa transação sob lock (migration 007):
  // dois pedidos simultâneos para o mesmo horário não gravam os dois.
  // Atendimento com várias etapas (019, D-040): todas ou nenhuma, numa transação no banco.
  // Plano de assinatura + itens + profissionais numa só função do banco (021): tudo ou nada.
  async salvarPlanoAssinatura({ planoId = null, plano, itens, profissionais = [], actorId = null }) {
    const { data, error } = await this.supabase.rpc('assinatura_plano_salvar', {
      p_empresa_id: this.empresaId, p_plano_id: planoId, p_plano: plano, p_itens: itens, p_profissionais: profissionais, p_actor_id: actorId
    });
    if (error) {
      if (error.code === '23505') throw createAppError('PLANO_NOME_DUPLICADO', 'Já existe um plano ativo com esse nome.', 409);
      if (error.code === 'P0002') throw createAppError('PLANO_NAO_ENCONTRADO', 'Plano não encontrado.', 404);
      if (error.code === '23514' || error.code === '22P02') throw createAppError('PLANO_INVALIDO', 'O banco recusou o plano: confira os valores.', 422);
      throw error;
    }
    return data;
  }

  async criarAtendimento({ etapas, createdBy = null }) {
    const { data, error } = await this.supabase.rpc('atendimento_criar', { p_empresa_id: this.empresaId, p_etapas: etapas, p_created_by: createdBy });
    if (error) {
      if (error.code === 'HS412') {
        // 026 (D-058): a escala mudou entre a conferência e a gravação; nada foi gravado.
        throw createAppError('ESCALA_MUDOU', 'A escala mudou enquanto o horário era gravado. Nada ficou reservado: escolha outro horário.', 409);
      }
      if (error.code === 'HS409') {
        let conflitos = [];
        try { conflitos = JSON.parse(error.details || '[]'); } catch (_) { /* detalhe opcional */ }
        throw createAppError('SCHEDULE_CONFLICT', 'Conflito de agenda em uma das etapas.', 409, { conflitos });
      }
      throw error;
    }
    return data;
  }

  async claimGapFillOffer({ unidadeId, slotToken, createdBy = null }) {
    const { data, error } = await this.supabase.rpc('gap_fill_offer_claim', {
      p_empresa_id: this.empresaId, p_unidade_id: unidadeId, p_slot_token: slotToken, p_created_by: createdBy
    });
    if (error) {
      if (['HS409', 'HS412', '23P01', '23505'].includes(error.code)) {
        throw createAppError('SLOT_UNAVAILABLE', 'Horário não está mais disponível', 409);
      }
      if (RPC_AUSENTE.includes(error.code)) throw createAppError('CAPACITY_UNAVAILABLE', 'Capacidade temporariamente indisponível.', 503);
      throw error;
    }
    return data;
  }

  async criarAgendamento({ agendamento, permitirConflito = false, ignorarId = null, createdBy = null }) {
    const { data, error } = await this.supabase.rpc('agendamento_criar', {
      p_empresa_id: this.empresaId,
      p_agendamento: agendamento,
      p_permitir_conflito: !!permitirConflito,
      p_ignorar_id: ignorarId,
      p_created_by: createdBy
    });
    if (error) throw erroDaAgenda(error);
    return data;
  }

  rpcMesclaClientes(nome, parametros) {
    return this.supabase.rpc(nome, parametros);
  }

  // A 037 resolve nome e telefone dentro da transação; 027/031 aceitam o ID já existente.
  async reservarComIdentidade(rpc, parametros, existente) {
    let resposta = await this.supabase.rpc(rpc + '_identidade', parametros);
    if (resposta.error?.code === 'PGRST202' && existente && parametros.p_cliente_id) {
      resposta = await this.supabase.rpc(rpc, parametros);
    }
    return resposta;
  }

  async criarAgendamentoPublico({ numero, clienteId, existente = false, clienteNovo, agendamento, evento }) {
    const { data, error } = await this.reservarComIdentidade('agendamento_publico_criar', {
      p_empresa_id: this.empresaId, p_numero: numero, p_cliente_id: clienteId,
      p_cliente_novo: clienteNovo, p_agendamento: agendamento, p_evento: evento
    }, existente);
    if (error) {
      if (RPC_AUSENTE.includes(error.code)) return null;
      throw erroDaAgenda(error);
    }
    return { agendamento: data.agendamento, clienteId: data.cliente_id, clienteCriado: data.cliente_criado === true, clienteConcorrente: data.cliente_concorrente === true };
  }

  // 027 (D-063): novo horário + original "reagendado" na mesma transação, se o original ainda
  // estiver num dos status de origem (senão AGENDAMENTO_MUDOU). null = banco sem a 027.
  async remarcarAgendamento({ originalId, deStatus, agendamento, permitirConflito = false, createdBy = null }) {
    const { data, error } = await this.supabase.rpc('agendamento_remarcar', {
      p_empresa_id: this.empresaId, p_original_id: originalId, p_de_status: deStatus,
      p_agendamento: agendamento, p_permitir_conflito: !!permitirConflito, p_created_by: createdBy
    });
    if (error) {
      if (RPC_AUSENTE.includes(error.code)) return null;
      throw erroDaAgenda(error);
    }
    return { novo: data.novo, original: data.original };
  }

  // 031 (D-115): visita pública multisserviço (1..4 etapas) + cliente + 1 evento origem_link_publico
  // na mesma transação. null = banco sem a 031.
  async criarAtendimentoPublico({ numero, clienteId, existente = false, clienteNovo, data: dataDia, etapas, dispVersao = null, evento }) {
    const { data, error } = await this.reservarComIdentidade('agendamento_publico_atendimento_criar', {
      p_empresa_id: this.empresaId, p_numero: numero, p_cliente_id: clienteId,
      p_cliente_novo: clienteNovo, p_data: dataDia, p_etapas: etapas,
      p_disp_versao: dispVersao, p_evento: evento
    }, existente);
    if (error) {
      if (RPC_AUSENTE.includes(error.code)) return null;
      throw erroDaAgenda(error);
    }
    return {
      grupoId: data.grupo_id,
      primeiroAgendamentoId: data.primeiro_agendamento_id,
      agendamentos: data.agendamentos || [],
      clienteId: data.cliente_id,
      clienteCriado: data.cliente_criado === true,
      clienteConcorrente: data.cliente_concorrente === true
    };
  }

  // 031 (D-115): confirmar ou cancelar todas as etapas do grupo atomicamente.
  async atualizarStatusGrupo({ grupoId, deStatus, paraStatus, updatedBy = null }) {
    const { data, error } = await this.supabase.rpc('agendamento_grupo_atualizar_status', {
      p_empresa_id: this.empresaId, p_grupo_id: grupoId,
      p_de_status: deStatus, p_para_status: paraStatus, p_updated_by: updatedBy
    });
    if (error) {
      if (RPC_AUSENTE.includes(error.code)) return null;
      throw erroDaAgenda(error);
    }
    return { grupoId: data.grupo_id, agendamentos: data.agendamentos || [] };
  }

  // 031 (D-115): remarcar visita inteira atomicamente, movendo agendamento_acessos se novoExpiraEm informado.
  async remarcarGrupo({ grupoId, deStatus, data: dataDia, etapas, dispVersao = null, novoExpiraEm = null, createdBy = null }) {
    const { data, error } = await this.supabase.rpc('agendamento_grupo_remarcar', {
      p_empresa_id: this.empresaId, p_grupo_id: grupoId, p_de_status: deStatus,
      p_data: dataDia, p_etapas: etapas, p_disp_versao: dispVersao,
      p_novo_expira_em: novoExpiraEm, p_created_by: createdBy
    });
    if (error) {
      if (RPC_AUSENTE.includes(error.code)) return null;
      throw erroDaAgenda(error);
    }
    return {
      grupoId: data.grupo_id,
      primeiroAgendamentoId: data.primeiro_agendamento_id,
      originalPrimeiroId: data.original_primeiro_id,
      novos: data.novos || [],
      originais: data.originais || []
    };
  }

  // 033 (D-096 / D-117): busca indexada de comandas fora da janela vinculadas a agendamentos
  // (por agendamentoId normalizado, agendamentoIds[] agrupado ou PK estável). null = banco sem a 033.
  async comandasPorAgendamentos({ agendamentoIds = [], comandaIds = [], inicio = null, fim = null }) {
    if (!this.supabase || typeof this.supabase.rpc !== 'function') return null;
    const { data, error } = await this.supabase.rpc('comandas_por_agendamentos', {
      p_empresa_id: this.empresaId,
      p_agendamento_ids: agendamentoIds,
      p_comanda_ids: comandaIds,
      p_inicio: inicio,
      p_fim: fim
    });
    if (error) {
      if (RPC_AUSENTE.includes(error.code)) return null;
      throw error;
    }
    return Array.isArray(data) ? data : [];
  }

  // 034 (D-118): conta do cliente final e vínculos verificados de reservas (isolados de B2B).
  async getClienteConta(userId) {
    if (!userId) return null;
    const { data, error } = await this.supabase.from('cliente_contas').select('*').eq('user_id', userId).limit(1);
    if (error) throw error;
    return (data && data[0]) || null;
  }

  async upsertClienteConta({ userId, email = null, nome, whatsapp = undefined, lembretesAtivos = undefined, privacidadeVersao = undefined, privacidadeAceitoEm = undefined }) {
    const existente = await this.getClienteConta(userId);
    const agora = new Date().toISOString();
    if (existente) {
      const patch = { updated_at: agora };
      if (email !== null && email !== undefined) patch.email = email;
      if (nome !== undefined && String(nome).trim()) patch.nome = String(nome).trim().slice(0, 120);
      if (whatsapp !== undefined) patch.whatsapp = whatsapp ? String(whatsapp).trim().slice(0, 30) : null;
      if (lembretesAtivos !== undefined) patch.lembretes_ativos = Boolean(lembretesAtivos);
      if (privacidadeVersao !== undefined) patch.privacidade_versao = privacidadeVersao;
      if (privacidadeAceitoEm !== undefined) patch.privacidade_aceito_em = privacidadeAceitoEm;
      const { data, error } = await this.supabase.from('cliente_contas').update(patch).eq('user_id', userId).select('*').single();
      if (error) throw error;
      return data;
    }
    const nomeFinal = String(nome || (email ? email.split('@')[0] : 'Cliente')).trim().slice(0, 120) || 'Cliente';
    const row = {
      user_id: userId,
      email: email || null,
      nome: nomeFinal,
      whatsapp: whatsapp ? String(whatsapp).trim().slice(0, 30) : null,
      lembretes_ativos: lembretesAtivos !== undefined ? Boolean(lembretesAtivos) : true,
      privacidade_versao: privacidadeVersao || null,
      privacidade_aceito_em: privacidadeAceitoEm || null,
      ativo: true,
      created_at: agora,
      updated_at: agora
    };
    const { data, error } = await this.supabase.from('cliente_contas').upsert(row, { onConflict: 'user_id' }).select('*').single();
    if (error) throw error;
    return data;
  }

  async listVinculosCliente(userId, empresaId = null) {
    if (!userId) return [];
    let query = this.supabase.from('cliente_reservas_vinculos')
      .select('*')
      .eq('user_id', userId)
      .order('vinculado_em', { ascending: false })
      .order('id', { ascending: true });
    if (empresaId) query = query.eq('empresa_id', empresaId);
    const { data, error } = await query;
    if (error) throw error;
    return data || [];
  }

  async vincularReservaCliente({ userId, clienteId, agendamentoId, grupoId = null, origem = 'sessao_autenticada' }) {
    if (!this.empresaId) throw createAppError('TENANT_CONTEXT_MISSING', 'Contexto de tenant ausente.', 500);
    const { data: exist, error: errE } = await this.supabase
      .from('cliente_reservas_vinculos').select('*').eq('agendamento_id', agendamentoId).limit(1);
    if (errE) throw errE;
    if (exist && exist[0]) {
      if (exist[0].user_id === userId) return { vinculado: false, jaVinculado: true, row: exist[0] };
      throw createAppError('TOKEN_JA_VINCULADO', 'Esta reserva já está vinculada a outra conta.', 409);
    }
    const { data, error } = await this.supabase.from('cliente_reservas_vinculos').insert({
      empresa_id: this.empresaId,
      unidade_id: null,
      user_id: userId,
      cliente_id: clienteId,
      agendamento_id: agendamentoId,
      grupo_id: grupoId || null,
      origem
    }).select('*').single();
    if (error) {
      if (error.code === '23505') throw createAppError('TOKEN_JA_VINCULADO', 'Esta reserva já está vinculada a outra conta.', 409);
      throw error;
    }
    return { vinculado: true, jaVinculado: false, row: data };
  }

  async vincularAcessoPorToken(userId, tokenHash) {
    if (!userId || typeof tokenHash !== 'string' || !/^[0-9a-f]{64}$/.test(tokenHash)) {
      return { encontrado: false, vinculados: 0, ja_vinculados: 0 };
    }
    const { data, error } = await this.supabase.rpc('cliente_vincular_acesso_por_token', {
      p_user_id: userId,
      p_token_hash: tokenHash
    });
    if (error) {
      if (RPC_AUSENTE.includes(error.code)) {
        throw createAppError('CLIENT_AUTH_MIGRATION_REQUIRED', 'Recurso de conta cliente indisponível: aplique a migration 034.', 503);
      }
      if (error.code === 'HS409') throw createAppError('TOKEN_JA_VINCULADO', 'Esta reserva já está vinculada a outra conta.', 409);
      if (error.code === 'HS403') throw createAppError('CONTA_CLIENTE_INATIVA', 'Conta de cliente inativa.', 403);
      throw error;
    }
    return data || { encontrado: false, vinculados: 0, ja_vinculados: 0 };
  }
}

// Função que ainda não existe no banco (migration não aplicada): PostgREST ou Postgres.
const RPC_AUSENTE = ['PGRST202', '42883'];

// Erros das RPCs de agenda (008/026/027) → erro da API. Antes da D-063 o HS412 de
// agendamento_criar saía como 500: só o espelho em memória traduzia.
function erroDaAgenda(error) {
  if (error.code === 'HS409') {
    let conflitos = [];
    try { conflitos = JSON.parse(error.details || '[]'); } catch (_) { /* detalhe opcional */ }
    return createAppError('SCHEDULE_CONFLICT', 'Conflito de agenda para o profissional neste horário.', 409, { conflitos });
  }
  if (error.code === 'HS412') return createAppError('ESCALA_MUDOU', 'A escala mudou enquanto o horário era gravado. Nada ficou reservado: escolha outro horário.', 409);
  if (error.code === 'HS410') return createAppError('AGENDAMENTO_MUDOU', 'Este horário mudou enquanto você remarcava (outra pessoa alterou). Nada foi gravado: confira e tente de novo.', 409);
  return error;
}

module.exports = { CHAVES_SEM_ID, SupabaseRepository, mapEstornoError, mapCancelamentoError, mapInsertError, erroDaAgenda };
