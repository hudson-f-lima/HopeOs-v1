const kinds = new Set(['saas.webhook_failed', 'saas.health']);
const companyId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function checkScope(empresaId) {
  if (typeof empresaId !== 'string' || !companyId.test(empresaId)) throw new TypeError('Empresa inválida');
}

async function readHealth(tx, empresaId) {
  if (tx.client) {
    return tx.one(`
      with latest as (
        select distinct on (coalesce('payment:'||payment_intent_id, 'order:'||order_id, 'entry:'||id)) status
          from public.reconciliation_ledger
         where empresa_id=$1
         order by coalesce('payment:'||payment_intent_id, 'order:'||order_id, 'entry:'||id),
                  created_at desc, (status='resolved') desc, id desc
      )
      select (select count(*)::int from public.webhook_inbox_events where empresa_id=$1 and status='received') as webhooks_pending,
        (select count(*)::int from public.saas_webhook_failures f where f.empresa_id=$1 and not exists (
          select from public.webhook_inbox_events i where i.empresa_id=f.empresa_id and i.event_id=f.event_id and i.status<>'received'
        )) as webhooks_failed,
        (select count(*)::int from public.domain_events where empresa_id=$1 and status='dead_letter') as outbox_dead_letter,
        (select count(*)::int from latest where status='divergence_open') as reconciliation_open`, [empresaId]);
  }
  const scoped = name => (tx.state[name] || []).filter(row => row.empresa_id === empresaId);
  const inbox = scoped('webhook_inbox_events');
  const completed = new Set(inbox.filter(e => e.status !== 'received').map(e => e.event_id));
  const latest = new Map();
  for (const row of scoped('reconciliation_ledger')) {
    const key = row.payment_intent_id ? 'payment:' + row.payment_intent_id :
      row.order_id ? 'order:' + row.order_id : 'entry:' + row.id;
    const previous = latest.get(key);
    const seq = r => [new Date(r.created_at).toISOString(), Number(r.status === 'resolved'), r.id].join('/');
    if (!previous || seq(row) > seq(previous)) latest.set(key, row);
  }
  return {
    webhooks_pending: inbox.filter(e => e.status === 'received').length,
    webhooks_failed: scoped('saas_webhook_failures').filter(e => !completed.has(e.event_id)).length,
    outbox_dead_letter: scoped('domain_events').filter(e => e.status === 'dead_letter').length,
    reconciliation_open: [...latest.values()].filter(e => e.status === 'divergence_open').length
  };
}

class ObservabilityService {
  constructor({ store, sink = console.log }) { Object.assign(this, { store, sink }); }

  log(empresaId, event) {
    checkScope(empresaId);
    if (!kinds.has(event)) throw new TypeError('Evento de observabilidade inválido');
    this.sink(JSON.stringify({ empresa_id: empresaId, event }));
  }

  health(empresaId) {
    checkScope(empresaId);
    return this.store.transaction(tx => readHealth(tx, empresaId));
  }

  async recordWebhookFailure({ empresa_id, event_id }) {
    checkScope(empresa_id);
    if (typeof event_id !== 'string' || !event_id) throw new TypeError('Identificador de evento inválido');
    await this.store.transaction(async tx => {
      if (tx.client) {
        await tx.client.query('insert into public.saas_webhook_failures(empresa_id,event_id) values ($1,$2) on conflict do nothing',
          [empresa_id, event_id]);
      } else {
        const failures = tx.state.saas_webhook_failures ||= [];
        if (!failures.some(e => e.empresa_id === empresa_id && e.event_id === event_id)) failures.push({ empresa_id, event_id });
      }
    });
    this.log(empresa_id, 'saas.webhook_failed');
  }
}

module.exports = { ObservabilityService };
