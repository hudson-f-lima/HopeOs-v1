// P0 financeira, ponte de reconciliação (Blueprint 6.0 E02/E05/E10). Caracterização: fixa o comportamento
// ATUAL dos motores puros sobre um ledger gravado pelos motores reais (ver p0-financeiro-fixture.js, com as
// contas à mão no cabeçalho). Teste com nome "[INCONSISTENTE]" fixa um comportamento atual ambíguo ou errado,
// explicado no relatório da P0; não é para "consertar" o teste.
//
// Mês 2026-11 (de 01 a 30). Vendas do mês: K1 19.000 + K3 2.000 + K4 5.000 = 26.000.
// Estornos lançados no mês: K2 8.000 (venda de 28/10) + K3 2.000 + K4 5.000 = 15.000.
//   faturamento     = 26.000 − 15.000 = 11.000
//   parte do salão  = (10.006 + 1.000 + 2.425) − (4.800 + 1.800 + 2.575) = 13.431 − 9.175 = 4.256
//     (D-101: pelos ITENS estornados, como a cota-parte do contador; o cabeçalho de EK4 grava 2.590)
//   comissões       = (6.966 + 200 + 2.425) − (3.200 + 200 + 2.425) = 9.591 − 5.825 = 3.766
//   taxas dos itens = 428 + 0 + 150 = 578 (só das vendas; a taxa não volta no estorno)
//   custo produtos  = 1.600 + 800 = 2.400 (só das vendas; K3 voltou ao estoque e o custo continua)
//   diferença       = 11.000 − 4.256 − 3.766 − 578 − 2.400 = 0; a taxa da gorjeta devolvida em K4 (500 − 485 = 15)
//     fica fora da parte do salão e aparece na ponte como linha explicada (D-101, R-08)
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('./p0-financeiro-fixture');
const { financeiroDoIntervalo, ticketDoPeriodo } = require('../src/engines/insights/metricasPeriodo');
const { computeDesempenhoSalao } = require('../src/engines/insights/desempenhoSalao');
const { computeComposicaoReceita } = require('../src/engines/insights/composicaoReceita');
const { computeCotaParte } = require('../src/engines/insights/cotaParte');
const { buildFinanceReadModel } = require('../src/services/FinanceReadModel');
const { computeGanhos } = require('../src/engines/insights/ganhos');
const { computeSaldoComissao } = require('../src/engines/ComissaoPagamentos');
const { projectCashflow, computeAccumulatedCashflow } = require('../src/engines/insights/cashflow');
const { buildFechamentoCaixa } = require('../src/engines/CaixaEngine');
const margin = require('../src/engines/insights/margin');
const { itensNegativos } = require('../src/engines/EstornoEngine');
const { computeCockpit } = require('../src/engines/insights/cockpit');
const { unidadesDeComissao, comissaoDoProfissional } = require('../src/engines/AssinaturaComissaoEngine');

const db = F.cenarioPrincipal();
const PROFS = [{ id: F.P1, nome: 'Ana', ativo: true }, { id: F.P2, nome: 'Bia', ativo: true }];
const desempenho = (inicio, fim, base = db) => computeDesempenhoSalao({
  inicio, fim, comandos: base.comandos, comandoItens: base.comando_itens, estornos: base.comanda_estornos, estornoItens: base.comanda_estorno_itens,
  agendamentos: [], profissionais: PROFS, empresa: {}
});

test('F01 o ledger da fixture é o que o checkout e o estorno reais gravam (contas do cabeçalho)', () => {
  const k1 = db.comandos.find(c => c.id === 'K1');
  assert.deepEqual([k1.itens_liquidos_centavos, k1.total_recebido_centavos, k1.taxa_total_centavos, k1.taxa_servico_centavos, k1.taxa_gorjeta_centavos,
    k1.total_comissao_centavos, k1.receita_empresa_centavos, k1.total_custo_produtos_centavos, k1.total_gorjeta_liquida_centavos],
  [19000, 20000, 450, 428, 22, 6966, 10006, 1600, 978]);
  assert.deepEqual(db.comando_itens.filter(i => i.comando_id === 'K1').map(i => [i.valor_liquido_centavos, i.taxa_item_centavos, i.comissao_centavos, i.receita_empresa_centavos]),
    [[9500, 214, 3800, 5486], [5700, 128, 2786, 2786], [3800, 86, 380, 1734]]);
  assert.deepEqual(db.comando_gorjetas.filter(g => g.comando_id === 'K1').map(g => [g.profissional_id, g.valor_bruto_centavos, g.taxa_centavos, g.valor_liquido_centavos]),
    [[F.P1, 638, 14, 624], [F.P2, 362, 8, 354]]);
  const ek4 = db.comanda_estornos.find(e => e.id === 'EK4');
  assert.deepEqual([ek4.itens_centavos, ek4.comissao_centavos, ek4.receita_empresa_centavos, ek4.gorjeta_bruta_centavos, ek4.gorjeta_liquida_centavos, ek4.reembolso_centavos],
    [5000, 2425, 2590, 500, 485, 5500]);
});

test('F02 faturamento do período (financeiroDoIntervalo): vendas do mês menos estornos do mês, inclusive de venda de outubro', () => {
  const nov = financeiroDoIntervalo({ comandos: db.comandos, estornos: db.comanda_estornos, estornoItens: db.comanda_estorno_itens }, '2026-11-01', '2026-11-30');
  assert.deepEqual(nov, { receita: 11000, receitaEmpresa: 4256, recebido: 12000, taxas: 615, comandas: 3 });
  const out = financeiroDoIntervalo({ comandos: db.comandos, estornos: db.comanda_estornos, estornoItens: db.comanda_estorno_itens }, '2026-10-01', '2026-10-31');
  assert.deepEqual([out.receita, out.receitaEmpresa], [8000, 4800], 'outubro não muda com o estorno de novembro (D-013)');
  // Pagamento misto (pix + crédito): a comanda K1 conta uma vez, não por perna de pagamento.
  assert.equal(nov.comandas, 3);
});

test('F03 estorno de venda anterior: sai do faturamento do mês, mas não do ticket da coorte (aparece à parte)', () => {
  const t = ticketDoPeriodo({ comandos: db.comandos, estornos: db.comanda_estornos }, '2026-11-01', '2026-11-30');
  // K3 e K4 estornadas por inteiro no mês saem da coorte; sobra K1 (19.000).
  assert.deepEqual(t, { comandas: 1, valorCentavos: 19000, ticketMedioCentavos: 19000, estornosVendasAnterioresCentavos: 8000 });
});

test('F04 ponte faturamento → parte do salão (itens, D-101) fecha em zero; a taxa da gorjeta devolvida fica como linha explicada', () => {
  const r = desempenho('2026-11-01', '2026-11-30').resultadoFinanceiro;
  assert.deepEqual(r, { faturamentoCentavos: 11000, parteSalaoCentavos: 4256, comissoesCentavos: 3766, taxasItensCentavos: 578,
    custoProdutosVendidosCentavos: 2400, diferencaConciliacaoCentavos: 0, taxaGorjetaEstornadaCentavos: 15, outraDiferencaCentavos: 0 });
  assert.equal(r.faturamentoCentavos - r.comissoesCentavos - r.taxasItensCentavos - r.custoProdutosVendidosCentavos - r.diferencaConciliacaoCentavos, r.parteSalaoCentavos);
});

test('F05 dedução dupla: a parte do salão JÁ está líquida de comissão, taxa e custo; deduzir de novo dá outro número', () => {
  const r = desempenho('2026-11-01', '2026-11-30').resultadoFinanceiro;
  const deducaoDupla = r.parteSalaoCentavos - r.comissoesCentavos - r.taxasItensCentavos - r.custoProdutosVendidosCentavos;
  assert.equal(deducaoDupla, -2488, '4.256 − 3.766 − 578 − 2.400');
  assert.notEqual(deducaoDupla, r.parteSalaoCentavos);
  // Controle negativo: sem estorno de gorjeta, a diferença some e a ponte fecha exata.
  const semK4 = F.cenarioPrincipal();
  semK4.comanda_estornos = semK4.comanda_estornos.filter(e => e.id !== 'EK4');
  semK4.comanda_estorno_itens = semK4.comanda_estorno_itens.filter(e => e.estorno_id !== 'EK4');
  semK4.comanda_estorno_gorjetas = [];
  const s = desempenho('2026-11-01', '2026-11-30', semK4).resultadoFinanceiro;
  assert.deepEqual([s.diferencaConciliacaoCentavos, s.taxaGorjetaEstornadaCentavos, s.outraDiferencaCentavos], [0, 0, 0]);
});

test('F06 [INCONSISTENTE] duas bases de "taxas": Cockpit soma a taxa total (com a da gorjeta, paga pelo profissional); a composição só a dos itens', () => {
  const nov = financeiroDoIntervalo({ comandos: db.comandos, estornos: db.comanda_estornos }, '2026-11-01', '2026-11-30');
  const r = desempenho('2026-11-01', '2026-11-30').resultadoFinanceiro;
  // 615 = 578 (itens) + 22 (gorjeta de K1) + 15 (gorjeta de K4). A taxa da gorjeta sai da gorjeta líquida do profissional.
  assert.equal(nov.taxas, 615);
  assert.equal(r.taxasItensCentavos, 578);
  assert.equal(nov.taxas - r.taxasItensCentavos, 22 + 15);
  // Os 15 da gorjeta de K4 aparecem na ponte como linha explicada, fora da parte do salão e fora da diferença (D-101).
  assert.equal(r.taxaGorjetaEstornadaCentavos, 15);
});

test('F07 [INCONSISTENTE] produto devolvido ao estoque no estorno: o custo continua deduzido e a parte do salão fica −800', () => {
  const k3 = F.novoBanco();
  F.gravarVenda(k3, { id: 'K3', data: '2026-11-12', itens: [F.produto('PR1', F.P2, 1, 2000, 800, 10)], payments: [{ formaCode: 'pix', valorCentavos: 2000 }] });
  const calc = F.gravarEstorno(k3, { id: 'EK3', comandoId: 'K3', data: '2026-11-13', pedido: { tipo: 'total', devolverEstoque: true } });
  assert.equal(calc.linhas[0].devolveEstoque, true, 'o produto volta ao estoque');
  const r = desempenho('2026-11-12', '2026-11-13', k3).resultadoFinanceiro;
  // Venda: salão 1.000. Estorno: receita 2.000 − 200 = 1.800 (o ledger não credita o custo). Líquido −800 = −custo.
  assert.deepEqual([r.faturamentoCentavos, r.parteSalaoCentavos, r.comissoesCentavos, r.custoProdutosVendidosCentavos, r.diferencaConciliacaoCentavos], [0, -800, 0, 800, 0]);
});

test('F08 composição da receita (sem assinatura) bate com o Cockpit: avulso 7.200 + produtos 3.800 = 11.000, diferença 0', () => {
  const r = computeComposicaoReceita({ mes: F.MES, ...F.colecoes(db), profissionais: PROFS, assinatura: {} });
  assert.deepEqual([r.salao.avulsoCentavos, r.salao.produtosCentavos, r.salao.assinaturaCentavos, r.salao.totalCentavos], [7200, 3800, 0, 11000]);
  assert.deepEqual([r.salao.conciliacaoCockpit.receitaCockpitCentavos, r.salao.conciliacaoCockpit.diferencaCentavos], [11000, 0]);
});

test('F09 parte do salão única (D-101): Painel, Cockpit, resumo e contador dão 4.256; a ponte mostra os 15 da taxa da gorjeta devolvida', () => {
  const c = computeCotaParte({ comandos: db.comandos, comandoItens: db.comando_itens, profissionais: PROFS, mes: F.MES, estornos: db.comanda_estornos, estornoItens: db.comanda_estorno_itens });
  // Itens: 13.431 − (4.800 + 1.800 + 2.575). O item estornado de K4 grava 5.000 − 2.425 = 2.575; o cabeçalho grava 2.590.
  assert.deepEqual([c.valorItensCentavos, c.cotaParteSalaoCentavos, c.cotaParteProfissionaisCentavos], [11000, 4256, 3766]);
  const painel = financeiroDoIntervalo({ comandos: db.comandos, estornos: db.comanda_estornos, estornoItens: db.comanda_estorno_itens }, '2026-11-01', '2026-11-30').receitaEmpresa;
  const r = desempenho('2026-11-01', '2026-11-30').resultadoFinanceiro;
  const ck = computeCockpit({ hoje: '2026-11-30', minutoAtual: 720, comandos: db.comandos, estornos: db.comanda_estornos, comandoItens: db.comando_itens,
    estornoItens: db.comanda_estorno_itens, profissionais: PROFS, empresa: {} });
  assert.deepEqual([painel, r.parteSalaoCentavos, ck.margem.margemCentavos], [4256, 4256, 4256]);
  assert.equal(c.cotaParteSalaoCentavos, painel, 'Painel e contador batem');
  // R-08: os 15 continuam visíveis na ponte, como linha explicada, e a ponte fecha sem eles.
  assert.deepEqual([r.taxaGorjetaEstornadaCentavos, r.diferencaConciliacaoCentavos, r.outraDiferencaCentavos], [15, 0, 0]);
  // Controle negativo: a conta antiga, pelo CABEÇALHO do estorno, dá 4.241 e não bate com o contador.
  const peloCabecalho = db.comandos.filter(k => k.data >= '2026-11-01' && k.data <= '2026-11-30').reduce((s, k) => s + k.receita_empresa_centavos, 0)
    - db.comanda_estornos.filter(e => e.data >= '2026-11-01' && e.data <= '2026-11-30').reduce((s, e) => s + e.receita_empresa_centavos, 0);
  assert.equal(peloCabecalho, 4241);
  assert.equal(c.cotaParteSalaoCentavos - peloCabecalho, r.taxaGorjetaEstornadaCentavos, 'a diferença das bases é exatamente a linha explicada');
  // Sem os itens estornados na entrada, não há parte do salão (null), nunca a conta do cabeçalho.
  assert.equal(financeiroDoIntervalo({ comandos: db.comandos, estornos: db.comanda_estornos }, '2026-11-01', '2026-11-30').receitaEmpresa, null);
  const porProf = Object.fromEntries(c.profissionais.map(p => [p.profissionalId, [p.itens, p.valorCentavos, p.cotaParteCentavos]]));
  assert.deepEqual(porProf, { [F.P1]: [2, 5300, 980], [F.P2]: [3, 5700, 2786] });
});

test('F10 comissão do mês por profissional: cota-parte = ganhos (comissão de serviço + produto − estornos de comissão)', () => {
  const c = computeCotaParte({ comandos: db.comandos, comandoItens: db.comando_itens, profissionais: PROFS, mes: F.MES, estornos: db.comanda_estornos, estornoItens: db.comanda_estorno_itens });
  for (const [id, total, gorjeta, estG] of [[F.P1, 1604, 624, 0], [F.P2, 3140, 839, 485]]) {
    const g = computeGanhos({ ...F.colecoes(db), profissionalId: id, mes: F.MES });
    assert.equal(g.totalCentavos, total, id);
    assert.equal(g.gorjetaLiquidaCentavos, gorjeta, id);
    assert.equal(g.estornos.gorjetaCentavos, estG, id);
    const comissaoLiquida = g.comissaoServicosCentavos + g.comissaoProdutosCentavos - g.estornos.comissaoCentavos;
    assert.equal(comissaoLiquida, c.profissionais.find(p => p.profissionalId === id).cotaParteCentavos, id);
  }
});

test('F11 FinanceReadModel não tem recorte de período: soma outubro e novembro; repasses = saldo histórico quando não há assinatura', () => {
  const fm = buildFinanceReadModel(F.snapshot(db));
  assert.deepEqual([fm.totals.itensLiquidosCentavos, fm.totals.receitaEmpresaCentavos, fm.totals.totalComissaoCentavos, fm.totals.gorjetaLiquidaCentavos,
    fm.totals.totalRecebidoCentavos, fm.totals.taxaTotalCentavos, fm.totals.comandos, fm.totals.comandasValidas],
  [19000, 9056, 6966, 978, 20000, 615, 4, 1]); // 9.056: parte do salão com o estorno pelos itens (D-101; antes 9.041 pelo cabeçalho)
  const rep = Object.fromEntries(fm.repassesPorProfissional.map(r => [r.profissionalId, [r.comissaoCentavos, r.gorjetaLiquidaCentavos]]));
  assert.deepEqual(rep, { [F.P1]: [4180, 624], [F.P2]: [2786, 354] });
  for (const id of [F.P1, F.P2]) {
    const s = computeSaldoComissao({ ...F.colecoes(db), profissionalId: id });
    assert.equal(s.ganhoCentavos, rep[id][0] + rep[id][1], id);
  }
});

test('F12 [INCONSISTENTE] margem por produto: venda bruta (antes do desconto) − custo ≠ lucro bruto; após estorno total sobra o desconto', () => {
  const itens = db.comando_itens.filter(i => i.comando_id === 'K1');
  const [pr] = margin.aggregateMarginByProduto(itens);
  // PR1 em K1: bruto 4.000, desconto 200, líquido 3.800, custo 1.600, lucro 2.200.
  assert.deepEqual([pr.vendaCentavos, pr.custoCentavos, pr.lucroBrutoCentavos, pr.markupPct], [4000, 1600, 2200, 150]);
  assert.notEqual(pr.vendaCentavos - pr.custoCentavos, pr.lucroBrutoCentavos);
  // Estorno total (linha negativa usa o LÍQUIDO): venda 4.000 − 3.800 = 200 ≠ 0.
  const k1 = F.novoBanco();
  F.gravarVenda(k1, { id: 'K1', data: '2026-11-10', descontoCentavos: 1000, gorjetaCentavos: 0,
    itens: [F.servico('S1', F.P1, 10000, { pct: 40 }), F.servico('S2', F.P2, 6000, { pct: 50, modelo: 'dividido' }), F.produto('PR1', F.P1, 2, 2000, 800, 10)],
    payments: [{ formaCode: 'pix', valorCentavos: 19000 }] });
  F.gravarEstorno(k1, { id: 'EK1', comandoId: 'K1', data: '2026-11-11', pedido: { tipo: 'total' } });
  const neg = itensNegativos({ estornos: k1.comanda_estornos, estornoItens: k1.comanda_estorno_itens, comandoItens: k1.comando_itens });
  const [depois] = margin.aggregateMarginByProduto(k1.comando_itens.concat(neg));
  assert.deepEqual([depois.vendaCentavos, depois.custoCentavos, depois.lucroBrutoCentavos], [200, 0, 0]);
});

test('F13 [INCONSISTENTE] margem sem base devolve 0% (zero inventado), não indisponível', () => {
  const [s] = margin.aggregateMarginByServico([{ tipo: 'servico', servico_id: 'S9', valor_liquido_centavos: 0, comissao_centavos: 0, receita_empresa_centavos: 0 }], []);
  assert.equal(s.margemPct, 0);
  const [p] = margin.aggregateMarginByProduto([{ tipo: 'produto', produto_id: 'P9', valor_liquido_centavos: 500, total_venda_centavos: 500, total_custo_centavos: 0 }]);
  assert.equal(p.markupPct, 0, 'sem custo registrado, markup 0 em vez de indisponível');
  // Controle negativo: com base, a margem é a razão.
  const [ok] = margin.aggregateMarginByServico([{ tipo: 'servico', servico_id: 'S9', valor_liquido_centavos: 1000, receita_empresa_centavos: 250 }], []);
  assert.equal(ok.margemPct, 25);
});

test('F14 recebíveis (cashflow): crédito em D+30; reembolso de cartão vira recebível negativo; taxa original não volta', () => {
  const dataComanda = new Map(db.comandos.map(c => [c.id, c.data]));
  const dataEstorno = new Map(db.comanda_estornos.map(e => [e.id, e.data]));
  const pags = db.comando_pagamentos.map(p => ({ ...p, data: dataComanda.get(p.comando_id) }))
    .concat(db.comanda_estorno_pagamentos.map(r => ({ forma_code: r.forma_code, valor_centavos: -r.valor_centavos, taxa_total_centavos: 0, data: dataEstorno.get(r.estorno_id) })));
  const curva = projectCashflow(pags, F.FORMAS, '2026-11-15', 30);
  const dia = d => curva.find(x => x.data === d);
  // K1 crédito 15.000 em 10/11 → 10/12, líquido 14.550. K4 crédito 5.500 em 14/11 → 14/12, líquido 5.335. Reembolso de K4 em 15/11 → 15/12, −5.500.
  assert.deepEqual([dia('2026-12-10').liquidoCentavos, dia('2026-12-14').liquidoCentavos, dia('2026-12-15').liquidoCentavos], [14550, 5335, -5500]);
  assert.equal(computeAccumulatedCashflow(curva, 30), 14385);
  assert.equal(computeAccumulatedCashflow(curva, 7), 0, 'pix e dinheiro já liquidaram antes da data-base: não são recebíveis');
});

test('F15 caixa do dia: pagamento misto em duas formas; reembolso em dinheiro de venda de outubro sai da gaveta no dia do estorno', () => {
  const c10 = buildFechamentoCaixa({ data: '2026-11-10', comandos: db.comandos, pagamentos: db.comando_pagamentos, movimentos: db.caixa_movimentos, formasPagamento: F.FORMAS });
  assert.deepEqual(c10.porForma.map(f => [f.formaCode, f.valorCentavos, f.taxaCentavos]), [['credito', 15000, 450], ['pix', 5000, 0]]);
  assert.deepEqual([c10.quantidadeComandas, c10.totalBrutoCentavos, c10.gorjetas.brutaCentavos, c10.gorjetas.liquidaCentavos, c10.ledger.consistente], [1, 20000, 1000, 978, true]);
  const c05 = buildFechamentoCaixa({ data: '2026-11-05', comandos: db.comandos, pagamentos: db.comando_pagamentos, movimentos: db.caixa_movimentos, formasPagamento: F.FORMAS });
  assert.deepEqual([c05.quantidadeComandas, c05.estornos.valorCentavos, c05.saldoDoDiaCentavos, c05.dinheiro.esperadoCentavos], [0, -8000, -8000, -8000]);
});

// ---------- Assinatura (D-044/D-045, D-091) ----------
// Plano mensal PM 10.000 (rateio 40%) e anual PA 120.000 (rateio 40%).
// A1 (PM) início 01/11, ciclo 01/11 pago em 03/11 no crédito 3% → taxa 300, líquido 9.700, SEM USO.
// A2 (PA) início 20/11, ciclo 20/11/2026–19/11/2027 pago em 20/11 no pix → líquido 120.000; uso de P1 em 21/11.
// MRR (fotografia de 29/11): 10.000 + 120.000 ÷ 12 = 20.000. Composição de novembro: assinatura 9.700 + 120.000 = 129.700.
const PLANOS = [
  { id: 'PM', nome: 'Mensal', preco_centavos: 10000, periodicidade: 'mensal', comissao_regra: 'rateio', comissao_percentual: 40, tolerancia_dias: 7, tipo_vencimento: 'base_contratacao', disponivel_venda: true },
  { id: 'PA', nome: 'Anual', preco_centavos: 120000, periodicidade: 'anual', comissao_regra: 'rateio', comissao_percentual: 40, tolerancia_dias: 7, tipo_vencimento: 'base_contratacao', disponivel_venda: true }
];
const ASSINATURAS = [
  { id: 'A1', plano_id: 'PM', cliente_id: 'CL1', inicio: '2026-11-01', status: 'ativa' },
  { id: 'A2', plano_id: 'PA', cliente_id: 'CL2', inicio: '2026-11-20', status: 'ativa' }
];
const COBRANCAS = [
  { id: 'b1', assinatura_id: 'A1', ciclo_inicio: '2026-11-01', estado: 'paga', pago_em: '2026-11-03', valor_centavos: 10000, forma: 'credito' },
  { id: 'b2', assinatura_id: 'A2', ciclo_inicio: '2026-11-20', estado: 'paga', pago_em: '2026-11-20', valor_centavos: 120000, forma: 'pix' }
];
const USO_P1 = { id: 'u1', assinatura_id: 'A2', ciclo_inicio: '2026-11-20', tipo: 'coberto', profissional_id: F.P1, data: '2026-11-21', valor_tabela_centavos: 10000 };
const ass = (extra = {}) => ({ planos: PLANOS, assinaturas: ASSINATURAS, cobrancas: COBRANCAS, usos: [USO_P1], usosEstornos: [], formasPagamento: F.FORMAS, hoje: F.HOJE, ...extra });
const composicao = (assinatura, mes = F.MES) => computeComposicaoReceita({ mes, ...F.colecoes(db), profissionais: PROFS, assinatura });
const linha = (r, id) => r.profissionais.find(p => p.profissionalId === id);

test('F16 assinatura entra na composição pela cobrança paga (regime de caixa), líquida de taxa; total = Cockpit + assinatura', () => {
  const s = composicao(ass()).salao;
  assert.deepEqual([s.assinaturaCentavos, s.assinaturaBrutaCentavos, s.assinaturaTaxaCentavos, s.cobrancasPagas], [129700, 130000, 300, 2]);
  assert.equal(s.totalCentavos, 140700);
  assert.equal(s.totalCentavos, s.conciliacaoCockpit.receitaCockpitCentavos + s.assinaturaCentavos + s.conciliacaoCockpit.diferencaCentavos);
  // Dezembro: nenhuma cobrança paga → 0, embora o plano anual siga vigente.
  assert.equal(composicao(ass(), '2026-12').salao.assinaturaCentavos, 0);
});

test('F17 assinatura paga sem uso: fica no salão (não atribuída); comissão de rateio não distribuída; prevista até liberar', () => {
  const com = composicao(ass()).salao.naoAtribuidoCentavos;
  const sem = composicao(ass({ cobrancas: COBRANCAS.filter(c => c.id !== 'b1') })).salao.naoAtribuidoCentavos;
  assert.equal(com - sem, 9700, 'o líquido inteiro do ciclo sem uso vai para "não atribuído"');
  const a1 = unidadesDeComissao(ass()).find(u => u.assinaturaId === 'A1');
  // Pool 40% × 9.700 = 3.880, sem profissional: não distribuído. Libera em max(fim+1 = 01/12, pago + 30 = 03/12) = 03/12.
  assert.deepEqual([a1.estado, a1.liberaEm, a1.poolCentavos, a1.naoDistribuidoCentavos, a1.comissaoCentavos, a1.margemCentavos], ['prevista', '2026-12-03', 3880, 3880, 0, 9700]);
});

test('F18 [INCONSISTENTE] MRR × receita: pctDaReceita divide MRR nominal (assinaturas) pelo faturamento de comandas (base sem assinatura) e passa de 100%', () => {
  const ck = computeCockpit({ hoje: F.HOJE, minutoAtual: 720, comandos: db.comandos, estornos: db.comanda_estornos, comandoItens: db.comando_itens,
    estornoItens: db.comanda_estorno_itens, profissionais: PROFS, planos: PLANOS, assinaturas: ASSINATURAS, cobrancas: COBRANCAS, empresa: {} });
  assert.equal(ck.recorrencia.mrrCentavos, 20000);
  assert.equal(ck.faturamento.realizadoCentavos, 11000);
  assert.equal(ck.recorrencia.pctDaReceita, 181.8);
  // A mesma assinatura vale 20.000 no MRR, 129.700 na composição de novembro e 0 na parte do salão (não há receita de comanda).
  assert.equal(composicao(ass()).salao.assinaturaCentavos, 129700);
  assert.equal(ck.margem.margemCentavos, 4256, 'margem do Cockpit = parte do salão pelos itens (D-101)');
});

test('F19 [INCONSISTENTE] divisão provisória: um uso de dezembro no ciclo anual muda a atribuição de novembro, sem marca de provisório', () => {
  const antes = composicao(ass());
  assert.equal(linha(antes, F.P1).assinaturaAtribuidaCentavos, 120000);
  const usoDezembroP2 = { id: 'u2', assinatura_id: 'A2', ciclo_inicio: '2026-11-20', tipo: 'coberto', profissional_id: F.P2, data: '2026-12-05', valor_tabela_centavos: 6000 };
  const depois = composicao(ass({ usos: [USO_P1, usoDezembroP2] }));
  assert.deepEqual([linha(depois, F.P1).assinaturaAtribuidaCentavos, linha(depois, F.P2).assinaturaAtribuidaCentavos], [60000, 60000]);
  assert.equal(depois.salao.totalCentavos, antes.salao.totalCentavos, 'o total do salão não muda; só a divisão');
  // D-098 acrescentou regraProvisoria (regra/taxa não gravada na cobrança); isso não fala da divisão.
  assert.ok(!/provis/i.test(JSON.stringify(depois).replace(/(cobrancasR|r)egraProvisoria/g, '')), 'nada na resposta diz que a divisão é provisória');
});

test('F20 comissão de assinatura só entra no ganho liberada; plano anual libera um ano depois; repasses do Painel não a incluem', () => {
  const c = comissaoDoProfissional({ ...ass(), comandoItens: [], profissionalId: F.P1 });
  // Pool 40% × 120.000 = 48.000, todo de P1 (único uso). Liberação 20/11/2027.
  assert.deepEqual(c, { liberadaCentavos: 0, previstaCentavos: 48000, atendimentosAguardandoPagamento: 0 });
  // Com o relógio depois da liberação, o saldo a pagar ganha 48.000; o FinanceReadModel (repasses do Painel) não muda.
  const futuro = ass({ hoje: '2027-11-20' });
  const saldo = computeSaldoComissao({ ...F.colecoes(db), assinatura: futuro, profissionalId: F.P1 });
  const rep = buildFinanceReadModel(F.snapshot(db)).repassesPorProfissional.find(r => r.profissionalId === F.P1);
  assert.equal(saldo.ganhoCentavos, 4804 + 48000);
  assert.equal(rep.comissaoCentavos + rep.gorjetaLiquidaCentavos, 4804, 'repasses do Painel ignoram a comissão de assinatura');
});

// D-098 (migration 029): a cobrança paga grava a regra do plano e a taxa da forma do momento do
// pagamento (no banco, pelo gatilho trg_assinatura_cobranca_regra). gravar() monta essa linha.
const gravar = (c, planos = PLANOS, formas = F.FORMAS) => {
  const p = planos.find(x => x.id === ASSINATURAS.find(a => a.id === c.assinatura_id).plano_id);
  const f = formas.find(x => x.code === c.forma);
  return { ...c, comissao_regra: p.comissao_regra, comissao_percentual: p.comissao_percentual ?? null, comissao_fixa_centavos: p.comissao_fixa_centavos ?? null,
    taxa_pct: f ? f.taxa_pct : null, taxa_fixa_centavos: f ? f.taxa_fixa_centavos : null, regra_origem: 'pagamento', regra_gravada_em: `${c.pago_em}T12:00:00Z` };
};
const GRAVADAS = COBRANCAS.map(c => gravar(c));
const planoCom = (id, pct) => PLANOS.map(p => (p.id === id ? { ...p, comissao_percentual: pct } : p));

test('F21 (D-098) regra gravada na cobrança: mudar o % do plano ou a taxa da forma NÃO reescreve o passado', () => {
  const a1 = (extra) => unidadesDeComissao(ass({ cobrancas: GRAVADAS, ...extra })).find(u => u.assinaturaId === 'A1');
  assert.deepEqual([a1().poolCentavos, a1({ planos: planoCom('PM', 50) }).poolCentavos, a1().regraProvisoria], [3880, 3880, false]);
  const taxa5 = F.FORMAS.map(f => (f.code === 'credito' ? { ...f, taxa_pct: 5 } : f));
  assert.deepEqual([composicao(ass({ cobrancas: GRAVADAS })).salao.assinaturaCentavos, composicao(ass({ cobrancas: GRAVADAS, formasPagamento: taxa5 })).salao.assinaturaCentavos],
    [129700, 129700], 'novembro não muda depois de editar a forma');
  assert.equal(composicao(ass({ cobrancas: GRAVADAS })).salao.regraProvisoria, false);
  // Controle negativo: cobrança SEM regra gravada (anterior à 029) segue o cadastro atual e vem marcada provisória.
  const legado = unidadesDeComissao(ass({ planos: planoCom('PM', 50) })).find(u => u.assinaturaId === 'A1');
  assert.deepEqual([legado.poolCentavos, legado.regraProvisoria], [4850, true]);
  const compLegado = composicao(ass({ formasPagamento: taxa5 })).salao;
  assert.deepEqual([compLegado.assinaturaCentavos, compLegado.cobrancasRegraProvisoria, compLegado.regraProvisoria], [129500, 2, true]);
  // Controle negativo: a comissão da COMANDA é snapshot no item; nenhum cadastro é relido.
  const k1s1 = db.comando_itens.find(i => i.id === 'K1-i1');
  assert.deepEqual([k1s1.comissao_pct, k1s1.comissao_centavos], [40, 3800]);
  // Controle negativo (Red Team R-09): editar OUTRO plano (PM) não muda o pool da A2 (plano PA).
  const a2 = u => u.find(x => x.assinaturaId === 'A2').poolCentavos;
  assert.equal(a2(unidadesDeComissao(ass({ planos: planoCom('PM', 90) }))), a2(unidadesDeComissao(ass())));
});

test('F21b (D-098; Red Team R-03) ciclo JÁ LIBERADO: editar o % do plano não muda a comissão liberada nem o saldo a pagar', () => {
  // A2 (anual) libera em 20/11/2027. Com "hoje" depois disso, o ciclo está liberado e entra no saldo.
  const hoje = '2027-11-21';
  const antes = unidadesDeComissao(ass({ hoje, cobrancas: GRAVADAS })).find(u => u.assinaturaId === 'A2');
  const depois = unidadesDeComissao(ass({ hoje, cobrancas: GRAVADAS, planos: planoCom('PA', 50) })).find(u => u.assinaturaId === 'A2');
  assert.deepEqual([antes.estado, antes.poolCentavos, depois.estado, depois.poolCentavos], ['liberada', 48000, 'liberada', 48000],
    '40% × 120.000 = 48.000 liberado; a edição do plano para 50% não toca o ciclo pago');
  const ganho = (planos, cobrancas) => computeSaldoComissao({ ...F.colecoes(db), assinatura: ass({ hoje, planos, cobrancas }), profissionalId: F.P1 }).ganhoCentavos;
  assert.equal(ganho(planoCom('PA', 50), GRAVADAS) - ganho(PLANOS, GRAVADAS), 0, 'o saldo a pagar de P1 não muda com a edição do cadastro');
  // Controle negativo: sem a regra gravada (cobrança anterior à 029), o mesmo cenário sobe o saldo em 12.000.
  assert.equal(ganho(planoCom('PA', 50), COBRANCAS) - ganho(PLANOS, COBRANCAS), 12000);
});

test('F21c (D-098) ciclo pago ANTES da edição mantém 40%; o pago DEPOIS usa 50%', () => {
  const plano50 = planoCom('PM', 50);
  const dez = { id: 'b3', assinatura_id: 'A1', ciclo_inicio: '2026-12-01', estado: 'paga', pago_em: '2026-12-02', valor_centavos: 10000, forma: 'credito' };
  const cobrancas = [gravar(COBRANCAS[0]), gravar(dez, plano50), GRAVADAS[1]];
  const us = unidadesDeComissao(ass({ hoje: '2027-01-15', planos: plano50, cobrancas })).filter(u => u.assinaturaId === 'A1');
  assert.deepEqual(us.map(u => [u.cicloInicio, u.poolCentavos, u.regraProvisoria]), [['2026-11-01', 3880, false], ['2026-12-01', 4850, false]],
    'líquido 9.700: novembro 40% = 3.880 (pago antes); dezembro 50% = 4.850 (pago depois)');
});
