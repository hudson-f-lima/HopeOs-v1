// Fonte única das métricas de um período [de, ate] (D-071). O Cockpit e o Desempenho do salão
// usam estas funções; nenhuma tela recalcula faturamento, ticket ou ocupação por conta própria.
// Regras:
//   - dinheiro em centavos inteiros; venda pela data da comanda, estorno pela data do estorno (D-013);
//   - só comandas fechadas contam;
//   - sem base para uma razão, o campo é null (D-065), nunca 0 inventado.
const { ocupacaoDoPeriodo, ocupacaoPorProfissionalDia, somarOcupacao } = require('./ocupacaoRealizada');
const { isClosedCommand } = require('./retention');
const { comandasEstornadasTotal } = require('../EstornoEngine');

const dia = v => (v ? String(v).slice(0, 10) : '');
const soma = (lista, campo) => lista.reduce((s, x) => s + (Number(x[campo]) || 0), 0);
const dentro = (de, ate) => x => dia(x.data) >= de && dia(x.data) <= ate;

// Parte do salão (D-101): o estorno sai pela base dos ITENS estornados ("valor − comissão" de cada item),
// a mesma da cota-parte do contador (cotaParte.js) e do resumo do Painel (FinanceReadModel). O cabeçalho do
// estorno grava também a taxa da gorjeta devolvida (EstornoEngine: itens + bruta − líquida): essa parcela
// NÃO entra aqui; a ponte do Desempenho a mostra como linha explicada (R-08). Do lado da venda, o cabeçalho
// da comanda é a soma dos itens por construção (FinanceEngine), então qualquer dos dois dá o mesmo número.
function parteSalaoEstornadaDosItens(estornoItens, idsEstornos) {
  return soma((estornoItens || []).filter(i => idsEstornos.has(i.estorno_id)), 'receita_empresa_centavos');
}

// Visão de caixa do período: vendas do período menos estornos feitos no período (de qualquer venda).
// receitaEmpresa (parte do salão) tira o estorno pelos itens estornados (D-101); sem `estornoItens` na
// entrada, é null (D-065), nunca a conta antiga do cabeçalho.
function financeiroDoIntervalo({ comandos, estornos, estornoItens }, de, ate) {
  const cs = (comandos || []).filter(isClosedCommand).filter(dentro(de, ate));
  const es = (estornos || []).filter(dentro(de, ate));
  const receita = soma(cs, 'itens_liquidos_centavos') - soma(es, 'itens_centavos');
  const receitaEmpresa = Array.isArray(estornoItens)
    ? soma(cs, 'receita_empresa_centavos') - parteSalaoEstornadaDosItens(estornoItens, new Set(es.map(e => e.id)))
    : null;
  // Recebido é dinheiro: crédito do cliente e fiado (D-146) são venda, não entrada. `carteira_centavos` vem de
  // repositories/carteiraDasComandas; quem usa `recebido` ou `taxas/recebido` precisa carregá-lo.
  const recebido = soma(cs, 'total_recebido_centavos') - soma(cs, 'carteira_centavos') - soma(es, 'reembolso_centavos') + soma(es, 'carteira_centavos');
  const taxas = soma(cs, 'taxa_total_centavos');
  return { receita, receitaEmpresa, recebido, taxas, comandas: cs.length };
}

// Cascata financeira do período (D-070, D-101; fonte única desde a D-105): do faturamento à parte do salão.
//   parte do salão = faturamento − comissões − taxas dos itens (salão) − custo dos produtos − diferença.
// A parte do salão já é líquida de comissão, taxa e custo: quem usa esta cascata não deduz de novo (E05).
// A taxa da gorjeta devolvida é linha explicada, fora da parte do salão (R-08); a das gorjetas vendidas é
// paga pelo profissional. Com o ledger íntegro a diferença é zero; o que sobrar é "conferir", nunca custo.
function cascataFinanceira({ comandos, estornos, estornoItens }, de, ate) {
  const vendas = (comandos || []).filter(isClosedCommand).filter(dentro(de, ate));
  const devolucoes = (estornos || []).filter(dentro(de, ate));
  const { receita: faturamentoCentavos, receitaEmpresa: parteSalaoCentavos } = financeiroDoIntervalo({ comandos: vendas, estornos: devolucoes, estornoItens: estornoItens || [] }, de, ate);
  const comissoesCentavos = soma(vendas, 'total_comissao_centavos') - soma(devolucoes, 'comissao_centavos');
  const taxasItensCentavos = soma(vendas, 'taxa_servico_centavos');
  const custoProdutosVendidosCentavos = soma(vendas, 'total_custo_produtos_centavos');
  const diferencaConciliacaoCentavos = faturamentoCentavos - parteSalaoCentavos - comissoesCentavos - taxasItensCentavos - custoProdutosVendidosCentavos;
  const taxaGorjetaEstornadaCentavos = devolucoes.reduce((s, e) =>
    s + (Number(e.gorjeta_bruta_centavos) || 0) - (Number(e.gorjeta_liquida_centavos) || 0), 0);
  return {
    faturamentoCentavos, parteSalaoCentavos, comissoesCentavos, taxasItensCentavos, custoProdutosVendidosCentavos, diferencaConciliacaoCentavos,
    taxaGorjetaEstornadaCentavos, outraDiferencaCentavos: diferencaConciliacaoCentavos,
    taxaGorjetasVendasCentavos: soma(vendas, 'taxa_gorjeta_centavos'), recebidoCentavos: financeiroDoIntervalo({ comandos: vendas, estornos: devolucoes }, de, ate).recebido
  };
}

// Ticket da coorte: só as vendas do período e os estornos DELAS. Estorno de venda de um período
// anterior não mexe no ticket deste; aparece à parte (estornosVendasAnterioresCentavos).
function ticketDoPeriodo({ comandos, estornos }, de, ate) {
  const vendas = (comandos || []).filter(isClosedCommand).filter(dentro(de, ate));
  const ids = new Set(vendas.map(c => c.id));
  const doPeriodo = (estornos || []).filter(dentro(de, ate));
  const daCoorte = doPeriodo.filter(e => ids.has(e.comando_id));
  const totais = comandasEstornadasTotal(daCoorte);
  const validas = vendas.filter(c => !totais.has(c.id));
  const idsValidas = new Set(validas.map(c => c.id));
  const liquido = soma(validas, 'itens_liquidos_centavos') - soma(daCoorte.filter(e => idsValidas.has(e.comando_id)), 'itens_centavos');
  return {
    comandas: validas.length,
    valorCentavos: liquido,
    ticketMedioCentavos: validas.length ? Math.round(liquido / validas.length) : null,
    estornosVendasAnterioresCentavos: soma(doPeriodo.filter(e => !ids.has(e.comando_id)), 'itens_centavos')
  };
}

// Meta do salão (D-101): uma definição só, usada por /gamificacao/meta-salao, /cockpit e /cockpit/ritmo.
//   meta      = soma das metas `faturamento` + `produtos` de TODOS os profissionais no mês (inativo incluído);
//   realizado = receita do mês até `ate` (serviços + produtos), pela mesma conta do Cockpit (financeiroDoIntervalo);
//   percentual com uma casa (como o Cockpit); sem bater a meta, no máximo 99,9 (99,95% não vira 100%); sem meta, null.
// As metas individuais não mudam: `faturamento` mede serviços e `produtos` mede produtos (N-02).
const TIPOS_META_SALAO = ['faturamento', 'produtos'];
const ultimoDiaDoMes = mes => `${mes}-${String(new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).getUTCDate()).padStart(2, '0')}`;
function metaDoSalao({ metas, comandos, estornos }, mes, ate) {
  const fim = ate && ate < ultimoDiaDoMes(mes) ? ate : ultimoDiaDoMes(mes);
  const doMes = (metas || []).filter(m => m.mes === mes && TIPOS_META_SALAO.includes(m.tipo) && Number(m.valor_alvo) > 0);
  const metaCentavos = soma(doMes, 'valor_alvo');
  const realizadoCentavos = financeiroDoIntervalo({ comandos, estornos }, `${mes}-01`, fim).receita;
  const temMetas = metaCentavos > 0;
  const pct1 = temMetas ? Math.round((realizadoCentavos / metaCentavos) * 1000) / 10 : null;
  return {
    mes, temMetas, metaCentavos, realizadoCentavos,
    percentual: temMetas ? (realizadoCentavos >= metaCentavos ? pct1 : Math.min(99.9, pct1)) : null,
    reconhecida: temMetas && realizadoCentavos >= metaCentavos,
    profissionaisComMeta: new Set(doMes.map(m => m.profissional_id)).size
  };
}


// M13 usa a parte do salão gravada no ledger, a mesma base da cota-parte.
function baseRendimento(entrada, inicio, fim) {
  const { itensNegativos } = require('../EstornoEngine');
  const vendas = (entrada.comandos || []).filter(isClosedCommand).filter(dentro(inicio, fim));
  const ids = new Set(vendas.map(c => c.id));
  const itens = (entrada.comandoItens || []).filter(i => ids.has(i.comando_id))
    .concat(itensNegativos({ ...entrada, filtro: dentro(inicio, fim) }))
    .filter(i => i.tipo === 'servico');
  const bruto = soma(itens, 'valor_liquido_centavos');
  const liquido = soma(itens, 'receita_empresa_centavos');
  const ocupacao = ocupacaoDoPeriodo(entrada, inicio, fim);
  const disponiveis = ocupacao.minutosDisponiveis;
  const atendidos = ocupacao.minutosRealizados;
  return {
    rendimento: disponiveis > 0 ? Math.round(liquido * 60 / disponiveis) : null,
    fatores: disponiveis > 0 && atendidos > 0 && bruto > 0
      ? [bruto * 60 / atendidos, atendidos / disponiveis, liquido / bruto] : null,
    ocupacao, financeiro: financeiroDoIntervalo(entrada, inicio, fim),
    ticket: ticketDoPeriodo(entrada, inicio, fim)
  };
}

function ponteShapley(atual, anterior) {
  if (!atual.fatores || !anterior.fatores) return null;
  const a = atual.fatores;
  const b = anterior.fatores;
  const parcelas = a.map((valor, i) => {
    const [j, k] = [0, 1, 2].filter(indice => indice !== i);
    return (valor - b[i]) * (b[j] * b[k] / 3 + (a[j] * b[k] + b[j] * a[k]) / 6 + a[j] * a[k] / 3);
  });
  const maior = parcelas.reduce((indice, valor, i) => Math.abs(valor) > Math.abs(parcelas[indice]) ? i : indice, 0);
  const deltas = parcelas.map(Math.round);
  const total = atual.rendimento - anterior.rendimento;
  deltas[maior] += total - deltas.reduce((s, v) => s + v, 0);
  return {
    rendimento_anterior_cents: anterior.rendimento, delta_total_cents: total,
    delta_preco_cents: deltas[0], delta_ocupacao_cents: deltas[1], delta_comissao_cents: deltas[2],
    principal_motivo: total === 0 ? 'estavel' : ['preco', 'ocupacao', 'comissao'][maior],
    status_comparativo: 'disponivel'
  };
}

function metricasDoPeriodo(entrada, inicio, fim, timezone) {
  const { addDays, daysBetween } = require('./retention');
  const atual = baseRendimento(entrada, inicio, fim);
  const anteriorFim = addDays(inicio, -1);
  const anteriorInicio = addDays(inicio, -(daysBetween(inicio, fim) + 1));
  const anterior = baseRendimento(entrada, anteriorInicio, anteriorFim);
  const comparativo = ponteShapley(atual, anterior);
  return {
    periodo: { inicio, fim, label: inicio + ' – ' + fim, escopo: 'empresa', timezone },
    ocupacao_pct: atual.ocupacao.ocupacaoRealizadaPct,
    faturamento_liquido_cents: atual.financeiro.receita,
    ticket_medio_limpo_cents: atual.ticket.ticketMedioCentavos,
    estornos_retroativos_cents: atual.ticket.estornosVendasAnterioresCentavos,
    rendimento_hora_cents: atual.rendimento,
    status_base: atual.rendimento === null ? 'sem_base' : 'disponivel',
    comparativo, status_comparativo: comparativo ? 'disponivel' : 'dados_insuficientes'
  };
}

module.exports = { metricasDoPeriodo, ponteShapley, financeiroDoIntervalo, cascataFinanceira, parteSalaoEstornadaDosItens, metaDoSalao, TIPOS_META_SALAO, ticketDoPeriodo, ocupacaoDoPeriodo, ocupacaoPorProfissionalDia, somarOcupacao };
