const { createHash, createHmac, timingSafeEqual } = require('node:crypto');
const { createAppError } = require('../errors');
const { canTransition, cents } = require('../flow/PaymentOrchestrator');

const ACCOUNT_SCOPES = { stripe_b2b: 'platform', stripe_connect: 'connect', pix_psp: 'pix' };
const MAX_BODY_BYTES = 256 * 1024;
const SIGNATURE_WINDOW_SECONDS = 300;
const unauthorized = () => createAppError('WEBHOOK_SIGNATURE_INVALID', 'Assinatura de webhook inválida.', 401);
const invalidEvent = () => createAppError('WEBHOOK_EVENT_INVALID', 'Evento de pagamento inválido.', 422);

function verifySignature(source, headers, rawBody, nowSeconds) {
  let timestamp;
  let signatures;
  // Headers em minúsculas, como em IncomingMessage.headers do Node.
  if (source.provider === 'pix_psp') {
    // Contrato do adaptador PIX de referência. A chamada HTTP real depende do PSP contratado.
    timestamp = headers['x-pix-timestamp'];
    signatures = [headers['x-pix-signature']];
  } else {
    const header = headers['stripe-signature'];
    if (typeof header !== 'string' || header.length > 4096) throw unauthorized();
    const pairs = header.split(',').map(s => s.trim().split('='));
    const timestamps = pairs.filter(p => p[0] === 't');
    if (timestamps.length !== 1 || timestamps[0].length !== 2) throw unauthorized();
    timestamp = timestamps[0][1];
    signatures = pairs.filter(p => p[0] === 'v1' && p.length === 2).map(p => p[1]);
  }
  if (typeof timestamp !== 'string' || !/^[1-9]\d{0,10}$/.test(timestamp) ||
      Math.abs(nowSeconds - Number(timestamp)) > SIGNATURE_WINDOW_SECONDS) throw unauthorized();
  const expected = createHmac('sha256', source.secret).update(timestamp + '.').update(rawBody).digest();
  if (!signatures.some(s => typeof s === 'string' && /^[0-9a-f]{64}$/i.test(s) &&
      timingSafeEqual(expected, Buffer.from(s, 'hex')))) throw unauthorized();
}

function readEvent(source, rawBody, nowSeconds) {
  let event;
  try { event = source.normalizeEvent(JSON.parse(rawBody.toString('utf8'))); } catch { throw invalidEvent(); }
  if (!event || [event.eventId, event.intentId, event.type, event.targetStatus].some(
    value => typeof value !== 'string' || !value.trim() || value.length > 256
  )) throw invalidEvent();
  if (event.provider !== source.provider || event.accountId !== source.accountId ||
      event.accountScope !== source.accountScope) throw unauthorized();
  if (!Number.isSafeInteger(event.timestamp) || event.timestamp <= 0 ||
      event.timestamp > nowSeconds + SIGNATURE_WINDOW_SECONDS) throw invalidEvent();
  try {
    if (event.amountCents !== undefined) cents(event.amountCents);
    if (event.feeCents !== undefined) cents(event.feeCents);
  } catch { throw invalidEvent(); }
  return event;
}

class WebhookInboxService {
  // endpoints é uma configuração privada por rota. Nenhuma credencial é selecionada pelo JSON recebido.
  constructor({ store, endpoints, applyTransition, planTransition, onFailure, clock = Date.now }) {
    if (!store || typeof store.transaction !== 'function' || typeof applyTransition !== 'function') {
      throw new TypeError('Webhook exige store transacional e aplicação de efeitos.');
    }
    this.store = store;
    this.endpoints = new Map(endpoints instanceof Map ? endpoints : Object.entries(endpoints || {}));
    for (const source of this.endpoints.values()) {
      if (!Object.hasOwn(ACCOUNT_SCOPES, source?.provider) ||
          !source.secret?.length || !source.accountId || source.accountScope !== ACCOUNT_SCOPES[source.provider] || typeof source.normalizeEvent !== 'function') {
        throw new TypeError('Configuração incompleta do endpoint de webhook.');
      }
    }
    this.applyTransition = applyTransition;
    this.planTransition = planTransition;
    this.onFailure = onFailure;
    this.clock = clock;
  }

  async handle({ endpoint, headers = {}, rawBody }) {
    const source = this.endpoints.get(endpoint);
    if (!source) throw createAppError('WEBHOOK_ENDPOINT_UNKNOWN', 'Endpoint não configurado.', 404);
    if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) throw invalidEvent();
    if (rawBody.length > MAX_BODY_BYTES) throw createAppError('WEBHOOK_BODY_TOO_LARGE', 'Evento excede o limite.', 413);
    const now = new Date(this.clock());
    if (!Number.isFinite(now.getTime())) throw new TypeError('Relógio inválido.');
    const nowSeconds = Math.floor(now.getTime() / 1000);
    verifySignature(source, headers || {}, rawBody, nowSeconds);
    const event = readEvent(source, rawBody, nowSeconds);
    const eventId = JSON.stringify([source.provider, source.accountId, event.eventId]);
    const payload = { provider_event_id: event.eventId, provider_intent_id: event.intentId,
      sha256: createHash('sha256').update(rawBody).digest('hex') };

    let processing;
    return this.store.transaction(async tx => {
      // A consulta do store bloqueia o intento até o commit (FOR UPDATE).
      const payment = await tx.findPaymentByProvider(source.provider, source.accountId, event.intentId);
      if (!payment || !payment.empresa_id || payment.provider !== source.provider ||
          payment.provider_account_id !== source.accountId || payment.provider_intent_id !== event.intentId ||
          (source.empresaId && source.empresaId !== payment.empresa_id)) {
        throw createAppError('WEBHOOK_PAYMENT_UNKNOWN', 'Pagamento não encontrado.', 404);
      }
      const inserted = await tx.insertInbox({
        event_id: eventId, provider_event_id: event.eventId, provider_account_id: source.accountId,
        empresa_id: payment.empresa_id, unidade_id: payment.unidade_id,
        provider: source.provider, account_scope: source.accountScope, event_type: event.type,
        event_created_at: event.timestamp, payload_json: payload, status: 'received'
      });
      if (!inserted) return { status: 'ignored_duplicate' };
      let status;
      if (payment.last_provider_event_ts != null && BigInt(event.timestamp) <= BigInt(payment.last_provider_event_ts)) {
        status = 'ignored_out_of_order';
      } else {
        processing = { empresa_id: payment.empresa_id, event_id: eventId };
        const plan = this.planTransition ? await this.planTransition(tx, payment, event) : [event.targetStatus];
        if (plan === 'ignored_out_of_order') {
          status = plan;
        } else if (!Array.isArray(plan) || !plan.every((next, index) =>
          canTransition(index ? plan[index - 1] : payment.status, next))) {
          status = 'ignored_transition';
        } else {
          const financial = await this.applyTransition(tx, payment, event, plan);
          await tx.updatePayment({
            ...payment, status: plan.at(-1) ?? payment.status,
            last_provider_event_ts: String(event.timestamp),
            fee_cents: financial?.fee_cents ?? payment.fee_cents,
            net_cents: financial?.net_cents ?? payment.net_cents
          });
          status = 'processed';
        }
      }
      await tx.finishInbox(eventId, status, now.toISOString());
      return { status };
    }).catch(async error => {
      if (processing && this.onFailure) {
        try { await this.onFailure(processing); } catch { /* Preserva a falha original e o retry. */ }
      }
      throw error;
    });
  }
}

module.exports = { WebhookInboxService };
