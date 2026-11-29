// Fixture da P0 financeira (Blueprint 6.0, E02/E05/E06/E10). Caracterização: o ledger é gravado pelos
// MOTORES REAIS (previewCheckout e calcularEstorno), no formato das colunas que a RPC checkout_close
// (migration 002) e a comanda_estornar (009) gravam. Nada de src/ é alterado; os testes só leem.
//
// Formas: pix 0%, crédito 3% (D+30), dinheiro 0%.
// Profissionais: P1 (Ana), P2 (Bia). Hoje = 2026-11-29 (domingo). Mês = 2026-11.
//
// K2  28/10  serviço S1 de P1, 8.000, comissão 40% bruto_salao, dinheiro.
//            comissão 3.200; parte do salão 8.000 − 3.200 = 4.800.
//            ESTORNO TOTAL em 05/11 (venda de outubro estornada em novembro): itens 8.000, comissão 3.200,
//            receita do salão 4.800, reembolso 8.000 em dinheiro.
// K1  10/11  pagamento misto: pix 5.000 + crédito 15.000; desconto 1.000; gorjeta 1.000.
//            S1 (P1) 10.000, 40% bruto_salao, 60 min; S2 (P2) 6.000, 50% dividido, 30 min;
//            PR1 (vendido por P1) 2 × 2.000, custo 2 × 800, 10% bruto_salao.
//            Desconto 1.000 rateado pelo bruto: 500 / 300 / 200 → líquidos 9.500 / 5.700 / 3.800 = 19.000.
//            Taxa: crédito 3% × 15.000 = 450; pix 0. Taxa dividida entre itens (19.000) e gorjeta (1.000):
//            427,5 / 22,5 → 428 / 22 (o centavo vai ao maior peso no empate).
//            Taxa dos itens 428 rateada pelo líquido: 214 / 128,4 / 85,6 → 214 / 128 / 86.
//            S1: comissão 9.500 × 40% = 3.800; salão 9.500 − 3.800 − 214 = 5.486.
//            S2: base 5.700 − 128 = 5.572; comissão 2.786; salão 5.700 − 2.786 − 128 = 2.786.
//            PR1: comissão 380; salão 3.800 − 380 − 86 − 1.600 = 1.734.
//            Totais: comissão 6.966; salão 10.006 (= 19.000 − 6.966 − 428 − 1.600).
//            Gorjeta 70% valor / 30% tempo: P1 0,7 × 9.500/15.200 + 0,3 × 60/90 = 0,6375 → 638; P2 362.
//            Taxa da gorjeta 22 por 638/362: 14,04 / 7,96 → 14 / 8. Líquidas: P1 624, P2 354 (978).
// K3  12/11  PR1 vendido por P2, 1 × 2.000, custo 800, 10%, pix. Comissão 200; salão 2.000 − 200 − 800 = 1.000.
//            ESTORNO TOTAL em 13/11 COM devolução ao estoque: receita do estorno 2.000 − 200 = 1.800.
// K4  14/11  S2 (P2) 5.000, 50% dividido, gorjeta 500, crédito 5.500.
//            Taxa 165 → itens 150, gorjeta 15. Base 4.850; comissão 2.425; salão 5.000 − 2.425 − 150 = 2.425.
//            Gorjeta líquida 485. ESTORNO TOTAL em 15/11: itens 5.000, comissão 2.425, gorjeta 500/485,
//            receita do estorno 5.000 − 2.425 + (500 − 485) = 2.590 (009: a taxa da gorjeta fica com o salão).
const { previewCheckout } = require('../src/engines/FinanceEngine');
const { calcularEstorno } = require('../src/engines/EstornoEngine');

const E = 'e0000000-0000-4000-8000-00000000f0a1';
const EB = 'e0000000-0000-4000-8000-00000000f0b2';
const P1 = 'a0000000-0000-4000-8000-00000000f001';
const P2 = 'a0000000-0000-4000-8000-00000000f002';
const PB = 'a0000000-0000-4000-8000-00000000f0b9';
const HOJE = '2026-11-29';
const MES = '2026-11';

const FORMAS = [
  { code: 'pix', label: 'Pix', taxa_pct: 0, taxa_fixa_centavos: 0, dias_recebimento: 0, ativo: true },
  { code: 'credito', label: 'Crédito', taxa_pct: 3, taxa_fixa_centavos: 0, dias_recebimento: 30, ativo: true },
  { code: 'dinheiro', label: 'Dinheiro', taxa_pct: 0, taxa_fixa_centavos: 0, dias_recebimento: 0, ativo: true }
];

const servico = (servicoId, profissionalId, preco, { pct, modelo = 'bruto_salao', duracao = 30 } = {}) => ({
  _trustedSource: 'server_catalog', tipo: 'servico', servicoId, profissionalId, descricao: servicoId, quantidade: 1,
  precoUnitarioCentavos: preco, duracaoMin: duracao, comissaoPct: pct, modeloComissao: modelo
});
const produto = (produtoId, profissionalId, quantidade, preco, custo, pct) => ({
  _trustedSource: 'server_catalog', tipo: 'produto', produtoId, profissionalId, descricao: produtoId, quantidade,
  precoUnitarioCentavos: preco, custoUnitarioCentavos: custo, comissaoPct: pct, modeloComissao: 'bruto_salao'
});

function novoBanco(empresaId = E) {
  return {
    empresaId,
    comandos: [], comando_itens: [], comando_gorjetas: [], comando_pagamentos: [], caixa_movimentos: [],
    comanda_estornos: [], comanda_estorno_itens: [], comanda_estorno_gorjetas: [], comanda_estorno_pagamentos: [],
    produtos: [{ id: 'PR1', empresa_id: empresaId, nome: 'PR1', controla_estoque: true, estoque_atual: 10, ativo: true }]
  };
}

// Grava a venda como a RPC 002: cabeçalho com TODAS as colunas de totais, itens, gorjetas, pagamentos e caixa.
function gravarVenda(db, { id, data, clienteId = null, itens, payments, descontoCentavos = 0, gorjetaCentavos = 0 }) {
  const preview = previewCheckout({ itens, payments, formasPagamento: FORMAS, descontoCentavos, gorjetaCentavos });
  const t = preview.totals;
  const empresa_id = db.empresaId;
  db.comandos.push({
    id, empresa_id, data, status: 'fechado', cliente_id: clienteId,
    subtotal_servicos_centavos: t.subtotalServicosCentavos, subtotal_produtos_centavos: t.subtotalProdutosCentavos,
    total_itens_centavos: t.totalItensCentavos, total_custo_produtos_centavos: t.totalCustoProdutosCentavos,
    lucro_bruto_produtos_centavos: t.lucroBrutoProdutosCentavos, desconto_centavos: t.descontoCentavos,
    servicos_liquidos_centavos: t.servicosLiquidosCentavos, produtos_liquidos_centavos: t.produtosLiquidosCentavos,
    itens_liquidos_centavos: t.itensLiquidosCentavos, gorjeta_bruta_centavos: t.gorjetaBrutaCentavos,
    total_recebido_centavos: t.totalRecebidoCentavos, taxa_total_centavos: t.taxaTotalCentavos,
    taxa_servico_centavos: t.taxaServicoCentavos, taxa_gorjeta_centavos: t.taxaGorjetaCentavos,
    total_comissao_centavos: t.totalComissaoCentavos, total_gorjeta_liquida_centavos: t.totalGorjetaLiquidaCentavos,
    receita_empresa_centavos: t.receitaEmpresaCentavos, snapshot: {}
  });
  preview.itens.forEach((it, n) => db.comando_itens.push({
    id: `${id}-i${n + 1}`, empresa_id, comando_id: id, tipo: it.tipo, servico_id: it.servicoId, produto_id: it.produtoId,
    profissional_id: it.profissionalId, quantidade: it.quantidade, descricao: it.descricao,
    preco_unitario_centavos: it.precoUnitarioCentavos, custo_unitario_centavos: it.custoUnitarioCentavos,
    valor_bruto_centavos: it.valorBrutoCentavos, desconto_centavos: it.descontoCentavos, valor_liquido_centavos: it.valorLiquidoCentavos,
    total_venda_centavos: it.totalVendaCentavos, total_custo_centavos: it.totalCustoCentavos, lucro_bruto_centavos: it.lucroBrutoCentavos,
    duracao_min: it.duracaoMin, taxa_item_centavos: it.taxaItemCentavos, modelo_comissao: it.modeloComissao,
    comissao_pct: it.comissaoPct, comissao_centavos: it.comissaoCentavos, receita_empresa_centavos: it.receitaEmpresaCentavos
  }));
  preview.gorjetas.forEach((g, n) => db.comando_gorjetas.push({
    id: `${id}-g${n + 1}`, empresa_id, comando_id: id, profissional_id: g.profissionalId, valor_bruto_centavos: g.gorjetaBrutaCentavos,
    taxa_centavos: g.taxaGorjetaCentavos, valor_liquido_centavos: g.gorjetaLiquidaCentavos, regra: g.regra
  }));
  preview.payments.forEach((p, n) => {
    db.comando_pagamentos.push({
      id: `${id}-p${n + 1}`, empresa_id, comando_id: id, forma_code: p.formaCode, valor_centavos: p.valorCentavos,
      taxa_pct: p.taxaPct, taxa_fixa_centavos: p.taxaFixaCentavos, taxa_total_centavos: p.taxaTotalCentavos,
      taxa_servico_centavos: p.taxaServicoCentavos, taxa_gorjeta_centavos: p.taxaGorjetaCentavos
    });
    db.caixa_movimentos.push({ id: `${id}-m${n + 1}`, empresa_id, comando_id: id, data, tipo: 'entrada_pagamento', forma_code: p.formaCode, valor_centavos: p.valorCentavos });
  });
  return preview;
}

// Grava o estorno como a RPC 009 (espelho do banco em memória): cabeçalho, itens, gorjetas, reembolsos e caixa negativo.
function gravarEstorno(db, { id, comandoId, data, pedido }) {
  const daComanda = t => db[t].filter(r => r.comando_id === comandoId);
  const comanda = db.comandos.find(c => c.id === comandoId);
  const calc = calcularEstorno({
    comanda, pedido, data, hojeUtc: data, itens: daComanda('comando_itens'), pagamentos: daComanda('comando_pagamentos'),
    gorjetas: daComanda('comando_gorjetas'), estornos: daComanda('comanda_estornos'), estornoItens: daComanda('comanda_estorno_itens'),
    estornoPagamentos: daComanda('comanda_estorno_pagamentos'), produtos: db.produtos
  });
  const empresa_id = db.empresaId;
  db.comanda_estornos.push({ id, empresa_id, comando_id: comandoId, tipo: pedido.tipo, data, motivo_codigo: 'outro', ...calc.totais });
  calc.linhas.forEach((l, n) => db.comanda_estorno_itens.push({
    id: `${id}-x${n + 1}`, empresa_id, estorno_id: id, comando_id: comandoId, comando_item_id: l.item.id, quantidade: l.quantidade,
    valor_liquido_centavos: l.valor, comissao_centavos: l.comissao, receita_empresa_centavos: l.receita, custo_centavos: l.custo, devolve_estoque: l.devolveEstoque
  }));
  calc.gorjetas.forEach((g, n) => db.comanda_estorno_gorjetas.push({
    id: `${id}-y${n + 1}`, empresa_id, estorno_id: id, comando_id: comandoId, comando_gorjeta_id: g.gorjeta.id,
    profissional_id: g.gorjeta.profissional_id, valor_bruto_centavos: g.bruto, valor_liquido_centavos: g.liquido
  }));
  calc.reembolsos.forEach((r, n) => {
    db.comanda_estorno_pagamentos.push({ id: `${id}-z${n + 1}`, empresa_id, estorno_id: id, comando_id: comandoId, forma_code: r.formaCode, valor_centavos: r.valorCentavos });
    db.caixa_movimentos.push({ id: `${id}-w${n + 1}`, empresa_id, comando_id: comandoId, data, tipo: 'estorno_pagamento', forma_code: r.formaCode, valor_centavos: -r.valorCentavos });
  });
  return calc;
}

// O cenário do cabeçalho deste arquivo.
function cenarioPrincipal() {
  const db = novoBanco();
  gravarVenda(db, { id: 'K2', data: '2026-10-28', itens: [servico('S1', P1, 8000, { pct: 40, duracao: 60 })], payments: [{ formaCode: 'dinheiro', valorCentavos: 8000 }] });
  gravarVenda(db, {
    id: 'K1', data: '2026-11-10', clienteId: 'CL1', descontoCentavos: 1000, gorjetaCentavos: 1000,
    itens: [servico('S1', P1, 10000, { pct: 40, duracao: 60 }), servico('S2', P2, 6000, { pct: 50, modelo: 'dividido', duracao: 30 }), produto('PR1', P1, 2, 2000, 800, 10)],
    payments: [{ formaCode: 'pix', valorCentavos: 5000 }, { formaCode: 'credito', valorCentavos: 15000 }]
  });
  gravarVenda(db, { id: 'K3', data: '2026-11-12', itens: [produto('PR1', P2, 1, 2000, 800, 10)], payments: [{ formaCode: 'pix', valorCentavos: 2000 }] });
  gravarVenda(db, { id: 'K4', data: '2026-11-14', gorjetaCentavos: 500, itens: [servico('S2', P2, 5000, { pct: 50, modelo: 'dividido', duracao: 30 })], payments: [{ formaCode: 'credito', valorCentavos: 5500 }] });
  gravarEstorno(db, { id: 'EK2', comandoId: 'K2', data: '2026-11-05', pedido: { tipo: 'total' } });
  gravarEstorno(db, { id: 'EK3', comandoId: 'K3', data: '2026-11-13', pedido: { tipo: 'total', devolverEstoque: true } });
  gravarEstorno(db, { id: 'EK4', comandoId: 'K4', data: '2026-11-15', pedido: { tipo: 'total' } });
  return db;
}

// Coleções no formato que os motores de leitura recebem.
const colecoes = db => ({
  comandos: db.comandos, comandoItens: db.comando_itens, gorjetas: db.comando_gorjetas, estornos: db.comanda_estornos,
  estornoItens: db.comanda_estorno_itens, estornoGorjetas: db.comanda_estorno_gorjetas
});
const snapshot = db => ({
  comandos: db.comandos, comandoItens: db.comando_itens, comandoPagamentos: db.comando_pagamentos, comandoGorjetas: db.comando_gorjetas,
  comandaEstornos: db.comanda_estornos, comandaEstornoItens: db.comanda_estorno_itens, comandaEstornoPagamentos: db.comanda_estorno_pagamentos,
  comandaEstornoGorjetas: db.comanda_estorno_gorjetas
});

module.exports = { E, EB, P1, P2, PB, HOJE, MES, FORMAS, servico, produto, novoBanco, gravarVenda, gravarEstorno, cenarioPrincipal, colecoes, snapshot };
