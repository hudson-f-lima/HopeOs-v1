// Ganhos por linha (D-095): funções puras com dados sintéticos; números calculados à mão no comentário.
//   L01 as linhas do ganho somam o total do mês;
//   L02 vale e estorno reduzem (sem eles o resultado sobe exatamente o valor deles);
//   L03 variação contra o mês anterior (R$ e %), com base zero só em R$;
//   L04 mês sem dado dá zero e não quebra; sem mês anterior não há variação;
//   L05 a evolução cruza a virada de ano;
//   L06 controle negativo: item, gorjeta e pagamento de outro profissional não entram;
//   L07 produto separado do serviço (pelo tipo do item); saldo reaproveita computeSaldoComissao;
//   L08 etapas "Em aberto → Pago"; a tela escapa texto e mostra seta + texto.
// Jan/2026 de P1 (mês escolhido), anterior = dez/2025, evolução = out, nov, dez de 2025.
//   out: serviço 40,00                       → total 40,00
//   nov: serviço 50,00 + gorjeta 5,00        → total 55,00
//   dez: serviço 40,00 + produto 3,00 + gorjeta 10,00 → total 53,00; pagamento 20,00 em 20/12
//   jan: serviços 60,00 + 20,00, produto 6,00, gorjeta 4,00, estorno do serviço de 20,00
//        → linhas 80,00 + 6,00 + 4,00 − 20,00 = total 70,00; vale 30,00 (15/01) e pagamento 10,00 (28/01)
//        → ainda a receber do mês = 70,00 − 30,00 − 10,00 = 30,00
// P2 (controle negativo) tem serviço de 99,99 em nov e de 88,88 em jan, gorjeta e pagamento de 77,77 em jan.
const assert = require('assert');
const { resolve } = require('path');
const { pathToFileURL } = require('url');
const { computeGanhosLinhas, somarMeses, variacao, etapasDoPagamento, CHAVES_GANHO } = require('../src/engines/insights/ganhosLinhas');
const { computeSaldoComissao } = require('../src/engines/ComissaoPagamentos');

const tests = [];
const test = (n, f) => tests.push({ n, f });

const E = 'e0000000-0000-4000-8000-0000000000d1';
const P1 = 'a0000000-0000-4000-8000-0000000000d1';
const P2 = 'a0000000-0000-4000-8000-0000000000d2';
const MES = '2026-01';

const COMANDOS = [
  { id: 'k-out', data: '2025-10-10' }, { id: 'k-nov', data: '2025-11-05' }, { id: 'k-dez', data: '2025-12-05' },
  { id: 'k-jan1', data: '2026-01-10' }, { id: 'k-jan2', data: '2026-01-20' }
];
const item = (id, comando_id, tipo, profissional_id, comissao) => ({ id, empresa_id: E, comando_id, tipo, profissional_id, quantidade: 1, descricao: id, valor_liquido_centavos: comissao * 2, comissao_centavos: comissao, receita_empresa_centavos: comissao });
const ITENS = [
  item('i-out', 'k-out', 'servico', P1, 4000),
  item('i-nov', 'k-nov', 'servico', P1, 5000), item('i-nov-p2', 'k-nov', 'servico', P2, 9999),
  item('i-dez', 'k-dez', 'servico', P1, 4000), item('i-dez-p', 'k-dez', 'produto', P1, 300),
  item('i-jan1', 'k-jan1', 'servico', P1, 6000), item('i-jan1-p', 'k-jan1', 'produto', P1, 600), item('i-jan1-p2', 'k-jan1', 'servico', P2, 8888),
  item('i-jan2', 'k-jan2', 'servico', P1, 2000)
];
const gorj = (id, comando_id, profissional_id, v) => ({ id, empresa_id: E, comando_id, profissional_id, valor_liquido_centavos: v });
const GORJETAS = [gorj('g-nov', 'k-nov', P1, 500), gorj('g-dez', 'k-dez', P1, 1000), gorj('g-jan', 'k-jan1', P1, 400), gorj('g-jan-p2', 'k-jan2', P2, 7777)];
const ESTORNOS = [{ id: 'e1', empresa_id: E, comando_id: 'k-jan2', data: '2026-01-25' }];
const EST_ITENS = [{ id: 'x1', empresa_id: E, estorno_id: 'e1', comando_id: 'k-jan2', comando_item_id: 'i-jan2', quantidade: 1, valor_liquido_centavos: 4000, comissao_centavos: 2000, receita_empresa_centavos: 2000 }];
const pag = (id, profissional_id, tipo, valor, data) => ({ id, empresa_id: E, profissional_id, tipo, valor_centavos: valor, data, referencia_mes: null });
const PAGAMENTOS = [pag('p-dez', P1, 'pagamento', 2000, '2025-12-20'), pag('v-jan', P1, 'vale', 3000, '2026-01-15'), pag('p-jan', P1, 'pagamento', 1000, '2026-01-28'), pag('p-jan-p2', P2, 'pagamento', 7777, '2026-01-12')];
const base = { comandos: COMANDOS, comandoItens: ITENS, gorjetas: GORJETAS, estornos: ESTORNOS, estornoItens: EST_ITENS, estornoGorjetas: [], pagamentos: PAGAMENTOS };
const calc = (extra = {}) => computeGanhosLinhas({ ...base, profissionalId: P1, mes: MES, ...extra });
const valorDe = (r, codigo) => (r.linhas.find(l => l.codigo === codigo) || {}).valorCentavos;

test('L01 as linhas do ganho somam o total: 80,00 + 6,00 + 4,00 − 20,00 = 70,00', () => {
  const r = calc();
  assert.strictEqual(r.totalCentavos, 7000);
  assert.deepStrictEqual(['servicos', 'produtos', 'assinatura', 'gorjetas', 'estornos'].map(c => valorDe(r, c)), [8000, 600, undefined, 400, -2000], 'assinatura zerada não vira linha');
  const soma = r.linhas.filter(l => l.grupo === 'ganho').reduce((s, l) => s + l.valorCentavos, 0);
  assert.strictEqual(soma, r.totalCentavos);
  assert.ok(r.linhas.filter(l => l.grupo === 'ganho').every(l => CHAVES_GANHO.includes(l.codigo)));
  assert.deepStrictEqual(r.aLiberar, { assinaturaPrevistaCentavos: 0, atendimentosAguardandoPagamento: 0 }, 'sem assinatura nada a liberar');
});

test('L02 vale e estorno reduzem', () => {
  const r = calc();
  assert.strictEqual(valorDe(r, 'vales'), -3000);
  assert.strictEqual(valorDe(r, 'pagamentos'), -1000);
  assert.strictEqual(r.liquidoCentavos, 3000, '70,00 − 30,00 − 10,00');
  const semVale = calc({ pagamentos: PAGAMENTOS.filter(p => p.id !== 'v-jan') });
  assert.strictEqual(semVale.liquidoCentavos - r.liquidoCentavos, 3000, 'o vale reduz exatamente 30,00');
  const semEstorno = calc({ estornos: [], estornoItens: [] });
  assert.strictEqual(semEstorno.totalCentavos - r.totalCentavos, 2000, 'o estorno reduz exatamente 20,00');
  assert.strictEqual(valorDe(semEstorno, 'estornos'), undefined);
  // Estorno de pagamento devolve o valor à conta do profissional (sobe o líquido).
  const comEstornoPag = calc({ pagamentos: [...PAGAMENTOS, { ...pag('pe-jan', P1, 'estorno', 1000, '2026-01-29'), estorna_id: 'p-jan' }] });
  assert.strictEqual(valorDe(comEstornoPag, 'estornoPagamentos'), 1000);
  assert.strictEqual(comEstornoPag.liquidoCentavos, 4000);
});

test('L03 variação contra dez/2025 (53,00): serviços +100%, produtos +100%, gorjetas −60%, estornos só em R$, total +32,1%', () => {
  const r = calc();
  const v = c => r.linhas.find(l => l.codigo === c).variacao;
  assert.deepStrictEqual(v('servicos'), { deltaCentavos: 4000, percentual: 100, sentido: 'alta' });
  assert.deepStrictEqual(v('produtos'), { deltaCentavos: 300, percentual: 100, sentido: 'alta' });
  assert.deepStrictEqual(v('gorjetas'), { deltaCentavos: -600, percentual: -60, sentido: 'queda' });
  assert.deepStrictEqual(v('estornos'), { deltaCentavos: -2000, percentual: null, sentido: 'queda' }, 'anterior zerado: sem %');
  assert.deepStrictEqual(v('pagamentos'), { deltaCentavos: 1000, percentual: 50, sentido: 'alta' }, '−10,00 contra −20,00');
  assert.deepStrictEqual(r.variacaoTotal, { deltaCentavos: 1700, percentual: 32.1, sentido: 'alta' });
  assert.strictEqual(r.anterior.mes, '2025-12');
  assert.strictEqual(r.anterior.totalCentavos, 5300);
  assert.strictEqual(r.anterior.linhas.filter(l => l.grupo === 'ganho').reduce((s, l) => s + l.valorCentavos, 0), 5300, 'o mês anterior também fecha');
  assert.deepStrictEqual(variacao(100, 100), { deltaCentavos: 0, percentual: 0, sentido: 'estavel' });
  assert.strictEqual(variacao(100, null), null);
});

test('L04 mês sem dado dá zero e não quebra; sem mês anterior não há variação', () => {
  const vazio = computeGanhosLinhas({ profissionalId: P1, mes: '2027-05' });
  assert.strictEqual(vazio.totalCentavos, 0);
  assert.strictEqual(vazio.liquidoCentavos, 0);
  assert.deepStrictEqual(vazio.linhas.map(l => [l.codigo, l.valorCentavos, l.variacao]), [['servicos', 0, null]]);
  assert.strictEqual(vazio.variacaoTotal, null);
  assert.strictEqual(vazio.anterior.temDados, false);
  assert.deepStrictEqual(vazio.evolucao.map(e => e.totalCentavos), [0, 0, 0]);
  // D-137 (PR 5): sem SUM do ledger informado, o saldo é desconhecido (null), nunca o legado.
  assert.deepStrictEqual(vazio.saldo, { saldoCentavos: null, fonte: 'ledger' });
  // Outubro/2025 é o primeiro mês com dado: o anterior (set/2025) não tem nada, então sem variação.
  const out = calc({ mes: '2025-10' });
  assert.strictEqual(out.totalCentavos, 4000);
  assert.strictEqual(out.variacaoTotal, null);
  assert.ok(out.linhas.every(l => l.variacao === null && l.anteriorCentavos === null));
});

test('L05 evolução dos 3 meses fechados cruza a virada de ano', () => {
  const r = calc();
  assert.deepStrictEqual(r.evolucao.map(e => [e.mes, e.totalCentavos]), [['2025-10', 4000], ['2025-11', 5500], ['2025-12', 5300]]);
  assert.deepStrictEqual(somarMeses('2026-01', -1), '2025-12');
  assert.deepStrictEqual(somarMeses('2026-02', -3), '2025-11');
  assert.deepStrictEqual(somarMeses('2025-12', 1), '2026-01');
  assert.deepStrictEqual(somarMeses('2026-03', -3), '2025-12');
  assert.deepStrictEqual(calc({ mes: '2026-02' }).evolucao.map(e => e.mes), ['2025-11', '2025-12', '2026-01']);
  assert.strictEqual(calc({ mes: '2026-02' }).evolucao[2].totalCentavos, 7000, 'janeiro entra como mês fechado de fevereiro');
});

test('L06 controle negativo: item, gorjeta e pagamento de outro profissional não entram', () => {
  const r = calc();
  assert.strictEqual(valorDe(r, 'servicos'), 8000, 'sem os 88,88 de P2');
  assert.strictEqual(valorDe(r, 'gorjetas'), 400, 'sem os 77,77 de P2');
  assert.strictEqual(valorDe(r, 'pagamentos'), -1000, 'sem o pagamento de 77,77 de P2');
  assert.strictEqual(r.evolucao[1].totalCentavos, 5500, 'nov sem os 99,99 de P2');
  assert.strictEqual(r.liquidoCentavos, 7000 - 3000 - 1000, 'jan: ganho 70,00 − vale 30,00 − pagamento 10,00, sem P2');
  // Resultado de P1 é idêntico com e sem os dados de P2 no banco.
  const semP2 = computeGanhosLinhas({ ...base, comandoItens: ITENS.filter(i => i.profissional_id !== P2), gorjetas: GORJETAS.filter(g => g.profissional_id !== P2), pagamentos: PAGAMENTOS.filter(p => p.profissional_id !== P2), profissionalId: P1, mes: MES });
  assert.deepStrictEqual(r, semP2);
  // E P2 enxerga só o dele: 88,88 + 77,77 de gorjeta.
  const p2 = calc({ profissionalId: P2 });
  assert.strictEqual(p2.totalCentavos, 8888 + 7777);
  assert.strictEqual(valorDe(p2, 'pagamentos'), -7777);
});

test('L07 produto separado pelo tipo do item; saldo vigente vem do ledger (D-137), não do legado', () => {
  const r = calc();
  assert.strictEqual(valorDe(r, 'produtos'), 600);
  assert.strictEqual(valorDe(r, 'servicos'), 8000, 'o produto não entra em serviços');
  // O legado daria 158,00 (218,00 de ganho − 60,00 recebidos); o saldo vigente é o SUM do ledger informado.
  assert.deepStrictEqual(r.saldo, { saldoCentavos: null, fonte: 'ledger' });
  assert.deepStrictEqual(calc({ saldoLedgerCentavos: 12345 }).saldo, { saldoCentavos: 12345, fonte: 'ledger' });
  assert.notStrictEqual(computeSaldoComissao({ ...base, profissionalId: P1 }).saldoCentavos, 12345, 'controle: o legado não é a fonte');
});

test('L08 etapas "Em aberto → Pago"', () => {
  const r = calc({ saldoLedgerCentavos: 15800 });
  assert.deepStrictEqual(r.etapas, [
    { codigo: 'aberto', rotulo: 'Em aberto', valorCentavos: 15800, atual: true },
    { codigo: 'pago', rotulo: 'Pago', valorCentavos: 4000, atual: false }
  ]);
  assert.deepStrictEqual(etapasDoPagamento({ saldoCentavos: 0, recebidoMesCentavos: 500 }).map(e => [e.codigo, e.atual]), [['aberto', false], ['pago', true]]);
  assert.strictEqual(etapasDoPagamento({ saldoCentavos: -300, recebidoMesCentavos: 0 })[0].valorCentavos, 0, 'adiantado não é "em aberto"');
  assert.ok(!JSON.stringify(r.etapas).match(/nota|pix/i), 'Nota e Pix estão fora do escopo');
});

(async () => {
  const V = await import(pathToFileURL(resolve(__dirname, '../../js/ui/ganhosLinhas.js')));

  test('L09 tela: variação com seta e texto; sem variação não mostra nada', () => {
    assert.strictEqual(V.rotuloVariacao(null).texto, '');
    assert.strictEqual(V.rotuloVariacao({ deltaCentavos: 4000, percentual: 100, sentido: 'alta' }).texto, '▲ +100%');
    assert.strictEqual(V.rotuloVariacao({ deltaCentavos: -600, percentual: -60, sentido: 'queda' }).texto, '▼ −60%');
    assert.strictEqual(V.rotuloVariacao({ deltaCentavos: 1700, percentual: 32.1, sentido: 'alta' }).texto, '▲ +32,1%');
    assert.strictEqual(V.rotuloVariacao({ deltaCentavos: -2000, percentual: null, sentido: 'queda' }).texto, '▼ −R$ 20,00');
    assert.strictEqual(V.rotuloMes('2025-12'), 'dez/2025');
    const html = V.htmlGanhosLinhas({ ...calc(), atendimentos: 2, porDia: [] });
    assert.match(html, /id="ganhosTotal" data-total="7000"/);
    assert.match(html, /data-linha="servicos" data-valor="8000"/);
    assert.match(html, /▲ \+100%/);
    assert.match(html, /data-mes="2025-10" data-total="4000"/);
    assert.match(html, /data-etapa="aberto"/);
    const sem = V.htmlGanhosLinhas({ ...computeGanhosLinhas({ profissionalId: P1, mes: '2027-05' }), atendimentos: 0 });
    assert.doesNotMatch(sem, /gl-var/, 'sem mês anterior: sem variação');
    assert.match(sem, /Sem mês anterior para comparar/);
  });

  test('L10 tela: texto vindo do banco é escapado (controle: sem escape a tag sobreviveria)', () => {
    const g = { ...calc(), atendimentos: 1, linhas: [{ codigo: 'x"><img src=x onerror=1>', rotulo: '<img src=x onerror=alert(1)>', grupo: 'ganho', valorCentavos: 100, variacao: null }], etapas: [{ codigo: 'a', rotulo: '<b>x</b>', valorCentavos: 1, atual: false }] };
    const html = V.htmlGanhosLinhas(g);
    assert.doesNotMatch(html, /<img|<b>x/);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  });

  test('L11 barras proporcionais ao maior mês; mês sem dado fica zerado', () => {
    assert.deepStrictEqual(V.alturasEvolucao([{ mes: 'a', totalCentavos: 5000 }, { mes: 'b', totalCentavos: 2500 }, { mes: 'c', totalCentavos: 0 }]).map(b => b.alturaPct), [100, 50, 0]);
    assert.deepStrictEqual(V.alturasEvolucao([{ totalCentavos: 0 }, { totalCentavos: -300 }]).map(b => b.alturaPct), [0, 0]);
  });

  let falhou = 0;
  for (const t of tests) {
    try { await t.f(); console.log(`ok - ${t.n}`); } catch (e) { falhou++; console.error(`FALHOU - ${t.n}\n${e.stack}`); }
  }
  console.log(`\nGanhos por linha: ${tests.length - falhou}/${tests.length}`);
  if (falhou) process.exit(1);
})();
