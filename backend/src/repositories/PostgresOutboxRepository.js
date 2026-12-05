// As duas RPCs usam o relógio do banco e estão descritas no rascunho 038.
// A transação de reserva termina antes de chamar a integração.
class PostgresOutboxRepository {
  constructor(supabase) {
    this.supabase = supabase;
  }

  async claimBatch(limit, leaseSeconds) {
    const { data, error } = await this.supabase.rpc('outbox_reservar', {
      p_limite: limit, p_lease_segundos: leaseSeconds
    });
    if (error) throw new Error('OUTBOX_CLAIM_FAILED');
    if (!Array.isArray(data)) throw new Error('OUTBOX_INVALID_BATCH');
    return data;
  }

  async finish(event, success) {
    const { data, error } = await this.supabase.rpc('outbox_finalizar', {
      p_id: event.id, p_lease_id: event.claim_token,
      p_sucesso: success, p_erro: success ? null : 'HANDLER_FAILED'
    });
    if (error || typeof data !== 'boolean') throw new Error('OUTBOX_FINISH_FAILED');
    return data;
  }
}

module.exports = { PostgresOutboxRepository };
