const { createAppError } = require('../errors');

const erros = {
  HS404: [404, 'MESCLA_NAO_ENCONTRADA', 'Cadastro, unidade ou auditoria indisponível.'],
  HS409: [409, 'MESCLA_CONFLITANTE', 'Os cadastros ou o prazo já não permitem a operação.'],
  '23505': [409, 'MESCLA_CONFLITANTE', 'O telefone já tem outro titular.'],
  '22023': [422, 'MESCLA_INVALIDA', 'Dados inválidos para mesclagem.'],
  PGRST202: [503, 'MESCLA_INDISPONIVEL', 'A mesclagem ainda não está disponível neste ambiente.'],
  '42883': [503, 'MESCLA_INDISPONIVEL', 'A mesclagem ainda não está disponível neste ambiente.']
};

async function executar(repo, auth, nome, parametros) {
  if (!auth || auth.principal_type !== 'user' || !auth.user_id || !auth.empresa_id ||
      auth.empresa_id !== repo.empresaId || !['admin', 'gestor'].includes(auth.role) ||
      !auth.unit_id || !auth.unit_ids?.includes(auth.unit_id)) {
    throw createAppError('MESCLA_SEM_ACESSO', 'Acesso à mesclagem negado.', 403);
  }
  const { data, error } = await repo.rpcMesclaClientes(nome, {
    ...parametros,
    p_empresa_id: auth.empresa_id,
    p_unidade_id: auth.unit_id
  });
  if (error) {
    const conhecido = erros[error.code];
    if (!conhecido) throw error;
    const [status, codigo, mensagem] = conhecido;
    throw createAppError(codigo, mensagem, status);
  }
  return data;
}

function mergeClients(repo, auth, { source_client_id, target_client_id, match_trigger, similarity_score = null }) {
  return executar(repo, auth, 'clientes_mesclar', {
    p_origem_id: source_client_id,
    p_destino_id: target_client_id,
    p_match_trigger: match_trigger,
    p_similarity_score: similarity_score
  });
}

function undoMergeClients(repo, auth, auditoriaId) {
  return executar(repo, auth, 'clientes_desfazer_mescla', { p_auditoria_id: auditoriaId });
}

module.exports = { mergeClients, undoMergeClients };
