// Diagnóstico histórico puro de capacidade (HOPE-CAPACITY-FOUNDATION-01).
// Sem I/O, sem regras financeiras, sem hiperparâmetros, priors ou limiares de produto.
// Reaproveita occupancy (analisarGrade/totaisGrade) e ocupacaoRealizada (escalaHistorica).
const { intersecao, normalizar } = require('../DisponibilidadeEngine');
const { timeToMinutes } = require('../ScheduleEngine');
const { OCUPA, datasDoPeriodo, analisarGrade, totaisGrade } = require('./occupancy');
const { ocupacaoPorProfissionalDia } = require('./ocupacaoRealizada');
const { idsAgendaDoRecibo } = require('./eventosProducao');
const { addDays, isClosedCommand } = require('./retention');

const DIA = 1440;
const DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const HORA_VALIDA = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(?:\.\d+)?)?$/;
const chave = (data, id) => `${data}|${id}`;
const diaSemana = data => new Date(`${data}T00:00:00Z`).getUTCDay();
const dataCivilValida = v => {
  if (typeof v !== 'string' || !DATA_ISO.test(v)) return false;
  const ms = Date.parse(`${v}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === v;
};
const minutos = intervalos => (intervalos || []).reduce((total, i) => total + i.end - i.start, 0);
const temUnidade = r => typeof r?.unidade_id === 'string' && r.unidade_id.trim().length > 0;
const razao = (num, den) => (den > 0 && num !== null ? num / den : null);
const percentual = (num, den) => (den > 0 && num !== null ? Math.round(1000 * num / den) / 10 : null);
const normalizarId = id => (typeof id === 'string' ? id.trim().toLowerCase() : '');

function calcularRazoes({ D, G, F, R, A, U, S }) {
  return {
    ocupacaoGrade: razao(G, D),
    folga: razao(F, D),
    reservavel: razao(R, D),
    ocupacaoExecutada: razao(A, D),
    uniaoExecutada: razao(U, D),
    sobreposicaoSobreExecutado: A > 0 ? S / A : null,
    preenchimentoGradePct: percentual(G, D),
    folgaPct: percentual(F, D),
    reservavelPct: percentual(R, D),
    ocupacaoExecutadaPct: percentual(A, D),
    uniaoExecutadaPct: percentual(U, D)
  };
}

// HOPE-CAPACITY-DECOMP-01. Base = jornada (J) = ocupado (G) + bloqueado (J−D) + livre (D−G): G é a união
// recortada em D, e D é J menos bloqueios, então a partição fecha em minutos. Falta integral e dia fechado
// saem da base (não são "bloqueado"). Sem prova, null; nunca 0% presumido.
// Diagnósticos extras, que nunca somam ao 100%: sobreposição (minutos excedentes) de agenda e de execução;
// razão de overbooking = excesso ÷ minutos únicos da agenda; foraEscalaMin = compromissos fora da
// disponibilidade efetiva (fora da jornada OU dentro de pausa/bloqueio). Cada um é null só quando a
// própria fonte está incompleta; sem base de escala, o que foi medido continua visível.
function percentuaisQueFecham(partes, base) {
  const milesimos = partes.map(p => (1000 * p) / base);
  const inteiros = milesimos.map(Math.floor);
  const sobra = 1000 - inteiros.reduce((a, b) => a + b, 0);
  milesimos.map((v, i) => [v - inteiros[i], i])
    .sort((a, b) => b[0] - a[0] || a[1] - b[1])
    .slice(0, sobra)
    .forEach(([, i]) => { inteiros[i] += 1; });
  return inteiros.map(v => v / 10);
}

function decompor({ J, B, G, F, Sx, E, O, Ua }, { escalaEstimada, periodoParcial, dadosIncompletos, unidadeNaoComprovada }) {
  let motivoIndisponivel = null;
  if (unidadeNaoComprovada) motivoIndisponivel = 'unidade_nao_comprovada';
  else if (J <= 0) motivoIndisponivel = 'sem_base';
  else if (dadosIncompletos) motivoIndisponivel = 'dados_incompletos';
  const [ocupadoPct, bloqueadoPct, livrePct] = motivoIndisponivel ? [null, null, null] : percentuaisQueFecham([G, B, F], J);
  return {
    baseMin: J,
    ocupadoMin: motivoIndisponivel ? null : G,
    bloqueadoMin: motivoIndisponivel ? null : B,
    livreMin: motivoIndisponivel ? null : F,
    ocupadoPct,
    bloqueadoPct,
    livrePct,
    sobreposicaoExecutadaMin: unidadeNaoComprovada ? null : Sx,
    sobreposicaoAgendaMin: unidadeNaoComprovada ? null : O,
    agendaUnicaMin: unidadeNaoComprovada ? null : Ua,
    sobreposicaoAgendaPct: unidadeNaoComprovada || O === null ? null : percentual(O, Ua),
    foraEscalaMin: unidadeNaoComprovada ? null : E,
    escalaEstimada,
    periodoParcial,
    motivoIndisponivel
  };
}

function temHorarioLegadoAtivo(horario) {
  if (!horario || typeof horario !== 'object') return false;
  return Object.values(horario).some(d => {
    if (!d || typeof d !== 'object' || d.ativo === false) return false;
    const inicio = d.inicio || d.start;
    const fim = d.fim || d.end;
    return Boolean(inicio && fim && timeToMinutes(fim) > timeToMinutes(inicio));
  });
}

function agendamentoSobrepoePeriodo(a, de, ate) {
  const data = String(a?.data || '').slice(0, 10);
  if (!data) return false;
  if (data >= de && data <= ate) return true;
  if (data > ate) return false;
  const dur = Number(a.duracao_min ?? a.duracaoMin);
  if (!HORA_VALIDA.test(a.horario) || !Number.isSafeInteger(dur) || dur <= 0) return false;
  const fimDia = addDays(data, Math.floor((timeToMinutes(a.horario) + dur - 1) / DIA));
  return Boolean(fimDia && fimDia >= de);
}

function excecaoSobrepoePeriodo(e, de, ate) {
  const inicio = String(e?.data_inicio || '').slice(0, 10);
  const fim = String(e?.data_fim || '').slice(0, 10);
  if (!inicio || !fim) return false;
  return inicio <= ate && fim >= de;
}

function contarAgendamentosIncompletos(agendamentos, de, ate) {
  const mapa = new Map();
  for (const a of agendamentos || []) {
    const data = String(a?.data || '').slice(0, 10);
    if (!data || data < de || data > ate || !a.profissional_id || !OCUPA.includes(a.status)) continue;
    const semHorario = !HORA_VALIDA.test(a.horario);
    const dur = Number(a.duracao_min ?? a.duracaoMin);
    const semDuracao = !Number.isSafeInteger(dur) || dur <= 0;
    if (semHorario || semDuracao) {
      const k = chave(data, a.profissional_id);
      const atual = mapa.get(k) || { semHorario: 0, semDuracao: 0 };
      if (semHorario) atual.semHorario += 1;
      else atual.semDuracao += 1;
      mapa.set(k, atual);
    }
  }
  return mapa;
}

function prepararEscopoUnidade(entrada, de, ate, unidadeId) {
  const agendamentos = Array.isArray(entrada.agendamentos) ? entrada.agendamentos : [];
  const comandos = Array.isArray(entrada.comandos) ? entrada.comandos : [];
  const comandoItens = Array.isArray(entrada.comandoItens) ? entrada.comandoItens : [];
  const profissionais = entrada.profissionais || [];
  const empresa = entrada.empresa || {};

  const agendasNoPeriodo = agendamentos.filter(a =>
    a && (OCUPA.includes(a.status) || a.status === 'no_show') && agendamentoSobrepoePeriodo(a, de, ate)
  );
  const agendamentosSemUnidade = agendasNoPeriodo.filter(a => !temUnidade(a)).length;

  const idsAgendaPeriodo = new Set(agendasNoPeriodo.map(a => normalizarId(a.id)).filter(Boolean));
  const vespera = addDays(de, -1);
  const idsAgendaVespera = new Set(
    agendamentos
      .filter(a => a && String(a.data || '').slice(0, 10) === vespera && a.id)
      .map(a => normalizarId(a.id))
  );
  const comandosSemUnidade = comandos.filter(c => {
    if (!c || !isClosedCommand(c) || temUnidade(c)) return false;
    const data = String(c.data || '').slice(0, 10);
    if (data >= de && data <= ate) return true;
    const idsRecibo = idsAgendaDoRecibo(c);
    if (idsRecibo.some(id => idsAgendaPeriodo.has(id))) return true;
    // Comanda fechada na véspera vinculada a agendamento da véspera pode virar meia-noite pela duração real do item.
    return Boolean(vespera && data === vespera && idsRecibo.some(id => idsAgendaVespera.has(id)));
  }).length;

  let regrasEscalaSemUnidade = 0;
  let historicoEscalaSemUnidade = false;
  let empresaEscopo = empresa;
  let profissionaisEscopo = profissionais;

  if (empresa.disponibilidade) {
    const semanal = empresa.disponibilidade.semanal || [];
    const excecoes = empresa.disponibilidade.excecoes || [];
    regrasEscalaSemUnidade = semanal.filter(r => r && !temUnidade(r)).length
      + excecoes.filter(e => e && excecaoSobrepoePeriodo(e, de, ate) && !temUnidade(e)).length;
    if (unidadeId) {
      const semanalFiltrado = semanal.filter(r => r && r.unidade_id === unidadeId);
      const excecoesFiltradas = excecoes.filter(e => e && e.unidade_id === unidadeId);
      const disp = { ...empresa.disponibilidade, semanal: semanalFiltrado, excecoes: excecoesFiltradas };
      // disponibilidade_eventos (013) e escalaHistorica não carregam unidade_id: nunca inferir histórico por unidade.
      if (disp.historico) {
        historicoEscalaSemUnidade = true;
        delete disp.historico;
      }
      empresaEscopo = { ...empresa, disponibilidade: disp };
    }
  } else {
    if (temHorarioLegadoAtivo(empresa.horario_por_dia) && !temUnidade(empresa)) regrasEscalaSemUnidade += 1;
    for (const p of profissionais) {
      if (p && temHorarioLegadoAtivo(p.horario) && !temUnidade(p)) regrasEscalaSemUnidade += 1;
    }
    if (unidadeId) {
      if (empresa.unidade_id !== unidadeId) {
        empresaEscopo = { ...empresa, horario_por_dia: {}, horario_inicio: null, horario_fim: null };
      }
      profissionaisEscopo = profissionais.map(p => (
        p && temHorarioLegadoAtivo(p.horario) && p.unidade_id !== unidadeId
          ? { ...p, horario: null }
          : p
      ));
    }
  }

  const entradaEscopo = unidadeId ? (() => {
    const comandosFiltrados = comandos.filter(c => c && c.unidade_id === unidadeId);
    const idsComandos = new Set(comandosFiltrados.map(c => c.id));
    return {
      ...entrada,
      empresa: empresaEscopo,
      profissionais: profissionaisEscopo,
      agendamentos: agendamentos.filter(a => a && a.unidade_id === unidadeId),
      comandos: comandosFiltrados,
      comandoItens: comandoItens.filter(i => i && idsComandos.has(i.comando_id))
    };
  })() : { ...entrada, agendamentos, comandos, comandoItens };

  return {
    entradaEscopo,
    agendamentosSemUnidade,
    comandosSemUnidade,
    regrasEscalaSemUnidade,
    historicoEscalaSemUnidade,
    ausenciaUnidade: agendamentosSemUnidade > 0 || comandosSemUnidade > 0 || regrasEscalaSemUnidade > 0 || historicoEscalaSemUnidade
  };
}

function novoAcumulador(chaves, opcoes = {}) {
  return {
    ...chaves,
    J: 0, B: 0, D: 0, G: 0, F: 0, R: 0, A: 0, U: 0, S: 0,
    Sx: 0,
    E: 0,
    O: 0,
    Ua: 0,
    periodoParcial: false,
    minutosSemHorario: 0,
    observacoes: 0,
    reservavelDisponivel: true,
    escalaEstimada: false,
    ausenciaHora: false,
    dadosIncompletos: false,
    contemDataFutura: false,
    semProvaEscalaNaFaixa: false,
    diasComDadosSet: opcoes.rastrearDiasDistintos ? new Set() : null
  };
}

function acumular(acc, item) {
  acc.J += item.J;
  acc.B += item.B;
  acc.D += item.D;
  acc.G += item.G;
  acc.F += item.F;
  acc.A += item.A;
  acc.U += item.U;
  acc.S += item.S;
  // Um item desconhecido torna desconhecido o agregado: nunca soma parcial apresentada como total.
  for (const campo of ['Sx', 'E', 'O', 'Ua']) {
    acc[campo] = item[campo] === null || acc[campo] === null ? null : acc[campo] + item[campo];
  }
  if (item.periodoParcial) acc.periodoParcial = true;
  acc.minutosSemHorario += item.minutosSemHorario || 0;
  acc.observacoes += 1;
  if (item.R === null) {
    acc.reservavelDisponivel = false;
    acc.R = null;
  } else if (acc.reservavelDisponivel) {
    acc.R += item.R;
  }
  if (item.escalaEstimada) acc.escalaEstimada = true;
  if (item.ausenciaHora) acc.ausenciaHora = true;
  if (item.dadosIncompletos) acc.dadosIncompletos = true;
  if (item.dataFutura) acc.contemDataFutura = true;
  if (item.semProvaEscalaNaFaixa) acc.semProvaEscalaNaFaixa = true;
  if (acc.diasComDadosSet && item.dataComprovada) acc.diasComDadosSet.add(item.dataComprovada);
}

function finalizarAcumulador(acc, ausenciaUnidade, opcoes = {}) {
  const {
    reservavelDisponivel, escalaEstimada, ausenciaHora, dadosIncompletos,
    contemDataFutura, semProvaEscalaNaFaixa, diasComDadosSet, Sx, E, O, Ua, periodoParcial, ...base
  } = acc;
  const decomposicao = decompor({ ...base, Sx, E, O, Ua }, {
    escalaEstimada,
    periodoParcial,
    dadosIncompletos: ausenciaHora || dadosIncompletos,
    unidadeNaoComprovada: Boolean(opcoes.unidadeId) && ausenciaUnidade
  });
  const lacunaNoDow = Boolean(opcoes.dowComLacunaExecucao && opcoes.dowComLacunaExecucao.has(base.diaSemana));
  const coberturaLegada = escalaEstimada || ausenciaHora || ausenciaUnidade || dadosIncompletos
    || !reservavelDisponivel;
  const diagnostico = {
    coberturaIncompleta: coberturaLegada,
    escalaEstimada,
    ausenciaHora,
    ausenciaUnidade,
    reservavelDisponivel
  };
  if (!diasComDadosSet) {
    return {
      ...base,
      razoes: calcularRazoes(base),
      decomposicao,
      diagnostico
    };
  }
  // Novos bloqueios afetam somente a prova de dias distintos (sem alterar coberturaIncompleta legada nem inventar histórico as-of sob D-107).
  const provaDiasIncompleta = coberturaLegada || lacunaNoDow || semProvaEscalaNaFaixa;
  const comprovavel = !provaDiasIncompleta
    && !contemDataFutura
    && Boolean(opcoes.hojeValido)
    && Boolean(opcoes.fontesExecucaoExplicitas)
    && !opcoes.unidadeId;
  const diasComDados = comprovavel ? [...diasComDadosSet].sort() : null;
  diagnostico.diasDistintosComprovados = comprovavel && diasComDados.length > 0;
  return {
    ...base,
    diasComDados,
    razoes: calcularRazoes(base),
    decomposicao,
    diagnostico
  };
}

function horasTocadas(...listas) {
  const horas = new Set();
  for (const lista of listas) {
    for (const { start, end } of lista || []) {
      const s = Math.max(0, start);
      const e = Math.min(DIA, end);
      for (let h = Math.floor(s / 60); h < 24 && h * 60 < e; h++) horas.add(h);
    }
  }
  return [...horas].sort((a, b) => a - b);
}

function minutosBrutosNaFaixa(intervalos, startFaixa, endFaixa) {
  let total = 0;
  for (const { start, end } of intervalos || []) {
    const s = Math.max(start, startFaixa);
    const e = Math.min(end, endFaixa);
    if (e > s) total += e - s;
  }
  return total;
}

function diagnosticarCapacidadeHistorica(entrada = {}, de, ate, opcoes = {}) {
  const unidadeId = typeof opcoes.unidadeId === 'string' && opcoes.unidadeId.trim() ? opcoes.unidadeId.trim() : null;
  const datas = datasDoPeriodo(de, ate);
  if (!datas.length) {
    const vazio = novoAcumulador({});
    return {
      porProfissional: [],
      periodo: { de, ate },
      porProfissionalDia: [],
      porDiaSemana: [],
      porFaixaHora: [],
      porDiaSemanaFaixaHora: [],
      totais: finalizarAcumulador(vazio, false),
      diagnostico: {
        escopoUnidade: unidadeId,
        unidadeInferida: false,
        coberturaIncompleta: false,
        fonteEscala: 'sem_capacidade',
        escalaEstimada: false,
        ausenciaHora: false,
        ausenciaUnidade: false,
        reservavelDisponivel: true,
        coberturaEscala: { diasComCapacidade: 0, reconstruidos: 0, estimados: 0 },
        contadores: {
          minutosSemHorario: 0,
          agendamentosSemHorario: 0,
          agendamentosSemDuracao: 0,
          servicosSemDuracao: 0,
          pendenciasVinculo: 0,
          agendamentosSemUnidade: 0,
          comandosSemUnidade: 0,
          regrasEscalaSemUnidade: 0
        }
      }
    };
  }

  const fontesExecucaoExplicitas = Array.isArray(entrada?.agendamentos)
    && Array.isArray(entrada?.comandos)
    && Array.isArray(entrada?.comandoItens);
  const escopo = prepararEscopoUnidade(entrada, de, ate, unidadeId);
  const realizadas = ocupacaoPorProfissionalDia(escopo.entradaEscopo, de, ate, { incluirDetalheDiagnostico: true });
  const grade = analisarGrade(escopo.entradaEscopo, de, ate, {
    realizadas,
    slotPadrao: opcoes.slotPadrao,
    hoje: opcoes.hoje,
    minutoAtual: opcoes.minutoAtual
  });
  const gradePorChave = new Map(grade.map(g => [chave(g.data, g.profissionalId), g]));
  const incompletosPorChave = contarAgendamentosIncompletos(escopo.entradaEscopo.agendamentos, de, ate);

  const hojeValido = dataCivilValida(opcoes.hoje) ? opcoes.hoje : null;
  const minutoAtualValido = Number.isFinite(opcoes.minutoAtual) ? opcoes.minutoAtual : null;
  const porProfissionalDia = [];
  const porProfissionalMapa = new Map();
  const porDiaSemanaMapa = new Map();
  const porFaixaHoraMapa = new Map();
  const porDiaSemanaFaixaMapa = new Map();
  const dowComLacunaExecucao = new Set();
  // Execução sem hora, duração ou vínculo não cai em faixa alguma: a sobreposição por hora fica desconhecida.
  const dowComExecucaoIncompleta = new Set();
  const totaisAcc = novoAcumulador({});

  let totalAgendamentosSemHorario = 0;
  let totalAgendamentosSemDuracao = 0;
  let totalServicosSemDuracao = 0;
  let totalPendenciasVinculo = 0;

  for (const r of realizadas) {
    const k = chave(r.data, r.profissionalId);
    const gLinha = gradePorChave.get(k) || null;
    const gTotais = gLinha ? totaisGrade([gLinha]) : null;
    const jornada = r.intervalosJornada || [];
    const disponiveis = r.intervalosDisponiveis || [];
    const executadosBrutos = r.intervalosExecutadosBrutos || [];
    const executados = r.intervalosExecutados || [];

    const J = minutos(jornada);
    const D = r.minutosDisponiveis;
    const B = J - D;
    const G = gTotais ? gTotais.minutosGradeOcupada : 0;
    const F = D - G;
    const A = r.minutosRealizados - r.minutosSemHorario;
    const U = minutos(executados);
    const S = A - U;

    const inc = incompletosPorChave.get(k) || { semHorario: 0, semDuracao: 0 };
    totalAgendamentosSemHorario += inc.semHorario;
    totalAgendamentosSemDuracao += inc.semDuracao;
    totalServicosSemDuracao += r.servicosSemDuracao;
    totalPendenciasVinculo += r.pendenciasVinculo;

    const ausenciaHora = r.minutosSemHorario > 0 || inc.semHorario > 0;
    const dadosIncompletos = inc.semDuracao > 0 || r.servicosSemDuracao > 0 || r.pendenciasVinculo > 0;
    const dadosExecucaoCompletos = !ausenciaHora && !dadosIncompletos;
    const reservavelPermitido = dadosExecucaoCompletos
      && (D === 0 || (Boolean(gLinha) && (gLinha.ativo || (Boolean(opcoes.hoje) && r.data < opcoes.hoje))));
    const R = reservavelPermitido ? (gTotais ? gTotais.minutosLivres : 0) : null;

    const dow = diaSemana(r.data);
    if (ausenciaHora || dadosIncompletos) dowComLacunaExecucao.add(dow);
    const escalaNaoComprovada = r.fonteEscala !== 'reconstruida';
    const escalaEstimadaLinha = (J > 0 || D > 0) && escalaNaoComprovada;
    const coberturaIncompletaLinha = escalaEstimadaLinha || ausenciaHora || escopo.ausenciaUnidade
      || dadosIncompletos || !reservavelPermitido;

    const agendaCompleta = !inc.semHorario && !inc.semDuracao;
    const execucaoCompleta = !r.minutosSemHorario && !r.servicosSemDuracao && !r.pendenciasVinculo;
    const Sx = execucaoCompleta ? S : null;
    if (!execucaoCompleta) dowComExecucaoIncompleta.add(dow);
    const Ua = gLinha && agendaCompleta ? minutos(normalizar(gLinha.agendaBruta)) : null;
    const O = Ua === null ? null : minutos(gLinha.agendaBruta) - Ua;
    const E = gLinha && agendaCompleta && execucaoCompleta ? minutos(gLinha.compromissos) - G : null;
    const periodoParcial = !hojeValido || r.data >= hojeValido;
    const linha = {
      data: r.data,
      diaSemana: dow,
      profissionalId: r.profissionalId,
      fonteEscala: r.fonteEscala,
      J, B, D, G, F, R, A, U, S,
      minutosSemHorario: r.minutosSemHorario,
      razoes: calcularRazoes({ D, G, F, R, A, U, S }),
      decomposicao: decompor({ J, B, G, F, Sx, E, O, Ua }, {
        escalaEstimada: escalaEstimadaLinha,
        periodoParcial,
        dadosIncompletos: !dadosExecucaoCompletos,
        unidadeNaoComprovada: Boolean(unidadeId) && escopo.ausenciaUnidade
      }),
      diagnostico: {
        coberturaIncompleta: coberturaIncompletaLinha,
        escalaEstimada: escalaEstimadaLinha,
        ausenciaHora,
        ausenciaUnidade: escopo.ausenciaUnidade,
        reservavelDisponivel: R !== null
      }
    };
    porProfissionalDia.push(linha);

    const payloadDia = { ...linha, Sx, E, O, Ua, periodoParcial, escalaEstimada: escalaEstimadaLinha, ausenciaHora, dadosIncompletos };
    acumular(totaisAcc, payloadDia);
    if (!porProfissionalMapa.has(r.profissionalId)) {
      porProfissionalMapa.set(r.profissionalId, novoAcumulador({ profissionalId: r.profissionalId }));
    }
    acumular(porProfissionalMapa.get(r.profissionalId), payloadDia);
    if (!porDiaSemanaMapa.has(dow)) porDiaSemanaMapa.set(dow, novoAcumulador({ diaSemana: dow }));
    acumular(porDiaSemanaMapa.get(dow), payloadDia);

    const horas = horasTocadas(jornada, disponiveis, gLinha?.ocupados, gLinha?.livres, executadosBrutos);
    for (const h of horas) {
      const faixa = { start: h * 60, end: (h + 1) * 60 };
      const jH = minutos(intersecao(jornada, [faixa]));
      const tH = gLinha ? totaisGrade([gLinha], faixa) : null;
      const dH = tH ? tH.minutosDisponiveis : minutos(intersecao(disponiveis, [faixa]));
      const bH = jH - dH;
      const gH = tH ? tH.minutosGradeOcupada : 0;
      const fH = dH - gH;
      const rH = R === null ? null : (tH ? tH.minutosLivres : 0);
      const aH = minutosBrutosNaFaixa(executadosBrutos, faixa.start, faixa.end);
      const uH = minutos(intersecao(executados, [faixa]));
      const sH = aH - uH;

      const dataFutura = !hojeValido
        || r.data > hojeValido
        || (r.data === hojeValido && (minutoAtualValido === null || faixa.end > minutoAtualValido));
      const semProvaEscalaNaFaixa = (jH > 0 || dH > 0 || aH > 0 || gH > 0) && escalaNaoComprovada;
      const dataComprovada = fontesExecucaoExplicitas
        && dH > 0
        && !semProvaEscalaNaFaixa
        && !ausenciaHora
        && !dadosIncompletos
        && !escopo.ausenciaUnidade
        && reservavelPermitido
        && !dataFutura
        && !unidadeId
        ? r.data
        : null;
      const itemHora = {
        J: jH, B: bH, D: dH, G: gH, F: fH, R: rH, A: aH, U: uH, S: sH,
        Sx: execucaoCompleta ? sH : null,
        E: null,
        O: null,
        Ua: null,
        periodoParcial,
        minutosSemHorario: 0,
        escalaEstimada: (jH > 0 || dH > 0) && escalaNaoComprovada,
        ausenciaHora,
        dadosIncompletos,
        dataFutura,
        semProvaEscalaNaFaixa,
        dataComprovada
      };
      if (!porFaixaHoraMapa.has(h)) {
        porFaixaHoraMapa.set(h, novoAcumulador({
          hora: h,
          faixa: `${String(h).padStart(2, '0')}:00-${String(h + 1).padStart(2, '0')}:00`
        }));
      }
      acumular(porFaixaHoraMapa.get(h), itemHora);

      const chaveDowHora = `${dow}|${h}`;
      if (!porDiaSemanaFaixaMapa.has(chaveDowHora)) {
        porDiaSemanaFaixaMapa.set(chaveDowHora, novoAcumulador({
          diaSemana: dow,
          hora: h,
          faixa: `${String(h).padStart(2, '0')}:00-${String(h + 1).padStart(2, '0')}:00`
        }, { rastrearDiasDistintos: true }));
      }
      acumular(porDiaSemanaFaixaMapa.get(chaveDowHora), itemHora);
    }
  }

  for (const acc of porFaixaHoraMapa.values()) if (dowComExecucaoIncompleta.size) acc.Sx = null;
  for (const acc of porDiaSemanaFaixaMapa.values()) if (dowComExecucaoIncompleta.has(acc.diaSemana)) acc.Sx = null;

  const comCapacidade = porProfissionalDia.filter(l => l.D > 0);
  const diasReconstruidos = comCapacidade.filter(l => l.fonteEscala === 'reconstruida').length;
  const diasEstimados = comCapacidade.length - diasReconstruidos;
  const comEscalaUsada = porProfissionalDia.filter(l => l.J > 0 || l.D > 0);
  const escalaReconstruidaUsada = comEscalaUsada.filter(l => l.fonteEscala === 'reconstruida').length;
  const escalaEstimadaUsada = comEscalaUsada.length - escalaReconstruidaUsada;
  const fonteEscala = comEscalaUsada.length === 0
    ? 'sem_capacidade'
    : (escalaEstimadaUsada === 0 ? 'reconstruida' : (escalaReconstruidaUsada === 0 ? 'estimada' : 'parcial'));
  const escalaEstimada = escalaEstimadaUsada > 0;
  const ausenciaHora = totaisAcc.minutosSemHorario > 0 || totalAgendamentosSemHorario > 0;
  const coberturaIncompleta = escalaEstimada || ausenciaHora || escopo.ausenciaUnidade
    || totalAgendamentosSemDuracao > 0 || totalServicosSemDuracao > 0 || totalPendenciasVinculo > 0
    || !totaisAcc.reservavelDisponivel;

  return {
    periodo: { de, ate },
    porProfissionalDia,
    porProfissional: [...porProfissionalMapa.values()]
      .sort((a, b) => String(a.profissionalId).localeCompare(String(b.profissionalId)))
      .map(acc => finalizarAcumulador(acc, escopo.ausenciaUnidade, { unidadeId })),
    porDiaSemana: [...porDiaSemanaMapa.values()]
      .sort((a, b) => a.diaSemana - b.diaSemana)
      .map(acc => finalizarAcumulador(acc, escopo.ausenciaUnidade, { unidadeId })),
    porFaixaHora: [...porFaixaHoraMapa.values()]
      .sort((a, b) => a.hora - b.hora)
      .map(acc => finalizarAcumulador(acc, escopo.ausenciaUnidade, { unidadeId })),
    porDiaSemanaFaixaHora: [...porDiaSemanaFaixaMapa.values()]
      .sort((a, b) => a.diaSemana - b.diaSemana || a.hora - b.hora)
      .map(acc => finalizarAcumulador(acc, escopo.ausenciaUnidade, {
        unidadeId, hojeValido, dowComLacunaExecucao, fontesExecucaoExplicitas
      })),
    totais: finalizarAcumulador(totaisAcc, escopo.ausenciaUnidade, { unidadeId }),
    diagnostico: {
      escopoUnidade: unidadeId,
      unidadeInferida: false,
      coberturaIncompleta,
      fonteEscala,
      escalaEstimada,
      ausenciaHora,
      ausenciaUnidade: escopo.ausenciaUnidade,
      reservavelDisponivel: totaisAcc.reservavelDisponivel,
      coberturaEscala: {
        diasComCapacidade: comCapacidade.length,
        reconstruidos: diasReconstruidos,
        estimados: diasEstimados
      },
      contadores: {
        minutosSemHorario: totaisAcc.minutosSemHorario,
        agendamentosSemHorario: totalAgendamentosSemHorario,
        agendamentosSemDuracao: totalAgendamentosSemDuracao,
        servicosSemDuracao: totalServicosSemDuracao,
        pendenciasVinculo: totalPendenciasVinculo,
        agendamentosSemUnidade: escopo.agendamentosSemUnidade,
        comandosSemUnidade: escopo.comandosSemUnidade,
        regrasEscalaSemUnidade: escopo.regrasEscalaSemUnidade
      }
    }
  };
}

module.exports = { diagnosticarCapacidadeHistorica, calcularRazoes };
