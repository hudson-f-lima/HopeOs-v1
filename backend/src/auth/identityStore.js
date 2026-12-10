// Acesso às tabelas de identidade da migration 007. Toda leitura é fresca
// (sem cache): suspender membership/unidade/role vale na próxima requisição.
// Injetável (setIdentityStore) para testes e para o dev-memory-api.
const { randomUUID } = require('crypto');
const { getSupabase } = require('../db/supabaseClient');
const { createAppError } = require('../errors');

function permissoesMudaram() {
  return createAppError('PERMISSIONS_CHANGED', 'As permissões desta pessoa mudaram enquanto você editava. Abra de novo e confira.', 409);
}

async function q(promise) {
  const { data, error } = await promise;
  if (error) throw error;
  return data;
}

function sameIdentityEmail(email, other) {
  return typeof email === 'string' && typeof other === 'string' && email.toLowerCase() === other.toLowerCase();
}

function assertIdentityEmail(user, email) {
  if (!sameIdentityEmail(user?.email, email)) {
    throw createAppError('IDENTITY_EMAIL_MISMATCH', 'Não foi possível confirmar o destinatário pelo e-mail informado.', 503);
  }
}

function resolveUniqueAppUser(rows, email) {
  if (rows.length > 1) {
    throw createAppError('AMBIGUOUS_IDENTITY', 'Há mais de uma conta com este e-mail. Consulte o suporte.', 409);
  }
  const [user] = rows;
  if (user) assertIdentityEmail(user, email);
  return user || null;
}

const supabaseStore = {
  async getAppUser(id) {
    return (await q(getSupabase().from('app_users').select('*').eq('id', id).limit(1)))[0] || null;
  },
  async findAppUserByEmail(email) {
    // imatch (~*) preserva %, _ e * do endereço. As âncoras e o escape
    // mantêm a comparação literal sem depender da caixa armazenada.
    const literal = email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rows = await q(getSupabase().from('app_users').select('*').filter('email', 'imatch', `^${literal}$`).limit(2));
    return resolveUniqueAppUser(rows, email);
  },
  async listMembershipsByUser(userId) {
    return q(getSupabase().from('empresa_memberships').select('*').eq('user_id', userId));
  },
  async listMembershipsByEmpresa(empresaId) {
    return q(getSupabase().from('empresa_memberships').select('*').eq('empresa_id', empresaId));
  },
  async listMembershipDetailsByEmpresa(empresaId) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      // Dois FKs apontam a app_users: selecione o titular, nunca created_by.
      const rows = await q(getSupabase().from('empresa_memberships')
        .select('id,empresa_id,user_id,role,status,profissional_id,created_by,created_at,updated_at,user:app_users!empresa_memberships_user_id_fkey(id,email,nome,ativo),membership_units(unit_id)')
        .eq('empresa_id', empresaId).order('id').range(from, from + 999));
      out.push(...rows.map(({ membership_units, ...m }) => ({ ...m, unit_ids: (membership_units || []).map(u => u.unit_id) })));
      if (rows.length < 1000) return out;
    }
  },
  async getMembership(id) {
    return (await q(getSupabase().from('empresa_memberships').select('*').eq('id', id).limit(1)))[0] || null;
  },
  async insertMembership(row) {
    return (await q(getSupabase().from('empresa_memberships').insert({ id: randomUUID(), ...row }).select('*')))[0];
  },
  async updateMembership(id, patch, expected) {
    let query = getSupabase().from('empresa_memberships').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id);
    if (expected) query = query.eq('role', expected.role).eq('status', expected.status);
    return (await q(query.select('*')))[0] || null;
  },
  async listMembershipUnits(membershipId) {
    return q(getSupabase().from('membership_units').select('*').eq('membership_id', membershipId));
  },
  async replaceMembershipUnits(membershipId, unitIds) {
    await q(getSupabase().from('membership_units').delete().eq('membership_id', membershipId));
    if (unitIds.length) await q(getSupabase().from('membership_units').insert(unitIds.map(unit_id => ({ membership_id: membershipId, unit_id }))));
  },
  async listarEmpresasComUnidades(empresaIds) {
    if (!empresaIds.length) return [];
    return q(getSupabase().from('empresas').select('id,nome,unidades(id,nome,ativo)').in('id', empresaIds));
  },
  async listUnidades(empresaId) {
    return q(getSupabase().from('unidades').select('*').eq('empresa_id', empresaId));
  },
  async insertUnidade(row) {
    return (await q(getSupabase().from('unidades').insert({ id: randomUUID(), ...row }).select('*')))[0];
  },
  async updateUnidade(id, empresaId, patch) {
    return (await q(getSupabase().from('unidades').update(patch).eq('id', id).eq('empresa_id', empresaId).select('*')))[0] || null;
  },
  async getCredential(id) {
    return (await q(getSupabase().from('integration_credentials').select('*').eq('id', id).limit(1)))[0] || null;
  },
  async listCredentials(integrationId) {
    return q(getSupabase().from('integration_credentials').select('id, integration_id, expires_at, revoked_at, created_at').eq('integration_id', integrationId));
  },
  async insertCredential(row) {
    return (await q(getSupabase().from('integration_credentials').insert(row).select('id, integration_id, expires_at, revoked_at, created_at')))[0];
  },
  async updateCredential(id, patch) {
    return (await q(getSupabase().from('integration_credentials').update(patch).eq('id', id).select('id, integration_id, expires_at, revoked_at, created_at')))[0] || null;
  },
  async getIntegration(id) {
    return (await q(getSupabase().from('integrations').select('*').eq('id', id).limit(1)))[0] || null;
  },
  async listIntegrations(empresaId) {
    return q(getSupabase().from('integrations').select('*').eq('empresa_id', empresaId));
  },
  async insertIntegration(row) {
    return (await q(getSupabase().from('integrations').insert({ id: randomUUID(), ...row }).select('*')))[0];
  },
  async updateIntegration(id, empresaId, patch) {
    return (await q(getSupabase().from('integrations').update(patch).eq('id', id).eq('empresa_id', empresaId).select('*')))[0] || null;
  },
  async listScopes(integrationId) {
    return (await q(getSupabase().from('integration_scopes').select('scope').eq('integration_id', integrationId))).map(r => r.scope);
  },
  async replaceScopes(integrationId, scopes) {
    await q(getSupabase().from('integration_scopes').delete().eq('integration_id', integrationId));
    if (scopes.length) await q(getSupabase().from('integration_scopes').insert(scopes.map(scope => ({ integration_id: integrationId, scope }))));
  },
  async insertAudit(row) {
    await q(getSupabase().from('integration_audit_events').insert(row));
  },
  async listAudit(integrationId, limit = 100) {
    return q(getSupabase().from('integration_audit_events').select('*').eq('integration_id', integrationId).order('created_at', { ascending: false }).limit(limit));
  },
  // D-032 (migration 012): grava a lista e a trilha numa transação só (RPC).
  // esperado: a lista que o backend leu e sobre a qual decidiu a autoridade. Se mudou no
  // meio do caminho (outra pessoa salvou antes), a RPC recusa e nada é gravado.
  async definirPermissoes({ empresaId, membershipId, actorId, permissoes, esperado, roleEsperado }) {
    const { data, error } = await getSupabase().rpc('membership_permissoes_definir', { p_empresa_id: empresaId, p_membership_id: membershipId, p_actor_id: actorId, p_permissoes: permissoes, p_esperado: esperado, p_role_esperado: roleEsperado });
    if (error && error.code === '40001') throw permissoesMudaram();
    if (error) throw error;
    return data;
  },
  async listPermissaoEventos(empresaId, membershipId, limit = 50) {
    return q(getSupabase().from('membership_permissao_eventos').select('*').eq('empresa_id', empresaId).eq('membership_id', membershipId).order('created_at', { ascending: false }).limit(limit));
  }
};

// Implementação em memória com a mesma interface (testes e dev).
function createMemoryIdentityStore(seed = {}) {
  const db = {
    empresas: [], app_users: [], empresa_memberships: [], membership_units: [], unidades: [],
    integrations: [], integration_credentials: [], integration_scopes: [], integration_audit_events: [],
    ...seed
  };
  const pub = c => { const { secret_hash, ...rest } = c; return rest; };
  const now = () => new Date().toISOString();
  return {
    db,
    async getAppUser(id) { return db.app_users.find(u => u.id === id) || null; },
    async findAppUserByEmail(email) {
      return resolveUniqueAppUser(db.app_users.filter(u => sameIdentityEmail(u.email, email)).slice(0, 2), email);
    },
    async listMembershipsByUser(userId) { return db.empresa_memberships.filter(m => m.user_id === userId); },
    async listMembershipsByEmpresa(empresaId) { return db.empresa_memberships.filter(m => m.empresa_id === empresaId); },
    async listMembershipDetailsByEmpresa(empresaId) {
      return db.empresa_memberships.filter(m => m.empresa_id === empresaId).map(m => {
        const u = db.app_users.find(u => u.id === m.user_id);
        return { ...m, user: u ? { id: u.id, email: u.email, nome: u.nome, ativo: u.ativo } : null,
          unit_ids: db.membership_units.filter(u => u.membership_id === m.id).map(u => u.unit_id) };
      });
    },
    async getMembership(id) { return db.empresa_memberships.find(m => m.id === id) || null; },
    async insertMembership(row) {
      if (db.empresa_memberships.some(m => m.empresa_id === row.empresa_id && m.user_id === row.user_id)) {
        const err = new Error('duplicate key'); err.code = '23505'; throw err;
      }
      const m = { id: randomUUID(), status: 'ativo', profissional_id: null, created_at: now(), ...row };
      db.empresa_memberships.push(m); return m;
    },
    async updateMembership(id, patch, expected) {
      const m = db.empresa_memberships.find(x => x.id === id);
      if (!m || (expected && (m.role !== expected.role || m.status !== expected.status))) return null;
      return Object.assign(m, patch);
    },
    async listMembershipUnits(membershipId) { return db.membership_units.filter(x => x.membership_id === membershipId); },
    async replaceMembershipUnits(membershipId, unitIds) {
      db.membership_units = db.membership_units.filter(x => x.membership_id !== membershipId).concat(unitIds.map(unit_id => ({ membership_id: membershipId, unit_id })));
    },
    async listarEmpresasComUnidades(empresaIds) {
      return empresaIds.map(id => ({
        id, nome: db.empresas.find(e => e.id === id)?.nome,
        unidades: db.unidades.filter(u => u.empresa_id === id)
      }));
    },
    async listUnidades(empresaId) { return db.unidades.filter(u => u.empresa_id === empresaId); },
    async insertUnidade(row) { const u = { id: randomUUID(), ativo: true, ...row }; db.unidades.push(u); return u; },
    async updateUnidade(id, empresaId, patch) { const u = db.unidades.find(x => x.id === id && x.empresa_id === empresaId); if (u) Object.assign(u, patch); return u || null; },
    async getCredential(id) { return db.integration_credentials.find(c => c.id === id) || null; },
    async listCredentials(integrationId) { return db.integration_credentials.filter(c => c.integration_id === integrationId).map(pub); },
    async insertCredential(row) { const c = { revoked_at: null, expires_at: null, created_at: now(), ...row }; db.integration_credentials.push(c); return pub(c); },
    async updateCredential(id, patch) { const c = db.integration_credentials.find(x => x.id === id); if (c) Object.assign(c, patch); return c ? pub(c) : null; },
    async getIntegration(id) { return db.integrations.find(i => i.id === id) || null; },
    async listIntegrations(empresaId) { return db.integrations.filter(i => i.empresa_id === empresaId); },
    async insertIntegration(row) { const i = { id: randomUUID(), status: 'ativo', created_at: now(), ...row }; db.integrations.push(i); return i; },
    async updateIntegration(id, empresaId, patch) { const i = db.integrations.find(x => x.id === id && x.empresa_id === empresaId); if (i) Object.assign(i, patch); return i || null; },
    async listScopes(integrationId) { return db.integration_scopes.filter(s => s.integration_id === integrationId).map(s => s.scope); },
    async replaceScopes(integrationId, scopes) {
      db.integration_scopes = db.integration_scopes.filter(s => s.integration_id !== integrationId).concat(scopes.map(scope => ({ integration_id: integrationId, scope })));
    },
    async insertAudit(row) { db.integration_audit_events.push({ id: randomUUID(), created_at: now(), ...row }); },
    async listAudit(integrationId) { return db.integration_audit_events.filter(e => e.integration_id === integrationId).reverse(); },
    // Espelho da RPC membership_permissoes_definir (migration 012): mesmas recusas.
    async definirPermissoes({ empresaId, membershipId, actorId, permissoes, esperado, roleEsperado }) {
      if (!actorId || !db.empresa_memberships.some(m => m.empresa_id === empresaId && m.user_id === actorId && m.status === 'ativo')) throw new Error('permissões: ator sem vínculo ativo na empresa');
      const m = db.empresa_memberships.find(x => x.id === membershipId && x.empresa_id === empresaId);
      if (!m) throw new Error('permissões: vínculo não encontrado na empresa');
      const novas = [...new Set(permissoes || [])].sort();
      if (novas.length > 64 || novas.some(c => !/^[a-z_]+:[a-z_]+$/.test(c))) throw new Error('permissões: código inválido');
      const antes = Array.isArray(m.permissoes_extras) ? m.permissoes_extras : [];
      const ordenada = l => [...new Set(l)].sort().join(',');
      if (!Array.isArray(esperado) || ordenada(esperado) !== ordenada(antes) || !roleEsperado || m.role !== roleEsperado) throw permissoesMudaram();
      const concedidas = novas.filter(c => !antes.includes(c));
      if (m.status !== 'ativo' && concedidas.length) throw new Error('permissões: vínculo inativo não recebe permissões');
      const revogadas = antes.filter(c => !novas.includes(c)).sort();
      m.permissoes_extras = novas;
      db.membership_permissao_eventos = db.membership_permissao_eventos || [];
      const quando = now();
      for (const [acao, lista] of [['conceder', concedidas], ['revogar', revogadas]]) {
        for (const permissao of lista) db.membership_permissao_eventos.push({ id: randomUUID(), empresa_id: empresaId, membership_id: m.id, alvo_user_id: m.user_id, actor_id: actorId, acao, permissao, created_at: quando });
      }
      return { permissoes: novas, concedidas, revogadas };
    },
    async listPermissaoEventos(empresaId, membershipId) {
      return (db.membership_permissao_eventos || []).filter(e => e.empresa_id === empresaId && e.membership_id === membershipId).slice().reverse();
    }
  };
}

let current = supabaseStore;
function getIdentityStore() { return current; }
function setIdentityStore(store) { current = store || supabaseStore; }

module.exports = { getIdentityStore, setIdentityStore, createMemoryIdentityStore, supabaseStore, assertIdentityEmail };
