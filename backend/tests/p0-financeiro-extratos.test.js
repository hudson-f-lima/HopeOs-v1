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
const { computeGanhos, listServicosPrestados, extratoDoProfissional } = require('../src/engines/insights/ganhos');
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

test('X02 total do extrato = soma do analítico do profissional (D-106): gorjeta, gorjeta estornada e comissão com linhas próprias', () => {
  const g = computeGanhosLinhas({ ...F.colecoes(db), pagamentos: [], profissionalId: F.P2, mes: F.MES });
  // A linha "estornos" agora é só comissão (−2.625); a gorjeta estornada (−485) tem linha própria.
  assert.deepEqual(linhasG(g), { servicos: 5211, produtos: 200, gorjetas: 839, estornos: -2625, estornosGorjeta: -485 });
  assert.equal(g.totalCentavos, 3140);
  const ex = extratoDoProfissional({ ...F.colecoes(db), profissionalId: F.P2, mes: F.MES });
  assert.equal(ex.totalCentavos, g.totalCentavos, 'sintético = analítico');
  assert.deepEqual(ex.linhas.filter(l => l.tipo === 'gorjeta').map(l => [l.lancamento, l.comandaId, l.valorCentavos]), [['venda', 'K1', 354], ['venda', 'K4', 485], ['estorno', 'K4', -485]]);
  // Controle negativo: sem as gorjetas estornadas, os dois lados mudam juntos (o analítico não é cópia do total).
  const semEG = { ...F.colecoes(db), estornoGorjetas: [] };
  assert.equal(extratoDoProfissional({ ...semEG, profissionalId: F.P2, mes: F.MES }).totalCentavos, 3140 + 485);
  assert.equal(computeGanhosLinhas({ ...semEG, pagamentos: [], profissionalId: F.P2, mes: F.MES }).totalCentavos, 3140 + 485);
  // O relatório do contador continua só com serviço e produto (cota-parte), agora com o id.
  assert.ok(!analitico(F.MES).linhas.some(l => /gorjeta|assinatura/i.test(l.tipo)));
});

test('X02b assinatura liberada no mês entra no analítico por ciclo, com o mesmo valor do total (D-106)', () => {
  // Plano rateio 40%; ciclo de outubro pago em 05/10 no Pix (sem taxa): pool 4.000, 2 usos da Ana e 2 da Bia → 2.000 cada.
  // Libera em 01/11 (dia seguinte ao fim do ciclo): entra no ganho de novembro de cada uma.
  const assinatura = {
    planos: [{ id: 'PL', nome: 'Clube', periodicidade: 'mensal', comissao_regra: 'rateio', comissao_percentual: 40 }],
    assinaturas: [{ id: 'A', plano_id: 'PL', cliente_id: 'c', inicio: '2026-10-01' }],
    cobrancas: [{ id: 'b', assinatura_id: 'A', ciclo_inicio: '2026-10-01', estado: 'paga', pago_em: '2026-10-05', valor_centavos: 10000, forma: 'pix', comissao_regra: 'rateio', comissao_percentual: 40, taxa_pct: 0, taxa_fixa_centavos: 0 }],
    usos: ['u1', 'u2', 'u3', 'u4'].map((id, k) => ({ id, assinatura_id: 'A', ciclo_inicio: '2026-10-01', tipo: 'coberto', profissional_id: k < 2 ? F.P1 : F.P2 })),
    usosEstornos: [], formasPagamento: F.FORMAS, hoje: F.HOJE
  };
  for (const id of [F.P1, F.P2]) {
    const g = computeGanhos({ ...F.colecoes(db), profissionalId: id, mes: F.MES, assinatura });
    const ex = extratoDoProfissional({ ...F.colecoes(db), profissionalId: id, mes: F.MES, assinatura });
    assert.equal(g.assinaturaCentavos, 2000);
    assert.deepEqual(ex.linhas.filter(l => l.tipo === 'assinatura').map(l => [l.data, l.valorCentavos]), [['2026-11-01', 2000]]);
    assert.equal(ex.totalCentavos, g.totalCentavos, 'sintético = analítico com assinatura');
  }
  // Outubro: o ciclo ainda não estava liberado; nenhuma linha de assinatura.
  assert.ok(!extratoDoProfissional({ ...F.colecoes(db), profissionalId: F.P1, mes: '2026-10', assinatura }).linhas.some(l => l.tipo === 'assinatura'));
});

test('X03 analítico traz o id do profissional (D-106): homônimos não se fundem quando se agrupa pelo id', () => {
  const homonimos = [{ id: F.P1, nome: 'Ana' }, { id: F.P2, nome: 'Ana' }];
  const a = analitico(F.MES, homonimos);
  const porId = id => a.linhas.filter(l => l.profissionalId === id).reduce((s, l) => s + l.cotaParteProfissionalCentavos, 0);
  assert.deepEqual([porId(F.P1), porId(F.P2)], [980, 2786]);
  assert.ok(a.linhas.every(l => l.profissionalId === F.P1 || l.profissionalId === F.P2));
  // Controle negativo: pelo nome, os dois continuam fundidos (por isso o id é a chave).
  assert.equal(somaDe(a.linhas, 'Ana'), 980 + 2786);
});

// ---------- Vale e liquidação parcial (D-017, migration 010) ----------
// Saldo histórico de Ana = outubro 3.200 + novembro 1.604 = 4.804.
const pag = (id, tipo, valor, data, extra = {}) => ({ id, profissional_id: F.P1, tipo, valor_centavos: valor, data, ...extra });

test('X04 vale e liquidação parcial: vale 1.000 + pagamento 2.000 deixam 1.804 em aberto; etapas mostram aberto e pago', () => {
  const pagamentos = [pag('v1', 'vale', 1000, '2026-11-05'), pag('p1', 'pagamento', 2000, '2026-11-20', { referencia_mes: '2026-10' })];
  const s = computeSaldoComissao({ ...F.colecoes(db), pagamentos, profissionalId: F.P1 });
  assert.deepEqual([s.ganhoCentavos, s.valesCentavos, s.pagamentosCentavos, s.recebidoCentavos, s.saldoCentavos], [4804, 1000, 2000, 3000, 1804]);
  // D-137 (PR 5): o saldo vigente vem do ledger (aqui, o mesmo 1.804 lançado lá); o legado fica histórico.
  const g = computeGanhosLinhas({ ...F.colecoes(db), pagamentos, profissionalId: F.P1, mes: F.MES, saldoLedgerCentavos: 1804 });
  // D-106: o pagamento com referencia_mes 2026-10 é de outubro; em novembro fica só o vale (a linha de
  // pagamentos aparece zerada porque outubro, o mês anterior, tem pagamento).
  assert.deepEqual(linhasG(g), { servicos: 3800, produtos: 380, gorjetas: 624, estornos: -3200, vales: -1000, pagamentos: 0 });
  assert.equal(g.totalCentavos, 1604, 'vale e pagamento não mudam o ganho (adiantamento não é despesa nova)');
  assert.deepEqual(g.etapas.map(e => [e.codigo, e.valorCentavos, e.atual]), [['aberto', 1804, true], ['pago', 1000, false]]);
});

test('X05 referencia_mes decide o mês do pagamento (D-106): pagamento de outubro feito em novembro conta em outubro', () => {
  const pagamentos = [pag('v1', 'vale', 1000, '2026-11-05'), pag('p1', 'pagamento', 2000, '2026-11-20', { referencia_mes: '2026-10' })];
  const nov = computeGanhosLinhas({ ...F.colecoes(db), pagamentos, profissionalId: F.P1, mes: F.MES });
  const out = computeGanhosLinhas({ ...F.colecoes(db), pagamentos, profissionalId: F.P1, mes: '2026-10' });
  assert.equal(nov.liquidoCentavos, 1604 - 1000, 'novembro: só o vale');
  assert.equal(out.liquidoCentavos, 3200 - 2000, 'outubro recebe o pagamento que diz ser dele');
  // O estorno do pagamento segue o mês do pagamento (outubro), mesmo lançado em novembro.
  const comEstorno = pagamentos.concat([pag('x1', 'estorno', 2000, '2026-11-25', { estorna_id: 'p1' })]);
  assert.equal(computeGanhosLinhas({ ...F.colecoes(db), pagamentos: comEstorno, profissionalId: F.P1, mes: '2026-10' }).liquidoCentavos, 3200);
  assert.equal(computeGanhosLinhas({ ...F.colecoes(db), pagamentos: comEstorno, profissionalId: F.P1, mes: F.MES }).liquidoCentavos, 604);
  // O saldo vigente não vem mais das coleções legadas (D-137, PR 5): sem ledger informado, é desconhecido.
  assert.equal(nov.saldo.saldoCentavos, null);
  // Controle negativo: sem referencia_mes, o pagamento volta ao mês da data (novembro).
  const semRef = computeGanhosLinhas({ ...F.colecoes(db), pagamentos: pagamentos.map(({ referencia_mes, ...p }) => p), profissionalId: F.P1, mes: F.MES });
  assert.equal(semRef.liquidoCentavos, 1604 - 1000 - 2000);
});

test('X06 estorno de pagamento devolve ao saldo; vale acima do saldo deixa o saldo negativo e "em aberto" fica 0', () => {
  const pagamentos = [pag('v1', 'vale', 1000, '2026-11-05'), pag('p1', 'pagamento', 2000, '2026-11-20'), pag('x1', 'estorno', 2000, '2026-11-25', { estorna_id: 'p1' })];
  const s = computeSaldoComissao({ ...F.colecoes(db), pagamentos, profissionalId: F.P1 });
  assert.deepEqual([s.recebidoCentavos, s.saldoCentavos], [1000, 3804]);
  assert.equal(s.lancamentos.find(l => l.id === 'p1').estornado, true);
  const g = computeGanhosLinhas({ ...F.colecoes(db), pagamentos, profissionalId: F.P1, mes: F.MES });
  assert.equal(linhasG(g).estornoPagamentos, 2000);
  assert.equal(g.liquidoCentavos, 1604 - 1000 - 2000 + 2000);
  const adiantado = computeGanhosLinhas({ ...F.colecoes(db), pagamentos: [pag('v9', 'vale', 10000, '2026-11-26')], profissionalId: F.P1, mes: F.MES, saldoLedgerCentavos: 4804 - 10000 });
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
