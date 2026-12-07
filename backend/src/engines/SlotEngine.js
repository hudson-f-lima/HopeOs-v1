// Motor de slots-âncora (geometria de agenda) — funções puras, sem I/O.
// Sugere primeiro os horários que encostam no início/fim de uma janela livre
// (abertura, fechamento, almoço ou outro atendimento) e que deixam o menor
// tempo inutilizável na agenda. A verdade de conflito continua sendo
// assertNoScheduleConflict no POST /agenda; este motor só sugere.

const { timeToMinutes, minutesToTime, INACTIVE_STATUSES } = require('./ScheduleEngine');
const { disponibilidadeDoDia, disponibilidadeRecursoDoDia } = require('./DisponibilidadeEngine');

const DIA_KEYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'];

function diaDaSemana(data) {
  return new Date(`${data}T00:00:00Z`).getUTCDay();
}

function hasConfig(horario) {
  return !!horario && typeof horario === 'object' && Object.keys(horario).length > 0;
}

// Aceita os dois formatos presentes no código:
// { seg: { ativo, inicio, fim } } (PWA legado) e { 1: { start, end } } (insights).
function janelaDoDia(horario, dow) {
  if (!hasConfig(horario)) return null;
  const dia = horario[DIA_KEYS[dow]] || horario[dow] || horario[String(dow)];
  if (!dia || typeof dia !== 'object' || dia.ativo === false) return null;
  const inicio = dia.inicio || dia.start;
  const fim = dia.fim || dia.end;
  if (!inicio || !fim) return null;
  const janela = { inicio: timeToMinutes(inicio), fim: timeToMinutes(fim) };
  return janela.fim > janela.inicio ? janela : null;
}

// Interseção profissional × empresa. Sem nenhum horário configurado, falha fechado
// (null) em vez de inventar expediente padrão.
function resolveJanela({ profissional, empresa, data }) {
  const dow = diaDaSemana(data);
  const profConfigurado = hasConfig(profissional && profissional.horario);
  const prof = janelaDoDia(profissional && profissional.horario, dow);
  const emp = janelaDoDia(empresa && empresa.horario_por_dia, dow);

  if (profConfigurado && !prof) return null;
  if (prof && emp) {
    const janela = { inicio: Math.max(prof.inicio, emp.inicio), fim: Math.min(prof.fim, emp.fim) };
    return janela.fim > janela.inicio ? janela : null;
  }
  return prof || emp || null;
}

function bloqueiosEmpresa(empresa) {
  if (!empresa || !empresa.intervalo_almoco || !empresa.almoco_inicio || !empresa.almoco_fim) return [];
  const start = timeToMinutes(empresa.almoco_inicio);
  const end = timeToMinutes(empresa.almoco_fim);
  return end > start ? [{ start, end }] : [];
}

// Mesma regra de duração para sugerir e para gravar: override do profissional
// por serviço > duração do serviço > 30.
function resolveDuracaoMin({ servico, profissional, duracaoMin }) {
  if (duracaoMin !== undefined && duracaoMin !== null) return Number(duracaoMin);
  const override = servico && profissional && profissional.overrides && profissional.overrides[servico.id];
  const ov = override && Number(override.duracao_min ?? override.duracao);
  if (ov > 0) return ov;
  const base = servico && Number(servico.duracao_min);
  return base > 0 ? base : 30;
}

// bufferMin (higienização, migration 008): cada atendimento ocupa até o fim + buffer,
// a mesma regra do agendamento_criar no banco.
function intervalosOcupados(agendamentos, profissionalId, data, bufferMin = 0) {
  return (agendamentos || [])
    .filter(a => (a.profissional_id ?? a.profissionalId) === profissionalId)
    .filter(a => a.data === data && !INACTIVE_STATUSES.includes(a.status))
    .map(a => {
      const start = timeToMinutes(a.horario);
      return { start, end: start + Number(a.duracao_min ?? a.duracaoMin ?? 30) + bufferMin, atendimento: true };
    });
}

function janelasLivres(janela, ocupados) {
  const busy = ocupados
    .map(o => ({ start: Math.max(o.start, janela.inicio), end: Math.min(o.end, janela.fim), atendimento: Boolean(o.atendimento) }))
    .filter(o => o.end > o.start)
    .sort((a, b) => a.start - b.start);

  // antesDeAtendimento: a janela livre termina num atendimento (o novo precisa do
  // buffer antes dele); fechamento e almoço não exigem buffer.
  const livres = [];
  let cursor = janela.inicio;
  for (const o of busy) {
    if (o.start > cursor) livres.push({ start: cursor, end: o.start, antesDeAtendimento: o.atendimento });
    cursor = Math.max(cursor, o.end);
  }
  if (cursor < janela.fim) livres.push({ start: cursor, end: janela.fim });
  return livres;
}

function desperdicio(sobra, minUtilMin) {
  return sobra > 0 && sobra < minUtilMin ? sobra : 0;
}

/**
 * @param {object} p
 * @param {{inicio:number, fim:number}|null} p.janela expediente em minutos do dia
 * @param {Array<{start:number,end:number}>} p.ocupados atendimentos e bloqueios
 * @param {number} p.duracaoMin bloco a encaixar
 * @param {number} p.passoMin grade de horários (empresa.slot_padrao)
 * @param {number} [p.minUtilMin] menor bloco vendável; sobra menor que isso é tempo perdido
 * @param {number} [p.inicioMinimoMin] não sugerir antes deste minuto (ex.: agora, se hoje)
 */
function computeSlots({ janela, ocupados, duracaoMin, passoMin, minUtilMin, inicioMinimoMin, bufferMin = 0, gradePorDuracao = false }) {
  const dur = Number(duracaoMin);
  const passo = Number(passoMin) > 0 ? Number(passoMin) : 30;
  const minUtil = Number(minUtilMin) > 0 ? Number(minUtilMin) : passo;
  if (!janela || !(dur > 0)) return [];

  const slots = [];
  for (const livre of janelasLivres(janela, ocupados || [])) {
    const origem = gradePorDuracao ? livre.start : janela.inicio;
    let start = livre.start;
    if (inicioMinimoMin !== undefined && inicioMinimoMin !== null && start < inicioMinimoMin) {
      // O tempo antes de "agora" já passou: começa no próximo ponto da grade.
      const k = Math.ceil((inicioMinimoMin - origem) / passo);
      start = Math.max(start, origem + k * passo);
    }
    const fimUtil = livre.end - (livre.antesDeAtendimento ? Number(bufferMin) || 0 : 0);
    const ultimo = fimUtil - dur;
    if (ultimo < start) continue;

    // Grade + bordas da janela livre: a borda pode estar fora da grade
    // (ex.: atendimento termina 10:45 com passo de 30) e é o melhor encaixe.
    const candidatos = new Set(gradePorDuracao ? [] : [start, ultimo]);
    const k0 = Math.ceil((start - origem) / passo);
    for (let t = origem + k0 * passo; t <= ultimo; t += passo) candidatos.add(t);

    const daJanela = [...candidatos].sort((a, b) => a - b).map(t => {
      const antes = t - start;
      const depois = fimUtil - (t + dur);
      return {
        inicioMin: t,
        horario: minutesToTime(t),
        fim: minutesToTime(t + dur),
        ancora: antes === 0 || depois === 0,
        buracoAntesMin: antes,
        buracoDepoisMin: depois,
        desperdicioMin: desperdicio(antes, minUtil) + desperdicio(depois, minUtil),
        recomendado: false
      };
    });

    const ancoras = daJanela.filter(s => s.ancora);
    const melhor = Math.min(...ancoras.map(s => s.desperdicioMin));
    ancoras.forEach(s => { s.recomendado = s.desperdicioMin === melhor; });
    slots.push(...daJanela);
  }
  return slots.map(({ inicioMin, ...s }) => s);
}

function calcularAdjacencyScore(slot, contextoTurno = {}) {
  const horarioValido = valor => typeof valor === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(valor);
  if (!horarioValido(slot?.horario) || !horarioValido(slot?.fim)) return 50;
  const inicioSlot = timeToMinutes(slot.horario);
  const fimSlot = timeToMinutes(slot.fim);
  const inicioTurno = Number(contextoTurno.inicio);
  const fimTurno = Number(contextoTurno.fim);
  if (![inicioSlot, fimSlot, inicioTurno, fimTurno].every(Number.isFinite) || fimSlot <= inicioSlot || inicioSlot < inicioTurno || fimSlot > fimTurno) return 50;
  const noEscopo = agendamento => {
    if (contextoTurno.empresa_id && agendamento.empresa_id !== contextoTurno.empresa_id) return false;
    if (contextoTurno.unidade_id && agendamento.unidade_id !== contextoTurno.unidade_id) return false;
    if (contextoTurno.profissional_id && (agendamento.profissional_id ?? agendamento.profissionalId) !== contextoTurno.profissional_id) return false;
    return true;
  };
  const colado = (contextoTurno.agendamentos || []).filter(agendamento =>
    noEscopo(agendamento) && agendamento.data === contextoTurno.data && !INACTIVE_STATUSES.includes(agendamento.status)
  ).some(agendamento => {
    const inicio = timeToMinutes(agendamento.horario);
    const duracao = Number(agendamento.duracao_min ?? agendamento.duracaoMin ?? 30);
    const buffer = Number(contextoTurno.bufferMin) || 0;
    const fimAtendimento = inicio + duracao;
    return horarioValido(agendamento.horario) && duracao > 0 && inicio >= inicioTurno && fimAtendimento <= fimTurno
      && (fimAtendimento + buffer === inicioSlot || fimSlot + buffer === inicio);
  });
  if (colado) return 100;
  if (inicioSlot === inicioTurno || fimSlot === fimTurno) return 80;
  const menorServico = Number(contextoTurno.minUtilMin);
  if (Number.isFinite(menorServico) && menorServico > 0) {
    const antes = Number(slot.buracoAntesMin);
    const depois = Number(slot.buracoDepoisMin);
    if ((antes > 0 && antes < menorServico) || (depois > 0 && depois < menorServico)) return 20;
  }
  return 50;
}

function ordenarPorRecomendacao(slots) {
  return (slots || []).map((slot, indice) => ({ slot, indice }))
    .sort((a, b) => b.slot.adjacency_score - a.slot.adjacency_score || a.indice - b.indice)
    .map(({ slot }) => slot);
}

// Política de sugestão (D-054, migration 025). Regras explicáveis, nada reservado:
//   null          recepção vê primeiro os encaixes ideais; o link mostra toda a grade (D-069/D-079)
//   'flexivel'    todo horário livre
//   'equilibrada' só o que não deixa sobra inútil (menor que o menor serviço); se o dia ficar
//                 sem nenhum, ficam os encaixes ideais (melhor sobra do que nada)
//   'compacta'    só os encaixes ideais (encostam em outro horário com a menor sobra)
// canal 'recepcao' marca `sugerido` (a recepção ainda vê todos e escolhe qualquer um);
// canal 'online' devolve só os oferecidos (o link não marca fora da política).
const POLITICAS = ['flexivel', 'equilibrada', 'compacta'];
const POLITICA_TEXTO = {
  padrao: 'Sem política definida: horários a partir de cada janela livre, na duração do serviço; a recepção vê primeiro os encaixes ideais.',
  flexivel: 'Flexível: oferece todo horário livre.',
  equilibrada: 'Equilibrada: só horários que não deixam sobra menor que o menor serviço.',
  compacta: 'Compacta: só os encaixes ideais, colados em outro horário, com a menor sobra.'
};

function politicaDe(empresa) {
  const p = empresa && empresa.agenda_politica;
  return POLITICAS.includes(p) ? p : null;
}

function oferecidos(slots, politica, canal) {
  const regra = politica || (canal === 'online' ? 'flexivel' : 'compacta');
  if (regra === 'flexivel') return slots;
  const ideais = slots.filter(s => s.recomendado_politica ?? s.recomendado);
  if (regra === 'compacta') return ideais;
  const semSobra = slots.filter(s => s.desperdicioMin === 0);
  return semSobra.length ? semSobra : ideais;
}

function aplicarPolitica(slots, politica, canal = 'recepcao') {
  const ok = new Set(oferecidos(slots, politica, canal));
  if (canal === 'online') return slots.filter(s => ok.has(s));
  return slots.map(s => ({ ...s, sugerido: ok.has(s) }));
}

// Data e minuto atual no fuso da operação, para não sugerir horário passado.
function agoraNoFuso(timeZone, now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(now).map(p => [p.type, p.value]));
  return { data: `${parts.year}-${parts.month}-${parts.day}`, minuto: Number(parts.hour) * 60 + Number(parts.minute) };
}

// Períodos de trabalho do dia. Com a migration 013 (empresa.disponibilidade carregada pelo
// repositório), a fonte é a disponibilidade (DisponibilidadeEngine); sem ela, o horário antigo
// em jsonb (só para bancos ainda sem a 013).
function periodosDoDia({ profissional, empresa, data }) {
  if (empresa && empresa.disponibilidade) {
    const d = disponibilidadeDoDia({ data, semanal: empresa.disponibilidade.semanal, excecoes: empresa.disponibilidade.excecoes, profissional });
    return { periodos: d.periodos, bloqueios: [], codigo: d.codigo, origem: d.origem };
  }
  const janela = resolveJanela({ profissional, empresa, data });
  return {
    periodos: janela ? [{ start: janela.inicio, end: janela.fim }] : [],
    bloqueios: bloqueiosEmpresa(empresa),
    codigo: janela ? 'OK' : 'SEM_HORARIO',
    origem: janela ? 'Horário da empresa' : 'Sem expediente configurado'
  };
}

function buildSlotsDoDia({ data, profissional, empresa, servico, servicosAtivos, agendamentos, duracaoMin, agora, gradePorDuracao = false, recurso = null }) {
  const duracao = resolveDuracaoMin({ servico, profissional, duracaoMin });
  const passoSalao = Number(empresa && empresa.slot_padrao) > 0 ? Number(empresa.slot_padrao) : 30;
  const passoMin = gradePorDuracao ? duracao : passoSalao;
  const dia = periodosDoDia({ profissional, empresa, data });
  if (recurso) dia.periodos = disponibilidadeRecursoDoDia({
    data, recurso, empresaId: empresa?.id || profissional?.empresa_id,
    periodos: dia.periodos, agendamentos
  });
  const primeiro = dia.periodos[0];
  const ultimo = dia.periodos[dia.periodos.length - 1];
  const janela = primeiro ? { inicio: primeiro.start, fim: ultimo.end } : null;
  const base = {
    data, duracaoMin: duracao, passoMin,
    janela: janela && { inicio: minutesToTime(janela.inicio), fim: minutesToTime(janela.fim) },
    periodos: dia.periodos.map(p => ({ inicio: minutesToTime(p.start), fim: minutesToTime(p.end) })),
    disponibilidade: { codigo: dia.codigo, origem: dia.origem }
  };

  if (agora && data < agora.data) return { ...base, slots: [] };

  const duracoes = (servicosAtivos || [])
    .map(s => resolveDuracaoMin({ servico: s, profissional }))
    .filter(d => d > 0);
  const minUtilMin = duracoes.length ? Math.min(...duracoes) : passoMin;

  const bufferMin = Number(empresa && empresa.buffer_min) || 0;
  const empresaId = empresa?.id || profissional?.empresa_id;
  const unidadeId = profissional?.unidade_id ?? empresa?.unidade_id;
  const agendamentosDoEscopo = (agendamentos || []).filter(agendamento =>
    (!empresaId || agendamento.empresa_id === empresaId) &&
    (!unidadeId || agendamento.unidade_id === unidadeId)
  );
  const duracoesDaUnidade = (servicosAtivos || [])
    .filter(s => s.ativo !== false && (!empresaId || !s.empresa_id || s.empresa_id === empresaId)
      && (!unidadeId || !s.unidade_id || s.unidade_id === unidadeId))
    .map(s => resolveDuracaoMin({ servico: s, profissional }))
    .filter(d => d > 0);
  const menorServicoDaUnidade = duracoesDaUnidade.length ? Math.min(...duracoesDaUnidade) : null;
  // Leituras legadas já chegam filtradas pelo repositório. Sem tenant na linha,
  // preserve o bloqueio conservador; outra empresa explícita fica fora do cálculo.
  const agendaDaEmpresa = (agendamentos || []).filter(a => !empresaId || !a.empresa_id || a.empresa_id === empresaId);
  const ocupados = [...intervalosOcupados(agendaDaEmpresa, profissional.id, data, bufferMin), ...dia.bloqueios];
  // Cada período do dia é uma janela; a grade parte do início de cada período.
  const slots = dia.periodos.flatMap(p => computeSlots({
    janela: { inicio: p.start, fim: p.end },
    ocupados,
    bufferMin,
    duracaoMin: duracao,
    gradePorDuracao,
    passoMin,
    minUtilMin,
    inicioMinimoMin: agora && data === agora.data ? agora.minuto : undefined
  })).map(slot => {
    const periodo = dia.periodos.find(p => slot.horario >= minutesToTime(p.start) && slot.horario < minutesToTime(p.end));
    const score = calcularAdjacencyScore(slot, {
      inicio: periodo?.start, fim: periodo?.end, minUtilMin: menorServicoDaUnidade, agendamentos: agendamentosDoEscopo, data, bufferMin,
      empresa_id: empresaId,
      unidade_id: unidadeId,
      profissional_id: profissional?.id
    });
    return { ...slot, recomendado_politica: slot.recomendado, adjacency_score: score, recomendado: score >= 80 };
  });
  const politica = politicaDe(empresa);
  return { ...base, minUtilMin, bufferMin, politica, politicaTexto: POLITICA_TEXTO[politica || 'padrao'], slots };
}

module.exports = {
  DIA_KEYS,
  janelaDoDia,
  resolveJanela,
  resolveDuracaoMin,
  janelasLivres,
  intervalosOcupados,
  computeSlots,
  calcularAdjacencyScore,
  ordenarPorRecomendacao,
  agoraNoFuso,
  periodosDoDia,
  buildSlotsDoDia,
  POLITICAS,
  POLITICA_TEXTO,
  politicaDe,
  aplicarPolitica
};
