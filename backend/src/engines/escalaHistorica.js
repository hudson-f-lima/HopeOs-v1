// Escala histórica (P4, D-107). Função pura: a escala SEMANAL de cada profissional (e da unidade) que valia
// numa data passada, reconstruída pela trilha imutável `disponibilidade_eventos` (013/023), sem migration.
//
// Regra:
//   - parte da escala semanal de hoje (`disponibilidade_semanal`);
//   - cada evento `semanal_definir` gravado DEPOIS da data (dia local do evento > data) é desfeito, do mais
//     novo para o mais antigo: a escala daquele dono (profissional ou unidade) volta ao `antes` do evento;
//   - uma troca feita no dia X vale a partir do dia X (inclusive);
//   - exceções (folga, bloqueio, ausência, horário do dia) são por data: vale o que está gravado hoje.
// Cobertura (substitui o `capacidadeHistoricaEstimada` fixo em true):
//   - 'reconstruida' : a data é igual ou posterior ao início da trilha (o evento mais antigo gravado, de
//                      qualquer ação): toda troca desde então está registrada, então a escala da data é provada;
//   - 'estimada'     : data anterior ao início da trilha, ou trilha vazia: usa a escala mais antiga conhecida,
//                      sem prova de que valia naquela data.
const { agoraNoFuso } = require('./SlotEngine');

const dono = id => id || 'unidade';
const linhaDaRegra = (empresaId, profissionalId, r) => ({
  empresa_id: empresaId, profissional_id: profissionalId || null, dia_semana: Number(r.diaSemana),
  inicio: String(r.inicio).slice(0, 5), fim: String(r.fim).slice(0, 5), a_cada_semanas: Number(r.aCadaSemanas || 1), semana_ancora: r.semanaAncora || null
});

// eventos: as linhas de disponibilidade_eventos (qualquer ação; só semanal_definir conta).
function prepararHistorico(eventos = [], fuso) {
  return eventos
    .filter(e => e.acao === 'semanal_definir' && e.created_at)
    .map(e => ({ dono: dono(e.profissional_id), profissionalId: e.profissional_id || null, dia: agoraNoFuso(fuso, new Date(e.created_at)).data, quando: String(e.created_at), antes: Array.isArray(e.antes) ? e.antes : [] }))
    .sort((a, b) => b.quando.localeCompare(a.quando)); // mais novo primeiro
}


// Escala semanal valendo em `data` + a cobertura por dono. Com cache por quantidade de eventos desfeitos.
function criarEscalaHistorica({ semanal = [], eventos = [], fuso, empresaId = null }) {
  const historico = prepararHistorico(eventos, fuso);
  const inicioTrilha = eventos.filter(e => e.created_at).map(e => agoraNoFuso(fuso, new Date(e.created_at)).data).sort()[0] || null;
  const cache = new Map();
  function semanalNaData(data) {
    const desfazer = historico.filter(e => e.dia > data);
    const chave = desfazer.length;
    if (cache.has(chave)) return cache.get(chave);
    let linhas = semanal.slice();
    for (const e of desfazer) { // do mais novo para o mais antigo
      linhas = linhas.filter(r => dono(r.profissional_id) !== e.dono)
        .concat(e.antes.map(r => linhaDaRegra(empresaId, e.profissionalId, r)));
    }
    cache.set(chave, linhas);
    return linhas;
  }
  function cobertura(data) {
    return inicioTrilha && data >= inicioTrilha ? 'reconstruida' : 'estimada';
  }
  return { semanalNaData, cobertura, inicioTrilha };
}

module.exports = { criarEscalaHistorica, prepararHistorico };
