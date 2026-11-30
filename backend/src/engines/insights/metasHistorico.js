// Histórico das metas (D-104, migration 030). Funções puras sobre os registros de `metas_historico`.
//   - meta original de (profissional, mês, tipo) = o valor do PRIMEIRO registro dela (criação ou a base
//     da migração 030). Remover e recriar no mesmo mês não muda a original;
//   - revisada = existe meta hoje e o valor é diferente da original;
//   - redução tardia = alteração para menos, ou remoção, feita DENTRO do mês da meta depois do dia de
//     corte (no fuso do salão). Usa o corte cadastrado hoje: mudar o corte muda a marcação.
//   - motivo obrigatório = mês da meta é o mês atual e hoje é depois do dia de corte.
const { agoraNoFuso } = require('../SlotEngine');

const DIA_CORTE_PADRAO = 10;
const chave = (profissionalId, mes, tipo) => `${profissionalId}|${mes}|${tipo}`;
const ordem = (a, b) => String(a.created_at).localeCompare(String(b.created_at));

function diaCorteDe(empresa) {
  const n = Number(empresa && empresa.metas_dia_corte);
  return Number.isInteger(n) && n >= 1 && n <= 28 ? n : DIA_CORTE_PADRAO;
}

// true quando, em `hoje` (AAAA-MM-DD do salão), mudar uma meta de `mes` exige motivo.
function exigeMotivo({ mes, hoje, diaCorte }) {
  return mes === hoje.slice(0, 7) && Number(hoje.slice(8, 10)) > diaCorte;
}

// Mapa chave → valor original.
function originais(historico = []) {
  const out = new Map();
  for (const h of [...historico].sort(ordem)) {
    const k = chave(h.profissional_id, h.mes, h.tipo);
    if (!out.has(k) && h.valor_novo !== null && h.valor_novo !== undefined) out.set(k, Number(h.valor_novo));
  }
  return out;
}

// Acrescenta alvoOriginal e revisada a cada meta de computeMetas.
function comOriginal(metas, historico) {
  const orig = originais(historico);
  return metas.map(m => {
    const alvoOriginal = orig.has(chave(m.profissionalId, m.mes, m.tipo)) ? orig.get(chave(m.profissionalId, m.mes, m.tipo)) : null;
    return { ...m, alvoOriginal, revisada: alvoOriginal !== null && alvoOriginal !== m.alvo };
  });
}

// Linha do tempo para a tela, do mais novo para o mais antigo. `nomes`: actorId → nome.
function linhaDoTempo({ historico = [], diaCorte = DIA_CORTE_PADRAO, fuso, nomes = {}, profissionais = [] }) {
  const nomeProf = new Map(profissionais.map(p => [p.id, p.nome]));
  return [...historico].sort(ordem).reverse().map(h => {
    const quando = agoraNoFuso(fuso, new Date(h.created_at));
    const anterior = h.valor_anterior === null || h.valor_anterior === undefined ? null : Number(h.valor_anterior);
    const novo = h.valor_novo === null || h.valor_novo === undefined ? null : Number(h.valor_novo);
    const reduziu = h.acao === 'remocao' || (h.acao === 'alteracao' && novo < anterior);
    const tardia = reduziu && quando.data.slice(0, 7) === h.mes && Number(quando.data.slice(8, 10)) > diaCorte;
    return {
      id: h.id, profissionalId: h.profissional_id, nome: nomeProf.get(h.profissional_id) || null, mes: h.mes, tipo: h.tipo,
      acao: h.acao, valorAnterior: anterior, valorNovo: novo, motivo: h.motivo || null,
      autor: h.actor_id ? (nomes[h.actor_id] || 'alguém da equipe') : (h.acao === 'migracao_030' ? null : 'fora do app'),
      peloApp: Boolean(h.pelo_app), quando: h.created_at, dataLocal: quando.data, reducaoTardia: tardia
    };
  });
}

module.exports = { DIA_CORTE_PADRAO, diaCorteDe, exigeMotivo, originais, comOriginal, linhaDoTempo };
