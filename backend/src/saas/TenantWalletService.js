const { assertWritable } = require('../repositories/readOnlyTransaction');
const { createHash, randomUUID } = require('node:crypto');
const { cents } = require('../flow/PaymentOrchestrator');

const columns = { sms: 'sms_credits_cents', whatsapp: 'whatsapp_credits_cents' };
function account(scope) {
  if (!scope?.empresa_id || scope.unidade_id != null) throw new Error('Carteira B2B exige escopo de empresa');
  return scope.empresa_id;
}
function channelName(channel) {
  if (!Object.hasOwn(columns, channel)) throw new Error('Canal de crédito inválido');
  return channel;
}
function key(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 256) throw new Error('Chave de idempotência inválida');
  return value;
}
function positive(value) {
  const result = cents(value);
  if (result === 0n) throw new Error('Valor deve ser positivo');
  return result.toString();
}
function ledgerKey(kind, empresa, id) {
  return createHash('sha256').update(JSON.stringify(['tenant_wallet', kind, empresa, id])).digest('hex');
}

// As chamadas abaixo compartilham a transação do FlowStore e o relógio do banco.
// Cada escritor tranca a carteira antes das reservas e do ledger.
class PgWallet {
  constructor(tx, empresa) { this.client = tx.client; this.empresa = empresa; }
  async one(sql, values) {
    const { rows } = await this.client.query(sql, values);
    return rows[0];
  }
  async lock() {
    await this.client.query('insert into public.tenant_wallets(empresa_id) values ($1) on conflict (empresa_id) do nothing', [this.empresa]);
    await this.client.query('select empresa_id from public.tenant_wallets where empresa_id=$1 for update', [this.empresa]);
  }
  async now() {
    return (await this.one('select clock_timestamp() as instante', [])).instante;
  }
  balance() {
    return this.one('select * from public.tenant_wallets where empresa_id=$1', [this.empresa]);
  }
  async move(channel, available, reserved) {
    const col = columns[channelName(channel)];
    return this.one(`update public.tenant_wallets set ${col}=${col}+$2::bigint,
      reserved_credits_cents=reserved_credits_cents+$3::bigint, updated_at=clock_timestamp()
      where empresa_id=$1 and ${col}>=(-$2::bigint) and reserved_credits_cents>=(-$3::bigint) returning *`,
      [this.empresa, String(available), String(reserved)]);
  }
  reservation(id) {
    return this.one('select * from public.tenant_credit_reservations where empresa_id=$1 and idempotency_key=$2', [this.empresa, id]);
  }
  async expired(now) {
    return (await this.client.query(`select * from public.tenant_credit_reservations
      where empresa_id=$1 and status='reserved' and expires_at<=$2`, [this.empresa, now])).rows;
  }
  saveReservation(id, channel, amount, until) {
    return this.one(`insert into public.tenant_credit_reservations(empresa_id,idempotency_key,channel,cost_cents,status,expires_at)
      values($1,$2,$3,$4,'reserved',$5) returning *`, [this.empresa, id, channel, amount, until]);
  }
  finish(id, status) {
    return this.one(`update public.tenant_credit_reservations set status=$3,updated_at=clock_timestamp()
      where empresa_id=$1 and idempotency_key=$2 and status='reserved' returning *`, [this.empresa, id, status]);
  }
  async requestTopup(id, channel, amount, method) {
    const previous = await this.one(`insert into public.tenant_credit_topups
      (id,empresa_id,idempotency_key,channel,amount_cents,payment_method) values($1,$2,$3,$4,$5,$6)
      on conflict (empresa_id,idempotency_key) do nothing returning *`, [randomUUID(), this.empresa, id, channel, amount, method]);
    return previous || this.one('select * from public.tenant_credit_topups where empresa_id=$1 and idempotency_key=$2', [this.empresa, id]);
  }
  topup(id) {
    return this.one('select * from public.tenant_credit_topups where empresa_id=$1 and id=$2', [this.empresa, id]);
  }
}

class MemoryWallet {
  constructor(tx, empresa) { this.readOnly = tx.readOnly; this.state = tx.state; this.instant = tx.now; this.empresa = empresa; }
  rows(name) { return this.readOnly ? (this.state[name] ?? []) : (this.state[name] ??= []); }
  now() { return new Date(this.instant); }
  balance() { return this.rows('tenant_wallets').find(w => w.empresa_id === this.empresa); }
  assertEmpresa() {
    if (!this.state.empresas.some(e => e.id === this.empresa)) throw new Error('Empresa não encontrada');
  }
  lock() {
    assertWritable(this);
    this.assertEmpresa();
    if (!this.balance()) this.rows('tenant_wallets').push({
      empresa_id: this.empresa, sms_credits_cents: '0', whatsapp_credits_cents: '0', reserved_credits_cents: '0',
      auto_recharge_cfg: {}, updated_at: this.instant
    });
  }
  move(channel, available, reserved) {
    const wallet = this.balance();
    const col = columns[channelName(channel)];
    const a = BigInt(wallet[col]) + available;
    const r = BigInt(wallet.reserved_credits_cents) + reserved;
    if (a < 0n || r < 0n) return null;
    wallet[col] = cents(a).toString();
    wallet.reserved_credits_cents = cents(r).toString();
    wallet.updated_at = this.instant;
    return wallet;
  }
  reservation(id) { return this.rows('tenant_credit_reservations').find(r => r.empresa_id === this.empresa && r.idempotency_key === id); }
  expired(now) {
    return this.rows('tenant_credit_reservations').filter(r => r.empresa_id === this.empresa && r.status === 'reserved' && Date.parse(r.expires_at) <= now.getTime());
  }
  saveReservation(id, channel, amount, until) {
    const record = { empresa_id: this.empresa, idempotency_key: id, channel, cost_cents: amount,
      status: 'reserved', created_at: this.instant, updated_at: this.instant, expires_at: until };
    this.rows('tenant_credit_reservations').push(record);
    return record;
  }
  finish(id, status) {
    const record = this.reservation(id);
    if (record.status !== 'reserved') return null;
    return Object.assign(record, { status, updated_at: this.instant });
  }
  requestTopup(id, channel, amount, method) {
    this.assertEmpresa();
    const rows = this.rows('tenant_credit_topups');
    const previous = rows.find(r => r.empresa_id === this.empresa && r.idempotency_key === id);
    if (previous) return previous;
    const record = { id: randomUUID(), empresa_id: this.empresa, idempotency_key: id, channel,
      amount_cents: amount, payment_method: method, created_at: this.instant };
    rows.push(record);
    return record;
  }
  topup(id) { return this.rows('tenant_credit_topups').find(t => t.empresa_id === this.empresa && t.id === id); }
}

function repository(tx, empresa) {
  return tx.client ? new PgWallet(tx, empresa) : new MemoryWallet(tx, empresa);
}

class TenantWalletService {
  constructor({ store, ledger, payments }) {
    this.store = store;
    this.ledger = ledger;
    this.payments = payments;
  }

  async createTopup(scope, { requestKey, channel, method, amount_cents }) {
    const empresa = account(scope);
    const amount = positive(amount_cents);
    channelName(channel);
    if (!['pix', 'card'].includes(method)) throw new Error('Método de recarga inválido');
    const order = await this.store.transaction(async tx => {
      const rec = await repository(tx, empresa).requestTopup(key(requestKey), channel, amount, method);
      if (rec.channel !== channel || rec.amount_cents !== amount || rec.payment_method !== method) throw new Error('Recarga divergente da chave original');
      return rec;
    });
    return this.payments.createPayment(scope, {
      provider: 'stripe_b2b', origin_type: 'tenant_wallet_topup', origin_id: order.id, payment_method: method,
      amount_cents: amount, requestKey
    });
  }

  // Chamado pelo PaymentOrchestrator somente após autenticação do webhook e validação da transição.
  async applyTopup(tx, payment, event) {
    if (payment.provider !== 'stripe_b2b' || payment.origin_type !== 'tenant_wallet_topup' ||
        event.targetStatus !== 'settled' || !payment.id) throw new Error('Liquidação de recarga inválida');
    const empresa = account(payment);
    const repo = repository(tx, empresa);
    const order = await repo.topup(payment.origin_id);
    if (!order || payment.payment_method !== order.payment_method || positive(event.amountCents) !== order.amount_cents ||
        positive(payment.amount_cents) !== order.amount_cents) throw new Error('Liquidação diverge do pedido de recarga');
    await repo.lock();
    const scope = { empresa_id: empresa, unidade_id: null };
    const id = ledgerKey('topup', empresa, order.id);
    const [prior] = await tx.ledger.rows(scope, 'tenant_credit_ledger', { idempotency_key: id });
    const record = { idempotency_key: id, channel: order.channel, amount_cents: order.amount_cents,
      tx_type: 'topup', reference_id: payment.id, unit_cost_snapshot_cents: '0' };
    const [entry] = await this.ledger.append(scope, [{ table: 'tenant_credit_ledger', record }], { tx });
    if (!prior) await repo.move(order.channel, BigInt(order.amount_cents), 0n);
    return entry;
  }

  async withWallet(scope, work) {
    const empresa = account(scope);
    return this.store.transaction(async tx => {
      const repo = repository(tx, empresa);
      await repo.lock();
      const now = new Date(await repo.now());
      for (const r of await repo.expired(now)) {
        const cost = BigInt(r.cost_cents);
        if (!await repo.move(r.channel, cost, -cost)) throw new Error('Saldo reservado inconsistente');
        await repo.finish(r.idempotency_key, 'released');
      }
      return work(repo, tx, now);
    });
  }

  getBalance(scope) {
    return this.withWallet(scope, repo => repo.balance());
  }

  reserveCredits(scope, { requestKey, channel, cost_cents, ttlSeconds = 300 }) {
    const id = key(requestKey), amount = positive(cost_cents);
    channelName(channel);
    if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0 || ttlSeconds > 86400) throw new Error('Prazo da reserva inválido');
    return this.withWallet(scope, async (repo, tx, now) => {
      const existing = await repo.reservation(id);
      if (existing) {
        if (existing.channel !== channel || existing.cost_cents !== amount) throw new Error('Reserva divergente da chave original');
        return { ...existing, fallback: existing.status === 'released' ? 'T1' : null };
      }
      const cost = BigInt(amount);
      if (!await repo.move(channel, -cost, cost)) return { status: 'insufficient', fallback: 'T1' };
      const until = new Date(now.getTime() + ttlSeconds * 1000).toISOString();
      return { ...await repo.saveReservation(id, channel, amount, until), fallback: null };
    });
  }

  finishReservation(scope, requestKey, status) {
    const id = key(requestKey);
    return this.withWallet(scope, async (repo, tx) => {
      const reservation = await repo.reservation(id);
      if (!reservation) throw new Error('Reserva não encontrada');
      if (reservation.status !== 'reserved') return reservation;
      const cost = BigInt(reservation.cost_cents);
      if (!await repo.move(reservation.channel, status === 'released' ? cost : 0n, -cost)) throw new Error('Saldo reservado inconsistente');
      if (status === 'committed') {
        const record = { idempotency_key: ledgerKey('debit', scope.empresa_id, id), channel: reservation.channel,
          tx_type: 'debit', amount_cents: String(-cost), unit_cost_snapshot_cents: String(cost), reference_id: id };
        await this.ledger.append({ empresa_id: scope.empresa_id }, [{ table: 'tenant_credit_ledger', record }], { tx });
      }
      return repo.finish(id, status);
    });
  }
  commitReservedCredits(scope, requestKey) { return this.finishReservation(scope, requestKey, 'committed'); }
  releaseReservedCredits(scope, requestKey) { return this.finishReservation(scope, requestKey, 'released'); }
}

module.exports = { TenantWalletService };
