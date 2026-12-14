const { fields } = require('../repositories/LedgerRepository');
const { computeCotaParte } = require('../engines/insights/cotaParte');
const clock = require('../config/clock');

const wallet = 'client_wallet_ledger';
const professional = 'professional_wallet_ledger';
const spendPrefix = 'wallet-spend/';
const min = -(1n << 63n), max = (1n << 63n) - 1n;
const optional = new Set(['unidade_id', 'order_id', 'payment_intent_id', 'agendamento_id', 'expires_at', 'reference_ledger_id',
  'created_by_user_id', 'reason', 'cash_receipt_id', 'settlement_batch_id']);
const choices = {
  bucket_type: ['cashback_expiring', 'free_credit_non_expiring', 'debt_ledger'],
  // 045 (D-140): payout, payout_reversal, opening_balance e tip_reversal publicados no CHECK.
  tax_classification: ['partner_quota', 'tip_exempt', 'indemnity_no_show', 'advance_offset', 'bonus',
    'payout', 'payout_reversal', 'opening_balance', 'tip_reversal'],
  direction: ['inflow', 'outflow']
};

function cents(value) {
  if (typeof value !== 'bigint' && !Number.isSafeInteger(value) &&
      !(typeof value === 'string' && /^-?\d{1,19}$/.test(value))) throw new Error('CENTAVOS_INVALIDOS');
  const n = BigInt(value);
  if (n < min || n > max) throw new Error('CENTAVOS_FORA_DO_INTERVALO');
  return n;
}
function key(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 512 || value.startsWith(spendPrefix)) throw new Error('CHAVE_INVALIDA');
  return value;
}
function scopeFor(scope, table) {
  if (!scope?.empresa_id || (!scope.unidade_id && table !== 'tenant_credit_ledger')) throw new Error('ESCOPO_OBRIGATORIO');
  return { empresa_id: scope.empresa_id, unidade_id: scope.unidade_id ?? null };
}
function normalize(table, row) {
  if (!Object.hasOwn(fields, table)) throw new Error('LEDGER_DESCONHECIDO');
  const record = { idempotency_key: key(row.idempotency_key) };
  for (const name of fields[table]) {
    if (name === 'balance_after_cents') continue;
    const v = row[name];
    if (v == null && optional.has(name)) { record[name] = null; continue; }
    if (name.endsWith('_cents')) { record[name] = cents(v).toString(); continue; }
    if (typeof v !== 'string' || !v.trim() || (choices[name] && !choices[name].includes(v))) throw new Error('CAMPO_INVALIDO_' + name);
    record[name] = name === 'expires_at' ? new Date(v).toISOString() : v;
  }
  if (table === 'tenant_credit_ledger' && cents(record.unit_cost_snapshot_cents) < 0n) throw new Error('CUSTO_NEGATIVO');
  if (table === wallet) {
    if ((record.bucket_type === 'cashback_expiring') !== Boolean(record.expires_at) || record.reference_ledger_id ||
        (record.bucket_type !== 'debt_ledger' && cents(record.amount_cents) <= 0n)) throw new Error('LOTE_INVALIDO');
  }
  if (table === 'cash_flow_ledger' && (!['scheduled', 'settled', 'reconciled'].includes(record.status) ||
      cents(record.gross_cents) < 0n || cents(record.mdr_fee_cents) < 0n || cents(record.net_cents) < 0n ||
      cents(record.net_cents) !== cents(record.gross_cents) - cents(record.mdr_fee_cents) ||
      !/^\d{4}-\d\d-\d\d$/.test(record.settlement_date) ||
      new Date(record.settlement_date + 'T00:00:00Z').toISOString().slice(0, 10) !== record.settlement_date)) throw new Error('FLUXO_INVALIDO');
  if (table === 'reconciliation_ledger' && (!['matched', 'divergence_open', 'resolved'].includes(record.status) ||
      cents(record.divergence_cents) !== cents(record.settled_cents) - cents(record.expected_cents) ||
      (record.status === 'matched' && cents(record.divergence_cents) !== 0n))) throw new Error('CONCILIACAO_INVALIDA');
  return record;
}
function same(row, record) {
  return Object.entries(record).every(([k, value]) => {
    if (row[k] instanceof Date) return k === 'settlement_date' ? row[k].toISOString().slice(0,10) === value : row[k].toISOString() === value;
    return (row[k] ?? null) === value;
  });
}
function remainingBalance(rows, field) {
  return rows.reduce((total, row) => total + cents(row[field]), 0n);
}

class LedgerService {
  constructor(store) { this.store = store; }

  async append(scope, entries, { tx } = {}) {
    if (!tx) return this.store.transaction(t => this.append(scope, entries, { tx: t }));
    const result = [];
    for (const { table, record } of entries) {
      const tenant = scopeFor(scope, table);
      await tx.ledger.lock(tenant);
      const row = normalize(table, record);
      const [previous] = await tx.ledger.rows(tenant, table, { idempotency_key: row.idempotency_key });
      if (previous) {
        if (!same(previous, row)) throw new Error('IDEMPOTENCIA_CONFLITANTE');
        result.push(structuredClone(previous));
        continue;
      }
      if (table === wallet || table === professional) {
        const account = table === wallet ? 'cliente_id' : 'professional_id';
        const field = table === wallet ? 'amount_cents' : 'net_cents';
        const balance = await tx.ledger.balance(tenant, table, row[account]);
        row.balance_after_cents = cents(balance + cents(row[field])).toString();
      }
      result.push(await tx.ledger.insert(tenant, table, row));
    }
    return result;
  }

  // Débito FIFO nos lotes. Opcional (D-131, ajuste compensatório): tx_type, autor e motivo gravados em cada
  // débito; bucket_type restringe aos lotes daquele balde; reference_ledger_id consome só aquele lote.
  async spendWallet(scope, { cliente_id, amount_cents, idempotency_key, order_id = null, agendamento_id = null,
    tx_type = 'debit', created_by_user_id = null, reason = null, bucket_type = null, reference_ledger_id = null }, { tx } = {}) {
    const request = { cliente_id, amount_cents, idempotency_key, order_id, agendamento_id, tx_type, created_by_user_id, reason, bucket_type, reference_ledger_id };
    if (!tx) return this.store.transaction(t => this.spendWallet(scope, request, { tx: t }));
    const tenant = scopeFor(scope, wallet);
    const requested = cents(amount_cents), operation = key(idempotency_key);
    if (!cliente_id || requested <= 0n) throw new Error('DEBITO_INVALIDO');
    const prefix = spendPrefix + operation.length + '/' + operation + '/';
    await tx.ledger.lock(tenant);
    const replay = await tx.ledger.walletReplay(tenant, cliente_id, prefix);
    if (replay.length) {
      if (remainingBalance(replay, 'amount_cents') !== -requested ||
          replay.some(r => r.order_id !== order_id || r.agendamento_id !== agendamento_id || r.tx_type !== tx_type ||
            (r.created_by_user_id ?? null) !== created_by_user_id || (r.reason ?? null) !== reason)) throw new Error('IDEMPOTENCIA_CONFLITANTE');
      return structuredClone(replay.sort((a,b) => Number(a.idempotency_key.slice(prefix.length)) - Number(b.idempotency_key.slice(prefix.length))));
    }
    const credits = (await tx.ledger.availableCredits(tenant, cliente_id, clock.agora()))
      .filter(c => (!bucket_type || c.bucket_type === bucket_type) && (!reference_ledger_id || c.id === reference_ledger_id));
    let needed = requested, balance = await tx.ledger.balance(tenant, wallet, cliente_id);
    const debits = [];
    for (const credit of credits) {
      const available = cents(credit.available);
      const amount = available < needed ? available : needed;
      balance -= amount;
      debits.push({ cliente_id, order_id, agendamento_id, tx_type, created_by_user_id, reason, cash_receipt_id: null, bucket_type: credit.bucket_type,
        amount_cents: (-amount).toString(), expires_at: credit.expires_at, reference_ledger_id: credit.id,
        balance_after_cents: cents(balance).toString(), idempotency_key: prefix + debits.length });
      needed -= amount;
      if (needed === 0n) break;
    }
    if (needed > 0n) throw new Error('SALDO_INSUFICIENTE');
    const result = [];
    for (const debit of debits) result.push(await tx.ledger.insert(tenant, wallet, debit));
    return result;
  }

  // Projetar item a item evita somar BIGINT com Number; os campos de
  // origem são INTEGER do checkout fechado, lido do repositório.
  async postPartnerQuota(scope, orderId, { tx } = {}) {
    if (!tx) return this.store.transaction(t => this.postPartnerQuota(scope, orderId, { tx: t }));
    const tenant = scopeFor(scope, professional);
    await tx.ledger.lock(tenant);
    const { comando, itens } = await tx.ledger.closedOrder(tenant, orderId);
    const entries = [];
    for (const item of itens) {
      if (!item.profissional_id) continue;
      for (const value of [item.valor_liquido_centavos, item.receita_empresa_centavos, item.comissao_centavos]) {
        if (!Number.isSafeInteger(Number(cents(value)))) throw new Error('ITEM_FORA_DO_INTERVALO');
      }
      const cota = computeCotaParte({ comandos: [comando], comandoItens: [item], mes: String(comando.data).slice(0,7) });
      const amount = cents(cota.cotaParteProfissionaisCentavos).toString();
      entries.push({ table: professional, record: { professional_id: item.profissional_id, source_type: 'comando_item',
        source_id: item.id, idempotency_key: 'cota-parte/' + item.id, tax_classification: 'partner_quota',
        gross_cents: amount, gateway_fee_cents: '0', supply_cost_cents: '0', net_cents: amount, status: 'posted' } });
    }
    return this.append(tenant, entries, { tx });
  }
}

module.exports = { LedgerService };
