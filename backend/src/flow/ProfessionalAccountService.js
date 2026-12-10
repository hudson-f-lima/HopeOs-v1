const { createAppError } = require('../errors');
const repo = require('../repositories/Onda05Repository');
const { equipeComSaldoDoLedger } = require('../services/alertasFinanceiros');

function cents(value, field = 'valor') {
  if (typeof value === 'bigint') return value;
  if (Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?\d{1,19}$/.test(value.trim())) return BigInt(value.trim());
  throw createAppError('INVALID_INTEGER_CENTS', `${field} deve ser inteiro em centavos.`, 422, { field });
}

function nonNeg(value, field) {
  const n = cents(value ?? 0, field);
  if (n < 0n) throw createAppError('NEGATIVE_AMOUNT_NOT_ALLOWED', `${field} não pode ser negativo.`, 422, { field });
  return n;
}

function requireScope(scope) {
  if (!scope?.empresa_id || !scope?.unidade_id) {
    throw createAppError('ESCOPO_OBRIGATORIO', 'empresa_id e unidade_id são obrigatórios.', 422);
  }
}

function validateIsoDate(value, field) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw createAppError('INVALID_DATE', `${field} deve estar no formato YYYY-MM-DD.`, 422, { field });
  }
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    throw createAppError('INVALID_DATE', `${field} inválida.`, 422, { field });
  }
  return value;
}

function daysBetweenInclusive(startIso, endIso) {
  const a = Date.parse(`${startIso}T00:00:00Z`);
  const b = Date.parse(`${endIso}T00:00:00Z`);
  if (b < a) throw createAppError('INVALID_PERIOD', 'period_end deve ser >= period_start.', 422);
  return Math.floor((b - a) / 86_400_000) + 1;
}

function daysInMonth(dateIso) {
  const [y, m] = dateIso.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function calculateNetCommissionCents({
  unit_price_cents,
  commission_pct_bps,
  gateway_fee_cents = 0,
  discount_gateway_fee = false,
  supply_cost_cents = 0,
  discount_supply_cost = false
}) {
  const price = nonNeg(unit_price_cents, 'unit_price_cents');
  const bps = nonNeg(commission_pct_bps, 'commission_pct_bps');
  if (bps > 10_000n) throw createAppError('INVALID_BPS', 'commission_pct_bps deve ficar entre 0 e 10000.', 422);
  const fee = discount_gateway_fee ? nonNeg(gateway_fee_cents, 'gateway_fee_cents') : 0n;
  const supply = discount_supply_cost ? nonNeg(supply_cost_cents, 'supply_cost_cents') : 0n;
  const base = price > fee ? price - fee : 0n;
  const gross = (base * bps + 5000n) / 10_000n;
  const net = gross > supply ? gross - supply : 0n;
  return net.toString();
}

class ProfessionalAccountService {
  constructor({ store, ledger, clock = Date.now }) {
    this.store = store;
    this.ledger = ledger;
    this.clock = clock;
  }

  async postLedgerEntry(scope, entry, { tx } = {}) {
    requireScope(scope);
    if (!tx) return this.store.transaction(t => this.postLedgerEntry(scope, entry, { tx: t }));
    await repo.lockScope(tx, scope);
    const acc = await repo.getOrCreateProfessionalAccountForUpdate(tx, scope, entry.professional_id);
    const [existing] = await tx.ledger.rows(scope, 'professional_wallet_ledger', { idempotency_key: entry.idempotency_key });
    if (existing) {
      if (existing.professional_id !== entry.professional_id ||
          String(existing.net_cents) !== String(cents(entry.net_cents, 'net_cents')) ||
          existing.tax_classification !== entry.tax_classification) {
        throw createAppError('IDEMPOTENCY_CONFLICT', 'Chave de lançamento profissional divergente.', 409);
      }
      return { idempotent: true, entry: existing, account: acc };
    }
    const [created] = await this.ledger.append(scope, [{ table: 'professional_wallet_ledger', record: entry }], { tx });
    const updatedAvail = cents(acc.available_balance_cents, 'available_balance_cents') + cents(created.net_cents, 'net_cents');
    const updatedAcc = await repo.updateProfessionalAccount(tx, scope, entry.professional_id, {
      available_balance_cents: updatedAvail.toString()
    });
    return { idempotent: false, entry: created, account: updatedAcc };
  }

  async recordOrderTips(scope, { order_id, tips = [] }, { tx } = {}) {
    requireScope(scope);
    if (!order_id || !Array.isArray(tips) || tips.length === 0) {
      throw createAppError('INVALID_TIPS', 'order_id e ao menos uma gorjeta são obrigatórios.', 422);
    }
    if (!tx) return this.store.transaction(t => this.recordOrderTips(scope, { order_id, tips }, { tx: t }));

    await repo.lockScope(tx, scope);
    const order = await repo.getOrder(tx, scope.empresa_id, order_id, scope.unidade_id);
    if (!order) throw createAppError('ORDER_NOT_FOUND', 'Comanda não encontrada.', 404);

    const existingTips = await repo.listOrderTips(tx, scope, { order_id });
    const reqKeys = new Set(tips.map(t => t.idempotency_key));
    if (existingTips.some(t => !reqKeys.has(t.idempotency_key))) {
      throw createAppError('ORDER_TIPS_ALREADY_RECORDED', 'Gorjetas já lançadas para esta comanda com outra chave.', 409);
    }

    const savedTips = [];
    let addedOrderTotal = 0n;

    for (const tip of tips) {
      const amount = cents(tip.amount_cents, 'amount_cents');
      if (amount <= 0n) throw createAppError('INVALID_TIP_AMOUNT', 'Gorjeta deve ser maior que zero.', 422);
      if (!tip.professional_id || typeof tip.idempotency_key !== 'string' || !tip.idempotency_key.trim()) {
        throw createAppError('INVALID_TIP_FIELDS', 'professional_id e idempotency_key são obrigatórios.', 422);
      }
      const { row, idempotent } = await repo.insertOrderTip(tx, scope, {
        order_id,
        professional_id: tip.professional_id,
        amount_cents: amount.toString(),
        idempotency_key: tip.idempotency_key
      });
      await this.postLedgerEntry(scope, {
        professional_id: tip.professional_id,
        source_type: 'order_tip',
        source_id: row.id,
        gross_cents: amount.toString(),
        gateway_fee_cents: '0',
        supply_cost_cents: '0',
        net_cents: amount.toString(),
        status: 'posted',
        tax_classification: 'tip_exempt',
        idempotency_key: `order-tip/${tip.idempotency_key}`
      }, { tx });
      if (!idempotent) addedOrderTotal += amount;
      savedTips.push({ ...row, idempotent, salon_revenue_cents: '0' });
    }

    if (addedOrderTotal > 0n) {
      const newTipsTotal = nonNeg(order.tips_total_cents ?? 0, 'tips_total_cents') + addedOrderTotal;
      await repo.updateOrderOnda05Fields(tx, scope.empresa_id, order_id, {
        tips_total_cents: newTipsTotal.toString()
      });
    }

    return {
      order_id,
      tips: savedTips,
      salon_revenue_cents: '0',
      tax_classification: 'tip_exempt'
    };
  }

  async requestAdvance(scope, { professional_id, total_amount_cents, installments_total = 1, idempotency_key }, { tx } = {}) {
    requireScope(scope);
    if (!professional_id) throw createAppError('PROFESSIONAL_REQUIRED', 'professional_id obrigatório.', 422);
    const amount = cents(total_amount_cents, 'total_amount_cents');
    if (amount <= 0n) throw createAppError('INVALID_ADVANCE_AMOUNT', 'Valor do vale deve ser positivo.', 422);
    const installments = Number(installments_total);
    if (!Number.isInteger(installments) || installments < 1 || installments > 60) {
      throw createAppError('INVALID_INSTALLMENTS', 'Parcelamento deve ser inteiro entre 1 e 60.', 422);
    }
    if (typeof idempotency_key !== 'string' || !idempotency_key.trim()) {
      throw createAppError('IDEMPOTENCY_REQUIRED', 'idempotency_key obrigatório.', 422);
    }
    if (!tx) {
      return this.store.transaction(t => this.requestAdvance(scope, {
        professional_id, total_amount_cents, installments_total, idempotency_key
      }, { tx: t }));
    }

    await repo.lockScope(tx, scope);
    const existing = await repo.findAdvanceByKey(tx, idempotency_key);
    if (existing) {
      if (existing.empresa_id !== scope.empresa_id || existing.unidade_id !== scope.unidade_id ||
          existing.professional_id !== professional_id || String(existing.total_amount_cents) !== amount.toString() ||
          Number(existing.installments_total) !== installments) {
        throw createAppError('IDEMPOTENCY_CONFLICT', 'idempotencyKey de vale divergente.', 409);
      }
      const acc = await repo.getOrCreateProfessionalAccountForUpdate(tx, scope, professional_id);
      return { idempotent: true, advance: existing, account: acc };
    }

    const acc = await repo.getOrCreateProfessionalAccountForUpdate(tx, scope, professional_id);
    const avail = cents(acc.available_balance_cents, 'available_balance_cents');
    const openVales = nonNeg(acc.open_vales_balance_cents, 'open_vales_balance_cents');
    const maxPct = BigInt(acc.max_advance_pct ?? 80);
    const producedBase = avail + openVales;
    const maxTotalVales = producedBase > 0n ? (producedBase * maxPct) / 100n : 0n;
    const maxAdditional = maxTotalVales > openVales ? maxTotalVales - openVales : 0n;

    if (amount > maxAdditional || amount > avail) {
      throw createAppError(
        'ADVANCE_LIMIT_EXCEEDED',
        `Vale excede o limite de ${acc.max_advance_pct}% do saldo produzido disponível.`,
        422,
        {
          requested_cents: amount.toString(),
          max_allowed_additional_cents: maxAdditional.toString(),
          max_advance_pct: acc.max_advance_pct,
          produced_balance_cents: producedBase.toString(),
          open_vales_balance_cents: openVales.toString()
        }
      );
    }

    const advance = await repo.insertAdvance(tx, scope, {
      professional_id,
      total_amount_cents: amount.toString(),
      installments_total: installments,
      installments_paid: 0,
      remaining_amount_cents: amount.toString(),
      status: 'open',
      idempotency_key
    });

    await this.ledger.append(scope, [{
      table: 'professional_wallet_ledger',
      record: {
        professional_id,
        source_type: 'professional_advance',
        source_id: advance.id,
        gross_cents: (-amount).toString(),
        gateway_fee_cents: '0',
        supply_cost_cents: '0',
        net_cents: (-amount).toString(),
        status: 'posted',
        tax_classification: 'advance_offset',
        idempotency_key: `advance/${idempotency_key}`
      }
    }], { tx });

    const updatedAcc = await repo.updateProfessionalAccount(tx, scope, professional_id, {
      available_balance_cents: (avail - amount).toString(),
      open_vales_balance_cents: (openVales + amount).toString()
    });

    return { idempotent: false, advance, account: updatedAcc };
  }

  async generateSettlementBatch(scope, {
    professional_id,
    period_start,
    period_end,
    nfse_reference = null,
    pro_rata_days = null,
    period_total_days = null,
    idempotency_key
  }, { tx } = {}) {
    requireScope(scope);
    if (!professional_id) throw createAppError('PROFESSIONAL_REQUIRED', 'professional_id obrigatório.', 422);
    const start = validateIsoDate(period_start, 'period_start');
    const end = validateIsoDate(period_end, 'period_end');
    if (end < start) throw createAppError('INVALID_PERIOD', 'period_end deve ser maior ou igual a period_start.', 422);
    if (typeof idempotency_key !== 'string' || !idempotency_key.trim()) {
      throw createAppError('IDEMPOTENCY_REQUIRED', 'idempotency_key obrigatório.', 422);
    }
    const cleanNfse = nfse_reference ? String(nfse_reference).trim() : null;
    if (!tx) {
      return this.store.transaction(t => this.generateSettlementBatch(scope, {
        professional_id, period_start: start, period_end: end, nfse_reference: cleanNfse,
        pro_rata_days, period_total_days, idempotency_key
      }, { tx: t }));
    }

    await repo.lockScope(tx, scope);
    const existing = await repo.findSettlementBatchByKey(tx, idempotency_key);
    if (existing) {
      const sameEnd = String(existing.period_end).slice(0, 10) === end;
      const sameStart = String(existing.period_start).slice(0, 10) === start;
      if (existing.empresa_id !== scope.empresa_id || existing.unidade_id !== scope.unidade_id ||
          existing.professional_id !== professional_id || !sameStart || !sameEnd ||
          (existing.nfse_reference ?? null) !== cleanNfse) {
        throw createAppError('IDEMPOTENCY_CONFLICT', 'idempotencyKey de fechamento divergente.', 409);
      }
      return { idempotent: true, batch: existing };
    }

    const existingBatches = await repo.listSettlementBatches(tx, scope, professional_id);
    const overlap = existingBatches.find(b =>
      b.status !== 'cancelled' &&
      String(b.period_start).slice(0, 10) <= end &&
      String(b.period_end).slice(0, 10) >= start
    );
    if (overlap) {
      throw createAppError('SETTLEMENT_PERIOD_OVERLAP', 'Já existe lote de fechamento sobreposto para este período.', 409);
    }

    const acc = await repo.getOrCreateProfessionalAccountForUpdate(tx, scope, professional_id);
    const allEntries = await tx.ledger.rows(scope, 'professional_wallet_ledger', { professional_id });
    const inPeriod = allEntries.filter(e => {
      const day = (e.created_at instanceof Date ? e.created_at.toISOString() : String(e.created_at)).slice(0, 10);
      return day >= start && day <= end;
    });

    let pureCommission = 0n;
    let bonus = 0n;
    let tips = 0n;
    let indemnity = 0n;

    for (const e of inPeriod) {
      const net = cents(e.net_cents, 'net_cents');
      if (e.tax_classification === 'partner_quota') pureCommission += net;
      else if (e.tax_classification === 'bonus') bonus += net;
      else if (e.tax_classification === 'tip_exempt') tips += net;
      else if (e.tax_classification === 'indemnity_no_show') indemnity += net;
    }

    const monthlyGuarantee = nonNeg(acc.min_guarantee_monthly_cents ?? 0, 'min_guarantee_monthly_cents');
    const activeDays = pro_rata_days != null ? Number(pro_rata_days) : daysBetweenInclusive(start, end);
    const totalDays = period_total_days != null ? Number(period_total_days) : daysInMonth(start);
    if (!Number.isInteger(activeDays) || activeDays < 0 || !Number.isInteger(totalDays) || totalDays <= 0) {
      throw createAppError('INVALID_PRO_RATA', 'Dias pró-rata inválidos.', 422);
    }
    const effectiveDays = Math.min(activeDays, totalDays);
    const proRataGuarantee = (monthlyGuarantee * BigInt(effectiveDays)) / BigInt(totalDays);
    // Garantia mínima confrontada EXCLUSIVAMENTE contra comissão pura (bônus, gorjeta e indenização ficam por fora)
    const minGuaranteeTopup = proRataGuarantee > pureCommission ? proRataGuarantee - pureCommission : 0n;

    const openAdvances = await repo.listOpenAdvancesForUpdate(tx, scope, professional_id);
    let advancesOffset = 0n;
    for (const adv of openAdvances) {
      const rem = nonNeg(adv.remaining_amount_cents, 'remaining_amount_cents');
      if (rem === 0n) continue;
      const remInstallments = BigInt(Math.max(1, Number(adv.installments_total) - Number(adv.installments_paid)));
      const installment = remInstallments <= 1n ? rem : rem / remInstallments;
      const nextPaid = Number(adv.installments_paid) + 1;
      const nextRem = rem - installment;
      await repo.updateAdvance(tx, scope, adv.id, {
        installments_paid: nextPaid,
        remaining_amount_cents: nextRem.toString(),
        status: nextRem === 0n ? 'settled' : 'open'
      });
      advancesOffset += installment;
    }

    const netPayout = pureCommission + minGuaranteeTopup + bonus + tips + indemnity - advancesOffset;
    const batch = await repo.insertSettlementBatch(tx, scope, {
      professional_id,
      period_start: start,
      period_end: end,
      pure_commission_cents: pureCommission.toString(),
      min_guarantee_topup_cents: minGuaranteeTopup.toString(),
      bonus_cents: bonus.toString(),
      tips_cents: tips.toString(),
      indemnity_no_show_cents: indemnity.toString(),
      advances_offset_cents: advancesOffset.toString(),
      net_payout_cents: netPayout.toString(),
      nfse_reference: cleanNfse,
      status: cleanNfse ? 'approved' : 'draft',
      idempotency_key
    });

    if (minGuaranteeTopup > 0n) {
      await this.ledger.append(scope, [{
        table: 'professional_wallet_ledger',
        record: {
          professional_id,
          source_type: 'min_guarantee_topup',
          source_id: batch.id,
          gross_cents: minGuaranteeTopup.toString(),
          gateway_fee_cents: '0',
          supply_cost_cents: '0',
          net_cents: minGuaranteeTopup.toString(),
          status: 'posted',
          tax_classification: 'bonus',
          idempotency_key: `guarantee-topup/${idempotency_key}`
        }
      }], { tx });
    }

    const currentAvail = cents(acc.available_balance_cents, 'available_balance_cents');
    const currentOpenVales = nonNeg(acc.open_vales_balance_cents, 'open_vales_balance_cents');
    await repo.updateProfessionalAccount(tx, scope, professional_id, {
      available_balance_cents: (currentAvail + minGuaranteeTopup).toString(),
      open_vales_balance_cents: (currentOpenVales > advancesOffset ? currentOpenVales - advancesOffset : 0n).toString()
    });

    return {
      idempotent: false,
      batch,
      pro_rata_guarantee_cents: proRataGuarantee.toString(),
      outside_guarantee_cents: (bonus + tips + indemnity).toString()
    };
  }

  // Consolidado da unidade (Ganhos, gestão): duas leituras em lote, sem trava e sem criar conta.
  // O vale já sai do disponível quando é lançado (requestAdvance), então o líquido a pagar é o próprio
  // disponível; "produzido" = disponível + vales em aberto (a mesma base do limite de vale).
  async getTeamSummary(scope, { tx } = {}) {
    requireScope(scope);
    if (!tx) {
      const run = t => this.getTeamSummary(scope, { tx: t });
      return typeof this.store.readOnly === 'function' ? this.store.readOnly(run) : this.store.transaction(run);
    }
    const rows = await equipeComSaldoDoLedger(tx, scope);
    let totDisp = 0n; let totVales = 0n;
    const colaboradores = rows.map(r => {
      const disp = cents(r.available_balance_cents ?? 0, 'available_balance_cents');
      const vales = nonNeg(r.open_vales_balance_cents ?? 0, 'open_vales_balance_cents');
      totDisp += disp; totVales += vales;
      return {
        profissional_id: r.professional_id,
        nome: r.nome || null,
        tem_conta: Boolean(r.account_id),
        disponivel_centavos: disp.toString(),
        vales_aberto_centavos: vales.toString(),
        liquido_centavos: disp.toString(),
        produzido_centavos: (disp + vales).toString()
      };
    });
    return {
      unidade_id: scope.unidade_id,
      colaboradores,
      totais: {
        total_disponivel_centavos: totDisp.toString(),
        total_vales_aberto_centavos: totVales.toString(),
        total_liquido_centavos: totDisp.toString(),
        total_produzido_centavos: (totDisp + totVales).toString()
      }
    };
  }

  async getAccountSummary(scope, professionalId, { period_start = null, period_end = null } = {}, { tx } = {}) {
    requireScope(scope);
    if (!professionalId) throw createAppError('PROFESSIONAL_REQUIRED', 'professional_id obrigatório.', 422);
    // Consulta: não cria a conta nem trava a linha. Sem conta ainda, o resumo sai zerado com os padrões da
    // criação; a conta só nasce num fluxo de escrita (comissão, vale, fechamento).
    if (!tx) {
      const run = t => this.getAccountSummary(scope, professionalId, { period_start, period_end }, { tx: t });
      return typeof this.store.readOnly === 'function' ? this.store.readOnly(run) : this.store.transaction(run);
    }
    const armazenada = (await repo.getProfessionalAccountReadOnly(tx, scope, professionalId))
      || repo.emptyProfessionalAccount(scope, professionalId);
    const entries = await tx.ledger.rows(scope, 'professional_wallet_ledger', { professional_id: professionalId });
    const acc = { ...armazenada, available_balance_cents: entries.reduce((total, e) => total + cents(e.net_cents), 0n).toString() };
    const formatDay = new Intl.DateTimeFormat('en-CA', { timeZone: require('../config/env').env.APP_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
    const filtered = (period_start && period_end)
      ? entries.filter(e => {
          const raw = e.created_at instanceof Date ? e.created_at.toISOString() : String(e.created_at);
          const date = new Date(raw);
          const day = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : Number.isFinite(date.getTime())
            ? formatDay.format(date) : '';
          return day >= period_start && day <= period_end;
        })
      : entries;

    const totals = { partner_quota: 0n, bonus: 0n, tip_exempt: 0n, indemnity_no_show: 0n, advance_offset: 0n };
    for (const e of filtered) {
      if (Object.hasOwn(totals, e.tax_classification)) {
        totals[e.tax_classification] += cents(e.net_cents, 'net_cents');
      }
    }

    const avail = cents(acc.available_balance_cents, 'available_balance_cents');
    const openVales = nonNeg(acc.open_vales_balance_cents, 'open_vales_balance_cents');
    const maxPct = BigInt(acc.max_advance_pct ?? 80);
    const producedBase = avail + openVales;
    const maxTotalVales = producedBase > 0n ? (producedBase * maxPct) / 100n : 0n;
    const remainingAdvanceAllowance = maxTotalVales > openVales ? (maxTotalVales - openVales < avail ? maxTotalVales - openVales : avail) : 0n;

    const [advances, batches] = await Promise.all([
      repo.listAdvances(tx, scope, professionalId),
      repo.listSettlementBatches(tx, scope, professionalId)
    ]);

    return {
      account: acc,
      produced_base_cents: producedBase.toString(),
      remaining_advance_allowance_cents: remainingAdvanceAllowance.toString(),
      totals_cents: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, v.toString()])),
      advances,
      batches,
      entries: filtered.slice().sort((a,b) => new Date(b.created_at).getTime()-new Date(a.created_at).getTime() || String(b.id).localeCompare(String(a.id))).slice(0,25)
    };
  }
}

module.exports = {
  ProfessionalAccountService,
  calculateNetCommissionCents
};
