const { assertWritable } = require('./readOnlyTransaction');
const { randomUUID } = require('node:crypto');

const appointments = tx => tx.state.agendamentos ??= [];
const attendance = tx => tx.readOnly ? (tx.state.no_show_attendance_events ?? []) : (tx.state.no_show_attendance_events ??= []);
const depositLedger = tx => tx.readOnly ? (tx.state.appointment_deposits_ledger ?? []) : (tx.state.appointment_deposits_ledger ??= []);
const inScope = (row, scope) => row.empresa_id === scope.empresa_id && row.unidade_id === scope.unidade_id;

function appointment(tx, scope, id) {
  assertWritable(tx);
  return tx.state
    ? appointments(tx).find(row => row.id === id && inScope(row, scope))
    : tx.one('select * from public.agendamentos where empresa_id=$1 and unidade_id=$2 and id=$3 for update',
      [scope.empresa_id, scope.unidade_id, id]);
}

function client(tx, empresaId, id) {
  assertWritable(tx);
  return tx.state
    ? (tx.state.clientes ?? []).find(row => row.empresa_id === empresaId && row.id === id && row.ativo !== false && !row.merged_into_client_id)
    : tx.one(`select * from public.clientes where empresa_id=$1 and id=$2 and ativo
      and merged_into_client_id is null for update`, [empresaId, id]);
}

function policy(tx, { empresa_id, unidade_id }) {
  if (tx.state) {
    const policies = (tx.state.no_show_governance_policies ?? []).filter(row => row.empresa_id === empresa_id && row.is_active !== false);
    return policies.find(row => row.unidade_id === unidade_id) ?? policies.find(row => row.unidade_id == null);
  }
  return tx.one(`select * from public.no_show_governance_policies where empresa_id=$1
    and (unidade_id=$2 or unidade_id is null) and is_active order by unidade_id nulls last limit 1`,
  [empresa_id, unidade_id]);
}

async function hasSubscription(tx, empresaId, clientId, now) {
  if (tx.state) {
    return (tx.state.client_b2c_subscriptions ?? []).some(row => row.empresa_id === empresaId && row.cliente_id === clientId &&
      row.status === 'active' && (row.current_period_end == null || new Date(row.current_period_end) > new Date(now)));
  }
  return Boolean(await tx.one(`select 1 from public.client_b2c_subscriptions where empresa_id=$1 and cliente_id=$2
    and status='active' and (current_period_end is null or current_period_end>$3) limit 1`, [empresaId, clientId, now]));
}

function updateClientTrust(tx, row, patch) {
  assertWritable(tx);
  if (tx.state) return Object.assign(row, patch);
  return tx.one(`update public.clientes set no_show_trust_level=$3,no_show_rolling_count=$4,
    consecutive_attended_count=$5,cashback_frozen_until=$6,peak_priority_frozen_until=$7,no_show_rehabilitated_at=$8
    where empresa_id=$1 and id=$2 returning *`, [row.empresa_id, row.id, patch.no_show_trust_level, patch.no_show_rolling_count,
    patch.consecutive_attended_count, patch.cashback_frozen_until, patch.peak_priority_frozen_until, patch.no_show_rehabilitated_at]);
}

function existingOutcome(tx, id) {
  return tx.state
    ? attendance(tx).find(row => row.agendamento_id === id)
    : tx.one('select * from public.no_show_attendance_events where agendamento_id=$1', [id]);
}

async function insertOutcome(tx, row, outcome, now) {
  assertWritable(tx);
  if (tx.state) return attendance(tx).push({ empresa_id: row.empresa_id, unidade_id: row.unidade_id,
    cliente_id: row.cliente_id, agendamento_id: row.id, outcome, occurred_at: now });
  await tx.client.query(`insert into public.no_show_attendance_events
    (empresa_id,unidade_id,agendamento_id,cliente_id,outcome,occurred_at) values($1,$2,$3,$4,$5,$6)`,
  [row.empresa_id, row.unidade_id, row.id, row.cliente_id, outcome, now]);
}

async function recentMisses(tx, row, { since, rehabilitation, now }) {
  const missed = ['no_show', 'canceled_late'];
  if (tx.state) {
    return attendance(tx).filter(item => item.empresa_id === row.empresa_id && item.cliente_id === row.id &&
      missed.includes(item.outcome) && new Date(item.occurred_at) >= new Date(since) &&
      new Date(item.occurred_at) <= new Date(now) &&
      (!rehabilitation || new Date(item.occurred_at) > new Date(rehabilitation))).length;
  }
  const result = await tx.one(`select count(*)::integer n from public.no_show_attendance_events
    where empresa_id=$1 and cliente_id=$2 and outcome in ('no_show','canceled_late')
    and occurred_at between $3 and $4 and ($5::timestamptz is null or occurred_at>$5)`,
  [row.empresa_id, row.id, since, now, rehabilitation]);
  return result.n;
}

function prepareAppointment(tx, row, scope, policy, provider, startsAt) {
  assertWritable(tx);
  const pending = policy.status === 'pending_deposit';
  const values = {
    unidade_id: scope.unidade_id,
    deposit_status: pending ? 'pending' : 'none',
    deposit_amount_required_cents: pending ? policy.deposit_amount_required_cents : '0',
    deposit_expires_at: pending ? policy.deposit_expires_at : null,
    deposit_provider: pending ? provider : null,
    deposit_booking_starts_at: pending ? startsAt : null,
    payment_channel: pending ? 'app_prepaid' : 'pos_presential'
  };
  if (tx.state) return Object.assign(row, values);
  return tx.one(`update public.agendamentos set unidade_id=$3,deposit_status=$4,deposit_amount_required_cents=$5,
    deposit_expires_at=$6,deposit_provider=$7,deposit_booking_starts_at=$8,payment_channel=$9
    where empresa_id=$1 and id=$2 and (unidade_id is null or unidade_id=$3) and deposit_status='none'
    and status='agendado' returning *`, [row.empresa_id, row.id, ...Object.values(values)]);
}

function setDeposit(tx, row, { status = row.status, depositStatus = row.deposit_status, intentId = row.deposit_payment_intent_id ?? null }, now) {
  assertWritable(tx);
  const patch = { status, deposit_status: depositStatus, deposit_payment_intent_id: intentId, updated_at: now };
  return tx.state
    ? Object.assign(row, patch)
    : tx.one(`update public.agendamentos set status=$4,deposit_status=$5,deposit_payment_intent_id=$6,updated_at=$7
      where empresa_id=$1 and unidade_id=$2 and id=$3 returning *`,
    [row.empresa_id, row.unidade_id, row.id, ...Object.values(patch)]);
}

function expiredAppointments(tx, scope, now, limit) {
  assertWritable(tx);
  if (tx.state) {
    return appointments(tx).filter(row => inScope(row, scope) && row.status === 'agendado' &&
      row.deposit_status === 'pending' && new Date(row.deposit_expires_at) < new Date(now))
      .sort((a,b) => new Date(a.deposit_expires_at) - new Date(b.deposit_expires_at) || a.id.localeCompare(b.id)).slice(0,limit);
  }
  return tx.client.query(`select * from public.agendamentos where empresa_id=$1 and unidade_id=$2
    and status='agendado' and deposit_status='pending' and deposit_expires_at<$3
    order by deposit_expires_at,id limit $4 for update skip locked`,
  [scope.empresa_id,scope.unidade_id,now,limit]).then(result => result.rows);
}

function order(tx, empresaId, id) {
  return tx.state
    ? (tx.state.comandos ?? []).find(row => row.empresa_id === empresaId && row.id === id)
    : tx.one('select * from public.comandos where empresa_id=$1 and id=$2', [empresaId,id]);
}

function depositEntry(tx, row, type) {
  return tx.state
    ? depositLedger(tx).find(entry => inScope(entry, row) && entry.agendamento_id === row.id && entry.tx_type === type)
    : tx.one(`select * from public.appointment_deposits_ledger
      where empresa_id=$1 and unidade_id=$2 and agendamento_id=$3 and tx_type=$4`,
    [row.empresa_id,row.unidade_id,row.id,type]);
}

function appendDeposit(tx, row, type, now, orderId = null) {
  assertWritable(tx);
  const entry = { empresa_id: row.empresa_id, unidade_id: row.unidade_id, agendamento_id: row.id, order_id: orderId,
    cliente_id: row.cliente_id, payment_intent_id: row.deposit_payment_intent_id,
    amount_cents: row.deposit_amount_required_cents, tx_type: type, idempotency_key: `deposit/${row.id}/${type}`, created_at: now };
  if (tx.state) {
    const inserted = { id: randomUUID(), ...entry };
    depositLedger(tx).push(inserted);
    return inserted;
  }
  return tx.one(`insert into public.appointment_deposits_ledger
    (empresa_id,unidade_id,agendamento_id,order_id,cliente_id,payment_intent_id,amount_cents,tx_type,idempotency_key,created_at)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`, Object.values(entry));
}

module.exports = {
  appointment, client, policy, hasSubscription, updateClientTrust, existingOutcome, insertOutcome, recentMisses,
  prepareAppointment, setDeposit, expiredAppointments, order, depositEntry, appendDeposit
};
