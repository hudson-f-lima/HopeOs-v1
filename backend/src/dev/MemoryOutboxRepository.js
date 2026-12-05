const { randomUUID } = require('node:crypto');
const { MAX_ATTEMPTS } = require('../workers/OutboxWorker');

const iso = milliseconds => new Date(milliseconds).toISOString();

class MemoryOutboxRepository {
  constructor(flowStore) {
    this.flowStore = flowStore;
  }

  claimBatch(limit, leaseSeconds) {
    return this.flowStore.transaction(tx => {
      const now = Date.parse(tx.now);
      const rows = tx.state.domain_events;
      for (const event of rows) {
        if (event.status !== 'processing' || Date.parse(event.claimed_until) > now) continue;
        if (event.attempts >= MAX_ATTEMPTS) {
          event.status = 'dead_letter';
          event.last_error = 'LEASE_EXPIRED';
          event.claim_token = null;
          event.claimed_until = null;
        }
      }
      const due = rows.filter(event => event.attempts < MAX_ATTEMPTS && (
        event.status === 'pending' && Date.parse(event.next_attempt_at) <= now
        || event.status === 'processing' && Date.parse(event.claimed_until) <= now
      )).sort((a, b) => a.next_attempt_at.localeCompare(b.next_attempt_at)
        || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)).slice(0, limit);

      // Sem await entre seleção e atualização; cada lote recebe snapshots próprios.
      for (const event of due) {
        event.status = 'processing';
        event.attempts++;
        event.claim_token = randomUUID();
        event.claimed_until = iso(now + leaseSeconds * 1000);
      }
      return due;
    });
  }

  finish(claim, success) {
    return this.flowStore.transaction(tx => {
      const event = tx.state.domain_events.find(row => row.id === claim.id);
      const now = Date.parse(tx.now);
      if (!event || event.status !== 'processing' || event.claim_token !== claim.claim_token
        || Date.parse(event.claimed_until) <= now) return false;
      event.claim_token = null;
      event.claimed_until = null;
      event.last_error = success ? null : 'HANDLER_FAILED';
      if (success) {
        event.status = 'dispatched';
        event.dispatched_at = iso(now);
      } else if (event.attempts >= MAX_ATTEMPTS) {
        event.status = 'dead_letter';
      } else {
        event.status = 'pending';
        event.next_attempt_at = iso(now + 60_000 * 2 ** (event.attempts - 1));
      }
      return true;
    });
  }
}

module.exports = { MemoryOutboxRepository };
