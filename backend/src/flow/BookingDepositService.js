const { cents, settlementPlan } = require('./PaymentOrchestrator');
const { WebhookInboxService } = require('../webhooks/WebhookInboxService');
const { instant, requireUnit, enqueue } = require('../growth/NoShowGovernanceService');
const repo = require('../repositories/BookingDepositRepository');

const PROVIDERS = new Set(['stripe_connect', 'pix_psp']);
const DEPOSIT_PAYMENT_CODE = 'sinal_pix';
const SUCCESS_EVENTS = { stripe_connect: 'payment_intent.succeeded', pix_psp: 'pix.settled' };

class BookingDepositService {
  constructor({ store, payments, ledger, clock = Date.now }) {
    this.store = store;
    this.payments = payments;
    this.ledger = ledger;
    this.clock = clock;
  }

  async createBookingDepositIntent(scope, appointmentId) {
    requireUnit(scope);
    const row = await this.store.transaction(tx => repo.appointment(tx, scope, appointmentId));
    if (!row || row.status !== 'agendado' || row.deposit_status !== 'pending' ||
        this.clock() > new Date(row.deposit_expires_at).getTime() || !PROVIDERS.has(row.deposit_provider)) {
      throw new Error('Reserva indisponível para pagamento');
    }
    const payment = await this.payments.createPayment(scope, {
      provider: row.deposit_provider, origin_type: 'appointment_deposit', origin_id: row.id,
      requestKey: 'booking-deposit', amount_cents: row.deposit_amount_required_cents
    }, { useLocalPixAccount: true });
    return this.store.transaction(async tx => {
      const current = await repo.appointment(tx, scope, row.id);
      if (!current || (current.deposit_payment_intent_id && current.deposit_payment_intent_id !== payment.id)) {
        throw new Error('Pagamento divergente da reserva');
      }
      if (!current.deposit_payment_intent_id) {
        await repo.setDeposit(tx, current, { intentId: payment.id }, instant(this.clock()));
      }
      return payment;
    });
  }

  // A composição chama este método exclusivamente dentro da inbox autenticada.
  async handleDepositPaymentConfirmed(tx, payment, event) {
    const now = instant(this.clock());
    requireUnit(payment);
    if (!PROVIDERS.has(payment.provider) || payment.origin_type !== 'appointment_deposit' ||
        event.type !== SUCCESS_EVENTS[payment.provider] || event.targetStatus !== 'settled') {
      throw new Error('Liquidação B2C inválida');
    }
    const row = await repo.appointment(tx, payment, payment.origin_id);
    if (!row || row.deposit_provider !== payment.provider ||
        (row.deposit_payment_intent_id && row.deposit_payment_intent_id !== payment.id) ||
        cents(event.amountCents) !== cents(row.deposit_amount_required_cents)) {
      throw new Error('Liquidação divergente da reserva');
    }
    if (row.deposit_status !== 'pending') throw new Error('Reserva já liquidada');
    const inTime = row.status === 'agendado' && Date.parse(now) <= new Date(row.deposit_expires_at).getTime() &&
      Date.parse(now) < new Date(row.deposit_booking_starts_at).getTime();
    if (inTime) {
      const paid = await repo.setDeposit(tx, row, { status: 'confirmado', depositStatus: 'paid', intentId: payment.id }, now);
      await repo.appendDeposit(tx, paid, 'pix_received', now);
      await enqueue(tx, paid, 'booking.deposit_confirmed');
    } else {
      if (row.status === 'agendado') await this.releaseSlot(tx, row, now);
      const credited = await repo.setDeposit(tx, row, { status: 'cancelado', depositStatus: 'late_payment_credited', intentId: payment.id }, now);
      await this.creditWallet(tx, credited, 'late_payment_wallet_credit', now);
      await enqueue(tx, credited, 'booking.deposit_late_credit');
    }
  }

  async creditWallet(tx, row, type, now) {
    await repo.appendDeposit(tx, row, type, now);
    await this.ledger.append(row, [{
      table: 'client_wallet_ledger',
      record: { cliente_id: row.cliente_id, agendamento_id: row.id, tx_type: type, bucket_type: 'free_credit_non_expiring',
        amount_cents: row.deposit_amount_required_cents, idempotency_key: `deposit-wallet/${row.id}/${type}` }
    }], { tx });
  }

  async creditTimelyCancellation(tx, row, now) {
    if (row.status !== 'cancelado' || row.deposit_status !== 'paid') throw new Error('Reserva sem sinal reembolsável');
    const refunded = await repo.setDeposit(tx, row, { depositStatus: 'refunded_on_time' }, now);
    await this.creditWallet(tx, refunded, 'refunded_on_time', now);
    await enqueue(tx, refunded, 'booking.deposit_cancel_credit');
  }

  async releaseSlot(tx, row, now) {
    await repo.setDeposit(tx, row, { status: 'cancelado' }, now);
    await enqueue(tx, row, 'booking.deposit_slot_released');
  }

  async expirePendingDeposits(scope, now = this.clock(), limit = 100) {
    requireUnit(scope);
    now = instant(now);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new RangeError('Limite de expiração inválido');
    return this.store.transaction(async tx => {
      const expired = await repo.expiredAppointments(tx, scope, now, limit);
      for (const row of expired) await this.releaseSlot(tx, row, now);
      return expired.length;
    });
  }

  // fecharCheckout grava a comanda no mesmo tx e usa o sinal como meio de
  // pagamento. O preço de tabela do serviço segue inteiro para o motor fiscal.
  async applyDepositAtCheckout(scope, { appointmentId, orderId, totalCents, fecharCheckout }) {
    requireUnit(scope);
    if (!orderId || typeof fecharCheckout !== 'function') throw new TypeError('Checkout transacional obrigatório');
    const total = cents(totalCents);
    return this.store.transaction(async tx => {
      const row = await repo.appointment(tx, scope, appointmentId);
      if (!row) throw new Error('Agendamento fora do escopo');
      const previous = await repo.depositEntry(tx, row, 'applied_checkout');
      const price = cents(row.valor_centavos);
      const deposit = cents(row.deposit_amount_required_cents);
      if (total < price || deposit > price || deposit === 0n) throw new Error('Base integral de serviço inválida');
      const allocation = {
        servicePriceCents: price.toString(), depositCents: deposit.toString(),
        balanceDueCents: (total - deposit).toString(), depositPaymentCode: DEPOSIT_PAYMENT_CODE
      };
      if (previous) {
        if (previous.order_id !== orderId) throw new Error('Sinal já aplicado em outra comanda');
        return { status: 'already_applied', orderId };
      }
      if (row.deposit_status !== 'paid' || !['confirmado','aguardando','em_atendimento','concluido'].includes(row.status)) {
        throw new Error('Sinal indisponível para checkout');
      }
      if (await repo.order(tx, row.empresa_id, orderId)) throw new Error('Comanda histórica não pode receber sinal');
      await fecharCheckout(tx, { ...allocation, orderId, appointmentId });
      const closed = await repo.order(tx, row.empresa_id, orderId);
      const payments = closed?.snapshot?.preview?.payments;
      const applied = Array.isArray(payments) ? payments.filter(payment => payment.formaCode === allocation.depositPaymentCode) : [];
      if (!closed || closed.status !== 'fechado' || closed.cliente_id !== row.cliente_id ||
          applied.length !== 1 || cents(applied[0].valorCentavos) !== deposit ||
          closed.snapshot?.request?.raw?.agendamentoId !== row.id ||
          cents(closed.subtotal_servicos_centavos) < price || cents(closed.total_recebido_centavos) !== total) {
        throw new Error('Fechamento do sinal diverge da reserva ou da base fiscal');
      }
      const now = instant(this.clock());
      await repo.appendDeposit(tx, row, 'applied_checkout', now, orderId);
      await repo.setDeposit(tx, row, { depositStatus: 'applied_to_order' }, now);
      return { status: 'applied_to_order', orderId, ...allocation };
    });
  }

  async forfeitDepositOnNoShow(scope, { appointmentId, professionalQuotaBps }) {
    requireUnit(scope);
    // Percentual em pontos-base vem do acordo do profissional conferido pelo backend.
    if (!Number.isInteger(professionalQuotaBps) || professionalQuotaBps < 0 || professionalQuotaBps > 10_000) {
      throw new RangeError('Cota profissional inválida');
    }
    return this.store.transaction(async tx => {
      const row = await repo.appointment(tx, scope, appointmentId);
      if (!row || row.status !== 'no_show' || !row.profissional_id) throw new Error('Falta sem profissional vinculado');
      if (row.deposit_status === 'forfeited') return { status: 'already_forfeited' };
      if (row.deposit_status !== 'paid') throw new Error('Sinal indisponível para retenção');
      const now = instant(this.clock());
      const share = ((cents(row.deposit_amount_required_cents) * BigInt(professionalQuotaBps) + 5000n) / 10000n).toString();
      await repo.appendDeposit(tx, row, 'forfeited_no_show', now);
      if (share !== '0') {
        await this.ledger.append(scope, [{
          table: 'professional_wallet_ledger',
          record: { professional_id: row.profissional_id, source_type: 'agendamento_no_show', source_id: row.id,
            gross_cents: share, gateway_fee_cents: '0', supply_cost_cents: '0', net_cents: share,
            status: 'posted', tax_classification: 'indemnity_no_show', idempotency_key: `deposit-indemnity/${row.id}` }
        }], { tx });
      }
      await repo.setDeposit(tx, row, { depositStatus: 'forfeited' }, now);
      return { status: 'forfeited', professionalShareCents: share };
    });
  }

  createWebhook(endpoints) {
    return new WebhookInboxService({
      store: this.store, endpoints, clock: this.clock,
      planTransition(_tx, payment, event) {
        if (payment.origin_type !== 'appointment_deposit' || event.type !== SUCCESS_EVENTS[payment.provider] ||
            event.targetStatus !== 'settled') return null;
        return settlementPlan(payment.status);
      },
      applyTransition: async (tx, payment, event) => {
        // Agenda antes dos ledgers. Expiração e checkout também bloqueiam a agenda primeiro.
        await this.handleDepositPaymentConfirmed(tx, payment, event);
        return this.payments.applyTransition(tx, payment, event);
      }
    });
  }
}

module.exports = { BookingDepositService, DEPOSIT_PAYMENT_CODE };
