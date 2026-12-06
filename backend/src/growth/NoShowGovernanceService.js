const { cents } = require('../flow/PaymentOrchestrator');
const { instanteLocal } = require('../services/AcessoAgendamento');
const repo = require('../repositories/BookingDepositRepository');

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const defaultPolicy = Object.freeze({
  rolling_window_days: 90,
  free_cancel_cutoff_min: 120,
  deposit_pct: 30,
  deposit_pix_ttl_min: 15,
  rehab_streak_required: 2,
  subscriber_penalty_mode: 'freeze_peak_15d'
});

function instant(value) {
  if (value == null) throw new TypeError('Instante obrigatório');
  return new Date(value).toISOString();
}

function requireUnit(scope) {
  if (!scope?.empresa_id || !scope.unidade_id) throw new TypeError('Empresa e unidade obrigatórias');
}

async function enqueue(tx, row, type, payload = {}, at) {
  const event = {
    empresa_id: row.empresa_id, unidade_id: row.unidade_id,
    event_type: type, aggregate_type: 'agendamento', aggregate_id: row.id,
    payload_json: { agendamento_id: row.id, ...payload },
    idempotency_key: `${type}/${row.id}/${payload.hours_before ?? ''}`
  };
  if (at) event.next_attempt_at = at;
  await tx.appendEvent(event);
}

class NoShowGovernanceService {
  constructor({ store, deposits, clock = Date.now, timeZone = 'America/Sao_Paulo' }) {
    this.store = store;
    this.deposits = deposits;
    this.clock = clock;
    this.timeZone = timeZone;
  }

  async evaluateBookingPolicy(input, { tx } = {}) {
    requireUnit(input);
    if (!tx) return this.store.transaction(t => this.evaluateBookingPolicy(input, { tx: t }));
    const { empresa_id, cliente, servicesTotalCents } = input;
    if (cliente && cliente.empresa_id !== empresa_id) throw new Error('Cliente fora do escopo');
    const total = cents(servicesTotalCents);
    const now = instant(input.now ?? this.clock());
    const policy = { ...defaultPolicy, ...await repo.policy(tx, input) };
    const level = cliente?.no_show_trust_level ?? 0;
    const frozen = cliente?.cashback_frozen_until != null && new Date(cliente.cashback_frozen_until) > new Date(now);
    const result = { level, status: 'bookable', cashback_eligible: !frozen, confirmations_hours_before: [] };
    if (level === 1) result.confirmations_hours_before = [24, 2];
    if (level === 3 || (level === 2 && (cliente?.consecutive_attended_count ?? 0) === 0)) result.cashback_eligible = false;
    if (level !== 3) return result;

    const subscribed = input.hasActiveSubscription ?? await repo.hasSubscription(tx, empresa_id, cliente.id, now);
    if (subscribed) return { ...result, subscriber_penalty_mode: policy.subscriber_penalty_mode };
    const required = cents((total * BigInt(policy.deposit_pct) + 50n) / 100n);
    if (!required) return result;
    return {
      ...result, status: 'pending_deposit', deposit_amount_required_cents: required.toString(),
      deposit_expires_at: instant(Date.parse(now) + policy.deposit_pix_ttl_min * MINUTE)
    };
  }

  async recordAttendanceOutcome({ empresa_id, unidade_id, agendamento, outcome, now = this.clock() }) {
    const scope = { empresa_id, unidade_id };
    requireUnit(scope);
    now = instant(now);
    if (!['attended', 'canceled_on_time', 'canceled_late', 'no_show'].includes(outcome)) throw new TypeError('Resultado inválido');
    return this.store.transaction(async tx => {
      const row = await repo.appointment(tx, scope, agendamento.id);
      if (!row) throw new Error('Agendamento fora do escopo');
      const client = await repo.client(tx, empresa_id, row.cliente_id);
      if (!client) throw new Error('Cliente fora do escopo');
      const previous = await repo.existingOutcome(tx, row.id);
      if (previous) return { status: 'ignored_duplicate', outcome: previous.outcome };
      const policy = { ...defaultPolicy, ...await repo.policy(tx, scope) };
      const start = row.deposit_booking_starts_at ?? instanteLocal(row.data, row.horario, this.timeZone);
      if (outcome.startsWith('canceled')) {
        if (row.status !== 'cancelado') throw new Error('Cancelamento ainda não registrado');
        outcome = Date.parse(instant(start)) - Date.parse(now) >= policy.free_cancel_cutoff_min * MINUTE
          ? 'canceled_on_time' : 'canceled_late';
      } else if (outcome === 'attended' ? !['concluido','fechado'].includes(row.status) : row.status !== 'no_show') {
        throw new Error('Resultado ainda não registrado na agenda');
      }
      await repo.insertOutcome(tx, row, outcome, now);
      if (outcome === 'canceled_on_time') {
        if (row.deposit_status === 'paid') {
          if (!this.deposits) throw new Error('Serviço de sinais obrigatório');
          await this.deposits.creditTimelyCancellation(tx, row, now);
        }
        return { status: 'recorded', outcome, level: client.no_show_trust_level ?? 0 };
      }
      const patch = {
        no_show_trust_level: client.no_show_trust_level ?? 0,
        no_show_rolling_count: await repo.recentMisses(tx, client, {
          since: instant(Date.parse(now) - policy.rolling_window_days * DAY),
          rehabilitation: client.no_show_rehabilitated_at ?? null, now
        }),
        consecutive_attended_count: client.consecutive_attended_count ?? 0,
        cashback_frozen_until: client.cashback_frozen_until ?? null,
        peak_priority_frozen_until: client.peak_priority_frozen_until ?? null,
        no_show_rehabilitated_at: client.no_show_rehabilitated_at ?? null
      };
      if (outcome === 'attended') {
        patch.consecutive_attended_count++;
        patch.cashback_frozen_until = null;
        if (patch.no_show_trust_level > 0 && (patch.consecutive_attended_count >= policy.rehab_streak_required ||
          ['paid','applied_to_order'].includes(row.deposit_status))) {
          Object.assign(patch, { no_show_trust_level: 0, no_show_rolling_count: 0, peak_priority_frozen_until: null,
            no_show_rehabilitated_at: now });
          await enqueue(tx, row, 'booking.trust_rehabilitated');
        }
      } else {
        patch.consecutive_attended_count = 0;
        patch.no_show_trust_level = Math.min(3, patch.no_show_rolling_count);
        patch.cashback_frozen_until = patch.no_show_trust_level >= 2 ? '9999-12-31T00:00:00.000Z' : null;
      }
      await repo.updateClientTrust(tx, client, patch);
      return { status: 'recorded', outcome, level: patch.no_show_trust_level };
    });
  }
}

module.exports = { NoShowGovernanceService, defaultPolicy, instant, requireUnit, enqueue };
