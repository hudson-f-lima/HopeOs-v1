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

class ClientAccountService {
  constructor({ store, ledger, clock = Date.now }) {
    this.store = store;
    this.ledger = ledger;
    this.clock = clock;
  }

  async getAccountSummary(scope, clienteId, { now, tx } = {}) {
    requireScope(scope);
    if (!clienteId) throw createAppError('CLIENT_REQUIRED', 'clienteId obrigatório.', 422);
    // Consulta: leitura pura (sem FOR UPDATE), em transação somente leitura quando o store oferece.
    if (!tx) {
      const run = t => this.getAccountSummary(scope, clienteId, { now, tx: t });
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

  async redeemFifo(scope, { cliente_id, amount_cents, order_id = null, agendamento_id = null, idempotency_key }, { tx } = {}) {
    requireScope(scope);
    const requested = cents(amount_cents, 'amount_cents');
    if (requested <= 0n) throw createAppError('INVALID_REDEEM_AMOUNT', 'Valor de resgate deve ser positivo.', 422);
    if (typeof idempotency_key !== 'string' || !idempotency_key.trim()) {
      throw createAppError('IDEMPOTENCY_REQUIRED', 'idempotency_key obrigatório.', 422);
    }
    if (!tx) {
      return this.store.transaction(t => this.redeemFifo(scope, { cliente_id, amount_cents, order_id, agendamento_id, idempotency_key }, { tx: t }));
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
        agendamento_id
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
    idempotency_key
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
        cliente_id, order_id, order_total_cents, received_amount_cents, wallet_redeemed_cents, idempotency_key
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
}

module.exports = { ClientAccountService };
