// Leitura analítica da agenda (HOPE-AGENDA-EVENTOS-01). Pura: sem I/O, sem escrita, sem efeito operacional.
// O status canônico é agendamentos.status; a trilha agendamento_eventos (best-effort) só qualifica e data.
// Quem chama entrega linhas já filtradas pela empresa da sessão, com os atendimentos até `hoje` (não só os
// do período), para o retorno. Cancelamento de compensação sem evento conta como cancelado (só semTrilha marca).
const { agoraNoFuso } = require('../SlotEngine');
const { addDays } = require('./retention');

const DATA = /^\d{4}-\d{2}-\d{2}$/;
const ATENDIDO = ['concluido', 'fechado'];
// Motivos com que o app desfaz a própria criação (index.js, atendimento.js, series.js).
const ROLLBACK = ['escala_mudou_durante_reserva', 'criacao_da_serie_falhou'];
// Janela de observação do retorno. Enquanto ela não fecha, o caso é censurado: não é retorno nem perda.
const JANELA_RETORNO_DIAS = 14;

const dataCivil = d => {
  if (typeof d !== 'string' || !DATA.test(d)) return false;
  const ms = Date.parse(`${d}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === d;
};

// Um único destino reivindicado (pela ida ou pela volta), com prova (volta ou destino carregado) e sem
// que esse destino se diga vindo de outra origem. A trilha grava ida e volta em separado: basta uma.
function vinculoConfirmado(a, eventos, porId, voltas, origens) {
  const idas = eventos.map(e => (e.tipo === 'reagendado' ? e.payload?.reagendado_para : null)).filter(Boolean).map(String);
  const deVolta = voltas.get(String(a.id)) || new Set();
  const destinos = new Set([...idas, ...deVolta]);
  if (destinos.size !== 1) return false;
  const [destino] = destinos;
  return (deVolta.has(destino) || porId.has(destino)) && (origens.get(destino)?.size || 0) <= 1;
}

function categoria(a, eventos, porId, voltas, origens) {
  if (a.status === 'no_show') return 'faltas';
  if (a.status === 'cancelado') {
    if (eventos.some(e => e.tipo === 'vaga_repassada')) return 'vagaRepassada';
    if (eventos.some(e => e.payload?.para === 'cancelado' && ROLLBACK.includes(e.payload?.motivo))) return 'desfeitosPeloSistema';
    return 'cancelados';
  }
  if (a.status === 'reagendado') {
    if (eventos.some(e => e.tipo === 'cliente_corrigido')) return 'correcoesDeCliente';
    return vinculoConfirmado(a, eventos, porId, voltas, origens) ? 'reagendadosConfirmados' : 'reagendadosSemVinculo';
  }
  return null;
}

const contagem = () => ({ cancelados: 0, vagaRepassada: 0, desfeitosPeloSistema: 0, reagendadosConfirmados: 0, faltas: 0 });

function computeEventosAgenda({ agendamentos = [], eventos = [], de, ate, hoje, timeZone = 'America/Sao_Paulo' }) {
  if (![de, ate, hoje].every(dataCivil) || de > ate) {
    throw new RangeError('de, ate e hoje devem ser datas YYYY-MM-DD com de <= ate.');
  }
  const noPeriodo = d => Boolean(d) && d >= de && d <= ate;
  const dia = a => String(a.data || '').slice(0, 10);
  const porId = new Map(agendamentos.filter(a => a?.id).map(a => [String(a.id), a]));
  const trilha = new Map();
  const voltas = new Map();
  const origens = new Map();
  const juntar = (mapa, chave, valor) => mapa.set(chave, (mapa.get(chave) || new Set()).add(valor));
  for (const e of eventos) {
    if (!e?.agendamento_id) continue;
    const id = String(e.agendamento_id);
    if (!trilha.has(id)) trilha.set(id, []);
    trilha.get(id).push(e);
    if (e.tipo === 'reagendado' && e.payload?.reagendado_de) {
      juntar(voltas, String(e.payload.reagendado_de), id);
      juntar(origens, id, String(e.payload.reagendado_de));
    }
  }

  const porDataAgendada = { total: 0, ...contagem(), reagendadosSemVinculo: 0, correcoesDeCliente: 0 };
  const porDataDoEvento = contagem();
  // `semTrilha`: agendados no período sem evento algum. `semDataEvento`: entre todos os entregues, sem a
  // transição que dataria o status atual (podem pertencer ao período por data do evento).
  const cobertura = { semTrilha: 0, semDataEvento: 0, escopoDataDoEvento: 'somente_agendamentos_entregues' };
  const semData = new Set();
  const atendidosPorCliente = new Map();
  for (const a of porId.values()) {
    if (ATENDIDO.includes(a.status) && a.cliente_id) {
      if (!atendidosPorCliente.has(a.cliente_id)) atendidosPorCliente.set(a.cliente_id, []);
      atendidosPorCliente.get(a.cliente_id).push(dia(a));
    }
  }
  const retornoPosterior = {
    janelaDias: JANELA_RETORNO_DIAS, base: 0, comAtendimentoPosterior: 0, censurados: 0,
    observadoAte: hoje, semCliente: 0, causal: false
  };

  for (const [id, a] of porId) {
    const evs = trilha.get(id) || [];
    const tipo = categoria(a, evs, porId, voltas, origens);
    if (noPeriodo(dia(a))) {
      porDataAgendada.total += 1;
      if (tipo) porDataAgendada[tipo] += 1;
      if (tipo && !evs.length) cobertura.semTrilha += 1;
      if (tipo === 'faltas' || tipo === 'cancelados') {
        if (!a.cliente_id) retornoPosterior.semCliente += 1;
        else {
          const limite = addDays(dia(a), JANELA_RETORNO_DIAS);
          if (limite >= hoje) retornoPosterior.censurados += 1;
          else {
            retornoPosterior.base += 1;
            if (atendidosPorCliente.get(a.cliente_id)?.some(d => d > dia(a) && d <= limite)) {
              retornoPosterior.comAtendimentoPosterior += 1;
            }
          }
        }
      }
    }
    if (tipo && tipo in porDataDoEvento) {
      // Primeiro evento que levou ao status atual; sem ele não há data do evento (nunca updated_at).
      // Na vaga repassada o app sobrescreve payload.para com o id do novo horário: vale o tipo.
      const marca = tipo === 'vagaRepassada' ? e => e.tipo === 'vaga_repassada' : e => e.payload?.para === a.status;
      const quando = evs.filter(e => marca(e) && e.created_at)
        .map(e => new Date(e.created_at)).filter(d => !Number.isNaN(d.getTime())).sort((x, y) => x - y)[0];
      if (!quando) {
        cobertura.semDataEvento += 1;
        semData.add(tipo);
      } else if (noPeriodo(agoraNoFuso(timeZone, quando).data)) porDataDoEvento[tipo] += 1;
    }
  }
  // Zero só é afirmado quando nenhuma ocorrência da categoria ficou sem data; contagem positiva é piso.
  for (const tipo of semData) if (porDataDoEvento[tipo] === 0) porDataDoEvento[tipo] = null;
  return { periodo: { de, ate }, porDataAgendada, porDataDoEvento, cobertura, retornoPosterior };
}

module.exports = { computeEventosAgenda };
