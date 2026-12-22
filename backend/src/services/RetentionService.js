const { computeReguaFaltas } = require('../engines/NoShowLadder');
const { SupabaseRepository } = require('../repositories/SupabaseRepository');
const { createAppError } = require('../errors');
const retention = require('../engines/insights/retention');
const { computeOportunidadesHoje } = require('../engines/insights/oportunidades');
const { prazoCancelamentoMin } = require('../engines/AgendaPoliticaEngine');
const { agoraNoFuso } = require('../engines/SlotEngine');
const { env } = require('../config/env');
const clock = require('../config/clock');

// Hoje no fuso da empresa (APP_TIMEZONE; antes fixo em America/Sao_Paulo).
function todaySaoPaulo() {
  return agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data;
}

// Janela de histórico de compras das Oportunidades de hoje (D-090).
const JANELA_OPORTUNIDADES_DIAS = 365;
// Linhas de `quemChamar`: a rota da retenção devolve 20; as Oportunidades pedem 100, porque quem já tem
// horário sai da lista depois.
const LIMITE_QUEM_CHAMAR = 20;
const LIMITE_QUEM_CHAMAR_OPORTUNIDADES = 100;

function byId(rows) {
  return new Map((rows || []).map(row => [row.id, row]));
}

function groupByCliente(comandos) {
  const map = new Map();
  (comandos || []).forEach(command => {
    if (!command.cliente_id) return;
    if (!map.has(command.cliente_id)) map.set(command.cliente_id, []);
    map.get(command.cliente_id).push(command);
  });
  return map;
}

function serviceHistoryFromCommands(comandos, comandoItens, clienteId = null) {
  const commandsById = byId(comandos || []);
  return (comandoItens || [])
    .filter(item => item.tipo === 'servico' && item.servico_id && item.comando_id)
    .map(item => {
      const command = commandsById.get(item.comando_id);
      if (!command || (clienteId && command.cliente_id !== clienteId)) return null;
      return {
        comando_id: command.id,
        cliente_id: command.cliente_id,
        servico_id: item.servico_id,
        data: command.data,
        hora: command.hora || command.horario,
        created_at: command.created_at
      };
    })
    .filter(Boolean);
}

function dominantServiceFromHistory(history) {
  const counts = {};
  (history || []).forEach(item => {
    if (!item.servico_id) return;
    counts[item.servico_id] = (counts[item.servico_id] || 0) + 1;
  });
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}

function computeNovosRetention(comandos, hoje) {
  const grouped = groupByCliente(comandos);
  let total1aVisita90d = 0;
  let voltaram = 0;

  grouped.forEach(clientCommands => {
    const sorted = [...clientCommands].filter(c => c.data).sort((a, b) => String(a.data).localeCompare(String(b.data)));
    if (!sorted.length) return;
    const daysFromFirst = retention.daysBetween(sorted[0].data, hoje);
    if (daysFromFirst !== null && daysFromFirst <= 90) {
      total1aVisita90d += 1;
      if (sorted.length > 1) voltaram += 1;
    }
  });

  return {
    total1aVisita90d,
    voltaram,
    pct: total1aVisita90d ? Math.round((voltaram / total1aVisita90d) * 1000) / 10 : 0
  };
}

function commandCreatedAt(command) {
  if (command.created_at) {
    const created = new Date(command.created_at);
    if (!Number.isNaN(created.getTime())) return created;
  }
  if (command.data) {
    // data + hora são locais (fuso da empresa); HH:MM:SS aceito.
    const created = retention.scheduledDateTime({ data: command.data, horario: command.hora || '00:00' }, env.APP_TIMEZONE);
    if (created && !Number.isNaN(created.getTime())) return created;
  }
  return null;
}

// Rebooking: fração das comandas (com cliente e instante conhecido) seguidas, em até 24 h, de um
// agendamento criado pelo mesmo cliente. D-096: a mesma regra, sem varrer todos os agendamentos para cada
// comanda (antes: comandas × agendamentos, 23,5 milhões de comparações com 4.200 × 5.600, e o instante da
// comanda calculado duas vezes). Agora os instantes de criação dos agendamentos ficam por cliente, em
// ordem, e cada comanda procura por busca binária o primeiro >= o dela. O gate de equivalência compara com
// a versão anterior (tests/retention-rebooking-equivalencia.test.js).
const DIA_MS = 24 * 60 * 60 * 1000;
function computeRebookingRate(comandos, agendamentos) {
  const elegiveis = [];
  for (const command of comandos || []) {
    if (!command.cliente_id) continue;
    const created = commandCreatedAt(command);
    if (created) elegiveis.push([command.cliente_id, created.getTime()]);
  }
  if (!elegiveis.length) return 0;

  const criadosPorCliente = new Map();
  for (const agendamento of agendamentos || []) {
    if (!agendamento.cliente_id || !agendamento.created_at) continue;
    const t = new Date(agendamento.created_at).getTime();
    if (Number.isNaN(t)) continue;
    const lista = criadosPorCliente.get(agendamento.cliente_id);
    if (lista) lista.push(t); else criadosPorCliente.set(agendamento.cliente_id, [t]);
  }
  for (const lista of criadosPorCliente.values()) lista.sort((a, b) => a - b);

  let rebooked = 0;
  for (const [clienteId, t] of elegiveis) {
    const lista = criadosPorCliente.get(clienteId);
    if (!lista) continue;
    let lo = 0; let hi = lista.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (lista[m] < t) lo = m + 1; else hi = m; }
    if (lo < lista.length && lista[lo] - t <= DIA_MS) rebooked += 1;
  }

  return Math.round((rebooked / elegiveis.length) * 1000) / 10;
}

// Cálculo da retenção sobre o que lerBaseRetencao leu (D-096: separado da leitura). Sem I/O.
// `limiteQuemChamar` só corta a lista já ordenada.
function calcularRetencao({ clientes, comandos, comandoItens, agendamentos }, { financeiro = false, contato = false, hoje, limiteQuemChamar = LIMITE_QUEM_CHAMAR, agendaScope = null } = {}) {
  const clientesById = byId(clientes);
  const comandosByCliente = groupByCliente(comandos);
  const rfm = retention.computeRfm(comandos, hoje);
  const intervaloPorServico = retention.prepararIntervaloPorServico(comandos, comandoItens);
  const segmentosMap = new Map(retention.SEGMENTS.map(segment => [
    segment.nome,
    { nome: segment.nome, label: segment.label, n: 0, valor180dCentavos: 0 }
  ]));

  const comHorario = new Set((agendamentos || []).filter(a =>
    a.cliente_id && agendaScope && (a.unidade_id ? agendaScope.unidadeIds?.includes(a.unidade_id) : agendaScope.incluirSemUnidade) &&
    ['agendado', 'confirmado', 'aguardando', 'em_atendimento'].includes(a.status) &&
    String(a.data || '').slice(0, 10) >= hoje).map(a => a.cliente_id));
  const quemChamar = [];
  const assinaturaCandidatos = [];

  rfm.clientes.forEach(entry => {
    const cliente = clientesById.get(entry.clienteId) || {};
    const segment = financeiro && segmentosMap.get(entry.segmento);
    if (segment) {
      segment.n += 1;
      segment.valor180dCentavos += entry.valor180dCentavos;
    }

    const churn = retention.computeChurnRisk({
      comandosCliente: comandosByCliente.get(entry.clienteId) || [],
      intervaloPorServico,
      hoje,
      valor180dCentavos: entry.valor180dCentavos
    });

    if (!comHorario.has(entry.clienteId) && churn.risco !== 'ok' && (!financeiro || churn.prioridade > 0)) {
      quemChamar.push({
        clienteId: entry.clienteId,
        nome: cliente.nome || 'Cliente',
        ...(contato ? { whatsapp: cliente.whatsapp || null } : {}),
        diasDesdeUltima: churn.diasDesdeUltima,
        intervaloMedianoDias: churn.intervaloMedianoDias,
        risco: churn.risco,
        ...(financeiro ? { valor180dCentavos: entry.valor180dCentavos, prioridade: churn.prioridade } : {})
      });
    }

    if (financeiro && entry.visitas180d >= 4 && entry.mScore >= 4) {
      assinaturaCandidatos.push({
        clienteId: entry.clienteId,
        nome: cliente.nome || 'Cliente',
        visitas180d: entry.visitas180d,
        gastoMensalMedioCentavos: Math.round(entry.valor180dCentavos / 6)
      });
    }
  });

  // A operação prioriza os dias de atraso em relação ao intervalo habitual.
  const atraso = c => c.diasDesdeUltima - c.intervaloMedianoDias;
  quemChamar.sort(financeiro
    ? (a, b) => b.prioridade - a.prioridade
    : (a, b) => atraso(b) - atraso(a) || a.clienteId.localeCompare(b.clienteId));

  return {
    quemChamar: quemChamar.slice(0, limiteQuemChamar),
    novosRetencao: computeNovosRetention(comandos, hoje),
    rebookingRatePct: computeRebookingRate(comandos, agendamentos),
    ...(financeiro ? {
      segmentos: Array.from(segmentosMap.values()),
      assinaturaCandidatos: assinaturaCandidatos.sort((a, b) => b.gastoMensalMedioCentavos - a.gastoMensalMedioCentavos).slice(0, 20)
    } : {})
  };
}

const inicioJanelaOportunidades = hoje => retention.addDays(hoje, -JANELA_OPORTUNIDADES_DIAS);

// Cálculo das Oportunidades sobre o que lerBaseOportunidades leu (D-096: separado da leitura). Sem I/O.
function calcularOportunidades({ agendamentos, clientes, produtos, profissionais, comandos, comandoItens, estornoItens }, quemChamar, { financeiro = false, contato = false, hoje }) {
  const nomeProfissional = new Map(profissionais.map(p => [p.id, p.nome]));
  const doDia = agendamentos
    .filter(a => a.data === hoje)
    .map(a => ({ ...a, profissional_nome: nomeProfissional.get(a.profissional_id) || null }));
  return computeOportunidadesHoje({
    clientes, comandos, comandoItens, estornoItens, produtos, hoje, financeiro, contato,
    agendamentosHoje: doDia, agendamentosFuturos: agendamentos, quemChamar
  });
}

class RetentionService {
  constructor(empresaId, agendaScope = null) {
    if (!empresaId) throw new Error('RetentionService exige empresaId');
    this.repo = new SupabaseRepository(empresaId);
    this.agendaScope = typeof agendaScope === 'string' ? { unidadeIds: [agendaScope], incluirSemUnidade: false } : agendaScope;
  }

  async loadRetentionInsights({ financeiro = false, contato = false, hoje = todaySaoPaulo(), limiteQuemChamar = LIMITE_QUEM_CHAMAR } = {}) {
    const base = await this.lerBaseRetencao({ financeiro, contato });
    return calcularRetencao(base, { financeiro, contato, hoje, limiteQuemChamar, agendaScope: this.agendaScope });
  }

  // Leitura da retenção (D-096: separada do cálculo para o resumo do Painel ler uma vez só).
  async lerBaseRetencao({ financeiro = false, contato = false } = {}) {
    const filtro = { empresa_id: this.repo.empresaId };
    const camposComanda = 'id,cliente_id,status,data,hora,created_at';
    const ler = (tabela, campos) => this.repo.list(tabela, filtro, { campos, ordem: 'id' });
    const [clientes, comandos, comandoItens, agendamentos] = await Promise.all([
      ler('clientes', contato ? 'id,nome,whatsapp' : 'id,nome'),
      ler('comandos', financeiro ? `${camposComanda},total_recebido_centavos` : camposComanda),
      ler('comando_itens', 'comando_id,tipo,servico_id'),
      ler('agendamentos', 'cliente_id,created_at,data,status,unidade_id')
    ]);
    return { clientes, comandos, comandoItens, agendamentos };
  }

  // Oportunidades de hoje (D-090). Histórico de compras: JANELA_OPORTUNIDADES_DIAS para trás, aplicado às
  // comandas; dos itens só vêm os de produto e das tabelas de estorno só as colunas do cruzamento.
  // `quemChamar` reaproveita loadRetentionInsights (mesma regra e mesma ordem), pedindo mais linhas
  // porque quem já tem horário sai da lista depois.
  async loadOportunidadesHoje({ financeiro = false, contato = false, hoje = todaySaoPaulo() } = {}) {
    const [retencao, base] = await Promise.all([
      this.loadRetentionInsights({ financeiro, contato, hoje, limiteQuemChamar: LIMITE_QUEM_CHAMAR_OPORTUNIDADES }),
      this.lerBaseOportunidades({ financeiro, contato, hoje })
    ]);
    return calcularOportunidades(base, retencao.quemChamar, { financeiro, contato, hoje });
  }

  // Leitura das Oportunidades. `semClientesNemComandas` (D-096, resumo do Painel): clientes e comandas vêm da
  // leitura da retenção feita na mesma requisição.
  async lerBaseOportunidades({ financeiro = false, contato = false, hoje = todaySaoPaulo(), semClientesNemComandas = false } = {}) {
    const filtro = { empresa_id: this.repo.empresaId };
    const ler = (tabela, campos, extra = {}) => this.repo.list(tabela, filtro, { campos, ordem: 'id', ...extra });
    const [agendamentos, clientes, produtos, profissionais, comandos, comandoItens, estornoItens] = await Promise.all([
      ler('agendamentos', 'id,cliente_id,profissional_id,data,horario,status', { inicio: hoje, ...(this.agendaScope || {}) }),
      semClientesNemComandas ? null : ler('clientes', contato ? 'id,nome,whatsapp' : 'id,nome'),
      ler('produtos', financeiro ? 'id,nome,ativo,preco_venda_centavos' : 'id,nome,ativo'),
      ler('profissionais', 'id,nome'),
      semClientesNemComandas ? null : ler('comandos', 'id,cliente_id,data,status', { inicio: inicioJanelaOportunidades(hoje) }),
      this.repo.list('comando_itens', { ...filtro, tipo: 'produto' }, { campos: 'id,comando_id,tipo,produto_id,quantidade', ordem: 'id' }),
      ler('comanda_estorno_itens', 'comando_item_id,quantidade')
    ]);
    return { agendamentos, clientes, produtos, profissionais, comandos, comandoItens, estornoItens };
  }

  // Resumo do Painel (D-096): a retenção é lida e calculada UMA vez e serve à face Clientes (o mesmo JSON de
  // GET /insights/retention) e às Oportunidades (o mesmo JSON de GET /insights/oportunidades).
  //   - As leituras próprias das Oportunidades correm junto com a da retenção (como antes, em rotas paralelas).
  //   - Clientes e comandas das Oportunidades saem da leitura da retenção: os mesmos campos (ou mais), a mesma
  //     ordem, e as comandas passam pelo mesmo filtro do repositório (`data >= início da janela`).
  //   - O cálculo pede as LIMITE_QUEM_CHAMAR_OPORTUNIDADES primeiras linhas de `quemChamar`; a retenção devolve as
  //     LIMITE_QUEM_CHAMAR primeiras dessa mesma lista ordenada, que são as que GET /insights/retention devolve.
  // Erro só das Oportunidades vem em `erroOportunidades` (a retenção segue); erro na leitura da retenção lança.
  async loadClientesDoPainel({ financeiro = false, contato = false, hoje = todaySaoPaulo() } = {}) {
    const [base, extra] = await Promise.all([
      this.lerBaseRetencao({ financeiro, contato }),
      this.lerBaseOportunidades({ financeiro, contato, hoje, semClientesNemComandas: true }).then(b => ({ b }), erro => ({ erro }))
    ]);
    const retencao = calcularRetencao(base, { financeiro, contato, hoje, limiteQuemChamar: LIMITE_QUEM_CHAMAR_OPORTUNIDADES, agendaScope: this.agendaScope });
    let oportunidades = null;
    let erroOportunidades = extra.erro || null;
    if (!erroOportunidades) {
      const desde = inicioJanelaOportunidades(hoje);
      const daRetencao = { clientes: base.clientes, comandos: base.comandos.filter(c => c.data >= desde) };
      try { oportunidades = calcularOportunidades({ ...extra.b, ...daRetencao }, retencao.quemChamar, { financeiro, contato, hoje }); } catch (err) { erroOportunidades = err; }
    }
    return { retencao: { ...retencao, quemChamar: retencao.quemChamar.slice(0, LIMITE_QUEM_CHAMAR) }, oportunidades, erroOportunidades };
  }

  async loadClientReliability(clienteId, hoje = todaySaoPaulo()) {
    const [clientes, agendamentos, empresas] = await Promise.all([
      this.repo.list('clientes', { empresa_id: this.repo.empresaId, id: clienteId }),
      this.repo.list('agendamentos', { empresa_id: this.repo.empresaId, cliente_id: clienteId }),
      this.repo.list('empresas', { id: this.repo.empresaId })
    ]);
    const empresa = empresas[0] || {};

    const cliente = clientes[0];
    if (!cliente) {
      throw createAppError('CLIENT_NOT_FOUND', `Cliente nao encontrado: ${clienteId}`, 404, { clienteId });
    }

    // D-049: tardio pelo prazo do serviço ou do salão (o mesmo que o cliente vê no link).
    const servicos = await this.repo.list('servicos', { empresa_id: this.repo.empresaId });
    const porId = new Map(servicos.map(sv => [sv.id, sv]));
    // D-051: cancelamentos com a vaga repassada a outro cliente não contam.
    const repassadas = await this.repo.list('agendamento_eventos', { empresa_id: this.repo.empresaId, tipo: 'vaga_repassada' }).catch(() => []);
    const vagasRepassadas = new Set(repassadas.map(e => e.agendamento_id));
    const result = retention.computeReliability(agendamentos, hoje, { prazoMinDe: a => prazoCancelamentoMin(empresa, porId.get(a.servico_id)), vagasRepassadas });
    const faltasCadastro = Number(cliente.faltas || 0);
    return {
      clienteId,
      score: result.score,
      faixa: result.faixa,
      fatores: result.fatores,
      faltasCadastro,
      divergencia: faltasCadastro !== result.fatores.noShows365d,
      regua: computeReguaFaltas(agendamentos, { alerta: empresa.regua_alerta_faltas ?? 2, sinal: empresa.regua_sinal_faltas ?? 3 }, hoje)
    };
  }

  async loadAttachInsights() {
    const [comandoItens, servicos, produtos] = await Promise.all([
      this.repo.list('comando_itens', { empresa_id: this.repo.empresaId }),
      this.repo.list('servicos', { empresa_id: this.repo.empresaId }),
      this.repo.list('produtos', { empresa_id: this.repo.empresaId })
    ]);

    const servicosById = byId(servicos);
    const produtosById = byId(produtos);
    const attach = retention.computeAttach(comandoItens);

    return {
      attachRatePct: attach.attachRatePct,
      sugestoes: attach.sugestoes.map(sugestao => ({
        ...sugestao,
        servicoNome: servicosById.get(sugestao.servicoId)?.nome || sugestao.servicoNome,
        produtos: sugestao.produtos.map(produto => ({
          ...produto,
          nome: produtosById.get(produto.produtoId)?.nome || produto.nome
        }))
      }))
    };
  }

  async loadRebookingSuggestion(clienteId, servicoId = null, hoje = todaySaoPaulo()) {
    const [clientes, comandos, comandoItens] = await Promise.all([
      this.repo.list('clientes', { empresa_id: this.repo.empresaId, id: clienteId }, { campos: 'id', ordem: 'id' }),
      this.repo.list('comandos', { empresa_id: this.repo.empresaId }, { campos: 'id,cliente_id,data,hora,created_at', ordem: 'id' }),
      // created_at primeiro: no empate de serviço dominante vence o que apareceu antes.
      this.repo.list('comando_itens', { empresa_id: this.repo.empresaId }, { campos: 'comando_id,tipo,servico_id', ordem: ['created_at', 'id'] })
    ]);

    if (!clientes[0]) {
      throw createAppError('CLIENT_NOT_FOUND', `Cliente nao encontrado: ${clienteId}`, 404, { clienteId });
    }

    const clientHistory = serviceHistoryFromCommands(comandos, comandoItens, clienteId);
    const globalHistory = serviceHistoryFromCommands(comandos, comandoItens);
    const selectedServiceId = servicoId || dominantServiceFromHistory(clientHistory);

    return retention.computeRebooking(clientHistory, selectedServiceId, {
      globalHistorico: globalHistory,
      hoje
    });
  }
}

module.exports = { RetentionService, todaySaoPaulo, computeRebookingRate };
