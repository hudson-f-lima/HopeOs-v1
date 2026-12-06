class StripeAdapter {
  constructor(transport) {
    this.transport = transport;
  }

  async create(payment) {
    const request = {
      amountCents: payment.amount_cents,
      currency: 'brl',
      paymentId: payment.id,
      idempotencyKey: payment.idempotency_key
    };
    if (payment.provider === 'stripe_b2b' && !payment.unidade_id) {
      if (payment.origin_type === 'saas_billing') {
        return this.transport.createBilling({ ...request, customerId: payment.provider_account_id });
      }
      if (payment.origin_type === 'tenant_wallet_topup' && ['pix', 'card'].includes(payment.payment_method)) {
        return this.transport.createBilling({
          ...request, customerId: payment.provider_account_id, paymentMethod: payment.payment_method,
          originType: payment.origin_type
        });
      }
    }
    if (payment.provider === 'stripe_connect' && payment.unidade_id) {
      return this.transport.createConnect({
        ...request,
        accountId: payment.provider_account_id,
        ...(payment.origin_type === 'appointment_deposit' ? { paymentMethod: 'pix' } : {}),
        originType: payment.origin_type
      });
    }
    throw new TypeError('Roteamento Stripe inválido');
  }
}

module.exports = { StripeAdapter };
