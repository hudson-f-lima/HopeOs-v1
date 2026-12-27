// Carteira do cliente no estorno da comanda (D-142, D-146). O crédito usado volta como crédito, o fiado em
// aberto é cancelado, o fiado já pago vira crédito e só o que entrou em dinheiro sai do caixa. Tudo por
// lançamento novo, ligado ao estorno, na mesma transação da RPC. Nada do que já foi lançado muda.
const { createAppError } = require('../errors');
const repo = require('../repositories/Onda05Repository');
const { FORMA_CREDITO, FORMA_FIADO, ehFormaCarteira, partesDaCarteira } = require('../engines/formasInternas');
const { saldoDaComanda, linhasDoEstorno } = require('../engines/EstornoEngine');

const MOTIVO = 'Estorno da comanda';
const TX = Object.freeze({ resgate: 'estorno_resgate', fiado: 'estorno_fiado', fiadoPago: 'estorno_fiado_pago', cashback: 'estorno_cashback', cashbackGasto: 'estorno_cashback_gasto' });
const LIVRE = 'free_credit_non_expiring';
const soma = (linhas, campo) => (linhas || []).reduce((s, l) => s + (Number(l[campo]) || 0), 0);
const somaCents = linhas => linhas.reduce((s, l) => s + BigInt(l.amount_cents), 0n);
const menor = (a, b) => (a < b ? a : b);
const naoNegativo = v => (v > 0n ? v : 0n);

// Alvo acumulado da D-142: componente × fração estornada, ao centavo mais próximo (meio para cima).
function alvo(componente, acumulado, total) {
  if (!(total > 0)) return 0;
  const [c, a, t] = [componente, Math.min(acumulado, total), total].map(BigInt);
  return Number((2n * c * a + t) / (2n * t));
}

// Quanto de cada forma volta neste estorno. O total é calculado pela RPC (tudo o que resta); no parcial a
// parte da carteira sai na proporção e o resto volta na forma em que o cliente pagou.
function planejarReembolsos({ pedido, ledger, produtos = [] }) {
  const { itens, pagamentos, estornos, estornoItens, estornoPagamentos } = ledger;
  const saldo = saldoDaComanda({ itens, pagamentos, estornos, estornoItens, estornoPagamentos });
  const disponivel = code => Math.max(0, saldo.porForma.find(f => f.formaCode === code)?.disponivelCentavos || 0);
  const valorItens = soma(linhasDoEstorno({ saldo, pedido, produtos }), 'valor');
  if (pedido.tipo === 'total') return { reembolsos: null, credito: disponivel(FORMA_CREDITO), fiado: disponivel(FORMA_FIADO), valorItens };

  const total = soma(pagamentos, 'valor_centavos');
  const acumulado = soma(estornoPagamentos, 'valor_centavos') + valorItens;
  const parte = code => {
    const usado = soma(pagamentos.filter(p => p.forma_code === code), 'valor_centavos');
    const devolvido = usado - disponivel(code);
    return Math.max(0, Math.min(disponivel(code), alvo(usado, acumulado, total) - devolvido));
  };
  let credito = Math.min(parte(FORMA_CREDITO), valorItens);
  let fiado = Math.min(parte(FORMA_FIADO), valorItens - credito);
  const reais = saldo.porForma.filter(f => !ehFormaCarteira(f.formaCode) && f.disponivelCentavos > 0);
  // Arredondamento: o que não cabe no dinheiro que resta volta pela carteira.
  let falta = valorItens - credito - fiado - soma(reais, 'disponivelCentavos');
  if (falta > 0) { const x = Math.min(falta, disponivel(FORMA_CREDITO) - credito); credito += x; falta -= x; }
  if (falta > 0) { const x = Math.min(falta, disponivel(FORMA_FIADO) - fiado); fiado += x; }
  const dinheiro = valorItens - credito - fiado;

  let emDinheiro = [];
  if (pedido.reembolsos) {
    if (pedido.reembolsos.some(r => ehFormaCarteira(r.formaCode)) || soma(pedido.reembolsos, 'valorCentavos') !== dinheiro) {
      throw createAppError('ESTORNO_REEMBOLSO_DIVERGENTE', `Nesta comanda, ${dinheiro} centavos voltam em dinheiro e o resto volta pela carteira do cliente.`, 422,
        { dinheiroCentavos: dinheiro, creditoCentavos: credito, fiadoCentavos: fiado });
    }
    emDinheiro = pedido.reembolsos;
  } else if (dinheiro > 0) {
    const formaCode = pedido.reembolsoForma || (reais.length === 1 ? reais[0].formaCode : null);
    if (!formaCode || ehFormaCarteira(formaCode)) throw createAppError('ESTORNO_FORMA_OBRIGATORIA', 'Informe a forma de pagamento do reembolso.', 422, { formas: reais });
    emDinheiro = [{ formaCode, valorCentavos: dinheiro }];
  }
  const reembolsos = [...emDinheiro, { formaCode: FORMA_CREDITO, valorCentavos: credito }, { formaCode: FORMA_FIADO, valorCentavos: fiado }]
    .filter(r => r.valorCentavos > 0).sort((a, b) => a.formaCode.localeCompare(b.formaCode));
  return { reembolsos, credito, fiado, valorItens };
}

// O fiado do cliente é um saldo só, da empresa: a quitação não diz qual comanda pagou. Por isso o estorno abate
// primeiro o que o cliente ainda deve e só o que passar disso volta como crédito (D-147). Crédito menos dívida dá
// o mesmo resultado em qualquer divisão, e o estorno não gera crédito enquanto há dívida.
function dividirFiado({ linhas, dividaAtual, comandoId, valor }) {
  if (valor <= 0n) return { aberto: 0n, pago: 0n };
  const divida = linhas.filter(l => l.bucket_type === 'debt_ledger');
  const desta = -somaCents(linhas.filter(l => l.order_id === comandoId && ['checkout_fiado', TX.fiado, TX.fiadoPago].includes(l.tx_type)));
  if (-somaCents(divida) !== dividaAtual || valor > desta) {
    throw createAppError('ESTORNO_FIADO_INDETERMINADO',
      'O fiado deste cliente não bate com os lançamentos. Nada foi estornado: avise o suporte.', 409);
  }
  const aberto = menor(valor, dividaAtual);
  return { aberto, pago: valor - aberto };
}

// Cashback que a venda gerou: cancela o que ainda está no lote. O que já foi gasto sai do crédito que o cliente
// ainda tiver e nunca vira fiado (D-148); aqui só se apura quanto do gasto cabe neste estorno, sem repetir o que
// um estorno parcial anterior já contou.
function apurarCashback({ linhasDaComanda, movimentosDoLote, ledger, pedido, valorItens, agora }) {
  const base = soma(ledger.itens, 'valor_liquido_centavos');
  const antes = soma(ledger.estornoItens, 'valor_liquido_centavos');
  return linhasDaComanda.filter(l => l.tx_type === 'off_peak_cashback' && BigInt(l.amount_cents) > 0n).map(lote => {
    const valor = Number(lote.amount_cents);
    const alvoAntes = BigInt(alvo(valor, antes, base));
    const parcela = BigInt(pedido.tipo === 'total' ? valor : alvo(valor, antes + valorItens, base)) - alvoAntes;
    const movimentos = movimentosDoLote(lote.id);
    const tirado = m => [TX.cashback, 'manual_adjust'].includes(m.tx_type); // saiu do cliente sem ele usar
    const gasto = -somaCents(movimentos.filter(m => !tirado(m)));
    const vencido = new Date(lote.expires_at).getTime() <= agora.getTime();
    const cancelar = vencido ? 0n : menor(naoNegativo(parcela), naoNegativo(BigInt(lote.amount_cents) + somaCents(movimentos)));
    const cancelado = -somaCents(movimentos.filter(tirado));
    const contado = alvoAcumulado => menor(naoNegativo(alvoAcumulado), naoNegativo(gasto));
    return { lote, cancelar, usado: contado(alvoAntes + parcela - cancelado - cancelar) - contado(alvoAntes - cancelado) };
  });
}

async function apurar({ tx, empresaId, comandoId, plano, pedido, ledger, agora }) {
  const linhasDaComanda = await repo.listWalletEntriesByOrder(tx, empresaId, comandoId);
  const clienteId = linhasDaComanda[0]?.cliente_id || null;
  const daVenda = tipo => linhasDaComanda.filter(l => l.tx_type === tipo);
  const semLancamento = () => createAppError('ESTORNO_CARTEIRA_DIVERGENTE', 'Os lançamentos da carteira não batem com a comanda. Nada foi estornado: avise o suporte.', 409);

  const devolvido = somaCents(daVenda(TX.resgate));
  if (-somaCents(daVenda('debit')) - devolvido < BigInt(plano.credito)) throw semLancamento();
  if (plano.fiado && !daVenda('checkout_fiado').length) throw semLancamento();

  let divida = { aberto: 0n, pago: 0n };
  if (plano.fiado) {
    const cliente = await repo.getClientReadOnly(tx, empresaId, clienteId);
    divida = dividirFiado({ linhas: await repo.listDebtEntriesByClient(tx, empresaId, clienteId), comandoId,
      dividaAtual: BigInt(cliente?.debt_balance_cents ?? 0), valor: BigInt(plano.fiado) });
  }
  const lotes = daVenda('off_peak_cashback').map(l => l.id);
  const movimentos = lotes.length ? await repo.listWalletEntriesByLots(tx, empresaId, lotes) : [];
  const cashback = apurarCashback({ linhasDaComanda, movimentosDoLote: id => movimentos.filter(m => m.reference_ledger_id === id), ledger, pedido, valorItens: plano.valorItens, agora });
  return { clienteId, linhasDaComanda, devolvido, divida, cashback };
}

// Antes da RPC, só leitura. Devolve null quando a comanda não tem carteira nem cashback.
async function prepararEstornoCarteira({ tx, onda05, empresaId, comandoId, pedido, ledger, produtos, agora }) {
  const internas = ledger.pagamentos.some(p => ehFormaCarteira(p.forma_code));
  if (internas && !onda05) throw createAppError('ONDA05_UNAVAILABLE', 'Serviço de contas financeiras indisponível.', 503);
  if (!tx) return { pedido, plano: null };
  const repetido = ledger.estornos.find(e => e.idempotency_key === pedido.idempotencyKey);
  if (repetido) {
    // Repetição: a RPC compara o pedido inteiro, então as partes saem do que ficou gravado, não de uma conta nova.
    if (!internas || pedido.tipo === 'total') return { pedido, plano: null };
    const reembolsos = ledger.estornoPagamentos.filter(p => p.estorno_id === repetido.id)
      .map(p => ({ formaCode: p.forma_code, valorCentavos: p.valor_centavos })).sort((a, b) => a.formaCode.localeCompare(b.formaCode));
    return { pedido: comReembolsos(pedido, reembolsos), plano: null };
  }
  if (ledger.estornos.some(e => e.tipo === 'total')) return { pedido, plano: null }; // a RPC responde ESTORNO_JA_TOTAL
  if (!internas) {
    const antigas = await repo.listWalletEntriesByOrder(tx, empresaId, comandoId);
    if (antigas.some(l => ['debit', 'checkout_fiado'].includes(l.tx_type))) {
      throw createAppError('ESTORNO_CARTEIRA_SEPARADA', 'Esta comanda foi fechada pelo app antigo, com crédito ou fiado lançado à parte. O estorno automático devolveria dinheiro que não entrou: avise o suporte.', 409);
    }
  }
  const plano = planejarReembolsos({ pedido, ledger, produtos });
  await apurar({ tx, empresaId, comandoId, plano, pedido, ledger, agora });
  return { pedido: internas && plano.reembolsos ? comReembolsos(pedido, plano.reembolsos) : pedido, plano };
}

// O pedido original segue junto para que a mesma chave com outro reembolso continue sendo recusada.
function comReembolsos(pedido, reembolsos) {
  const { reembolsos: pedidos, ...resto } = pedido;
  return { ...resto, ...(pedidos ? { reembolsosPedidos: pedidos } : {}), ...(reembolsos.length ? { reembolsos } : {}) };
}

// Depois da RPC, sob as travas da carteira: apura de novo e lança.
async function lancarEstornoCarteira({ tx, onda05, scope, comandoId, pedido, plano, ledger, estorno, actorId, agora }) {
  if (!plano || !estorno?.estornoId || estorno.idempotent) return null;
  const empresaId = scope.empresa_id;
  const estornoId = estorno.estornoId;
  const existentes = await repo.listWalletEntriesByOrder(tx, empresaId, comandoId);
  if (!existentes.length) return null;
  await repo.lockScope(tx, scope);
  const cliente = await repo.getClientForUpdate(tx, empresaId, existentes[0].cliente_id);
  if (!cliente) throw createAppError('CLIENT_NOT_FOUND', 'Cliente não encontrado.', 404);
  const { clienteId, linhasDaComanda, devolvido, divida, cashback } = await apurar({ tx, empresaId, comandoId, plano, pedido, ledger, agora });
  const unidade = linha => ({ empresa_id: empresaId, unidade_id: linha.unidade_id });
  const lancar = (linha, record) => onda05.ledger.append(unidade(linha), [{ table: 'client_wallet_ledger', record: {
    cliente_id: clienteId, order_id: comandoId, expires_at: null, created_by_user_id: actorId, reason: MOTIVO, ...record } }], { tx });

  let cancelado = 0n;
  for (const { lote, cancelar } of cashback) {
    if (cancelar <= 0n) continue;
    await onda05.ledger.spendWallet(unidade(lote), { cliente_id: clienteId, amount_cents: cancelar.toString(), order_id: comandoId, tx_type: TX.cashback,
      idempotency_key: `estorno-cashback/${estornoId}/${lote.id}`, created_by_user_id: actorId, reason: MOTIVO, reference_ledger_id: lote.id }, { tx });
    cancelado += cancelar;
  }

  // Crédito usado: volta para o mesmo tipo e validade do lote de onde saiu; se já venceu, volta como crédito livre.
  let pular = devolvido;
  let falta = BigInt(plano.credito);
  const debitos = linhasDaComanda.filter(l => l.tx_type === 'debit').sort((a, b) => (BigInt(a.lot_sequence) < BigInt(b.lot_sequence) ? -1 : 1));
  for (const debito of debitos) {
    const usado = -BigInt(debito.amount_cents);
    const jaVoltou = menor(pular, usado);
    pular -= jaVoltou;
    const volta = menor(usado - jaVoltou, falta);
    if (volta <= 0n) continue;
    falta -= volta;
    const valida = debito.bucket_type === 'cashback_expiring' && new Date(debito.expires_at).getTime() > agora.getTime();
    await lancar(debito, { tx_type: TX.resgate, bucket_type: valida ? debito.bucket_type : LIVRE, amount_cents: volta.toString(),
      expires_at: valida ? new Date(debito.expires_at).toISOString() : null, idempotency_key: `estorno-resgate/${estornoId}/${debito.id}` });
  }

  const doFiado = linhasDaComanda.find(l => l.tx_type === 'checkout_fiado');
  if (divida.aberto > 0n) await lancar(doFiado, { tx_type: TX.fiado, bucket_type: 'debt_ledger', amount_cents: divida.aberto.toString(), idempotency_key: `estorno-fiado/${estornoId}` });
  if (divida.pago > 0n) await lancar(doFiado, { tx_type: TX.fiadoPago, bucket_type: LIVRE, amount_cents: divida.pago.toString(), idempotency_key: `estorno-fiado-pago/${estornoId}` });

  // Cashback já gasto: por último, para alcançar também o crédito que este estorno devolveu. Sai primeiro o que
  // vence, depois o crédito livre, só até o que existir na unidade do lote.
  let descontado = 0n;
  for (const { lote, usado } of cashback) {
    if (usado <= 0n) continue;
    const credito = (await tx.ledger.availableCredits(unidade(lote), clienteId, agora)).reduce((s, c) => s + BigInt(c.available), 0n);
    const valor = menor(usado, naoNegativo(credito));
    if (valor <= 0n) continue;
    await onda05.ledger.spendWallet(unidade(lote), { cliente_id: clienteId, amount_cents: valor.toString(), order_id: comandoId, tx_type: TX.cashbackGasto,
      idempotency_key: `estorno-cashback-gasto/${estornoId}/${lote.id}`, created_by_user_id: actorId, reason: MOTIVO }, { tx });
    descontado += valor;
  }

  const carteira = BigInt(cliente.wallet_balance_cents ?? 0) + BigInt(plano.credito) + divida.pago - cancelado - descontado;
  if (plano.credito || plano.fiado || cancelado > 0n || descontado > 0n) {
    await repo.updateClientWalletState(tx, empresaId, clienteId, {
      wallet_balance_cents: naoNegativo(carteira).toString(),
      debt_balance_cents: naoNegativo(BigInt(cliente.debt_balance_cents ?? 0) - divida.aberto).toString()
    });
  }
  const jaUsado = cashback.reduce((s, c) => s + c.usado, 0n);
  if (plano.credito || plano.fiado || cancelado > 0n || jaUsado > 0n) {
    await tx.appendEvent({
      empresa_id: empresaId, unidade_id: scope.unidade_id, event_type: 'carteira.estorno_comanda_lancado', aggregate_type: 'comandos', aggregate_id: comandoId,
      payload_json: { comando_id: comandoId, estorno_id: estornoId, cliente_id: clienteId, credito_devolvido_cents: String(plano.credito),
        fiado_cancelado_cents: divida.aberto.toString(), fiado_pago_credito_cents: divida.pago.toString(),
        cashback_cancelado_cents: cancelado.toString(), cashback_ja_usado_cents: jaUsado.toString(), cashback_descontado_cents: descontado.toString() },
      idempotency_key: `carteira-estorno-comanda/${estornoId}`
    });
  }
  return { fiadoPago: Number(divida.pago), cashbackCancelado: Number(cancelado), cashbackJaUsado: Number(jaUsado), cashbackDescontado: Number(descontado) };
}

// O que o estorno fez, para a tela. Na repetição, o que saiu da carteira vem dos lançamentos gravados.
async function resumoDoEstorno({ tx, empresaId, comandoId, estorno, lancado }) {
  const partes = partesDaCarteira((estorno.reembolsos || []).map(r => ({ forma_code: r.formaCode, valor_centavos: r.valorCentavos })));
  let l = lancado;
  if (!l && estorno.idempotent && tx) {
    const linhas = await repo.listWalletEntriesByOrder(tx, empresaId, comandoId);
    const doEstorno = (tipo, prefixo) => Number(somaCents(linhas.filter(x => x.tx_type === tipo && String(x.idempotency_key).includes(`${prefixo}/${estorno.estornoId}`))));
    l = { fiadoPago: doEstorno(TX.fiadoPago, 'estorno-fiado-pago'), cashbackCancelado: -doEstorno(TX.cashback, 'estorno-cashback'),
      cashbackJaUsado: null, cashbackDescontado: -doEstorno(TX.cashbackGasto, 'estorno-cashback-gasto') };
  }
  l ??= { fiadoPago: 0, cashbackCancelado: 0, cashbackJaUsado: 0, cashbackDescontado: 0 };
  return {
    dinheiroDevolvidoCentavos: Number(estorno.reembolsoCentavos || 0) - partes.totalCentavos,
    creditoDevolvidoCentavos: partes.creditoUsadoCentavos,
    fiadoCanceladoCentavos: partes.fiadoCentavos - l.fiadoPago,
    fiadoPagoViraCreditoCentavos: l.fiadoPago,
    cashbackCanceladoCentavos: l.cashbackCancelado,
    cashbackJaUsadoCentavos: l.cashbackJaUsado,
    cashbackDescontadoCentavos: l.cashbackDescontado
  };
}

module.exports = { prepararEstornoCarteira, lancarEstornoCarteira, resumoDoEstorno, planejarReembolsos, dividirFiado, alvo };
