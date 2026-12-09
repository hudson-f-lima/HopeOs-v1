// Gate: GET /api/cliente/reservas/:id/carteira — lotes de cashback com validade (App Cliente, Onda 07A PR 3).
// - `lotes` lista só cashback com validade, ativo e com saldo, do vencimento mais próximo ao mais distante.
// - Só lotes nascidos em reservas vinculadas a este login, na unidade e no cliente do agendamento.
// - Nada de fiado/limite no payload; os totais continuam os mesmos (contrato aditivo).
// - Leitura pura: o repositório só recebe listVinculosCliente e list (nenhuma escrita, RPC ou trava).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { saldoDasReservas } = require('../src/services/ReservaClienteLeituras');

const E = 'emp-1';
const U = 'uni-1';
const CLI = 'cli-1';
const USER = 'user-1';
const AGORA = Date.parse('2026-07-15T12:00:00Z');
const RES_A = 'ag-a';
const RES_B = 'ag-b';
const RES_OUTRO_LOGIN = 'ag-x';

const base = { empresa_id: E, unidade_id: U, cliente_id: CLI, bucket_type: 'cashback_expiring', reference_ledger_id: null };
const LEDGER = [
  { ...base, id: 'l1', agendamento_id: RES_A, amount_cents: '1000', expires_at: '2026-09-01T00:00:00Z' },
  { ...base, id: 'l1-uso', agendamento_id: null, reference_ledger_id: 'l1', amount_cents: '-400', expires_at: '2026-09-01T00:00:00Z' },
  { ...base, id: 'l2', agendamento_id: RES_B, amount_cents: '700', expires_at: '2026-07-20T00:00:00Z' },
  { ...base, id: 'l3', agendamento_id: RES_A, amount_cents: '300', expires_at: '2026-08-01T00:00:00Z' },
  { ...base, id: 'l3-uso', agendamento_id: null, reference_ledger_id: 'l3', amount_cents: '-300', expires_at: '2026-08-01T00:00:00Z' },
  { ...base, id: 'l4-expirado', agendamento_id: RES_A, amount_cents: '900', expires_at: '2026-07-15T12:00:00Z' },
  { ...base, id: 'l5-outro-login', agendamento_id: RES_OUTRO_LOGIN, amount_cents: '800', expires_at: '2026-07-18T00:00:00Z' },
  { ...base, id: 'l6-livre', agendamento_id: RES_A, bucket_type: 'free_credit_non_expiring', amount_cents: '250', expires_at: null },
  { ...base, id: 'l7-fiado', agendamento_id: RES_A, bucket_type: 'debt_ledger', amount_cents: '5000', expires_at: null },
  { ...base, id: 'l8-outra-unidade', unidade_id: 'uni-2', agendamento_id: RES_A, amount_cents: '600', expires_at: '2026-07-19T00:00:00Z' },
  { ...base, id: 'l9-outro-cliente', cliente_id: 'cli-2', agendamento_id: RES_A, amount_cents: '600', expires_at: '2026-07-19T00:00:00Z' }
];

// Repositório espião: aplica os filtros de igualdade pedidos e falha em qualquer método que não seja leitura.
function repoEspiao() {
  const chamadas = [];
  const leitura = {
    empresaId: E,
    async listVinculosCliente(userId, empresaId) {
      chamadas.push(['listVinculosCliente', userId, empresaId]);
      return userId === USER && empresaId === E ? [
        { cliente_id: CLI, agendamento_id: RES_A }, { cliente_id: CLI, agendamento_id: RES_B }, { cliente_id: 'cli-2', agendamento_id: 'ag-z' }
      ] : [];
    },
    async list(tabela, filtros, opcoes) {
      chamadas.push(['list', tabela, filtros, opcoes]);
      return LEDGER.filter(l => Object.entries(filtros).every(([k, v]) => l[k] === v)).map(l => ({ ...l }));
    }
  };
  const repo = new Proxy(leitura, {
    get(alvo, prop) {
      if (prop in alvo || typeof prop === 'symbol' || prop === 'then') return alvo[prop];
      return () => { throw new Error('ESCRITA_OU_METODO_NAO_PERMITIDO: ' + String(prop)); };
    }
  });
  return { repo, chamadas };
}

test('lotes ativos de cashback, do vencimento mais próximo ao mais distante, com totais inalterados', async () => {
  const { repo } = repoEspiao();
  const r = await saldoDasReservas(repo, USER, { unidade_id: U, cliente_id: CLI }, AGORA);
  assert.deepEqual(r, {
    cashback_expiring: '1300',
    free_credit_non_expiring: '250',
    lotes: [
      { valor_centavos: '700', expira_em: '2026-07-20T00:00:00.000Z' },
      { valor_centavos: '600', expira_em: '2026-09-01T00:00:00.000Z' }
    ]
  });
});

test('fora da lista: expirado, zerado, de outro login, outra unidade, outro cliente, crédito livre e fiado', async () => {
  const { repo } = repoEspiao();
  const r = await saldoDasReservas(repo, USER, { unidade_id: U, cliente_id: CLI }, AGORA);
  const texto = JSON.stringify(r);
  for (const proibido of ['900', '800', 'uni-2', 'cli-2', '5000', 'debt', 'credit_limit', 'l1', 'l2']) {
    assert.ok(!texto.includes('"' + proibido) && !texto.includes(proibido + '"'), 'não vaza ' + proibido);
  }
  assert.deepEqual(Object.keys(r).sort(), ['cashback_expiring', 'free_credit_non_expiring', 'lotes']);
  for (const lote of r.lotes) assert.deepEqual(Object.keys(lote).sort(), ['expira_em', 'valor_centavos']);
});

test('leitura pura: só listVinculosCliente e list, com escopo de empresa, unidade e cliente', async () => {
  const { repo, chamadas } = repoEspiao();
  await saldoDasReservas(repo, USER, { unidade_id: U, cliente_id: CLI }, AGORA);
  assert.deepEqual(chamadas.map(c => c[0]), ['listVinculosCliente', 'list']);
  assert.equal(chamadas[1][1], 'client_wallet_ledger');
  assert.deepEqual(chamadas[1][2], { empresa_id: E, unidade_id: U, cliente_id: CLI });
  assert.doesNotMatch(JSON.stringify(chamadas[1][3]), /for update|insert|update|delete/i);
});

test('reserva sem unidade ou sem cliente: zeros e lista vazia, sem consultar o extrato', async () => {
  const { repo, chamadas } = repoEspiao();
  const r = await saldoDasReservas(repo, USER, { unidade_id: null, cliente_id: CLI }, AGORA);
  assert.deepEqual(r, { cashback_expiring: '0', free_credit_non_expiring: '0', lotes: [] });
  assert.equal(chamadas.length, 0);
});

test('login sem vínculo com a reserva não vê lote nenhum', async () => {
  const { repo } = repoEspiao();
  const r = await saldoDasReservas(repo, 'outro-user', { unidade_id: U, cliente_id: CLI }, AGORA);
  assert.deepEqual(r, { cashback_expiring: '0', free_credit_non_expiring: '0', lotes: [] });
});
