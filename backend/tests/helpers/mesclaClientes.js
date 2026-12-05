const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { installMemoryBackend } = require('../../src/dev/memoryBackend');
const { SupabaseRepository } = require('../../src/repositories/SupabaseRepository');
const { mergeClients, undoMergeClients } = require('../../src/services/ClientMergeService');
const clock = require('../../src/config/clock');

function fixture() {
  const empresa = randomUUID(), outra = randomUUID();
  const unidade = randomUUID(), unidadeB = randomUUID();
  const origem = randomUUID(), destino = randomUUID(), terceiro = randomUUID(), externo = randomUUID();
  const comando = randomUUID();
  const db = installMemoryBackend({
    unidades: [{ id: unidade, empresa_id: empresa }, { id: unidadeB, empresa_id: outra }],
    clientes: [origem, destino, terceiro, externo].map(id => ({
      id, empresa_id: id === externo ? outra : empresa, ativo: true, merged_into_client_id: null
    })),
    comandos: [{ id: comando, empresa_id: empresa, cliente_id: origem, status: 'fechado',
      total_recebido_centavos: 125050, total_comissao_centavos: 50020, receita_empresa_centavos: 75030,
      snapshot: { request: { raw: { clienteId: origem } } } }],
    comando_itens: [{ comando_id: comando, preco_unitario_centavos: 125050, comissao_centavos: 50020 }],
    comando_pagamentos: [{ comando_id: comando, valor_centavos: 125050 }],
    agendamentos: [{ id: randomUUID(), empresa_id: empresa, cliente_id: origem, status: 'fechado' }]
  });
  const auth = { principal_type: 'user', role: 'admin', user_id: randomUUID(), empresa_id: empresa, unit_ids: [unidade], unit_id: unidade };
  const repo = new SupabaseRepository(empresa);
  const params = { source_client_id: origem, target_client_id: destino, match_trigger: 'manual', similarity_score: 0.74 };
  return { db, repo, auth, params, origem, destino, terceiro, externo, outra, unidadeB };
}

function historico(db) {
  return [db.comandos, db.comando_itens, db.comando_pagamentos, db.agendamentos];
}

module.exports = function registrarProvasDeMescla(registrar) {
  const test = (nome, prova) => registrar(nome, async () => {
    try { await prova(); } finally { clock.definirRelogio(null); }
  });

  test('D-013: merge e undo antes de 24h preservam IDs, preço cheio, comissão, pagamento e snapshot originais', async () => {
    const { db, repo, auth, params, origem, destino } = fixture();
    const antes = structuredClone(historico(db));
    clock.definirRelogio(() => new Date('2026-12-01T00:00:00.000Z'));
    const a = await mergeClients(repo, auth, params);
    assert.equal(db.clientes[0].merged_into_client_id, destino);
    assert.equal(db.client_merge_audit.length, 1);
    assert.deepEqual(a, {
      id: a.id, empresa_id: auth.empresa_id, unidade_id: auth.unit_id,
      source_client_id: origem, target_client_id: destino, match_trigger: 'manual', similarity_score: 0.74,
      snapshot_before_json: { merged_into_client_id: null }, undone_at: null, created_at: '2026-12-01T00:00:00.000Z'
    });
    assert.deepEqual(historico(db), antes);
    clock.definirRelogio(() => new Date('2026-12-01T23:59:59.999Z'));
    await undoMergeClients(repo, auth, a.id);
    assert.equal(db.clientes[0].merged_into_client_id, null);
    assert.equal(db.client_merge_audit[0].undone_at, '2026-12-01T23:59:59.999Z');
    assert.deepEqual(historico(db), antes);
    await assert.rejects(undoMergeClients(repo, auth, a.id), { statusCode: 409 });
  });

  test('24h exatas encerram o prazo; nova mesclagem não forma ciclos ou cadeias', async () => {
    const { db, repo, auth, params, destino, terceiro } = fixture();
    clock.definirRelogio(() => new Date('2026-12-01T00:00:00Z'));
    const a = await mergeClients(repo, auth, params);
    await assert.rejects(mergeClients(repo, auth, { ...params, source_client_id: destino, target_client_id: terceiro }), { statusCode: 409 });
    clock.definirRelogio(() => new Date('2026-12-02T00:00:00Z'));
    await assert.rejects(undoMergeClients(repo, auth, a.id), { statusCode: 409 });
    assert.equal(db.clientes[0].merged_into_client_id, destino);
    assert.equal(db.client_merge_audit.length, 1);
    assert.equal(db.client_merge_audit[0].undone_at, null);
  });

  test('empresa e unidade do principal restringem origem, destino e auditoria; IDs no payload não concedem acesso', async () => {
    const { db, repo, auth, params, outra, externo, unidadeB } = fixture();
    const contextoB = { ...auth, empresa_id: outra, unit_id: unidadeB, unit_ids: [unidadeB] };
    for (const chave of ['source_client_id', 'target_client_id']) {
      await assert.rejects(mergeClients(repo, auth, { ...params, [chave]: externo, empresa_id: outra }), { statusCode: 404 });
    }
    await assert.rejects(mergeClients(repo, contextoB, params), { statusCode: 403 });
    await assert.rejects(mergeClients(repo, { ...auth, unit_id: unidadeB }, params), { statusCode: 403 });
    assert.equal(db.client_merge_audit.length, 0);
    assert.ok(db.clientes.every(c => c.merged_into_client_id === null));
    const a = await mergeClients(repo, auth, params);
    await assert.rejects(undoMergeClients(new SupabaseRepository(outra), contextoB, a.id), { statusCode: 404 });
    assert.equal(db.client_merge_audit[0].undone_at, null);
  });
};
