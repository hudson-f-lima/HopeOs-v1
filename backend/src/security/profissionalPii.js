const { pode } = require('../auth/rbac');
const SENSIVEIS = ['email', 'cpf_cnpj', 'cpf', 'chave_pix', 'tipo_vinculo', 'data_nascimento', 'data_admissao', 'observacoes'];
const CAMPOS_EDICAO_FINANCEIRA = new Set([...SENSIVEIS, 'modelo_comissao']);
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
module.exports = { projetarProfissional, CAMPOS_EDICAO_FINANCEIRA };
