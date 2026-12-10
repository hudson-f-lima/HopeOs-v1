// Ficha inteligente do cliente (Etapa 1B, leitura pura sobre dados já existentes em 001–031).
// Sem efeitos colaterais nem consultas ao banco; o RBAC é aplicado aqui além do recorte da rota:
//   - clientes:contato -> libera WhatsApp, observações, aniversário completo, e-mail e CPF;
//     sem ela (profissional), expõe somente nome, apelido e aniversário DD/MM (sem ano, Q5).
//   - painel:financeiro -> libera total gasto e ticket médio (nunca vaza para recepção/profissional).
//   - ownProfissionalId -> restringe o histórico de agendamentos ao próprio profissional.
const { computeReliability, isClosedCommand } = require('./retention');
const { comandasEstornadasTotal, diasEntre } = require('../EstornoEngine');
const { situacao, historicoDoCiclo } = require('../AssinaturaCicloEngine');

const STATUS_ABERTOS = new Set(['agendado', 'confirmado', 'aguardando', 'em_atendimento']);
const STATUS_ESPERA_ABERTOS = new Set(['aguardando', 'contatado']);

function dia(v) {
  const s = v ? String(v).slice(0, 10) : '';
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

function hhmm(v) {
  return v ? String(v).slice(0, 5) : null;
}

function formatDiaMes(iso) {
  const d = dia(iso);
  if (!d) return null;
  const [, mm, dd] = d.split('-');
  return `${dd}/${mm}`;
}

function projetarCliente(cliente, verContato) {
  const aniversarioIso = dia(cliente.aniversario) || null;
  const base = {
    id: cliente.id,
    nome: cliente.nome,
    ativo: cliente.ativo !== false,
    ...(cliente.apelido ? { apelido: cliente.apelido } : {}),
    aniversarioDiaMes: formatDiaMes(aniversarioIso)
  };
  if (!verContato) return base;
  return {
    ...base,
    whatsapp: cliente.whatsapp || null,
    observacoes: cliente.observacoes || null,
    aniversario: aniversarioIso,
    email: cliente.email || null,
    cpf: cliente.cpf || null,
    aceitaMensagens: cliente.aceita_mensagens === true,
    optOutEm: cliente.opt_out_em || null,
    optOutOrigem: cliente.opt_out_origem || null,
    faltas: Number(cliente.faltas || 0)
  };
}

function topFrequencia(contagem, mapaNomes, chaveId, limite = 3) {
  return [...contagem.entries()]
    .sort((a, b) => b[1] - a[1] || String(mapaNomes.get(a[0]) || '').localeCompare(String(mapaNomes.get(b[0]) || ''), 'pt-BR'))
    .slice(0, limite)
    .map(([id, vezes]) => ({ [chaveId]: id, nome: mapaNomes.get(id) || 'Removido', vezes }));
}

function calcularFinanceiro(comandos, estornos) {
  const fechadas = (comandos || []).filter(isClosedCommand);
  const ids = new Set(fechadas.map(c => c.id));
  const estornosDaCoorte = (estornos || []).filter(e => ids.has(e.comando_id));
  const totaisEstornadas = comandasEstornadasTotal(estornosDaCoorte);
  const validas = fechadas.filter(c => !totaisEstornadas.has(c.id));
  const idsValidas = new Set(validas.map(c => c.id));
  const bruto = validas.reduce((s, c) => s + Number(c.itens_liquidos_centavos ?? c.total_recebido_centavos ?? 0), 0);
  const estornadoParcial = estornosDaCoorte
    .filter(e => idsValidas.has(e.comando_id))
    .reduce((s, e) => s + Number(e.itens_centavos || 0), 0);
  const totalGastoCentavos = Math.max(0, bruto - estornadoParcial);
  const datas = validas.map(c => dia(c.data)).filter(Boolean).sort();
  return {
    totalGastoCentavos,
    ticketMedioCentavos: validas.length ? Math.round(totalGastoCentavos / validas.length) : null,
    totalComandas: validas.length,
    ultimaComandaData: datas.length ? datas[datas.length - 1] : null
  };
}

function resumirAssinaturas({ assinaturas, planos, planoItens, cobrancas, usos, usosEstornos, servicosPorId, hoje }) {
  const estornados = new Set((usosEstornos || []).map(e => e.uso_id));
  const out = [];
  for (const a of assinaturas || []) {
    const plano = (planos || []).find(p => p.id === a.plano_id);
    if (!plano) continue;
    const sit = situacao({
      assinatura: a,
      plano,
      cobrancas: (cobrancas || []).filter(c => c.assinatura_id === a.id),
      hoje
    });
    if (sit.estado === 'cancelada') continue;
    const usosDaAss = (usos || []).filter(u => u.assinatura_id === a.id);
    const itens = (planoItens || []).filter(i => i.plano_id === plano.id);
    const ciclo = sit.cicloAtual;
    const usosDoCiclo = itens.map(i => {
      const h = ciclo
        ? historicoDoCiclo({ usos: usosDaAss, estornados, cicloInicio: ciclo.inicio, servicoId: i.servico_id })
        : { usosNoCiclo: 0 };
      return {
        servicoId: i.servico_id,
        servicoNome: servicosPorId.get(i.servico_id) || 'Serviço',
        usados: h.usosNoCiclo,
        limite: i.limite_por_ciclo ?? null
      };
    });
    out.push({
      id: a.id,
      planoNome: plano.nome,
      estado: sit.estado,
      texto: sit.texto,
      podeUsar: sit.podeUsar,
      cicloAtual: ciclo ? { inicio: ciclo.inicio, fim: ciclo.fim } : null,
      usosDoCiclo
    });
  }
  return out;
}

function buildFichaCliente({
  cliente,
  agendamentos = [],
  comandos = [],
  comandoItens = [],
  estornos = [],
  servicos = [],
  profissionais = [],
  assinaturas = [],
  assinaturaPlanos = [],
  assinaturaPlanoItens = [],
  assinaturaCobrancas = [],
  assinaturaUsos = [],
  assinaturaUsosEstornos = [],
  listaEspera = [],
  hoje,
  permissoes = {}
}) {
  const verContato = Boolean(permissoes.verContato);
  const verFinanceiro = Boolean(permissoes.verFinanceiro);
  const verAssinaturas = Boolean(permissoes.verAssinaturas);
  const verEspera = Boolean(permissoes.verEspera);
  const ownProfissionalId = permissoes.ownProfissionalId || null;

  const servicosPorId = new Map((servicos || []).map(s => [s.id, s.nome]));
  const profsPorId = new Map((profissionais || []).map(p => [p.id, p.nome]));

  const agVisiveis = (agendamentos || [])
    .filter(a => a && a.cliente_id === cliente.id)
    .filter(a => !ownProfissionalId || a.profissional_id === ownProfissionalId);

  const futuros = agVisiveis
    .filter(a => STATUS_ABERTOS.has(a.status) && dia(a.data) >= hoje)
    .sort((a, b) => `${dia(a.data)} ${hhmm(a.horario) || '00:00'}`.localeCompare(`${dia(b.data)} ${hhmm(b.horario) || '00:00'}`));

  const prox = futuros[0] || null;
  const proximoAgendamento = prox ? {
    id: prox.id,
    data: dia(prox.data),
    horario: hhmm(prox.horario),
    status: prox.status,
    servicoId: prox.servico_id || null,
    servicoNome: servicosPorId.get(prox.servico_id) || 'Serviço',
    profissionalId: prox.profissional_id || null,
    profissionalNome: profsPorId.get(prox.profissional_id) || 'Profissional'
  } : null;

  const datasVisitaSet = new Set();
  const contagemServicos = new Map();
  const contagemProfs = new Map();

  for (const a of agVisiveis) {
    if (a.status !== 'concluido') continue;
    const d = dia(a.data);
    if (d) datasVisitaSet.add(d);
    if (a.servico_id) contagemServicos.set(a.servico_id, (contagemServicos.get(a.servico_id) || 0) + 1);
    if (a.profissional_id) contagemProfs.set(a.profissional_id, (contagemProfs.get(a.profissional_id) || 0) + 1);
  }

  const datasRetorno = [...datasVisitaSet].filter(d => !hoje || d <= hoje).sort();

  // Comandas avulsas (sem agendamento) entram nas visitas/favoritos apenas quando o papel
  // não é restrito ao próprio profissional e tem visão financeira carregada.
  const comandosCliente = verFinanceiro && !ownProfissionalId
    ? (comandos || []).filter(c => c && c.cliente_id === cliente.id)
    : [];
  const estornosCliente = verFinanceiro && !ownProfissionalId ? (estornos || []) : [];

  if (comandosCliente.length) {
    const estornadasTotais = comandasEstornadasTotal(estornosCliente);
    const validasIds = new Set();
    for (const c of comandosCliente) {
      if (!isClosedCommand(c) || estornadasTotais.has(c.id)) continue;
      validasIds.add(c.id);
      const d = dia(c.data);
      if (d) datasVisitaSet.add(d);
    }
    // Se o cliente não tem agendamentos concluídos, enriquece favoritos pelos itens de serviço da comanda.
    if (!contagemServicos.size && comandoItens && comandoItens.length) {
      for (const it of comandoItens) {
        if (!validasIds.has(it.comando_id) || it.tipo !== 'servico') continue;
        if (it.servico_id) contagemServicos.set(it.servico_id, (contagemServicos.get(it.servico_id) || 0) + 1);
        if (it.profissional_id) contagemProfs.set(it.profissional_id, (contagemProfs.get(it.profissional_id) || 0) + 1);
      }
    }
  }

  const datasOrdenadas = [...datasVisitaSet].sort();
  const totalVisitas = datasOrdenadas.length;
  const ultimaVisita = totalVisitas ? datasOrdenadas[totalVisitas - 1] : null;
  const diasDesdeUltimaVisita = ultimaVisita && hoje ? Math.max(0, diasEntre(ultimaVisita, hoje)) : null;

  let cicloMedioDias = null;
  if (datasRetorno.length >= 2) {
    let soma = 0;
    let pares = 0;
    for (let i = 1; i < datasRetorno.length; i++) {
      const gap = diasEntre(datasRetorno[i - 1], datasRetorno[i]);
      if (gap > 0) { soma += gap; pares += 1; }
    }
    if (pares > 0) cicloMedioDias = Math.round(soma / pares);
  }

  const confiabilidade = computeReliability(agVisiveis, hoje);

  const ultimasVisitas = agVisiveis
    .slice()
    .sort((a, b) => `${dia(b.data)} ${hhmm(b.horario) || '00:00'}`.localeCompare(`${dia(a.data)} ${hhmm(a.horario) || '00:00'}`))
    .slice(0, 10)
    .map(a => ({
      id: a.id,
      data: dia(a.data),
      horario: hhmm(a.horario),
      status: a.status,
      servicoNome: servicosPorId.get(a.servico_id) || 'Serviço',
      profissionalNome: profsPorId.get(a.profissional_id) || 'Profissional'
    }));

  const financeiro = verFinanceiro && !ownProfissionalId
    ? calcularFinanceiro(comandosCliente, estornosCliente)
    : null;

  const assinaturasResumo = verAssinaturas
    ? resumirAssinaturas({
      assinaturas: (assinaturas || []).filter(a => a && a.cliente_id === cliente.id),
      planos: assinaturaPlanos,
      planoItens: assinaturaPlanoItens,
      cobrancas: assinaturaCobrancas,
      usos: assinaturaUsos,
      usosEstornos: assinaturaUsosEstornos,
      servicosPorId,
      hoje
    })
    : [];

  const esperaResumo = verEspera
    ? (listaEspera || [])
      .filter(i => i && i.cliente_id === cliente.id && STATUS_ESPERA_ABERTOS.has(i.status))
      .map(i => ({
        id: i.id,
        servicoNome: servicosPorId.get(i.servico_id) || 'Serviço',
        profissionalNome: i.profissional_id ? (profsPorId.get(i.profissional_id) || 'Profissional') : null,
        dataPreferencia: dia(i.data_preferencia) || null,
        faixaInicio: hhmm(i.faixa_inicio),
        faixaFim: hhmm(i.faixa_fim),
        status: i.status
      }))
    : [];

  return {
    cliente: projetarCliente(cliente, verContato),
    escopo: ownProfissionalId ? 'proprio' : 'salao',
    proximoAgendamento,
    resumo: {
      totalVisitas,
      ultimaVisita,
      diasDesdeUltimaVisita,
      cicloMedioDias,
      servicosFavoritos: topFrequencia(contagemServicos, servicosPorId, 'servicoId'),
      profissionaisFavoritos: topFrequencia(contagemProfs, profsPorId, 'profissionalId')
    },
    confiabilidade: {
      score: confiabilidade.score,
      faixa: confiabilidade.faixa,
      noShows365d: Number(confiabilidade.fatores?.noShows365d || 0),
      cancelTardios365d: Number(confiabilidade.fatores?.cancelTardios365d || 0),
      streakConcluidos: Number(confiabilidade.fatores?.streakConcluidos || 0)
    },
    financeiro,
    assinaturas: assinaturasResumo,
    listaEspera: esperaResumo,
    ultimasVisitas
  };
}

module.exports = { buildFichaCliente };
