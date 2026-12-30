const assert = require('assert');
const { validateCheckoutPayload } = require('../src/validators/checkout.validator');
const { resolveCheckoutInput } = require('../src/engines/CheckoutInputResolver');
const { previewCheckout } = require('../src/engines/FinanceEngine');

const {
  servicos,
  produtos,
  profissionais,
  profissionalServicos,
  formasPagamento,
  servicoIds,
  profissionalId,
  produtoId
} = require('./fixtures/finance-catalog');

function errCode(fn) {
  try { fn(); }
  catch (err) { return err.code; }
  throw new Error('Expected error, but function did not throw.');
}

function runPreview(payload, ctx = {}) {
  const validated = validateCheckoutPayload(payload);
  const resolved = resolveCheckoutInput({
    payload: validated,
    servicos: ctx.servicos || servicos,
    produtos: ctx.produtos || produtos,
    profissionais: ctx.profissionais || profissionais,
    profissionalServicos: ctx.profissionalServicos === undefined ? profissionalServicos : ctx.profissionalServicos,
    formasPagamento: ctx.formasPagamento || formasPagamento
  });
  return previewCheckout(resolved);
}

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

test('12.1 bloqueia item sem tipo', () => {
  const code = errCode(() => validateCheckoutPayload({
    itens: [{ servicoId: 'x', profissionalId: 'y' }],
    payments: [{ formaCode: 'dinheiro', valorCentavos: 5000 }]
  }));
  assert.strictEqual(code, 'MISSING_ITEM_TYPE');
});

test('12.2 produto resolve preço, custo, margem e comissão pelo catálogo', () => {
  const out = runPreview({
    itens: [{ tipo: 'produto', produtoId, quantidade: 2, profissionalId }],
    payments: [{ formaCode: 'dinheiro', valorCentavos: 9000 }]
  });
  const item = out.itens[0];
  assert.strictEqual(item.tipo, 'produto');
  assert.strictEqual(item.precoUnitarioCentavos, 4500);
  assert.strictEqual(item.custoUnitarioCentavos, 1800);
  assert.strictEqual(item.totalVendaCentavos, 9000);
  assert.strictEqual(item.totalCustoCentavos, 3600);
  assert.strictEqual(item.lucroBrutoCentavos, 5400);
  assert.strictEqual(item.comissaoCentavos, 900);
  assert.strictEqual(out.totals.subtotalProdutosCentavos, 9000);
  assert.strictEqual(out.totals.produtosLiquidosCentavos, 9000);
  assert.strictEqual(out.totals.totalCustoProdutosCentavos, 3600);
  assert.strictEqual(out.totals.lucroBrutoProdutosCentavos, 5400);
  assert.strictEqual(out.totals.lucroLiquidoProdutosCentavos, 5400);
  assert.strictEqual(out.totals.receitaEmpresaCentavos, 4500); // 9000 - 900 - 0 taxa - 3600 custo
});

test('12.3 produto sem estoque bloqueia antes do cálculo', () => {
  const customProdutos = [{
    id: 'prod-low', nome: 'Produto baixo', custo_centavos: 1000, preco_venda_centavos: 3000,
    estoque_atual: 1, estoque_minimo: 1, comissao_pct: 0, controla_estoque: true, ativo: true
  }];
  const code = errCode(() => runPreview({
    itens: [{ tipo: 'produto', produtoId: 'prod-low', quantidade: 2 }],
    payments: [{ formaCode: 'dinheiro', valorCentavos: 6000 }]
  }, { produtos: customProdutos }));
  assert.strictEqual(code, 'PRODUCT_OUT_OF_STOCK');
});

test('12.4 frontend não pode enviar preço/custo/margem/comissão de produto', () => {
  const code = errCode(() => validateCheckoutPayload({
    itens: [{ tipo: 'produto', produtoId, quantidade: 1, precoUnitarioCentavos: 1, custoUnitarioCentavos: 1, comissaoPct: 99 }],
    payments: [{ formaCode: 'dinheiro', valorCentavos: 1 }]
  }));
  assert.strictEqual(code, 'FRONTEND_FINANCIAL_INPUT_FORBIDDEN');
});

test('12.5 produto com serviço separa serviços líquidos, produtos líquidos e itens líquidos', () => {
  const out = runPreview({
    itens: [
      { tipo: 'servico', servicoId: servicoIds.corte, profissionalId },
      { tipo: 'produto', produtoId, quantidade: 1, profissionalId }
    ],
    payments: [{ formaCode: 'dinheiro', valorCentavos: 9500 }]
  });
  assert.strictEqual(out.itens.length, 2);
  assert.deepStrictEqual(out.itens.map(i => i.tipo), ['servico', 'produto']);
  assert.strictEqual(out.totals.subtotalServicosCentavos, 5000);
  assert.strictEqual(out.totals.subtotalProdutosCentavos, 4500);
  assert.strictEqual(out.totals.totalItensCentavos, 9500);
  assert.strictEqual(out.totals.servicosLiquidosCentavos, 5000);
  assert.strictEqual(out.totals.produtosLiquidosCentavos, 4500);
  assert.strictEqual(out.totals.itensLiquidosCentavos, 9500);
  assert.notStrictEqual(out.totals.servicosLiquidosCentavos, out.totals.itensLiquidosCentavos);
});

test('12.6 produto cadastrado abaixo do custo bloqueia PRODUCT_BELOW_COST', () => {
  const customProdutos = [{
    id: 'prod-loss', nome: 'Produto com prejuízo', custo_centavos: 5000, preco_venda_centavos: 3000,
    estoque_atual: 10, estoque_minimo: 1, comissao_pct: 0, controla_estoque: true, ativo: true
  }];
  const code = errCode(() => runPreview({
    itens: [{ tipo: 'produto', produtoId: 'prod-loss', quantidade: 1 }],
    payments: [{ formaCode: 'dinheiro', valorCentavos: 3000 }]
  }, { produtos: customProdutos }));
  assert.strictEqual(code, 'PRODUCT_BELOW_COST');
});

test('12.7 desconto que joga produto abaixo do custo bloqueia PRODUCT_BELOW_COST', () => {
  const code = errCode(() => runPreview({
    itens: [{ tipo: 'produto', produtoId, quantidade: 1 }],
    descontoCentavos: 3000,
    payments: [{ formaCode: 'dinheiro', valorCentavos: 1500 }]
  }));
  assert.strictEqual(code, 'PRODUCT_BELOW_COST');
});

test('12.8 produto sem vendedor tem comissão zero', () => {
  const out = runPreview({
    itens: [{ tipo: 'produto', produtoId, quantidade: 1 }],
    payments: [{ formaCode: 'dinheiro', valorCentavos: 4500 }]
  });
  const item = out.itens[0];
  assert.strictEqual(item.profissionalId, null);
  assert.strictEqual(item.comissaoPct, 0);
  assert.strictEqual(item.comissaoCentavos, 0);
  assert.strictEqual(out.totals.totalComissaoCentavos, 0);
});

// Mesmo SKU pode ocupar linhas distintas (inclusive vendedores distintos).
const segundaPessoa = 'profissional-gate-2';
const linhasMesmoProduto = [
  { tipo: 'produto', produtoId, quantidade: 1, profissionalId },
  { tipo: 'produto', produtoId, quantidade: 1, profissionalId: segundaPessoa }
];
const contextoEstoque = (saldo, controlaEstoque = true) => ({
  produtos: [{ ...produtos[0], estoque_atual: saldo, controla_estoque: controlaEstoque }],
  profissionais: [...profissionais, { ...profissionais[0], id: segundaPessoa }]
});
const pedidoDuasLinhas = { itens: linhasMesmoProduto, payments: [{ formaCode: 'dinheiro', valorCentavos: 9000 }] };

test('12.9 bloqueia estoque agregado insuficiente entre vendedores distintos', () => {
  assert.throws(() => runPreview(pedidoDuasLinhas, contextoEstoque(1)), err =>
    err.code === 'PRODUCT_OUT_OF_STOCK' && err.details.produtoId === produtoId &&
    err.details.estoqueAtual === 1 && err.details.quantidade === 2);
});

test('12.10 estoque agregado exato preserva linhas, preços, custos e comissões', () => {
  const out = runPreview(pedidoDuasLinhas, contextoEstoque(2));
  assert.deepStrictEqual(out.itens.map(i => i.profissionalId), [profissionalId, segundaPessoa]);
  assert.deepStrictEqual(out.itens.map(i => [i.precoUnitarioCentavos, i.custoUnitarioCentavos, i.comissaoCentavos]), [[4500,1800,450],[4500,1800,450]]);
  assert.strictEqual(out.totals.totalCustoProdutosCentavos, 3600);
  assert.strictEqual(out.totals.totalComissaoCentavos, 900);
});

test('12.11 sem controle de estoque mantém venda mesmo com saldo zero', () => {
  assert.strictEqual(runPreview(pedidoDuasLinhas, contextoEstoque(0, false)).itens.length, 2);
});

test('12.12 estoque de produtos distintos não se soma', () => {
  const segundoId = 'produto-gate-2';
  const ctx = contextoEstoque(1);
  ctx.produtos.push({ ...ctx.produtos[0], id: segundoId });
  const pedido = { ...pedidoDuasLinhas, itens: [linhasMesmoProduto[0], { ...linhasMesmoProduto[1], produtoId: segundoId }] };
  assert.strictEqual(runPreview(pedido, ctx).itens.length, 2);
});

let passed = 0;
for (const t of tests) {
  try {
    t.fn();
    passed += 1;
    console.log(`✓ ${t.name}`);
  } catch (err) {
    console.error(`✕ ${t.name}`);
    console.error(err);
    process.exit(1);
  }
}
console.log(`\nProduct Foundation Gate: ${passed}/${tests.length} testes verdes.`);
