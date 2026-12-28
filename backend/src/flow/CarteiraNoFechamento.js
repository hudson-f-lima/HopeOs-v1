// Carteira do cliente no fechamento da comanda (D-146): crédito usado, fiado e troco guardado saem na MESMA
// transação da venda.
//   payments[]  = só dinheiro que entrou para pagar a comanda;
//   carteira    = { resgateCentavos, fiadoCentavos, trocoCentavos, trocoFormaCode } ou null.
// O troco guardado não é venda: entra no caixa do dia como recebimento de carteira, com autor.
const { createAppError } = require('../errors');
const { exigirCreditoUsado } = require('./ClientAccountService');
const { FORMA_CREDITO, FORMA_FIADO, FORMAS_CARTEIRA, ehFormaCarteira, codigoReservado } = require('../engines/formasInternas');

const CAMPOS = ['resgateCentavos', 'fiadoCentavos', 'trocoCentavos', 'trocoFormaCode'];
// Teto do troco guardado numa comanda (D-147). Valor maior entra pelo Crédito avulso da ficha, com motivo.
const TROCO_MAX_CENTAVOS = 20000;
const MOTIVO_TROCO = 'Troco guardado na comanda';
const invalida = (message, field = 'carteira') => createAppError('CARTEIRA_INVALIDA', message, 422, { field });

// Normaliza o pedido. Ausente, null ou tudo zero = null (comanda sem carteira).
function normalizarCarteira(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw invalida('carteira deve ser um objeto ou null.');
  const extra = Object.keys(raw).find(k => !CAMPOS.includes(k));
  if (extra) throw invalida(`Campo desconhecido em carteira: ${extra}.`, extra);
  const valor = campo => {
    const v = raw[campo] ?? 0;
    if (!Number.isSafeInteger(v) || v < 0) throw invalida(`${campo} deve ser inteiro em centavos, a partir de zero.`, campo);
    return v;
  };
  const [resgateCentavos, fiadoCentavos, trocoCentavos] = ['resgateCentavos', 'fiadoCentavos', 'trocoCentavos'].map(valor);
  if (!resgateCentavos && !fiadoCentavos && !trocoCentavos) return null;
  if (fiadoCentavos && trocoCentavos) throw invalida('A mesma comanda não pode ficar fiada e guardar troco.');
  const forma = raw.trocoFormaCode ?? null;
  if (trocoCentavos && (typeof forma !== 'string' || !forma.trim() || codigoReservado(forma))) {
    throw invalida('Informe a forma em que o troco entrou.', 'trocoFormaCode');
  }
  return { resgateCentavos, fiadoCentavos, trocoCentavos, trocoFormaCode: trocoCentavos ? forma.trim() : null };
}

// Acrescenta as formas internas ao pedido já resolvido. A soma continua conferida pelo PaymentEngine.
function incluirCarteiraNoCheckout(resolved, carteira) {
  if (!carteira) return;
  if (carteira.trocoCentavos && !resolved.formasPagamento.some(f => f.code === carteira.trocoFormaCode && f.ativo !== false)) {
    throw createAppError('PAYMENT_METHOD_NOT_FOUND', `Forma do troco não encontrada: ${carteira.trocoFormaCode}`, 422, { formaCode: carteira.trocoFormaCode });
  }
  resolved.formasPagamento = [...resolved.formasPagamento.filter(f => !ehFormaCarteira(f.code)), ...FORMAS_CARTEIRA];
  resolved.payments = [
    ...(resolved.payments ?? []),
    ...(carteira.resgateCentavos ? [{ formaCode: FORMA_CREDITO, valorCentavos: carteira.resgateCentavos }] : []),
    ...(carteira.fiadoCentavos ? [{ formaCode: FORMA_FIADO, valorCentavos: carteira.fiadoCentavos }] : [])
  ];
}

// A gorjeta vai para o profissional no fechamento: ela tem de estar paga, só o serviço e o produto ficam fiados.
function resumoDaCarteira(carteira, { totalRecebidoCentavos, gorjetaBrutaCentavos = 0 }) {
  if (carteira.fiadoCentavos > totalRecebidoCentavos - gorjetaBrutaCentavos) {
    throw createAppError('GORJETA_FIADA', 'A gorjeta não pode ficar fiada: receba pelo menos o valor dela agora.', 422, { gorjetaCentavos: gorjetaBrutaCentavos });
  }
  return { ...carteira, recebidoCentavos: totalRecebidoCentavos - carteira.resgateCentavos - carteira.fiadoCentavos };
}

// Só leitura: recusa antes de gravar qualquer coisa. Quem decide de verdade é a transação, sob trava.
async function conferirCarteira(clientAccount, scope, { clienteId, carteira }) {
  if (carteira.trocoCentavos > TROCO_MAX_CENTAVOS) {
    throw createAppError('TROCO_ACIMA_DO_TETO', 'O troco guardado passa do limite por comanda. Confira o valor recebido; se estiver certo, devolva o troco e peça à recepção para registrar crédito avulso na ficha do cliente.', 422,
      { tetoCentavos: TROCO_MAX_CENTAVOS });
  }
  const conta = await clientAccount.getAccountSummary(scope, clienteId);
  if (BigInt(conta.total_available_cents) < BigInt(carteira.resgateCentavos)) {
    throw createAppError('INSUFFICIENT_WALLET_BALANCE', 'Saldo insuficiente na carteira para usar este valor de crédito.', 422,
      { disponivelCentavos: conta.total_available_cents });
  }
  if (carteira.fiadoCentavos) exigirCreditoUsado(BigInt(conta.total_available_cents) - BigInt(carteira.resgateCentavos));
  if (BigInt(conta.remaining_credit_limit_cents) < BigInt(carteira.fiadoCentavos)) {
    throw createAppError('CREDIT_LIMIT_EXCEEDED', 'O fiado passa do limite configurado para este cliente.', 422,
      { limiteRestanteCentavos: conta.remaining_credit_limit_cents });
  }
}

// Exige a transação do fechamento: qualquer recusa aqui desfaz a comanda junto.
async function lancarCarteiraNoFechamento(clientAccount, scope, { comandoId, clienteId, totalCentavos, carteira, actorId, data }, { tx }) {
  if (!tx) throw new Error('lancarCarteiraNoFechamento exige transação do fechamento.');
  const { resgateCentavos, fiadoCentavos, trocoCentavos, trocoFormaCode } = carteira;
  if (resgateCentavos) {
    await clientAccount.redeemFifo(scope, { cliente_id: clienteId, amount_cents: resgateCentavos, order_id: comandoId,
      idempotency_key: `comanda-resgate:${comandoId}`, actor_id: actorId }, { tx });
  }
  await clientAccount.applyCheckoutBalanceDelta(scope, { cliente_id: clienteId, order_id: comandoId, order_total_cents: totalCentavos,
    received_amount_cents: totalCentavos - resgateCentavos - fiadoCentavos, wallet_redeemed_cents: resgateCentavos,
    idempotency_key: `comanda:${comandoId}`, actor_id: actorId }, { tx });
  if (trocoCentavos) {
    await clientAccount.receiveCash(scope, { cliente_id: clienteId, operation_type: 'credit_deposit', amount_cents: trocoCentavos,
      forma_code: trocoFormaCode, data, reason: MOTIVO_TROCO, idempotency_key: `comanda-troco:${comandoId}`, actor_id: actorId, order_id: comandoId }, { tx });
  }
}

module.exports = { TROCO_MAX_CENTAVOS, normalizarCarteira, incluirCarteiraNoCheckout, resumoDaCarteira, conferirCarteira, lancarCarteiraNoFechamento };
