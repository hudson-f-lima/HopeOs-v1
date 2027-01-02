const { assertWritable } = require('./readOnlyTransaction');
const { randomUUID } = require('node:crypto');
const { createAppError } = require('../errors');
const { mapCaixaError } = require('./caixaPeriodoErros');
const { periodoAberto } = require('../engines/CaixaPeriodoEngine');

function memRows(tx, table) {
  if (tx.readOnly) return tx.state[table] ?? [];
  tx.state[table] ??= [];
  return tx.state[table];
}

function sameCompany(row, empresaId) {
  return Boolean(row && row.empresa_id === empresaId);
}

function sameUnitScope(row, scope) {
  return Boolean(row && row.empresa_id === scope.empresa_id && row.unidade_id === scope.unidade_id);
}

function assertExistsInMemory(tx, collection, id, empresaId, code = 'REFERENCIA_FORA_DO_ESCOPO') {
  const found = (tx.state[collection] || []).some(r => r.id === id && r.empresa_id === empresaId);
  if (!found) throw createAppError(code, 'Registro não encontrado neste escopo.', 404);
}

function assertUnitInMemory(tx, scope) {
  const empresaOk = (tx.state.empresas || []).some(e => e.id === scope.empresa_id);
  const unidadeOk = (tx.state.unidades || []).some(u => u.id === scope.unidade_id && u.empresa_id === scope.empresa_id && u.ativo !== false);
  if (!empresaOk || !unidadeOk) throw createAppError('UNIT_FORA_DO_ESCOPO', 'Unidade fora do escopo da empresa.', 403);
}

async function lockScope(tx, scope) {
  if (tx.state) return;
  await tx.client.query(
    'select pg_advisory_xact_lock(hashtextextended($1, 0))',
    ['onda05:' + JSON.stringify([scope.empresa_id, scope.unidade_id])]
  );
}

async function findActivePricingRules(tx, scope) {
  if (tx.state) {
    return memRows(tx, 'dynamic_pricing_rules')
      .filter(r => r.empresa_id === scope.empresa_id && r.is_active !== false &&
        (r.unidade_id === scope.unidade_id || r.unidade_id == null))
      .sort((a, b) => Number(!a.unidade_id) - Number(!b.unidade_id) ||
        Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0));
  }
  const { rows } = await tx.client.query(`
    select * from public.dynamic_pricing_rules
    where empresa_id=$1 and is_active=true and (unidade_id is null or unidade_id=$2)
    order by (unidade_id is null), created_at desc`,
  [scope.empresa_id, scope.unidade_id]);
  return rows;
}

async function savePricingRule(tx, scope, rule) {
  assertWritable(tx);
  if (tx.state) {
    assertUnitInMemory(tx, scope);
    const created = {
      id: rule.id || randomUUID(),
      empresa_id: scope.empresa_id,
      unidade_id: rule.unidade_id === null ? null : (rule.unidade_id ?? scope.unidade_id),
      rule_type: rule.rule_type || 'off_peak_cashback',
      eligible_scope: rule.eligible_scope,
      cashback_type: rule.cashback_type,
      cashback_value_cents_or_bps: String(rule.cashback_value_cents_or_bps),
      min_margin_floor_bps: Number(rule.min_margin_floor_bps),
      expiration_fallback_days: Number(rule.expiration_fallback_days ?? 30),
      is_active: rule.is_active !== false,
      created_at: tx.now || new Date().toISOString()
    };
    memRows(tx, 'dynamic_pricing_rules').push(created);
    return created;
  }
  const { rows } = await tx.client.query(`
    insert into public.dynamic_pricing_rules
      (empresa_id, unidade_id, rule_type, eligible_scope, cashback_type, cashback_value_cents_or_bps,
       min_margin_floor_bps, expiration_fallback_days, is_active)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
  [
    scope.empresa_id,
    rule.unidade_id === null ? null : (rule.unidade_id ?? scope.unidade_id),
    rule.rule_type || 'off_peak_cashback',
    rule.eligible_scope,
    rule.cashback_type,
    String(rule.cashback_value_cents_or_bps),
    Number(rule.min_margin_floor_bps),
    Number(rule.expiration_fallback_days ?? 30),
    rule.is_active !== false
  ]);
  return rows[0];
}

async function getClientForUpdate(tx, empresaId, clienteId) {
  assertWritable(tx);
  if (!clienteId) return null;
  if (tx.state) {
    return (tx.state.clientes || []).find(c => c.id === clienteId && sameCompany(c, empresaId)) || null;
  }
  // NO KEY UPDATE: só saldos mudam. O FOR UPDATE brigava com a trava de chave estrangeira que a RPC do
  // fechamento já segura no cliente, e duas comandas simultâneas do mesmo cliente travavam uma à outra.
  const { rows } = await tx.client.query(
    'select * from public.clientes where empresa_id=$1 and id=$2 for no key update',
    [empresaId, clienteId]
  );
  return rows[0] || null;
}

// Leitura pura do cliente para os GET de resumo: sem FOR UPDATE (não disputa a trava do checkout).
async function getClientReadOnly(tx, empresaId, clienteId) {
  if (!clienteId) return null;
  if (tx.state) {
    return (tx.state.clientes || []).find(c => c.id === clienteId && sameCompany(c, empresaId)) || null;
  }
  const { rows } = await tx.client.query(
    'select * from public.clientes where empresa_id=$1 and id=$2',
    [empresaId, clienteId]
  );
  return rows[0] || null;
}

// Versão do limite de fiado (D-151): quantas mudanças já foram registradas. Leia sob a trava do cliente para gravar.
const EVENTO_LIMITE_FIADO = 'carteira.limite_fiado_alterado';
async function countCreditLimitChanges(tx, empresaId, clienteId) {
  if (tx.state) {
    return (tx.state.domain_events || []).filter(e => e.empresa_id === empresaId && e.aggregate_type === 'clientes' &&
      e.aggregate_id === clienteId && e.event_type === EVENTO_LIMITE_FIADO).length;
  }
  const { rows } = await tx.client.query(
    `select count(*)::int as n from public.domain_events
      where empresa_id=$1 and aggregate_type='clientes' and aggregate_id=$2 and event_type=$3`,
    [empresaId, clienteId, EVENTO_LIMITE_FIADO]
  );
  return rows[0].n;
}

async function updateClientWalletState(tx, empresaId, clienteId, patch) {
  assertWritable(tx);
  if (tx.state) {
    const client = await getClientForUpdate(tx, empresaId, clienteId);
    if (!client) throw createAppError('CLIENT_NOT_FOUND', 'Cliente não encontrado.', 404);
    Object.assign(client, patch);
    return client;
  }
  const cols = [];
  const vals = [empresaId, clienteId];
  for (const [k, v] of Object.entries(patch)) {
    if (!['wallet_balance_cents', 'debt_balance_cents', 'credit_limit_cents', 'avg_return_cycle_days'].includes(k)) continue;
    vals.push(v === null || v === undefined ? null : String(v));
    cols.push(`${k}=$${vals.length}`);
  }
  if (!cols.length) return getClientForUpdate(tx, empresaId, clienteId);
  const { rows } = await tx.client.query(
    `update public.clientes set ${cols.join(', ')} where empresa_id=$1 and id=$2 returning *`,
    vals
  );
  return rows[0];
}

async function hasActiveB2cSubscription(tx, empresaId, clienteId, nowIso) {
  if (tx.state) {
    const b2c = (tx.state.client_b2c_subscriptions || []).some(s =>
      s.empresa_id === empresaId && s.cliente_id === clienteId && s.status === 'active' &&
      (!s.current_period_end || Date.parse(s.current_period_end) > Date.parse(nowIso)));
    if (b2c) return true;
    return (tx.state.assinaturas || []).some(a =>
      a.empresa_id === empresaId && a.cliente_id === clienteId && ['ativa', 'active'].includes(a.status));
  }
  const { rows } = await tx.client.query(`
    select exists (
      select 1 from public.client_b2c_subscriptions
      where empresa_id=$1 and cliente_id=$2 and status='active'
        and (current_period_end is null or current_period_end > $3)
    ) or exists (
      select 1 from public.assinaturas
      where empresa_id=$1 and cliente_id=$2 and status='ativa'
    ) as active`,
  [empresaId, clienteId, nowIso]);
  return Boolean(rows[0]?.active);
}

async function getOrder(tx, empresaId, orderId, unidadeId = null) {
  if (!orderId) return null;
  let row = null;
  if (tx.state) {
    row = (tx.state.comandos || []).find(c => c.id === orderId && c.empresa_id === empresaId) || null;
  } else {
    // D-013: a comanda fechada é imutável desde a 009. Os lançamentos da
    // Onda 05 vivem nos ledgers e nas gorjetas append-only da 038/041.
    const { rows } = await tx.client.query(`
      select c.*,
        coalesce(t.tips_total, c.tips_total_cents)::text as tips_total_cents,
        coalesce(w.cashback_total, c.cashback_generated_cents)::text as cashback_generated_cents,
        coalesce(w.delta_total, c.balance_delta_cents)::text as balance_delta_cents,
        (c.total_recebido_centavos + coalesce(w.delta_total, c.balance_delta_cents)
          + coalesce(w.wallet_debits, 0))::text as received_amount_cents
      from public.comandos c
      left join lateral (
        select sum(amount_cents) as tips_total from public.order_tips
        where empresa_id=c.empresa_id and order_id=c.id
      ) t on true
      left join lateral (
        select sum(amount_cents) filter (where tx_type='off_peak_cashback') as cashback_total,
          sum(amount_cents) filter (where tx_type in ('overpayment_credit','checkout_fiado')) as delta_total,
          sum(amount_cents) filter (where tx_type='debit') as wallet_debits
        from public.client_wallet_ledger where empresa_id=c.empresa_id and order_id=c.id
      ) w on true
      where c.empresa_id=$1 and c.id=$2`,
    [empresaId, orderId]);
    row = rows[0] || null;
  }
  if (!row) return null;
  if (unidadeId && row.unidade_id && row.unidade_id !== unidadeId) return null;
  return row;
}

// Carteira no estorno (D-146). Leituras pela empresa inteira: o fiado é um saldo só entre as unidades e a
// comanda pode ter sido fechada em outra unidade. Cada lançamento novo usa a unidade da linha de origem.
const LINHA_CARTEIRA = 'id, unidade_id, cliente_id, order_id, reference_ledger_id, tx_type, bucket_type, amount_cents::text as amount_cents, expires_at, idempotency_key, lot_sequence::text as lot_sequence';
async function linhasDaCarteira(tx, empresaId, filtro, onde, valores) {
  if (tx.state) return (tx.state.client_wallet_ledger || []).filter(l => l.empresa_id === empresaId && filtro(l)).map(l => ({ ...l }));
  const { rows } = await tx.client.query(`select ${LINHA_CARTEIRA} from public.client_wallet_ledger where empresa_id=$1 and ${onde} order by lot_sequence`, [empresaId, ...valores]);
  return rows;
}
const listWalletEntriesByOrder = (tx, empresaId, orderId) => linhasDaCarteira(tx, empresaId, l => l.order_id === orderId, 'order_id=$2', [orderId]);
const listWalletEntriesByLots = (tx, empresaId, lotes) => linhasDaCarteira(tx, empresaId, l => lotes.includes(l.reference_ledger_id), 'reference_ledger_id = any($2::uuid[])', [lotes]);
const listWalletReturnsByClient = (tx, empresaId, clienteId) => linhasDaCarteira(tx, empresaId,
  l => l.cliente_id === clienteId && l.tx_type === 'estorno_resgate', "cliente_id=$2 and tx_type='estorno_resgate'", [clienteId]);
const listDebtEntriesByClient = (tx, empresaId, clienteId) => linhasDaCarteira(tx, empresaId,
  l => l.cliente_id === clienteId && (l.bucket_type === 'debt_ledger' || l.tx_type === 'estorno_fiado_pago'),
  "cliente_id=$2 and (bucket_type='debt_ledger' or tx_type='estorno_fiado_pago')", [clienteId]);

// A mesma trava da RPC comanda_estornar (009): a conta das partes e o estorno enxergam o mesmo saldo.
async function lockEstorno(tx, empresaId, comandoId) {
  if (tx.state) return;
  await tx.client.query("select pg_advisory_xact_lock(hashtextextended('estorno:' || $1::text || ':' || $2::text, 0))", [empresaId, comandoId]);
}

async function comandaTemEstorno(tx, empresaId, comandoId) {
  if (tx.state) return (tx.state.comanda_estorno_itens || []).some(e => e.empresa_id === empresaId && e.comando_id === comandoId);
  const { rows } = await tx.client.query('select 1 from public.comanda_estornos where empresa_id=$1 and comando_id=$2 limit 1', [empresaId, comandoId]);
  return rows.length > 0;
}

async function listOrderItems(tx, empresaId, orderId) {
  if (!orderId) return [];
  if (tx.state) {
    return (tx.state.comando_itens || []).filter(i => i.empresa_id === empresaId && i.comando_id === orderId);
  }
  const { rows } = await tx.client.query(
    'select * from public.comando_itens where empresa_id=$1 and comando_id=$2 order by id',
    [empresaId, orderId]
  );
  return rows;
}

// PR 5: linhas que a RPC comanda_estornar gravou para um estorno (comissão por item, com o profissional do
// item da comanda, e gorjetas). Memória: o chamador espelha as linhas em tx.state antes.
// Apenas as escritas originais da venda servem de evidência. Estornos antigos
// podem ter usado a unidade da sessão e não contam para a resolução.
async function listUnidadesOrigemComanda(tx, empresaId, comandoId, itemIds) {
  if (tx.state) {
    const tipos = (tx.state.order_tips || [])
      .filter(g => g.empresa_id === empresaId && g.order_id === comandoId);
    const comissoes = (tx.state.professional_wallet_ledger || [])
      .filter(r => r.empresa_id === empresaId && r.source_type === 'comando_item'
        && r.tax_classification === 'partner_quota' && itemIds.includes(r.source_id));
    return [...new Set([...tipos, ...comissoes].map(r => r.unidade_id))];
  }
  const { rows } = await tx.client.query(`
    select unidade_id from public.order_tips where empresa_id=$1 and order_id=$2
    union
    select unidade_id from public.professional_wallet_ledger
    where empresa_id=$1 and source_type='comando_item' and tax_classification='partner_quota'
      and source_id = any($3::text[])`, [empresaId, comandoId, itemIds]);
  return rows.map(r => r.unidade_id);
}

async function listEstornoLinhas(tx, empresaId, estornoId) {
  if (tx.state) {
    const itensComanda = new Map((tx.state.comando_itens || []).filter(i => i.empresa_id === empresaId).map(i => [i.id, i]));
    const itens = (tx.state.comanda_estorno_itens || []).filter(r => r.empresa_id === empresaId && r.estorno_id === estornoId)
      .map(r => ({ id: r.id, comando_item_id: r.comando_item_id, comissao_centavos: r.comissao_centavos, profissional_id: (itensComanda.get(r.comando_item_id) || {}).profissional_id || null }));
    const gorjetas = (tx.state.comanda_estorno_gorjetas || []).filter(r => r.empresa_id === empresaId && r.estorno_id === estornoId)
      .map(({ id, comando_gorjeta_id, profissional_id, valor_liquido_centavos }) => ({ id, comando_gorjeta_id, profissional_id, valor_liquido_centavos }));
    return { itens, gorjetas };
  }
  const itens = (await tx.client.query(`select ei.id, ei.comando_item_id, ei.comissao_centavos, ci.profissional_id
    from public.comanda_estorno_itens ei join public.comando_itens ci on ci.id = ei.comando_item_id and ci.empresa_id = ei.empresa_id
    where ei.empresa_id=$1 and ei.estorno_id=$2 order by ei.id`, [empresaId, estornoId])).rows;
  const gorjetas = (await tx.client.query(`select id, comando_gorjeta_id, profissional_id, valor_liquido_centavos
    from public.comanda_estorno_gorjetas where empresa_id=$1 and estorno_id=$2 order by id`, [empresaId, estornoId])).rows;
  return { itens, gorjetas };
}

// Extrato do colaborador: de onde veio cada lançamento (serviço, comanda e código do motivo do estorno).
// Só leitura, uma consulta por extrato; o texto livre do motivo fica de fora. Origem que não é comanda
// (vale, pagamento, saldo inicial...) não entra: quem descreve é o source_type.
const ORIGENS_COMANDA = ['comando_item', 'order_tip', 'comanda_estorno_item', 'comanda_estorno_gorjeta'];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
async function listOrigemLancamentos(tx, empresaId, lancamentos) {
  const alvo = lancamentos.filter(l => ORIGENS_COMANDA.includes(l.source_type) && UUID.test(String(l.source_id)));
  if (!alvo.length) return new Map();
  let linhas;
  if (tx.state) {
    const achar = (tabela, id) => (id && (tx.state[tabela] || []).find(r => r.empresa_id === empresaId && r.id === id)) || {};
    linhas = alvo.map(l => {
      const de = tipo => (l.source_type === tipo ? l.source_id : null);
      const ei = achar('comanda_estorno_itens', de('comanda_estorno_item'));
      const eg = achar('comanda_estorno_gorjetas', de('comanda_estorno_gorjeta'));
      const ci = achar('comando_itens', de('comando_item') || ei.comando_item_id);
      const c = achar('comandos', ci.comando_id || eg.comando_id || achar('order_tips', de('order_tip')).order_id);
      return { id: l.id, descricao: ci.descricao, comanda_id: c.id, comanda_data: c.data, comanda_hora: c.hora,
        motivo_codigo: achar('comanda_estornos', ei.estorno_id || eg.estorno_id).motivo_codigo };
    });
  } else {
    linhas = (await tx.client.query(`
      select l.id, ci.descricao, c.id as comanda_id, to_char(c.data, 'YYYY-MM-DD') as comanda_data,
        to_char(c.hora, 'HH24:MI') as comanda_hora, e.motivo_codigo
      from unnest($2::text[], $3::text[], $4::uuid[]) as l(id, tipo, origem)
      left join public.comanda_estorno_itens ei on l.tipo = 'comanda_estorno_item' and ei.id = l.origem and ei.empresa_id = $1
      left join public.comanda_estorno_gorjetas eg on l.tipo = 'comanda_estorno_gorjeta' and eg.id = l.origem and eg.empresa_id = $1
      left join public.order_tips t on l.tipo = 'order_tip' and t.id = l.origem and t.empresa_id = $1
      left join public.comando_itens ci on ci.id = coalesce(ei.comando_item_id, case when l.tipo = 'comando_item' then l.origem end)
        and ci.empresa_id = $1
      left join public.comandos c on c.id = coalesce(ci.comando_id, eg.comando_id, t.order_id) and c.empresa_id = $1
      left join public.comanda_estornos e on e.id = coalesce(ei.estorno_id, eg.estorno_id) and e.empresa_id = $1`,
    [empresaId, alvo.map(l => String(l.id)), alvo.map(l => l.source_type), alvo.map(l => l.source_id)])).rows;
  }
  return new Map(linhas.map(r => [String(r.id), {
    descricao: r.descricao || null, comanda_id: r.comanda_id || null, comanda_data: r.comanda_data || null,
    comanda_hora: r.comanda_hora ? String(r.comanda_hora).slice(0, 5) : null, motivo_codigo: r.motivo_codigo || null
  }]));
}

// Hotfix H: gorjetas que a RPC checkout_close gravou em comando_gorjetas (fonte legada,
// ainda lida por saldo, relatórios e estorno). O ledger M16 espelha estas linhas; não reparte de novo.
async function listLegacyOrderTips(tx, empresaId, orderId) {
  if (!orderId) return [];
  if (tx.state) {
    return (tx.state.comando_gorjetas || []).filter(g => g.empresa_id === empresaId && g.comando_id === orderId);
  }
  const { rows } = await tx.client.query(
    'select id, comando_id, profissional_id, valor_liquido_centavos from public.comando_gorjetas where empresa_id=$1 and comando_id=$2 order by id',
    [empresaId, orderId]
  );
  return rows;
}

async function updateOrderOnda05Fields(tx, empresaId, orderId, patch) {
  assertWritable(tx);
  if (tx.state) {
    const order = await getOrder(tx, empresaId, orderId);
    if (!order) throw createAppError('ORDER_NOT_FOUND', 'Comanda não encontrada.', 404);
    Object.assign(order, patch);
    return order;
  }
  const allowed = ['tips_total_cents', 'received_amount_cents', 'balance_delta_cents', 'cashback_generated_cents'];
  const order = await getOrder(tx, empresaId, orderId);
  if (!order) throw createAppError('ORDER_NOT_FOUND', 'Comanda não encontrada.', 404);
  // Cada escritor persiste seu lançamento antes de chamar este método. Conferir
  // a projeção detecta divergência e reverte a transação inteira sem editar o ledger.
  for (const field of allowed) {
    if (Object.hasOwn(patch, field) && String(patch[field]) !== String(order[field])) {
      throw createAppError('ONDA05_PROJECTION_MISMATCH', 'Lançamentos financeiros divergentes da comanda.', 409);
    }
  }
  return order;
}

async function insertOrderTip(tx, scope, tip) {
  assertWritable(tx);
  if (tx.state) {
    assertUnitInMemory(tx, scope);
    assertExistsInMemory(tx, 'comandos', tip.order_id, scope.empresa_id, 'ORDER_NOT_FOUND');
    assertExistsInMemory(tx, 'profissionais', tip.professional_id, scope.empresa_id, 'PROFESSIONAL_NOT_FOUND');
    const rows = memRows(tx, 'order_tips');
    const prev = rows.find(r => r.idempotency_key === tip.idempotency_key);
    if (prev) {
      if (prev.empresa_id !== scope.empresa_id || prev.unidade_id !== scope.unidade_id ||
          prev.order_id !== tip.order_id || prev.professional_id !== tip.professional_id ||
          String(prev.amount_cents) !== String(tip.amount_cents)) {
        throw createAppError('IDEMPOTENCY_CONFLICT', 'idempotencyKey de gorjeta divergente.', 409);
      }
      return { row: prev, idempotent: true };
    }
    const created = {
      id: randomUUID(),
      empresa_id: scope.empresa_id,
      unidade_id: scope.unidade_id,
      order_id: tip.order_id,
      professional_id: tip.professional_id,
      amount_cents: String(tip.amount_cents),
      tax_classification: 'tip_exempt',
      idempotency_key: tip.idempotency_key,
      created_at: tx.now || new Date().toISOString()
    };
    rows.push(created);
    return { row: created, idempotent: false };
  }
  const ins = await tx.client.query(`
    insert into public.order_tips
      (empresa_id, unidade_id, order_id, professional_id, amount_cents, tax_classification, idempotency_key)
    values ($1,$2,$3,$4,$5,'tip_exempt',$6)
    on conflict (idempotency_key) do nothing returning *`,
  [scope.empresa_id, scope.unidade_id, tip.order_id, tip.professional_id, String(tip.amount_cents), tip.idempotency_key]);
  if (ins.rows[0]) return { row: ins.rows[0], idempotent: false };
  const prevRes = await tx.client.query(
    'select * from public.order_tips where idempotency_key=$1',
    [tip.idempotency_key]
  );
  const prev = prevRes.rows[0];
  if (!prev || prev.empresa_id !== scope.empresa_id || prev.unidade_id !== scope.unidade_id ||
      prev.order_id !== tip.order_id || prev.professional_id !== tip.professional_id ||
      String(prev.amount_cents) !== String(tip.amount_cents)) {
    throw createAppError('IDEMPOTENCY_CONFLICT', 'idempotencyKey de gorjeta divergente.', 409);
  }
  return { row: prev, idempotent: true };
}

async function listOrderTips(tx, scope, filters = {}) {
  if (tx.state) {
    return memRows(tx, 'order_tips').filter(r =>
      sameUnitScope(r, scope) &&
      (!filters.order_id || r.order_id === filters.order_id) &&
      (!filters.professional_id || r.professional_id === filters.professional_id));
  }
  const where = ['empresa_id=$1', 'unidade_id=$2'];
  const vals = [scope.empresa_id, scope.unidade_id];
  if (filters.order_id) { vals.push(filters.order_id); where.push(`order_id=$${vals.length}`); }
  if (filters.professional_id) { vals.push(filters.professional_id); where.push(`professional_id=$${vals.length}`); }
  return (await tx.client.query(`select * from public.order_tips where ${where.join(' and ')} order by created_at, id`, vals)).rows;
}

async function getOrCreateProfessionalAccountForUpdate(tx, scope, professionalId, defaults = {}) {
  assertWritable(tx);
  if (tx.state) {
    assertUnitInMemory(tx, scope);
    assertExistsInMemory(tx, 'profissionais', professionalId, scope.empresa_id, 'PROFESSIONAL_NOT_FOUND');
    const rows = memRows(tx, 'professional_wallet_accounts');
    let acc = rows.find(a => sameUnitScope(a, scope) && a.professional_id === professionalId);
    if (!acc) {
      acc = {
        id: randomUUID(),
        empresa_id: scope.empresa_id,
        unidade_id: scope.unidade_id,
        professional_id: professionalId,
        available_balance_cents: String(defaults.available_balance_cents ?? 0),
        pending_balance_cents: String(defaults.pending_balance_cents ?? 0),
        open_vales_balance_cents: String(defaults.open_vales_balance_cents ?? 0),
        min_guarantee_monthly_cents: String(defaults.min_guarantee_monthly_cents ?? 0),
        max_advance_pct: Number(defaults.max_advance_pct ?? 80),
        tax_regime: defaults.tax_regime || 'salao_parceiro_cnpj',
        updated_at: tx.now || new Date().toISOString()
      };
      rows.push(acc);
    }
    return acc;
  }
  try {
    await tx.client.query(`
      insert into public.professional_wallet_accounts
        (empresa_id, unidade_id, professional_id, available_balance_cents, pending_balance_cents,
         open_vales_balance_cents, min_guarantee_monthly_cents, max_advance_pct, tax_regime)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      on conflict (unidade_id, professional_id) do nothing`,
    [
      scope.empresa_id, scope.unidade_id, professionalId,
      String(defaults.available_balance_cents ?? 0),
      String(defaults.pending_balance_cents ?? 0),
      String(defaults.open_vales_balance_cents ?? 0),
      String(defaults.min_guarantee_monthly_cents ?? 0),
      Number(defaults.max_advance_pct ?? 80),
      defaults.tax_regime || 'salao_parceiro_cnpj'
    ]);
  } catch (err) {
    if (err && err.code === '23503') throw createAppError('PROFESSIONAL_NOT_FOUND', 'Profissional não encontrado.', 404);
    throw err;
  }
  const { rows } = await tx.client.query(
    'select * from public.professional_wallet_accounts where empresa_id=$1 and unidade_id=$2 and professional_id=$3 for update',
    [scope.empresa_id, scope.unidade_id, professionalId]
  );
  return rows[0];
}

// Leitura pura da conta do colaborador para o GET de resumo: sem INSERT e sem FOR UPDATE. Conta que ainda
// não existe volta null; quem chama monta o resumo zerado (a conta só nasce num fluxo de escrita).
async function getProfessionalAccountReadOnly(tx, scope, professionalId) {
  if (tx.state) {
    assertUnitInMemory(tx, scope);
    assertExistsInMemory(tx, 'profissionais', professionalId, scope.empresa_id, 'PROFESSIONAL_NOT_FOUND');
    return memRows(tx, 'professional_wallet_accounts')
      .find(a => sameUnitScope(a, scope) && a.professional_id === professionalId) || null;
  }
  const { rows } = await tx.client.query(
    'select * from public.professional_wallet_accounts where empresa_id=$1 and unidade_id=$2 and professional_id=$3',
    [scope.empresa_id, scope.unidade_id, professionalId]
  );
  return rows[0] || null;
}

// ---------- Recebimentos de carteira no caixa (044, D-131) ----------
// Append-only. A chave de idempotência é única na tabela; o replay é decidido pelo serviço.
async function findCashReceiptByKey(tx, key) {
  if (tx.state) return (tx.state.caixa_recebimentos_carteira || []).find(r => r.idempotency_key === key) || null;
  const { rows } = await tx.client.query('select * from public.caixa_recebimentos_carteira where idempotency_key=$1', [key]);
  return rows[0] || null;
}

const COLUNAS_RECEBIMENTO = ['empresa_id', 'unidade_id', 'cliente_id', 'data', 'operation_type', 'forma_code', 'amount_cents',
  'debt_settled_cents', 'credit_added_cents', 'idempotency_key', 'created_by_user_id', 'reason'];

async function insertCashReceipt(tx, scope, receipt) {
  assertWritable(tx);
  const row = { ...receipt, empresa_id: scope.empresa_id, unidade_id: scope.unidade_id };
  if (tx.state) {
    assertUnitInMemory(tx, scope);
    assertExistsInMemory(tx, 'clientes', row.cliente_id, scope.empresa_id, 'CLIENT_NOT_FOUND');
    // Espelho dos CHECK/FK da 044.
    const forma = (tx.state.formas_pagamento || []).find(f => sameCompany(f, scope.empresa_id) && f.code === row.forma_code);
    if (!forma) throw createAppError('PAYMENT_METHOD_INVALID', 'Forma de pagamento não cadastrada nesta empresa.', 422);
    const amount = BigInt(row.amount_cents); const debt = BigInt(row.debt_settled_cents); const credit = BigInt(row.credit_added_cents);
    if (amount <= 0n || debt < 0n || credit < 0n || debt + credit !== amount ||
        (row.operation_type === 'credit_deposit') !== (debt === 0n) || !['credit_deposit', 'debt_settlement'].includes(row.operation_type) ||
        !row.created_by_user_id || !String(row.reason || '').trim()) {
      throw createAppError('CASH_RECEIPT_INVALID', 'Recebimento inconsistente.', 422);
    }
    const lista = memRows(tx, 'caixa_recebimentos_carteira');
    if (lista.some(r => r.idempotency_key === row.idempotency_key)) throw createAppError('IDEMPOTENCY_CONFLICT', 'Chave de recebimento já usada.', 409);
    // Espelho do gatilho da 049; sem caixa_periodos no estado, a empresa nunca abriu caixa.
    let periodo = null;
    try { periodo = periodoAberto(tx.state.caixa_periodos, scope.empresa_id, scope.unidade_id); } catch (err) { throw mapCaixaError(err); }
    const linha = { ...row, ...(periodo ? { caixa_periodo_id: periodo } : {}), id: randomUUID(), created_at: tx.now || new Date().toISOString() };
    lista.push(linha);
    return { ...linha };
  }
  const values = COLUNAS_RECEBIMENTO.map(c => row[c] ?? null);
  try {
    const { rows } = await tx.client.query(
      `insert into public.caixa_recebimentos_carteira (${COLUNAS_RECEBIMENTO.join(', ')})
       values (${COLUNAS_RECEBIMENTO.map((_, i) => '$' + (i + 1)).join(', ')}) returning *`, values);
    return rows[0];
  } catch (err) {
    if (err && err.code === '23503') throw createAppError('PAYMENT_METHOD_INVALID', 'Forma de pagamento não cadastrada nesta empresa.', 422);
    if (err && err.code === '23505') throw createAppError('IDEMPOTENCY_CONFLICT', 'Chave de recebimento já usada.', 409);
    throw mapCaixaError(err);
  }
}

// Leitura pura para o caixa: por empresa, dias [inicio, fim] e, se houver, a unidade em uso.
// Chave que lancarCarteiraNoFechamento dá ao troco guardado na comanda.
const RECIBO_DO_TROCO = 'carteira-receb/comanda-troco:';
async function listCashReceiptsReadOnly(tx, { empresa_id, unidade_id = null }, { inicio, fim }) {
  if (tx.state) {
    return (tx.state.caixa_recebimentos_carteira || [])
      .filter(r => r.empresa_id === empresa_id && (!unidade_id || r.unidade_id === unidade_id) && String(r.data) >= inicio && String(r.data) <= fim)
      .map(r => ({ ...r, data: String(r.data).slice(0, 10), troco: String(r.idempotency_key).startsWith(RECIBO_DO_TROCO) }))
      .sort((a, b) => a.data.localeCompare(b.data) || Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id));
  }
  const { rows } = await tx.client.query(
    `select id, unidade_id, cliente_id, to_char(data, 'YYYY-MM-DD') as data, operation_type, forma_code,
            amount_cents::text as amount_cents, debt_settled_cents::text as debt_settled_cents, credit_added_cents::text as credit_added_cents,
            starts_with(idempotency_key, '${RECIBO_DO_TROCO}') as troco
       from public.caixa_recebimentos_carteira
      where empresa_id = $1 and ($2::uuid is null or unidade_id = $2) and data between $3 and $4
      order by data, created_at, id`,
    [empresa_id, unidade_id, inicio, fim]
  );
  return rows;
}

// ---------- Alertas financeiros do Cockpit (Onda 07A PR 5): leituras puras em lote ----------
// Fiado da empresa (o fiado é compartilhado entre as unidades): totais e os 3 maiores numa consulta só.
async function debtorsSummaryReadOnly(tx, empresaId) {
  if (tx.state) {
    const lista = (tx.state.clientes || [])
      .filter(c => sameCompany(c, empresaId) && c.ativo !== false && !c.merged_into_client_id && BigInt(c.debt_balance_cents || 0) > 0n)
      .map(c => ({ cliente_id: c.id, nome: c.nome || null, debt: BigInt(c.debt_balance_cents), limit: BigInt(c.credit_limit_cents || 0) }))
      .sort((a, b) => (a.debt === b.debt ? (a.cliente_id < b.cliente_id ? -1 : 1) : (a.debt > b.debt ? -1 : 1)));
    return {
      total_clientes: lista.length,
      total_centavos: lista.reduce((s, c) => s + c.debt, 0n).toString(),
      acima_limite_count: lista.filter(c => c.limit > 0n && c.debt >= c.limit).length,
      top: lista.slice(0, 3).map(c => ({ cliente_id: c.cliente_id, nome: c.nome, debt_balance_cents: c.debt.toString(), credit_limit_cents: c.limit.toString() }))
    };
  }
  const { rows } = await tx.client.query(
    `select id as cliente_id, nome, debt_balance_cents::text as debt_balance_cents, credit_limit_cents::text as credit_limit_cents,
            count(*) over () as total_clientes, (sum(debt_balance_cents) over ())::text as total_centavos,
            count(*) filter (where credit_limit_cents > 0 and debt_balance_cents >= credit_limit_cents) over () as acima_limite_count
       from public.clientes
      where empresa_id = $1 and debt_balance_cents > 0 and ativo is not false and merged_into_client_id is null
      order by debt_balance_cents desc, id
      limit 3`,
    [empresaId]
  );
  const r0 = rows[0];
  return {
    total_clientes: r0 ? Number(r0.total_clientes) : 0,
    total_centavos: r0 ? String(r0.total_centavos) : '0',
    acima_limite_count: r0 ? Number(r0.acima_limite_count) : 0,
    top: rows.map(r => ({ cliente_id: r.cliente_id, nome: r.nome, debt_balance_cents: r.debt_balance_cents, credit_limit_cents: r.credit_limit_cents }))
  };
}

// Lotes de cashback com validade ainda com saldo, vencendo em (de, ate], na unidade. Uma consulta (saldo do lote
// = crédito + débitos que o referenciam), com o nome do cliente; a soma por cliente é feita por quem chama.
async function expiringCashbackLotsReadOnly(tx, scope, deIso, ateIso) {
  if (tx.state) {
    const linhas = (tx.state.client_wallet_ledger || []).filter(r => r.empresa_id === scope.empresa_id && r.unidade_id === scope.unidade_id);
    const debitos = new Map();
    for (const r of linhas) if (r.reference_ledger_id) debitos.set(r.reference_ledger_id, (debitos.get(r.reference_ledger_id) || 0n) + BigInt(r.amount_cents));
    const nomes = new Map((tx.state.clientes || []).filter(c => sameCompany(c, scope.empresa_id)).map(c => [c.id, c.nome || null]));
    const de = Date.parse(deIso); const ate = Date.parse(ateIso);
    return linhas
      .filter(r => r.bucket_type === 'cashback_expiring' && !r.reference_ledger_id && BigInt(r.amount_cents) > 0n
        && Date.parse(r.expires_at) > de && Date.parse(r.expires_at) <= ate)
      .map(r => ({ lote_id: r.id, cliente_id: r.cliente_id, nome: nomes.get(r.cliente_id) ?? null,
        expires_at: new Date(r.expires_at).toISOString(), available: (BigInt(r.amount_cents) + (debitos.get(r.id) || 0n)).toString() }))
      .filter(r => BigInt(r.available) > 0n);
  }
  const { rows } = await tx.client.query(
    `select c.id as lote_id, c.cliente_id, cl.nome, c.expires_at,
            (c.amount_cents + coalesce(sum(d.amount_cents), 0))::text as available
       from public.client_wallet_ledger c
       join public.clientes cl on cl.empresa_id = c.empresa_id and cl.id = c.cliente_id
       left join public.client_wallet_ledger d
         on d.empresa_id = c.empresa_id and d.unidade_id = c.unidade_id and d.cliente_id = c.cliente_id and d.reference_ledger_id = c.id
      where c.empresa_id = $1 and c.unidade_id = $2 and c.bucket_type = 'cashback_expiring' and c.amount_cents > 0
        and c.reference_ledger_id is null and c.expires_at > $3 and c.expires_at <= $4
      group by c.id, cl.nome
     having c.amount_cents + coalesce(sum(d.amount_cents), 0) > 0`,
    [scope.empresa_id, scope.unidade_id, deIso, ateIso]
  );
  return rows.map(r => ({ ...r, expires_at: new Date(r.expires_at).toISOString() }));
}

// Consolidado da equipe numa consulta só: profissionais ativos da empresa com a conta desta unidade
// (LEFT JOIN). Quem ainda não tem conta volta com a coluna da conta nula. Sem FOR UPDATE, sem INSERT.
// O isolamento por unidade vem da conta (unidade_id); profissionais não têm unidade efetiva (F4).
async function listTeamAccountsReadOnly(tx, scope) {
  if (tx.state) {
    assertUnitInMemory(tx, scope);
    const contas = memRows(tx, 'professional_wallet_accounts').filter(a => sameUnitScope(a, scope));
    return (tx.state.profissionais || [])
      .filter(p => sameCompany(p, scope.empresa_id) && p.ativo !== false)
      .map(p => {
        const a = contas.find(c => c.professional_id === p.id) || null;
        return { professional_id: p.id, nome: p.nome || null, account_id: a ? a.id : null,
          available_balance_cents: a ? String(a.available_balance_cents) : null,
          open_vales_balance_cents: a ? String(a.open_vales_balance_cents) : null };
      })
      .sort((x, y) => String(x.nome || '').localeCompare(String(y.nome || ''), 'pt-BR') || (x.professional_id < y.professional_id ? -1 : 1));
  }
  const { rows } = await tx.client.query(
    `select p.id as professional_id, p.nome, a.id as account_id,
            a.available_balance_cents::text as available_balance_cents,
            a.open_vales_balance_cents::text as open_vales_balance_cents
       from public.profissionais p
       left join public.professional_wallet_accounts a
         on a.empresa_id = p.empresa_id and a.unidade_id = $2 and a.professional_id = p.id
      where p.empresa_id = $1 and p.ativo is not false
      order by p.nome, p.id`,
    [scope.empresa_id, scope.unidade_id]
  );
  return rows;
}

// Mesmos valores-padrão da criação (041 e getOrCreateProfessionalAccountForUpdate), sem gravar nada.
function emptyProfessionalAccount(scope, professionalId) {
  return {
    id: null,
    empresa_id: scope.empresa_id,
    unidade_id: scope.unidade_id,
    professional_id: professionalId,
    available_balance_cents: '0',
    pending_balance_cents: '0',
    open_vales_balance_cents: '0',
    min_guarantee_monthly_cents: '0',
    max_advance_pct: 80,
    tax_regime: 'salao_parceiro_cnpj',
    updated_at: null
  };
}

async function updateProfessionalAccount(tx, scope, professionalId, patch) {
  assertWritable(tx);
  if (tx.state) {
    const acc = await getOrCreateProfessionalAccountForUpdate(tx, scope, professionalId);
    Object.assign(acc, patch, { updated_at: tx.now || new Date().toISOString() });
    return acc;
  }
  const allowed = ['available_balance_cents', 'pending_balance_cents', 'open_vales_balance_cents',
    'min_guarantee_monthly_cents', 'max_advance_pct', 'tax_regime'];
  const cols = ['updated_at=now()'];
  const vals = [scope.empresa_id, scope.unidade_id, professionalId];
  for (const [k, v] of Object.entries(patch)) {
    if (!allowed.includes(k)) continue;
    vals.push(k === 'max_advance_pct' ? Number(v) : String(v));
    cols.push(`${k}=$${vals.length}`);
  }
  const { rows } = await tx.client.query(
    `update public.professional_wallet_accounts set ${cols.join(', ')} where empresa_id=$1 and unidade_id=$2 and professional_id=$3 returning *`,
    vals
  );
  return rows[0];
}

async function findAdvanceByKey(tx, key) {
  if (tx.state) return memRows(tx, 'professional_advances').find(a => a.idempotency_key === key) || null;
  const { rows } = await tx.client.query('select * from public.professional_advances where idempotency_key=$1', [key]);
  return rows[0] || null;
}

async function insertAdvance(tx, scope, adv) {
  assertWritable(tx);
  if (tx.state) {
    assertUnitInMemory(tx, scope);
    assertExistsInMemory(tx, 'profissionais', adv.professional_id, scope.empresa_id, 'PROFESSIONAL_NOT_FOUND');
    const created = {
      id: randomUUID(),
      empresa_id: scope.empresa_id,
      unidade_id: scope.unidade_id,
      professional_id: adv.professional_id,
      total_amount_cents: String(adv.total_amount_cents),
      installments_total: Number(adv.installments_total),
      installments_paid: Number(adv.installments_paid ?? 0),
      remaining_amount_cents: String(adv.remaining_amount_cents ?? adv.total_amount_cents),
      status: adv.status || 'open',
      idempotency_key: adv.idempotency_key,
      created_at: tx.now || new Date().toISOString()
    };
    memRows(tx, 'professional_advances').push(created);
    return created;
  }
  const { rows } = await tx.client.query(`
    insert into public.professional_advances
      (empresa_id, unidade_id, professional_id, total_amount_cents, installments_total,
       installments_paid, remaining_amount_cents, status, idempotency_key)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
  [
    scope.empresa_id, scope.unidade_id, adv.professional_id, String(adv.total_amount_cents),
    Number(adv.installments_total), Number(adv.installments_paid ?? 0),
    String(adv.remaining_amount_cents ?? adv.total_amount_cents), adv.status || 'open', adv.idempotency_key
  ]);
  return rows[0];
}

async function listOpenAdvancesForUpdate(tx, scope, professionalId) {
  assertWritable(tx);
  if (tx.state) {
    return memRows(tx, 'professional_advances')
      .filter(a => sameUnitScope(a, scope) && a.professional_id === professionalId && a.status === 'open')
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id));
  }
  return (await tx.client.query(`
    select * from public.professional_advances
    where empresa_id=$1 and unidade_id=$2 and professional_id=$3 and status='open'
    order by created_at, id for update`,
  [scope.empresa_id, scope.unidade_id, professionalId])).rows;
}

async function listAdvances(tx, scope, professionalId) {
  if (tx.state) {
    return memRows(tx, 'professional_advances')
      .filter(a => sameUnitScope(a, scope) && a.professional_id === professionalId)
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id.localeCompare(a.id));
  }
  return (await tx.client.query(
    'select * from public.professional_advances where empresa_id=$1 and unidade_id=$2 and professional_id=$3 order by created_at desc, id desc',
    [scope.empresa_id, scope.unidade_id, professionalId]
  )).rows;
}

async function updateAdvance(tx, scope, advanceId, patch) {
  assertWritable(tx);
  if (tx.state) {
    const row = memRows(tx, 'professional_advances').find(a => sameUnitScope(a, scope) && a.id === advanceId);
    if (!row) throw createAppError('ADVANCE_NOT_FOUND', 'Vale não encontrado.', 404);
    Object.assign(row, patch);
    return row;
  }
  const { rows } = await tx.client.query(`
    update public.professional_advances
    set installments_paid=$4, remaining_amount_cents=$5, status=$6
    where empresa_id=$1 and unidade_id=$2 and id=$3 returning *`,
  [scope.empresa_id, scope.unidade_id, advanceId, Number(patch.installments_paid), String(patch.remaining_amount_cents), patch.status]);
  return rows[0];
}

const BATCH_COLUMNS = 'b.*, b.period_start::text as period_start, b.period_end::text as period_end';
const BATCH_SELECT = `select ${BATCH_COLUMNS} from public.professional_settlement_batches b`;

async function findSettlementBatchByKey(tx, key) {
  if (tx.state) {
    const batch = memRows(tx, 'professional_settlement_batches').find(b => b.idempotency_key === key);
    return batch ? withCivilBatchDates(batch) : null;
  }
  const { rows } = await tx.client.query(`${BATCH_SELECT} where b.idempotency_key=$1`, [key]);
  return rows[0] || null;
}

async function insertSettlementBatch(tx, scope, batch) {
  assertWritable(tx);
  if (tx.state) {
    assertUnitInMemory(tx, scope);
    assertExistsInMemory(tx, 'profissionais', batch.professional_id, scope.empresa_id, 'PROFESSIONAL_NOT_FOUND');
    const created = {
      id: randomUUID(),
      empresa_id: scope.empresa_id,
      unidade_id: scope.unidade_id,
      professional_id: batch.professional_id,
      period_start: dia(batch.period_start),
      period_end: dia(batch.period_end),
      pure_commission_cents: String(batch.pure_commission_cents),
      min_guarantee_topup_cents: String(batch.min_guarantee_topup_cents),
      bonus_cents: String(batch.bonus_cents),
      tips_cents: String(batch.tips_cents),
      indemnity_no_show_cents: String(batch.indemnity_no_show_cents),
      advances_offset_cents: String(batch.advances_offset_cents),
      net_payout_cents: String(batch.net_payout_cents),
      nfse_reference: batch.nfse_reference ?? null,
      status: batch.status || 'draft',
      idempotency_key: batch.idempotency_key,
      created_at: tx.now || new Date().toISOString()
    };
    assertBatchChecks(created);
    assertBatchTransition045(created, created);
    assertActivePeriodFree(tx, created);
    memRows(tx, 'professional_settlement_batches').push(created);
    return created;
  }
  const { rows } = await tx.client.query(`
    insert into public.professional_settlement_batches as b
      (empresa_id, unidade_id, professional_id, period_start, period_end,
       pure_commission_cents, min_guarantee_topup_cents, bonus_cents, tips_cents,
       indemnity_no_show_cents, advances_offset_cents, net_payout_cents,
       nfse_reference, status, idempotency_key)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning ${BATCH_COLUMNS}`,
  [
    scope.empresa_id, scope.unidade_id, batch.professional_id, batch.period_start, batch.period_end,
    String(batch.pure_commission_cents), String(batch.min_guarantee_topup_cents),
    String(batch.bonus_cents), String(batch.tips_cents), String(batch.indemnity_no_show_cents),
    String(batch.advances_offset_cents), String(batch.net_payout_cents),
    batch.nfse_reference ?? null, batch.status || 'draft', batch.idempotency_key
  ]).catch(err => { throw traduzirErro045(err); });
  return rows[0];
}

// ---------- 045 (D-140): pagamento, estorno e NFSe do lote ----------
// Datas do lote sempre como 'YYYY-MM-DD' (o driver devolve Date em meia-noite local para colunas date).
function dia(value) {
  if (value instanceof Date) {
    const p = n => String(n).padStart(2, '0');
    return `${value.getFullYear()}-${p(value.getMonth() + 1)}-${p(value.getDate())}`;
  }
  return String(value).slice(0, 10);
}

function withCivilBatchDates(batch) {
  return { ...batch, period_start: dia(batch.period_start), period_end: dia(batch.period_end) };
}

function erroPg(code, constraint, message) {
  return Object.assign(new Error(message || `${code} ${constraint}`), { code, constraint });
}

// CHECKs da 041 e lista de estados da 045 no caminho de escrita em memória.
function assertBatchChecks(batch) {
  const creditos = ['pure_commission_cents', 'min_guarantee_topup_cents', 'bonus_cents',
    'tips_cents', 'indemnity_no_show_cents'];
  for (const campo of [...creditos, 'advances_offset_cents']) {
    if (BigInt(batch[campo]) < 0n) throw erroPg('23514', 'professional_settlement_batches_' + campo + '_check');
  }
  if (!['draft', 'approved', 'paid', 'reversed'].includes(batch.status)) {
    throw erroPg('23514', 'professional_settlement_batches_status_check');
  }
  if (batch.period_start > batch.period_end) throw erroPg('23514', 'professional_settlement_batches_check');
  const bruto = creditos.reduce((soma, campo) => soma + BigInt(batch[campo]), 0n);
  if (BigInt(batch.net_payout_cents) !== bruto - BigInt(batch.advances_offset_cents)) {
    throw erroPg('23514', 'professional_settlement_batches_check1');
  }
}

// Espelho em memória de uq_active_settlement_batch_period (23505) e da exclusão GiST (23P01):
// lote que não está reversed não pode repetir nem cruzar período da mesma conta.
function assertActivePeriodFree(tx, batch) {
  if (batch.status === 'reversed') return;
  for (const b of memRows(tx, 'professional_settlement_batches')) {
    if (b.id === batch.id || b.status === 'reversed' || b.empresa_id !== batch.empresa_id ||
        b.unidade_id !== batch.unidade_id || b.professional_id !== batch.professional_id) continue;
    if (dia(b.period_start) === dia(batch.period_start) && dia(b.period_end) === dia(batch.period_end)) {
      throw erroPg('23505', 'uq_active_settlement_batch_period');
    }
    if (dia(b.period_start) <= dia(batch.period_end) && dia(batch.period_start) <= dia(b.period_end)) {
      throw erroPg('23P01', 'excl_active_settlement_batch_period_045');
    }
  }
}

// Espelho do trigger settlement_batch_preservar_045: reversed é terminal; paid só muda status para
// reversed ou recebe nfse_reference uma única vez (NULL -> texto não vazio).
function assertBatchTransition045(old, next) {
  if (old.status === 'reversed' && JSON.stringify(old) !== JSON.stringify(next)) {
    throw erroPg('P0001', null, '045: lote reversed é terminal');
  }
  if (old.status === 'paid') {
    const resto = b => JSON.stringify(Object.fromEntries(Object.entries(b)
      .filter(([k]) => k !== 'status' && k !== 'nfse_reference').sort(([a], [c]) => (a < c ? -1 : 1))));
    if (!['paid', 'reversed'].includes(next.status) || resto(old) !== resto(next)) {
      throw erroPg('P0001', null, '045: snapshot de lote paid é imutável');
    }
    if ((next.nfse_reference ?? null) !== (old.nfse_reference ?? null) && (old.nfse_reference != null ||
        next.nfse_reference == null || !String(next.nfse_reference).trim())) {
      throw erroPg('P0001', null, '045: nfse_reference de lote paid só aceita preenchimento único');
    }
  }
  const pago = ['paid', 'reversed'].includes(next.status);
  if (pago !== Boolean(next.paid_at && next.paid_by_user_id && next.cash_flow_entry_id) ||
      (!pago && (next.paid_at || next.paid_by_user_id || next.cash_flow_entry_id))) {
    throw erroPg('23514', 'settlement_batch_payment_metadata_045');
  }
}

// Tradutor único dos erros de constraint/trigger da 045 (Postgres real e espelho em memória).
function traduzirErro045(err) {
  if (!err || err.status) return err;
  const c = err.constraint;
  if ((err.code === '23505' && c === 'uq_active_settlement_batch_period') ||
      (err.code === '23P01' && c === 'excl_active_settlement_batch_period_045')) {
    return createAppError('SETTLEMENT_PERIOD_OVERLAP', 'Já existe lote ativo sobreposto para este período.', 409);
  }
  if (err.code === '23505' && c === 'uq_payout_per_batch') {
    return createAppError('BATCH_ALREADY_PAID', 'Este lote já foi pago.', 409);
  }
  if (err.code === '23505' && c === 'uq_payout_reversal_per_entry') {
    return createAppError('PAYOUT_ALREADY_REVERSED', 'Este pagamento já foi estornado.', 409);
  }
  if (err.code === '23505' && c === 'uq_opening_balance_per_account') {
    return createAppError('OPENING_BALANCE_ALREADY_EXISTS', 'Saldo de abertura já lançado para esta conta.', 409);
  }
  if (err.code === 'P0001' && /^045: /.test(String(err.message))) {
    if (/nfse_reference/.test(err.message)) return createAppError('NFSE_ALREADY_SET', 'NFSe do lote pago já foi informada.', 409);
    if (/reversed/.test(err.message)) return createAppError('BATCH_REVERSED', 'Lote estornado é terminal.', 409);
    return createAppError('BATCH_IMMUTABLE', 'Lote pago não pode ser alterado.', 409);
  }
  if (err.message === 'IDEMPOTENCIA_CONFLITANTE') {
    return createAppError('IDEMPOTENCY_CONFLICT', 'idempotencyKey já usada com outro conteúdo.', 409);
  }
  return err;
}

async function findSettlementBatchById(tx, scope, id, { forUpdate = false } = {}) {
  if (forUpdate) assertWritable(tx);
  if (tx.state) return memRows(tx, 'professional_settlement_batches').find(b => b.id === id && sameUnitScope(b, scope)) || null;
  const { rows } = await tx.client.query(`${BATCH_SELECT} where b.empresa_id=$1 and b.unidade_id=$2 and b.id=$3${forUpdate ? ' for update' : ''}`,
    [scope.empresa_id, scope.unidade_id, id]);
  return rows[0] || null;
}

// Lotes do período exato (todos os estados), ordem determinística por profissional para a trava.
async function listSettlementBatchesForPeriod(tx, scope, start, end, professionalId = null) {
  assertWritable(tx);
  if (tx.state) {
    return memRows(tx, 'professional_settlement_batches')
      .filter(b => sameUnitScope(b, scope) && dia(b.period_start) === start && dia(b.period_end) === end &&
        (!professionalId || b.professional_id === professionalId))
      .sort((a, b) => (a.professional_id < b.professional_id ? -1 : a.professional_id > b.professional_id ? 1 : 0));
  }
  const { rows } = await tx.client.query(`${BATCH_SELECT}
    where b.empresa_id=$1 and b.unidade_id=$2 and b.period_start=$3 and b.period_end=$4 and ($5::uuid is null or b.professional_id=$5)
    order by b.professional_id, b.created_at for update`, [scope.empresa_id, scope.unidade_id, start, end, professionalId]);
  return rows;
}

// Apropriações e sobreposições usam o período completo, fora do limite do histórico da UI.
async function listOverlappingSettlementBatches(tx, scope, professionalId, start, end) {
  if (tx.state) {
    return memRows(tx, 'professional_settlement_batches').filter(b => sameUnitScope(b, scope) &&
      b.professional_id === professionalId && dia(b.period_start) <= end && dia(b.period_end) >= start)
      .map(withCivilBatchDates);
  }
  const { rows } = await tx.client.query(`${BATCH_SELECT}
    where b.empresa_id=$1 and b.unidade_id=$2 and b.professional_id=$3
      and b.period_start<=$5 and b.period_end>=$4`, [scope.empresa_id, scope.unidade_id, professionalId, start, end]);
  return rows;
}

// Única escrita de estado do lote 045: marca pago, estornado ou grava a NFSe. Em memória aplica o espelho
// do trigger; no Postgres o próprio trigger decide e o erro volta traduzido.
async function updateSettlementBatch045(tx, scope, id, patch) {
  assertWritable(tx);
  const allowed = ['status', 'paid_at', 'paid_by_user_id', 'cash_flow_entry_id', 'nfse_reference'];
  if (Object.keys(patch).some(k => !allowed.includes(k))) throw new Error('CAMPO_DE_LOTE_NAO_PERMITIDO');
  if (tx.state) {
    const current = await findSettlementBatchById(tx, scope, id);
    if (!current) throw createAppError('BATCH_NOT_FOUND', 'Lote não encontrado nesta unidade.', 404);
    if (patch.paid_by_user_id && Array.isArray(tx.state.empresa_memberships) && !tx.state.empresa_memberships
      .some(m => m.empresa_id === scope.empresa_id && m.user_id === patch.paid_by_user_id)) {
      throw traduzirErro045(erroPg('23503', 'settlement_batch_paid_by_045'));
    }
    const next = { ...current, ...patch };
    try {
      assertBatchTransition045(current, next);
      assertBatchChecks(next);
    } catch (err) { throw traduzirErro045(err); }
    Object.assign(current, patch);
    return { ...current };
  }
  const keys = Object.keys(patch);
  const sets = keys.map((k, i) => `${k}=$${i + 4}`).join(', ');
  const { rows } = await tx.client.query(
    `update public.professional_settlement_batches as b set ${sets} where empresa_id=$1 and unidade_id=$2 and id=$3
     returning ${BATCH_COLUMNS}`,
    [scope.empresa_id, scope.unidade_id, id, ...keys.map(k => patch[k])]
  ).catch(err => { throw traduzirErro045(err); });
  if (!rows[0]) throw createAppError('BATCH_NOT_FOUND', 'Lote não encontrado nesta unidade.', 404);
  return rows[0];
}

const BATCH_ORDER = 'order by b.created_at desc, b.id desc';

function compareRecentBatches(a, b) {
  return Date.parse(b.created_at) - Date.parse(a.created_at) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

// O plano inclui todos os estados do período exato para preservar os contadores.
async function listUnitPeriodBatchesReadOnly(tx, scope, start, end) {
  if (tx.state) {
    return memRows(tx, 'professional_settlement_batches')
      .filter(b => sameUnitScope(b, scope) && dia(b.period_start) === start && dia(b.period_end) === end)
      .sort(compareRecentBatches)
      .map(withCivilBatchDates);
  }
  const { rows } = await tx.client.query(`${BATCH_SELECT}
    where b.empresa_id=$1 and b.unidade_id=$2 and b.period_start=$3 and b.period_end=$4
    ${BATCH_ORDER}`, [scope.empresa_id, scope.unidade_id, start, end]);
  return rows;
}

async function listUnitSettlementHistoryReadOnly(tx, scope, limit = 200) {
  if (tx.state) {
    return memRows(tx, 'professional_settlement_batches')
      .filter(b => sameUnitScope(b, scope) && ['paid', 'reversed'].includes(b.status))
      .sort(compareRecentBatches)
      .slice(0, limit)
      .map(withCivilBatchDates);
  }
  const { rows } = await tx.client.query(`${BATCH_SELECT}
    where b.empresa_id=$1 and b.unidade_id=$2 and b.status in ('paid','reversed')
    ${BATCH_ORDER} limit $3`, [scope.empresa_id, scope.unidade_id, limit]);
  return rows;
}

async function listSettlementBatches(tx, scope, professionalId) {
  if (tx.state) {
    return memRows(tx, 'professional_settlement_batches')
      .filter(b => sameUnitScope(b, scope) && b.professional_id === professionalId)
      .sort(compareRecentBatches)
      .map(withCivilBatchDates);
  }
  return (await tx.client.query(
    `${BATCH_SELECT} where b.empresa_id=$1 and b.unidade_id=$2 and b.professional_id=$3 ${BATCH_ORDER}`,
    [scope.empresa_id, scope.unidade_id, professionalId]
  )).rows;
}

async function listUnitPayoutsForKey(tx, scope, key) {
  const prefix = `payout/${key}/`;
  if (tx.state) {
    return memRows(tx, 'professional_wallet_ledger')
      .filter(row => sameUnitScope(row, scope) && row.tax_classification === 'payout' &&
        row.idempotency_key === `${prefix}${row.professional_id}`)
      .sort((a, b) => (a.professional_id < b.professional_id ? -1 : a.professional_id > b.professional_id ? 1 : 0));
  }
  const { rows } = await tx.client.query(`select * from public.professional_wallet_ledger
    where empresa_id=$1 and unidade_id=$2 and tax_classification='payout'
      and starts_with(idempotency_key, $3) and idempotency_key=($3 || professional_id::text)
    order by professional_id`, [scope.empresa_id, scope.unidade_id, prefix]);
  return rows;
}

module.exports = {
  listEstornoLinhas,
  listOrigemLancamentos,
  listUnidadesOrigemComanda,
  lockScope,
  findActivePricingRules,
  savePricingRule,
  getClientForUpdate,
  getClientReadOnly,
  updateClientWalletState,
  countCreditLimitChanges, EVENTO_LIMITE_FIADO,
  hasActiveB2cSubscription,
  getOrder,
  listOrderItems,
  listLegacyOrderTips,
  updateOrderOnda05Fields,
  listWalletEntriesByOrder,
  listWalletEntriesByLots,
  listDebtEntriesByClient, listWalletReturnsByClient,
  lockEstorno,
  comandaTemEstorno,
  insertOrderTip,
  listOrderTips,
  getOrCreateProfessionalAccountForUpdate,
  getProfessionalAccountReadOnly,
  listTeamAccountsReadOnly,
  debtorsSummaryReadOnly,
  expiringCashbackLotsReadOnly,
  findCashReceiptByKey,
  insertCashReceipt,
  listCashReceiptsReadOnly,
  emptyProfessionalAccount,
  updateProfessionalAccount,
  findAdvanceByKey,
  insertAdvance,
  listOpenAdvancesForUpdate,
  listAdvances,
  updateAdvance,
  findSettlementBatchByKey,
  insertSettlementBatch,
  listSettlementBatches,
  findSettlementBatchById,
  listSettlementBatchesForPeriod,
  listOverlappingSettlementBatches,
  listUnitPeriodBatchesReadOnly,
  listUnitSettlementHistoryReadOnly,
  listUnitPayoutsForKey,
  updateSettlementBatch045,
  traduzirErro045,
  dia
};
