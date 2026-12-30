const { createAppError } = require('../errors');
const { env } = require('../config/env');
const repo = require('../repositories/Onda05Repository');
const { equipeComSaldoDoLedger } = require('../services/alertasFinanceiros');
const { agruparPreviaPeriodoLedger } = require('./previaPeriodoLedger');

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

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isCalendarDate(value) {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validateIsoDate(value, field) {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) {
    throw createAppError('INVALID_DATE', `${field} deve estar no formato YYYY-MM-DD.`, 422, { field });
  }
  if (!isCalendarDate(value)) {
    throw createAppError('INVALID_DATE', `${field} inválida.`, 422, { field });
  }
  return value;
}

// Datas civis já pertencem ao período informado. Instantes precisam do fuso da instalação.
// Extrato: em que grupo do resumo cada lançamento entra. Origem nova cai em "outros", nunca some.
const GRUPOS_EXTRATO = ['comissoes', 'gorjetas', 'estornos', 'vales', 'pagamentos', 'outros'];
const GRUPO_POR_ORIGEM = {
  comando_item: 'comissoes', subscription_cycle: 'comissoes', order_tip: 'gorjetas', comanda_estorno_item: 'estornos',
  comanda_estorno_gorjeta: 'estornos', professional_advance: 'vales', settlement_batch: 'pagamentos', settlement_batch_reversal: 'pagamentos'
};
const grupoDoLancamento = e => GRUPO_POR_ORIGEM[e.source_type] || 'outros';

function diaLocal(value) {
  if (typeof value === 'string' && ISO_DATE.test(value)) return isCalendarDate(value) ? value : '';
  if (typeof value !== 'string' && typeof value !== 'number' && !(value instanceof Date)) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return date.toLocaleDateString('en-CA', { timeZone: env.APP_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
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

function menorCentavos(a, b) { return a < b ? a : b; }
function positivo(valor) { return valor > 0n ? valor : 0n; }

// Uma conta apenas para extrato e concessão. O acordo novo permanece sem
// chamador: só poderá ser usado com base pura conciliada e vigência comprovada.
function calculateAdvanceAllowanceCents({ available, openVales, maxPct, agreement }) {
  let producedBase = available + openVales;
  let availableToAdvance = available;
  if (agreement !== undefined) {
    if (agreement === null || agreement.pureProduced == null || agreement.pureAvailable == null) {
      throw createAppError('ADVANCE_AGREEMENT_BASE_REQUIRED', 'Base de comissão do acordo indisponível.', 422);
    }
    producedBase = nonNeg(agreement.pureProduced, 'pureProduced');
    const pureAvailable = nonNeg(agreement.pureAvailable, 'pureAvailable');
    if (pureAvailable > producedBase || maxPct < 0n || maxPct > 100n) {
      throw createAppError('ADVANCE_AGREEMENT_BASE_INVALID', 'Base de comissão do acordo inválida.', 422);
    }
    availableToAdvance = menorCentavos(available, pureAvailable);
  }
  const maxTotalVales = producedBase > 0n ? (producedBase * maxPct) / 100n : 0n;
  let maxAdditional = positivo(maxTotalVales - openVales);
  // No acordo novo, nem o valor informado como limite pode incluir outras rubricas.
  if (agreement !== undefined) maxAdditional = menorCentavos(maxAdditional, positivo(availableToAdvance));
  const remaining = maxAdditional > 0n ? menorCentavos(maxAdditional, availableToAdvance) : 0n;
  return { producedBase, maxAdditional, remaining };
}


// O vale integral já foi debitado no ledger na concessão. O lote distribui essa
// apropriação, sem outro débito. Quando a parcela faria o repasse superar o saldo
// líquido, amortiza-se a diferença nos vales em aberto, na mesma ordem do desconto.
function planejarVales(vales, bruto, saldo) {
  let restanteBruto = bruto;
  const parcelas = vales.map(vale => {
    const saldoVale = nonNeg(vale.remaining_amount_cents, 'remaining_amount_cents');
    const faltantes = Math.max(1, vale.installments_total - vale.installments_paid);
    const prevista = saldoVale / BigInt(faltantes);
    const desconto = menorCentavos(prevista, restanteBruto);
    restanteBruto -= desconto;
    return { vale, saldoVale, prevista, desconto };
  });

  let extra = positivo(restanteBruto - saldo);
  for (const parcela of parcelas) {
    const antecipado = menorCentavos(extra, parcela.saldoVale - parcela.desconto);
    parcela.desconto += antecipado;
    extra -= antecipado;
  }
  // Um valor menor que o número de parcelas tem parcelas iniciais de zero
  // centavos. Avançar o contador preserva o resíduo para a última parcela.
  return parcelas.filter(p => p.desconto > 0n || (bruto > 0n && p.saldoVale > 0n && p.prevista === 0n));
}

function requireKey(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) {
    throw createAppError('IDEMPOTENCY_REQUIRED', 'idempotency_key obrigatório.', 422);
  }
  return value.trim();
}

function reviewedBatchesById(value) {
  if (!Array.isArray(value)) {
    throw createAppError('INVALID_PAYMENT_BATCHES', 'Informe os lotes revisados antes de confirmar o pagamento.', 422);
  }
  const byId = new Map();
  const professionals = new Set();
  for (const entry of value) {
    const { batch_id, professional_id, amount_cents } = entry ?? {};
    if (typeof batch_id !== 'string' || !batch_id || typeof professional_id !== 'string' || !professional_id ||
        byId.has(batch_id) || professionals.has(professional_id)) {
      throw createAppError('INVALID_PAYMENT_BATCHES', 'Informe um lote distinto por profissional.', 422);
    }
    const amount = cents(amount_cents, 'amount_cents');
    if (amount <= 0n) throw createAppError('PAYOUT_NOT_POSITIVE', 'Lote sem valor a pagar.', 422);
    byId.set(batch_id, { professional_id, amount });
    professionals.add(professional_id);
  }
  return byId;
}

function matchesReviewedBatch(reviewed, batch, amount) {
  const entry = reviewed.get(batch.id);
  return entry?.professional_id === batch.professional_id && entry.amount === amount;
}

function pagamentoPublico({ batch, payout, cash_flow_entry_id }) {
  return {
    professional_id: batch.professional_id, batch_id: batch.id, status: batch.status,
    net_payout_cents: String(batch.net_payout_cents), payout_ledger_id: payout.id,
    cash_flow_entry_id: cash_flow_entry_id ?? batch.cash_flow_entry_id ?? null
  };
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

    await tx.ledger.lock(scope);
    const acc = await repo.getOrCreateProfessionalAccountForUpdate(tx, scope, professional_id);
    const avail = await tx.ledger.balance(scope, 'professional_wallet_ledger', professional_id);
    const openVales = nonNeg(acc.open_vales_balance_cents, 'open_vales_balance_cents');
    const maxPct = BigInt(acc.max_advance_pct ?? 80);
    const { producedBase, maxAdditional } = calculateAdvanceAllowanceCents({
      available: avail, openVales, maxPct
    });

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
      if (existing.empresa_id !== scope.empresa_id || existing.unidade_id !== scope.unidade_id ||
          existing.professional_id !== professional_id || existing.period_start !== start || existing.period_end !== end ||
          (existing.nfse_reference ?? null) !== cleanNfse) {
        throw createAppError('IDEMPOTENCY_CONFLICT', 'idempotencyKey de fechamento divergente.', 409);
      }
      return { idempotent: true, batch: existing };
    }

    const existingBatches = await repo.listOverlappingSettlementBatches(tx, scope, professional_id, start, end);
    const overlap = existingBatches.find(b => b.status !== 'reversed');
    if (overlap) {
      throw createAppError('SETTLEMENT_PERIOD_OVERLAP', 'Já existe lote de fechamento sobreposto para este período.', 409);
    }

    await tx.ledger.lock(scope);
    const allEntries = await tx.ledger.rows(scope, 'professional_wallet_ledger', { professional_id });
    // Período em dias locais (APP_TIMEZONE), o mesmo recorte do extrato: venda às 22h de sábado em
    // São Paulo pertence a essa semana, não à seguinte (o dia UTC já virou).
    const inPeriod = allEntries.filter(e => {
      const day = diaLocal(e.created_at);
      return day >= start && day <= end;
    });

    let pureCommission = 0n;
    let bonus = 0n;
    let tips = 0n;
    let indemnity = 0n;

    for (const e of inPeriod) {
      const net = cents(e.net_cents, 'net_cents');
      if (e.tax_classification === 'partner_quota') pureCommission += net;
      // Topup de outro lote foi apropriado na competência dele, mesmo que o
      // lançamento no ledger tenha sido feito durante esta semana.
      else if (e.tax_classification === 'bonus' && e.source_type !== 'min_guarantee_topup') bonus += net;
      else if (e.tax_classification === 'tip_exempt' || e.tax_classification === 'tip_reversal') tips += net;
      else if (e.tax_classification === 'indemnity_no_show') indemnity += net;
    }
    if (pureCommission < 0n) {
      throw createAppError('NEGATIVE_PERIOD_COMMISSION', 'O saldo de comissão do período é negativo. Confira os estornos antes de fechar.', 422);
    }
    if (tips < 0n) {
      throw createAppError('TIP_SUBTOTAL_NEGATIVE', 'O saldo de gorjetas do período é negativo.', 409);
    }
    nonNeg(bonus, 'bonus_cents');
    nonNeg(indemnity, 'indemnity_no_show_cents');

    const acc = await repo.getOrCreateProfessionalAccountForUpdate(tx, scope, professional_id);
    const monthlyGuarantee = nonNeg(acc.min_guarantee_monthly_cents ?? 0, 'min_guarantee_monthly_cents');
    const activeDays = pro_rata_days != null ? Number(pro_rata_days) : daysBetweenInclusive(start, end);
    const totalDays = period_total_days != null ? Number(period_total_days) : daysInMonth(start);
    if (!Number.isInteger(activeDays) || activeDays < 0 || !Number.isInteger(totalDays) || totalDays <= 0) {
      throw createAppError('INVALID_PRO_RATA', 'Dias pró-rata inválidos.', 422);
    }
    const effectiveDays = Math.min(activeDays, totalDays);
    const proRataGuarantee = (monthlyGuarantee * BigInt(effectiveDays)) / BigInt(totalDays);
    // Garantia mínima confrontada EXCLUSIVAMENTE contra comissão pura (bônus, gorjeta e indenização ficam por fora)
    const estornado = existingBatches[0];
    const semReconciliacao = () => createAppError('SETTLEMENT_REOPEN_REVIEW_REQUIRED',
      'Confira o lote estornado antes de refechar. As apropriações anteriores precisam ser conciliadas.', 409);
    let minGuaranteeTopup = monthlyGuarantee > 0n ? positivo(proRataGuarantee - pureCommission) : 0n;
    let advancesOffset = 0n;
    let parcelas = [];
    const saldo = await tx.ledger.balance(scope, 'professional_wallet_ledger', professional_id);
    if (estornado) {
      // O estorno devolve somente o repasse. A garantia e o desconto originais
      // continuam apropriados e não são refeitos com as parcelas hoje abertas.
      if (estornado.period_start !== start || estornado.period_end !== end || existingBatches.some(b =>
        b.period_start !== start || b.period_end !== end ||
        cents(b.pure_commission_cents) !== pureCommission || cents(b.bonus_cents) !== bonus ||
        cents(b.tips_cents) !== tips || cents(b.indemnity_no_show_cents) !== indemnity ||
        b.advances_offset_cents !== estornado.advances_offset_cents ||
        b.min_guarantee_topup_cents !== estornado.min_guarantee_topup_cents
      )) throw semReconciliacao();
      minGuaranteeTopup = nonNeg(estornado.min_guarantee_topup_cents, 'min_guarantee_topup_cents');
      advancesOffset = nonNeg(estornado.advances_offset_cents, 'advances_offset_cents');
      const lotes = new Set(existingBatches.map(b => b.id));
      const garantias = allEntries.filter(e => e.source_type === 'min_guarantee_topup' && lotes.has(e.source_id));
      // O legado guarda o total por lote, sem vínculo individual das parcelas
      // com a competência. Dois estornos legados com vale exigem conferência.
      if ((existingBatches.length > 1 && advancesOffset > 0n) ||
          garantias.length !== (minGuaranteeTopup > 0n ? 1 : 0) ||
          (garantias.length && cents(garantias[0].net_cents) !== minGuaranteeTopup)) throw semReconciliacao();
    } else {
      const aberto = await repo.listOpenAdvancesForUpdate(tx, scope, professional_id);
      parcelas = planejarVales(aberto, pureCommission + minGuaranteeTopup + bonus + tips + indemnity,
        positivo(saldo + minGuaranteeTopup));
      advancesOffset = parcelas.reduce((total, p) => total + p.desconto, 0n);
    }

    const netPayout = pureCommission + minGuaranteeTopup + bonus + tips + indemnity - advancesOffset;
    if (estornado && (netPayout < 0n || netPayout > positivo(saldo))) throw semReconciliacao();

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

    if (!estornado && minGuaranteeTopup > 0n) {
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
          idempotency_key: `guarantee-topup/${scope.empresa_id}/${scope.unidade_id}/${professional_id}/${start}/${end}`
        }
      }], { tx });
    }

    for (const { vale, saldoVale, prevista, desconto } of parcelas) {
      const restante = saldoVale - desconto;
      await repo.updateAdvance(tx, scope, vale.id, {
        installments_paid: restante === 0n ? Number(vale.installments_total)
          : Number(vale.installments_paid) + Number(desconto >= prevista),
        remaining_amount_cents: restante.toString(),
        status: restante === 0n ? 'settled' : 'open'
      });
    }
    if (!estornado) {
      const openVales = nonNeg(acc.open_vales_balance_cents, 'open_vales_balance_cents');
      await repo.updateProfessionalAccount(tx, scope, professional_id, {
        available_balance_cents: (saldo + minGuaranteeTopup).toString(),
        open_vales_balance_cents: positivo(openVales - advancesOffset).toString()
      });
    }

    return {
      idempotent: false,
      batch,
      pro_rata_guarantee_cents: proRataGuarantee.toString(),
      outside_guarantee_cents: (bonus + tips + indemnity).toString()
    };
  }

  // ---------- 045 (D-140): pagar a equipe, estornar pagamento e NFSe do lote pago ----------
  // Uma função para pessoa e equipe (SPEC §4.2). Tudo ou nada: qualquer recusa dura desfaz a transação inteira;
  // lote já pago ou sem valor fica na lista de exceções e não é pago de novo. Pagamento só depois do corte
  // D-137 e da paridade dos PRs seguintes: preparar a rota não libera o uso (PRD §5).
  async payBatches(scope, { period_start, period_end, professional_id = null, expected_total_cents, expected_batches,
    idempotency_key, actor_user_id, guard = null }, { tx } = {}) {
    requireScope(scope);
    const start = validateIsoDate(period_start, 'period_start');
    const end = validateIsoDate(period_end, 'period_end');
    if (end < start) throw createAppError('INVALID_PERIOD', 'period_end deve ser maior ou igual a period_start.', 422);
    const key = requireKey(idempotency_key);
    if (!actor_user_id) throw createAppError('ACTOR_CONTEXT_MISSING', 'Ator não resolvido; escrita bloqueada.', 500);
    const expected = cents(expected_total_cents, 'expected_total_cents');
    if (expected < 0n) throw createAppError('NEGATIVE_AMOUNT_NOT_ALLOWED', 'expected_total_cents não pode ser negativo.', 422);
    const reviewed = reviewedBatchesById(expected_batches);
    if (!tx) {
      return this.store.transaction(t => this.payBatches(scope, {
        period_start: start, period_end: end, professional_id, expected_total_cents: expected, expected_batches,
        idempotency_key: key, actor_user_id, guard
      }, { tx: t }));
    }

    await repo.lockScope(tx, scope);
    const batches = await repo.listSettlementBatchesForPeriod(tx, scope, start, end, professional_id);
    const previous = await repo.listUnitPayoutsForKey(tx, scope, key);
    if (previous.length) {
      const byId = new Map(batches.map(batch => [batch.id, batch]));
      const conflict = () => createAppError('IDEMPOTENCY_CONFLICT', 'idempotencyKey já usada com outro plano de pagamento.', 409);
      if (previous.length !== reviewed.size) throw conflict();

      let total = 0n;
      const paid = previous.map(payout => {
        const batch = byId.get(payout.settlement_batch_id);
        const amount = -cents(payout.net_cents, 'net_cents');
        if (!batch || payout.professional_id !== batch.professional_id || !matchesReviewedBatch(reviewed, batch, amount) ||
            !['paid', 'reversed'].includes(batch.status) || !batch.cash_flow_entry_id ||
            cents(batch.net_payout_cents, 'net_payout_cents') !== amount) throw conflict();
        total += amount;
        return { batch, payout, cash_flow_entry_id: batch.cash_flow_entry_id };
      });
      if (total !== expected) throw conflict();
      if (typeof guard === 'function') guard(paid.map(p => p.batch.professional_id));
      return { idempotent: true, period_start: start, period_end: end, total_cents: total.toString(), paid: paid.map(pagamentoPublico), exceptions: [] };
    }

    const paid = [];
    const exceptions = [];
    for (const batch of batches) {
      if (batch.status === 'reversed') continue;
      const amount = cents(batch.net_payout_cents, 'net_payout_cents');
      if (batch.status === 'paid') {
        if (professional_id && reviewed.size === 1 && matchesReviewedBatch(reviewed, batch, amount) && expected === amount) {
          throw createAppError('BATCH_ALREADY_PAID', 'Este lote já foi pago.', 409);
        }
        exceptions.push({ professional_id: batch.professional_id, batch_id: batch.id, code: 'BATCH_ALREADY_PAID' });
        continue;
      }
      if (amount <= 0n) {
        exceptions.push({ professional_id: batch.professional_id, batch_id: batch.id, code: 'PAYOUT_NOT_POSITIVE' });
        continue;
      }
      paid.push({ batch, amount });
    }
    const total = paid.reduce((sum, p) => sum + p.amount, 0n);
    if (total !== expected || paid.length !== reviewed.size || paid.some(p => !matchesReviewedBatch(reviewed, p.batch, p.amount))) {
      throw createAppError('PAYMENT_PLAN_CHANGED', 'O plano de pagamento mudou. Revise os lotes antes de confirmar.', 409, {
        expected_total_cents: expected.toString(), official_total_cents: total.toString()
      });
    }
    if (!paid.length) throw createAppError('NOTHING_TO_PAY', 'Nenhum lote elegível para pagamento no período.', 409, { exceptions });
    // Regra do próprio dinheiro (rota) avaliada sob trava, antes de qualquer escrita.
    if (typeof guard === 'function') guard(paid.map(p => p.batch.professional_id));

    const instant = this.clock();
    const settlementDate = diaLocal(instant);
    const now = new Date(instant).toISOString();
    await tx.ledger.lock(scope);
    const out = [];
    for (const { batch, amount } of paid) {
      const pid = batch.professional_id;
      await repo.getOrCreateProfessionalAccountForUpdate(tx, scope, pid);
      // Saldo autoritativo sob trava: SUM(net_cents) do ledger (D-137), não o valor exibido antes.
      const balance = await tx.ledger.balance(scope, 'professional_wallet_ledger', pid);
      if (amount > balance) {
        throw createAppError('PAYMENT_EXCEEDS_BALANCE', 'Pagamento acima do saldo da conta.', 422, {
          professional_id: pid, balance_cents: balance.toString(), payout_cents: amount.toString()
        });
      }
      const [cash, payout] = await this.ledger.append(scope, [
        { table: 'cash_flow_ledger', record: {
          payment_intent_id: null, order_id: null, settlement_date: settlementDate, direction: 'outflow',
          gross_cents: amount.toString(), mdr_fee_cents: '0', net_cents: amount.toString(), status: 'settled',
          idempotency_key: `payout-cash/${key}/${pid}`
        } },
        { table: 'professional_wallet_ledger', record: {
          professional_id: pid, source_type: 'settlement_batch', source_id: batch.id, reference_ledger_id: null,
          settlement_batch_id: batch.id, gross_cents: (-amount).toString(), gateway_fee_cents: '0', supply_cost_cents: '0',
          net_cents: (-amount).toString(), status: 'posted', tax_classification: 'payout', idempotency_key: `payout/${key}/${pid}`
        } }
      ], { tx }).catch(err => { throw repo.traduzirErro045(err); });
      const updated = await repo.updateSettlementBatch045(tx, scope, batch.id, {
        status: 'paid', paid_at: now, paid_by_user_id: actor_user_id, cash_flow_entry_id: cash.id
      });
      // Dual-write aprovado (SPEC §4.3) enquanto os leitores legados usam a conta materializada.
      await repo.updateProfessionalAccount(tx, scope, pid, {
        available_balance_cents: (balance - amount).toString()
      });
      out.push({ batch: updated, payout, cash_flow_entry_id: cash.id });
    }
    return { idempotent: false, period_start: start, period_end: end, total_cents: total.toString(), paid: out.map(pagamentoPublico), exceptions };
  }

  // Estorno de um pagamento, uma única vez: payout_reversal positivo ligado ao payout, entrada inversa no
  // caixa e lote em reversed (terminal; o re-pagamento usa novo lote e nova chave).
  async reverseBatchPayment(scope, { batch_id, reason, idempotency_key, actor_user_id, guard = null }, { tx } = {}) {
    requireScope(scope);
    const key = requireKey(idempotency_key);
    const motivo = typeof reason === 'string' ? reason.trim() : '';
    if (!motivo || motivo.length > 500) throw createAppError('REASON_REQUIRED', 'Motivo do estorno obrigatório (até 500 caracteres).', 422);
    if (!actor_user_id) throw createAppError('ACTOR_CONTEXT_MISSING', 'Ator não resolvido; escrita bloqueada.', 500);
    if (!tx) return this.store.transaction(t => this.reverseBatchPayment(scope, { batch_id, reason: motivo, idempotency_key: key, actor_user_id, guard }, { tx: t }));

    await repo.lockScope(tx, scope);
    const batch = await repo.findSettlementBatchById(tx, scope, batch_id, { forUpdate: true });
    if (!batch) throw createAppError('BATCH_NOT_FOUND', 'Lote não encontrado nesta unidade.', 404);
    if (typeof guard === 'function') guard([batch.professional_id]);
    const reversalKey = `payout-reversal/${key}`;
    const [previous] = await tx.ledger.rows(scope, 'professional_wallet_ledger', { idempotency_key: reversalKey });
    if (previous) {
      if (previous.settlement_batch_id !== batch.id) throw createAppError('IDEMPOTENCY_CONFLICT', 'idempotencyKey já usada com outro lote.', 409);
      return { idempotent: true, batch, reversal: previous };
    }
    if (batch.status === 'reversed') throw createAppError('PAYOUT_ALREADY_REVERSED', 'Este pagamento já foi estornado.', 409);
    if (batch.status !== 'paid') throw createAppError('BATCH_NOT_PAID', 'Só lote pago pode ser estornado.', 409);
    const [payout] = (await tx.ledger.rows(scope, 'professional_wallet_ledger', { professional_id: batch.professional_id }))
      .filter(r => r.tax_classification === 'payout' && r.settlement_batch_id === batch.id);
    if (!payout) throw createAppError('PAYOUT_NOT_FOUND', 'Pagamento do lote não encontrado no ledger.', 409);
    const amount = -cents(payout.net_cents, 'net_cents');
    const pid = batch.professional_id;
    const acc = await repo.getOrCreateProfessionalAccountForUpdate(tx, scope, pid);
    const [cash, reversal] = await this.ledger.append(scope, [
      { table: 'cash_flow_ledger', record: {
        payment_intent_id: null, order_id: null, settlement_date: diaLocal(this.clock()), direction: 'inflow',
        gross_cents: amount.toString(), mdr_fee_cents: '0', net_cents: amount.toString(), status: 'settled',
        idempotency_key: `payout-reversal-cash/${key}`
      } },
      { table: 'professional_wallet_ledger', record: {
        professional_id: pid, source_type: 'settlement_batch_reversal', source_id: batch.id, reference_ledger_id: payout.id,
        settlement_batch_id: batch.id, gross_cents: amount.toString(), gateway_fee_cents: '0', supply_cost_cents: '0',
        net_cents: amount.toString(), status: 'posted', tax_classification: 'payout_reversal', idempotency_key: reversalKey
      } }
    ], { tx }).catch(err => { throw repo.traduzirErro045(err); });
    const updated = await repo.updateSettlementBatch045(tx, scope, batch.id, { status: 'reversed' });
    await repo.updateProfessionalAccount(tx, scope, pid, {
      available_balance_cents: (cents(acc.available_balance_cents, 'available_balance_cents') + amount).toString()
    });
    // Outbox despacha a destinos externos: só metadados estruturados, nunca o texto livre do motivo (Owner, #205).
    // O motivo é exigido na entrada e não é persistido nesta PR (zero migration).
    await tx.appendEvent({
      empresa_id: scope.empresa_id, unidade_id: scope.unidade_id, event_type: 'equipe.pagamento_estornado',
      aggregate_type: 'professional_settlement_batch', aggregate_id: batch.id,
      payload_json: { batch_id: batch.id, professional_id: pid, reversal_ledger_id: reversal.id,
        amount_cents: amount.toString(), actor_user_id },
      idempotency_key: `equipe-pagamento-estornado/${key}`
    });
    return { idempotent: false, batch: updated, reversal, cash_flow_entry_id: cash.id };
  }

  // NFSe do lote pago: preenchimento único NULL -> texto (D-140, Lei 13.352/2016). Repetir o mesmo valor é replay.
  async setBatchNfse(scope, { batch_id, nfse_reference }, { tx } = {}) {
    requireScope(scope);
    const nfse = typeof nfse_reference === 'string' ? nfse_reference.trim() : '';
    if (!nfse || nfse.length > 120) throw createAppError('NFSE_REQUIRED', 'nfseReferencia obrigatória (até 120 caracteres).', 422);
    if (!tx) return this.store.transaction(t => this.setBatchNfse(scope, { batch_id, nfse_reference: nfse }, { tx: t }));
    await repo.lockScope(tx, scope);
    const batch = await repo.findSettlementBatchById(tx, scope, batch_id, { forUpdate: true });
    if (!batch) throw createAppError('BATCH_NOT_FOUND', 'Lote não encontrado nesta unidade.', 404);
    if (batch.status !== 'paid') throw createAppError('BATCH_NOT_PAID', 'NFSe pós-pagamento só em lote pago.', 409);
    if (batch.nfse_reference === nfse) return { idempotent: true, batch };
    if (batch.nfse_reference != null) throw createAppError('NFSE_ALREADY_SET', 'NFSe do lote pago já foi informada.', 409);
    return { idempotent: false, batch: await repo.updateSettlementBatch045(tx, scope, batch.id, { nfse_reference: nfse }) };
  }

  // ---------- PR 4: comissão de assinatura no ledger e saldo de abertura (zero migration) ----------
  // Comissão de assinatura (D-044/D-045) entra no ledger só quando LIBERADA pelo motor oficial
  // (AssinaturaComissaoEngine; SPEC §4.3). Recebe as unidades já calculadas pelo motor e lança, por ciclo e
  // profissional, a diferença entre o valor oficial e o já lançado: replay não duplica; uso estornado depois
  // da liberação vira lançamento compensatório (D-013), nunca edição. Sem unidade atribuível (empresa com
  // mais de uma unidade ativa) ou com regra provisória, o ciclo fica em exceções e nada é lançado.
  async syncSubscriptionCommissions(scope, { unidades = [], unidade_atribuivel = null, guard = null }, { tx } = {}) {
    requireScope(scope);
    if (!tx) return this.store.transaction(t => this.syncSubscriptionCommissions(scope, { unidades, unidade_atribuivel, guard }, { tx: t }));
    await repo.lockScope(tx, scope);
    const lancados = [];
    const exceptions = [];
    const absorvidos = [];
    const plano = [];
    // Corte D-137: a abertura absorve tudo o que o legado já tinha liberado até o dia dela. Ciclo liberado até
    // esse dia e sem lançamento anterior no ledger não é lançado (evita contar duas vezes); quem já tinha
    // lançamento continua recebendo os deltas compensatórios.
    const aberturas = new Map((await tx.ledger.rows(scope, 'professional_wallet_ledger', { tax_classification: 'opening_balance' }))
      .map(r => [r.professional_id, diaLocal(r.created_at)]));
    for (const u of unidades) {
      if (u.estado !== 'liberada') continue;
      const ciclo = { assinatura_id: u.assinaturaId, ciclo_inicio: u.cicloInicio };
      if (unidade_atribuivel !== scope.unidade_id) { exceptions.push({ ...ciclo, code: 'UNIDADE_NAO_ATRIBUIDA' }); continue; }
      if (u.regraProvisoria) { exceptions.push({ ...ciclo, code: 'REGRA_PROVISORIA' }); continue; }
      const sourceId = `${u.assinaturaId}:${u.cicloInicio}`;
      // Alvo por profissional: o do motor e 0 para quem já tinha lançamento e saiu do rateio (uso estornado).
      const doCiclo = await tx.ledger.rows(scope, 'professional_wallet_ledger', { source_type: 'subscription_cycle', source_id: sourceId });
      const alvos = new Map(doCiclo.map(r => [r.professional_id, 0n]));
      for (const p of u.profissionais || []) alvos.set(p.profissionalId, cents(p.comissaoCentavos ?? 0, 'comissaoCentavos'));
      for (const [pid, alvo] of [...alvos.entries()].sort(([a], [b]) => String(a).localeCompare(String(b)))) {
        const ja = doCiclo.filter(r => r.professional_id === pid);
        const lancado = ja.reduce((t, r) => t + cents(r.net_cents, 'net_cents'), 0n);
        const diff = alvo - lancado;
        if (diff === 0n) continue; // inclui profissional sem rateio no ciclo: nunca lança 0
        if (!ja.length && aberturas.has(pid) && String(u.liberaEm) <= aberturas.get(pid)) {
          absorvidos.push({ ...ciclo, professional_id: pid });
          continue;
        }
        plano.push({ ciclo, pid, sourceId, diff: diff.toString(), sequencia: ja.length + 1 });
      }
    }
    if (typeof guard === 'function') guard([...new Set(plano.map(linha => linha.pid))]);
    for (const { ciclo, pid, sourceId, diff, sequencia } of plano) {
      const r = await this.postLedgerEntry(scope, {
        professional_id: pid, source_type: 'subscription_cycle', source_id: sourceId,
        gross_cents: diff, gateway_fee_cents: '0', supply_cost_cents: '0', net_cents: diff,
        status: 'posted', tax_classification: 'partner_quota',
        idempotency_key: `sub-cycle:${scope.unidade_id}:${sourceId}:${pid}:${sequencia}`
      }, { tx });
      lancados.push({ ...ciclo, professional_id: pid, net_cents: r.entry.net_cents, ledger_id: r.entry.id });
    }
    return { lancados, exceptions, absorvidos };
  }

  // Saldo de abertura do corte D-137: uma vez por conta empresa/unidade/profissional (uq_opening_balance_per_account).
  // O valor é o que o Owner conferiu no corte (legado − ledger); o serviço não calcula nem infere alocação.
  async postOpeningBalance(scope, { professional_id, amount_cents, cut_reference, idempotency_key, actor_user_id }, { tx } = {}) {
    requireScope(scope);
    if (!professional_id) throw createAppError('PROFESSIONAL_REQUIRED', 'professional_id obrigatório.', 422);
    const valor = cents(amount_cents, 'amount_cents');
    if (valor === 0n) throw createAppError('OPENING_BALANCE_ZERO', 'Saldo de abertura zero não precisa de lançamento.', 422);
    if (typeof cut_reference !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(cut_reference)) {
      throw createAppError('CUT_REFERENCE_INVALID', 'referenciaCorte deve ser um código curto (a-z, 0-9, hífen).', 422);
    }
    const key = requireKey(idempotency_key);
    if (!actor_user_id) throw createAppError('ACTOR_CONTEXT_MISSING', 'Ator não resolvido; escrita bloqueada.', 500);
    if (!tx) {
      return this.store.transaction(t => this.postOpeningBalance(scope, {
        professional_id, amount_cents: valor, cut_reference, idempotency_key: key, actor_user_id
      }, { tx: t }));
    }
    await repo.lockScope(tx, scope);
    const ledgerKey = `opening:${scope.unidade_id}:${key}`;
    const [previous] = await tx.ledger.rows(scope, 'professional_wallet_ledger', { idempotency_key: ledgerKey });
    if (!previous) {
      const existente = (await tx.ledger.rows(scope, 'professional_wallet_ledger', { professional_id }))
        .some(r => r.tax_classification === 'opening_balance');
      if (existente) throw createAppError('OPENING_BALANCE_ALREADY_EXISTS', 'Saldo de abertura já lançado para esta conta.', 409);
    } else if (previous.source_id !== cut_reference) {
      throw createAppError('IDEMPOTENCY_CONFLICT', 'idempotencyKey já usada com outro corte.', 409);
    }
    const r = await this.postLedgerEntry(scope, {
      professional_id, source_type: 'opening_balance', source_id: cut_reference, gross_cents: valor.toString(),
      gateway_fee_cents: '0', supply_cost_cents: '0', net_cents: valor.toString(), status: 'posted',
      tax_classification: 'opening_balance', idempotency_key: ledgerKey
    }, { tx }).catch(err => { throw repo.traduzirErro045(err); });
    if (!r.idempotent) {
      // Auditoria estruturada (sem texto livre): o ledger ainda não tem autor (046).
      await tx.appendEvent({
        empresa_id: scope.empresa_id, unidade_id: scope.unidade_id, event_type: 'equipe.saldo_abertura_lancado',
        aggregate_type: 'professional_wallet_ledger', aggregate_id: r.entry.id,
        payload_json: { ledger_id: r.entry.id, professional_id, amount_cents: valor.toString(), actor_user_id },
        idempotency_key: `equipe-saldo-abertura/${scope.unidade_id}/${key}`
      });
    }
    return { idempotent: r.idempotent, entry: r.entry };
  }

  // D-137 (PR 5): saldo vigente do profissional = SUM(net_cents) do ledger na conta empresa/unidade/profissional.
  async getProfessionalLedgerBalance(scope, professional_id, { tx } = {}) {
    requireScope(scope);
    if (!tx) {
      const run = t => this.getProfessionalLedgerBalance(scope, professional_id, { tx: t });
      return typeof this.store.readOnly === 'function' ? this.store.readOnly(run) : this.store.transaction(run);
    }
    const rows = await tx.ledger.rows(scope, 'professional_wallet_ledger', { professional_id });
    return rows.reduce((t, r) => t + cents(r.net_cents, 'net_cents'), 0n);
  }

  // Estorno de comanda no ledger (PR 5, D-013): lançamentos compensatórios na MESMA transação da RPC
  // comanda_estornar. Comissão estornada = partner_quota negativa (referência à cota original, se houver).
  // Gorjeta estornada = tip_reversal com referência à tip_exempt original (045); gorjeta só do legado
  // (anterior ao Hotfix H, sem tip_exempt no ledger) vira tip_exempt negativa, sem referência.
  // Chaves determinísticas pela linha do estorno: replay do estorno não duplica.
  async reverseOrderEstorno(scope, { comando_id, estorno_id, itens = [], gorjetas = [] }, { tx } = {}) {
    requireScope(scope);
    if (!comando_id || !estorno_id) throw createAppError('ESTORNO_REQUIRED', 'comando_id e estorno_id obrigatórios.', 422);
    if (!tx) return this.store.transaction(t => this.reverseOrderEstorno(scope, { comando_id, estorno_id, itens, gorjetas }, { tx: t }));
    await repo.lockScope(tx, scope);
    const porChave = async key => (await tx.ledger.rows(scope, 'professional_wallet_ledger', { idempotency_key: key }))[0] || null;
    const lancados = [];
    for (const it of itens) {
      const valor = cents(it.comissao_centavos ?? 0, 'comissao_centavos');
      if (!it.profissional_id || valor <= 0n) continue;
      const original = await porChave(`eco-comm:${comando_id}:${it.comando_item_id}`);
      const r = await this.postLedgerEntry(scope, {
        professional_id: it.profissional_id, source_type: 'comanda_estorno_item', source_id: it.id,
        reference_ledger_id: original ? original.id : null,
        gross_cents: (-valor).toString(), gateway_fee_cents: '0', supply_cost_cents: '0', net_cents: (-valor).toString(),
        status: 'posted', tax_classification: 'partner_quota', idempotency_key: `estorno-comm:${estorno_id}:${it.id}`
      }, { tx });
      lancados.push({ ledger_id: r.entry.id, professional_id: it.profissional_id, net_cents: r.entry.net_cents, tax_classification: 'partner_quota', idempotent: r.idempotent });
    }
    const dicas = await repo.listOrderTips(tx, scope, { order_id: comando_id });
    for (const g of gorjetas) {
      const valor = cents(g.valor_liquido_centavos ?? 0, 'valor_liquido_centavos');
      if (!g.profissional_id || valor <= 0n) continue;
      let original = g.comando_gorjeta_id ? await porChave(`order-tip/close-tip:${comando_id}:${g.comando_gorjeta_id}`) : null;
      if (!original) {
        // Gorjeta que entrou pela rota ecossistema (chave própria): a order_tip do mesmo profissional nesta comanda.
        for (const t of dicas.filter(t => t.professional_id === g.profissional_id)) {
          const cand = await porChave(`order-tip/${t.idempotency_key}`);
          if (cand && cand.tax_classification === 'tip_exempt') { original = cand; break; }
        }
      }
      const cls = original ? 'tip_reversal' : 'tip_exempt';
      const r = await this.postLedgerEntry(scope, {
        professional_id: g.profissional_id, source_type: 'comanda_estorno_gorjeta', source_id: g.id,
        reference_ledger_id: original ? original.id : null,
        gross_cents: (-valor).toString(), gateway_fee_cents: '0', supply_cost_cents: '0', net_cents: (-valor).toString(),
        status: 'posted', tax_classification: cls, idempotency_key: `estorno-tip:${estorno_id}:${g.id}`
      }, { tx });
      lancados.push({ ledger_id: r.entry.id, professional_id: g.profissional_id, net_cents: r.entry.net_cents, tax_classification: cls, idempotent: r.idempotent });
    }
    if (lancados.some(l => !l.idempotent)) {
      await tx.appendEvent({
        empresa_id: scope.empresa_id, unidade_id: scope.unidade_id, event_type: 'equipe.estorno_comanda_lancado',
        aggregate_type: 'comandos', aggregate_id: comando_id,
        payload_json: { comando_id, estorno_id, ledger_ids: lancados.map(l => l.ledger_id), total_cents: lancados.reduce((t, l) => t + BigInt(l.net_cents), 0n).toString() },
        idempotency_key: `equipe-estorno-comanda/${estorno_id}`
      });
    }
    return { estorno_id, lancados };
  }

  // Quadro de corte (somente leitura): saldo do ledger por profissional na unidade e se já há abertura.
  async getLedgerCutSnapshot(scope, { tx } = {}) {
    requireScope(scope);
    if (!tx) {
      const run = t => this.getLedgerCutSnapshot(scope, { tx: t });
      return typeof this.store.readOnly === 'function' ? this.store.readOnly(run) : this.store.transaction(run);
    }
    const rows = await tx.ledger.rows(scope, 'professional_wallet_ledger');
    const out = new Map();
    for (const r of rows) {
      const cur = out.get(r.professional_id) || { ledger_cents: 0n, abertura: false };
      cur.ledger_cents += cents(r.net_cents, 'net_cents');
      if (r.tax_classification === 'opening_balance') cur.abertura = true;
      out.set(r.professional_id, cur);
    }
    return out;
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

  // Plano de pagamento da semana (PR 6, "Pagar a equipe"), somente leitura e sem trava. Espelha as recusas de
  // payBatches para a tela mostrar exceções antes do toque; o total do lote sai daqui (centavos do servidor),
  // nunca de soma no navegador. A escrita relê tudo sob trava e recusa plano divergente (PAYMENT_PLAN_CHANGED).
  async getPaymentPlan(scope, { period_start, period_end }, { tx } = {}) {
    requireScope(scope);
    const start = validateIsoDate(period_start, 'period_start');
    const end = validateIsoDate(period_end, 'period_end');
    if (end < start) throw createAppError('INVALID_PERIOD', 'period_end deve ser maior ou igual a period_start.', 422);
    if (!tx) {
      const run = t => this.getPaymentPlan(scope, { period_start: start, period_end: end }, { tx: t });
      return typeof this.store.readOnly === 'function' ? this.store.readOnly(run) : this.store.transaction(run);
    }
    const [equipe, lancamentos, doPeriodo, lotesHistorico] = await Promise.all([
      repo.listTeamAccountsReadOnly(tx, scope),
      tx.ledger.rows(scope, 'professional_wallet_ledger'),
      repo.listUnitPeriodBatchesReadOnly(tx, scope, start, end),
      repo.listUnitSettlementHistoryReadOnly(tx, scope)
    ]);
    const nomes = new Map(equipe.map(r => [r.professional_id, r.nome || null]));
    const ids = new Set(nomes.keys());
    const ativos = new Map();
    const estornados = new Map();
    for (const batch of doPeriodo) {
      const pid = batch.professional_id;
      ids.add(pid);
      if (batch.status === 'reversed') estornados.set(pid, (estornados.get(pid) ?? 0) + 1);
      else if (!ativos.has(pid)) ativos.set(pid, batch);
    }
    // A prévia usa a equipe ativa, como o saldo elegível. Lotes históricos permanecem
    // nas linhas de conferência, mas não são integrantes da prévia.
    // O saldo autoritativo não pode ser calculado omitindo centavos inválidos.
    // A projeção tolera anomalias para explicar a prévia, mas o plano de pagamento
    // deve falhar fechado antes de apresentar saldo/lote elegível incompleto.
    for (const entrada of lancamentos) cents(entrada.net_cents, 'net_cents');
    const previa = agruparPreviaPeriodoLedger(lancamentos, {
      ids: [...nomes.keys()],
      start,
      end,
      timeZone: env.APP_TIMEZONE
    });
    // Lotes históricos podem trazer inativos. O saldo para pagamento pertence à equipe ativa.
    const saldos = new Map(equipe.map(r => [r.professional_id, previa.saldos.get(r.professional_id) ?? 0n]));
    let total = 0n; let quantidade = 0;
    const bloqueios = [];
    const linhas = [...ids].map(pid => {
      const lote = ativos.get(pid);
      const saldo = saldos.get(pid) ?? 0n;
      let situacao = 'SEM_LOTE';
      if (lote) {
        const net = cents(lote.net_payout_cents, 'net_payout_cents');
        if (lote.status === 'paid') situacao = 'JA_PAGO';
        else if (net <= 0n) situacao = 'SEM_VALOR';
        else if (net > saldo) { situacao = 'ACIMA_DO_SALDO'; bloqueios.push({ profissional_id: pid, code: 'PAYMENT_EXCEEDS_BALANCE' }); }
        else { situacao = 'PAGAVEL'; total += net; quantidade += 1; }
      }
      return {
        profissional_id: pid,
        nome: nomes.get(pid) ?? null,
        saldo_centavos: saldo.toString(),
        situacao,
        estornados_no_periodo: estornados.get(pid) ?? 0,
        previa_periodo: previa.porProfissional.get(pid) ?? null,
        lote: lote ? {
          id: lote.id, status: lote.status,
          comissao_centavos: String(lote.pure_commission_cents ?? 0),
          garantia_centavos: String(lote.min_guarantee_topup_cents ?? 0),
          bonus_centavos: String(lote.bonus_cents ?? 0),
          gorjetas_centavos: String(lote.tips_cents ?? 0),
          indenizacao_centavos: String(lote.indemnity_no_show_cents ?? 0),
          vales_centavos: String(lote.advances_offset_cents ?? 0),
          liquido_centavos: String(lote.net_payout_cents ?? 0)
        } : null
      };
    });
    const historico = lotesHistorico.slice(0, 20).map(b => ({
      lote_id: b.id, profissional_id: b.professional_id, nome: nomes.get(b.professional_id) ?? null,
      periodo_inicio: b.period_start, periodo_fim: b.period_end,
      status: b.status, liquido_centavos: String(b.net_payout_cents ?? 0), pago_em: b.paid_at ? new Date(b.paid_at).toISOString() : null
    }));
    return {
      unidade_id: scope.unidade_id, periodo_inicio: start, periodo_fim: end, linhas,
      previa_periodo: previa.resumo,
      lote: { total_centavos: total.toString(), quantidade, bloqueios },
      historico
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
    const comPeriodo = Boolean(period_start && period_end);
    const filtered = comPeriodo
      ? entries.filter(e => {
          const day = diaLocal(e.created_at);
          return day >= period_start && day <= period_end;
        })
      : entries;
    // Com período, o extrato fecha a conta: saldo antes + todas as linhas do período = saldo no fim.
    const somar = linhas => linhas.reduce((total, e) => total + cents(e.net_cents), 0n);
    const anterior = comPeriodo ? somar(entries.filter(e => diaLocal(e.created_at) < period_start)) : null;

    const totals = { partner_quota: 0n, bonus: 0n, tip_exempt: 0n, indemnity_no_show: 0n, advance_offset: 0n };
    for (const e of filtered) {
      const classification = e.tax_classification === 'tip_reversal' ? 'tip_exempt' : e.tax_classification;
      if (Object.hasOwn(totals, classification)) {
        totals[classification] += cents(e.net_cents, 'net_cents');
      }
    }

    const avail = cents(acc.available_balance_cents, 'available_balance_cents');
    const openVales = nonNeg(acc.open_vales_balance_cents, 'open_vales_balance_cents');
    const maxPct = BigInt(acc.max_advance_pct ?? 80);
    const { producedBase, remaining: remainingAdvanceAllowance } = calculateAdvanceAllowanceCents({
      available: avail, openVales, maxPct
    });

    const [advances, batches] = await Promise.all([
      repo.listAdvances(tx, scope, professionalId),
      repo.listSettlementBatches(tx, scope, professionalId)
    ]);
    const recentes = filtered.slice().sort((a,b) => new Date(b.created_at).getTime()-new Date(a.created_at).getTime() || String(b.id).localeCompare(String(a.id)));
    const extrato = comPeriodo ? recentes : recentes.slice(0, 25);
    const origens = await repo.listOrigemLancamentos(tx, scope.empresa_id, extrato);

    return {
      account: acc,
      produced_base_cents: producedBase.toString(),
      remaining_advance_allowance_cents: remainingAdvanceAllowance.toString(),
      totals_cents: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, v.toString()])),
      advances,
      batches,
      saldo_anterior_cents: comPeriodo ? anterior.toString() : null,
      saldo_final_cents: comPeriodo ? (anterior + somar(filtered)).toString() : null,
      resumo: GRUPOS_EXTRATO.map(grupo => ({ grupo, linhas: extrato.filter(e => grupoDoLancamento(e) === grupo) }))
        .filter(g => g.linhas.length)
        .map(({ grupo, linhas }) => ({ grupo, total_cents: somar(linhas).toString(), quantidade: linhas.length })),
      entries: extrato.map(e => ({ ...e, grupo: grupoDoLancamento(e), dia: diaLocal(e.created_at), origem: origens.get(String(e.id)) || null }))
    };
  }
}

module.exports = {
  ProfessionalAccountService,
  calculateNetCommissionCents,
  calculateAdvanceAllowanceCents
};
