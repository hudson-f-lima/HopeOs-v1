const { assertWritable } = require('./readOnlyTransaction');
const { randomUUID } = require('node:crypto');

const MANUAIS_044 = ['manual_adjust', 'manual_credit_deposit', 'debt_settled_manual'];

const fields = Object.freeze({
  tenant_credit_ledger: ['channel', 'tx_type', 'amount_cents', 'unit_cost_snapshot_cents', 'reference_id'],
  client_wallet_ledger: ['cliente_id', 'order_id', 'agendamento_id', 'tx_type', 'bucket_type', 'amount_cents', 'balance_after_cents', 'expires_at', 'reference_ledger_id',
    'created_by_user_id', 'reason', 'cash_receipt_id'],
  professional_wallet_ledger: ['professional_id', 'source_type', 'source_id', 'reference_ledger_id', 'settlement_batch_id', 'gross_cents', 'gateway_fee_cents', 'supply_cost_cents', 'net_cents', 'balance_after_cents', 'status', 'tax_classification'],
  cash_flow_ledger: ['payment_intent_id', 'order_id', 'settlement_date', 'direction', 'gross_cents', 'mdr_fee_cents', 'net_cents', 'status'],
  reconciliation_ledger: ['payment_intent_id', 'order_id', 'expected_cents', 'settled_cents', 'divergence_cents', 'status']
});

// Erro no formato do Postgres (code + constraint) para o espelho em memória cair no mesmo tradutor.
function pgError(code, constraint) {
  return Object.assign(new Error(code + ' ' + constraint), { code, constraint });
}

// Espelho da 045 (D-140) no ledger profissional: forma do payout/reversal, vínculo escopado ao lote e
// índices únicos parciais. O Postgres aplica as mesmas regras por CHECK, FK e índice.
function assert045(state, scope, row, rows) {
  const cls = row.tax_classification;
  const net = BigInt(row.net_cents);
  const batch = row.settlement_batch_id ?? null;
  const ref = row.reference_ledger_id ?? null;
  const shape = (cls === 'payout' && net < 0n && batch && !ref) ||
    (cls === 'payout_reversal' && net > 0n && batch && ref) ||
    (cls === 'tip_reversal' && net < 0n && ref && !batch) ||
    (!['payout', 'payout_reversal', 'tip_reversal'].includes(cls) && !batch);
  if (!shape) throw pgError('23514', 'professional_wallet_payment_shape_045');
  if (batch && !(state.professional_settlement_batches || []).some(b => b.id === batch &&
      b.empresa_id === scope.empresa_id && b.unidade_id === scope.unidade_id && b.professional_id === row.professional_id)) {
    throw pgError('23503', 'professional_wallet_batch_scope_045');
  }
  if (cls === 'payout' && rows.some(r => r.tax_classification === 'payout' && r.settlement_batch_id === batch)) {
    throw pgError('23505', 'uq_payout_per_batch');
  }
  if (cls === 'payout_reversal' && rows.some(r => r.tax_classification === 'payout_reversal' && r.reference_ledger_id === ref)) {
    throw pgError('23505', 'uq_payout_reversal_per_entry');
  }
  if (cls === 'opening_balance' && rows.some(r => r.tax_classification === 'opening_balance' && r.empresa_id === scope.empresa_id &&
      r.unidade_id === scope.unidade_id && r.professional_id === row.professional_id)) {
    throw pgError('23505', 'uq_opening_balance_per_account');
  }
}

function columns(table) {
  if (!Object.hasOwn(fields, table)) throw new Error('LEDGER_DESCONHECIDO');
  return ['empresa_id', 'unidade_id', 'idempotency_key', ...fields[table]];
}

class PostgresLedgerRepository {
  constructor(client) { this.client = client; }
  async lock(scope) {
    // Todos os escritores da mesma unidade usam a mesma trava para calcular saldos e reservar lotes.
    await this.client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))',
      ['ledger:' + JSON.stringify([scope.empresa_id, scope.unidade_id])]);
  }
  async balance(scope, table, accountId) {
    const professional = table === 'professional_wallet_ledger';
    if (!professional && table !== 'client_wallet_ledger') throw new Error('CONTA_INVALIDA');
    const field = professional ? 'net_cents' : 'amount_cents';
    const account = professional ? 'professional_id' : 'cliente_id';
    const { rows } = await this.client.query('select coalesce(sum(' + field + '),0)::text as total from public.' +
      table + ' where empresa_id=$1 and unidade_id=$2 and ' + account + '=$3', [scope.empresa_id, scope.unidade_id, accountId]);
    return BigInt(rows[0].total);
  }
  async walletReplay(scope, cliente, prefix) {
    const { rows } = await this.client.query(`
      select * from public.client_wallet_ledger where empresa_id=$1 and unidade_id=$2 and cliente_id=$3
        and starts_with(idempotency_key,$4) order by lot_sequence`, [scope.empresa_id, scope.unidade_id, cliente, prefix]);
    return rows;
  }
  async availableCredits(scope, cliente, now) {
    const { rows } = await this.client.query(`
      select c.*, (c.amount_cents + coalesce(sum(d.amount_cents),0))::text as available
      from public.client_wallet_ledger c left join public.client_wallet_ledger d
        on d.empresa_id=c.empresa_id and d.unidade_id=c.unidade_id and d.cliente_id=c.cliente_id and d.reference_ledger_id=c.id
      where c.empresa_id=$1 and c.unidade_id=$2 and c.cliente_id=$3 and c.amount_cents>0
        and c.bucket_type <> 'debt_ledger' and (c.expires_at is null or c.expires_at>$4)
      group by c.id having c.amount_cents + coalesce(sum(d.amount_cents),0)>0
      order by (c.expires_at is null), c.expires_at, c.created_at, c.lot_sequence`, [scope.empresa_id, scope.unidade_id, cliente, now]);
    return rows;
  }
  async closedOrder(scope, orderId) {
    // O schema histórico só registra a empresa na comanda. Na ausência de unidade
    // explícita, exigir uma atribuição inequívoca por pagamento da mesma empresa.
    const result = await this.client.query(`
      select c.id, to_char(c.data,'YYYY-MM-DD') as data
      from public.comandos c where c.id=$3 and c.empresa_id=$1 and c.status='fechado'
        and coalesce(to_jsonb(c)->>'unidade_id', (
          select case when count(distinct p.unidade_id)=1 then min(p.unidade_id::text) end
          from public.payment_intents p where p.empresa_id=c.empresa_id and p.origin_type='order'
            and p.origin_id=c.id and p.unidade_id is not null
        ))=$2`, [scope.empresa_id, scope.unidade_id, orderId]);
    if (!result.rows[0]) throw new Error('COMANDA_FORA_DO_ESCOPO');
    const items = await this.client.query(`
      select id,comando_id,profissional_id,comissao_centavos,valor_liquido_centavos,receita_empresa_centavos
      from public.comando_itens where empresa_id=$1 and comando_id=$2 order by id`, [scope.empresa_id, orderId]);
    return { comando: result.rows[0], itens: items.rows };
  }
  async rows(scope, table, filters = {}) {
    const permitted = columns(table);
    const values = [scope.empresa_id, scope.unidade_id];
    const where = ['empresa_id=$1', 'unidade_id is not distinct from $2'];
    for (const [field, value] of Object.entries(filters)) {
      if (!permitted.includes(field)) throw new Error('FILTRO_INVALIDO');
      values.push(value);
      where.push(field + ' is not distinct from $' + values.length);
    }
    return (await this.client.query('select * from public.' + table + ' where ' + where.join(' and '), values)).rows;
  }
  async recentClientEntries(scope, clienteId) {
    const { rows } = await this.client.query(`
      select * from public.client_wallet_ledger
      where empresa_id=$1 and unidade_id=$2 and cliente_id=$3
      order by created_at desc, id desc limit 20`, [scope.empresa_id, scope.unidade_id, clienteId]);
    return rows;
  }
  async insert(scope, table, row) {
    const names = columns(table);
    const entry = { ...row, ...scope };
    const values = names.map(name => entry[name] ?? null);
    const result = await this.client.query('insert into public.' + table + ' (' + names.join(',') +
      ') values (' + values.map((_, i) => '$' + (i + 1)).join(',') + ') returning *', values);
    return result.rows[0];
  }
}

class MemoryLedgerRepository {
  constructor(state, now, readOnly = false) { this.state = state; this.now = now; this.readOnly = readOnly; }
  // A transação do store em memória já serializa e descarta a cópia em caso de falha.
  async lock() {}
  async balance(scope, table, accountId) {
    const professional = table === 'professional_wallet_ledger';
    const rows = await this.rows(scope, table, professional ? { professional_id: accountId } : { cliente_id: accountId });
    return rows.reduce((total, row) => total + BigInt(professional ? row.net_cents : row.amount_cents), 0n);
  }
  async walletReplay(scope, cliente, prefix) {
    const rows = await this.rows(scope, 'client_wallet_ledger', { cliente_id: cliente });
    return rows.filter(row => row.idempotency_key.startsWith(prefix));
  }
  async availableCredits(scope, cliente, now) {
    const rows = await this.rows(scope, 'client_wallet_ledger', { cliente_id: cliente });
    const debits = new Map();
    for (const row of rows) {
      if (row.reference_ledger_id) debits.set(row.reference_ledger_id, (debits.get(row.reference_ledger_id) || 0n) + BigInt(row.amount_cents));
    }
    return rows.filter(r => BigInt(r.amount_cents) > 0n && r.bucket_type !== 'debt_ledger' &&
        (!r.expires_at || Date.parse(r.expires_at) > now.getTime()))
      .map(r => ({ ...r, available: (BigInt(r.amount_cents) + (debits.get(r.id) || 0n)).toString() }))
      .filter(r => BigInt(r.available) > 0n)
      .sort((a,b) => Number(!a.expires_at) - Number(!b.expires_at) ||
        (a.expires_at && b.expires_at ? Date.parse(a.expires_at) - Date.parse(b.expires_at) : 0) ||
        Date.parse(a.created_at) - Date.parse(b.created_at) || (BigInt(a.lot_sequence) < BigInt(b.lot_sequence) ? -1 : 1));
  }
  async closedOrder(scope, orderId) {
    const comando = (this.state.comandos || []).find(c => c.id === orderId && c.empresa_id === scope.empresa_id && c.status === 'fechado');
    const units = new Set(this.state.payment_intents.filter(p => p.empresa_id === scope.empresa_id &&
      p.origin_type === 'order' && p.origin_id === orderId && p.unidade_id).map(p => p.unidade_id));
    const provenUnit = comando?.unidade_id || (units.size === 1 && [...units][0]);
    if (!comando || provenUnit !== scope.unidade_id) throw new Error('COMANDA_FORA_DO_ESCOPO');
    return { comando, itens: (this.state.comando_itens || []).filter(i => i.empresa_id === scope.empresa_id && i.comando_id === orderId) };
  }
  async rows(scope, table, filters = {}) {
    columns(table);
    return (this.state[table] || []).filter(r => r.empresa_id === scope.empresa_id &&
      r.unidade_id === scope.unidade_id && Object.entries(filters).every(([k, v]) => r[k] === v));
  }
  async recentClientEntries(scope, clienteId) {
    const rows = await this.rows(scope, 'client_wallet_ledger', { cliente_id: clienteId });
    return rows.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)
      || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)).slice(0, 20);
  }
  async insert(scope, table, row) {
    assertWritable(this);
    columns(table);
    const belongs = (name, id) => !id || (this.state[name] || []).some(r => r.id === id && r.empresa_id === scope.empresa_id);
    if (!(this.state.empresas || []).some(e => e.id === scope.empresa_id) ||
        !belongs('unidades', scope.unidade_id) || !belongs('clientes', row.cliente_id) ||
        !belongs('profissionais', row.professional_id) || !belongs('agendamentos', row.agendamento_id) ||
        !belongs('comandos', row.order_id)) throw new Error('REFERENCIA_FORA_DO_ESCOPO');
    if (row.payment_intent_id && !this.state.payment_intents?.some(p => p.id === row.payment_intent_id &&
        p.empresa_id === scope.empresa_id && p.unidade_id === scope.unidade_id)) throw new Error('REFERENCIA_FORA_DO_ESCOPO');
    const rows = this.state[table] ??= [];
    if (rows.some(r => r.idempotency_key === row.idempotency_key)) throw new Error('IDEMPOTENCIA_CONFLITANTE');
    // Espelho dos CHECK/FK da 044 (D-131): tipo manual exige autor e motivo; recebimento só do mesmo cliente,
    // unidade e empresa, e só para os tipos que o recebimento gera.
    if (table === 'client_wallet_ledger') {
      if (row.reason != null && !String(row.reason).trim()) throw new Error('MOTIVO_INVALIDO');
      if (MANUAIS_044.includes(row.tx_type) && (!row.created_by_user_id || row.reason == null)) throw new Error('AUDITORIA_OBRIGATORIA');
      if (row.cash_receipt_id) {
        const receipt = (this.state.caixa_recebimentos_carteira || []).find(r => r.id === row.cash_receipt_id);
        if (!receipt || receipt.empresa_id !== scope.empresa_id || receipt.unidade_id !== scope.unidade_id || receipt.cliente_id !== row.cliente_id) {
          throw new Error('REFERENCIA_FORA_DO_ESCOPO');
        }
        if (!['manual_credit_deposit', 'debt_settled_manual'].includes(row.tx_type)) throw new Error('RECEBIMENTO_TIPO_INVALIDO');
      }
    }
    if (table === 'professional_wallet_ledger') assert045(this.state, scope, row, rows);
    if (row.reference_ledger_id && !rows.some(r => r.id === row.reference_ledger_id && r.empresa_id === scope.empresa_id &&
        r.unidade_id === scope.unidade_id && r.cliente_id === row.cliente_id && r.professional_id === row.professional_id)) {
      throw new Error('REFERENCIA_FORA_DO_ESCOPO');
    }
    const entry = { ...row, ...scope, id: randomUUID(), created_at: this.now || new Date().toISOString() };
    if (table === 'client_wallet_ledger') entry.lot_sequence = String(rows.length + 1);
    rows.push(structuredClone(entry));
    return entry;
  }
}

module.exports = { fields, pgError, PostgresLedgerRepository, MemoryLedgerRepository };
