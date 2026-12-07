// M24 apresenta a comparação oficial M13. Valores e atribuição vêm do contrato recebido.
const moeda = centavos => new Intl.NumberFormat('pt-BR', {
  style: 'currency', currency: 'BRL', maximumFractionDigits: 2
}).format(Math.abs(centavos) / 100);

const MOTIVOS = {
  preco: {
    alta: 'maior receita de serviços por hora atendida',
    queda: 'menor receita de serviços por hora atendida',
    rotulo: 'Ver serviços', destino: 'desempenho'
  },
  ocupacao: {
    alta: 'mais horários preenchidos',
    queda: 'menos horários preenchidos',
    rotulo: 'Ver agenda', destino: 'agenda'
  },
  comissao: {
    alta: 'maior parte dos serviços para o salão',
    queda: 'menor parte dos serviços para o salão',
    rotulo: 'Ver composição do rendimento', destino: 'desempenho'
  }
};

function decisionCardM24(metricas) {
  const comparativo = metricas.comparativo;
  const detalhamento = {
    periodo: metricas.periodo,
    rendimento_hora_cents: metricas.rendimento_hora_cents,
    delta_total_cents: comparativo?.delta_total_cents ?? null,
    delta_preco_cents: comparativo?.delta_preco_cents ?? null,
    delta_ocupacao_cents: comparativo?.delta_ocupacao_cents ?? null,
    delta_comissao_cents: comparativo?.delta_comissao_cents ?? null
  };
  const valoresComparativos = comparativo && [
    comparativo.delta_total_cents, comparativo.delta_preco_cents,
    comparativo.delta_ocupacao_cents, comparativo.delta_comissao_cents
  ];
  if (metricas.status_base !== 'disponivel' || metricas.status_comparativo !== 'disponivel'
      || !Number.isSafeInteger(metricas.rendimento_hora_cents)
      || !valoresComparativos || !valoresComparativos.every(Number.isSafeInteger)) {
    return {
      estado: 'dados_insuficientes', titulo: 'Dados insuficientes',
      explicacao: 'A comparação precisa de horas disponíveis na escala e dados dos dois períodos.',
      cta: null, detalhamento, auto_executavel: false
    };
  }
  const delta = comparativo.delta_total_cents;
  if (delta === 0) {
    return {
      estado: 'estavel', titulo: 'Rendimento por hora estável',
      explicacao: 'O rendimento por hora manteve o mesmo valor do período anterior.',
      cta: null, detalhamento, auto_executavel: false
    };
  }
  const estado = delta > 0 ? 'alta' : 'queda';
  const motivo = MOTIVOS[comparativo.principal_motivo];
  const contribuicao = {
    preco: comparativo.delta_preco_cents,
    ocupacao: comparativo.delta_ocupacao_cents,
    comissao: comparativo.delta_comissao_cents
  }[comparativo.principal_motivo];
  const sentidoMotivo = contribuicao > 0 ? 'alta' : 'queda';
  return {
    estado,
    titulo: 'Rendimento por hora ' + (delta > 0 ? 'subiu ' : 'caiu ') + moeda(delta),
    explicacao: motivo ? 'Principal motivo foi ' + motivo[sentidoMotivo] + '.' : 'Variação em relação ao período anterior.',
    cta: motivo ? { rotulo: motivo.rotulo, destino: motivo.destino, tipo: 'navegar' } : null,
    detalhamento, auto_executavel: false
  };
}

module.exports = { decisionCardM24 };
