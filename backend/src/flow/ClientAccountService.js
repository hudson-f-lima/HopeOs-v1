const { createAppError } = require('../errors');
const repo = require('../repositories/Onda05Repository');

function cents(value, field = 'valor') {
  if (typeof value === 'bigint') return value;
  if (Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?\d{1,19}$/.test(value.trim())) return BigInt(value.trim());
  throw createAppError('INVALID_INTEGER_CENTS', `${field} deve ser inteiro em centavos.`, 422, { field });
}

function nonNeg(value, field) {
  const n = cents(value ?? 0, field);
  if (n < 0n) throw createAppError('NEGATIVE_AMOUNT_NOT_ALLOWED', `${field} não pode ser negativo.`, 422, { field });
  return n;
}

function requireScope(scope) {
  if (!scope?.empresa_id || !scope?.unidade_id) {
    throw createAppError('ESCOPO_OBRIGATORIO', 'empresa_id e unidade_id são obrigatórios.', 422);
  }
}

// Fiado só depois que o crédito do cliente nesta unidade acaba (D-153). Crédito vencido não conta.
function exigirCreditoUsado(sobraCentavos) {
  if (sobraCentavos > 0n) {
    throw createAppError('CREDITO_DISPONIVEL', 'O cliente ainda tem crédito nesta unidade. Use o crédito antes de deixar fiado.', 422,
      { disponivelCentavos: sobraCentavos.toString() });
  }
}

class ClientAccountService {
  constructor({ store, ledger, clock = Date.now }) {
    this.store = store;
    this.ledger = ledger;
    this.clock = clock;
  }

  async getAccountSummary(scope, clienteId, { now, tx, comVersaoDoLimite = false } = {}) {
    requireScope(scope);
    if (!clienteId) throw createAppError('CLIENT_REQUIRED', 'clienteId obrigatório.', 422);
    // Consulta: leitura pura (sem FOR UPDATE), em transação somente leitura quando o store oferece.
    if (!tx) {
      const run = t => this.getAccountSummary(scope, clienteId, { now, tx: t, comVersaoDoLimite });
      return typeof this.store.readOnly === 'function' ? this.store.readOnly(run) : this.store.transaction(run);
    }

    const client = await repo.getClientReadOnly(tx, scope.empresa_id, clienteId);
    if (!client) throw createAppError('CLIENT_NOT_FOUND', 'Cliente não encontrado.', 404);

    const refDate = new Date(now ?? this.clock());
    const credits = await tx.ledger.availableCredits(scope, clienteId, refDate);
    const entries = await tx.ledger.recentClientEntries(scope, clienteId);

    let expiringTotal = 0n;
    let freeTotal = 0n;
    const expiringLots = [];
    for (const lot of credits) {
      const avail = nonNeg(lot.available, 'available');
      if (lot.bucket_type === 'cashback_expiring') {
        expiringTotal += avail;
        expiringLots.push({ id: lot.id, available_cents: avail.toString(), expires_at: lot.expires_at, created_at: lot.created_at });
      } else {
        freeTotal += avail;
      }
    }

    const debt = nonNeg(client.debt_balance_cents ?? 0, 'debt_balance_cents');
    const limit = nonNeg(client.credit_limit_cents ?? 0, 'credit_limit_cents');
    const remainingLimit = limit > debt ? limit - debt : 0n;

    return {
      cliente_id: client.id,
      nome: client.nome || null,
      unidade_id: scope.unidade_id,
      expiring_cashback_cents: expiringTotal.toString(),
      free_credit_cents: freeTotal.toString(),
      total_available_cents: (expiringTotal + freeTotal).toString(),
      debt_balance_cents: debt.toString(),
      credit_limit_cents: limit.toString(),
      remaining_credit_limit_cents: remainingLimit.toString(),
      ...(comVersaoDoLimite ? { credit_limit_version: await repo.countCreditLimitChanges(tx, scope.empresa_id, client.id) } : {}),
      avg_return_cycle_days: client.avg_return_cycle_days ?? null,
      expiring_lots: expiringLots,
      entries
    };
  }

  async simulateRedemption(scope, { cliente_id, amount_cents, order_total_cents = null, now }, { tx } = {}) {
    requireScope(scope);
    if (!cliente_id) throw createAppError('CLIENT_REQUIRED', 'clienteId obrigatório.', 422);
    const requested = nonNeg(amount_cents, 'amount_cents');
    // Simulação: leitura pura (sem FOR UPDATE), em transação somente leitura quando o store oferece.
    if (!tx) {
      const run = t => this.simulateRedemption(scope, { cliente_id, amount_cents, order_total_cents, now }, { tx: t });
      return typeof this.store.readOnly === 'function' ? this.store.readOnly(run) : this.store.transaction(run);
    }

    const client = await repo.getClientReadOnly(tx, scope.empresa_id, cliente_id);
    if (!client) throw createAppError('CLIENT_NOT_FOUND', 'Cliente não encontrado.', 404);

    const credits = await tx.ledger.availableCredits(scope, cliente_id, new Date(now ?? this.clock()));
    let remainingToCover = requested;
    let expiringUsed = 0n;
    let freeUsed = 0n;
    let totalWallet = 0n;
    const allocations = [];

    for (const lot of credits) {
      const avail = nonNeg(lot.available, 'available');
      totalWallet += avail;
      if (remainingToCover === 0n) continue;
      const take = avail < remainingToCover ? avail : remainingToCover;
      remainingToCover -= take;
      if (lot.bucket_type === 'cashback_expiring') expiringUsed += take;
      else freeUsed += take;
      allocations.push({
        lot_id: lot.id,
        bucket_type: lot.bucket_type,
        expires_at: lot.expires_at || null,
        amount_cents: take.toString()
      });
    }

    const redeemable = expiringUsed + freeUsed;
    const orderTotal = order_total_cents === null ? null : nonNeg(order_total_cents, 'order_total_cents');
    const remainingOrderDue = orderTotal === null ? null : (orderTotal > redeemable ? orderTotal - redeemable : 0n);

    return {
      requested_cents: requested.toString(),
      redeemable_cents: redeemable.toString(),
      shortfall_cents: remainingToCover.toString(),
      expiring_used_cents: expiringUsed.toString(),
      free_used_cents: freeUsed.toString(),
      remaining_wallet_cents: (totalWallet - redeemable).toString(),
      remaining_order_due_cents: remainingOrderDue === null ? null : remainingOrderDue.toString(),
      subsidy_unit_id: scope.unidade_id,
      professional_commission_preserved_pct: 100,
      allocations
    };
  }

  async redeemFifo(scope, { cliente_id, amount_cents, order_id = null, agendamento_id = null, idempotency_key, actor_id = null }, { tx } = {}) {
    requireScope(scope);
    const requested = cents(amount_cents, 'amount_cents');
    if (requested <= 0n) throw createAppError('INVALID_REDEEM_AMOUNT', 'Valor de resgate deve ser positivo.', 422);
    if (typeof idempotency_key !== 'string' || !idempotency_key.trim()) {
      throw createAppError('IDEMPOTENCY_REQUIRED', 'idempotency_key obrigatório.', 422);
    }
    if (!tx) {
      return this.store.transaction(t => this.redeemFifo(scope, { cliente_id, amount_cents, order_id, agendamento_id, idempotency_key, actor_id }, { tx: t }));
    }

    await repo.lockScope(tx, scope);
    const client = await repo.getClientForUpdate(tx, scope.empresa_id, cliente_id);
    if (!client) throw createAppError('CLIENT_NOT_FOUND', 'Cliente não encontrado.', 404);

    const prefix = `wallet-spend/${idempotency_key.length}/${idempotency_key}/`;
    const previous = await tx.ledger.walletReplay(scope, cliente_id, prefix);
    if (previous.length) {
      const sum = previous.reduce((acc, r) => acc + cents(r.amount_cents, 'amount_cents'), 0n);
      if (sum !== -requested || previous.some(r => r.order_id !== order_id || r.agendamento_id !== agendamento_id)) {
        throw createAppError('IDEMPOTENCY_CONFLICT', 'Chave de resgate já usada com outro valor ou pedido.', 409);
      }
      return {
        idempotent: true,
        redeemed_cents: requested.toString(),
        debits: previous,
        subsidy_unit_id: scope.unidade_id,
        professional_commission_preserved_pct: 100
      };
    }

    if (order_id) {
      const existingForOrder = await tx.ledger.rows(scope, 'client_wallet_ledger', { order_id });
      if (existingForOrder.some(r => cents(r.amount_cents, 'amount_cents') < 0n && r.bucket_type !== 'debt_ledger' && !String(r.idempotency_key).startsWith(prefix))) {
        throw createAppError('ORDER_REDEEM_ALREADY_APPLIED', 'Resgate de carteira já aplicado nesta comanda.', 409);
      }
    }

    let debits;
    try {
      debits = await this.ledger.spendWallet(scope, {
        cliente_id,
        amount_cents: requested.toString(),
        idempotency_key,
        order_id,
        agendamento_id,
        created_by_user_id: actor_id
      }, { tx });
    } catch (err) {
      if (err.message === 'SALDO_INSUFICIENTE') {
        throw createAppError('INSUFFICIENT_WALLET_BALANCE', 'Saldo insuficiente na carteira para o resgate FIFO.', 422);
      }
      if (err.message === 'IDEMPOTENCIA_CONFLITANTE') {
        throw createAppError('IDEMPOTENCY_CONFLICT', 'Chave de resgate já usada com outro pedido.', 409);
      }
      throw err;
    }

    const currentWallet = nonNeg(client.wallet_balance_cents ?? 0, 'wallet_balance_cents');
    const updatedWallet = currentWallet >= requested ? currentWallet - requested : 0n;
    await repo.updateClientWalletState(tx, scope.empresa_id, cliente_id, {
      wallet_balance_cents: updatedWallet.toString()
    });

    return {
      idempotent: false,
      redeemed_cents: requested.toString(),
      expiring_used_cents: debits.filter(d => d.bucket_type === 'cashback_expiring')
        .reduce((acc, d) => acc + (-cents(d.amount_cents, 'amount_cents')), 0n).toString(),
      free_used_cents: debits.filter(d => d.bucket_type === 'free_credit_non_expiring')
        .reduce((acc, d) => acc + (-cents(d.amount_cents, 'amount_cents')), 0n).toString(),
      debits,
      subsidy_unit_id: scope.unidade_id,
      professional_commission_preserved_pct: 100
    };
  }

  async applyCheckoutBalanceDelta(scope, {
    cliente_id,
    order_id,
    order_total_cents,
    received_amount_cents,
    wallet_redeemed_cents = 0,
    idempotency_key,
    actor_id = null
  }, { tx } = {}) {
    requireScope(scope);
    if (!cliente_id || !order_id || typeof idempotency_key !== 'string' || !idempotency_key.trim()) {
      throw createAppError('INVALID_DELTA_INPUT', 'cliente_id, order_id e idempotency_key são obrigatórios.', 422);
    }
    const orderTotal = nonNeg(order_total_cents, 'order_total_cents');
    const received = nonNeg(received_amount_cents, 'received_amount_cents');
    const redeemed = nonNeg(wallet_redeemed_cents, 'wallet_redeemed_cents');
    if (!tx) {
      return this.store.transaction(t => this.applyCheckoutBalanceDelta(scope, {
        cliente_id, order_id, order_total_cents, received_amount_cents, wallet_redeemed_cents, idempotency_key, actor_id
      }, { tx: t }));
    }

    await repo.lockScope(tx, scope);
    const client = await repo.getClientForUpdate(tx, scope.empresa_id, cliente_id);
    if (!client) throw createAppError('CLIENT_NOT_FOUND', 'Cliente não encontrado.', 404);
    const order = await repo.getOrder(tx, scope.empresa_id, order_id, scope.unidade_id);
    if (!order) throw createAppError('ORDER_NOT_FOUND', 'Comanda não encontrada.', 404);

    const delta = received + redeemed - orderTotal;
    const expectedKey = delta > 0n ? `delta-credit/${idempotency_key}` : (delta < 0n ? `delta-debt/${idempotency_key}` : null);
    const existingForOrder = await tx.ledger.rows(scope, 'client_wallet_ledger', { order_id });
    if (existingForOrder.some(r => ['overpayment_credit', 'checkout_fiado'].includes(r.tx_type) && r.idempotency_key !== expectedKey)) {
      throw createAppError('ORDER_DELTA_ALREADY_APPLIED', 'Ajuste financeiro já lançado para esta comanda.', 409);
    }

    if (delta === 0n) {
      await repo.updateOrderOnda05Fields(tx, scope.empresa_id, order_id, {
        received_amount_cents: received.toString(),
        balance_delta_cents: '0'
      });
      return {
        idempotent: false,
        kind: 'exact',
        balance_delta_cents: '0',
        wallet_balance_cents: String(client.wallet_balance_cents ?? 0),
        debt_balance_cents: String(client.debt_balance_cents ?? 0),
        professional_commission_preserved_pct: 100
      };
    }

    const bucketType = delta > 0n ? 'free_credit_non_expiring' : 'debt_ledger';
    const txType = delta > 0n ? 'overpayment_credit' : 'checkout_fiado';
    const keyPrefix = delta > 0n ? 'delta-credit/' : 'delta-debt/';
    const ledgerKey = `${keyPrefix}${idempotency_key}`;

    const [existing] = await tx.ledger.rows(scope, 'client_wallet_ledger', { idempotency_key: ledgerKey });
    if (existing) {
      if (existing.cliente_id !== cliente_id || existing.order_id !== order_id || String(existing.amount_cents) !== delta.toString()) {
        throw createAppError('IDEMPOTENCY_CONFLICT', 'Chave de ajuste financeiro divergente.', 409);
      }
      return {
        idempotent: true,
        kind: delta > 0n ? 'free_credit' : 'fiado_debt',
        balance_delta_cents: delta.toString(),
        wallet_balance_cents: String(client.wallet_balance_cents ?? 0),
        debt_balance_cents: String(client.debt_balance_cents ?? 0),
        assumed_by_unidade_id: scope.unidade_id,
        professional_commission_preserved_pct: 100,
        ledger_entry: existing
      };
    }

    const currentWallet = nonNeg(client.wallet_balance_cents ?? 0, 'wallet_balance_cents');
    const currentDebt = nonNeg(client.debt_balance_cents ?? 0, 'debt_balance_cents');
    const creditLimit = nonNeg(client.credit_limit_cents ?? 0, 'credit_limit_cents');

    if (delta < 0n) {
      // Sob a trava do cliente e depois do resgate desta comanda: é aqui que se decide se ainda há crédito.
      const lotes = await tx.ledger.availableCredits(scope, cliente_id, new Date(this.clock()));
      exigirCreditoUsado(lotes.reduce((t, l) => t + nonNeg(l.available, 'available'), 0n));
      const debtAdded = -delta;
      if (currentDebt + debtAdded > creditLimit) {
        throw createAppError(
          'CREDIT_LIMIT_EXCEEDED',
          'Saldo devedor excede o limite de crédito configurado para este cliente.',
          422,
          { debt_balance_cents: currentDebt.toString(), requested_debt_cents: debtAdded.toString(), credit_limit_cents: creditLimit.toString() }
        );
      }
    }

    let entry;
    try {
      [entry] = await this.ledger.append(scope, [{
        table: 'client_wallet_ledger',
        record: {
          cliente_id,
          order_id,
          tx_type: txType,
          bucket_type: bucketType,
          amount_cents: delta.toString(),
          created_by_user_id: actor_id,
          idempotency_key: ledgerKey
        }
      }], { tx });
    } catch (err) {
      if (err.message === 'IDEMPOTENCIA_CONFLITANTE') {
        throw createAppError('IDEMPOTENCY_CONFLICT', 'Chave de ajuste financeiro divergente.', 409);
      }
      throw err;
    }

    const newWallet = delta > 0n ? currentWallet + delta : currentWallet;
    const newDebt = delta < 0n ? currentDebt + (-delta) : currentDebt;

    await repo.updateClientWalletState(tx, scope.empresa_id, cliente_id, {
      wallet_balance_cents: newWallet.toString(),
      debt_balance_cents: newDebt.toString()
    });
    await repo.updateOrderOnda05Fields(tx, scope.empresa_id, order_id, {
      received_amount_cents: received.toString(),
      balance_delta_cents: delta.toString()
    });

    return {
      idempotent: false,
      kind: delta > 0n ? 'free_credit' : 'fiado_debt',
      balance_delta_cents: delta.toString(),
      wallet_balance_cents: newWallet.toString(),
      debt_balance_cents: newDebt.toString(),
      assumed_by_unidade_id: scope.unidade_id,
      professional_commission_preserved_pct: 100,
      ledger_entry: entry
    };
  }

  // Ajuste compensatório (D-131): sem caixa. Crédito (+) cria lote novo; débito (−) consome lotes FIFO do
  // balde escolhido (ou só o lote de reference_ledger_id). Autor e motivo em cada lançamento.
  async manualAdjust(scope, { cliente_id, amount_cents, bucket_type, expires_at = null, reference_ledger_id = null,
    reason, idempotency_key, actor_id, now }, { tx } = {}) {
    requireScope(scope);
    if (!cliente_id) throw createAppError('CLIENT_REQUIRED', 'clienteId obrigatório.', 422);
    const amount = cents(amount_cents, 'valorCentavos');
    if (amount === 0n) throw createAppError('INVALID_ADJUST_AMOUNT', 'O ajuste não pode ser zero.', 422, { field: 'valorCentavos' });
    if (!['free_credit_non_expiring', 'cashback_expiring'].includes(bucket_type)) {
      throw createAppError('INVALID_BUCKET', 'Escolha crédito livre ou cashback com validade.', 422, { field: 'bucket' });
    }
    const motivo = motivoValido(reason);
    const chave = chaveValida(idempotency_key);
    const autor = exigirAutor(actor_id);
    const agora = new Date(now ?? this.clock());
    let validade = null;
    if (amount > 0n) {
      if (reference_ledger_id) throw createAppError('INVALID_REFERENCE', 'Lote de referência vale só para débito.', 422, { field: 'loteId' });
      if (bucket_type === 'cashback_expiring') {
        const ms = Date.parse(expires_at);
        if (!Number.isFinite(ms) || ms <= agora.getTime()) {
          throw createAppError('INVALID_EXPIRATION', 'Cashback com validade exige data futura.', 422, { field: 'validade' });
        }
        validade = new Date(ms).toISOString();
      } else if (expires_at) {
        throw createAppError('INVALID_EXPIRATION', 'Crédito livre não tem validade.', 422, { field: 'validade' });
      }
    }
    if (!tx) {
      const req = { cliente_id, amount_cents, bucket_type, expires_at, reference_ledger_id, reason, idempotency_key, actor_id, now };
      return this.store.transaction(t => this.manualAdjust(scope, req, { tx: t }));
    }

    await repo.lockScope(tx, scope);
    const client = await repo.getClientForUpdate(tx, scope.empresa_id, cliente_id);
    if (!client) throw createAppError('CLIENT_NOT_FOUND', 'Cliente não encontrado.', 404);
    const ledgerKey = 'manual-adjust/' + chave;

    // Replay: mesma chave e mesmo pedido devolve o lançamento original sem mexer no saldo.
    const creditoAnterior = (await tx.ledger.rows(scope, 'client_wallet_ledger', { idempotency_key: ledgerKey }))[0];
    const prefixoDebito = `wallet-spend/${ledgerKey.length}/${ledgerKey}/`;
    const debitosAnteriores = await tx.ledger.walletReplay(scope, cliente_id, prefixoDebito);
    if (creditoAnterior || debitosAnteriores.length) {
      const linhas = creditoAnterior ? [creditoAnterior] : debitosAnteriores;
      const soma = linhas.reduce((acc, r) => acc + cents(r.amount_cents, 'amount_cents'), 0n);
      if (soma !== amount || linhas.some(r => r.cliente_id !== cliente_id || (r.reason ?? null) !== motivo || r.bucket_type !== bucket_type)) {
        throw createAppError('IDEMPOTENCY_CONFLICT', 'Chave de ajuste já usada com outro pedido.', 409);
      }
      return { idempotent: true, kind: 'manual_adjust', amount_cents: amount.toString(), entries: linhas };
    }

    const carteira = nonNeg(client.wallet_balance_cents ?? 0, 'wallet_balance_cents');
    let entries;
    try {
      if (amount > 0n) {
        entries = await this.ledger.append(scope, [{ table: 'client_wallet_ledger', record: {
          cliente_id, order_id: null, agendamento_id: null, tx_type: 'manual_adjust', bucket_type,
          amount_cents: amount.toString(), expires_at: validade, reference_ledger_id: null,
          created_by_user_id: autor, reason: motivo, cash_receipt_id: null, idempotency_key: ledgerKey
        } }], { tx });
      } else {
        if (carteira < -amount) {
          throw createAppError('WALLET_WOULD_BE_NEGATIVE', 'O débito deixaria a carteira do cliente negativa.', 409,
            { wallet_balance_cents: carteira.toString(), requested_debit_cents: (-amount).toString() });
        }
        entries = await this.ledger.spendWallet(scope, {
          cliente_id, amount_cents: (-amount).toString(), idempotency_key: ledgerKey,
          tx_type: 'manual_adjust', created_by_user_id: autor, reason: motivo, bucket_type, reference_ledger_id
        }, { tx });
      }
    } catch (err) {
      if (err.message === 'SALDO_INSUFICIENTE') {
        throw createAppError('INSUFFICIENT_WALLET_BALANCE', 'Saldo insuficiente nesse tipo de crédito, nesta unidade.', 422);
      }
      if (err.message === 'IDEMPOTENCIA_CONFLITANTE') throw createAppError('IDEMPOTENCY_CONFLICT', 'Chave de ajuste já usada com outro pedido.', 409);
      throw err;
    }
    await repo.updateClientWalletState(tx, scope.empresa_id, cliente_id, { wallet_balance_cents: (carteira + amount).toString() });
    return { idempotent: false, kind: 'manual_adjust', amount_cents: amount.toString(), entries };
  }

  // Limite de fiado do cliente (D-151), um só para a empresa. Vale para fiado novo: a dívida não muda.
  // `versao` é quantas mudanças o limite já teve quando a tela o leu. Ela só cresce, então um pedido antigo que
  // chega de novo nunca volta a valer, nem quando o limite volta ao valor que ele viu.
  // Confirmar o mesmo valor também conta: invalida um pedido anterior que ainda esteja a caminho.
  async setCreditLimit(scope, { cliente_id, limit_cents, versao, actor_id }, { tx } = {}) {
    requireScope(scope);
    const novo = nonNeg(limit_cents, 'limiteCentavos');
    const autor = exigirAutor(actor_id);
    if (!tx) return this.store.transaction(t => this.setCreditLimit(scope, { cliente_id, limit_cents, versao, actor_id }, { tx: t }));

    await repo.lockScope(tx, scope);
    const client = await repo.getClientForUpdate(tx, scope.empresa_id, cliente_id);
    if (!client) throw createAppError('CLIENT_NOT_FOUND', 'Cliente não encontrado.', 404);
    const atual = nonNeg(client.credit_limit_cents ?? 0, 'credit_limit_cents');
    const versaoAtual = await repo.countCreditLimitChanges(tx, scope.empresa_id, cliente_id);
    if (versao !== versaoAtual) {
      if (atual === novo) return { changed: false }; // repetição de um pedido já gravado: nada a fazer
      throw createAppError('LIMITE_JA_MUDOU', 'O limite deste cliente mudou enquanto a tela estava aberta. Confira o valor atual e tente de novo.', 409,
        { limiteAtualCentavos: atual.toString() });
    }
    await repo.updateClientWalletState(tx, scope.empresa_id, cliente_id, { credit_limit_cents: novo.toString() });
    await tx.appendEvent({
      empresa_id: scope.empresa_id, unidade_id: scope.unidade_id, event_type: repo.EVENTO_LIMITE_FIADO, aggregate_type: 'clientes', aggregate_id: cliente_id,
      payload_json: { cliente_id, limite_anterior_cents: atual.toString(), limite_novo_cents: novo.toString(), actor_id: autor, versao: versaoAtual + 1 },
      idempotency_key: `carteira-limite-fiado/${cliente_id}/${versaoAtual + 1}`
    });
    return { changed: true };
  }

  // Recebimento no caixa (D-131): crédito avulso (só crédito) ou quitação de fiado (abate o fiado primeiro;
  // o excedente vira crédito livre). Uma linha em caixa_recebimentos_carteira e os lançamentos ligados a ela.
  // order_id liga o crédito à comanda em que o troco foi guardado (D-146); fora dela, fica nulo.
  async receiveCash(scope, { cliente_id, operation_type, amount_cents, forma_code, data, reason, idempotency_key, actor_id, order_id = null }, { tx } = {}) {
    requireScope(scope);
    if (!cliente_id) throw createAppError('CLIENT_REQUIRED', 'clienteId obrigatório.', 422);
    if (!['credit_deposit', 'debt_settlement'].includes(operation_type)) throw createAppError('INVALID_OPERATION', 'Operação inválida.', 422);
    const amount = cents(amount_cents, 'valorCentavos');
    if (amount <= 0n) throw createAppError('INVALID_RECEIPT_AMOUNT', 'O valor recebido deve ser positivo.', 422, { field: 'valorCentavos' });
    if (typeof forma_code !== 'string' || !/^[a-z0-9_-]{1,40}$/i.test(forma_code)) {
      throw createAppError('PAYMENT_METHOD_INVALID', 'Forma de pagamento inválida.', 422, { field: 'formaCode' });
    }
    if (typeof data !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(data)) throw createAppError('INVALID_DATE', 'Data do caixa inválida.', 422);
    const motivo = motivoValido(reason);
    const chave = chaveValida(idempotency_key);
    const autor = exigirAutor(actor_id);
    if (!tx) {
      const req = { cliente_id, operation_type, amount_cents, forma_code, data, reason, idempotency_key, actor_id, order_id };
      return this.store.transaction(t => this.receiveCash(scope, req, { tx: t }));
    }

    await repo.lockScope(tx, scope);
    const client = await repo.getClientForUpdate(tx, scope.empresa_id, cliente_id);
    if (!client) throw createAppError('CLIENT_NOT_FOUND', 'Cliente não encontrado.', 404);
    const receiptKey = 'carteira-receb/' + chave;

    const anterior = await repo.findCashReceiptByKey(tx, receiptKey);
    if (anterior) {
      const igual = anterior.empresa_id === scope.empresa_id && anterior.unidade_id === scope.unidade_id && anterior.cliente_id === cliente_id &&
        anterior.operation_type === operation_type && anterior.forma_code === forma_code &&
        String(anterior.amount_cents) === amount.toString() && anterior.reason === motivo;
      if (!igual) throw createAppError('IDEMPOTENCY_CONFLICT', 'Chave de recebimento já usada com outro pedido.', 409);
      const entries = (await tx.ledger.rows(scope, 'client_wallet_ledger', { cliente_id }))
        .filter(r => r.cash_receipt_id === anterior.id);
      return { idempotent: true, receipt: anterior, entries };
    }

    const fiado = nonNeg(client.debt_balance_cents ?? 0, 'debt_balance_cents');
    const carteira = nonNeg(client.wallet_balance_cents ?? 0, 'wallet_balance_cents');
    let quitado = 0n;
    if (operation_type === 'debt_settlement') {
      if (fiado === 0n) throw createAppError('NO_OPEN_DEBT', 'Este cliente não tem fiado em aberto.', 409);
      quitado = fiado < amount ? fiado : amount;
    }
    const credito = amount - quitado;

    const receipt = await repo.insertCashReceipt(tx, scope, {
      cliente_id, data, operation_type, forma_code, amount_cents: amount.toString(),
      debt_settled_cents: quitado.toString(), credit_added_cents: credito.toString(),
      idempotency_key: receiptKey, created_by_user_id: autor, reason: motivo
    });
    const base = { cliente_id, order_id, agendamento_id: null, expires_at: null, reference_ledger_id: null,
      created_by_user_id: autor, reason: motivo, cash_receipt_id: receipt.id };
    const lancamentos = [];
    if (quitado > 0n) lancamentos.push({ table: 'client_wallet_ledger', record: { ...base, tx_type: 'debt_settled_manual',
      bucket_type: 'debt_ledger', amount_cents: quitado.toString(), idempotency_key: receiptKey + '/quitacao' } });
    if (credito > 0n) lancamentos.push({ table: 'client_wallet_ledger', record: { ...base, tx_type: 'manual_credit_deposit',
      bucket_type: 'free_credit_non_expiring', amount_cents: credito.toString(), idempotency_key: receiptKey + '/credito' } });
    const entries = await this.ledger.append(scope, lancamentos, { tx });
    await repo.updateClientWalletState(tx, scope.empresa_id, cliente_id, {
      debt_balance_cents: (fiado - quitado).toString(),
      wallet_balance_cents: (carteira + credito).toString()
    });
    return { idempotent: false, receipt, entries };
  }
}


// ---------- D-131 (migration 044): operações manuais auditadas ----------
const MOTIVO_MIN = 5;
const MOTIVO_MAX = 300;
function motivoValido(reason) {
  const r = typeof reason === 'string' ? reason.trim() : '';
  if (r.length < MOTIVO_MIN || r.length > MOTIVO_MAX) {
    throw createAppError('REASON_REQUIRED', `Motivo obrigatório (${MOTIVO_MIN} a ${MOTIVO_MAX} caracteres).`, 422, { field: 'motivo' });
  }
  return r;
}
function chaveValida(idempotency_key) {
  if (typeof idempotency_key !== 'string' || !idempotency_key.trim() || idempotency_key.length > 200) {
    throw createAppError('IDEMPOTENCY_REQUIRED', 'idempotency_key obrigatório.', 422);
  }
  return idempotency_key.trim();
}
function exigirAutor(actor) {
  if (!actor) throw createAppError('ACTOR_REQUIRED', 'Operação manual exige usuário autenticado.', 403);
  return actor;
}

module.exports = { ClientAccountService, exigirCreditoUsado };
