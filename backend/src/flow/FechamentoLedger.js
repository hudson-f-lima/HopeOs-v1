// Hotfix H: o fechamento da comanda lança a cota-parte (partner_quota) e a gorjeta
// (order_tips + tip_exempt) no professional_wallet_ledger na MESMA transação da RPC.
// Antes isso dependia de uma 2ª chamada do navegador (/contas/checkout/ecossistema),
// condicionada a cliente/carteira; comanda avulsa nunca chegava ao ledger (D-137).
//
// Fonte: o que a RPC gravou (comando_itens.comissao_centavos e comando_gorjetas.valor_liquido_centavos).
// O legado continua sendo gravado e lido (saldo, relatórios, estorno); aqui só se espelha.
// Chaves determinísticas: replay do fechamento ou da rota ecossistema não duplica.
const repo = require('../repositories/Onda05Repository');
const { createAppError } = require('../errors');

const chaveComissao = (comandoId, itemId) => `eco-comm:${comandoId}:${itemId}`;
const chaveGorjeta = (comandoId, gorjetaId) => `close-tip:${comandoId}:${gorjetaId}`;

function inteiroPositivo(v) {
  const n = Number(v || 0);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

async function lancarComissoes(professionalAccount, scope, comandoId, itens, tx) {
  let lancadas = 0;
  for (const it of itens) {
    const valor = inteiroPositivo(it.comissao_centavos);
    if (!it.profissional_id || !valor) continue;
    const r = await professionalAccount.postLedgerEntry(scope, {
      professional_id: it.profissional_id,
      source_type: 'comando_item',
      source_id: it.id,
      gross_cents: String(valor),
      gateway_fee_cents: '0',
      supply_cost_cents: '0',
      net_cents: String(valor),
      status: 'posted',
      tax_classification: 'partner_quota',
      idempotency_key: chaveComissao(comandoId, it.id)
    }, { tx });
    if (!r.idempotent) lancadas += 1;
  }
  return lancadas;
}

async function lancarGorjetas(professionalAccount, scope, comandoId, gorjetas, tx) {
  const tips = gorjetas
    .filter(g => g.profissional_id && inteiroPositivo(g.valor_liquido_centavos))
    .map(g => ({ professional_id: g.profissional_id, amount_cents: String(inteiroPositivo(g.valor_liquido_centavos)), idempotency_key: chaveGorjeta(comandoId, g.id) }));
  if (!tips.length) return null;
  // Comanda anterior ao Hotfix H cuja gorjeta já entrou pela rota ecossistema: não lança de novo.
  const existentes = await repo.listOrderTips(tx, scope, { order_id: comandoId });
  const nossas = new Set(tips.map(t => t.idempotency_key));
  if (existentes.some(t => !nossas.has(t.idempotency_key))) return { order_id: comandoId, jaLancadas: true };
  return professionalAccount.recordOrderTips(scope, { order_id: comandoId, tips }, { tx });
}

// Exige tx aberta pelo chamador: é ela que torna fechamento + ledger atômicos.
async function lancarFechamentoNoLedger({ professionalAccount }, scope, comandoId, { tx }) {
  if (!tx) throw new Error('lancarFechamentoNoLedger exige transação do fechamento.');
  const itens = await repo.listOrderItems(tx, scope.empresa_id, comandoId);
  const gorjetas = await repo.listLegacyOrderTips(tx, scope.empresa_id, comandoId);
  const comissoesLancadas = await lancarComissoes(professionalAccount, scope, comandoId, itens, tx);
  const gorjetasRes = await lancarGorjetas(professionalAccount, scope, comandoId, gorjetas, tx);
  return { comandoId, comissoesLancadas, gorjetas: gorjetasRes };
}

// Modo memória (dev-memory-api e gates): o fluxo financeiro tem estado próprio. Espelha a comanda
// recém-gravada antes de lançar; a escrita no ledger em memória só é efetivada se tudo der certo.
function espelharComandaNaMemoria(tx, { comando, itens = [], gorjetas = [] }) {
  if (!tx.state || !comando) return;
  const merge = (tabela, linhas, padrao = {}) => {
    tx.state[tabela] ??= [];
    const ids = new Set(tx.state[tabela].map(r => r.id));
    for (const l of linhas) if (!ids.has(l.id)) tx.state[tabela].push({ ...padrao, ...l });
  };
  merge('comandos', [comando], { tips_total_cents: '0', received_amount_cents: '0', balance_delta_cents: '0', cashback_generated_cents: '0' });
  merge('comando_itens', itens);
  merge('comando_gorjetas', gorjetas);
}

// PR 5: o mesmo espelho para as linhas do estorno (memória), antes de lançar a compensação.
function espelharEstornoNaMemoria(tx, { estornos = [], itensComanda = [], estornoItens = [], estornoGorjetas = [] }) {
  if (!tx.state) return;
  for (const [tabela, linhas] of [['comanda_estornos', estornos], ['comando_itens', itensComanda], ['comanda_estorno_itens', estornoItens], ['comanda_estorno_gorjetas', estornoGorjetas]]) {
    tx.state[tabela] ??= [];
    const ids = new Set(tx.state[tabela].map(r => r.id));
    for (const l of linhas) if (!ids.has(l.id)) tx.state[tabela].push({ ...l });
  }
}

// Fechamento + ledger numa transação só do store financeiro. No Postgres, persistir recebe
// tx.client e a RPC roda no mesmo BEGIN; qualquer erro em lancar devolve tudo (ROLLBACK).
async function fecharComLedger(store, { persistir, lancar }) {
  return store.transaction(async tx => {
    const fechado = await persistir(tx);
    await lancar(tx, fechado);
    return fechado;
  });
}

// Mesmo critério de resolverEscopoUnidade (financeiroOps): unidade só da sessão, nunca do corpo.
// Recusa ANTES da RPC: sem unidade não há ledger, e sem ledger não se fecha (nada fica parcial).
function escopoDoFechamento(auth) {
  const empresaId = auth && auth.empresa_id;
  const permitidas = Array.isArray(auth && auth.unit_ids) ? auth.unit_ids : [];
  const unidadeId = (auth && auth.unit_id) || (permitidas.length === 1 ? permitidas[0] : null);
  if (!empresaId || !unidadeId || !permitidas.includes(unidadeId)) {
    throw createAppError('UNIT_REQUIRED', 'Selecione uma unidade autorizada.', 403);
  }
  return { empresa_id: empresaId, unidade_id: unidadeId };
}

module.exports = { espelharEstornoNaMemoria, fecharComLedger, lancarFechamentoNoLedger, lancarComissoes, espelharComandaNaMemoria, escopoDoFechamento, chaveComissao, chaveGorjeta };
