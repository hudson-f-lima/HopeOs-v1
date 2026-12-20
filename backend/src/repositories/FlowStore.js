const { isDeepStrictEqual } = require('node:util');
const { assertWritable } = require('./readOnlyTransaction');
const { randomUUID } = require('node:crypto');
const { PostgresLedgerRepository, MemoryLedgerRepository } = require('./LedgerRepository');
const { sqlLimitesDaTransacao } = require('../db/postgresPool');

const intentFields = ['empresa_id', 'unidade_id', 'provider', 'provider_account_id', 'origin_type',
  'origin_id', 'amount_cents', 'idempotency_key'];
const inboxFields = ['event_id', 'provider_event_id', 'empresa_id', 'unidade_id', 'provider',
  'account_scope', 'provider_account_id', 'event_type', 'event_created_at', 'payload_json', 'status', 'processed_at'];
const outboxFields = ['empresa_id', 'unidade_id', 'event_type', 'aggregate_type', 'aggregate_id',
  'payload_json', 'idempotency_key'];

function insertRow(client, table, columns, record, conflictKey) {
  const placeholders = columns.map((_, index) => `$${index + 1}`).join(', ');
  return client.query(
    `insert into public.${table} (${columns.join(', ')}) values (${placeholders})
     on conflict (${conflictKey}) do nothing returning *`,
    columns.map(column => record[column] ?? null)
  );
}

class PostgresFlowTransaction {
  constructor(client) {
    this.client = client;
    this.ledger = new PostgresLedgerRepository(client);
  }

  async one(sql, values) {
    const { rows } = await this.client.query(sql, values);
    return rows[0] || null;
  }

  resolveRouting(empresaId, unidadeId, { localPix = false } = {}) {
    if (localPix) return this.one(
      'select pix_psp_account_id from public.unidades where empresa_id=$1 and id=$2 and ativo', [empresaId, unidadeId]
    );
    return unidadeId
      ? this.one('select stripe_connect_account_id, stripe_charges_enabled from public.unidades where empresa_id=$1 and id=$2 and ativo', [empresaId, unidadeId])
      : this.one('select stripe_b2b_customer_id from public.empresas where id=$1', [empresaId]);
  }

  findIntentByKey(key) {
    return this.one('select * from public.payment_intents where idempotency_key=$1', [key]);
  }

  async reserveIntent(record) {
    const fields = Object.hasOwn(record, 'payment_method') ? [...intentFields, 'payment_method'] : intentFields;
    const { rows } = await insertRow(this.client, 'payment_intents', fields, record, 'idempotency_key');
    return rows[0] || this.findIntentByKey(record.idempotency_key);
  }

  async bindIntent(id, providerIntentId) {
    const payment = await this.one(
      `update public.payment_intents set provider_intent_id=$2 where id=$1
       and (provider_intent_id is null or provider_intent_id=$2) returning *`, [id, providerIntentId]
    );
    if (!payment) throw new Error('Identificador do pagamento diverge da reserva');
    return payment;
  }

  findPaymentByProvider(provider, accountId, intentId) {
    return this.one(
      `select * from public.payment_intents
       where provider=$1 and provider_account_id=$2 and provider_intent_id=$3 for update`,
      [provider, accountId, intentId]
    );
  }

  async insertInbox(record) {
    const { rowCount } = await insertRow(this.client, 'webhook_inbox_events', inboxFields, record, 'event_id');
    return rowCount === 1;
  }

  async finishInbox(id, status, processedAt) {
    await this.client.query(
      'update public.webhook_inbox_events set status=$2, processed_at=$3 where event_id=$1',
      [id, status, processedAt]
    );
  }

  async updatePayment(payment) {
    await this.client.query(
      `update public.payment_intents
       set status=$2,last_provider_event_ts=$3,fee_cents=$4,net_cents=$5 where id=$1`,
      [payment.id, payment.status, payment.last_provider_event_ts, payment.fee_cents, payment.net_cents]
    );
  }

  async appendEvent(event) {
    const fields = event.next_attempt_at ? [...outboxFields, 'next_attempt_at'] : outboxFields;
    await insertRow(this.client, 'domain_events', fields, event, 'idempotency_key');
  }
}

// Pool postgres injetado com credencial de backend, fora das APIs do navegador.
class PostgresFlowStore {
  constructor(pool) {
    this.pool = pool;
  }

  // Consultas de resumo: transação READ ONLY em REPEATABLE READ. Lotes, extrato e saldos saem do mesmo
  // retrato, e o próprio Postgres recusa INSERT/UPDATE/DELETE e FOR UPDATE aqui dentro.
  async readOnly(work) {
    const client = await this.pool.connect();
    let broken;
    try {
      await client.query('start transaction isolation level repeatable read, read only');
      await client.query(sqlLimitesDaTransacao()); // P2a: statement_timeout e lock_timeout só nesta transação
      const result = await work(new PostgresFlowTransaction(client));
      await client.query('rollback');
      return result;
    } catch (error) {
      try { await client.query('rollback'); } catch (rollbackError) { broken = rollbackError; }
      throw error;
    } finally {
      client.release(broken);
    }
  }

  async transaction(work) {
    const client = await this.pool.connect();
    let broken;
    try {
      await client.query('begin');
      await client.query(sqlLimitesDaTransacao()); // P2a: lock FOR UPDATE preso falha em lock_timeout e cai no rollback
      const result = await work(new PostgresFlowTransaction(client));
      await client.query('commit');
      return result;
    } catch (error) {
      try { await client.query('rollback'); } catch (rollbackError) { broken = rollbackError; }
      throw error;
    } finally {
      client.release(broken);
    }
  }
}

class MemoryFlowTransaction {
  constructor(state, now, readOnly = false) {
    this.readOnly = readOnly;
    this.state = state;
    this.now = now;
    this.ledger = new MemoryLedgerRepository(state, this.now, readOnly);
  }

  resolveRouting(empresaId, unidadeId) {
    return unidadeId
      ? this.state.unidades.find(u => u.empresa_id === empresaId && u.id === unidadeId && u.ativo !== false)
      : this.state.empresas.find(e => e.id === empresaId);
  }

  findIntentByKey(key) {
    return this.state.payment_intents.find(p => p.idempotency_key === key);
  }

  reserveIntent(record) {
    assertWritable(this);
    const previous = this.findIntentByKey(record.idempotency_key);
    if (previous) return previous;
    const payment = {
      ...record, id: randomUUID(), provider_intent_id: null, status: 'created',
      fee_cents: '0', net_cents: '0', last_provider_event_ts: '0', created_at: this.now
    };
    this.state.payment_intents.push(payment);
    return payment;
  }

  bindIntent(id, providerIntentId) {
    assertWritable(this);
    const payment = this.state.payment_intents.find(p => p.id === id);
    if (!payment || (payment.provider_intent_id && payment.provider_intent_id !== providerIntentId)) {
      throw new Error('Identificador do pagamento diverge da reserva');
    }
    const previous = this.findPaymentByProvider(payment.provider, payment.provider_account_id, providerIntentId);
    if (previous && previous.id !== id) throw new Error('Identificador externo já vinculado');
    payment.provider_intent_id = providerIntentId;
    return payment;
  }

  findPaymentByProvider(provider, accountId, id) {
    assertWritable(this);
    return this.state.payment_intents.find(p =>
      p.provider === provider && p.provider_account_id === accountId && p.provider_intent_id === id
    );
  }

  insertInbox(record) {
    assertWritable(this);
    if (this.state.webhook_inbox_events.some(e => e.event_id === record.event_id)) return false;
    this.state.webhook_inbox_events.push(record);
    return true;
  }

  finishInbox(id, status, processedAt) {
    assertWritable(this);
    const event = this.state.webhook_inbox_events.find(e => e.event_id === id);
    Object.assign(event, { status, processed_at: processedAt });
  }

  updatePayment(payment) {
    assertWritable(this);
    const current = this.state.payment_intents.find(p => p.id === payment.id);
    for (const field of ['status', 'last_provider_event_ts', 'fee_cents', 'net_cents']) current[field] = payment[field];
  }

  appendEvent(event) {
    assertWritable(this);
    const events = this.state.domain_events;
    if (events.some(e => e.idempotency_key === event.idempotency_key)) return;
    events.push({
      ...event, id: randomUUID(), status: 'pending', attempts: 0, next_attempt_at: event.next_attempt_at ?? this.now, created_at: this.now,
      claim_token: null, claimed_until: null, last_error: null
    });
  }
}

class MemoryFlowStore {
  constructor(seed = {}, clock = Date.now, prepareSnapshot = null) {
    this.state = {
      empresas: [], unidades: [], payment_intents: [], webhook_inbox_events: [], domain_events: [],
      ...structuredClone(seed)
    };
    this.clock = clock;
    this.prepareSnapshot = prepareSnapshot;
    this.pending = Promise.resolve();
  }

  snapshot() {
    const state = structuredClone(this.state);
    if (this.prepareSnapshot) this.prepareSnapshot(state);
    return state;
  }

  // Também detecta alterações diretas nas linhas feitas por helpers que recebem tx.state.
  readOnly(work) {
    const operation = this.pending.then(async () => {
      const snapshot = this.snapshot();
      const draft = structuredClone(snapshot);
      const tx = new MemoryFlowTransaction(draft, new Date(this.clock()).toISOString(), true);
      const result = await work(tx);
      if (!isDeepStrictEqual(draft, snapshot)) assertWritable(tx);
      return structuredClone(result);
    });
    this.pending = operation.catch(() => {});
    return operation;
  }

  transaction(work) {
    const operation = this.pending.then(async () => {
      const draft = this.snapshot();
      const result = await work(new MemoryFlowTransaction(draft, new Date(this.clock()).toISOString()));
      const detached = structuredClone(result);
      Object.assign(this.state, draft);
      return detached;
    });
    this.pending = operation.catch(() => {});
    return operation;
  }
}

module.exports = { PostgresFlowStore, MemoryFlowStore };
