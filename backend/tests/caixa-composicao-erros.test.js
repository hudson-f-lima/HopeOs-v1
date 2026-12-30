const { test } = require('node:test');
const assert = require('node:assert/strict');
process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = 'test-only';
const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');

test('Cancelamento de tentativa traduz conflitos de composição sem revelar o desfecho nem detalhes', async () => {
  const resultados = [];
  for (const message of ['INTENCAO_DIVERGENTE', 'INTENCAO_PERIODO', 'INTENCAO_CANCELADA']) {
    const pedido = { actorId: 'fixture', chave: 'test-only', data: '2026-12-20', contado: 20000, fundo: 0, observacao: null };
    const repo = { empresaId: 'fixture-empresa', supabase: { rpc: async () => ({ error: { code: 'P0001', message, details: 'privado' } }) } };
    await assert.rejects(SupabaseRepository.prototype.cancelarFechamentoCaixa.call(repo, pedido), e => {
      assert.equal(e.statusCode, 409);
      assert.equal(e.code, 'CAIXA_TENTATIVA_DIVERGENTE');
      assert.equal(e.details ?? null, null);
      resultados.push(e.message);
      return true;
    });
  }
  assert.equal(new Set(resultados).size, 1);
});
