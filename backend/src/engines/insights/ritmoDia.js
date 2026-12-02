// Ritmo do dia (D-094, "pace"): quanto falta vender HOJE para a meta do mês fechar no ritmo.
// Função pura: recebe o que já está gravado e devolve, para o salão e para cada profissional com
// meta, a meta do dia derivada, o que já foi feito, o que já está na agenda e o que falta.
//
// Regras (todas estimativas, rotuladas como tal; nada é gravado):
//   - meta do mês do salão = metaDoSalao (metricasPeriodo, D-101): a MESMA de /gamificacao/meta-salao e
//     do Cockpit; `percentualMes` é o percentual dela até hoje. A do profissional soma as metas dele. Sem meta cadastrada: `meta: null` e o motivo, nenhum número;
//   - realizado = comandas fechadas menos estornos (D-013: estorno no dia DO estorno). O salão usa
//     `financeiroDoIntervalo` (fonte única, D-071); o profissional usa os itens da comanda
//     (serviço e produto) menos os itens estornados dele, que fecham com a mesma conta;
//   - metaDia = ceil(max(0, meta − realizado até ontem) / diasRestantes);
//   - diasRestantes = dias de trabalho de hoje até o fim do mês, hoje incluído. Dia de trabalho:
//       . profissional: a escala dele (periodosDoDia: semanal, folga, ausência, fechamento da unidade);
//       . salão: o dia em que ao menos um profissional ativo trabalha;
//       . sem escala própria (não publicada, ou sem horário no cadastro), vale o expediente da unidade
//         (dias da semana com horário) e a `nota` diz isso;
//       . hoje conta se for dia de trabalho OU se já há venda/agenda hoje (salão aberto fora da escala);
//   - já na agenda = preço dos agendamentos DE HOJE ainda não fechados em comanda: status agendado,
//     confirmado, aguardando ou em_atendimento (cancelado, falta, reagendado, concluído e fechado
//     ficam de fora), que ainda não começaram (horário >= agora) ou cujo cliente já está aqui
//     (aguardando/em_atendimento). Agendamento com comanda fechada (vínculo do recibo) não entra:
//     o dinheiro dele já está em "feito hoje". Preço = o do catálogo resolvido como no checkout
//     (override do profissional > serviço); sem serviço no catálogo, o valor gravado no agendamento;
//   - falta = max(0, metaDia − feitoHoje − jaNaAgenda);
//   - clientes restantes = clientes distintos dos agendamentos contados em "já na agenda";
//   - faltaPorCliente = ceil(falta / clientes restantes); null se não houver cliente restante.
const { financeiroDoIntervalo, metaDoSalao } = require('./metricasPeriodo');
const { isClosedCommand } = require('./retention');
const { idsAgendaDoRecibo } = require('./eventosProducao');
const { comandoIdDoAgendamento } = require('../../services/CheckoutReplay');
const { timeToMinutes } = require('../ScheduleEngine');
const { periodosDoDia } = require('../SlotEngine');
const { estadoDaUnidade } = require('../DisponibilidadeEngine');
const { precoDe } = require('../AtendimentoEngine');

const MOTIVO_SEM_META = 'Cadastre a meta do mês';
const TIPOS_META = ['faturamento', 'produtos'];
const STATUS_NA_AGENDA = ['agendado', 'confirmado', 'aguardando', 'em_atendimento'];
const STATUS_NA_CADEIRA = ['aguardando', 'em_atendimento'];

const dia = v => (v ? String(v).slice(0, 10) : '');
const soma = (lista, campo) => lista.reduce((s, x) => s + (Number(x[campo]) || 0), 0);
const somaDias = (data, n) => { const d = new Date(`${data}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const ultimoDiaDoMes = mes => `${mes}-${String(new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).getUTCDate()).padStart(2, '0')}`;
const normalizarId = id => (typeof id === 'string' ? id.trim().toLowerCase() : '');

function datas(de, ate) {
  const lista = [];
  for (let d = de; d <= ate; d = somaDias(d, 1)) lista.push(d);
  return lista;
}

// O profissional tem escala própria? Com a disponibilidade (013): escala publicada. No formato
// antigo (jsonb): horário configurado nele.
function temEscala(profissional, empresa) {
  if (empresa.disponibilidade) return Boolean(profissional.escala_publicada_em);
  const h = profissional.horario;
  return Boolean(h && typeof h === 'object' && Object.keys(h).length);
}

function unidadeAbre(empresa, data) {
  if (empresa.disponibilidade) {
    return estadoDaUnidade({ data, semanal: empresa.disponibilidade.semanal, excecoes: empresa.disponibilidade.excecoes }).periodos.length > 0;
  }
  return periodosDoDia({ profissional: null, empresa, data }).periodos.length > 0;
}

// Dias de trabalho do profissional no mês e de onde vieram: 'escala' (periodosDoDia: semanal, folga,
// ausência, fechamento da unidade) ou 'expediente' (dias em que a unidade abre, sem escala própria).
function diasDoProfissional(profissional, empresa, mes) {
  const doMes = datas(`${mes}-01`, ultimoDiaDoMes(mes));
  if (temEscala(profissional, empresa)) {
    return { dias: new Set(doMes.filter(d => periodosDoDia({ profissional, empresa, data: d }).periodos.length > 0)), fonte: 'escala' };
  }
  return { dias: new Set(doMes.filter(d => unidadeAbre(empresa, d))), fonte: 'expediente' };
}

function diasRestantes(diasDeTrabalho, hoje, mes, temMovimentoHoje) {
  const fim = ultimoDiaDoMes(mes);
  let n = 0;
  for (const d of datas(hoje, fim)) if (diasDeTrabalho.has(d)) n++;
  if (!diasDeTrabalho.has(hoje) && temMovimentoHoje) n++;
  return n;
}

// Realizado do profissional em [de, ate]: itens (serviço e produto) das comandas fechadas menos os
// itens estornados no período. A venda estornada pode ser de outro mês: o item vem de `comandoItens`.
function realizadoDoProfissional({ comandos, estornos, comandoItens, estornoItens }, profissionalId, de, ate) {
  const idsComandas = new Set(comandos.filter(isClosedCommand).filter(c => dia(c.data) >= de && dia(c.data) <= ate).map(c => c.id));
  const idsEstornos = new Set(estornos.filter(e => dia(e.data) >= de && dia(e.data) <= ate).map(e => e.id));
  const donoDoItem = new Map(comandoItens.map(i => [i.id, i.profissional_id]));
  const vendido = soma(comandoItens.filter(i => i.profissional_id === profissionalId && idsComandas.has(i.comando_id)), 'valor_liquido_centavos');
  const estornado = soma(estornoItens.filter(e => idsEstornos.has(e.estorno_id) && donoDoItem.get(e.comando_item_id) === profissionalId), 'valor_liquido_centavos');
  return vendido - estornado;
}

// Agendamentos de hoje que ainda podem virar dinheiro (regra no cabeçalho).
function agendaPendente({ agendamentos, comandos, hoje, agoraMinuto, servicos, profissionais, empresaId }) {
  const comandasDeHoje = comandos.filter(c => dia(c.data) === hoje && isClosedCommand(c));
  const idsComanda = new Set(comandasDeHoje.map(c => c.id));
  const fechadasPorVinculo = new Set(comandasDeHoje.flatMap(idsAgendaDoRecibo).filter(Boolean));
  const servicoDe = new Map(servicos.map(s => [s.id, s]));
  const profDe = new Map(profissionais.map(p => [p.id, p]));
  return agendamentos.filter(a => {
    if (dia(a.data) !== hoje || !STATUS_NA_AGENDA.includes(a.status)) return false;
    const id = normalizarId(a.id);
    if (fechadasPorVinculo.has(id)) return false;
    if (empresaId && a.id && idsComanda.has(comandoIdDoAgendamento(empresaId, id))) return false;
    const naCadeira = agoraMinuto < 1440 && STATUS_NA_CADEIRA.includes(a.status);
    return naCadeira || timeToMinutes(a.horario) >= agoraMinuto;
  }).map(a => {
    const servico = servicoDe.get(a.servico_id);
    const catalogo = servico ? precoDe(servico, profDe.get(a.profissional_id)) : 0;
    return { ...a, precoCentavos: catalogo > 0 ? catalogo : Number(a.valor_centavos) || 0 };
  });
}

function montar({ metaMes, realizadoAteOntem, feitoHoje, agenda, restantes }) {
  const falta0 = Math.max(0, metaMes - realizadoAteOntem);
  const metaDia = restantes > 0 ? Math.ceil(falta0 / restantes) : 0;
  const jaNaAgenda = soma(agenda, 'precoCentavos');
  const falta = Math.max(0, metaDia - feitoHoje - jaNaAgenda);
  const clientes = new Set(agenda.map(a => a.cliente_id || `agendamento:${a.id}`)).size;
  return {
    metaMesCentavos: metaMes,
    realizadoAteOntemCentavos: realizadoAteOntem,
    diasRestantes: restantes,
    metaDiaCentavos: metaDia,
    feitoHojeCentavos: feitoHoje,
    jaNaAgendaCentavos: jaNaAgenda,
    faltaCentavos: falta,
    clientesRestantesHoje: clientes,
    faltaPorClienteCentavos: clientes > 0 ? Math.ceil(falta / clientes) : null,
    estimativa: true
  };
}

function notaDosDias(fonte, restantes, metaMes, realizadoAteOntem) {
  const base = fonte === 'escala'
    ? 'Dias de trabalho pela escala.'
    : 'Sem escala cadastrada no mês: contados os dias da semana com expediente da unidade.';
  if (!restantes) return `${base} Sem dia de trabalho restante no mês; a meta do dia fica em zero.`;
  if (realizadoAteOntem >= metaMes) return `${base} A meta do mês já foi batida.`;
  return base;
}

function computeRitmoDia(input) {
  const { hoje, agoraMinuto = 0 } = input;
  const mes = hoje.slice(0, 7);
  const comandos = input.comandos || [];
  const estornos = input.estornos || [];
  const comandoItens = input.comandoItens || [];
  const estornoItens = input.estornoItens || [];
  const empresa = input.empresa || {};
  const profissionais = (input.profissionais || []).filter(Boolean);
  const metasDoMes = (input.metas || []).filter(m => m.mes === mes && TIPOS_META.includes(m.tipo));
  const agenda = agendaPendente({
    agendamentos: input.agendamentos || [], comandos, hoje, agoraMinuto,
    servicos: input.servicos || [], profissionais, empresaId: input.empresaId
  });
  const ontem = somaDias(hoje, -1);
  const inicioMes = `${mes}-01`;
  const base = { data: hoje, mes, estimativa: true };
  const ativos = profissionais.filter(p => p.ativo !== false);

  // Dias de trabalho de cada profissional ativo, uma vez só (o salão usa a união).
  const diasDe = new Map(ativos.map(p => [p.id, diasDoProfissional(p, empresa, mes)]));
  const doSalao = new Set();
  for (const { dias } of diasDe.values()) dias.forEach(d => doSalao.add(d));
  let fonteSalao = [...diasDe.values()].some(x => x.fonte === 'escala') ? 'escala' : 'expediente';
  if (!ativos.length) {
    fonteSalao = 'expediente';
    datas(inicioMes, ultimoDiaDoMes(mes)).filter(d => unidadeAbre(empresa, d)).forEach(d => doSalao.add(d));
  }

  // Salão.
  let salao = { meta: null, motivo: MOTIVO_SEM_META, nota: null };
  if (metasDoMes.length) {
    // Meta do salão única (D-101): a mesma conta de /gamificacao/meta-salao e do Cockpit.
    const metaSalao = metaDoSalao({ metas: input.metas, comandos, estornos }, mes, hoje);
    const metaMes = metaSalao.metaCentavos;
    const realizadoAteOntem = ontem >= inicioMes ? financeiroDoIntervalo({ comandos, estornos }, inicioMes, ontem).receita : 0;
    const feitoHoje = financeiroDoIntervalo({ comandos, estornos }, hoje, hoje).receita;
    const restantes = diasRestantes(doSalao, hoje, mes, feitoHoje !== 0 || agenda.length > 0);
    salao = {
      meta: montar({ metaMes, realizadoAteOntem, feitoHoje, agenda, restantes }),
      motivo: null, nota: notaDosDias(fonteSalao, restantes, metaMes, realizadoAteOntem), fonteDias: fonteSalao,
      percentualMes: metaSalao.percentual
    };
  }

  // Profissionais: só quem tem meta no mês.
  const lista = [];
  for (const p of ativos) {
    const metas = metasDoMes.filter(m => m.profissional_id === p.id);
    if (!metas.length) continue;
    const metaMes = soma(metas, 'valor_alvo');
    const dados = { comandos, estornos, comandoItens, estornoItens };
    const realizadoAteOntem = ontem >= inicioMes ? realizadoDoProfissional(dados, p.id, inicioMes, ontem) : 0;
    const feitoHoje = realizadoDoProfissional(dados, p.id, hoje, hoje);
    const dele = agenda.filter(a => a.profissional_id === p.id);
    const { dias, fonte } = diasDe.get(p.id);
    const restantes = diasRestantes(dias, hoje, mes, feitoHoje !== 0 || dele.length > 0);
    lista.push({
      profissionalId: p.id, nome: p.nome,
      meta: montar({ metaMes, realizadoAteOntem, feitoHoje, agenda: dele, restantes }),
      motivo: null, nota: notaDosDias(fonte, restantes, metaMes, realizadoAteOntem), fonteDias: fonte
    });
  }
  lista.sort((a, b) => String(a.nome).localeCompare(String(b.nome), 'pt-BR'));

  return { ...base, salao, profissionais: lista };
}

module.exports = { computeRitmoDia, MOTIVO_SEM_META };
