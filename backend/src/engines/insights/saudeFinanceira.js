// Saúde financeira do período (P2, D-105). Função pura: do faturamento à contribuição antes de despesas,
// com o que ainda não tem fonte marcado como indisponível e o motivo. Nada é gravado.
//
// Regras (P0, financeiro §7 item 5, e decisões 3 e 6 do dono):
//   - parte do salão = cascataFinanceira (fonte única, a mesma do Desempenho): já líquida de comissão,
//     taxa dos itens e custo dos produtos. NADA é deduzido de novo (E05);
//   - assinatura com taxa e comissão próprias, pela cobrança PAGA no período (a mesma base de "Assinaturas
//     recebidas" do Dinheiro, D-102): bruto − taxa da forma − comissão = margem. Ciclo ainda aberto: a
//     comissão pode mudar com novos usos, e a linha vem marcada como provisória. Rateio sem atendimento no
//     ciclo: o valor fica com o salão (naoDistribuido);
//   - contribuição antes de despesas = parte do salão + margem da assinatura;
//   - despesas, tributos e resultado: indisponíveis (sem cadastro de despesas; tributos dependem de regra
//     fiscal e do contador, decisão 6). O dinheiro recebido aparece à parte e nunca como lucro;
//   - taxas separadas por quem paga: salão (itens das comandas e cobranças de assinatura) e profissional
//     (taxa das gorjetas). A taxa da gorjeta devolvida em estorno é perda do salão, mostrada à parte (R-08).
const { cascataFinanceira } = require('./metricasPeriodo');
const { unidadesDeComissao } = require('../AssinaturaComissaoEngine');

const MOTIVO_DESPESAS = 'O sistema ainda não tem cadastro de despesas (aluguel, contas, insumos).';
const MOTIVO_TRIBUTOS = 'Tributos dependem do regime fiscal e do contador (Salão-Parceiro); não são calculados aqui.';
const MOTIVO_RESULTADO = 'Sem despesas e tributos, não há como calcular o resultado (lucro). A contribuição não é lucro.';

const pct1 = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);

function assinaturaDoPeriodo(assinatura, de, ate) {
  const unidades = unidadesDeComissao({ ...(assinatura || {}), comandoItens: (assinatura && assinatura.comandoItens) || [] })
    .filter(u => u.pagoEm && u.pagoEm >= de && u.pagoEm <= ate);
  const hoje = (assinatura && assinatura.hoje) || ate;
  const s = { cobrancas: unidades.length, brutoCentavos: 0, taxaCentavos: 0, liquidoCentavos: 0, comissaoCentavos: 0, naoDistribuidoCentavos: 0, margemCentavos: 0, ciclosAbertos: 0, regraProvisoria: false };
  for (const u of unidades) {
    s.brutoCentavos += u.brutoCentavos; s.taxaCentavos += u.taxaCentavos; s.liquidoCentavos += u.liquidoCentavos;
    s.comissaoCentavos += u.comissaoCentavos; s.naoDistribuidoCentavos += u.naoDistribuidoCentavos || 0; s.margemCentavos += u.margemCentavos;
    if (u.cicloFim >= hoje) s.ciclosAbertos += 1;
    if (u.regraProvisoria) s.regraProvisoria = true;
  }
  return { ...s, provisorio: s.ciclosAbertos > 0 };
}

function computeSaudeFinanceira({ de, ate, comandos, estornos, estornoItens, assinatura }) {
  const c = cascataFinanceira({ comandos, estornos, estornoItens }, de, ate);
  const a = assinaturaDoPeriodo(assinatura, de, ate);
  const contribuicao = c.parteSalaoCentavos + a.margemCentavos;
  const receitaTotal = c.faturamentoCentavos + a.brutoCentavos;
  const linha = (chave, rotulo, centavos, extra = {}) => ({ chave, rotulo, centavos, ...extra });

  const cascata = [
    linha('faturamento', 'Faturamento das comandas', c.faturamentoCentavos, { tipo: 'valor' }),
    linha('comissoes', 'Comissões', -c.comissoesCentavos, { tipo: 'deducao' }),
    linha('taxas_salao', 'Taxas das maquininhas pagas pelo salão', -c.taxasItensCentavos, { tipo: 'deducao' }),
    linha('custo_produtos', 'Custo dos produtos vendidos', -c.custoProdutosVendidosCentavos, { tipo: 'deducao', nota: 'Produto devolvido ao estoque continua com o custo deduzido.' }),
    ...(c.diferencaConciliacaoCentavos ? [linha('diferenca', 'Diferença a conferir', -c.diferencaConciliacaoCentavos, { tipo: 'deducao', nota: 'Os lançamentos não fecham com o cabeçalho das comandas. Avise o suporte.' })] : []),
    linha('parte_salao', 'Parte do salão nas comandas', c.parteSalaoCentavos, { tipo: 'subtotal' }),
    linha('assinatura_liquida', 'Assinaturas recebidas (já sem a taxa)', a.liquidoCentavos, { tipo: 'valor', provisorio: a.provisorio }),
    linha('assinatura_comissao', 'Comissão das assinaturas', -a.comissaoCentavos, { tipo: 'deducao', provisorio: a.provisorio,
      nota: a.provisorio ? `${a.ciclosAbertos} ciclo(s) ainda aberto(s): a comissão pode mudar com novos atendimentos.` : null }),
    linha('contribuicao', 'Contribuição antes de despesas', contribuicao, { tipo: 'total', provisorio: a.provisorio }),
    linha('despesas', 'Despesas', null, { tipo: 'indisponivel', motivo: MOTIVO_DESPESAS }),
    linha('tributos', 'Tributos', null, { tipo: 'indisponivel', motivo: MOTIVO_TRIBUTOS }),
    linha('resultado', 'Resultado (lucro)', null, { tipo: 'indisponivel', motivo: MOTIVO_RESULTADO })
  ];

  return {
    de, ate,
    cascata,
    contribuicaoCentavos: contribuicao,
    margemContribuicaoPct: pct1(contribuicao, receitaTotal),
    receitaTotalCentavos: receitaTotal,
    // Conferência: a cascata fecha linha a linha (faturamento − deduções = parte do salão).
    fechaCentavos: c.faturamentoCentavos - c.comissoesCentavos - c.taxasItensCentavos - c.custoProdutosVendidosCentavos - c.diferencaConciliacaoCentavos - c.parteSalaoCentavos,
    taxasPorPagador: {
      salao: { itensCentavos: c.taxasItensCentavos, assinaturasCentavos: a.taxaCentavos, totalCentavos: c.taxasItensCentavos + a.taxaCentavos },
      profissional: { gorjetasCentavos: c.taxaGorjetasVendasCentavos, nota: 'A taxa da gorjeta sai da gorjeta do profissional; não é custo do salão.' },
      gorjetaDevolvidaCentavos: c.taxaGorjetaEstornadaCentavos
    },
    assinatura: a,
    caixa: { recebidoCentavos: c.recebidoCentavos, nota: 'Dinheiro que entrou nas comandas (inclui gorjetas, que são dos profissionais). Não é lucro.' }
  };
}

module.exports = { computeSaudeFinanceira, MOTIVO_DESPESAS, MOTIVO_TRIBUTOS, MOTIVO_RESULTADO };
