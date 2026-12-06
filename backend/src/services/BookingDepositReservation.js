const { instanteLocal } = require('./AcessoAgendamento');
const { enqueue, instant, requireUnit } = require('../growth/NoShowGovernanceService');
const repo = require('../repositories/BookingDepositRepository');
const MINUTE = 60_000;

// Composição opcional da agenda pública. O resolvedor vem do servidor e
// associa o link/profissional a uma unidade ativa e a um PSP homologado.
class BookingDepositReservation {
  constructor({ store, governance, deposits, resolveUnit, paymentInstructions, timeZone, clock = Date.now }) {
    this.store = store;
    this.governance = governance;
    this.deposits = deposits;
    if (typeof resolveUnit !== 'function' || typeof paymentInstructions !== 'function') {
      throw new TypeError('A reserva exige resolução de filial e instruções PIX do provedor');
    }
    this.resolveUnit = resolveUnit;
    this.paymentInstructions = paymentInstructions;
    this.timeZone = timeZone;
    this.clock = clock;
  }

  async reserve({ empresa_id, slug, booking, reguaLegadaClienteId }) {
    const config = await this.resolveUnit({ empresa_id, slug, profissional_id: booking.agendamento.profissional_id });
    if (!config?.unidade_id || !['stripe_connect','pix_psp'].includes(config.provider)) {
      throw new Error('Unidade de agendamento sem rota de recebimento');
    }
    const scope = { empresa_id, unidade_id: config.unidade_id };
    requireUnit(scope);
    const { numero, clienteId, clienteNovo, agendamento, evento } = booking;
    const reserved = await this.store.transaction(async tx => {
      const localPix = config.provider === 'pix_psp';
      const route = await tx.resolveRouting(empresa_id, scope.unidade_id, { localPix });
      if (localPix ? !route?.pix_psp_account_id : !(route?.stripe_connect_account_id && route.stripe_charges_enabled)) {
        throw new Error('Conta de recebimento da unidade indisponível');
      }
      const { reserva } = await tx.one(`select public.agendamento_publico_criar_identidade
        ($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb) reserva`,
      [empresa_id, numero, clienteId, clienteNovo, agendamento, evento]);
      const row = reserva.agendamento;
      const customer = await repo.client(tx, empresa_id, row.cliente_id);
      if (!customer) throw new Error('Cliente fora do escopo');
      const now = instant(this.clock());
      const start = instanteLocal(row.data, row.horario, this.timeZone).getTime();
      if (start <= Date.parse(now)) throw new Error('Horário já iniciado');
      // O histórico anterior à 040 fornece o nível inicial somente para a
      // identidade resolvida. O histórico de familiares segue separado.
      if (reguaLegadaClienteId === customer.id && !customer.no_show_trust_level &&
          !customer.no_show_rehabilitated_at && !customer.consecutive_attended_count) {
        customer.no_show_trust_level = 3;
      }
      const policy = await this.governance.evaluateBookingPolicy({
        ...scope, cliente: customer, servicesTotalCents: row.valor_centavos, now
      }, { tx });
      if (policy.deposit_expires_at) {
        policy.deposit_expires_at = instant(Math.min(Date.parse(policy.deposit_expires_at), start));
      }
      const staged = await repo.prepareAppointment(tx, row, scope, policy, config.provider, instant(start));
      if (!staged) throw new Error('Reserva mudou durante a preparação');
      for (const hours of policy.confirmations_hours_before) {
        const at = start - hours * 60 * MINUTE;
        if (at > Date.parse(now)) {
          await enqueue(tx, staged, 'booking.double_confirmation', { hours_before: hours }, instant(at));
        }
      }
      if (policy.subscriber_penalty_mode === 'freeze_peak_15d') {
        const until = instant(Date.parse(now) + 15 * 24 * 60 * MINUTE);
        if (!customer.peak_priority_frozen_until || new Date(customer.peak_priority_frozen_until) <= new Date(now)) {
          await repo.updateClientTrust(tx, customer, { ...customer, peak_priority_frozen_until: until });
        }
      }
      if (policy.subscriber_penalty_mode === 'consume_credit') {
        await enqueue(tx, staged, 'booking.subscriber_credit_consumption');
      }
      return staged;
    });
    if (reserved.deposit_status !== 'pending') return { agendamento: reserved };
    const intent = await this.deposits.createBookingDepositIntent(scope, reserved.id);
    const { pixCopyPaste } = await this.paymentInstructions(intent);
    if (typeof pixCopyPaste !== 'string' || !pixCopyPaste.trim() || pixCopyPaste.length > 4096) {
      throw new Error('O provedor não retornou instruções PIX válidas');
    }
    return { agendamento: reserved, deposit: {
      status: 'pending_deposit', amount_cents: reserved.deposit_amount_required_cents,
      expires_at: new Date(reserved.deposit_expires_at).toISOString(), pix_copy_paste: pixCopyPaste
    } };
  }
}

module.exports = { BookingDepositReservation };
