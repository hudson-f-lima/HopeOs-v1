const { pode } = require('../auth/rbac');
const { createAppError } = require('../errors');
const SENSIVEIS = ['email', 'cpf_cnpj', 'cpf', 'chave_pix', 'tipo_vinculo', 'data_nascimento', 'data_admissao', 'observacoes'];
const CAMPOS_EDICAO_FINANCEIRA = new Set([...SENSIVEIS, 'modelo_comissao', 'comissao_pct', 'cargo_id']);
function assertEscritaFinanceiraProfissional(req) {
  if (pode(req.auth, 'painel:financeiro')) return;
  const campos = Object.keys(req.body || {}).map(campo => campo.replace(/[A-Z]/g, letra => '_' + letra.toLowerCase()));
  if (campos.some(campo => CAMPOS_EDICAO_FINANCEIRA.has(campo))) {
    throw createAppError('PROFESSIONAL_SENSITIVE_FIELDS_FORBIDDEN', 'A edição desses campos exige acesso financeiro.', 403);
  }
}

function projetarProfissional(req, p) {
  const base = { ...p, tem_foto: Boolean(p.foto_path) };
  const auth = req.auth;
  const proprio = auth?.principal_type === 'user' && auth.profissional_id === p.id;
  const financeiro = pode(auth, 'painel:financeiro');
  if (financeiro) return base;
  for (const campo of SENSIVEIS) delete base[campo];
  for (const campo of ['cpf_cnpj', 'cpf']) {
    if (p[campo] != null) base[campo] = proprio ? p[campo] : '***.***.***-' + String(p[campo]).replace(/\D/g, '').slice(-2);
  }
  if (p.chave_pix != null) base.chave_pix = proprio ? p.chave_pix : '****' + String(p.chave_pix).slice(-4);
  return base;
}
module.exports = { projetarProfissional, assertEscritaFinanceiraProfissional };
