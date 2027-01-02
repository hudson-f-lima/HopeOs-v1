// Caixa por período (049): funções puras. A autoridade é o banco; aqui só se escolhe o período aberto do espelho em
// memória e se monta a tela a partir do que já está gravado, em centavos inteiros.
const erroSql = (code, message) => Object.assign(new Error(message), { code });
const { ehFormaCarteira } = require('./formasInternas');

// Período aberto agora; null só para empresa que nunca abriu caixa.
function periodoAberto(periodos, empresaId, unidadeId = null) {
  const daEmpresa = (periodos || []).filter(p => p.empresa_id === empresaId);
  const abertos = daEmpresa.filter(p => !p.fechado_em && (!unidadeId || p.unidade_id === unidadeId));
  if (abertos.length === 1) return abertos[0].id;
  if (abertos.length > 1) throw erroSql('HS409', 'CAIXA_UNIDADE_INDETERMINADA');
  if (daEmpresa.length) throw erroSql('HS409', 'CAIXA_FECHADO');
  return null;
}

const maiorOrdem = lista => lista.reduce((m, x) => (!m || Number(x.ordem) > Number(m.ordem) ? x : m), null);
const vigente = (fechamentos, reaberturas) => { const fora = new Set(reaberturas.map(r => r.fechamento_id)); return fechamentos.find(f => !fora.has(f.id)) || null; };

// Linhas do caixa aberto. Cada uma soma na gaveta; conferência e reabertura entram com valor nulo.
function movimentosDaGaveta({ movimentos, ajustes, recebimentos, contagens, fechamentos, reaberturas }) {
  const dinheiro = r => r.forma_code === 'dinheiro';
  const desfeitos = new Set(ajustes.map(a => a.desfaz_id).filter(Boolean));
  const porFechamento = new Map(fechamentos.map(f => [f.id, f]));
  return [
    ...movimentos.filter(dinheiro).map(m => ({ id: m.id, tipo: m.valor_centavos < 0 ? 'estorno' : 'venda', valorCentavos: m.valor_centavos, comandoId: m.comando_id || null, em: m.created_at || null, autorId: null })),
    ...recebimentos.filter(dinheiro).map(r => ({ id: r.id, tipo: 'recebimento', valorCentavos: Number(r.amount_cents), em: r.created_at || null, autorId: r.created_by_user_id || null })),
    ...ajustes.map(a => ({ id: a.id, tipo: a.desfaz_id ? 'desfeito' : a.tipo === 'sangria' ? 'retirada' : 'reforco', valorCentavos: a.tipo === 'sangria' ? -a.valor_centavos : a.valor_centavos,
      motivo: a.motivo, desfeita: desfeitos.has(a.id), em: a.created_at || null, autorId: a.actor_id || null })),
    ...contagens.filter(c => c.tipo === 'conferencia').map(c => ({ id: c.id, tipo: 'conferencia', valorCentavos: null, diferencaCentavos: c.contado_centavos - c.esperado_centavos, em: c.created_at, autorId: c.actor_id })),
    ...reaberturas.flatMap(r => {
      const f = porFechamento.get(r.fechamento_id);
      const saiu = f ? f.contado_dinheiro_centavos - f.fica_centavos : 0;
      return [
        ...(saiu ? [{ id: `${r.id}:saida`, tipo: 'saida_fechamento', valorCentavos: -saiu, destino: f.destino, em: f.created_at, autorId: f.actor_id }] : []),
        { id: r.id, tipo: 'reabertura', valorCentavos: null, motivo: r.motivo, em: r.created_at, autorId: r.actor_id }
      ];
    })
  ].sort((a, b) => String(a.em || '').localeCompare(String(b.em || '')));
}

// Pix e cartão do período: fora da gaveta. Crédito e fiado não são dinheiro que entrou.
function foraDaGaveta({ movimentos, recebimentos }) {
  const fora = r => r.forma_code !== 'dinheiro' && !ehFormaCarteira(r.forma_code);
  return movimentos.filter(fora).reduce((s, m) => s + m.valor_centavos, 0) + recebimentos.filter(fora).reduce((s, r) => s + Number(r.amount_cents), 0);
}

module.exports = { periodoAberto, maiorOrdem, vigente, movimentosDaGaveta, foraDaGaveta };
