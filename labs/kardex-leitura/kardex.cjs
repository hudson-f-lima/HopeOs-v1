'use strict';
// HOPE-KARDEX-01: referência do contrato de leitura (docs/planning/KARDEX_LEITURA_SPEC_DRAFT.md).
// Laboratório: nenhum arquivo do produto importa isto. Só lê.
const { createAppError } = require('../../backend/src/errors');

// Sinal de cada tipo sobre o saldo (002, 006, 009: ajuste só soma).
const SINAL = { entrada: 1, devolucao: 1, ajuste: 1, venda: -1, perda: -1 };

// Instante UTC com microssegundos, comparável como texto (Date perderia os microssegundos).
function instante(valor) {
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(?:Z|\+00:00)$/.exec(String(valor));
  return m ? `${m[1]}.${(m[2] || '').padEnd(6, '0')}` : null;
}

const cursorInvalido = () => createAppError('INVALID_CURSOR', 'Cursor inválido.', 422);

function abrirCursor(cursor) {
  let dados;
  try { dados = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch { throw cursorInvalido(); }
  if (!dados || !instante(dados.c) || typeof dados.u !== 'string') throw cursorInvalido();
  return dados;
}

// Ordem: instante; no mesmo instante, primeiro as cabeças de cadeia (nenhuma outra linha do empate termina
// no seu saldo_anterior), preferindo a que continua o saldo corrente; por fim id.
// O banco não grava sequência: linhas da mesma transação têm o mesmo created_at.
function ordenar(linhas) {
  const resto = [...linhas].sort((a, b) => instante(a.created_at).localeCompare(instante(b.created_at)) || String(a.id).localeCompare(String(b.id)));
  const ordem = [];
  let saldo = null;
  while (resto.length) {
    const empate = resto.filter(l => instante(l.created_at) === instante(resto[0].created_at));
    const cabecas = empate.filter(l => !empate.some(o => o !== l && o.saldo_posterior === l.saldo_anterior));
    const candidatas = cabecas.length ? cabecas : empate;
    const proxima = candidatas.find(l => l.saldo_anterior === saldo) || candidatas[0];
    resto.splice(resto.indexOf(proxima), 1);
    ordem.push(proxima);
    saldo = proxima.saldo_posterior;
  }
  return ordem;
}

function item(linha, anterior) {
  const custo = linha.custo_unitario_centavos;
  const continuidade = !anterior ? 'inicial' : anterior.saldo_posterior === linha.saldo_anterior ? 'ok' : 'quebra';
  return {
    id: linha.id, criadoEm: linha.created_at, tipo: linha.tipo, quantidade: linha.quantidade,
    saldoAnterior: linha.saldo_anterior, saldoPosterior: linha.saldo_posterior, continuidade,
    ...(continuidade === 'quebra' ? { saldoEsperado: anterior.saldo_posterior } : {}),
    saldoConfere: linha.saldo_posterior - linha.saldo_anterior === SINAL[linha.tipo] * linha.quantidade,
    custoUnitarioCentavos: Number.isInteger(custo) && custo > 0 ? custo : null,
    comandoId: linha.comando_id ?? null, comandoItemId: linha.comando_item_id ?? null, motivo: linha.motivo ?? null
  };
}

// `repo` já nasce com a empresa de req.auth; `produtoId` já validado como UUID pela rota.
async function lerKardex({ repo, produtoId, limite = 50, cursor, agora }) {
  if (!Number.isInteger(limite) || limite < 1 || limite > 100) throw createAppError('INVALID_FIELD', 'limite deve ser inteiro de 1 a 100.', 422, { field: 'limite' });
  const posicao = cursor === undefined ? null : abrirCursor(cursor);
  if (!await repo.getByIdScoped('produtos', produtoId)) throw createAppError('PRODUCT_NOT_FOUND', 'Produto não encontrado.', 404, { id: produtoId });
  const corte = posicao ? posicao.c : agora().toISOString();
  const linhas = await repo.list('produto_estoque_movimentos', { empresa_id: repo.empresaId, produto_id: produtoId });
  if (linhas.some(l => !instante(l.created_at))) throw createAppError('STOCK_LEDGER_UNREADABLE', 'Lançamento de estoque sem data legível.', 500);
  const ordem = ordenar(linhas.filter(l => instante(l.created_at) <= instante(corte)));
  const inicio = posicao ? ordem.findIndex(l => l.id === posicao.u) + 1 : 0;
  if (posicao && !inicio) throw cursorInvalido();
  const fim = inicio + limite;
  return {
    corte,
    itens: ordem.slice(inicio, fim).map((l, i) => item(l, ordem[inicio + i - 1])),
    proximoCursor: fim < ordem.length ? Buffer.from(JSON.stringify({ c: corte, u: ordem[fim - 1].id })).toString('base64url') : null
  };
}

module.exports = { lerKardex };
