// Gate Onda 07A PR 4b — execução da D-131 sobre a migration 044.
// Ajuste compensatório (gestão, sem caixa), crédito avulso e quitação de fiado (recepção, com caixa),
// compensação cruzada, caixa da unidade por forma, idempotência, concorrência, RBAC e zero venda/comissão.
const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'fixture-local';

const { app } = require('../src/app');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { setAuthProvider } = require('../src/auth/provider');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { MemoryFlowStore } = require('../src/repositories/FlowStore');
const { configurarFluxoFinanceiro } = require('../src/services/configurarFluxoFinanceiro');
const clock = require('../src/config/clock');

const NOW = Date.parse('2026-07-15T15:00:00Z');
const HOJE = '2026-07-15';
const E1 = randomUUID();
const U1 = randomUUID();
const U2 = randomUUID();
const CLI = randomUUID();
const CLI_SEM_FIADO = randomUUID();
const CLI_CONC = randomUUID();
const PROF = randomUUID();
const users = { admin: randomUUID(), recepcao: randomUUID(), prof1: randomUUID() };

let server;
let base;
let flowStore;
let memDb;

const formas = [
  { empresa_id: E1, code: 'dinheiro', label: 'Dinheiro', ativo: true },
  { empresa_id: E1, code: 'pix', label: 'PIX', ativo: true }
];
const cliente = (id, extra = {}) => ({ id, empresa_id: E1, nome: 'Cliente ' + id.slice(0, 4), ativo: true,
  wallet_balance_cents: '0', debt_balance_cents: '0', credit_limit_cents: '100000', ...extra });

// O app manda a unidade em uso em x-unidade-id; o admin (todas as unidades) usa a U1, salvo unidade: null.
async function req(path, { actor, method = 'GET', body, unidade = actor === 'admin' ? U1 : undefined } = {}) {
  const r = await fetch(base + path, {
    method,
    headers: { ...(actor ? { authorization: `Bearer h.${actor}.s` } : {}), ...(body ? { 'content-type': 'application/json' } : {}),
      ...(unidade ? { 'x-unidade-id': unidade } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: r.status, json: await r.json() };
}
const ledger = () => flowStore.state.client_wallet_ledger || [];
const recebimentos = () => flowStore.state.caixa_recebimentos_carteira || [];
const cli = id => flowStore.state.clientes.find(c => c.id === id);

before(async () => {
  clock.definirRelogio(() => new Date(NOW));
  setAuthProvider({ async getUser(token) { const id = users[token.split('.')[1]]; assert.ok(id); return { id }; } });
  const mAdmin = randomUUID(); const mRec = randomUUID(); const mProf = randomUUID();
  setIdentityStore(createMemoryIdentityStore({
    app_users: Object.values(users).map(id => ({ id, ativo: true })),
    empresas: [{ id: E1, nome: 'Salao Gate' }],
    unidades: [{ id: U1, empresa_id: E1, nome: 'Matriz', ativo: true }, { id: U2, empresa_id: E1, nome: 'Filial', ativo: true }],
    empresa_memberships: [
      { id: mAdmin, empresa_id: E1, user_id: users.admin, role: 'admin', status: 'ativo' },
      { id: mRec, empresa_id: E1, user_id: users.recepcao, role: 'recepcao', status: 'ativo' },
      { id: mProf, empresa_id: E1, user_id: users.prof1, role: 'profissional', profissional_id: PROF, status: 'ativo' }
    ],
    membership_units: [{ membership_id: mAdmin, unit_id: U1 }, { membership_id: mRec, unit_id: U1 }, { membership_id: mProf, unit_id: U1 }]
  }));
  const clientes = [cliente(CLI, { debt_balance_cents: '600' }), cliente(CLI_SEM_FIADO), cliente(CLI_CONC, { debt_balance_cents: '600' })];
  memDb = {
    empresas: [{ id: E1, nome: 'Salao Gate' }],
    unidades: [{ id: U1, empresa_id: E1, ativo: true }, { id: U2, empresa_id: E1, ativo: true }],
    profissionais: [{ id: PROF, empresa_id: E1, nome: 'Ana', ativo: true }],
    clientes: structuredClone(clientes),
    formas_pagamento: structuredClone(formas)
  };
  installMemoryBackend(memDb);
  flowStore = new MemoryFlowStore({
    empresas: [{ id: E1 }],
    unidades: memDb.unidades,
    profissionais: memDb.profissionais,
    clientes,
    formas_pagamento: formas,
    client_wallet_ledger: [{
      id: randomUUID(), empresa_id: E1, unidade_id: U1, cliente_id: CLI, tx_type: 'checkout_fiado', bucket_type: 'debt_ledger',
      amount_cents: '-600', balance_after_cents: '-600', expires_at: null, reference_ledger_id: null, order_id: null, agendamento_id: null,
      idempotency_key: 'seed-fiado', created_at: '2026-07-01T00:00:00Z', lot_sequence: '1'
    }],
    // Recebimento noutra unidade, no mesmo dia: não pode entrar no caixa da U1.
    caixa_recebimentos_carteira: [{
      id: randomUUID(), empresa_id: E1, unidade_id: U2, cliente_id: CLI_SEM_FIADO, data: HOJE, operation_type: 'credit_deposit',
      forma_code: 'dinheiro', amount_cents: '99900', debt_settled_cents: '0', credit_added_cents: '99900',
      idempotency_key: 'carteira-receb/u2', created_by_user_id: users.admin, reason: 'Crédito na filial', created_at: '2026-07-15T12:00:00Z'
    }],
    comandos: [], comando_itens: [], professional_wallet_ledger: [], professional_wallet_accounts: []
  }, () => NOW);
  configurarFluxoFinanceiro(app, { store: flowStore, clock: () => NOW });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  if (server) await new Promise(r => server.close(r));
  delete app.locals.onda05;
  delete app.locals.saasBusiness;
  clock.definirRelogio(null);
  setIdentityStore(null);
  setAuthProvider(null);
});

test('quitação com compensação cruzada: abate o fiado primeiro, o excedente vira crédito livre, tudo ligado ao recebimento', async () => {
  const r = await req(`/api/contas/cliente/${CLI}/quitar-fiado`, { actor: 'recepcao', method: 'POST',
    body: { valorCentavos: 1000, formaCode: 'pix', motivo: 'Quitação do fiado de julho', idempotencyKey: 'q-1' } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.deepEqual(r.json.data.recebimento, { id: r.json.data.recebimento.id, data: HOJE, operacao: 'debt_settlement', formaCode: 'pix',
    valorCentavos: '1000', fiadoQuitadoCentavos: '600', creditoCentavos: '400' });
  const rec = recebimentos().find(x => x.idempotency_key === 'carteira-receb/q-1');
  assert.equal(rec.unidade_id, U1);
  assert.equal(rec.created_by_user_id, users.recepcao);
  const ligados = ledger().filter(l => l.cash_receipt_id === rec.id);
  assert.deepEqual(ligados.map(l => [l.tx_type, l.bucket_type, l.amount_cents, l.created_by_user_id === users.recepcao, l.reason]).sort(),
    [['debt_settled_manual', 'debt_ledger', '600', true, 'Quitação do fiado de julho'],
      ['manual_credit_deposit', 'free_credit_non_expiring', '400', true, 'Quitação do fiado de julho']]);
  assert.equal(cli(CLI).debt_balance_cents, '0');
  assert.equal(cli(CLI).wallet_balance_cents, '400');
  assert.equal(r.json.data.conta.debt_balance_cents, '0');
  assert.equal(r.json.data.conta.free_credit_cents, '400');
});

test('quitar sem fiado em aberto é recusado; crédito avulso só credita e entra no caixa', async () => {
  const sem = await req(`/api/contas/cliente/${CLI_SEM_FIADO}/quitar-fiado`, { actor: 'recepcao', method: 'POST',
    body: { valorCentavos: 500, formaCode: 'dinheiro', motivo: 'Tentativa sem fiado', idempotencyKey: 'q-sem' } });
  assert.equal(sem.status, 409);
  assert.equal(sem.json.error.code, 'NO_OPEN_DEBT');
  const c = await req(`/api/contas/cliente/${CLI_SEM_FIADO}/creditos`, { actor: 'recepcao', method: 'POST',
    body: { valorCentavos: 500, formaCode: 'dinheiro', motivo: 'Deixou crédito para a próxima', idempotencyKey: 'c-1' } });
  assert.equal(c.status, 201, JSON.stringify(c.json));
  assert.equal(c.json.data.recebimento.creditoCentavos, '500');
  assert.equal(c.json.data.recebimento.fiadoQuitadoCentavos, '0');
  assert.equal(cli(CLI_SEM_FIADO).wallet_balance_cents, '500');
});

test('caixa da unidade em uso soma os recebimentos por forma, fora das vendas, e não vê outra unidade', async () => {
  const r = await req(`/api/caixa/fechamento?data=${HOJE}`, { actor: 'admin' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const d = r.json.data;
  assert.equal(d.recebimentosCarteira.totalCentavos, 1500);
  assert.equal(d.recebimentosCarteira.quitacaoFiadoCentavos, 600);
  assert.equal(d.recebimentosCarteira.creditoAvulsoCentavos, 900);
  assert.deepEqual(d.recebimentosCarteira.porForma.map(f => [f.formaCode, f.valorCentavos]), [['pix', 1000], ['dinheiro', 500]]);
  assert.equal(d.recebimentosCarteira.dinheiroCentavos, 500);
  assert.equal(d.dinheiro.esperadoCentavos, 500, 'gaveta: só o dinheiro recebido (sem vendas no dia)');
  assert.equal(d.totalBrutoCentavos, 0, 'recebimento de carteira não é venda');
  assert.ok(!JSON.stringify(d.recebimentosCarteira).includes('99900'), 'recebimento da U2 fora do caixa da U1');
});

test('sem unidade em uso, o caixa da empresa soma os recebimentos de todas as unidades (como o resto do caixa)', async () => {
  const r = await req(`/api/caixa/fechamento?data=${HOJE}`, { actor: 'admin', unidade: null });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.data.recebimentosCarteira.totalCentavos, 1500 + 99900);
});

test('nada vira comanda, item, comissão ou cota-parte', async () => {
  assert.equal((memDb.comandos || []).length, 0);
  assert.equal((memDb.comando_itens || []).length, 0);
  assert.equal((flowStore.state.comandos || []).length, 0);
  assert.equal((flowStore.state.comando_itens || []).length, 0);
  assert.equal((flowStore.state.professional_wallet_ledger || []).length, 0);
});

test('idempotência: repetir devolve o mesmo resultado; outra intenção com a mesma chave é 409', async () => {
  const antes = recebimentos().length;
  const corpo = { valorCentavos: 500, formaCode: 'dinheiro', motivo: 'Deixou crédito para a próxima', idempotencyKey: 'c-1' };
  const rep = await req(`/api/contas/cliente/${CLI_SEM_FIADO}/creditos`, { actor: 'recepcao', method: 'POST', body: corpo });
  assert.equal(rep.status, 200);
  assert.equal(rep.json.data.idempotente, true);
  assert.equal(recebimentos().length, antes);
  assert.equal(cli(CLI_SEM_FIADO).wallet_balance_cents, '500', 'replay não credita de novo');
  const outro = await req(`/api/contas/cliente/${CLI_SEM_FIADO}/creditos`, { actor: 'recepcao', method: 'POST', body: { ...corpo, valorCentavos: 700 } });
  assert.equal(outro.status, 409);
});

test('concorrência: mesma chave em paralelo grava uma vez; chaves diferentes no mesmo fiado nunca o deixam negativo', async () => {
  const corpo = { valorCentavos: 200, formaCode: 'pix', motivo: 'Pagamento parcial do fiado', idempotencyKey: 'par-mesma' };
  const mesmas = await Promise.all(Array.from({ length: 5 }, () =>
    req(`/api/contas/cliente/${CLI_CONC}/quitar-fiado`, { actor: 'recepcao', method: 'POST', body: corpo })));
  assert.deepEqual(mesmas.map(r => r.status).sort(), [200, 200, 200, 200, 201]);
  assert.equal(recebimentos().filter(r => r.idempotency_key === 'carteira-receb/par-mesma').length, 1);
  assert.equal(cli(CLI_CONC).debt_balance_cents, '400');

  const distintas = await Promise.all([1, 2, 3].map(i =>
    req(`/api/contas/cliente/${CLI_CONC}/quitar-fiado`, { actor: 'recepcao', method: 'POST',
      body: { valorCentavos: 300, formaCode: 'pix', motivo: 'Pagamento do fiado ' + i, idempotencyKey: 'par-' + i } })));
  const ok = distintas.filter(r => r.status === 201).map(r => r.json.data.recebimento);
  assert.equal(ok.length, 2, JSON.stringify(distintas.map(r => r.status)));
  assert.equal(distintas.filter(r => r.status === 409 && r.json.error.code === 'NO_OPEN_DEBT').length, 1);
  assert.deepEqual(ok.map(x => x.fiadoQuitadoCentavos).sort(), ['100', '300']);
  assert.equal(ok.reduce((s, x) => s + Number(x.fiadoQuitadoCentavos), 0), 400, 'só o fiado que existia');
  assert.equal(cli(CLI_CONC).debt_balance_cents, '0');
  assert.equal(cli(CLI_CONC).wallet_balance_cents, '200', 'o excedente da segunda virou crédito');
});

test('ajuste compensatório: gestão credita e debita com autor e motivo; não movimenta o caixa', async () => {
  const caixaAntes = (await req(`/api/caixa/fechamento?data=${HOJE}`, { actor: 'admin' })).json.data.recebimentosCarteira.totalCentavos;
  const cred = await req(`/api/contas/cliente/${CLI_SEM_FIADO}/ajustes`, { actor: 'admin', method: 'POST',
    body: { valorCentavos: 300, bucket: 'cashback', validade: '2026-08-15T00:00:00Z', motivo: 'Cashback não lançado na visita', idempotencyKey: 'aj-1' } });
  assert.equal(cred.status, 201, JSON.stringify(cred.json));
  const linha = ledger().find(l => l.idempotency_key === 'manual-adjust/aj-1');
  assert.deepEqual([linha.tx_type, linha.bucket_type, linha.amount_cents, linha.created_by_user_id === users.admin, linha.reason, linha.cash_receipt_id ?? null],
    ['manual_adjust', 'cashback_expiring', '300', true, 'Cashback não lançado na visita', null]);
  assert.equal(cli(CLI_SEM_FIADO).wallet_balance_cents, '800');

  const deb = await req(`/api/contas/cliente/${CLI_SEM_FIADO}/ajustes`, { actor: 'admin', method: 'POST',
    body: { valorCentavos: -200, bucket: 'livre', motivo: 'Crédito lançado em dobro', idempotencyKey: 'aj-2' } });
  assert.equal(deb.status, 201, JSON.stringify(deb.json));
  const debitos = ledger().filter(l => String(l.idempotency_key).includes('manual-adjust/aj-2'));
  assert.ok(debitos.length >= 1 && debitos.every(l => l.tx_type === 'manual_adjust' && l.bucket_type === 'free_credit_non_expiring' &&
    l.created_by_user_id === users.admin && l.reason === 'Crédito lançado em dobro' && l.reference_ledger_id));
  assert.equal(debitos.reduce((s, l) => s + Number(l.amount_cents), 0), -200);
  assert.equal(cli(CLI_SEM_FIADO).wallet_balance_cents, '600');

  const rep = await req(`/api/contas/cliente/${CLI_SEM_FIADO}/ajustes`, { actor: 'admin', method: 'POST',
    body: { valorCentavos: -200, bucket: 'livre', motivo: 'Crédito lançado em dobro', idempotencyKey: 'aj-2' } });
  assert.equal(rep.status, 200);
  assert.equal(cli(CLI_SEM_FIADO).wallet_balance_cents, '600', 'replay não debita de novo');
  const caixaDepois = (await req(`/api/caixa/fechamento?data=${HOJE}`, { actor: 'admin' })).json.data.recebimentosCarteira.totalCentavos;
  assert.equal(caixaDepois, caixaAntes, 'ajuste não entra no caixa');
});

test('ajuste: débito maior que o saldo, motivo curto, zero e cashback sem validade futura são recusados', async () => {
  const url = `/api/contas/cliente/${CLI_SEM_FIADO}/ajustes`;
  const muito = await req(url, { actor: 'admin', method: 'POST', body: { valorCentavos: -100000, bucket: 'livre', motivo: 'Débito grande demais', idempotencyKey: 'aj-x1' } });
  assert.ok([409, 422].includes(muito.status), JSON.stringify(muito.json));
  assert.ok(Number(cli(CLI_SEM_FIADO).wallet_balance_cents) >= 0);
  assert.equal((await req(url, { actor: 'admin', method: 'POST', body: { valorCentavos: 100, bucket: 'livre', motivo: 'ok', idempotencyKey: 'aj-x2' } })).status, 422);
  assert.equal((await req(url, { actor: 'admin', method: 'POST', body: { valorCentavos: 0, bucket: 'livre', motivo: 'Valor zero aqui', idempotencyKey: 'aj-x3' } })).status, 422);
  assert.equal((await req(url, { actor: 'admin', method: 'POST', body: { valorCentavos: 100, bucket: 'cashback', validade: '2026-07-01T00:00:00Z', motivo: 'Validade passada', idempotencyKey: 'aj-x4' } })).status, 422);
  assert.equal((await req(url, { actor: 'admin', method: 'POST', body: { valorCentavos: 100, bucket: 'livre', motivo: 'Campo proibido', idempotencyKey: 'aj-x5', empresa_id: E1 } })).status, 422);
});

test('RBAC: recepção não ajusta; profissional recebe 403 em todas as escritas; forma fora do cadastro é 422', async () => {
  const aj = { valorCentavos: 100, bucket: 'livre', motivo: 'Tentativa sem permissão', idempotencyKey: 'rb-1' };
  const rc = { valorCentavos: 100, formaCode: 'pix', motivo: 'Tentativa sem permissão', idempotencyKey: 'rb-2' };
  assert.equal((await req(`/api/contas/cliente/${CLI_SEM_FIADO}/ajustes`, { actor: 'recepcao', method: 'POST', body: aj })).status, 403);
  for (const rota of ['ajustes', 'creditos', 'quitar-fiado']) {
    const r = await req(`/api/contas/cliente/${CLI}/${rota}`, { actor: 'prof1', method: 'POST', body: rota === 'ajustes' ? aj : rc });
    assert.equal(r.status, 403, rota);
  }
  const forma = await req(`/api/contas/cliente/${CLI_SEM_FIADO}/creditos`, { actor: 'recepcao', method: 'POST', body: { ...rc, formaCode: 'boleto', idempotencyKey: 'rb-3' } });
  assert.equal(forma.status, 422);
  assert.equal(forma.json.error.code, 'PAYMENT_METHOD_INVALID');
});
