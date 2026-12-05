const { randomUUID } = require('crypto');
const clock = require('../config/clock');
const { chaveNumeroBr } = require('../engines/ReminderEngine');

function criarRpcMesclaClientes(db) {
  const auditorias = (db.client_merge_audit ??= []);
  const falha = code => ({ data: null, error: { code } });

  // Uma chamada síncrona até a publicação da resposta espelha a transação SQL:
  // concorrentes observam o ponteiro e o evento juntos.
  return function rpcMesclaClientes(nome, p) {
    const empresa = p.p_empresa_id;
    const unidade = p.p_unidade_id;
    if (!empresa || !unidade || (nome === 'clientes_desfazer_mescla' && !p.p_auditoria_id)) return falha('22023');
    if (!db.unidades?.some(u => u.empresa_id === empresa && u.id === unidade && u.ativo !== false)) return falha('HS404');
    const clientes = (db.clientes || []).filter(c => c.empresa_id === empresa);
    const agora = clock.agora();
    if (nome === 'clientes_mesclar') {
      if (!p.p_origem_id || !p.p_destino_id || p.p_origem_id === p.p_destino_id ||
          typeof p.p_match_trigger !== 'string' || !p.p_match_trigger.trim() ||
          (p.p_similarity_score != null && (!Number.isFinite(p.p_similarity_score) ||
           p.p_similarity_score < 0 || p.p_similarity_score > 1))) return falha('22023');
      const origem = clientes.find(c => c.id === p.p_origem_id);
      const destino = clientes.find(c => c.id === p.p_destino_id);
      if (!origem || !destino) return falha('HS404');
      if (origem.ativo === false || destino.ativo === false || origem.merged_into_client_id || destino.merged_into_client_id ||
          clientes.some(c => c.merged_into_client_id === origem.id)) return falha('HS409');
      const auditoria = {
        id: randomUUID(), empresa_id: empresa, unidade_id: unidade,
        source_client_id: origem.id, target_client_id: destino.id,
        match_trigger: p.p_match_trigger, similarity_score: p.p_similarity_score,
        snapshot_before_json: { merged_into_client_id: null }, undone_at: null, created_at: agora.toISOString()
      };
      origem.merged_into_client_id = destino.id;
      auditorias.push(auditoria);
      return { data: structuredClone(auditoria), error: null };
    }
    if (nome !== 'clientes_desfazer_mescla') return falha('42883');
    const auditoria = auditorias.find(a => a.id === p.p_auditoria_id && a.empresa_id === empresa && a.unidade_id === unidade);
    if (!auditoria) return falha('HS404');
    const origem = clientes.find(c => c.id === auditoria.source_client_id);
    if (auditoria.undone_at || agora.getTime() >= Date.parse(auditoria.created_at) + 86400000 ||
        origem?.merged_into_client_id !== auditoria.target_client_id) return falha('HS409');
    const numero = chaveNumeroBr(origem.whatsapp);
    if (numero && !origem.shared_phone_family && clientes.some(c => c.id !== origem.id &&
        !c.shared_phone_family && !c.merged_into_client_id && chaveNumeroBr(c.whatsapp) === numero)) return falha('23505');
    origem.merged_into_client_id = auditoria.snapshot_before_json.merged_into_client_id;
    auditoria.undone_at = agora.toISOString();
    return { data: structuredClone(auditoria), error: null };
  };
}

module.exports = { criarRpcMesclaClientes };
