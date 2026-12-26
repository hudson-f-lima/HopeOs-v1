'use strict';
// LABORATÓRIO (HOPE-CLIENTES-LEITURA-LAB-01): não é runtime, nenhuma rota importa.
// Definições, limites e delta frente ao D-028 no README.md desta pasta.
// Pura: sem I/O nem relógio; recebe linhas de UMA empresa; devolve só contagens.
const { atendimentosDe, ATENDIDO, FIDELIDADE_VISITAS, FIDELIDADE_JANELA_DIAS } = require('../../backend/src/engines/insights/piloto');
const { addDays, daysBetween, isClosedCommand } = require('../../backend/src/engines/insights/retention');

const JANELAS = [30, 60, 90];
const AUSENTE_DIAS = 45; // ausente = última visita há MAIS de 45 dias
const AGENDA_ABERTA = ['agendado', 'confirmado', 'aguardando', 'em_atendimento'];

const dataCivil = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && addDays(v, 0) === v;
const exigirData = (v, onde) => { if (!dataCivil(v)) throw new TypeError(`${onde}: data civil AAAA-MM-DD obrigatória.`); };
const taxa = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
const fimDoMes = m => {
  const [ano, mes] = m.split('-').map(Number);
  return new Date(Date.UTC(ano, mes, 0)).toISOString().slice(0, 10);
};

function meses(de, ate) {
  const lista = [];
  for (let m = de.slice(0, 7); m <= ate.slice(0, 7); m = addDays(fimDoMes(m), 1).slice(0, 7)) lista.push(m);
  return lista;
}

function coortesMensais(porCliente, desde, hoje) {
  const primeiras = [...porCliente.values()];
  return {
    estado: 'ok',
    motivo: null,
    clientesAnterioresACobertura: primeiras.filter(datas => datas[0] < desde).length,
    meses: meses(desde, hoje).map(m => {
      const coorte = primeiras.filter(datas => datas[0] >= desde && datas[0].startsWith(m));
      const janelas = {};
      for (const n of JANELAS) {
        const maduros = coorte.filter(([primeira]) => primeira <= addDays(hoje, -n));
        const voltaram = maduros.filter(([primeira, ...resto]) => resto.some(d => d <= addDays(primeira, n))).length;
        // Censura por coorte: sem taxa enquanto alguém que poderia ter entrado no mês não completou N dias.
        const fechada = addDays(fimDoMes(m), n) <= hoje;
        janelas[n] = {
          estado: fechada ? 'fechada' : 'aberta',
          elegiveis: maduros.length,
          voltaram,
          emMaturacao: coorte.length - maduros.length,
          taxa: fechada ? taxa(voltaram, maduros.length) : null
        };
      }
      return { mes: m, novos: coorte.length, entradaParcial: m === desde.slice(0, 7) && !desde.endsWith('-01'), entradaAberta: fimDoMes(m) >= hoje, janelas };
    })
  };
}

function frequentesAusentes(porCliente, agendamentos, { desde, agendaFuturaCarregada }, hoje) {
  const inicio = addDays(hoje, -FIDELIDADE_JANELA_DIAS); // exclusivo, como no piloto
  const frequentes = [...porCliente].filter(([, datas]) => datas.filter(d => d > inicio).length >= FIDELIDADE_VISITAS);
  const ausentes = frequentes.filter(([, datas]) => daysBetween(datas[datas.length - 1], hoje) > AUSENTE_DIAS);
  let comAgendaFutura = null;
  if (agendaFuturaCarregada === true) {
    const marcados = new Set(agendamentos.filter(a => a.cliente_id && a.data >= hoje && AGENDA_ABERTA.includes(a.status)).map(a => String(a.cliente_id)));
    comAgendaFutura = ausentes.filter(([id]) => marcados.has(id)).length;
  }
  const completa = Boolean(desde) && desde <= addDays(inicio, 1);
  return {
    estado: completa ? 'ok' : 'parcial',
    motivo: completa ? null : 'Histórico comprovado não cobre os 365 dias: contagens sobre o que foi observado.',
    frequentes: frequentes.length,
    ausentes: ausentes.length,
    comAgendaFutura,
    semAgendaFutura: comAgendaFutura === null ? null : ausentes.length - comAgendaFutura
  };
}

function computeClientesLeitura({ empresaId, agendamentos, comandos, comandoItens, hoje, cobertura = {} }) {
  if (!empresaId) throw new TypeError('empresaId obrigatório.');
  for (const linhas of [agendamentos, comandos, comandoItens]) {
    if (!Array.isArray(linhas)) throw new TypeError('agendamentos, comandos e comandoItens são obrigatórios.');
    if (linhas.some(l => l.empresa_id !== empresaId)) throw new Error('Linha de outra empresa ou sem empresa_id.');
  }
  exigirData(hoje, 'hoje');
  agendamentos.forEach(a => exigirData(a.data, 'agendamento'));
  comandos.forEach(c => exigirData(c.data, 'comanda'));
  const desde = cobertura.desde || null;
  if (desde) {
    exigirData(desde, 'cobertura.desde');
    if (desde > hoje) throw new RangeError('cobertura.desde depois de hoje.');
  }

  const base = { hoje, cobertura: { desde, truncado: cobertura.truncado !== false }, origemCliente: 'indisponivel' };
  if (cobertura.truncado !== false) {
    const motivo = 'Leitura truncada ou sem declaração de completude.';
    return {
      ...base,
      coortes: { estado: 'indisponivel', motivo, clientesAnterioresACobertura: null, meses: null },
      ausentes: { estado: 'indisponivel', motivo, frequentes: null, ausentes: null, comAgendaFutura: null, semAgendaFutura: null },
      semCliente: null,
      visitasComDataFutura: null
    };
  }

  const comServico = new Set(comandoItens.filter(i => i.tipo === 'servico').map(i => i.comando_id));
  const comandasServico = comandos.filter(c => comServico.has(c.id) && isClosedCommand(c));
  const todas = atendimentosDe(agendamentos, comandasServico, []); // cliente x dia, ordenado por data
  const porCliente = new Map();
  for (const v of todas.filter(v => v.data <= hoje)) {
    if (!porCliente.has(v.clienteId)) porCliente.set(v.clienteId, []);
    porCliente.get(v.clienteId).push(v.data);
  }

  const inicio = addDays(hoje, -FIDELIDADE_JANELA_DIAS);
  const semClienteNaJanela = l => !l.cliente_id && l.data > inicio && l.data <= hoje;
  return {
    ...base,
    coortes: desde
      ? coortesMensais(porCliente, desde, hoje)
      : { estado: 'indisponivel', motivo: 'Primeiro dia comprovado do histórico não informado.', clientesAnterioresACobertura: null, meses: null },
    ausentes: frequentesAusentes(porCliente, agendamentos, cobertura, hoje),
    semCliente: {
      agendamentosRealizados: agendamentos.filter(a => ATENDIDO.includes(a.status) && semClienteNaJanela(a)).length,
      comandasServico: comandasServico.filter(semClienteNaJanela).length
    },
    visitasComDataFutura: todas.filter(v => v.data > hoje).length
  };
}

module.exports = { computeClientesLeitura, JANELAS, AUSENTE_DIAS };
