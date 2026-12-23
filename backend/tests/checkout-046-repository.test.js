const test = require('node:test');
const assert = require('node:assert/strict');
const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');

test('046 consulta a relação por tenant e agenda exatos', async () => {
  const repo = Object.create(SupabaseRepository.prototype);
  repo.empresaId = 'tenant';
  const calls = [];
  const query = {
    select() { return this; },
    eq(field, value) { calls.push([field, value]); return this; },
    limit() { return Promise.resolve({ data: [{}] }); }
  };
  repo.supabase = { from(table) { calls.push(table); return query; } };
  assert.equal(await repo.temComandaDoAgendamento('agenda'), true);
  assert.deepEqual(calls, ['checkout_agendamentos_046', ['empresa_id', 'tenant'], ['agendamento_id', 'agenda']]);
});

for (const method of ['saveCheckoutClose', 'saveCheckoutCloseAssinatura']) {
  for (const transport of ['pg', 'rpc']) {
    test(`046 traduz erros em ${method} via ${transport}`, async () => {
      const repo = Object.create(SupabaseRepository.prototype);
      for (const [code, status] of Object.entries({
        AGENDAMENTO_COMANDA_JA_FECHADA: 409, AGENDAMENTO_ESCOPO_INVALIDO: 409,
        AGENDAMENTO_LISTA_INVALIDA: 422, ASSINATURA_REGRA_ALTERADA: 409, ASSINATURA_REQUER_READ_COMMITTED: 500
      })) {
        const error = { message: code, code: status === 500 ? '0A000' : 'P0001', detail: 'nao-publicar' };
        repo.supabase = { rpc: async () => ({ error }) };
        const transactionClient = transport === 'pg' ? { query: async () => { throw error; } } : null;
        await assert.rejects(repo[method]({ payload: {}, resolved: {}, transactionClient }), e =>
          e.code === code && e.statusCode === status && !e.details && !e.message.includes('nao-publicar'));
      }
    });
  }
}

test('046 busca em lote usa só as comandas da relação exata', async () => {
  const repo = Object.create(SupabaseRepository.prototype);
  repo.empresaId = 'tenant';
  const selections = [];
  repo.supabase = { from(table) {
    const filters = {};
    selections.push({ table, filters });
    return {
      select() { return this; }, order() { return this; },
      eq(key, value) { filters[key] = value; return this; },
      in(key, value) { filters[key] = value; return this; },
      range() { return { data: table === 'checkout_agendamentos_046' ? [{ comando_id: 'linked' }] : [{ id: 'linked' }] }; }
    };
  } };
  const rows = await repo.list('comandos', { empresa_id: 'tenant' }, {
    vinculosAgenda: [{ agendaId: 'agenda', comandaId: 'guessed' }]
  });
  assert.deepEqual(rows, [{ id: 'linked' }]);
  assert.deepEqual(selections, [
    { table: 'checkout_agendamentos_046', filters: { empresa_id: 'tenant', agendamento_id: ['agenda'] } },
    { table: 'comandos', filters: { empresa_id: 'tenant', id: ['linked'] } }
  ]);
});
