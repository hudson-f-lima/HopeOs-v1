const { createAppError } = require('../errors');
const { validateUUID } = require('../validators/cadastros.validator');
const { SupabaseRepository } = require('../repositories/SupabaseRepository');
const { undoMergeClients } = require('../services/ClientMergeService');
const service = require('../services/BusinessSaasService');
const { resolvePublicBookingClient, chaveNumero } = require('../growth/clientIdentityResolver');
const { normalizarWhatsapp } = require('../engines/ReminderEngine');

const range = {
  rolling_window_days: [1, 2147483647], free_cancel_cutoff_min: [0, 2147483647],
  deposit_pct: [10, 100], deposit_pix_ttl_min: [5, 60], rehab_streak_required: [1, 2147483647]
};
const invalid = () => createAppError('INVALID_FIELD', 'Campos inválidos para esta operação.', 422);

function allowFields(data, allowed) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some(k => !allowed.includes(k))) throw invalid();
}
function scope(req) {
  const level = req.query.scope || 'empresa';
  if (!['empresa','unidade'].includes(level)) throw invalid();
  const unitId = level === 'unidade' ? req.auth.unit_id : null;
  if (level === 'unidade' && (!unitId || !req.auth.unit_ids.includes(unitId))) {
    throw createAppError('UNIT_REQUIRED', 'Selecione uma unidade autorizada.', 403);
  }
  return { level, unitId };
}

function action(fn, { query = [], management = true, status = 200 } = {}) {
  return async (req, res, next) => {
    try {
      if (req.auth.principal_type !== 'user' || !req.auth.empresa_id ||
          (management && !['admin','gestor'].includes(req.auth.role))) {
        throw createAppError('BUSINESS_ACCESS_DENIED', 'Acesso à gestão indisponível para este perfil.', 403);
      }
      allowFields(req.query, query);
      const data = await fn(req, req.app.locals.saasBusiness, req.auth.empresa_id);
      res.set('Cache-Control','no-store').status(status).json({ ok: true, data });
    } catch (err) { next(err); }
  };
}

const overview = action((req, runtime, empresa) => service.overview(runtime, empresa));
const dunning = action((req, runtime, empresa) => service.dunning(runtime, empresa), { management: false });
const recharge = action(async (req, runtime, empresa) => {
  allowFields(req.body, ['requestKey','method','channel','amount_cents']);
  const { requestKey, method, channel, amount_cents: value } = req.body;
  const amount = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof requestKey !== 'string' || !requestKey.trim() || requestKey.length > 128 ||
      !['pix','card'].includes(method) || !['sms','whatsapp'].includes(channel) ||
      typeof amount !== 'string' || !/^[1-9]\d{0,18}$/.test(amount) || BigInt(amount) > 9223372036854775807n) throw invalid();
  if (!runtime?.wallet?.createTopup) throw service.unavailable();
  let payment;
  try {
    payment = await runtime.wallet.createTopup({ empresa_id: empresa }, { requestKey, method, channel, amount_cents: amount });
  } catch (err) {
    if (err.message === 'Recarga divergente da chave original') throw createAppError('TOPUP_CONFLICT','A chave da recarga pertence a outro pedido.',409);
    throw err;
  }
  return { id: payment.id, status: payment.status, amount_cents: String(payment.amount_cents), payment_method: payment.payment_method };
}, { status: 201 });
const policy = action((req,runtime,empresa) => {
  const {level,unitId} = scope(req);
  return service.readPolicy(runtime,empresa,unitId,level);
}, { query: ['scope'] });
const savePolicy = action((req,runtime,empresa) => {
  const {level,unitId} = scope(req);
  allowFields(req.body, service.policyKeys);
  if (!Object.keys(req.body).length) throw invalid();
  for (const [k,v] of Object.entries(req.body)) {
    if (k === 'subscriber_penalty_mode') {
      if (!['freeze_peak_15d','consume_credit','none'].includes(v)) throw invalid();
    } else if (!Number.isInteger(v) || v < range[k][0] || v > range[k][1]) throw invalid();
  }
  return service.writePolicy(runtime,empresa,unitId,level,req.body);
}, { query: ['scope'] });
const undo = action(async (req,runtime,empresa) => {
  allowFields(req.body || {}, []);
  const audit = await undoMergeClients(new SupabaseRepository(empresa), req.auth, validateUUID(req.params.auditId, 'auditId'));
  return { id: audit.id, unidade_id: audit.unidade_id, undone_at: audit.undone_at };
});

async function identitySummary(repo, auth, client) {
  const family = client.shared_phone_family === true;
  const summary = { shared_phone_family: family, possible_duplicate: false, merge: null };
  if (!['admin','gestor'].includes(auth.role) || auth.principal_type !== 'user') return summary;
  if (!family && client.name_phonetic_key && client.whatsapp) {
    const others = await repo.list('clientes', { empresa_id: auth.empresa_id, name_phonetic_key: client.name_phonetic_key, ativo: true },
      { campos: 'id,empresa_id,nome,whatsapp,ativo,shared_phone_family,merged_into_client_id' });
    const numero = chaveNumero(normalizarWhatsapp(client.whatsapp));
    const candidates = others.filter(c => c.id !== client.id && !c.shared_phone_family);
    if (numero && candidates.length) {
      const match = resolvePublicBookingClient(candidates, auth.empresa_id, numero, client.nome);
      summary.possible_duplicate = match.existente || match.recusado;
    }
  }
  if (!auth.unit_ids?.length) return summary;
  const filters = {empresa_id:auth.empresa_id};
  if (auth.unit_id) filters.unidade_id = auth.unit_id;
  const options = { campos:'id,unidade_id,created_at,undone_at' };
  const audit = (await Promise.all(['source_client_id','target_client_id'].map(k =>
    repo.list('client_merge_audit',{ ...filters,[k]:client.id }, options)))).flat()
    .filter(row => auth.unit_ids.includes(row.unidade_id) && !row.undone_at)
    .sort((a,b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  if (audit) summary.merge = { audit_id:audit.id, unidade_id:audit.unidade_id, created_at:audit.created_at, undone_at:audit.undone_at };
  return summary;
}

module.exports = { overview, dunning, recharge, policy, savePolicy, undo, identitySummary };
