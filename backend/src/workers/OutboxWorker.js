const MAX_ATTEMPTS = 5;

// Uma execução finita. O agendador chama runOnce; a entrega externa deve deduplicar
// pela idempotencyKey estável, inclusive após sucesso remoto e falha no ACK local.
class OutboxWorker {
  constructor({ repository, dispatch, batchSize = 20, leaseSeconds = 60 }) {
    if (!repository || typeof repository.claimBatch !== 'function' || typeof repository.finish !== 'function'
      || typeof dispatch !== 'function') throw new TypeError('OUTBOX_CONFIG_INVALID');
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100
      || !Number.isInteger(leaseSeconds) || leaseSeconds < 1 || leaseSeconds > 3600) {
      throw new RangeError('OUTBOX_LIMIT_INVALID');
    }
    this.repository = repository;
    this.dispatch = dispatch;
    this.batchSize = batchSize;
    this.leaseSeconds = leaseSeconds;
  }

  async deliver(event) {
    let success = false;
    try {
      await this.dispatch({
        id: event.id, empresa_id: event.empresa_id, unidade_id: event.unidade_id,
        event_type: event.event_type, aggregate_type: event.aggregate_type,
        aggregate_id: event.aggregate_id, payload_json: event.payload_json
      }, { idempotencyKey: event.idempotency_key, claimToken: event.claim_token,
        signal: AbortSignal.timeout(this.leaseSeconds * 1000) });
      success = true;
    } catch {
      // Erros do destino podem conter tokens ou dados pessoais. Persiste só o código fixo.
    }
    const accepted = await this.repository.finish(event, success);
    if (!accepted) return 'stale';
    if (success) return 'dispatched';
    return event.attempts >= MAX_ATTEMPTS ? 'dead_letter' : 'retried';
  }

  async runOnce() {
    const events = await this.repository.claimBatch(this.batchSize, this.leaseSeconds);
    const results = await Promise.allSettled(events.map(event => this.deliver(event)));
    const counts = { claimed: events.length, dispatched: 0, retried: 0, dead_letter: 0, stale: 0 };
    for (const result of results) {
      if (result.status === 'rejected') throw new Error('OUTBOX_FINISH_FAILED');
      counts[result.value]++;
    }
    return counts;
  }
}

module.exports = { OutboxWorker, MAX_ATTEMPTS };
