// P0 financeira, extratos e repasses (Blueprint 6.0 E06, seções 12–13; E10). Caracterização com a fixture
// de p0-financeiro-fixture.js (contas à mão no cabeçalho dela). "[INCONSISTENTE]" = comportamento atual
// ambíguo ou errado, explicado no relatório; o teste fixa o atual.
//
// Novembro, por profissional (comissão; gorjeta à parte):
//   Ana (P1): S1 de K1 3.800 + PR1 de K1 380 − estorno de K2 (venda de 28/10, estornada em 05/11) 3.200 = 980.
//             Gorjeta líquida 624. Ganho do mês = 980 + 624 = 1.604. Outubro: 3.200 (não muda com o estorno).
//   Bia (P2): S2 de K1 2.786 + PR1 de K3 200 + S2 de K4 2.425 − estornos de K3 (200) e K4 (2.425) = 2.786.
//             Gorjetas 354 + 485 = 839; gorjeta estornada de K4 485. Ganho = 2.786 + 839 − 485 = 3.140.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const F = require('./p0-financeiro-fixture');
const { computeGanhos, listServicosPrestados } = require('../src/engines/insights/ganhos');
const { computeGanhosLinhas } = require('../src/engines/insights/ganhosLinhas');
const { computeSaldoComissao } = require('../src/engines/ComissaoPagamentos');
const { calculateItemCommission } = require('../src/engines/CommissionEngine');
const { allocateProportional } = require('../src/engines/allocation');
const { previewCheckout } = require('../src/engines/FinanceEngine');
const { mensalDoPlano } = require('../src/engines/insights/cockpit');

const db = F.cenarioPrincipal();
const PROFS = [{ id: F.P1, nome: 'Ana', ativo: true }, { id: F.P2, nome: 'Bia', ativo: true }];
const analitico = (mes, profs = PROFS, base = db) => listServicosPrestados({ comandos: base.comandos, comandoItens: base.comando_itens, profissionais: profs,
  estornos: base.comanda_estornos, estornoItens: base.comanda_estorno_itens, mes });
const somaDe = (linhas, nome) => linhas.filter(l => l.profissional === nome).reduce((s, l) => s + l.cotaParteProfissionalCentavos, 0);
const linhasG = (r) => Object.fromEntries(r.linhas.map(l => [l.codigo, l.valorCentavos]));

test('X01 extrato sintético × analítico (contador): a comissão líquida do mês bate linha a linha, inclusive com estorno que cruza o período', () => {
  const a = analitico(F.MES);
  // Ana: 3.800 + 380 − 3.200 (estorno de 05/11 da venda K2 de 28/10).
  assert.deepEqual(a.linhas.filter(l => l.profissional === 'Ana').map(l => [l.data, l.lancamento, l.comandaId, l.cotaParteProfissionalCentavos]),
    [['2026-11-05', 'estorno', 'K2', -3200], ['2026-11-10', 'venda', 'K1', 3800], ['2026-11-10', 'venda', 'K1', 380]]);
  for (const [id, nome, comissaoLiquida] of [[F.P1, 'Ana', 980], [F.P2, 'Bia', 2786]]) {
    const g = computeGanhos({ ...F.colecoes(db), profissionalId: id, mes: F.MES });
    assert.equal(somaDe(a.linhas, nome), comissaoLiquida, nome);
    assert.equal(g.comissaoServicosCentavos + g.comissaoProdutosCentavos - g.estornos.comissaoCentavos, comissaoLiquida, nome);
  }
  // Outubro não muda: Ana 3.200 nos dois lados.
  assert.equal(somaDe(analitico('2026-10').linhas, 'Ana'), 3200);
  assert.equal(computeGanhos({ ...F.colecoes(db), profissionalId: F.P1, mes: '2026-10' }).totalCentavos, 3200);
  // Totais do analítico = soma das linhas (venda + estorno negativo).
  assert.equal(a.totais.cotaParteProfissionalCentavos, 980 + 2786);
  assert.equal(a.totais.valorCentavos, 11000);
});

test('X02 [INCONSISTENTE] total do extrato ≠ soma analítica: gorjetas e assinatura não têm linha no analítico; a linha "estornos" mistura comissão e gorjeta', () => {
  const g = computeGanhosLinhas({ ...F.colecoes(db), pagamentos: [], profissionalId: F.P2, mes: F.MES });
  assert.deepEqual(linhasG(g), { servicos: 5211, produtos: 200, gorjetas: 839, estornos: -3110 });
  assert.equal(g.totalCentavos, 3140);
  const analiticoBia = somaDe(analitico(F.MES).linhas, 'Bia');
  assert.equal(analiticoBia, 2786);
  // Ponte: analítico 2.786 + gorjetas 839 − gorjeta estornada 485 = 3.140. Os 485 não aparecem em linha nenhuma da resposta:
  assert.equal(analiticoBia + 839 - 485, g.totalCentavos);
  assert.ok(!g.linhas.some(l => l.valorCentavos === -485 || l.valorCentavos === -2625), 'estorno de comissão (−2.625) e de gorjeta (−485) vêm somados');
  assert.ok(!analitico(F.MES).linhas.some(l => /gorjeta|assinatura/i.test(l.tipo)), 'analítico só tem serviço e produto');
});

test('X03 [INCONSISTENTE] analítico identifica o profissional pelo NOME: homônimos se fundem e não há id na linha', () => {
  const homonimos = [{ id: F.P1, nome: 'Ana' }, { id: F.P2, nome: 'Ana' }];
  const a = analitico(F.MES, homonimos);
  assert.equal(somaDe(a.linhas, 'Ana'), 980 + 2786);
  assert.ok(a.linhas.every(l => !('profissionalId' in l)));
  // Controle negativo: com nomes distintos, as somas se separam (X01).
  assert.equal(somaDe(analitico(F.MES).linhas, 'Ana'), 980);
});

// ---------- Vale e liquidação parcial (D-017, migration 010) ----------
// Saldo histórico de Ana = outubro 3.200 + novembro 1.604 = 4.804.
const pag = (id, tipo, valor, data, extra = {}) => ({ id, profissional_id: F.P1, tipo, valor_centavos: valor, data, ...extra });

test('X04 vale e liquidação parcial: vale 1.000 + pagamento 2.000 deixam 1.804 em aberto; etapas mostram aberto e pago', () => {
  const pagamentos = [pag('v1', 'vale', 1000, '2026-11-05'), pag('p1', 'pagamento', 2000, '2026-11-20', { referencia_mes: '2026-10' })];
  const s = computeSaldoComissao({ ...F.colecoes(db), pagamentos, profissionalId: F.P1 });
  assert.deepEqual([s.ganhoCentavos, s.valesCentavos, s.pagamentosCentavos, s.recebidoCentavos, s.saldoCentavos], [4804, 1000, 2000, 3000, 1804]);
  const g = computeGanhosLinhas({ ...F.colecoes(db), pagamentos, profissionalId: F.P1, mes: F.MES });
  assert.deepEqual(linhasG(g), { servicos: 3800, produtos: 380, gorjetas: 624, estornos: -3200, vales: -1000, pagamentos: -2000 });
  assert.equal(g.totalCentavos, 1604, 'vale e pagamento não mudam o ganho (adiantamento não é despesa nova)');
  assert.deepEqual(g.etapas.map(e => [e.codigo, e.valorCentavos, e.atual]), [['aberto', 1804, true], ['pago', 3000, false]]);
});

test('X05 [INCONSISTENTE] referencia_mes é ignorado: pagamento de outubro feito em novembro deixa o "líquido" de novembro negativo', () => {
  const pagamentos = [pag('v1', 'vale', 1000, '2026-11-05'), pag('p1', 'pagamento', 2000, '2026-11-20', { referencia_mes: '2026-10' })];
  const nov = computeGanhosLinhas({ ...F.colecoes(db), pagamentos, profissionalId: F.P1, mes: F.MES });
  const out = computeGanhosLinhas({ ...F.colecoes(db), pagamentos, profissionalId: F.P1, mes: '2026-10' });
  assert.equal(nov.liquidoCentavos, 1604 - 1000 - 2000);
  assert.equal(out.liquidoCentavos, 3200, 'outubro não recebe o pagamento que diz ser dele');
  // Controle negativo: sem referencia_mes o resultado é o mesmo (o campo não é lido).
  const semRef = computeGanhosLinhas({ ...F.colecoes(db), pagamentos: pagamentos.map(({ referencia_mes, ...p }) => p), profissionalId: F.P1, mes: F.MES });
  assert.equal(semRef.liquidoCentavos, nov.liquidoCentavos);
});

test('X06 estorno de pagamento devolve ao saldo; vale acima do saldo deixa o saldo negativo e "em aberto" fica 0', () => {
  const pagamentos = [pag('v1', 'vale', 1000, '2026-11-05'), pag('p1', 'pagamento', 2000, '2026-11-20'), pag('x1', 'estorno', 2000, '2026-11-25', { estorna_id: 'p1' })];
  const s = computeSaldoComissao({ ...F.colecoes(db), pagamentos, profissionalId: F.P1 });
  assert.deepEqual([s.recebidoCentavos, s.saldoCentavos], [1000, 3804]);
  assert.equal(s.lancamentos.find(l => l.id === 'p1').estornado, true);
  const g = computeGanhosLinhas({ ...F.colecoes(db), pagamentos, profissionalId: F.P1, mes: F.MES });
  assert.equal(linhasG(g).estornoPagamentos, 2000);
  assert.equal(g.liquidoCentavos, 1604 - 1000 - 2000 + 2000);
  const adiantado = computeGanhosLinhas({ ...F.colecoes(db), pagamentos: [pag('v9', 'vale', 10000, '2026-11-26')], profissionalId: F.P1, mes: F.MES });
  assert.equal(adiantado.saldo.saldoCentavos, 4804 - 10000);
  assert.deepEqual(adiantado.etapas.map(e => [e.codigo, e.valorCentavos, e.atual]), [['aberto', 0, false], ['pago', 10000, true]]);
  // Controle negativo: lançamento de outro profissional não entra.
  const outro = computeSaldoComissao({ ...F.colecoes(db), pagamentos: [{ ...pag('o1', 'pagamento', 999, '2026-11-20'), profissional_id: F.P2 }], profissionalId: F.P1 });
  assert.equal(outro.saldoCentavos, 4804);
});

// ---------- Arredondamento e divisão ----------
test('X07 arredondamento: comissão por item com Math.round (meio centavo para cima); rateios sem sobra; estorno parcial trunca e o último fecha', () => {
  const c = calculateItemCommission({ valorLiquidoCentavos: 1005, comissaoPct: 50 });
  assert.deepEqual([c.comissaoCentavos, c.receitaEmpresaCentavos], [503, 502]);
  assert.equal(calculateItemCommission({ valorLiquidoCentavos: 1000, comissaoPct: 33.33 }).comissaoCentavos, 333);
  assert.deepEqual(allocateProportional(100, [1, 1, 1], r => r), [34, 33, 33]);
  // Estorno parcial: item de 3 unidades, 1.000 de valor e 333 de comissão; devolver 1 e depois 2.
  // Ledger escrito à mão (valores que o checkout não gera com 3 unidades iguais, para a conta ficar visível).
  const banco = F.novoBanco();
  banco.comandos.push({ id: 'KQ', empresa_id: F.E, data: '2026-11-10', status: 'fechado' });
  const item = { id: 'KQ-i1', empresa_id: F.E, comando_id: 'KQ', tipo: 'produto', produto_id: 'PR1', quantidade: 3, valor_liquido_centavos: 1000, comissao_centavos: 333, total_custo_centavos: 0 };
  banco.comando_itens.push(item);
  banco.comando_pagamentos.push({ id: 'KQ-p1', empresa_id: F.E, comando_id: 'KQ', forma_code: 'pix', valor_centavos: 1000 });
  const um = F.gravarEstorno(banco, { id: 'Q1', comandoId: 'KQ', data: '2026-11-11', pedido: { tipo: 'parcial', itens: [{ comandoItemId: item.id, quantidade: 1 }], reembolsoForma: 'pix' } });
  const dois = F.gravarEstorno(banco, { id: 'Q2', comandoId: 'KQ', data: '2026-11-11', pedido: { tipo: 'parcial', itens: [{ comandoItemId: item.id, quantidade: 2 }], reembolsoForma: 'pix' } });
  assert.deepEqual([um.linhas[0].valor, um.linhas[0].comissao, dois.linhas[0].valor, dois.linhas[0].comissao], [333, 111, 667, 222]);
  // MRR: cada plano é arredondado antes de somar.
  assert.equal(mensalDoPlano({ preco_centavos: 10000, periodicidade: 'trimestral' }), 3333);
});

test('X08 modelo bruto_staff: a taxa sai da comissão; taxa maior que a comissão BLOQUEIA o fechamento (comissão negativa)', () => {
  const ok = calculateItemCommission({ valorLiquidoCentavos: 1000, comissaoPct: 40, taxaItemCentavos: 30, modeloComissao: 'bruto_staff' });
  assert.deepEqual([ok.comissaoCentavos, ok.receitaEmpresaCentavos], [370, 600]);
  assert.throws(() => calculateItemCommission({ valorLiquidoCentavos: 1000, comissaoPct: 1, taxaItemCentavos: 30, modeloComissao: 'bruto_staff' }), e => e.code === 'NEGATIVE_COMMISSION_BLOCKED');
});

test('X09 divisão multiprofissional: só por item (cada item tem UM profissional) e gorjeta 70/30; não há coexecução no mesmo item', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../../supabase/migrations/001_init.sql'), 'utf8');
  assert.match(sql, /tipo = 'servico' and servico_id is not null and produto_id is null and profissional_id is not null/);
  const todas = fs.readdirSync(path.join(__dirname, '../../supabase/migrations')).map(f => fs.readFileSync(path.join(__dirname, '../../supabase/migrations', f), 'utf8')).join('\n');
  assert.doesNotMatch(todas, /create table[^;(]*(item_profissionais|coexecu|participa)/i);
  // Assinatura: o rateio do ciclo divide entre profissionais pelos usos (única divisão entre pessoas de um mesmo valor).
});

// ---------- Fontes que o Blueprint pede e não existem (prova de ausência no schema 001–028) ----------
test('X10 ausências no schema: pacote, despesa, tributo, contas a pagar/receber, saldo bancário, bônus, garantia, desconto autorizado, vigência de regra', () => {
  const dir = path.join(__dirname, '../../supabase/migrations');
  const sql = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  const tabelas = [...sql.matchAll(/create table (?:if not exists )?(?:public\.)?([a-z_]+)/gi)].map(m => m[1].toLowerCase());
  for (const ausente of [/pacote/, /despesa/, /tribut|imposto/, /conta.*(pagar|receber)|recebive/, /saldo|conta_banc|extrato_banc/, /bonus/, /garantia/, /desconto/, /vigencia|regra_comiss/]) {
    assert.ok(!tabelas.some(t => ausente.test(t)), `não deveria haver tabela para ${ausente}`);
  }
  // Controle negativo: o que existe é encontrado pela mesma busca.
  for (const existe of ['comissao_pagamentos', 'caixa_ajustes', 'caixa_fechamentos', 'metas', 'assinatura_cobrancas', 'formas_pagamento']) assert.ok(tabelas.includes(existe), existe);
  assert.match(sql, /tipo text not null check \(tipo in \('servico','produto'\)\)/, 'item de comanda só é serviço ou produto: pacote não tem lugar');
});

test('X11 taxa cobrada do cliente: não há campo; um acréscimo pago pelo cliente quebra o fechamento (pagamento ≠ itens + gorjeta)', () => {
  const itens = [F.servico('S1', F.P1, 10000, { pct: 40 })];
  const ok = previewCheckout({ itens, payments: [{ formaCode: 'credito', valorCentavos: 10000 }], formasPagamento: F.FORMAS });
  assert.ok(!Object.keys(ok.totals).some(k => /cliente|acrescimo|repasse/i.test(k)), 'sem total de taxa cobrada do cliente');
  assert.throws(() => previewCheckout({ itens, payments: [{ formaCode: 'credito', valorCentavos: 10300 }], formasPagamento: F.FORMAS }), e => e.code === 'PAYMENT_TOTAL_MISMATCH');
});
