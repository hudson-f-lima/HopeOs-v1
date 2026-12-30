// Backend em memória para testes e dev: substitui o acesso ao Supabase do
// SupabaseRepository mantendo as regras que vivem no banco (tenant no insert,
// conflito atômico de agenda, autoria nos wrappers). NUNCA usar em produção.
const { randomUUID } = require('crypto');
const { SupabaseRepository, mapCancelamentoError, mapInsertError } = require('../repositories/SupabaseRepository');
const { findScheduleConflicts } = require('../engines/ScheduleEngine');
const { disponibilidadeRecursoDoDia, cabe } = require('../engines/DisponibilidadeEngine');
const { timeToMinutes } = require('../engines/ScheduleEngine');
const { createAppError } = require('../errors');
const { getIdentityStore } = require('../auth/identityStore');
const clock = require('../config/clock');
const { agendamentosDoCheckout, comandoIdDoAgendamento, conflitoComandaDoAgendamento } = require('../services/CheckoutReplay');
const { cicloDe, diasEntre, historicoDoCiclo } = require('../engines/AssinaturaCicloEngine');
const { calcularEstorno } = require('../engines/EstornoEngine');
const { resolvePublicBookingClient } = require('../growth/clientIdentityResolver');
const { setMemoryFotoStore } = require('../services/ProfissionalFotoStorage');
const { setMemoryLogoStore } = require('../services/EmpresaLogoStorage');

// JSON com chaves ordenadas: o "hash" do pedido não depende da ordem das chaves (como o jsonb).
const canonico = v => Array.isArray(v) ? `[${v.map(canonico).join(',')}]`
  : (v && typeof v === 'object') ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonico(v[k])}`).join(',')}}`
  : JSON.stringify(v);

function installMemoryBackend(seed = {}) {
  // Trocar a base de memória equivale a uma mutação; não reutilize respostas da base anterior.
  for (const empresa of seed.empresas || []) require('../middleware/painelCache').cachePainel.invalidar(empresa.id);
  const db = { autoria_eventos: [], ...seed };
  setMemoryFotoStore(new Map());
  setMemoryLogoStore(new Map());
  const rows = t => (db[t] = db[t] || []);
  const match = (row, filters) => Object.entries(filters).every(([k, v]) => v === undefined || v === null || v === '' || String(row[k]) === String(v));
  const P = SupabaseRepository.prototype;
  // Guarda do fechamento de caixa (rascunho do PR #236). Só existe se o teste declarar `caixa_intencoes`; sem ela,
  // como no banco de hoje, cancelar falha fechado.
  const guardaDoCaixa = Array.isArray(db.caixa_intencoes);
  const recusaDoBanco = message => Object.assign(new Error(message), { code: 'P0001' });
  const pedidoDoCaixa = (data, contado, fundo, observacao) => JSON.stringify([String(data), contado, fundo, (observacao || '').trim() || null]);
  // Um só desfecho por chave: quem registra primeiro decide.
  function registrarIntencao(empresaId, chave, estado, actorId, pedido) {
    let i = db.caixa_intencoes.find(x => x.empresa_id === empresaId && x.chave === chave);
    if (!i) db.caixa_intencoes.push(i = { empresa_id: empresaId, operacao: 'fechamento', chave, estado, actor_id: actorId, pedido });
    return i;
  }
  P.cancelarFechamentoCaixa = async function ({ actorId, chave, data, contado, fundo, observacao }) {
    if (!guardaDoCaixa) throw mapCancelamentoError({ code: 'PGRST202' });
    const vinculos = await getIdentityStore().listMembershipsByUser(actorId);
    if (!vinculos.some(v => v.empresa_id === this.empresaId && v.status === 'ativo')) throw mapCancelamentoError(recusaDoBanco('ATOR_SEM_VINCULO'));
    const pedido = pedidoDoCaixa(data, contado, fundo, observacao);
    const i = registrarIntencao(this.empresaId, chave, 'CANCELADA', actorId, pedido);
    if (i.actor_id !== actorId || i.pedido !== pedido) throw mapCancelamentoError(recusaDoBanco('INTENCAO_DIVERGENTE'));
    return i.estado;
  };
  P.rpcMesclaClientes = require('./memoriaMesclaClientes').criarRpcMesclaClientes(db);

  // `campos` como no PostgREST (D-071): só as colunas pedidas voltam. Sem isto, um motor que lê uma
  // coluna esquecida no select passa nos testes com o banco em memória e erra em produção.
  const projetar = campos => {
    if (!campos || campos === '*') return r => r;
    const lista = String(campos).split(',').map(c => c.trim()).filter(Boolean);
    return r => Object.fromEntries(lista.flatMap(c => {
      if (c === 'agendamento_checkout:snapshot->request->raw->agendamentoId::text') {
        return [['agendamento_checkout', JSON.stringify(r.snapshot?.request?.raw?.agendamentoId) ?? null]];
      }
      if (c === 'agendamentos_checkout:snapshot->request->raw->agendamentoIds::text') {
        return [['agendamentos_checkout', JSON.stringify(r.snapshot?.request?.raw?.agendamentoIds) ?? null]];
      }
      const centsColumn = /^([a-z_]+_cents)::text$/.exec(c)?.[1];
      if (centsColumn && Object.hasOwn(r, centsColumn)) {
        return [[centsColumn, r[centsColumn] == null ? null : String(r[centsColumn])]];
      }
      return Object.hasOwn(r, c) ? [[c, r[c]]] : [];
    }));
  };
  // Fixtures de versões anteriores podem trazer somente o recibo histórico.
  if (!db.checkout_agendamentos_046) {
    db.checkout_agendamentos_046 = [];
    const agendas = new Map((db.agendamentos || []).map(a => [a.empresa_id + '/' + a.id, a]));
    const chavesLegadas = new Map();
    for (const c of db.comandos || []) {
      let ids = agendamentosDoCheckout(c.snapshot?.request?.raw);
      if (!ids.length && c.id?.[14] === '8') {
        if (!chavesLegadas.has(c.empresa_id)) {
          const doTenant = (db.agendamentos || []).filter(a => a.empresa_id === c.empresa_id);
          chavesLegadas.set(c.empresa_id, new Map(doTenant.map(a => [comandoIdDoAgendamento(c.empresa_id, a.id), a.id])));
        }
        const agendaId = chavesLegadas.get(c.empresa_id).get(c.id);
        ids = agendaId ? [agendaId] : [];
      }
      for (const id of ids) {
        const ag = agendas.get(c.empresa_id + '/' + id);
        db.checkout_agendamentos_046.push({ empresa_id: c.empresa_id, agendamento_id: id, comando_id: c.id, unidade_id: ag?.unidade_id ?? null });
      }
    }
  }
  P.list = async function (t, f = {}, { campos, inicio, fim, comandoIds, ids, clienteIds, agendamentoIds, vinculosAgenda, foraPeriodo, duracaoMaiorQue, limite, ordem, unidadeIds, incluirSemUnidade } = {}) {
    let comandosVinculados;
    if (vinculosAgenda) {
      const agendas = new Set(vinculosAgenda.map(v => v.agendaId));
      comandosVinculados = new Set();
      for (const x of rows('checkout_agendamentos_046')) {
        if (x.empresa_id === this.empresaId && agendas.has(x.agendamento_id)) comandosVinculados.add(x.comando_id);
      }
    }
    return rows(t).filter(r => match(r, f) && (!unidadeIds || (r.unidade_id ? unidadeIds.includes(r.unidade_id) : !!incluirSemUnidade)) && (!inicio || r.data >= inicio) && (!fim || r.data <= fim)
      && (!comandoIds || comandoIds.includes(r.comando_id)) && (!ids || ids.includes(r.id))
      && (!clienteIds || clienteIds.includes(r.cliente_id)) && (!agendamentoIds || agendamentoIds.includes(r.agendamento_id))
      && (duracaoMaiorQue === undefined || r.duracao_min > duracaoMaiorQue)
      && (!foraPeriodo || r.data < foraPeriodo.inicio || r.data > foraPeriodo.fim)
      && (!comandosVinculados || (r.empresa_id === this.empresaId && comandosVinculados.has(r.id)))).sort((a, b) => {
        for (const item of (Array.isArray(ordem) ? ordem : ordem ? [ordem] : [])) {
          const coluna = typeof item === 'string' ? item : item.coluna;
          const comparacao = String(a[coluna] || '').localeCompare(String(b[coluna] || ''));
          if (comparacao) return typeof item === 'object' && item.ascending === false ? -comparacao : comparacao;
        }
        return 0;
      }).slice(0, limite).map(projetar(campos));
  };
  P.contarDesde = async function (t, f = {}, coluna, desde) {
    const limite = new Date(desde).getTime();
    return rows(t).filter(r => match(r, f) && r[coluna] && new Date(r[coluna]).getTime() >= limite).length;
  };
  P.listPagamentosDasComandas = async function (ids) {
    const set = new Set(ids || []);
    return rows('comando_pagamentos').filter(r => r.empresa_id === this.empresaId && set.has(r.comando_id));
  };
  P.listDasComandas = async function (t, ids, campos) {
    const set = new Set(ids || []);
    return rows(t).filter(r => r.empresa_id === this.empresaId && set.has(r.comando_id)).map(projetar(campos));
  };
  P.getByIdScoped =async function (t, id) { return rows(t).find(r => r.id === id && r.empresa_id === this.empresaId) || null; };
  // Espelho do gatilho trg_assinatura_cobranca_regra (029, D-098): ao virar "paga", a cobrança grava a
  // regra do plano e a taxa da forma vigentes; depois de paga, esses campos (e estado e forma) não mudam.
  const REGRA_029 = ['comissao_regra', 'comissao_percentual', 'comissao_fixa_centavos', 'taxa_pct', 'taxa_fixa_centavos', 'regra_gravada_em', 'regra_origem'];
  function regra029(novo, anterior) {
    if (anterior && anterior.estado === 'paga') {
      if ([...REGRA_029, 'estado', 'forma'].some(c => (novo[c] ?? null) !== (anterior[c] ?? null))) {
        const err = new Error('assinatura_cobrancas: a regra gravada de uma cobrança paga não muda (D-098)'); err.code = '55000'; throw err;
      }
      return novo;
    }
    if (novo.estado !== 'paga') { for (const c of REGRA_029) novo[c] = null; return novo; }
    const a = rows('assinaturas').find(x => x.id === novo.assinatura_id) || {};
    const plano = rows('assinatura_planos').find(x => x.id === a.plano_id) || {};
    const forma = rows('formas_pagamento').find(x => x.empresa_id === novo.empresa_id && x.code === novo.forma);
    return Object.assign(novo, {
      comissao_regra: plano.comissao_regra ?? null, comissao_percentual: plano.comissao_percentual ?? null, comissao_fixa_centavos: plano.comissao_fixa_centavos ?? null,
      taxa_pct: forma ? forma.taxa_pct : null, taxa_fixa_centavos: forma ? forma.taxa_fixa_centavos : null,
      regra_gravada_em: new Date().toISOString(), regra_origem: 'pagamento'
    });
  }
  function insert(t, p) {
    if (!this.empresaId) throw createAppError('TENANT_CONTEXT_MISSING', 'Contexto de tenant ausente.', 500);
    const { empresa_id, empresaId, ...rest } = p;
    const row = { id: p.id || randomUUID(), ...rest, empresa_id: this.empresaId };
    // Chaves únicas do banco que os gates precisam sentir (020: lembrete e endpoint de push; 010: tentativa do caixa).
    const UNICAS = { gap_fill_offers: ['slot_token'], agendamento_lembretes: ['agendamento_id', 'tipo', 'canal'], agendamento_push: ['endpoint_hash'], assinatura_cobrancas: ['assinatura_id', 'ciclo_inicio'], caixa_ajustes: ['empresa_id', 'idempotency_key'], caixa_fechamentos: ['empresa_id', 'idempotency_key'] };
    const guardado = guardaDoCaixa && t === 'caixa_fechamentos';
    if (guardado && db.caixa_intencoes.some(i => i.empresa_id === row.empresa_id && i.chave === row.idempotency_key && i.estado === 'CANCELADA')) {
      throw mapInsertError(t, recusaDoBanco('INTENCAO_CANCELADA'));
    }
    if (UNICAS[t] && rows(t).some(r => UNICAS[t].every(c => r[c] === row[c]))) {
      const err = new Error(`duplicate key value violates unique constraint on ${t}`); err.code = '23505'; throw err;
    }
    if (t === 'assinatura_cobrancas') regra029(row, null);
    if (guardado) registrarIntencao(row.empresa_id, row.idempotency_key, 'EFETIVADA', row.actor_id, pedidoDoCaixa(row.data, row.contado_dinheiro_centavos, row.fundo_troco_centavos, row.observacao));
    rows(t).push(row);
    return row;
  }
  P.insert = async function (t, p) { return insert.call(this, t, p); };
  P.insertScoped = P.insert;
  P.deleteScoped = async function (t, id) {
    const i = rows(t).findIndex(r => r.id === id && r.empresa_id === this.empresaId);
    if (i >= 0) rows(t).splice(i, 1);
  };
  function validarRecursoReservado(repo, agendamento, ignorarId) {
    if (agendamento.resource_id && !['cancelado', 'no_show', 'reagendado'].includes(agendamento.status)) {
      const recurso = rows('unit_resources').find(r => r.id === agendamento.resource_id
        && r.empresa_id === repo.empresaId && r.unidade_id === agendamento.unidade_id && r.ativo !== false);
      const unidade = rows('unidades').find(u => u.id === agendamento.unidade_id
        && u.empresa_id === repo.empresaId && u.ativo !== false);
      if (!recurso || !unidade) throw createAppError('RESOURCE_NOT_FOUND', 'Recurso indisponível nesta unidade.', 404);
      const inicio = timeToMinutes(agendamento.horario);
      const duracao = Number(agendamento.duracao_min);
      const livres = disponibilidadeRecursoDoDia({
        data: agendamento.data, recurso, empresaId: repo.empresaId,
        periodos: [{ start: inicio, end: inicio + duracao }],
        agendamentos: rows('agendamentos').filter(a => a.id !== ignorarId)
      });
      if (!cabe(livres, inicio, duracao)) {
        throw createAppError('SCHEDULE_CONFLICT', 'Horário não está mais disponível', 409);
      }
    }
  }

  // Espelho do gatilho 042 no update: mudar horário, duração ou profissional não passa por cima de
  // outro atendimento; etapas da mesma visita não contam o intervalo entre atendimentos.
  function validarProfissionalLivre(repo, atual, novo) {
    const inativo = a => ['cancelado', 'no_show', 'reagendado'].includes(a.status);
    if (inativo(novo) || !novo.profissional_id) return;
    if (!inativo(atual) && ['profissional_id', 'data', 'horario', 'duracao_min'].every(c => atual[c] === novo[c])) return;
    const mesmaVisita = a => Boolean(novo.grupo_id) && a.grupo_id === novo.grupo_id;
    const outros = rows('agendamentos').filter(a => a.empresa_id === repo.empresaId);
    const buffer = Number((rows('empresas').find(e => e.id === repo.empresaId) || {}).buffer_min) || 0;
    const agendamento = { id: novo.id, profissionalId: novo.profissional_id, data: novo.data, horario: novo.horario, duracaoMin: novo.duracao_min };
    if (findScheduleConflicts({ agendamento, existing: outros.filter(mesmaVisita), bufferMin: 0 }).length
      || findScheduleConflicts({ agendamento, existing: outros.filter(a => !mesmaVisita(a)), bufferMin: buffer }).length) {
      throw createAppError('SCHEDULE_CONFLICT', 'Conflito de agenda para o profissional neste horário.', 409, { conflitos: [] });
    }
  }

  P.updateScoped = async function (t, id, p) {
    const row = rows(t).find(r => r.id === id && r.empresa_id === this.empresaId);
    if (!row) { const err = new Error('0 rows'); err.code = 'PGRST116'; throw err; }
    if (t === 'assinatura_cobrancas') return Object.assign(row, regra029({ ...row, ...p }, row));
    if (t === 'agendamentos') {
      const candidato = { ...row, ...p };
      const mudouCapacidade = ['empresa_id', 'unidade_id', 'resource_id', 'data', 'horario', 'duracao_min', 'status']
        .some(campo => candidato[campo] !== row[campo]);
      if (mudouCapacidade) validarRecursoReservado(this, candidato, row.id);
      validarProfissionalLivre(this, row, candidato);
    }
    return Object.assign(row, p);
  };
  P.update = P.updateScoped;
  P.atualizarStatusSe = async function (t, id, deStatus, p) {
    const atualizar = () => {
      const row = rows(t).find(r => r.id === id && r.empresa_id === this.empresaId && deStatus.includes(r.status));
      return row ? Object.assign(row, p) : null;
    };
    // A RPC 042 segura a linha da espera até confirmar a reserva.
    return t === 'waitlist_entries' ? comReservaAtomica(this, atualizar) : atualizar();
  };
  P.atualizarStatusAgendamentoSe = async function (id, deStatus, p, atendimento) {
    const row = rows('agendamentos').find(r => r.id === id && r.empresa_id === this.empresaId && deStatus.includes(r.status));
    if (atendimento && row && (row.profissional_id !== atendimento.profissional_id || (row.cliente_id ?? null) !== atendimento.cliente_id)) return null;
    return row ? Object.assign(row, p) : null;
  };

  P.empresaOnlinePorSlug = async function (slug) {
    if (typeof slug !== 'string' || !slug) return null;
    const row = rows('empresas').find(e => e.online_slug === slug);
    return row ? { id: row.id, online_ativo: row.online_ativo === true } : null;
  };
  P.eventosAgendaDesde = async function (tipo, desdeIso, limite = 100) {
    return rows('agendamento_eventos')
      .filter(e => e.empresa_id === this.empresaId && e.tipo === tipo && String(e.created_at || '') >= desdeIso)
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, limite);
  };
  P.acessoPorTokenHash = async function (hash) {
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return null;
    return rows('agendamento_acessos').find(a => a.token_hash === hash) || null;
  };
  P.updateEmpresa = async function (patch) {
    const row = rows('empresas').find(r => r.id === this.empresaId);
    if (!row) { const err = new Error('0 rows'); err.code = 'PGRST116'; throw err; }
    const { id, empresa_id, ...safe } = patch;
    // Índice único do slug do link público (migration 016).
    if (safe.online_slug && rows('empresas').some(e => e.id !== this.empresaId && e.online_slug === safe.online_slug)) {
      const err = new Error('duplicate key value violates unique constraint "ux_empresas_online_slug"'); err.code = '23505'; throw err;
    }
    return Object.assign(row, safe);
  };
  P.createFormaPagamento = async function (payload) {
    if (rows('formas_pagamento').some(f => f.empresa_id === this.empresaId && f.code === payload.code)) {
      throw createAppError('PAYMENT_METHOD_ALREADY_EXISTS', `Forma de pagamento ja existe: ${payload.code}`, 409, { code: payload.code });
    }
    const row = { ...payload, empresa_id: this.empresaId };
    rows('formas_pagamento').push(row);
    return row;
  };
  P.updateFormaPagamento = async function (code, payload) {
    const row = rows('formas_pagamento').find(f => f.empresa_id === this.empresaId && f.code === code);
    if (!row) { const err = new Error('0 rows'); err.code = 'PGRST116'; throw err; }
    return Object.assign(row, payload);
  };
  P.replaceProfissionalServicos = async function (profissionalId, servicoIds) {
    db.profissional_servicos = rows('profissional_servicos').filter(v => !(v.empresa_id === this.empresaId && v.profissional_id === profissionalId))
      .concat(servicoIds.map(servico_id => ({ empresa_id: this.empresaId, profissional_id: profissionalId, servico_id })));
    return { profissionalId, servicoIds, total: servicoIds.length };
  };
  P.setProfissionalServicoOverride = async function (profissionalId, servicoId, payload) {
    const prof = rows('profissionais').find(p => p.id === profissionalId && p.empresa_id === this.empresaId);
    if (!prof) throw createAppError('PROFESSIONAL_NOT_FOUND', 'Profissional não encontrado.', 422);
    const overrides = { ...(prof.overrides || {}) };
    if (payload.remover) delete overrides[servicoId]; else overrides[servicoId] = payload.override;
    prof.overrides = overrides;
    return { profissionalId, servicoId, overrides };
  };
  // Espelho do assinatura_plano_salvar (021): nome único entre ativos, tudo ou nada.
  P.salvarPlanoAssinatura = async function ({ planoId, plano, itens, profissionais = [], actorId }) {
    const chave = n => String(n || '').trim().toLowerCase();
    const ativos = rows('assinatura_planos').filter(p => p.empresa_id === this.empresaId && !p.arquivado_em && p.id !== planoId);
    if (ativos.some(p => chave(p.nome) === chave(plano.nome))) throw createAppError('PLANO_NOME_DUPLICADO', 'Já existe um plano ativo com esse nome.', 409);
    const agora = clock.agora().toISOString();
    let alvo;
    if (planoId) {
      alvo = rows('assinatura_planos').find(p => p.id === planoId && p.empresa_id === this.empresaId && !p.arquivado_em);
      if (!alvo) throw createAppError('PLANO_NAO_ENCONTRADO', 'Plano não encontrado.', 404);
      Object.assign(alvo, plano, { updated_at: agora, updated_by: actorId });
    } else {
      alvo = { id: randomUUID(), empresa_id: this.empresaId, ...plano, arquivado_em: null, created_at: agora, created_by: actorId, updated_at: agora, updated_by: actorId };
      rows('assinatura_planos').push(alvo);
    }
    db.assinatura_plano_itens = rows('assinatura_plano_itens').filter(i => i.plano_id !== alvo.id)
      .concat(itens.map(i => ({ id: randomUUID(), empresa_id: this.empresaId, plano_id: alvo.id, ...i, created_by: actorId })));
    db.assinatura_plano_profissionais = rows('assinatura_plano_profissionais').filter(x => x.plano_id !== alvo.id)
      .concat(profissionais.map(id => ({ plano_id: alvo.id, profissional_id: id, empresa_id: this.empresaId, created_by: actorId })));
    return alvo.id;
  };
  // Espelho do atendimento_criar (019): confere todas as etapas antes de gravar qualquer uma.
  P.criarAtendimento = async function ({ etapas, createdBy }) {
    const empresa = rows('empresas').find(e => e.id === this.empresaId) || {};
    const bufferMin = Number(empresa.buffer_min) || 0;
    const min = h => { const [a, b] = String(h).slice(0, 5).split(':').map(Number); return a * 60 + b; };
    const ativos = rows('agendamentos').filter(a => a.empresa_id === this.empresaId && !['cancelado', 'no_show', 'reagendado'].includes(a.status));
    const novas = [];
    etapas.forEach((e, i) => {
      const ini = min(e.horario); const fim = ini + Number(e.duracao_min);
      const fora = ativos.some(a => a.profissional_id === e.profissional_id && String(a.data) === e.data && min(a.horario) < fim + bufferMin && ini < min(a.horario) + Number(a.duracao_min || 30) + bufferMin);
      const dentro = novas.some(n => n.profissional_id === e.profissional_id && n.ini < fim && ini < n.fim);
      if (fora || dentro) throw createAppError('SCHEDULE_CONFLICT', 'Conflito de agenda em uma das etapas.', 409, { conflitos: [{ etapa: i + 1 }] });
      novas.push({ ...e, ini, fim });
    });
    const grupoId = randomUUID();
    const agendamentos = [];
    for (const [i, e] of etapas.entries()) agendamentos.push(await this.insert('agendamentos', { ...e, status: 'agendado', grupo_id: grupoId, grupo_seq: i + 1, created_by: createdBy }));
    return { grupo_id: grupoId, agendamentos };
  };
  const versaoDisp = empresaId => rows('disponibilidade_eventos').filter(e => e.empresa_id === empresaId && e.seq).reduce((m, e) => Math.max(m, e.seq), 0);
  P.versaoDisponibilidade = async function () { return versaoDisp(this.empresaId); };
  P.criarAgendamento = async function ({ agendamento: comVersao, permitirConflito, ignorarId, createdBy }) {
    // Espelho da 026: versão da escala lida antes de conferir; mudou → nada é gravado.
    const { disp_versao: versao, ...agendamento } = comVersao;
    if (versao !== undefined && versao !== null && Number(versao) !== versaoDisp(this.empresaId)) {
      throw createAppError('ESCALA_MUDOU', 'A escala mudou enquanto o horário era gravado. Nada ficou reservado: escolha outro horário.', 409);
    }
    validarRecursoReservado(this, agendamento, ignorarId);
    if (!permitirConflito) {
      const empresa = rows('empresas').find(e => e.id === this.empresaId) || {};
      const conflitos = findScheduleConflicts({
        agendamento: { id: ignorarId, profissionalId: agendamento.profissional_id, data: agendamento.data, horario: agendamento.horario, duracaoMin: agendamento.duracao_min },
        existing: rows('agendamentos').filter(a => a.empresa_id === this.empresaId),
        bufferMin: Number(empresa.buffer_min) || 0
      });
      if (conflitos.length) {
        throw createAppError('SCHEDULE_CONFLICT', 'Conflito de agenda para o profissional neste horário.', 409, {
          conflitos: conflitos.map(c => ({ id: c.id, horario: c.horario, duracaoMin: c.duracao_min, status: c.status }))
        });
      }
    }
    return this.insert('agendamentos', { ...agendamento, created_by: createdBy });
  };
  // Serializa as duas reservas públicas de uma empresa, incluindo criação de cliente,
  // slots e evento. Falha parcial desfaz apenas as linhas criadas nesta chamada.
  const reservasPendentes = new Map();
  function comReservaAtomica(repo, gravar) {
    const anterior = reservasPendentes.get(repo.empresaId) || Promise.resolve();
    const atual = anterior.catch(() => {}).then(gravar);
    reservasPendentes.set(repo.empresaId, atual);
    return atual.finally(() => {
      if (reservasPendentes.get(repo.empresaId) === atual) reservasPendentes.delete(repo.empresaId);
    });
  }

  P.claimGapFillOffer = async function ({ unidadeId, slotToken, createdBy = null }) {
    return comReservaAtomica(this, async () => {
      const falha = () => createAppError('SLOT_UNAVAILABLE', 'Horário não está mais disponível', 409);
      const oferta = rows('gap_fill_offers').find(o => o.empresa_id === this.empresaId && o.unidade_id === unidadeId && o.slot_token === slotToken);
      const agora = clock.agora().getTime();
      if (!oferta || oferta.status !== 'open' || !Number.isSafeInteger(oferta.disp_versao) || oferta.disp_versao < 0
        || !Number.isInteger(oferta.duracao_min) || oferta.duracao_min <= 0 || oferta.duracao_min > 480 || !Number.isFinite(Date.parse(oferta.expires_at)) || Date.parse(oferta.expires_at) <= agora) throw falha();
      const espera = rows('waitlist_entries').find(e => e.id === oferta.waitlist_entry_id && e.empresa_id === this.empresaId && e.unidade_id === unidadeId);
      const profissional = rows('profissionais').find(p => p.id === oferta.profissional_id && p.empresa_id === this.empresaId && p.ativo !== false);
      const unidade = rows('unidades').find(u => u.id === unidadeId && u.empresa_id === this.empresaId && u.ativo !== false);
      const recurso = oferta.resource_id && rows('unit_resources').find(r => r.id === oferta.resource_id && r.empresa_id === this.empresaId && r.unidade_id === unidadeId && r.ativo !== false);
      const servico = espera && rows('servicos').find(s => s.id === espera.servico_id && s.empresa_id === this.empresaId && s.ativo !== false);
      if (!espera || espera.status !== 'ativa' || !profissional || !unidade || !servico || (oferta.resource_id && !recurso)
        || (espera.profissional_id && espera.profissional_id !== profissional.id)) throw falha();
      const { scheduledDateTime } = require('../engines/insights/retention');
      const inicio = scheduledDateTime(oferta, 'America/Sao_Paulo')?.getTime();
      if (!inicio || inicio < Date.parse(espera.janela_inicio) || inicio + oferta.duracao_min * 60000 > Date.parse(espera.janela_fim)) throw falha();
      let reserva;
      try {
        reserva = await this.criarAgendamento({ agendamento: {
          cliente_id: espera.cliente_id, servico_id: espera.servico_id, profissional_id: oferta.profissional_id,
          unidade_id: unidadeId, resource_id: oferta.resource_id || null, data: oferta.data, horario: oferta.horario,
          duracao_min: oferta.duracao_min, valor_centavos: servico.valor_centavos || 0,
          disp_versao: oferta.disp_versao, status: 'agendado'
        }, createdBy });
        if (Date.parse(oferta.expires_at) <= clock.agora().getTime()) throw falha();
        Object.assign(oferta, { status: 'claimed', claimed_at: clock.agora().toISOString(), claimed_agendamento_id: reserva.id });
        espera.status = 'atendida';
        return reserva;
      } catch (error) {
        if (reserva) {
          const pos = rows('agendamentos').findIndex(a => a.id === reserva.id);
          if (pos >= 0) rows('agendamentos').splice(pos, 1);
        }
        if (error.statusCode === 409 || ['HS409', 'HS412', '23P01'].includes(error.code)) throw falha();
        throw error;
      }
    });
  };

  function desfazerReserva(clienteCriado, agendamentos) {
    for (const ag of agendamentos) {
      const pos = rows('agendamentos').indexOf(ag);
      if (pos >= 0) rows('agendamentos').splice(pos, 1);
    }
    const pos = rows('clientes').indexOf(clienteCriado);
    if (pos >= 0) rows('clientes').splice(pos, 1);
  }

  function prepararCliente(repo, numero, clienteId, clienteNovo) {
    const clientes = rows('clientes');
    const escolha = resolvePublicBookingClient(clientes, repo.empresaId, numero, clienteNovo.nome);
    const proposto = clientes.find(c => c.id === clienteId);
    if (!clienteId || escolha.recusado || (proposto && proposto.id !== escolha.clienteId)) {
      throw createAppError('HS422', 'Identidade indisponível.', 422);
    }
    const criado = !escolha.existente;
    const cli = criado ? insert.call(repo, 'clientes', {
      id: clienteId, nome: clienteNovo.nome, whatsapp: numero, ativo: true,
      shared_phone_family: escolha.ativos.length > 0,
      observacoes: clienteNovo.observacoes || null, created_by: null
    }) : escolha.ativos.find(c => c.id === escolha.clienteId);
    return { cli, criado, concorrente: !criado && cli.id !== clienteId, familia: criado ? escolha.ativos : [] };
  }

  P.criarAgendamentoPublico = async function ({ numero, clienteId, clienteNovo, agendamento, evento }) {
    return comReservaAtomica(this, async () => {
      const { cli, criado, concorrente, familia } = prepararCliente(this, numero, clienteId, clienteNovo);
      let ag;
      try {
        ag = await this.criarAgendamento({ agendamento: { ...agendamento, cliente_id: cli.id }, permitirConflito: false, ignorarId: null, createdBy: null });
        const payload = { ...(evento.payload || {}), ...(concorrente ? { dedup: 'existente_concorrente' } : {}) };
        await this.insert('agendamento_eventos', { agendamento_id: ag.id, tipo: evento.tipo, payload, created_at: evento.created_at || new Date().toISOString() });
      } catch (err) {
        desfazerReserva(criado ? cli : null, ag ? [ag] : []);
        throw err;
      }
      for (const titular of familia) titular.shared_phone_family = true;
      return { agendamento: ag, clienteId: cli.id, clienteCriado: criado, clienteConcorrente: concorrente };
    });
  };
  P.remarcarAgendamento = async function ({ originalId, deStatus, agendamento, permitirConflito = false, createdBy = null }) {
    const orig = rows('agendamentos').find(a => a.id === originalId && a.empresa_id === this.empresaId);
    if (!orig) throw new Error('agendamento nao encontrado');
    if (!deStatus.includes(orig.status)) throw createAppError('AGENDAMENTO_MUDOU', 'Este horário mudou enquanto você remarcava (outra pessoa alterou). Nada foi gravado: confira e tente de novo.', 409);
    const novo = await this.criarAgendamento({ agendamento, permitirConflito, ignorarId: originalId, createdBy });
    Object.assign(orig, { status: 'reagendado', updated_at: new Date().toISOString(), updated_by: createdBy });
    return { novo, original: orig };
  };
  // Espelho da 031 (D-115): visita pública multisserviço (1..4 etapas) + cliente + 1 evento.
  const validarConflitoGrupo = (empresaId, dataDia, etapas, ignorarIds = []) => {
    const empresa = rows('empresas').find(e => e.id === empresaId) || {};
    const bufferMin = Number(empresa.buffer_min) || 0;
    const min = h => { const [a, b] = String(h).slice(0, 5).split(':').map(Number); return a * 60 + b; };
    const ignorar = new Set(ignorarIds);
    const ativos = rows('agendamentos').filter(a => a.empresa_id === empresaId && !ignorar.has(a.id) && !['cancelado', 'no_show', 'reagendado'].includes(a.status));
    const novas = [];
    let fimAnt = null;
    const servs = new Set();
    etapas.forEach((e, i) => {
      if (servs.has(e.servico_id)) throw new Error('servico duplicado na visita');
      servs.add(e.servico_id);
      const prof = rows('profissionais').find(p => p.id === e.profissional_id && p.empresa_id === empresaId && p.ativo !== false);
      if (!prof) throw new Error('profissional invalido');
      const serv = rows('servicos').find(s => s.id === e.servico_id && s.empresa_id === empresaId && s.ativo !== false);
      if (!serv) throw new Error('servico invalido');
      const ini = min(e.horario);
      const dur = Number(e.duracao_min);
      if (!(dur > 0 && dur <= 600)) throw new Error('duracao invalida');
      const fim = ini + dur;
      if (fimAnt !== null && ini < fimAnt) throw new Error('etapas fora de ordem ou sobrepostas');
      fimAnt = fim;
      const fora = ativos.some(a => a.profissional_id === e.profissional_id && String(a.data) === dataDia && min(a.horario) < fim + bufferMin && ini < min(a.horario) + Number(a.duracao_min || 30) + bufferMin);
      const dentro = novas.some(n => n.profissional_id === e.profissional_id && n.ini < fim && ini < n.fim);
      if (fora || dentro) throw createAppError('SCHEDULE_CONFLICT', 'Conflito de agenda em uma das etapas.', 409, { conflitos: [{ etapa: i + 1 }] });
      novas.push({ ...e, ini, fim });
    });
  };
  P.criarAtendimentoPublico = async function ({ numero, clienteId = null, clienteNovo, data: dataDia, etapas, dispVersao = null, evento }) {
    return comReservaAtomica(this, async () => {
      if (!Array.isArray(etapas) || etapas.length < 1 || etapas.length > 4) throw new Error('visita publica deve ter de 1 a 4 etapas');
      if (dispVersao !== null && dispVersao !== undefined && Number(dispVersao) !== versaoDisp(this.empresaId)) {
        throw createAppError('ESCALA_MUDOU', 'A escala mudou enquanto o horário era gravado. Nada ficou reservado: escolha outro horário.', 409);
      }
      validarConflitoGrupo(this.empresaId, dataDia, etapas);
      const { cli, criado, concorrente, familia } = prepararCliente(this, numero, clienteId, clienteNovo);
      const grupoId = randomUUID();
      const agendamentos = [];
      try {
        for (const [i, e] of etapas.entries()) {
          agendamentos.push(await this.insert('agendamentos', {
            cliente_id: cli.id, profissional_id: e.profissional_id, servico_id: e.servico_id,
            data: dataDia, horario: e.horario, duracao_min: Number(e.duracao_min),
            valor_centavos: Number(e.valor_centavos) || 0, status: 'agendado',
            grupo_id: grupoId, grupo_seq: i + 1, created_by: null
          }));
        }
        const primeiro = agendamentos[0];
        const payload = { ...(evento.payload || {}), ...(concorrente ? { dedup: 'existente_concorrente' } : {}), grupo_id: grupoId, etapas_count: etapas.length };
        await this.insert('agendamento_eventos', { agendamento_id: primeiro.id, tipo: evento.tipo, payload, created_at: evento.created_at || new Date().toISOString() });
      } catch (err) {
        desfazerReserva(criado ? cli : null, agendamentos);
        throw err;
      }
      for (const titular of familia) titular.shared_phone_family = true;
      return { grupoId, primeiroAgendamentoId: agendamentos[0].id, agendamentos, clienteId: cli.id, clienteCriado: criado, clienteConcorrente: concorrente };
    });
  };
  P.atualizarStatusGrupo = async function ({ grupoId, deStatus, paraStatus, updatedBy = null }) {
    if (!['confirmado', 'cancelado'].includes(paraStatus)) throw new Error('status de destino invalido');
    const grupo = rows('agendamentos').filter(a => a.empresa_id === this.empresaId && a.grupo_id === grupoId)
      .sort((a, b) => (Number(a.grupo_seq) || 0) - (Number(b.grupo_seq) || 0));
    if (!grupo.length) throw new Error('grupo nao encontrado');
    for (const a of grupo) {
      if (!deStatus.includes(a.status)) {
        throw createAppError('AGENDAMENTO_MUDOU', 'Este horário mudou enquanto você remarcava (outra pessoa alterou). Nada foi gravado: confira e tente de novo.', 409);
      }
    }
    const agora = new Date().toISOString();
    for (const a of grupo) {
      Object.assign(a, {
        status: paraStatus,
        ...(paraStatus === 'cancelado' ? { cancelled_by: updatedBy } : {}),
        updated_at: agora, updated_by: updatedBy
      });
    }
    return { grupoId, agendamentos: grupo };
  };
  P.remarcarGrupo = async function ({ grupoId, deStatus, data: dataDia, etapas, dispVersao = null, novoExpiraEm = null, createdBy = null }) {
    if (!Array.isArray(etapas) || etapas.length < 1 || etapas.length > 4) throw new Error('visita publica deve ter de 1 a 4 etapas');
    const origs = rows('agendamentos').filter(a => a.empresa_id === this.empresaId && a.grupo_id === grupoId)
      .sort((a, b) => (Number(a.grupo_seq) || 0) - (Number(b.grupo_seq) || 0));
    if (!origs.length) throw new Error('grupo nao encontrado');
    for (const a of origs) {
      if (!deStatus.includes(a.status)) {
        throw createAppError('AGENDAMENTO_MUDOU', 'Este horário mudou enquanto você remarcava (outra pessoa alterou). Nada foi gravado: confira e tente de novo.', 409);
      }
    }
    if (dispVersao !== null && dispVersao !== undefined && Number(dispVersao) !== versaoDisp(this.empresaId)) {
      throw createAppError('ESCALA_MUDOU', 'A escala mudou enquanto o horário era gravado. Nada ficou reservado: escolha outro horário.', 409);
    }
    validarConflitoGrupo(this.empresaId, dataDia, etapas, origs.map(a => a.id));
    const novoGrupoId = randomUUID();
    const clienteId = origs[0].cliente_id;
    const novos = [];
    for (const [i, e] of etapas.entries()) {
      novos.push(await this.insert('agendamentos', {
        cliente_id: clienteId, profissional_id: e.profissional_id, servico_id: e.servico_id,
        data: dataDia, horario: e.horario, duracao_min: Number(e.duracao_min),
        valor_centavos: Number(e.valor_centavos) || 0, status: 'agendado',
        grupo_id: novoGrupoId, grupo_seq: i + 1, created_by: createdBy
      }));
    }
    const agora = new Date().toISOString();
    for (const a of origs) Object.assign(a, { status: 'reagendado', updated_at: agora, updated_by: createdBy });
    if (novoExpiraEm) {
      for (const ac of rows('agendamento_acessos').filter(x => x.empresa_id === this.empresaId && x.agendamento_id === origs[0].id && !x.revogado_em)) {
        Object.assign(ac, { agendamento_id: novos[0].id, expira_em: novoExpiraEm, remarcacoes: (Number(ac.remarcacoes) || 0) + 1, updated_at: agora });
      }
    }
    return { grupoId: novoGrupoId, primeiroAgendamentoId: novos[0].id, originalPrimeiroId: origs[0].id, novos, originais: origs };
  };
  const registrarAutoria = (empresaId, evento, autoria) => {
    const ev = { id: randomUUID(), empresa_id: empresaId, evento, actor_id: autoria.actorId || null, actor_integration_id: autoria.integrationId || null };
    db.autoria_eventos.push(ev);
    return ev;
  };
  P.adjustProdutoEstoque = async function (produtoId, payload, autoria = {}) {
    const prod = rows('produtos').find(r => r.id === produtoId && r.empresa_id === this.empresaId);
    if (!prod) throw createAppError('PRODUCT_NOT_FOUND', 'Produto não encontrado.', 422);
    const delta = payload.tipo === 'perda' ? -payload.quantidade : payload.quantidade;
    prod.estoque_atual = (prod.estoque_atual || 0) + delta;
    return { movimento: registrarAutoria(this.empresaId, 'estoque_ajuste', autoria), saldo: prod.estoque_atual };
  };
  P.createProdutoComEstoque = async function (payload, autoria = {}) {
    const prod = await this.insert('produtos', { ...payload.produto, estoque_atual: payload.estoqueInicial || 0 });
    registrarAutoria(this.empresaId, 'produto_criado', autoria);
    return prod;
  };
  // Espelha o que o RPC checkout_close grava (migration 003): comanda com data e
  // totais, itens, um comando_pagamentos e um caixa_movimentos por pagamento,
  // gorjetas e baixa de estoque de produto. Data padrão = current_date (UTC), como no RPC.
  // Como no RPC: idempotencyKey (ou id) já usada devolve a comanda existente sem
  // gravar nada; estoque é conferido ANTES de gravar (o RPC é uma transação: falha
  // de estoque não deixa comanda pela metade); o retorno tem o mesmo formato.
  // As escritas financeiras abaixo são síncronas para simular a visibilidade
  // atômica da transação, inclusive quando duas requisições chegam à RPC.
  P.temComandaDoAgendamento = async function (agendamentoId) {
    return rows('checkout_agendamentos_046').some(x => x.empresa_id === this.empresaId && x.agendamento_id === agendamentoId);
  };

  // 033 (D-096/D-117): no banco em memória padrão devolve null para preservar o fallback
  // de lotes da D-097 nos testes legados (L01-L05); L06 injeta o espelho completo da RPC 033.
  P.comandasPorAgendamentos = async function () { return null; };

  // 034 (D-118): espelho de cliente_contas, cliente_reservas_vinculos e cliente_vincular_acesso_por_token.
  P.getClienteConta = async function (userId) {
    if (!userId) return null;
    return rows('cliente_contas').find(c => c.user_id === userId) || null;
  };
  P.upsertClienteConta = async function ({ userId, email = null, nome, whatsapp = undefined, lembretesAtivos = undefined, privacidadeVersao = undefined, privacidadeAceitoEm = undefined }) {
    const lista = rows('cliente_contas');
    const agora = new Date().toISOString();
    let conta = lista.find(c => c.user_id === userId);
    if (conta) {
      if (email !== null && email !== undefined) conta.email = email;
      if (nome !== undefined && String(nome).trim()) conta.nome = String(nome).trim().slice(0, 120);
      if (whatsapp !== undefined) conta.whatsapp = whatsapp ? String(whatsapp).trim().slice(0, 30) : null;
      if (lembretesAtivos !== undefined) conta.lembretes_ativos = Boolean(lembretesAtivos);
      if (privacidadeVersao !== undefined) conta.privacidade_versao = privacidadeVersao;
      if (privacidadeAceitoEm !== undefined) conta.privacidade_aceito_em = privacidadeAceitoEm;
      conta.updated_at = agora;
      return { ...conta };
    }
    const nomeFinal = String(nome || (email ? email.split('@')[0] : 'Cliente')).trim().slice(0, 120) || 'Cliente';
    conta = {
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
    lista.push(conta);
    return { ...conta };
  };
  P.listVinculosCliente = async function (userId, empresaId = null) {
    if (!userId) return [];
    return rows('cliente_reservas_vinculos')
      .filter(v => v.user_id === userId && (!empresaId || v.empresa_id === empresaId))
      .sort((a, b) => String(b.vinculado_em || '').localeCompare(String(a.vinculado_em || '')))
      .map(v => ({ ...v }));
  };
  P.vincularReservaCliente = async function ({ userId, clienteId, agendamentoId, grupoId = null, origem = 'sessao_autenticada' }) {
    if (!this.empresaId) throw createAppError('TENANT_CONTEXT_MISSING', 'Contexto de tenant ausente.', 500);
    const ag = rows('agendamentos').find(a => a.id === agendamentoId && a.empresa_id === this.empresaId);
    if (!ag || ag.cliente_id !== clienteId) throw createAppError('CROSS_TENANT_AGENDAMENTO', 'Agendamento fora do cliente/empresa.', 422);
    const lista = rows('cliente_reservas_vinculos');
    const exist = lista.find(v => v.agendamento_id === agendamentoId);
    if (exist) {
      if (exist.user_id === userId) return { vinculado: false, jaVinculado: true, row: { ...exist } };
      throw createAppError('TOKEN_JA_VINCULADO', 'Esta reserva já está vinculada a outra conta.', 409);
    }
    const row = {
      id: randomUUID(),
      empresa_id: this.empresaId,
      unidade_id: null,
      user_id: userId,
      cliente_id: clienteId,
      agendamento_id: agendamentoId,
      grupo_id: ag.grupo_id || grupoId || null,
      origem,
      vinculado_em: new Date().toISOString()
    };
    lista.push(row);
    return { vinculado: true, jaVinculado: false, row: { ...row } };
  };
  P.vincularAcessoPorToken = async function (userId, tokenHash) {
    if (!userId || typeof tokenHash !== 'string' || !/^[0-9a-f]{64}$/.test(tokenHash)) {
      return { encontrado: false, vinculados: 0, ja_vinculados: 0 };
    }
    const conta = rows('cliente_contas').find(c => c.user_id === userId);
    if (!conta || conta.ativo === false) {
      throw createAppError('CONTA_CLIENTE_INATIVA', 'Conta de cliente inativa.', 403);
    }
    const agoraMs = clock.agora().getTime();
    const acesso = rows('agendamento_acessos').find(a => a.token_hash === tokenHash && !a.revogado_em && Date.parse(a.expira_em) > agoraMs);
    if (!acesso) return { encontrado: false, vinculados: 0, ja_vinculados: 0 };
    const ag = rows('agendamentos').find(a => a.id === acesso.agendamento_id && a.empresa_id === acesso.empresa_id);
    if (!ag || !ag.cliente_id) return { encontrado: false, vinculados: 0, ja_vinculados: 0 };
    const alvos = rows('agendamentos').filter(a =>
      a.empresa_id === ag.empresa_id && a.cliente_id === ag.cliente_id && (
        a.id === ag.id ||
        (ag.grupo_id && a.grupo_id === ag.grupo_id) ||
        (ag.serie_id && a.serie_id === ag.serie_id)
      )
    ).sort((a, b) => (Number(a.grupo_seq) || 0) - (Number(b.grupo_seq) || 0) || String(a.id).localeCompare(String(b.id)));
    const vinculos = rows('cliente_reservas_vinculos');
    const conflito = alvos.find(a => vinculos.some(v => v.agendamento_id === a.id && v.user_id !== userId));
    if (conflito) throw createAppError('TOKEN_JA_VINCULADO', 'Esta reserva já está vinculada a outra conta.', 409);
    let vinculados = 0; let jaVinculados = 0;
    for (const a of alvos) {
      if (vinculos.some(v => v.agendamento_id === a.id && v.user_id === userId)) {
        jaVinculados++;
      } else {
        const ehRec = Boolean(ag.serie_id && a.id !== ag.id && (!ag.grupo_id || a.grupo_id !== ag.grupo_id));
        vinculos.push({
          id: randomUUID(),
          empresa_id: ag.empresa_id,
          unidade_id: null,
          user_id: userId,
          cliente_id: ag.cliente_id,
          agendamento_id: a.id,
          grupo_id: a.grupo_id || null,
          origem: ehRec ? 'recorrencia' : 'claim_token',
          vinculado_em: new Date().toISOString()
        });
        vinculados++;
      }
    }
    return { encontrado: true, empresa_id: ag.empresa_id, cliente_id: ag.cliente_id, agendamento_id: ag.id, grupo_id: ag.grupo_id || null, vinculados, ja_vinculados: jaVinculados };
  };

  function checkoutExistente(payload, empresaId) {
    const chave = payload.idempotencyKey || payload.idempotency_key || null;
    const comandos = rows('comandos').filter(c => c.empresa_id === empresaId);
    const porChave = chave && comandos.find(c => c.idempotency_key === chave);
    const existente = porChave || (payload.id && comandos.find(c => c.id === payload.id));
    if (!existente) return null;
    return { idempotent: true, comandoId: existente.id, status: existente.status,
      message: porChave ? 'Checkout já fechado para esta idempotencyKey.' : 'Checkout já fechado para este id.' };
  }

  function agendasDoRecibo(empresa, payload, origem) {
    const ids = agendamentosDoCheckout(payload);
    if ((payload.agendamentoIds != null && !Array.isArray(payload.agendamentoIds)) || ids.length > 20) {
      throw createAppError('AGENDAMENTO_LISTA_INVALIDA', 'Lista de agendamentos inválida.', 422);
    }
    if (!ids.length) return [];
    const conflito = () => createAppError('AGENDAMENTO_ESCOPO_INVALIDO', 'Origem alterada.', 409);
    if (origem && !rows('unidades').some(u => u.empresa_id === empresa && u.id === origem)) throw conflito();
    return ids.sort().map(id => {
      const ag = rows('agendamentos').find(a => a.empresa_id === empresa && a.id === id);
      if (!ag || (origem && ag.unidade_id && ag.unidade_id !== origem)) throw conflito();
      origem ||= ag.unidade_id;
      if (rows('checkout_agendamentos_046').some(x => x.empresa_id === empresa && x.agendamento_id === id)) throw conflitoComandaDoAgendamento();
      return ag;
    });
  }

  function conferirUsos(empresa, cliente, data, usos) {
    const falha = () => createAppError('ASSINATURA_REGRA_ALTERADA', 'A regra da assinatura mudou.', 409);
    const historico = rows('assinatura_usos').filter(u => u.empresa_id === empresa);
    const estornados = new Set(rows('assinatura_usos_estornos').filter(e => e.empresa_id === empresa).map(e => e.uso_id));
    for (const u of usos) {
      const a = rows('assinaturas').find(r => r.id === u.assinaturaId && r.empresa_id === empresa && r.cliente_id === cliente);
      const plano = a && rows('assinatura_planos').find(p => p.id === a.plano_id && p.empresa_id === empresa);
      const item = plano && rows('assinatura_plano_itens').find(i => i.plano_id === plano.id && i.servico_id === u.servicoId && i.empresa_id === empresa);
      if (!item || !(a.status === 'ativa' || (a.status === 'cancelada' && (data < a.cancelada_em ||
        (a.cancelar_no_fim_do_ciclo && data === a.cancelada_em))))) throw falha();
      const ciclo = cicloDe(a.inicio, plano.periodicidade, data);
      if (!ciclo || ciclo.inicio !== u.cicloInicio) throw falha();
      const h = historicoDoCiclo({ usos: historico.filter(r => r.assinatura_id === a.id), estornados, cicloInicio: ciclo.inicio, servicoId: u.servicoId });
      if (item.limite_por_ciclo != null && h.usosNoCiclo >= item.limite_por_ciclo) throw falha();
      if (u.tipo === 'coberto' && (!u.consomeUso || (h.ultimoUsoData && item.intervalo_min_dias != null && diasEntre(h.ultimoUsoData, data) < item.intervalo_min_dias))) throw falha();
      if (u.tipo === 'fora_da_regra' && ((plano.fora_regra_teto_ciclo != null && h.foraDaRegraNoCiclo >= plano.fora_regra_teto_ciclo) ||
        plano.fora_regra_acao === 'bloquear' || u.acao !== plano.fora_regra_acao || u.consomeUso !== (u.acao !== 'cobrar_percentual_sem_consumir'))) throw falha();
      historico.push({ assinatura_id: a.id, ciclo_inicio: ciclo.inicio, servico_id: u.servicoId, data, consome_uso: u.consomeUso, tipo: u.tipo });
    }
  }

  P.identificarClienteNoCheckout = async function ({ clienteId, ag, rascunho }, autoria) {
    const atual = rows('agendamentos').find(a => a.empresa_id === this.empresaId && a.id === ag.id);
    const recusa = () => createAppError('AGENDAMENTO_CLIENTE_ALTERADO', 'O horário mudou ou já foi fechado.', 409);
    if (!atual || !rascunho) throw recusa();
    const { anteriorId, eventoId, chave } = rascunho;
    const eventos = rows('agendamento_eventos').filter(e => e.empresa_id === this.empresaId && e.agendamento_id === ag.id && e.tipo === 'cliente_identificado');
    const ultimo = eventos.at(-1);
    const doOperador = ultimo?.payload?.origem === 'checkout_rascunho' && ultimo.payload.actor_id === autoria.actorId;
    if (eventos.some(e => e.payload?.chave === chave)) {
      if (doOperador && ultimo.payload.chave === chave && ultimo.payload.cliente_de === anteriorId && ultimo.payload.cliente_para === clienteId && atual.cliente_id === clienteId) return { id: ag.id, cliente_id: clienteId, eventoId: ultimo.id };
      throw recusa();
    }
    if ((atual.cliente_id ?? null) !== anteriorId || (anteriorId !== null && (!doOperador || ultimo.id !== eventoId || ultimo.payload.cliente_para !== anteriorId)) ||
        ['status','profissional_id','unidade_id','data','horario','servico_id'].some(k => (atual[k] ?? null) !== (ag[k] ?? null)) ||
        atual.grupo_id || (atual.deposit_status && atual.deposit_status !== 'none') ||
        rows('checkout_agendamentos_046').some(v => v.empresa_id === this.empresaId && v.agendamento_id === ag.id) ||
        rows('agendamento_acessos').some(v => v.empresa_id === this.empresaId && v.agendamento_id === ag.id && !v.revogado_em) ||
        (clienteId !== null && !rows('clientes').some(c => c.empresa_id === this.empresaId && c.id === clienteId && c.ativo !== false))) throw recusa();
    atual.cliente_id = clienteId;
    atual.updated_by = autoria.actorId;
    const evento = insert.call(this, 'agendamento_eventos', { agendamento_id: ag.id, tipo: 'cliente_identificado', payload: { de: atual.status, para: atual.status, origem: 'checkout_rascunho', actor_id: autoria.actorId, actor_type: 'user', cliente_de: anteriorId, cliente_para: clienteId, chave } });
    return { id: ag.id, cliente_id: clienteId, eventoId: evento.id };
  };

  function conferirIdentificacao(empresa, identificacao, agendas) {
    if (!identificacao) return null;
    const { ag, clienteId } = identificacao;
    const atual = agendas[0];
    const campos = ['id', 'status', 'profissional_id', 'unidade_id', 'data', 'horario', 'servico_id'];
    if (agendas.length !== 1 || atual.cliente_id != null ||
        campos.some(k => (atual[k] ?? null) !== (ag[k] ?? null)) ||
        (atual.deposit_status && atual.deposit_status !== 'none') ||
        !rows('clientes').some(c => c.empresa_id === empresa && c.id === clienteId && c.ativo !== false)) {
      throw createAppError('AGENDAMENTO_CLIENTE_ALTERADO', 'O horário mudou ou já foi fechado.', 409);
    }
    return atual;
  }

  // Espelho do checkout_close_assinatura (022): confere antes de gravar que cada uso tem um item
  // (tudo ou nada), fecha como sempre e grava os usos presos aos itens.
  P.saveCheckoutCloseAssinatura = async function ({ payload = {}, resolved = {}, preview, autoria = {}, usos = [], unidadeOrigemId, identificacao, clienteEsperadoNoVinculo }) {
    const existente = checkoutExistente(payload, this.empresaId);
    if (existente) return existente;
    const agendas = agendasDoRecibo(this.empresaId, payload, unidadeOrigemId);
    const identificar = conferirIdentificacao(this.empresaId, identificacao, agendas);
    const dataUso = agendas[0]?.data || payload.data || resolved.data;
    if (agendas.some(a => (a === identificar ? identificacao.clienteId : a.cliente_id) !== payload.clienteId || a.data !== dataUso)) {
      throw createAppError('ASSINATURA_REGRA_ALTERADA', 'A origem da assinatura mudou.', 409);
    }
    conferirUsos(this.empresaId, payload.clienteId, dataUso, usos);
    const livres = ((preview && preview.itens) || []).filter(it => (it.tipo || 'servico') === 'servico').map(it => ({ ...it }));
    for (const u of usos) {
      const k = livres.findIndex(it => it.servicoId === u.servicoId && it.profissionalId === u.profissionalId && Number(it.precoUnitarioCentavos) === Number(u.precoUnitarioCentavos));
      if (k < 0) throw createAppError('ASSINATURA_USO_SEM_ITEM', 'Não foi possível ligar o uso do plano ao item da comanda; nada foi gravado.', 409);
      livres.splice(k, 1);
    }
    const r = salvarNovoCheckout.call(this, { payload, resolved, preview, autoria, unidadeOrigemId, identificacao, clienteEsperadoNoVinculo }, agendas);

    const usados = new Set();
    for (const u of usos) {
      const item = rows('comando_itens').find(i => i.comando_id === r.comandoId && i.tipo === 'servico' && !usados.has(i.id) &&
        i.servico_id === u.servicoId && i.profissional_id === u.profissionalId && Number(i.preco_unitario_centavos) === Number(u.precoUnitarioCentavos));
      usados.add(item.id);
      insert.call(this, 'assinatura_usos', { assinatura_id: u.assinaturaId, ciclo_inicio: u.cicloInicio, comando_id: r.comandoId, comando_item_id: item.id,
        servico_id: u.servicoId, profissional_id: u.profissionalId, data: dataUso, tipo: u.tipo, consome_uso: u.consomeUso,
        valor_tabela_centavos: u.valorTabelaCentavos, valor_cobrado_centavos: u.valorCobradoCentavos, acao: u.acao, motivos: u.motivos || [],
        aprovado_por: u.aprovadoPor || null, created_by: autoria.actorId || null });
    }
    return r;
  };
  P.saveCheckoutClose = async function ({ payload = {}, resolved = {}, preview, autoria = {}, unidadeOrigemId, identificacao, clienteEsperadoNoVinculo }) {
    return checkoutExistente(payload, this.empresaId) || salvarNovoCheckout.call(this, { payload, resolved, preview, autoria, unidadeOrigemId, identificacao, clienteEsperadoNoVinculo });
  };

  function salvarNovoCheckout({ payload, resolved, preview, autoria, unidadeOrigemId, identificacao, clienteEsperadoNoVinculo }, agendasValidadas) {
    const t = (preview && preview.totals) || {};
    const data = payload.data || resolved.data || new Date().toISOString().slice(0, 10);
    const chave = payload.idempotencyKey || payload.idempotency_key || null;
    if (payload.id && rows('comandos').some(c => c.id === payload.id)) {
      const erro = new Error('duplicate key value violates unique constraint on comandos');
      erro.code = '23505';
      throw erro;
    }
    const agendas = agendasValidadas || agendasDoRecibo(this.empresaId, payload, unidadeOrigemId);
    const identificar = conferirIdentificacao(this.empresaId, identificacao, agendas);
    if (clienteEsperadoNoVinculo !== undefined && agendas.some(a => (a === identificar ? identificacao.clienteId : (a.cliente_id ?? null)) !== clienteEsperadoNoVinculo)) throw createAppError('AGENDAMENTO_CLIENTE_ALTERADO', 'O cliente do atendimento mudou. Confira a comanda antes de cobrar.', 409, { identificacaoRecusada: true });
    const precisa = new Map();
    for (const it of (preview && preview.itens) || []) {
      if ((it.tipo || 'servico') !== 'produto') continue;
      precisa.set(it.produtoId, (precisa.get(it.produtoId) || 0) + Number(it.quantidade || 1));
    }
    for (const [produtoId, qtd] of precisa) {
      const prod = rows('produtos').find(p => p.id === produtoId && p.empresa_id === this.empresaId);
      if (!prod) throw createAppError('BUSINESS_RULE_VIOLATION', `produto não encontrado para baixa de estoque: ${produtoId}`, 422);
      if (prod.ativo === false) throw createAppError('BUSINESS_RULE_VIOLATION', `produto inativo para baixa de estoque: ${produtoId}`, 422);
      if (prod.controla_estoque !== false && Number(prod.estoque_atual || 0) < qtd) throw createAppError('BUSINESS_RULE_VIOLATION', `estoque insuficiente para produto ${produtoId}`, 422);
    }
    const contagem = { itens: 0, pagamentos: 0, gorjetas: 0, caixaMovimentos: 0, estoqueMovimentos: 0 };
    const comando = insert.call(this, 'comandos', {
      ...(payload.id ? { id: payload.id } : {}), idempotency_key: chave,
      status: 'fechado', data, hora: payload.hora || resolved.hora || null, cliente_id: payload.clienteId || null,
      servicos_liquidos_centavos: t.servicosLiquidosCentavos || 0,
      produtos_liquidos_centavos: t.produtosLiquidosCentavos || 0,
      itens_liquidos_centavos: t.itensLiquidosCentavos || 0,
      gorjeta_bruta_centavos: t.gorjetaBrutaCentavos || 0,
      total_recebido_centavos: t.totalRecebidoCentavos || 0,
      taxa_total_centavos: t.taxaTotalCentavos || 0,
      total_comissao_centavos: t.totalComissaoCentavos || 0,
      total_gorjeta_liquida_centavos: t.totalGorjetaLiquidaCentavos || 0,
      receita_empresa_centavos: t.receitaEmpresaCentavos || 0,
      actor_id: autoria.actorId || null, actor_integration_id: autoria.integrationId || null,
      snapshot: structuredClone({ request: { raw: {
        clienteId: payload.clienteId || payload.cliente_id || null,
        agendamentoId: payload.agendamentoId || null,
        ...(Array.isArray(payload.agendamentoIds) && payload.agendamentoIds.length ? { agendamentoIds: payload.agendamentoIds } : {}),
        ...(unidadeOrigemId ? { unidadeOrigemId } : {}),
        ...(payload.carteira ? { carteira: payload.carteira } : {}),
        revisaoFinanceira: payload.revisaoFinanceira ?? null,
        itens: payload.itens, payments: payload.payments,
        descontoCentavos: payload.descontoCentavos ?? payload.desconto_centavos ?? 0,
        gorjetaCentavos: payload.gorjetaCentavos ?? payload.gorjeta_centavos ?? 0
      } }, preview })
    });
    for (const it of (preview && preview.itens) || []) {
      const item = insert.call(this, 'comando_itens', {
        comando_id: comando.id, tipo: it.tipo || 'servico', servico_id: it.servicoId || null, produto_id: it.produtoId || null,
        profissional_id: it.profissionalId || null, quantidade: it.quantidade || 1, descricao: it.descricao || null,
        preco_unitario_centavos: it.precoUnitarioCentavos || 0, custo_unitario_centavos: it.custoUnitarioCentavos || 0,
        valor_bruto_centavos: it.valorBrutoCentavos || 0, desconto_centavos: it.descontoCentavos || 0,
        valor_liquido_centavos: it.valorLiquidoCentavos || 0, total_venda_centavos: it.totalVendaCentavos || 0,
        total_custo_centavos: it.totalCustoCentavos || 0, lucro_bruto_centavos: it.lucroBrutoCentavos || 0,
        duracao_min: it.duracaoMin || 0, taxa_item_centavos: it.taxaItemCentavos || 0, comissao_pct: it.comissaoPct || 0,
        comissao_centavos: it.comissaoCentavos || 0, receita_empresa_centavos: it.receitaEmpresaCentavos || 0
      });
      contagem.itens += 1;
      const prod = item.tipo === 'produto' && rows('produtos').find(p => p.id === item.produto_id && p.empresa_id === this.empresaId);
      if (prod && prod.controla_estoque !== false) {
        const antes = Number(prod.estoque_atual || 0);
        if (antes < item.quantidade) throw createAppError('BUSINESS_RULE_VIOLATION', `estoque insuficiente para produto ${prod.id}`, 422);
        prod.estoque_atual = antes - item.quantidade;
        insert.call(this, 'produto_estoque_movimentos', { produto_id: prod.id, comando_id: comando.id, comando_item_id: item.id, tipo: 'venda', quantidade: item.quantidade, saldo_anterior: antes, saldo_posterior: prod.estoque_atual, actor_id: autoria.actorId || null });
        contagem.estoqueMovimentos += 1;
      }
    }
    for (const g of (preview && preview.gorjetas) || []) {
      insert.call(this, 'comando_gorjetas', {
        comando_id: comando.id, profissional_id: g.profissionalId || null, valor_bruto_centavos: g.gorjetaBrutaCentavos || 0,
        taxa_centavos: g.taxaGorjetaCentavos || 0, valor_liquido_centavos: g.gorjetaLiquidaCentavos || 0, regra: g.regra || 'automatic'
      });
      contagem.gorjetas += 1;
    }
    for (const p of (preview && preview.payments) || []) {
      insert.call(this, 'comando_pagamentos', {
        comando_id: comando.id, forma_code: p.formaCode, valor_centavos: p.valorCentavos || 0,
        taxa_pct: p.taxaPct || 0, taxa_fixa_centavos: p.taxaFixaCentavos || 0, taxa_total_centavos: p.taxaTotalCentavos || 0,
        taxa_servico_centavos: p.taxaServicoCentavos || 0, taxa_gorjeta_centavos: p.taxaGorjetaCentavos || 0
      });
      insert.call(this, 'caixa_movimentos', {
        comando_id: comando.id, data, tipo: 'entrada_pagamento', forma_code: p.formaCode,
        valor_centavos: p.valorCentavos || 0, descricao: 'Entrada de checkout fechado'
      });
      contagem.pagamentos += 1; contagem.caixaMovimentos += 1;
    }
    for (const a of agendas) rows('checkout_agendamentos_046').push({
      empresa_id: this.empresaId, agendamento_id: a.id, comando_id: comando.id, unidade_id: a.unidade_id ?? null
    });
    if (identificar) {
      identificar.cliente_id = identificacao.clienteId;
      identificar.updated_by = autoria.actorId;
      insert.call(this, 'agendamento_eventos', { agendamento_id: identificar.id, tipo: 'cliente_identificado',
        payload: { de: identificar.status, para: identificar.status, origem: 'checkout', actor_id: autoria.actorId, actor_type: 'user', cliente_de: null, cliente_para: identificacao.clienteId } });
    }
    return { idempotent: false, comandoId: comando.id, status: 'fechado', ...contagem };
  }

  // Espelho da RPC comanda_estornar (migration 009): mesma ordem de checagens e os
  // mesmos códigos. O pg_advisory_xact_lock da RPC vira uma fila por empresa+comanda:
  // os inserts abaixo têm await, e sem a fila dois parciais simultâneos liam o mesmo
  // saldo e gravavam os dois (Red Team 2026-11, RT-14 / NR-03).
  const filasEstorno = new Map();
  const comTravaEstorno = async (chave, fn) => {
    const anterior = filasEstorno.get(chave) || Promise.resolve();
    let liberar; const atual = new Promise(r => { liberar = r; });
    const cadeia = anterior.then(() => atual);
    filasEstorno.set(chave, cadeia);
    await anterior;
    try { return await fn(); } finally { liberar(); if (filasEstorno.get(chave) === cadeia) filasEstorno.delete(chave); }
  };
  const resumoEstorno = (e, idempotent) => {
    const doEvento = t => rows(t).filter(r => r.estorno_id === e.id);
    const ordem = k => (a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0);
    return {
      estornoId: e.id, comandoId: e.comando_id, tipo: e.tipo, motivoCodigo: e.motivo_codigo, data: e.data,
      itensCentavos: e.itens_centavos, custoCentavos: e.custo_centavos, comissaoCentavos: e.comissao_centavos,
      receitaEmpresaCentavos: e.receita_empresa_centavos, gorjetaBrutaCentavos: e.gorjeta_bruta_centavos,
      gorjetaLiquidaCentavos: e.gorjeta_liquida_centavos, reembolsoCentavos: e.reembolso_centavos, actorId: e.actor_id,
      itens: doEvento('comanda_estorno_itens').map(i => ({ comandoItemId: i.comando_item_id, quantidade: i.quantidade, valorLiquidoCentavos: i.valor_liquido_centavos, comissaoCentavos: i.comissao_centavos, devolveEstoque: i.devolve_estoque })).sort(ordem('comandoItemId')),
      reembolsos: doEvento('comanda_estorno_pagamentos').map(p => ({ formaCode: p.forma_code, valorCentavos: p.valor_centavos })).sort(ordem('formaCode')),
      statusComanda: rows('comanda_estornos').some(t => t.comando_id === e.comando_id && t.empresa_id === e.empresa_id && t.tipo === 'total') ? 'estornado' : 'estornado_parcial',
      idempotent
    };
  };
  P.estornarComanda = async function (comandoId, payload, actorId) {
    const E = this.empresaId;
    return comTravaEstorno(`${E}|${comandoId}`, async () => {
    const hojeUtc = clock.agora().toISOString().slice(0, 10);
    if (!E || !comandoId || !actorId || !payload.idempotencyKey) throw createAppError('ESTORNO_PAYLOAD_INVALIDO', 'empresa, comanda, ator e idempotencyKey obrigatorios', 422);
    if (!payload.data || Math.abs(Date.parse(`${payload.data}T00:00:00Z`) - Date.parse(`${hojeUtc}T00:00:00Z`)) > 864e5) {
      throw createAppError('ESTORNO_DATA_INVALIDA', `data ${payload.data} não é hoje`, 422);
    }
    // Papel conferido "no banco" (aqui: no identity store), além do RBAC da rota.
    const memberships = await getIdentityStore().listMembershipsByUser(actorId);
    const m = memberships.find(x => x.empresa_id === E && x.status === 'ativo');
    if (!m) throw createAppError('ESTORNO_FORBIDDEN', 'ator sem membership ativa na empresa', 403);
    if (!['admin', 'gestor'].includes(m.role)) throw createAppError('ESTORNO_FORBIDDEN', 'só admin ou gestor estornam', 403);

    const { idempotencyKey, data, ...semChave } = payload;
    const hash = canonico({ comandoId, payload: semChave });
    const existente = rows('comanda_estornos').find(e => e.empresa_id === E && e.idempotency_key === idempotencyKey);
    if (existente) {
      if (existente.payload_hash !== hash) throw createAppError('IDEMPOTENCY_MISMATCH', 'idempotencyKey já usada com outro pedido', 409);
      return resumoEstorno(existente, true);
    }
    const comanda = rows('comandos').find(c => c.id === comandoId && c.empresa_id === E);
    if (!comanda) throw createAppError('COMANDA_NOT_FOUND', comandoId, 404);
    const daComanda = t => rows(t).filter(r => r.empresa_id === E && r.comando_id === comandoId);
    const calc = calcularEstorno({
      comanda, pedido: payload, data, hojeUtc,
      itens: daComanda('comando_itens'), pagamentos: daComanda('comando_pagamentos'), gorjetas: daComanda('comando_gorjetas'),
      estornos: daComanda('comanda_estornos'), estornoItens: daComanda('comanda_estorno_itens'),
      estornoPagamentos: daComanda('comanda_estorno_pagamentos'), produtos: rows('produtos').filter(p => p.empresa_id === E)
    });
    const now = clock.agora().toISOString();
    const evento = await this.insert('comanda_estornos', {
      comando_id: comandoId, tipo: payload.tipo, motivo_codigo: payload.motivoCodigo, motivo: payload.motivo, data,
      idempotency_key: idempotencyKey, payload_hash: hash, ...calc.totais, actor_id: actorId, created_at: now
    });
    for (const l of calc.linhas) {
      if (l.devolveEstoque) {
        const prod = rows('produtos').find(p => p.id === l.item.produto_id && p.empresa_id === E);
        const antes = Number(prod.estoque_atual || 0);
        prod.estoque_atual = antes + l.quantidade;
        await this.insert('produto_estoque_movimentos', { produto_id: prod.id, comando_id: comandoId, comando_item_id: l.item.id, tipo: 'devolucao', quantidade: l.quantidade, saldo_anterior: antes, saldo_posterior: prod.estoque_atual, motivo: 'Devolução por estorno de comanda', actor_id: actorId, created_at: now });
      }
      await this.insert('comanda_estorno_itens', { estorno_id: evento.id, comando_id: comandoId, comando_item_id: l.item.id, quantidade: l.quantidade, valor_liquido_centavos: l.valor, comissao_centavos: l.comissao, receita_empresa_centavos: l.receita, custo_centavos: l.custo, devolve_estoque: l.devolveEstoque, created_at: now });
      // Espelho do gatilho da 022: o uso do plano preso a este item volta ao limite do ciclo.
      for (const u of rows('assinatura_usos').filter(x => x.comando_item_id === l.item.id && x.empresa_id === this.empresaId)) {
        if (!rows('assinatura_usos_estornos').some(e => e.uso_id === u.id)) await this.insert('assinatura_usos_estornos', { uso_id: u.id, estorno_id: evento.id });
      }
    }
    for (const g of calc.gorjetas) {
      await this.insert('comanda_estorno_gorjetas', { estorno_id: evento.id, comando_id: comandoId, comando_gorjeta_id: g.gorjeta.id || null, profissional_id: g.gorjeta.profissional_id || null, valor_bruto_centavos: g.bruto, valor_liquido_centavos: g.liquido, created_at: now });
    }
    for (const r of calc.reembolsos) {
      await this.insert('comanda_estorno_pagamentos', { estorno_id: evento.id, comando_id: comandoId, forma_code: r.formaCode, valor_centavos: r.valorCentavos, created_at: now });
      await this.insert('caixa_movimentos', { comando_id: comandoId, data, tipo: 'estorno_pagamento', forma_code: r.formaCode, valor_centavos: -r.valorCentavos, descricao: 'Estorno de comanda', created_at: now });
    }
    return resumoEstorno(evento, false);
  }); // fim da trava do estorno
  };

  // ---------- Metas (D-104): espelho da RPC meta_definir e do gatilho da migration 030 ----------
  // O vínculo do autor com a empresa é conferido pela RPC real; aqui o backend já autorizou.
  P.definirMeta = async function ({ profissionalId, mes, tipo, valorAlvo, motivo = null, actorId }) {
    if (!rows('profissionais').some(p => p.id === profissionalId && p.empresa_id === this.empresaId)) {
      const err = new Error('meta: profissional não pertence à empresa'); err.code = 'P0002'; throw err;
    }
    const m = (motivo === null || motivo === undefined) ? null : (String(motivo).trim() || null);
    if (m && m.length > 500) { const err = new Error('meta: motivo com mais de 500 caracteres'); err.code = '22023'; throw err; }
    const metas = rows('metas');
    const atual = metas.find(x => x.empresa_id === this.empresaId && x.profissional_id === profissionalId && x.mes === mes && x.tipo === tipo);
    const registrar = (acao, anterior, novo, metaId) => rows('metas_historico').push({
      id: randomUUID(), empresa_id: this.empresaId, meta_id: metaId, profissional_id: profissionalId, mes, tipo, acao,
      valor_anterior: anterior, valor_novo: novo, motivo: m, actor_id: actorId || null, pelo_app: Boolean(actorId), created_at: clock.agora().toISOString()
    });
    if (!valorAlvo) {
      if (!atual) return { id: null, alvo: null, acao: 'nenhuma' };
      metas.splice(metas.indexOf(atual), 1);
      registrar('remocao', atual.valor_alvo, null, atual.id);
      return { id: null, alvo: null, acao: 'remocao' };
    }
    if (atual) {
      if (atual.valor_alvo === valorAlvo) return { id: atual.id, alvo: atual.valor_alvo, acao: 'nenhuma' };
      const anterior = atual.valor_alvo;
      Object.assign(atual, { valor_alvo: valorAlvo, updated_by: actorId, updated_at: clock.agora().toISOString() });
      registrar('alteracao', anterior, valorAlvo, atual.id);
      return { id: atual.id, alvo: valorAlvo, acao: 'alteracao' };
    }
    const nova = { id: randomUUID(), empresa_id: this.empresaId, profissional_id: profissionalId, mes, tipo, valor_alvo: valorAlvo,
      created_by: actorId, updated_by: actorId, created_at: clock.agora().toISOString(), updated_at: clock.agora().toISOString() };
    metas.push(nova);
    registrar('criacao', null, valorAlvo, nova.id);
    return { id: nova.id, alvo: valorAlvo, acao: 'criacao' };
  };

  // ---------- Disponibilidade (D-033): espelho da migration 013 ----------
  // Conversão dos horários antigos, como na migration: só para empresas do seed sem regras.
  converterDisponibilidadeLegada(db);
  const hhmm = t => String(t).slice(0, 5);
  const semanalDe = (empresaId, profissionalId) => rows('disponibilidade_semanal')
    .filter(r => r.empresa_id === empresaId && (r.profissional_id || null) === (profissionalId || null))
    .sort((x, y) => x.dia_semana - y.dia_semana || hhmm(x.inicio).localeCompare(hhmm(y.inicio)))
    .map(r => ({ diaSemana: r.dia_semana, inicio: hhmm(r.inicio), fim: hhmm(r.fim), aCadaSemanas: r.a_cada_semanas || 1, semanaAncora: r.semana_ancora || null }));
  // Espelho da corrente da 023: seq e hash (SHA-256 do evento + elo anterior). A origem
  // (profissional/equipe) o backend calcula pelos vínculos quando o evento não a traz.
  const textoEvento = e => JSON.stringify([e.id, e.empresa_id, e.actor_id, e.acao, e.profissional_id || '', e.antes, e.depois, e.decisoes, e.created_at, e.seq, e.hash_anterior]);
  const sha = t => require('crypto').createHash('sha256').update(t, 'utf8').digest('hex');
  const evento = (empresaId, row) => {
    const da = rows('disponibilidade_eventos').filter(e => e.empresa_id === empresaId && e.seq);
    const ult = da[da.length - 1];
    const e = { id: randomUUID(), empresa_id: empresaId, created_at: clock.agora().toISOString(), antes: [], depois: [], decisoes: [], ...row,
      seq: ult ? ult.seq + 1 : 1, hash_anterior: ult ? ult.hash : sha(`base|${empresaId}`) };
    e.hash = sha(textoEvento(e));
    rows('disponibilidade_eventos').push(e);
    return e;
  };
  const profDaEmpresa = (empresaId, id) => {
    if (id && !rows('profissionais').some(p => p.id === id && p.empresa_id === empresaId)) throw new Error('disponibilidade: profissional não encontrado na empresa');
  };
  const horaValida = t => /^\d{2}:\d{2}$/.test(String(t || ''));

  P.definirDisponibilidadeSemanal = async function ({ profissionalId = null, periodos, publicar = false, actorId, decisoes = [] }) {
    if (!actorId) throw new Error('disponibilidade: ator obrigatório');
    profDaEmpresa(this.empresaId, profissionalId);
    if (!Array.isArray(periodos) || periodos.length > 100 || periodos.some(x => !(Number.isInteger(x.diaSemana) && x.diaSemana >= 0 && x.diaSemana <= 6 && horaValida(x.inicio) && horaValida(x.fim) && x.fim > x.inicio))) {
      throw new Error('disponibilidade: períodos inválidos');
    }
    const antes = semanalDe(this.empresaId, profissionalId);
    db.disponibilidade_semanal = rows('disponibilidade_semanal').filter(r => !(r.empresa_id === this.empresaId && (r.profissional_id || null) === (profissionalId || null)));
    for (const x of periodos) {
      rows('disponibilidade_semanal').push({ id: randomUUID(), empresa_id: this.empresaId, profissional_id: profissionalId, dia_semana: x.diaSemana, inicio: x.inicio, fim: x.fim, a_cada_semanas: x.aCadaSemanas || 1, semana_ancora: x.semanaAncora || null, created_by: actorId });
    }
    if (publicar && profissionalId) {
      const p = rows('profissionais').find(r => r.id === profissionalId);
      p.escala_publicada_em = clock.agora().toISOString();
      p.escala_publicada_por = actorId;
    }
    const depois = semanalDe(this.empresaId, profissionalId);
    evento(this.empresaId, { actor_id: actorId, acao: 'semanal_definir', profissional_id: profissionalId, antes, depois, decisoes });
    return { antes, depois };
  };

  P.criarExcecoesDisponibilidade = async function ({ excecoes, actorId, decisoes = [] }) {
    if (!actorId) throw new Error('disponibilidade: ator obrigatório');
    if (!Array.isArray(excecoes) || !excecoes.length || excecoes.length > 50) throw new Error('disponibilidade: exceções inválidas');
    const criadas = excecoes.map(x => {
      profDaEmpresa(this.empresaId, x.profissionalId || null);
      return { id: randomUUID(), empresa_id: this.empresaId, profissional_id: x.profissionalId || null, tipo: x.tipo, data_inicio: x.dataInicio, data_fim: x.dataFim, inicio: x.inicio || null, fim: x.fim || null, motivo: x.motivo || null, created_by: actorId, created_at: clock.agora().toISOString() };
    });
    rows('disponibilidade_excecoes').push(...criadas);
    const semEmpresa = criadas.map(({ empresa_id, ...r }) => r);
    evento(this.empresaId, { actor_id: actorId, acao: 'excecao_criar', profissional_id: criadas[0].profissional_id, depois: semEmpresa, decisoes });
    return { ids: criadas.map(c => c.id), depois: semEmpresa };
  };

  // Espelho da disponibilidade_lote (015): confere tudo antes; aplica pelas mesmas funções.
  P.aplicarLoteDisponibilidade = async function ({ semanais, excecoes, actorId, decisoes = [] }) {
    if (!actorId) throw new Error('disponibilidade: ator obrigatório');
    if (!semanais.length && !excecoes.length) throw new Error('disponibilidade: lote vazio ou grande demais');
    for (const x of [...semanais, ...excecoes]) profDaEmpresa(this.empresaId, x.profissionalId || null);
    for (const s of semanais) await this.definirDisponibilidadeSemanal({ profissionalId: s.profissionalId || null, periodos: s.periodos, publicar: !!s.publicar, actorId, decisoes });
    for (let i = 0; i < excecoes.length; i += 50) await this.criarExcecoesDisponibilidade({ excecoes: excecoes.slice(i, i + 50), actorId, decisoes });
    return { semanais: semanais.length, excecoes: excecoes.length };
  };

  // Espelho da disponibilidade_dias_substituir (043, D-130): mesmas recusas, mesma fatia e o mesmo
  // "nada mudou, nada grava". A defesa do D-046 por autoria fica na rota (aqui não há vínculos).
  P.substituirDiasDisponibilidade = async function ({ hoje, datas, alvos, actorId, decisoes = [] }) {
    const erro = (m, code = '22023') => Object.assign(new Error(m), { code });
    if (!actorId) throw erro('disponibilidade: ator sem vínculo ativo na empresa', 'P0001');
    const hojeReal = clock.agora().toISOString().slice(0, 10);
    const somar = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
    if (!hoje || hoje < somar(hojeReal, -1) || hoje > somar(hojeReal, 1)) throw erro('disponibilidade: data de hoje inválida');
    if (!Array.isArray(datas) || !datas.length || datas.length > 92) throw erro('disponibilidade: escolha de 1 a 92 datas');
    const ds = [...new Set(datas)].sort();
    if (ds.length !== datas.length) throw erro('disponibilidade: data repetida');
    if (ds[0] < hoje) throw erro('Não dá para mudar a escala de um dia que já passou.', 'P0001');
    if (!Array.isArray(alvos) || !alvos.length || alvos.length > 50) throw erro('disponibilidade: escolha de 1 a 50 alvos');
    const vistos = new Set();
    let linhas = 0;
    for (const a of alvos) {
      const prof = a.profissionalId || null;
      if (vistos.has(prof || 'unidade')) throw erro('disponibilidade: alvo repetido');
      vistos.add(prof || 'unidade');
      if (prof) profDaEmpresa(this.empresaId, prof);
      const xs = a.excecoes || [];
      const tipos = [...new Set(xs.map(x => x.tipo))];
      const permitidos = prof ? ['horario', 'ausencia'] : ['horario', 'fechamento'];
      if (!Array.isArray(a.excecoes) || tipos.some(t => !permitidos.includes(t)) || tipos.length > 1 || (['fechamento', 'ausencia'].includes(tipos[0]) && xs.length > 1) || xs.length > 12) {
        throw erro('disponibilidade: exceções do alvo inválidas');
      }
      for (const x of xs) {
        if (x.tipo === 'horario' && !(horaValida(x.inicio) && horaValida(x.fim) && x.fim > x.inicio)) throw erro('disponibilidade: horário inválido');
        if (x.tipo === 'ausencia' && (x.inicio || x.fim)) throw erro('disponibilidade: horário inválido');
      }
      const hs = xs.filter(x => x.tipo === 'horario').sort((p, q) => p.inicio.localeCompare(q.inicio));
      for (let i = 1; i < hs.length; i++) if (hs[i].inicio < hs[i - 1].fim) throw erro('disponibilidade: períodos sobrepostos');
      linhas += xs.length * ds.length;
    }
    if (linhas > 2000) throw erro('disponibilidade: alteração grande demais');

    const gerencia = (e, prof) => (e.profissional_id || null) === prof && (prof ? ['horario', 'ausencia'] : ['horario', 'fechamento']).includes(e.tipo);
    const cobre = (e, d) => String(e.data_inicio).slice(0, 10) <= d && d <= String(e.data_fim).slice(0, 10);
    const todas = rows('disponibilidade_excecoes');
    const minhas = todas.filter(e => e.empresa_id === this.empresaId);
    const antes = [];
    for (const a of alvos) for (const e of minhas) if (gerencia(e, a.profissionalId || null) && ds.some(d => cobre(e, d))) antes.push({ ...e });
    const snapshot = JSON.parse(JSON.stringify(todas));

    const novosIds = new Set();
    for (const a of alvos) {
      const prof = a.profissionalId || null;
      for (const d of ds) {
        for (const e of rows('disponibilidade_excecoes').filter(x => x.empresa_id === this.empresaId && gerencia(x, prof) && cobre(x, d) && !novosIds.has(x.id))) {
          const ini = String(e.data_inicio).slice(0, 10); const fim = String(e.data_fim).slice(0, 10);
          if (ini < d && fim > d) {
            e.data_fim = somar(d, -1);
            rows('disponibilidade_excecoes').push({ ...e, id: randomUUID(), data_inicio: somar(d, 1), data_fim: fim, created_at: clock.agora().toISOString() });
          } else if (ini < d) e.data_fim = somar(d, -1);
          else if (fim > d) e.data_inicio = somar(d, 1);
          else db.disponibilidade_excecoes = rows('disponibilidade_excecoes').filter(x => x.id !== e.id);
        }
        for (const x of a.excecoes) {
          const nova = { id: randomUUID(), empresa_id: this.empresaId, profissional_id: prof, tipo: x.tipo, data_inicio: d, data_fim: d, inicio: x.inicio || null, fim: x.fim || null,
            motivo: (x.motivo && String(x.motivo).trim()) || null, created_by: actorId, created_at: clock.agora().toISOString() };
          rows('disponibilidade_excecoes').push(nova);
          novosIds.add(nova.id);
        }
      }
    }

    const chaves = lista => lista.flatMap(e => ds.filter(d => cobre(e, d)).map(d => [e.profissional_id || '', e.tipo, d, e.inicio ? hhmm(e.inicio) : '', e.fim ? hhmm(e.fim) : '', e.motivo || ''].join('|'))).sort();
    const depoisLinhas = rows('disponibilidade_excecoes').filter(e => e.empresa_id === this.empresaId && alvos.some(a => gerencia(e, a.profissionalId || null)) && ds.some(d => cobre(e, d)));
    const versao = () => rows('disponibilidade_eventos').filter(e => e.empresa_id === this.empresaId && e.seq).length;
    if (JSON.stringify(chaves(antes)) === JSON.stringify(chaves(depoisLinhas))) {
      db.disponibilidade_excecoes = snapshot;
      return { removidas: [], criadas: [], mudou: false, versao: versao() };
    }
    const idsAntes = new Set(antes.map(e => e.id));
    const tocadas = rows('disponibilidade_excecoes').filter(e => e.empresa_id === this.empresaId && (idsAntes.has(e.id) || novosIds.has(e.id) || !snapshot.some(s => s.id === e.id)));
    const semEmpresa = ({ empresa_id, ...r }) => r;
    const profEvento = alvos.length === 1 && alvos[0].profissionalId ? alvos[0].profissionalId : null;
    if (antes.length) evento(this.empresaId, { actor_id: actorId, acao: 'excecao_remover', profissional_id: profEvento, antes: antes.map(semEmpresa), decisoes });
    if (tocadas.length) evento(this.empresaId, { actor_id: actorId, acao: 'excecao_criar', profissional_id: profEvento, depois: tocadas.map(semEmpresa), decisoes });
    return { removidas: antes.map(semEmpresa), criadas: tocadas.map(semEmpresa), mudou: true, versao: versao() };
  };

  P.removerExcecaoDisponibilidade = async function ({ id, actorId, decisoes = [] }) {
    if (!actorId) throw new Error('disponibilidade: ator obrigatório');
    const i = rows('disponibilidade_excecoes').findIndex(r => r.id === id && r.empresa_id === this.empresaId);
    if (i < 0) throw new Error('disponibilidade: exceção não encontrada na empresa');
    const [{ empresa_id, ...removida }] = rows('disponibilidade_excecoes').splice(i, 1);
    evento(this.empresaId, { actor_id: actorId, acao: 'excecao_remover', profissional_id: removida.profissional_id, antes: [removida], decisoes });
    return { removida };
  };
  P.encurtarExcecaoDisponibilidade = async function ({ id, dataInicio, dataFim, inicio = null, fim = null, actorId }) {
    if (!actorId) throw new Error('disponibilidade: ator obrigatório');
    const x = rows('disponibilidade_excecoes').find(r => r.id === id && r.empresa_id === this.empresaId);
    if (!x) throw new Error('disponibilidade: exceção não encontrada na empresa');
    const erro = m => Object.assign(new Error(m), { code: 'P0001' });
    if (!x.profissional_id || !['bloqueio', 'ausencia'].includes(x.tipo)) throw erro('Só bloqueio ou ausência de profissional pode ser encurtado.');
    if (!dataInicio || !dataFim || dataFim < dataInicio || dataInicio < x.data_inicio || dataFim > x.data_fim) throw erro('Encurtar: as datas precisam ficar dentro das do bloqueio original.');
    if (x.tipo === 'bloqueio' && (!inicio || !fim || fim <= inicio || inicio < hhmm(x.inicio) || fim > hhmm(x.fim))) throw erro('Encurtar: o horário precisa ficar dentro do bloqueio original.');
    if (x.tipo === 'ausencia' && (inicio || fim)) throw erro('Ausência é o dia inteiro: encurte pelas datas.');
    if (dataInicio === x.data_inicio && dataFim === x.data_fim && (inicio || null) === (x.inicio ? hhmm(x.inicio) : null) && (fim || null) === (x.fim ? hhmm(x.fim) : null)) throw erro('Encurtar: nada mudou.');
    const { empresa_id, ...antes } = { ...x };
    Object.assign(x, { data_inicio: dataInicio, data_fim: dataFim, inicio: inicio || null, fim: fim || null });
    const { empresa_id: _e, ...depois } = { ...x };
    evento(this.empresaId, { actor_id: actorId, acao: 'excecao_encurtar', profissional_id: x.profissional_id, antes: [antes], depois: [depois] });
    return { antes, depois };
  };

  P.aceitarEscalaDisponibilidade = async function ({ profissionalId, eventoId, actorId }) {
    const erro = m => Object.assign(new Error(m), { code: 'P0001' });
    const eventos = rows('disponibilidade_eventos').filter(e => e.empresa_id === this.empresaId && e.profissional_id === profissionalId);
    const ult = eventos.filter(e => e.acao === 'semanal_definir').pop();
    if (!ult) throw erro('Ainda não há escala definida para aceitar.');
    if (ult.id !== eventoId) throw erro('A escala mudou depois que você abriu a tela. Confira a nova e aceite de novo.');
    const ja = eventos.find(e => e.acao === 'semanal_aceitar' && e.depois[0] && e.depois[0].eventoId === eventoId);
    if (ja) return { eventoAceite: ja.id, jaAceita: true };
    const e = evento(this.empresaId, { actor_id: actorId, acao: 'semanal_aceitar', profissional_id: profissionalId, depois: [{ eventoId: ult.id, hashEscala: ult.hash, periodos: ult.depois }] });
    return { eventoAceite: e.id, jaAceita: false };
  };

  P.conferirCadeiaDisponibilidade = async function () {
    const cadeia = rows('disponibilidade_eventos').filter(e => e.empresa_id === this.empresaId && e.seq);
    let prev = sha(`base|${this.empresaId}`);
    for (let i = 0; i < cadeia.length; i++) {
      const e = cadeia[i];
      if (e.seq !== i + 1) return { ok: false, total: i, legado: 0, quebraEm: i + 1, eventoId: e.id, motivo: 'falta um evento na sequência' };
      if (e.hash_anterior !== prev) return { ok: false, total: i, legado: 0, quebraEm: e.seq, eventoId: e.id, motivo: 'o elo com o evento anterior não confere' };
      if (e.hash !== sha(textoEvento(e))) return { ok: false, total: i, legado: 0, quebraEm: e.seq, eventoId: e.id, motivo: 'o conteúdo do evento foi alterado' };
      prev = e.hash;
    }
    return { ok: true, total: cadeia.length, legado: 0, ultimoSeq: cadeia.length, ultimoHash: cadeia.length ? prev : null };
  };
  return db;
}

// Mesma conversão da migration 013 (disponibilidade_converter_legado): o horário que vale hoje
// vira regra semanal (almoço da empresa vira intervalo) e quem existe fica com escala publicada.
function converterDisponibilidadeLegada(db) {
  const { periodosDaUnidade, periodosDoProfissional, periodosExtrasDaUnidade } = require('../engines/disponibilidadeLegado');
  db.disponibilidade_semanal = db.disponibilidade_semanal || [];
  db.disponibilidade_excecoes = db.disponibilidade_excecoes || [];
  db.disponibilidade_eventos = db.disponibilidade_eventos || [];
  db.escala_modelos = db.escala_modelos || [];
  const linha = (empresaId, profissionalId, x) => db.disponibilidade_semanal.push({
    id: randomUUID(), empresa_id: empresaId, profissional_id: profissionalId, dia_semana: x.diaSemana, inicio: x.inicio, fim: x.fim, a_cada_semanas: 1, semana_ancora: null
  });
  for (const e of db.empresas || []) {
    if (db.disponibilidade_semanal.some(r => r.empresa_id === e.id)) continue;
    const unidade = periodosDaUnidade(e);
    const porProf = (db.profissionais || []).filter(x => x.empresa_id === e.id).map(p => ({ p, periodos: periodosDoProfissional(p, e) }));
    [...unidade, ...periodosExtrasDaUnidade(unidade, porProf.map(x => x.periodos))].forEach(x => linha(e.id, null, x));
    porProf.forEach(({ p, periodos }) => periodos.forEach(x => linha(e.id, p.id, x)));
  }
  for (const p of db.profissionais || []) if (!p.escala_publicada_em) p.escala_publicada_em = '2026-01-01T00:00:00.000Z';
}

module.exports = { installMemoryBackend };
