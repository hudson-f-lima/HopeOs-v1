'use strict';
// HOPE-KARDEX-01: prova do contrato de leitura com fixtures sintéticas. Relógio injetado.
process.env.SUPABASE_URL ||= 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY ||= 'gate';

const test = require('node:test');
const assert = require('node:assert/strict');
const { installMemoryBackend } = require('../../backend/src/dev/memoryBackend');
const { SupabaseRepository } = require('../../backend/src/repositories/SupabaseRepository');
const { lerKardex } = require('./kardex.cjs');

const EA = 'e0000000-0000-4000-8000-00000000000a';
const EB = 'e0000000-0000-4000-8000-00000000000b';
const prd = n => `d0000000-0000-4000-8000-00000000000${n}`;
const uid = n => `a0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const t = seg => `2026-12-01T10:00:${seg}+00:00`;
const agora = () => new Date('2026-12-02T12:00:00.000Z');
const mov = (n, produto, tipo, quantidade, antes, depois, criado, extra = {}) => ({ id: uid(n), empresa_id: EA, produto_id: produto, tipo, quantidade, saldo_anterior: antes, saldo_posterior: depois, custo_unitario_centavos: 0, created_at: criado, ...extra });

const db = installMemoryBackend({
  produtos: [...[1, 2, 3, 4].map(n => ({ id: prd(n), empresa_id: EA })), { id: prd(9), empresa_id: EB }],
  produto_estoque_movimentos: [
    // P1: entrada, venda e devolução vinculadas
    mov(1, prd(1), 'entrada', 10, 0, 10, t('01'), { custo_unitario_centavos: 500 }),
    mov(2, prd(1), 'venda', 3, 10, 7, t('02'), { comando_id: uid(90), comando_item_id: uid(91) }),
    mov(3, prd(1), 'devolucao', 1, 7, 8, t('03'), { comando_id: uid(90), comando_item_id: uid(91), custo_unitario_centavos: null }),
    // P2: mesmo instante (uma comanda, dois itens do mesmo produto); ids na ordem inversa da cadeia
    mov(10, prd(2), 'entrada', 9, 0, 9, t('01')),
    mov(12, prd(2), 'venda', 2, 9, 7, t('05')),
    mov(11, prd(2), 'venda', 3, 7, 4, t('05')),
    mov(13, prd(2), 'perda', 1, 4, 3, t('05.5')),
    // P3: saldo de abertura, quebra entre linhas, aritmética errada e custo negativo
    mov(20, prd(3), 'ajuste', 1, 5, 6, t('01'), { custo_unitario_centavos: -1 }),
    mov(21, prd(3), 'venda', 1, 9, 8, t('02')),
    mov(22, prd(3), 'venda', 2, 8, 7, t('03')),
    // Outra empresa com o mesmo produto_id: não pode vazar
    { ...mov(30, prd(1), 'perda', 8, 8, 0, t('04')), empresa_id: EB },
    mov(31, prd(9), 'entrada', 1, 0, 1, t('01'), { empresa_id: EB })
  ]
});
const repo = new SupabaseRepository(EA);
const ler = (produtoId, extra = {}) => lerKardex({ repo, produtoId, agora, ...extra });
const resumo = r => r.itens.map(i => [i.tipo, i.saldoAnterior, i.saldoPosterior, i.continuidade]);

test('K01 entrada, saída e devolução: lançamentos próprios, ligados à comanda, sem estornoId inventado', async () => {
  const r = await ler(prd(1));
  assert.deepEqual(resumo(r), [['entrada', 0, 10, 'inicial'], ['venda', 10, 7, 'ok'], ['devolucao', 7, 8, 'ok']]);
  assert.deepEqual([r.itens[2].comandoId, r.itens[2].comandoItemId], [uid(90), uid(91)]);
  assert.ok(r.itens.every(i => i.saldoConfere && !('estornoId' in i)));
  assert.equal(r.proximoCursor, null);
});

test('K02 empate de instante: paginação de 1 em 1 reproduz a cadeia sem falsa quebra, repetição ou perda', async () => {
  const todos = [];
  let cursor;
  do {
    const r = await ler(prd(2), { limite: 1, cursor });
    todos.push(...r.itens);
    cursor = r.proximoCursor;
  } while (cursor);
  assert.deepEqual(todos.map(i => i.id), [uid(10), uid(12), uid(11), uid(13)]);
  assert.deepEqual(todos.map(i => i.continuidade), ['inicial', 'ok', 'ok', 'ok']);
});

test('K03 corte: lançamento posterior à primeira página não entra nas seguintes', async () => {
  const p1 = await ler(prd(2), { limite: 2 });
  db.produto_estoque_movimentos.push(mov(14, prd(2), 'entrada', 5, 3, 8, '2026-12-02T12:00:00.000001+00:00'));
  const p2 = await ler(prd(2), { limite: 10, cursor: p1.proximoCursor, agora: () => new Date('2026-12-03T00:00:00Z') });
  assert.equal(p2.corte, p1.corte);
  assert.deepEqual(p2.itens.map(i => i.id), [uid(11), uid(13)]);
  db.produto_estoque_movimentos.pop();
});

test('K04 cursor ou limite inválido é recusado', async () => {
  const { proximoCursor } = await ler(prd(2), { limite: 1 });
  const forjar = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const ruins = ['lixo', '', forjar(null), forjar({}), forjar({ c: 'ontem', u: uid(10) }), forjar({ c: agora().toISOString(), u: uid(999) })];
  for (const cursor of ruins) await assert.rejects(ler(prd(2), { cursor }), { code: 'INVALID_CURSOR' }, `cursor ${cursor}`);
  await assert.rejects(ler(prd(1), { cursor: proximoCursor }), { code: 'INVALID_CURSOR' }, 'cursor de outro produto');
  for (const limite of [0, 101, 1.5, 'x']) await assert.rejects(ler(prd(2), { limite }), { code: 'INVALID_FIELD' });
});

test('K05 quebra é explícita e os valores gravados não mudam; abertura não zero não é quebra', async () => {
  const { itens } = await ler(prd(3));
  assert.deepEqual(resumo({ itens }), [['ajuste', 5, 6, 'inicial'], ['venda', 9, 8, 'quebra'], ['venda', 8, 7, 'ok']]);
  assert.equal(itens[1].saldoEsperado, 6);
  assert.deepEqual(itens.map(i => i.saldoConfere), [true, true, false]);
});

test('K06 custo ausente, zero ou negativo é desconhecido (null)', async () => {
  const custos = async p => (await ler(p)).itens.map(i => i.custoUnitarioCentavos);
  assert.deepEqual(await custos(prd(1)), [500, null, null]);
  assert.deepEqual(await custos(prd(3)), [null, null, null]);
});

test('K07 isolamento: produto de outra empresa é 404 e linha estranha não aparece', async () => {
  await assert.rejects(ler(prd(9)), { code: 'PRODUCT_NOT_FOUND', statusCode: 404 });
  assert.equal((await ler(prd(1))).itens.length, 3);
  assert.deepEqual((await ler(prd(4))).itens, []);
});

test('K08 nenhuma escrita', async () => {
  const escritas = ['insert', 'update', 'updateScoped', 'upsert', 'delete', 'adjustProdutoEstoque'].filter(m => typeof repo[m] === 'function');
  assert.ok(escritas.includes('insert'));
  for (const m of escritas) repo[m] = () => assert.fail(`escrita: ${m}`);
  const antes = JSON.stringify(db);
  const r = await ler(prd(1), { limite: 1 });
  await ler(prd(1), { cursor: r.proximoCursor });
  assert.equal(JSON.stringify(db), antes);
  for (const m of escritas) delete repo[m];
});

test('K09 created_at ausente ou ilegível falha alto em vez de sumir com o lançamento', async () => {
  db.produto_estoque_movimentos.push(mov(40, prd(4), 'entrada', 1, 0, 1, undefined));
  await assert.rejects(ler(prd(4)), { code: 'STOCK_LEDGER_UNREADABLE' });
  db.produto_estoque_movimentos.pop();
});

test('K10 empate: a cabeça da cadeia vem antes do elo do meio; o saldo corrente decide entre duas cabeças', async () => {
  const ordemDe = async linhas => {
    const base = db.produto_estoque_movimentos.length;
    db.produto_estoque_movimentos.push(...linhas.map(([n, antes, depois, seg]) => mov(n, prd(4), depois > antes ? 'entrada' : 'venda', Math.abs(depois - antes), antes, depois, t(seg))));
    const { itens } = await ler(prd(4));
    db.produto_estoque_movimentos.splice(base);
    return itens.map(i => i.id);
  };
  // saldo corrente 8 casa com o elo do meio (8>7), mas a transação começa em 10>9
  assert.deepEqual(await ordemDe([[50, 0, 8, '01'], [51, 8, 7, '02'], [52, 10, 9, '02'], [53, 9, 8, '02']]), [uid(50), uid(52), uid(53), uid(51)]);
  // empate já nos primeiros lançamentos do produto, ids na ordem inversa
  assert.deepEqual(await ordemDe([[61, 7, 4, '01'], [62, 9, 7, '01']]), [uid(62), uid(61)]);
  // duas cabeças no mesmo instante: vale a que continua o saldo, não a de menor id
  assert.deepEqual(await ordemDe([[70, 0, 8, '01'], [71, 5, 4, '02'], [72, 8, 7, '02']]), [uid(70), uid(72), uid(71)]);
  // sem relação de saldo: desempata por id, qualquer que seja a ordem em que o banco devolve
  assert.deepEqual(await ordemDe([[81, 3, 2, '01'], [80, 6, 5, '01']]), [uid(80), uid(81)]);
});
