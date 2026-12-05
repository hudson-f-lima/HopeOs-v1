class PixAdapter {
  constructor(transport) {
    this.transport = transport;
  }

  async create(payment) {
    if (payment.provider !== 'pix_psp' || !payment.unidade_id) throw new TypeError('Roteamento PIX inválido');
    return this.transport.createPix({
      amountCents: payment.amount_cents,
      unidadeId: payment.unidade_id,
      accountId: payment.provider_account_id,
      paymentId: payment.id,
      idempotencyKey: payment.idempotency_key
    });
  }

  static offline() {
    return new PixAdapter({ createPix: async ({ idempotencyKey }) => ({ id: `pix_test_${idempotencyKey}` }) });
  }
}

module.exports = { PixAdapter };
