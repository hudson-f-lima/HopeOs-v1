const { createHash } = require('node:crypto');
const { env } = require('../config/env');
const { agoraNoFuso } = require('../engines/SlotEngine');

const transitions = {
  created: ['authorized', 'failed'],
  authorized: ['confirmed', 'failed'],
  confirmed: ['settled', 'refunded', 'disputed', 'failed'],
  settled: ['refunded', 'disputed'],
  disputed: ['refunded'],
  refunded: [],
  failed: []
};
const b2cOrigins = ['order', 'appointment_deposit', 'b2c_subscription', 'wallet_topup'];

function canTransition(current, next) {
  return Object.hasOwn(transitions, current) && transitions[current].includes(next);
}

function settlementPlan(status) {
  const chain = ['created', 'authorized', 'confirmed', 'settled'];
  const index = chain.indexOf(status);
  return index < 0 || status === 'settled' ? null : chain.slice(index + 1);
}

function sha256(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function cents(value) {
  if (typeof value !== 'bigint' && !Number.isSafeInteger(value) &&
      !(typeof value === 'string' && /^(0|[1-9]\d{0,18})$/.test(value))) {
    throw new TypeError('Valor monetário deve ser um inteiro em centavos');
  }
  const amount = BigInt(value);
  if (amount < 0n || amount > 9223372036854775807n) throw new RangeError('Valor em centavos fora do intervalo');
  return amount;
}

class PaymentOrchestrator {
  constructor({ store, adapters, ledger, clock = Date.now }) {
    this.store = store;
    this.adapters = adapters;
    this.ledger = ledger;
    this.clock = clock;
  }

  // O chamador fornece escopo já autorizado e valores calculados no backend.
  async createPayment(scope, request, { useLocalPixAccount = false } = {}) {
    const { empresa_id, unidade_id = null } = scope;
    const { provider, origin_type, origin_id, requestKey, payment_method = null } = request;
    const walletTopup = origin_type === 'tenant_wallet_topup';
    const amount = cents(request.amount_cents);
    const b2b = provider === 'stripe_b2b';
    const localPix = useLocalPixAccount && provider === 'pix_psp' && origin_type === 'appointment_deposit';
    if (!empresa_id || !origin_id || typeof requestKey !== 'string' || !requestKey.trim() || amount === 0n ||
        (walletTopup ? !['pix', 'card'].includes(payment_method) : payment_method !== null) ||
        (b2b ? (unidade_id || (origin_type !== 'saas_billing' && !walletTopup)) :
          (!unidade_id || !['stripe_connect', 'pix_psp'].includes(provider) || !b2cOrigins.includes(origin_type)))) {
      throw new TypeError('Origem ou escopo de pagamento inválido');
    }
    const adapter = this.adapters[provider];
    if (!adapter) throw new Error('Adapter de pagamento não configurado');
    const key = sha256(['payment', empresa_id, unidade_id, provider, origin_type, origin_id, requestKey]);
    const payment = await this.store.transaction(async tx => {
      const previous = await tx.findIntentByKey(key);
      if (previous) return previous;
      const routing = await tx.resolveRouting(empresa_id, unidade_id, { localPix });
      const account = localPix ? routing?.pix_psp_account_id
        : b2b ? routing?.stripe_b2b_customer_id : routing?.stripe_connect_account_id;
      if (!account || (!b2b && !localPix && !routing.stripe_charges_enabled)) throw new Error('Conta de recebimento indisponível');
      return tx.reserveIntent({
        empresa_id, unidade_id, provider, provider_account_id: account, origin_type, origin_id,
        amount_cents: amount.toString(), idempotency_key: key,
        ...(walletTopup ? { payment_method } : {})
      });
    });
    if (cents(payment.amount_cents) !== amount || (payment.payment_method ?? null) !== payment_method) {
      throw new Error('Conflito de idempotência do pagamento');
    }
    if (payment.provider_intent_id) return payment;

    // Stripe pode expirar chaves de idempotência após 24h. Uma criação antiga
    // com resultado desconhecido precisa ser conciliada antes de nova tentativa.
    const age = this.clock() - new Date(payment.created_at).getTime();
    if (age >= 23 * 60 * 60 * 1000) throw new Error('Criação pendente requer conciliação com o provedor');
    const result = await adapter.create(payment);
    if (typeof result?.id !== 'string' || !result.id) throw new Error('Provedor não retornou o identificador do pagamento');
    return this.store.transaction(tx => tx.bindIntent(payment.id, result.id));
  }

  // Chamado somente após verificação do webhook, na transação da inbox.
  async applyTransition(tx, payment, event) {
    let financial = {};
    if (event.targetStatus === 'settled') {
      const amount = cents(event.amountCents);
      const fee = cents(event.feeCents);
      if (amount !== cents(payment.amount_cents) || fee > amount) throw new Error('Liquidação divergente do pagamento');
      financial = { fee_cents: fee.toString(), net_cents: (amount - fee).toString() };
      if (payment.unidade_id) {
        await this.ledger.append({ empresa_id: payment.empresa_id, unidade_id: payment.unidade_id }, [{
          table: 'cash_flow_ledger',
          record: {
            payment_intent_id: payment.id,
            settlement_date: agoraNoFuso(env.APP_TIMEZONE, new Date(event.timestamp * 1000)).data,
            direction: 'inflow',
            gross_cents: amount.toString(),
            mdr_fee_cents: financial.fee_cents,
            net_cents: financial.net_cents,
            status: 'settled',
            idempotency_key: sha256(['settlement', payment.id])
          }
        }], { tx });
      }
    }
    await tx.appendEvent({
      empresa_id: payment.empresa_id,
      unidade_id: payment.unidade_id,
      event_type: `payment.${event.targetStatus}`,
      aggregate_type: 'payment_intent',
      aggregate_id: payment.id,
      payload_json: { payment_id: payment.id, status: event.targetStatus },
      idempotency_key: sha256(['provider-event', payment.id, event.eventId])
    });
    return financial;
  }
}

module.exports = { PaymentOrchestrator, canTransition, settlementPlan, cents };
