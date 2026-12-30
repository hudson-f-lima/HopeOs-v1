const { SupabaseRepository } = require('../repositories/SupabaseRepository');
const { metricasDoPeriodo } = require('../engines/insights/metricasPeriodo');
const { computeDesempenho, computeMetas, computeMetaSalao } = require('../engines/insights/gamificacao');
const { computeRitmoDia } = require('../engines/insights/ritmoDia');
const { idsAgendaDoRecibo } = require('../engines/insights/eventosProducao');
const { podeUnidadeDoAgendamento } = require('../security/agendaUnidade');
const { env } = require('../config/env');
const { createAppError } = require('../errors');

async function carregarVisao({ auth, scope, mes, hoje, agoraMinuto, own, verGanhos, verMetas, professionalAccount }) {
  const [ano, numero] = mes.split('-').map(Number);
  const inicio = mes + '-01', ultimo = new Date(Date.UTC(ano, numero, 0)).toISOString().slice(0, 10);
  const fim = ultimo < hoje ? ultimo : hoje;
  const repo = new SupabaseRepository(scope.empresa_id), f = { empresa_id: scope.empresa_id };
  const [profissionais, comandos, comandoItens, estornos, estornoItens, agenda, metas, empresa, servicos, unidades] = await Promise.all([
    repo.list('profissionais', f, { campos: 'id,nome,ativo,overrides,horario,escala_publicada_em' }), repo.list('comandos', f),
    repo.list('comando_itens', f), repo.list('comanda_estornos', f), repo.list('comanda_estorno_itens', f),
    repo.list('agendamentos', f), verMetas ? repo.list('metas', { ...f, mes }) : [], repo.empresaComEscalaHistorica(), repo.list('servicos', f), repo.list('unidades', f, { campos: 'id,nome,ativo' })
  ]);
  const localAuth = { ...auth, unit_id: scope.unidade_id };
  const porId = new Map(agenda.map(a => [String(a.id).toLowerCase(), a]));
  const cs = comandos.filter(c => String(c.data || '').slice(0,10) <= fim).filter(c => {
    const ids = idsAgendaDoRecibo(c);
    return ids.length ? ids.every(id => porId.has(id) && podeUnidadeDoAgendamento(localAuth, porId.get(id)))
      : podeUnidadeDoAgendamento(localAuth, { unidade_id: null });
  });
  const ids = new Set(cs.map(c => c.id));
  const pessoas = profissionais.filter(p => p.ativo !== false && (!own || p.id === auth.profissional_id));
  const meusIds = new Set(pessoas.map(p => p.id));
  const itens = comandoItens.filter(i => ids.has(i.comando_id) && (!own || meusIds.has(i.profissional_id)));
  const itensIds = new Set(itens.map(i => i.id));
  const es = estornos.filter(e => ids.has(e.comando_id) && String(e.data || '').slice(0,10) <= fim);
  const eis = estornoItens.filter(i => itensIds.has(i.comando_item_id));
  const ags = agenda.filter(a => podeUnidadeDoAgendamento(localAuth, a) && (!own || meusIds.has(a.profissional_id)));
  const entrada = { comandos: cs, comandoItens: itens, estornos: es, estornoItens: eis, agendamentos: ags, profissionais: pessoas, empresa: empresa || {} };
  const desempenho = computeDesempenho({ ...entrada, mes });
  const metasLocais = metas.filter(m => !own || meusIds.has(m.profissional_id));
  const calculadas = computeMetas({ metas: metasLocais, desempenho, mes });
  // A trilha histórica canônica reconstrói por empresa/profissional e não por unidade.
  // Só a empresa de unidade única permite atribuir esse denominador sem inferência.
  const escalaAtribuivel = unidades.length === 1 && unidades[0].id === scope.unidade_id;
  const ritmo = escalaAtribuivel && mes === hoje.slice(0, 7) ? computeRitmoDia({ ...entrada, metas: metasLocais, hoje, agoraMinuto, empresaId: scope.empresa_id, servicos }) : null;
  if (verGanhos && !professionalAccount) throw createAppError('ONDA05_UNAVAILABLE', 'Serviço de contas financeiras indisponível.', 503);
  const saldos = verGanhos ? await professionalAccount.getTeamSummary(scope) : { colaboradores: [] };
  const porSaldo = new Map(saldos.colaboradores.map(p => [p.profissional_id, p]));
  const linhas = pessoas.map(p => {
    const meta = calculadas.find(m => m.profissionalId === p.id && m.tipo === 'faturamento');
    const prod = desempenho.find(d => d.profissionalId === p.id);
    const dados = { ...entrada, profissionais: [p], comandoItens: itens.filter(i => i.profissional_id === p.id), agendamentos: ags.filter(a => a.profissional_id === p.id) };
    const m13 = escalaAtribuivel ? metricasDoPeriodo(dados, inicio, fim, env.APP_TIMEZONE) : null;
    return { profissional_id: p.id, nome: p.nome || 'Profissional sem nome', meta: meta || null,
      producao_centavos: verGanhos ? (prod?.faturamentoCentavos || 0) : null,
      rendimento_hora_cents: verGanhos ? (m13?.rendimento_hora_cents ?? null) : null,
      status_base: m13?.status_base || 'sem_base',
      liquido_centavos: verGanhos ? (porSaldo.get(p.id)?.liquido_centavos || '0') : null };
  });
  let pulso = null;
  if (verMetas) {
    if (own) {
      const m = linhas[0]?.meta;
      pulso = m ? { temMetas: true, metaCentavos: m.alvo, realizadoCentavos: m.realizado, percentual: m.percentual } : { temMetas: false };
    } else pulso = computeMetaSalao({ metas: metasLocais, comandos: cs, estornos: es, mes });
  }
  const ritmoAlvo = own ? ritmo?.profissionais.find(p => p.profissionalId === auth.profissional_id) : ritmo?.salao;
  // Mesmo motor/cálculo; detalhe somente com escala explícita e dias restantes.
  const r = ritmoAlvo?.meta;
  const escalaCompleta = pessoas.length > 0 && pessoas.every(p => empresa?.disponibilidade
    ? Boolean(p.escala_publicada_em) : Boolean(p.horario && Object.keys(p.horario).length));
  const ritmoDetalhe = escalaCompleta && ritmoAlvo?.fonteDias === 'escala' && r?.diasRestantes > 0 &&
    [r.diasRestantes, r.feitoHojeCentavos, r.jaNaAgendaCentavos, r.faltaCentavos].every(Number.isSafeInteger)
    ? { dias_restantes: r.diasRestantes, feito_hoje_centavos: r.feitoHojeCentavos,
      previsto_agenda_centavos: r.jaNaAgendaCentavos, falta_hoje_centavos: r.faltaCentavos, estimativa: true }
    : null;

  return { periodo: { inicio, fim, label: `${inicio} – ${fim}`, escopo: 'unidade', empresa_id: scope.empresa_id, unidade_id: scope.unidade_id, unidade_nome: unidades.find(u => u.id === scope.unidade_id)?.nome || null, timezone: env.APP_TIMEZONE },
    escopo_meta: 'empresa', base_escala: escalaAtribuivel ? 'empresa_unica_unidade' : 'sem_vinculo_historico_de_unidade',
    pulso: pulso && { ...pulso, base: own ? 'servicos' : 'servicos_e_produtos', ritmo_base: 'servicos_e_produtos', ritmo_diario_centavos: ritmoAlvo?.meta?.metaDiaCentavos ?? null, ritmo_detalhe: ritmoDetalhe }, linhas,
    saldo_label: 'Saldo atual desta unidade', pode_extrato: verGanhos };
}
module.exports = { carregarVisao };
