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
const { createMemoryIdentityStore, getIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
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
const PROF2 = randomUUID();
const CORTE = randomUUID();
const M_REC = randomUUID();
const M_PROF = randomUUID();
// Um cliente por caso do fechamento único: saldo, dívida e lotes não se misturam.
const cx = Object.fromEntries(['fiado', 'quita', 'credito', 'troco', 'semSaldo', 'disputa', 'replay', 'perm', 'antigo', 'gorjeta', 'parcial', 'volta', 'pago',
  'ambiguo', 'cashback', 'relatorio', 'entrada', 'vencido', 'teto', 'profReceb', 'varios', 'divergente', 'cbGasto', 'cbParte', 'cbVolta', 'cbOrdem', 'cbPartes', 'cbVence', 'cbAjuste', 'cbDevAjuste', 'cbDevVence', 'cbDevFica', 'cbDeNovo', 'cbTetoA', 'cbTetoB', 'limite', 'revogado', 'preco', 'sobra', 'corrida', 'recibo', 'identificacao324'].map(k => [k, randomUUID()]));
const SEM_LIMITE = randomUUID();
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
  return { status: r.status, json: await r.json(), headers: r.headers };
}
const ledger = () => flowStore.state.client_wallet_ledger || [];
const recebimentos = () => flowStore.state.caixa_recebimentos_carteira || [];
const cli = id => flowStore.state.clientes.find(c => c.id === id);

before(async () => {
  clock.definirRelogio(() => new Date(NOW));
  setAuthProvider({ async getUser(token) { const id = users[token.split('.')[1]]; assert.ok(id); return { id }; } });
  const mAdmin = randomUUID(); const mRec = M_REC; const mProf = M_PROF;
  setIdentityStore(createMemoryIdentityStore({
    app_users: Object.entries(users).map(([nome, id]) => ({ id, nome: 'Conta ' + nome, ativo: true })),
    empresas: [{ id: E1, nome: 'Salao Gate' }],
    unidades: [{ id: U1, empresa_id: E1, nome: 'Matriz', ativo: true }, { id: U2, empresa_id: E1, nome: 'Filial', ativo: true }],
    empresa_memberships: [
      { id: mAdmin, empresa_id: E1, user_id: users.admin, role: 'admin', status: 'ativo' },
      { id: mRec, empresa_id: E1, user_id: users.recepcao, role: 'recepcao', status: 'ativo' },
      { id: mProf, empresa_id: E1, user_id: users.prof1, role: 'profissional', profissional_id: PROF, status: 'ativo' }
    ],
    membership_units: [{ membership_id: mAdmin, unit_id: U1 }, { membership_id: mRec, unit_id: U1 }, { membership_id: mProf, unit_id: U1 }]
  }));
  const clientes = [cliente(CLI, { debt_balance_cents: '600' }), cliente(CLI_SEM_FIADO), cliente(CLI_CONC, { debt_balance_cents: '600' }),
    ...Object.values(cx).map(id => cliente(id, { credit_limit_cents: [cx.limite, cx.revogado].includes(id) ? '0' : '15000' })), cliente(SEM_LIMITE, { credit_limit_cents: '0' })];
  memDb = {
    empresas: [{ id: E1, nome: 'Salao Gate' }],
    unidades: [{ id: U1, empresa_id: E1, ativo: true }, { id: U2, empresa_id: E1, ativo: true }],
    profissionais: [{ id: PROF, empresa_id: E1, nome: 'Ana', ativo: true }, { id: PROF2, empresa_id: E1, nome: 'Bruno', ativo: true }],
    servicos: [{ id: CORTE, empresa_id: E1, nome: 'Corte', valor_centavos: 6000, duracao_min: 60, comissao_pct: 40, ativo: true }],
    profissional_servicos: [PROF, PROF2].map(profissional_id => ({ empresa_id: E1, profissional_id, servico_id: CORTE })),
    clientes: structuredClone(clientes),
    formas_pagamento: structuredClone(formas)
  };
  memDb = installMemoryBackend(memDb);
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

// ---------- Fechamento único: carteira, fiado e troco na mesma operação da comanda ----------
const CARTEIRA = 'comanda:carteira';
const corte = (n = 1, profissionalId = PROF) => Array.from({ length: n }, () => ({ tipo: 'servico', servicoId: CORTE, profissionalId }));
const dinheiro = v => (v ? [{ formaCode: 'dinheiro', valorCentavos: v }] : []);
const fechar = (actor, clienteId, { carteira, pago = 0, n = 1, key = randomUUID(), ...extra } = {}) => req('/api/checkout/close', { actor, method: 'POST',
  body: { idempotencyKey: key, clienteId, itens: corte(n), payments: dinheiro(pago), ...(carteira === undefined ? {} : { carteira }), ...extra } });
async function vender(clienteId, opcoes) {
  const r = await fechar('admin', clienteId, opcoes);
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json.data.saved.comandoId;
}
const depositar = async (clienteId, valorCentavos) => {
  const r = await req(`/api/contas/cliente/${clienteId}/creditos`, { actor: 'recepcao', method: 'POST',
    body: { valorCentavos, formaCode: 'dinheiro', motivo: 'Crédito de teste', idempotencyKey: randomUUID() } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
};
const quitar = async (clienteId, valorCentavos) => {
  const r = await req(`/api/contas/cliente/${clienteId}/quitar-fiado`, { actor: 'recepcao', method: 'POST',
    body: { valorCentavos, formaCode: 'dinheiro', motivo: 'Pagou o fiado', idempotencyKey: randomUUID() } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
};
const estornar = (comandoId, corpo = { tipo: 'total' }) => req(`/api/comandas/${comandoId}/estorno`, { actor: 'admin', method: 'POST',
  body: { motivoCodigo: 'erro_lancamento', motivo: 'Teste de estorno da comanda', idempotencyKey: randomUUID(), ...corpo } });
const caixaDoDia = async () => (await req(`/api/caixa/fechamento?data=${HOJE}`, { actor: 'admin' })).json.data;
const gaveta = async () => (await caixaDoDia()).dinheiro.esperadoCentavos;
const conta = async id => {
  const d = (await req(`/api/contas/cliente/${id}`, { actor: 'admin' })).json.data;
  return { credito: Number(d.total_available_cents), divida: Number(d.debt_balance_cents) };
};
const doCliente = id => ledger().filter(l => l.cliente_id === id);
const conceder = (membership, permissoes) => req(`/api/equipe/permissoes/${membership}`, { actor: 'admin', method: 'PUT', body: { permissoes } });

test('fiado inteiro: vendido sem recebido, nada na gaveta e dívida lançada junto com a comanda', async () => {
  const antes = await caixaDoDia();
  const id = await vender(cx.fiado, { carteira: { fiadoCentavos: 6000 } });
  const depois = await caixaDoDia();
  assert.equal(depois.dinheiro.esperadoCentavos, antes.dinheiro.esperadoCentavos, 'nada foi recebido');
  assert.equal(depois.totalBrutoCentavos, antes.totalBrutoCentavos, 'recebido não muda');
  assert.equal(depois.vendidoCentavos - antes.vendidoCentavos, 6000, 'a venda aparece como vendida');
  assert.equal(depois.carteira.fiadoCentavos - antes.carteira.fiadoCentavos, 6000);
  assert.ok(!depois.porForma.some(f => f.formaCode.startsWith('carteira_')), 'fiado não é forma recebida');
  assert.equal(depois.ledger.consistente, true);
  assert.deepEqual(await conta(cx.fiado), { credito: 0, divida: 6000 });
  const [linha] = doCliente(cx.fiado);
  assert.deepEqual([linha.tx_type, linha.order_id, linha.amount_cents, linha.created_by_user_id], ['checkout_fiado', id, '-6000', users.admin]);
});

test('fiado quitado em dinheiro entra na gaveta uma vez só', async () => {
  const antes = await gaveta();
  await vender(cx.quita, { carteira: { fiadoCentavos: 6000 } });
  await quitar(cx.quita, 6000);
  assert.equal(await gaveta() - antes, 6000);
  assert.equal((await conta(cx.quita)).divida, 0);
});

test('venda paga com crédito não entra de novo na gaveta e a comissão continua cheia', async () => {
  await depositar(cx.credito, 6000);
  const antes = await gaveta();
  const id = await vender(cx.credito, { carteira: { resgateCentavos: 6000 } });
  assert.equal(await gaveta(), antes);
  assert.deepEqual(await conta(cx.credito), { credito: 0, divida: 0 });
  assert.equal(memDb.comando_itens.find(i => i.comando_id === id).comissao_centavos, 2400);
});

test('troco guardado vira recebimento no caixa, com autor, na mesma operação', async () => {
  const antes = await gaveta();
  const id = await vender(cx.troco, { pago: 6000, carteira: { trocoCentavos: 4000, trocoFormaCode: 'dinheiro' } });
  assert.equal(await gaveta() - antes, 10000, 'o cliente entregou R$ 100');
  assert.deepEqual(await conta(cx.troco), { credito: 4000, divida: 0 });
  const rec = recebimentos().find(x => x.cliente_id === cx.troco);
  assert.deepEqual([rec.operation_type, rec.amount_cents, rec.created_by_user_id], ['credit_deposit', '4000', users.admin]);
  assert.equal(doCliente(cx.troco)[0].order_id, id);
});

test('parte em dinheiro, parte em crédito e parte em fiado fecham o total da comanda', async () => {
  await depositar(cx.entrada, 1000);
  const antes = await gaveta();
  await vender(cx.entrada, { pago: 3000, carteira: { resgateCentavos: 1000, fiadoCentavos: 2000 } });
  assert.equal(await gaveta() - antes, 3000);
  assert.deepEqual(await conta(cx.entrada), { credito: 0, divida: 2000 });
  const errado = await fechar('admin', cx.entrada, { pago: 3000, carteira: { fiadoCentavos: 2000 } });
  assert.equal(errado.json.error?.code, 'PAYMENT_TOTAL_MISMATCH', JSON.stringify(errado.json));
});

test('crédito ou limite insuficiente recusa a comanda inteira, sem nada gravado', async () => {
  await depositar(cx.semSaldo, 100);
  const antes = { comandas: memDb.comandos.length, caixa: await gaveta(), ledger: doCliente(cx.semSaldo).length };
  const semCredito = await fechar('admin', cx.semSaldo, { carteira: { resgateCentavos: 6000 } });
  assert.deepEqual([semCredito.status, semCredito.json.error?.code, semCredito.json.error?.details?.checkoutNotCommitted], [422, 'INSUFFICIENT_WALLET_BALANCE', true]);
  const semLimite = await fechar('admin', cx.semSaldo, { n: 3, carteira: { resgateCentavos: 100, fiadoCentavos: 17900 } });
  assert.deepEqual([semLimite.status, semLimite.json.error?.code, semLimite.json.error?.details?.checkoutNotCommitted], [422, 'CREDIT_LIMIT_EXCEEDED', true]);
  assert.deepEqual({ comandas: memDb.comandos.length, caixa: await gaveta(), ledger: doCliente(cx.semSaldo).length }, antes);
});

// D-153: fiado só depois que o crédito do cliente acaba.
test('com crédito sobrando, a prévia e o fechamento recusam o fiado e nada é gravado', async () => {
  await depositar(cx.sobra, 2000);
  const antes = { comandas: memDb.comandos.length, caixa: await gaveta(), ledger: doCliente(cx.sobra).length };
  for (const [pago, carteira, sobra] of [[4000, { fiadoCentavos: 2000 }, '2000'], [3000, { resgateCentavos: 1500, fiadoCentavos: 1500 }, '500']]) {
    const previa = await req('/api/checkout/preview', { actor: 'admin', method: 'POST', body: { clienteId: cx.sobra, itens: corte(), payments: dinheiro(pago), carteira } });
    const r = await fechar('admin', cx.sobra, { pago, carteira });
    assert.deepEqual([previa.status, previa.json.error?.code], [422, 'CREDITO_DISPONIVEL'], JSON.stringify(previa.json));
    assert.deepEqual([r.status, r.json.error?.code, r.json.error?.details], [422, 'CREDITO_DISPONIVEL', { disponivelCentavos: sobra, checkoutNotCommitted: true }]);
  }
  assert.deepEqual({ comandas: memDb.comandos.length, caixa: await gaveta(), ledger: doCliente(cx.sobra).length }, antes);
  // Usado o crédito inteiro, o resto pode ficar fiado; repetir o mesmo pedido não muda nada.
  const pedido = { key: randomUUID(), pago: 3000, carteira: { resgateCentavos: 2000, fiadoCentavos: 1000 } };
  for (let i = 0; i < 2; i += 1) assert.ok([200, 201].includes((await fechar('admin', cx.sobra, pedido)).status));
  assert.deepEqual(await conta(cx.sobra), { credito: 0, divida: 1000 });
});

test('crédito que entra depois da conferência também barra o fiado, sob a trava, e a comanda não existe', async () => {
  const { clientAccount } = app.locals.onda05;
  const original = clientAccount.getAccountSummary;
  await depositar(cx.corrida, 700);
  // A conferência ainda não vê o crédito que outra pessoa acabou de lançar.
  clientAccount.getAccountSummary = async (...a) => ({ ...(await original.apply(clientAccount, a)), total_available_cents: '0' });
  try {
    const comandas = (flowStore.state.comandos || []).length;
    const r = await fechar('admin', cx.corrida, { pago: 4000, carteira: { fiadoCentavos: 2000 } });
    assert.deepEqual([r.status, r.json.error?.code], [422, 'CREDITO_DISPONIVEL']);
    assert.equal((flowStore.state.comandos || []).length, comandas);
  } finally { clientAccount.getAccountSummary = original; }
  assert.deepEqual(await conta(cx.corrida), { credito: 700, divida: 0 });
});

test('o caixa mostra a taxa do crédito avulso no cartão; o troco não paga de novo a taxa fixa da venda', async () => {
  const { resumoRecebimentosCarteira } = require('../src/engines/CaixaEngine');
  const formasCx = [{ code: 'credito', label: 'Cartão', taxa_pct: 1.9, taxa_fixa_centavos: 0 }, { code: 'loja', label: 'Loja', taxa_pct: 3.35, taxa_fixa_centavos: 100 }, { code: 'dinheiro', label: 'Dinheiro', taxa_pct: 0 }];
  const receb = (forma_code, amount_cents, extra) => ({ data: HOJE, forma_code, amount_cents, debt_settled_cents: '0', credit_added_cents: amount_cents, ...extra });
  const r = resumoRecebimentosCarteira([receb('credito', '50000'), receb('loja', '10000'), receb('loja', '1000', { troco: true }), receb('dinheiro', '700')], HOJE, formasCx);
  assert.deepEqual(r.porForma.map(p => [p.formaCode, p.valorCentavos, p.taxaCentavos]), [['credito', 50000, 950], ['loja', 11000, 469], ['dinheiro', 700, 0]]);
  assert.equal(r.taxaCentavos, 1419);
  assert.equal(r.totalCentavos, 61700, 'a taxa não muda o que entrou');
});

test('o recibo traz o troco guardado, antes e depois do estorno; a tela do estorno diz que ele fica', async () => {
  const id = await vender(cx.recibo, { pago: 6000, carteira: { trocoCentavos: 500, trocoFormaCode: 'dinheiro' } });
  const recibo = async () => (await req(`/api/comandas?data=${HOJE}`, { actor: 'admin' })).json.data.comandas.find(c => c.id === id);
  assert.deepEqual([(await recibo()).recebidoCentavos, (await recibo()).trocoGuardadoCentavos], [6000, 500]);
  assert.equal((await estornar(id)).status, 201);
  assert.equal((await recibo()).trocoGuardadoCentavos, 500);
  assert.deepEqual(await conta(cx.recibo), { credito: 500, divida: 0 }, 'o troco continua com o cliente');
  const fonte = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../js/ui/estorno.js'), 'utf8').match(/function textoDoEstorno\(r[^)]*\) \{[\s\S]*?\n\}/)[0];
  const texto = new Function('centsToBRL', `${fonte}; return textoDoEstorno;`)(String);
  assert.match(texto({ carteira: { dinheiroDevolvidoCentavos: 6000 } }, 500), /troco guardado de 500 não é desfeito/);
  assert.doesNotMatch(texto({ carteira: { dinheiroDevolvidoCentavos: 6000 } }), /troco/);
});

test('oito comandas ao mesmo tempo no mesmo crédito: só uma fecha', async () => {
  await depositar(cx.disputa, 6000);
  const antes = memDb.comandos.length;
  const todas = await Promise.all(Array.from({ length: 8 }, () => fechar('admin', cx.disputa, { carteira: { resgateCentavos: 6000 } })));
  assert.deepEqual(todas.map(r => r.status).sort(), [201, 422, 422, 422, 422, 422, 422, 422]);
  assert.equal(memDb.comandos.length, antes + 1);
  assert.equal((await conta(cx.disputa)).credito, 0);
});

test('repetir o mesmo fechamento não lança de novo; mudar a carteira com a mesma chave é recusado', async () => {
  const key = randomUUID();
  const pedido = { key, pago: 2000, carteira: { fiadoCentavos: 4000 } };
  const primeiro = await fechar('admin', cx.replay, pedido);
  assert.equal(primeiro.status, 201, JSON.stringify(primeiro.json));
  const segundo = await fechar('admin', cx.replay, pedido);
  assert.equal(segundo.json.data.saved.comandoId, primeiro.json.data.saved.comandoId);
  assert.equal((await conta(cx.replay)).divida, 4000);
  const outro = await fechar('admin', cx.replay, { key, pago: 2000, carteira: { resgateCentavos: 4000 } });
  assert.equal(outro.json.error?.code, 'IDEMPOTENCY_MISMATCH');
  const semCarteira = await fechar('admin', cx.replay, { key, pago: 2000 });
  assert.equal(semCarteira.json.error?.code, 'IDEMPOTENCY_MISMATCH');
});

test('o corpo do fechamento não aceita forma interna, campo estranho nem carteira sem cliente', async () => {
  const codigo = async (extra, clienteId = cx.perm) => (await fechar('admin', clienteId, extra)).json.error?.code;
  assert.equal(await codigo({ payments: [{ formaCode: 'carteira_credito', valorCentavos: 6000 }] }), 'PAYMENT_METHOD_RESERVED');
  assert.equal(await codigo({ payments: [{ formaCode: 'carteira_fiado', valorCentavos: 6000 }] }), 'PAYMENT_METHOD_RESERVED');
  assert.equal(await codigo({ carteira: { fiadoCentavos: 6000 } }, null), 'CLIENT_REQUIRED');
  for (const carteira of [{ fiadoCentavos: -1 }, { fiadoCentavos: 1.5 }, { fiadoCentavos: '6000' }, { creditoLivre: 1 }, [], 'x',
    { fiadoCentavos: 1000, trocoCentavos: 1000, trocoFormaCode: 'dinheiro' }, { trocoCentavos: 1000 }, { trocoCentavos: 1000, trocoFormaCode: 'carteira_credito' }]) {
    assert.equal(await codigo({ pago: 6000, carteira }), 'CARTEIRA_INVALIDA', JSON.stringify(carteira));
  }
  const forma = await req('/api/formas-pagamento', { actor: 'admin', method: 'POST', body: { code: 'carteira_fiado', label: 'Fiado' } });
  assert.deepEqual([forma.status, forma.json.error?.code], [422, 'PAYMENT_METHOD_RESERVED']);
});

test('só lança fiado, crédito e troco quem tem a permissão, concedida na lista de permissões', async () => {
  for (const actor of ['recepcao', 'prof1']) {
    const r = await fechar(actor, cx.perm, { carteira: { fiadoCentavos: 6000 } });
    assert.deepEqual([r.status, r.json.error?.code, r.json.error?.details?.action], [403, 'INSUFFICIENT_ROLE', CARTEIRA]);
    assert.equal((await fechar(actor, cx.perm, { pago: 6000, carteira: null })).status, 201, 'a venda comum continua aberta a todos');
  }
  assert.deepEqual(doCliente(cx.perm), []);
  assert.equal((await conceder(M_REC, [CARTEIRA])).status, 200);
  assert.equal((await conceder(M_PROF, [CARTEIRA])).status, 200);
  assert.equal((await fechar('recepcao', cx.perm, { carteira: { fiadoCentavos: 6000 } })).status, 201);
  const antes = await gaveta();
  const prof = await fechar('prof1', cx.perm, { pago: 6000, carteira: { trocoCentavos: 500, trocoFormaCode: 'dinheiro' } });
  assert.equal(prof.status, 201, JSON.stringify(prof.json));
  assert.equal(await gaveta() - antes, 6500, 'o crédito do profissional só nasce com dinheiro no caixa');
  assert.equal(recebimentos().find(x => x.cliente_id === cx.perm).created_by_user_id, users.prof1);
  const colega = await fechar('prof1', cx.perm, { pago: 6000, itens: corte(1, PROF2), carteira: { trocoCentavos: 500, trocoFormaCode: 'dinheiro' } });
  assert.equal(colega.status, 403, 'a permissão não abre a comanda do colega');
});

test('depois do fechamento a carteira não muda; app antigo é avisado antes de gravar', async () => {
  const id = await vender(cx.antigo, { pago: 6000, carteira: null });
  for (const corpo of [{ valorRecebidoCentavos: 100000000 }, { valorRecebidoCentavos: 0 }, { resgateCarteiraCentavos: 1000 }]) {
    const r = await req('/api/contas/checkout/ecossistema', { actor: 'admin', method: 'POST',
      body: { comandoId: id, clienteId: cx.antigo, cashbackOffPeak: false, idempotencyKey: randomUUID(), ...corpo } });
    assert.deepEqual([r.status, r.json.error?.code], [409, 'CARTEIRA_NO_FECHAMENTO'], JSON.stringify(corpo));
  }
  assert.deepEqual(doCliente(cx.antigo), []);
  const corpo = { clienteId: cx.antigo, itens: corte(), payments: dinheiro(6000) };
  const previa = await req('/api/checkout/preview', { actor: 'admin', method: 'POST', body: corpo });
  const antes = memDb.comandos.length;
  const antigo = await req('/api/checkout/close', { actor: 'admin', method: 'POST',
    body: { ...corpo, idempotencyKey: randomUUID(), revisaoFinanceira: previa.json.data.revisaoFinanceira } });
  assert.deepEqual([antigo.status, antigo.json.error?.code, antigo.json.error?.details?.checkoutNotCommitted], [409, 'APP_DESATUALIZADO', true]);
  const semSaldoNemLimite = await req('/api/checkout/close', { actor: 'admin', method: 'POST',
    body: { ...corpo, clienteId: SEM_LIMITE, idempotencyKey: randomUUID(), revisaoFinanceira: previa.json.data.revisaoFinanceira } });
  assert.equal(semSaldoNemLimite.json.error?.code, 'APP_DESATUALIZADO', 'o troco também pertence ao fechamento');
  assert.equal(memDb.comandos.length, antes, 'nada gravado, nada cobrado');
  const novo = await req('/api/checkout/close', { actor: 'admin', method: 'POST',
    body: { ...corpo, carteira: null, idempotencyKey: randomUUID(), revisaoFinanceira: previa.json.data.revisaoFinanceira } });
  assert.equal(novo.status, 201, JSON.stringify(novo.json));
});

test('a prévia confere saldo e limite e a revisão muda quando a carteira muda', async () => {
  const previa = carteira => req('/api/checkout/preview', { actor: 'admin', method: 'POST',
    body: { clienteId: cx.antigo, itens: corte(), payments: dinheiro(6000 - (carteira?.fiadoCentavos || 0)), carteira } });
  const [sem, fiado, troco] = [await previa(null), await previa({ fiadoCentavos: 1000 }), await previa({ trocoCentavos: 1000, trocoFormaCode: 'dinheiro' })];
  assert.equal(new Set([sem, fiado, troco].map(r => r.json.data.revisaoFinanceira)).size, 3);
  assert.deepEqual(fiado.json.data.carteira, { resgateCentavos: 0, fiadoCentavos: 1000, trocoCentavos: 0, trocoFormaCode: null, recebidoCentavos: 5000 });
  assert.ok(!fiado.json.data.comparativoFormas.some(f => f.formaCode.startsWith('carteira_')));
  const excesso = await req('/api/checkout/preview', { actor: 'admin', method: 'POST',
    body: { clienteId: cx.antigo, itens: corte(), payments: [], carteira: { resgateCentavos: 6000 } } });
  assert.equal(excesso.json.error?.code, 'INSUFFICIENT_WALLET_BALANCE');
});

// ---------- Estorno (D-142) ----------
test('estorno total devolve o crédito usado, cancela o fiado e só tira da gaveta o que entrou', async () => {
  await depositar(cx.volta, 1000);
  const id = await vender(cx.volta, { pago: 3000, carteira: { resgateCentavos: 1000, fiadoCentavos: 2000 } });
  const antes = await caixaDoDia();
  const r = await estornar(id);
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const depois = await caixaDoDia();
  assert.deepEqual(await conta(cx.volta), { credito: 1000, divida: 0 });
  assert.equal(depois.dinheiro.esperadoCentavos - antes.dinheiro.esperadoCentavos, -3000);
  assert.equal(depois.estornos.valorCentavos - antes.estornos.valorCentavos, -3000);
  assert.deepEqual(r.json.data.carteira, { dinheiroDevolvidoCentavos: 3000, creditoDevolvidoCentavos: 1000, fiadoCanceladoCentavos: 2000,
    fiadoPagoViraCreditoCentavos: 0, cashbackCanceladoCentavos: 0, cashbackJaUsadoCentavos: 0, cashbackDescontadoCentavos: 0 });
  assert.equal((await estornar(id)).status, 409, 'segundo estorno é recusado');
  assert.deepEqual(await conta(cx.volta), { credito: 1000, divida: 0 });
});

test('estorno repetido com a mesma chave tem um único efeito', async () => {
  const id = await vender(cx.fiado, { carteira: { fiadoCentavos: 3000 }, pago: 3000 });
  const corpo = { tipo: 'total', idempotencyKey: randomUUID() };
  assert.equal((await estornar(id, corpo)).status, 201);
  const linhas = ledger().length;
  const de = await estornar(id, corpo);
  assert.deepEqual([de.status, de.json.data.idempotent], [200, true]);
  assert.equal(ledger().length, linhas);
  assert.equal((await conta(cx.fiado)).divida, 6000, 'só o fiado da primeira comanda');
});

test('estorno parcial devolve cada parte na proporção e o último leva o resíduo', async () => {
  await depositar(cx.parcial, 1000);
  const id = await vender(cx.parcial, { n: 3, pago: 16000, carteira: { resgateCentavos: 1000, fiadoCentavos: 1000 } });
  const itens = memDb.comando_itens.filter(i => i.comando_id === id).map(i => i.id);
  const antes = await gaveta();
  const efeitos = [];
  for (const comandoItemId of itens) {
    const r = await estornar(id, { tipo: 'parcial', itens: [{ comandoItemId, quantidade: 1 }] });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const { dinheiroDevolvidoCentavos: d, creditoDevolvidoCentavos: c, fiadoCanceladoCentavos: f } = r.json.data.carteira;
    efeitos.push([d, c, f]);
    assert.equal(d + c + f, 6000);
  }
  assert.deepEqual(efeitos, [[5334, 333, 333], [5332, 334, 334], [5334, 333, 333]]);
  assert.equal(await gaveta() - antes, -16000);
  assert.deepEqual(await conta(cx.parcial), { credito: 1000, divida: 0 });
});

test('fiado já pago volta como crédito; com vários fiados, abate primeiro o que está em aberto', async () => {
  const pago = await vender(cx.pago, { carteira: { fiadoCentavos: 6000 } });
  await quitar(cx.pago, 2500);
  const r = await estornar(pago);
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.deepEqual([r.json.data.carteira.fiadoCanceladoCentavos, r.json.data.carteira.fiadoPagoViraCreditoCentavos], [3500, 2500]);
  assert.deepEqual(await conta(cx.pago), { credito: 2500, divida: 0 });

  // Vários fiados e um pagamento que não diz qual quitou (D-147): o estorno abate o que ainda está em aberto e só
  // o que passar disso volta como crédito.
  const [a, b] = [await vender(cx.ambiguo, { carteira: { fiadoCentavos: 6000 } }), await vender(cx.ambiguo, { carteira: { fiadoCentavos: 6000 } })];
  await quitar(cx.ambiguo, 3000);
  const antes = await gaveta();
  const um = await estornar(a);
  assert.equal(um.status, 201, JSON.stringify(um.json));
  assert.deepEqual([um.json.data.carteira.fiadoCanceladoCentavos, um.json.data.carteira.fiadoPagoViraCreditoCentavos], [6000, 0]);
  assert.deepEqual(await conta(cx.ambiguo), { credito: 0, divida: 3000 });
  const dois = await estornar(b);
  assert.deepEqual([dois.json.data.carteira.fiadoCanceladoCentavos, dois.json.data.carteira.fiadoPagoViraCreditoCentavos], [3000, 3000]);
  assert.deepEqual(await conta(cx.ambiguo), { credito: 3000, divida: 0 }, 'volta exatamente o que o cliente pagou');
  assert.equal(await gaveta(), antes, 'nada sai da gaveta');
});

test('vários fiados: em qualquer ordem de estorno, o cliente fica com o que pagou menos o que deve', async () => {
  const id = cx.varios;
  const ordens = [];
  for (let i = 0; i < 2; i += 1) ordens.push(await vender(id, { carteira: { fiadoCentavos: 6000 } }));
  await quitar(id, 7000);
  const saldo = async () => { const c = await conta(id); return c.credito - c.divida; };
  assert.equal(await saldo(), -5000);
  const chave = randomUUID();
  const r = await estornar(ordens[1], { tipo: 'total', idempotencyKey: chave });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.deepEqual(await conta(id), { credito: 1000, divida: 0 });
  const de_novo = await estornar(ordens[1], { tipo: 'total', idempotencyKey: chave });
  assert.equal(de_novo.json.data.carteira.fiadoCanceladoCentavos, 5000, 'repetir mostra o mesmo resultado');
  assert.deepEqual(await conta(id), { credito: 1000, divida: 0 }, 'repetir não lança de novo');
  await vender(id, { pago: 4000, carteira: { resgateCentavos: 1000, fiadoCentavos: 1000 } });
  assert.equal((await estornar(ordens[0])).status, 201);
  assert.equal(await saldo(), 5000, '7000 pagos menos 1000 de crédito usado e 1000 de fiado que seguem valendo');
});

test('dívida que não bate com os lançamentos recusa o estorno, sem gravar nada', async () => {
  const id = await vender(cx.divergente, { carteira: { fiadoCentavos: 6000 } });
  const c = cli(cx.divergente);
  c.debt_balance_cents = '5900';
  const antes = { estornos: (memDb.comanda_estornos || []).length, ledger: ledger().length };
  const r = await estornar(id);
  assert.deepEqual([r.status, r.json.error?.code], [409, 'ESTORNO_FIADO_INDETERMINADO']);
  assert.deepEqual({ estornos: (memDb.comanda_estornos || []).length, ledger: ledger().length }, antes);
});

test('troco guardado tem teto; acima dele, a comanda não fecha e nada é gravado', async () => {
  const antes = { comandas: memDb.comandos.length, caixa: await gaveta() };
  const passa = { pago: 6000, carteira: { trocoCentavos: 20001, trocoFormaCode: 'dinheiro' } };
  const r = await fechar('admin', cx.teto, passa);
  assert.deepEqual([r.status, r.json.error?.code, r.json.error?.details?.tetoCentavos], [422, 'TROCO_ACIMA_DO_TETO', 20000]);
  const previa = await req('/api/checkout/preview', { actor: 'admin', method: 'POST', body: { clienteId: cx.teto, itens: corte(), payments: dinheiro(6000), carteira: passa.carteira } });
  assert.equal(previa.json.error?.code, 'TROCO_ACIMA_DO_TETO', 'a prévia avisa antes');
  assert.deepEqual({ comandas: memDb.comandos.length, caixa: await gaveta() }, antes);
  assert.deepEqual(doCliente(cx.teto), []);
  await vender(cx.teto, { pago: 6000, carteira: { trocoCentavos: 20000, trocoFormaCode: 'dinheiro' } });
  assert.equal((await conta(cx.teto)).credito, 20000);
  assert.equal((await req(`/api/contas/cliente/${cx.teto}`, { actor: 'admin' })).json.data.troco_max_cents, '20000', 'a tela usa o teto do servidor');
});

test('a permissão de lançar fiado não abre a quitação ao profissional: só recepção e gestão recebem', async () => {
  const id = cx.profReceb;
  await vender(id, { carteira: { fiadoCentavos: 6000 } });
  assert.equal((await conceder(M_PROF, [CARTEIRA])).status, 200);
  for (const rota of ['quitar-fiado', 'creditos']) {
    const r = await req(`/api/contas/cliente/${id}/${rota}`, { actor: 'prof1', method: 'POST',
      body: { valorCentavos: 6000, formaCode: 'dinheiro', motivo: 'Pagou o fiado', idempotencyKey: randomUUID() } });
    assert.equal(r.status, 403, rota);
  }
  await quitar(id, 6000);
  assert.deepEqual(await conta(id), { credito: 0, divida: 0 });
});

// Regra de 10% de cashback, como a tela pede depois de fechar.
const comCashback = async fn => {
  flowStore.state.dynamic_pricing_rules = [{ id: randomUUID(), empresa_id: E1, unidade_id: U1, rule_type: 'off_peak_cashback', eligible_scope: 'off_peak_service',
    cashback_type: 'pct', cashback_value_cents_or_bps: '1000', min_margin_floor_bps: 1000, expiration_fallback_days: 30, is_active: true, created_at: '2026-07-01T00:00:00Z' }];
  const vendaQueGera = async (cliente, n = 1) => {
    const id = await vender(cliente, { pago: 6000 * n, n, carteira: null });
    const r = await req('/api/contas/checkout/ecossistema', { actor: 'admin', method: 'POST', body: { comandoId: id, clienteId: cliente, idempotencyKey: randomUUID() } });
    assert.equal(r.json.data?.cashback?.cashback_cents, String(600 * n), JSON.stringify(r.json));
    return id;
  };
  try { await fn(vendaQueGera); } finally { flowStore.state.dynamic_pricing_rules = []; }
};
const cashbackDo = r => { assert.equal(r.status, 201, JSON.stringify(r.json)); const c = r.json.data.carteira; return [c.cashbackCanceladoCentavos, c.cashbackJaUsadoCentavos, c.cashbackDescontadoCentavos]; };

test('cashback da venda estornada: cancela o que não foi gasto; sem crédito restante, só informa o gasto', () => comCashback(async gerar => {
  assert.deepEqual(cashbackDo(await estornar(await gerar(cx.cashback))), [600, 0, 0]);
  assert.equal((await conta(cx.cashback)).credito, 0);
  const usada = await gerar(cx.cashback);
  await vender(cx.cashback, { pago: 5800, carteira: { resgateCentavos: 200 } });
  assert.deepEqual(cashbackDo(await estornar(usada)), [400, 200, 0]);
  assert.deepEqual(await conta(cx.cashback), { credito: 0, divida: 0 }, 'nunca vira dívida');
}));

test('cashback já gasto sai do crédito que o cliente ainda tem, uma vez, sem mexer na gaveta', () => comCashback(async gerar => {
  const id = cx.cbGasto;
  const usada = await gerar(id);
  await vender(id, { pago: 5400, carteira: { resgateCentavos: 600 } });
  await depositar(id, 1000);
  const antes = await gaveta();
  const chave = randomUUID();
  const r = await estornar(usada, { tipo: 'total', idempotencyKey: chave });
  assert.deepEqual(cashbackDo(r), [0, 600, 600]);
  assert.deepEqual(await conta(id), { credito: 400, divida: 0 });
  assert.equal(antes - await gaveta(), 6000, 'da gaveta sai só o que o cliente pagou');
  const [linha] = doCliente(id).filter(l => l.tx_type === 'estorno_cashback_gasto');
  assert.deepEqual([linha.amount_cents, linha.order_id, linha.created_by_user_id], ['-600', usada, users.admin]);
  const repetido = await estornar(usada, { tipo: 'total', idempotencyKey: chave });
  assert.deepEqual([repetido.status, repetido.json.data.carteira.cashbackDescontadoCentavos], [200, 600]);
  assert.equal((await conta(id)).credito, 400, 'repetir não desconta de novo');
}));

test('cashback gasto: desconta só até o crédito que existe e usa primeiro o que vence', () => comCashback(async gerar => {
  const id = cx.cbParte;
  const primeira = await gerar(id);
  await vender(id, { pago: 5400, carteira: { resgateCentavos: 600 } });
  await depositar(id, 250);
  assert.deepEqual(cashbackDo(await estornar(primeira)), [0, 600, 250]);
  assert.deepEqual(await conta(id), { credito: 0, divida: 0 });

  const segunda = await gerar(id);
  await vender(id, { pago: 5400, carteira: { resgateCentavos: 600 } });
  await depositar(id, 1000);
  const terceira = await gerar(id);
  assert.deepEqual(cashbackDo(await estornar(segunda)), [0, 600, 600]);
  assert.equal((await conta(id)).credito, 1000, 'saiu o cashback, não o crédito que o cliente pagou');
  assert.deepEqual(cashbackDo(await estornar(terceira)), [0, 600, 600], 'o cashback consumido pelo desconto conta como gasto');
  assert.equal((await conta(id)).credito, 400);
}));

test('cashback que a gestão já tirou por ajuste não é cobrado de novo no estorno', () => comCashback(async gerar => {
  const id = cx.cbAjuste;
  const venda = await gerar(id);
  await depositar(id, 1000);
  const r = await req(`/api/contas/cliente/${id}/ajustes`, { actor: 'admin', method: 'POST',
    body: { valorCentavos: -600, bucket: 'cashback', motivo: 'Cashback lançado errado', idempotencyKey: randomUUID() } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.deepEqual(cashbackDo(await estornar(venda)), [0, 0, 0]);
  assert.equal((await conta(id)).credito, 1000);
}));

test('cashback devolvido por outro estorno: tirado por ajuste, vencido ou ainda na carteira, nunca é cobrado a mais', () => comCashback(async gerar => {
  for (const [id, depois] of [[cx.cbDevAjuste, 'ajuste'], [cx.cbDevVence, 'vence'], [cx.cbDevFica, 'fica']]) {
    await depositar(id, 1000);
    const gerou = await gerar(id);
    const gastou = await vender(id, { pago: 5400, carteira: { resgateCentavos: 600 } });
    assert.equal((await estornar(gastou)).status, 201);
    assert.equal((await conta(id)).credito, 1600);
    if (depois === 'ajuste') {
      const r = await req(`/api/contas/cliente/${id}/ajustes`, { actor: 'admin', method: 'POST',
        body: { valorCentavos: -600, bucket: 'cashback', motivo: 'Cashback lançado errado', idempotencyKey: randomUUID() } });
      assert.equal(r.status, 201, JSON.stringify(r.json));
    }
    if (depois === 'vence') for (const l of flowStore.state.client_wallet_ledger.filter(x => x.cliente_id === id && x.bucket_type === 'cashback_expiring')) l.expires_at = '2026-07-14T00:00:00Z';
    assert.deepEqual(cashbackDo(await estornar(gerou)), depois === 'fica' ? [600, 0, 0] : [0, 0, 0], depois);
    assert.equal((await conta(id)).credito, 1000, depois);
  }
}));

test('cashback devolvido e gasto de novo conta uma vez, também com estorno em partes no meio', () => comCashback(async gerar => {
  const id = cx.cbDeNovo;
  await depositar(id, 5000);
  const gerou = await gerar(id, 2);
  const [item] = memDb.comando_itens.filter(i => i.comando_id === gerou);
  const gastou = await vender(id, { pago: 4800, carteira: { resgateCentavos: 1200 } });
  assert.deepEqual(cashbackDo(await estornar(gerou, { tipo: 'parcial', itens: [{ comandoItemId: item.id, quantidade: 1, devolveEstoque: false }] })), [0, 600, 600]);
  assert.equal((await estornar(gastou)).status, 201);
  await vender(id, { pago: 5000, carteira: { resgateCentavos: 1000 } });
  assert.deepEqual(cashbackDo(await estornar(gerou)), [200, 400, 400]);
  assert.equal((await conta(id)).credito, 4000, '5000 pagos menos os 1000 usados na comanda que ficou');
}));

test('o que já saiu do cliente nunca passa do cashback que a comanda gerou, com ajuste entre dois estornos parciais', () => comCashback(async gerar => {
  for (const [id, gastaDeNovo] of [[cx.cbTetoA, true], [cx.cbTetoB, false]]) {
    await depositar(id, 5000);
    const gerou = await gerar(id, 2);
    const [item] = memDb.comando_itens.filter(i => i.comando_id === gerou);
    const gastou = await vender(id, { pago: 4800, carteira: { resgateCentavos: 1200 } });
    assert.deepEqual(cashbackDo(await estornar(gerou, { tipo: 'parcial', itens: [{ comandoItemId: item.id, quantidade: 1, devolveEstoque: false }] })), [0, 600, 600]);
    assert.equal((await estornar(gastou)).status, 201);
    const r = await req(`/api/contas/cliente/${id}/ajustes`, { actor: 'admin', method: 'POST',
      body: { valorCentavos: -600, bucket: 'cashback', motivo: 'Cashback lançado errado', idempotencyKey: randomUUID() } });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    if (gastaDeNovo) await vender(id, { pago: 5400, carteira: { resgateCentavos: 600 } });
    assert.deepEqual(cashbackDo(await estornar(gerou)), [0, 0, 0]);
    assert.equal((await conta(id)).credito, gastaDeNovo ? 4400 : 5000);
  }
}));

test('cashback gasto numa comanda também estornada: em qualquer ordem, o cliente termina sem ganho', () => comCashback(async gerar => {
  for (const [id, primeiroQuemGerou] of [[cx.cbVolta, false], [cx.cbOrdem, true]]) {
    await depositar(id, 1000);
    const gerou = await gerar(id);
    const gastou = await vender(id, { pago: 5400, carteira: { resgateCentavos: 600 } });
    for (const c of primeiroQuemGerou ? [gerou, gastou] : [gastou, gerou]) assert.equal((await estornar(c)).status, 201);
    assert.deepEqual(await conta(id), { credito: 1000, divida: 0 });
  }
}));

test('estorno em partes não desconta duas vezes o mesmo cashback, nem depois de vencido', () => comCashback(async gerar => {
  for (const vence of [false, true]) {
    const id = vence ? cx.cbVence : cx.cbPartes;
    const usada = await gerar(id, 2);
    await vender(id, { pago: 5700, carteira: { resgateCentavos: 300 } });
    await depositar(id, 5000);
    if (vence) for (const l of flowStore.state.client_wallet_ledger.filter(x => x.cliente_id === id && x.bucket_type === 'cashback_expiring')) l.expires_at = '2026-07-14T00:00:00Z';
    const [item] = memDb.comando_itens.filter(i => i.comando_id === usada);
    const um = cashbackDo(await estornar(usada, { tipo: 'parcial', itens: [{ comandoItemId: item.id, quantidade: 1, devolveEstoque: false }] }));
    const dois = cashbackDo(await estornar(usada));
    assert.equal(um[2] + dois[2], 300, `desconta só o que foi gasto (${vence ? 'vencido' : 'no prazo'}): ${JSON.stringify([um, dois])}`);
    assert.equal(um[0] + dois[0], vence ? 0 : 900);
    assert.equal((await conta(id)).credito, 4700);
  }
}));

test('a tela do estorno diz quanto do cashback gasto foi descontado e quanto ficou sem cobrir', () => {
  const fonte = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../js/ui/estorno.js'), 'utf8').match(/function textoDoEstorno\(r[^)]*\) \{[\s\S]*?\n\}/)[0];
  const texto = new Function('centsToBRL', `${fonte}; return textoDoEstorno;`)(String);
  const com = (cashbackJaUsadoCentavos, cashbackDescontadoCentavos) => texto({ carteira: { dinheiroDevolvidoCentavos: 6000, cashbackJaUsadoCentavos, cashbackDescontadoCentavos } });
  assert.match(com(600, 250), /250 de cashback já usado foi descontado.*Atenção: 350 de cashback/);
  assert.doesNotMatch(com(600, 600), /Atenção/);
  assert.match(com(600, undefined), /Atenção: 600/, 'API anterior: segue avisando');
  assert.doesNotMatch(com(0, 0), /cashback/);
});

test('comanda antiga com carteira lançada à parte não estorna em dinheiro', async () => {
  const id = await vender(cx.vencido, { pago: 6000, carteira: null });
  flowStore.state.client_wallet_ledger.push({ id: randomUUID(), empresa_id: E1, unidade_id: U1, cliente_id: cx.vencido, order_id: id, agendamento_id: null,
    tx_type: 'checkout_fiado', bucket_type: 'debt_ledger', amount_cents: '-6000', balance_after_cents: '-6000', expires_at: null, reference_ledger_id: null,
    idempotency_key: 'delta-debt/antiga', created_at: '2026-07-10T00:00:00Z', lot_sequence: '999' });
  const r = await estornar(id);
  assert.deepEqual([r.status, r.json.error?.code], [409, 'ESTORNO_CARTEIRA_SEPARADA']);
});

test('relatórios separam vendido de recebido', async () => {
  const ler = async () => {
    const get = async rota => (await req(rota, { actor: 'admin' })).json.data;
    const [comandas, periodo, resumo, painel, margem, fluxo, saude] = [await get(`/api/comandas?data=${HOJE}`), await get(`/api/caixa/periodo?inicio=${HOJE}&fim=${HOJE}`),
      await get('/api/financeiro/resumo'), await get('/api/dashboard?visao=painel'), await get(`/api/insights/margin?from=${HOJE}&to=${HOJE}`),
      await get('/api/insights/cashflow?days=1'), await get('/api/cockpit/saude')];
    const internas = lista => lista.filter(f => f.formaCode.startsWith('carteira_'));
    assert.deepEqual([periodo.totais.porForma, resumo.porForma, painel.paymentsByMethod, margem.porForma, fluxo.porForma].flatMap(internas), []);
    return { comandasRecebido: comandas.resumo.recebidoCentavos, comandasVendido: comandas.resumo.vendidoCentavos,
      periodoRecebido: periodo.totais.totalBrutoCentavos, periodoVendido: periodo.totais.vendidoCentavos,
      resumoRecebido: resumo.totals.totalRecebidoCentavos, resumoVendido: resumo.totals.totalVendidoCentavos,
      margemForma: margem.porForma.reduce((s, f) => s + f.valorCentavos, 0), fluxo: fluxo.curva[0].liquidoCentavos,
      saudeRecebido: saude.caixa.recebidoCentavos };
  };
  const delta = (a, b) => Object.fromEntries(Object.keys(a).map(k => [k, b[k] - a[k]]));
  const zero = await ler();
  const id = await vender(cx.relatorio, { pago: 2000, carteira: { fiadoCentavos: 4000 } });
  const venda = await ler();
  assert.deepEqual(delta(zero, venda), { comandasRecebido: 2000, comandasVendido: 6000, periodoRecebido: 2000, periodoVendido: 6000, resumoRecebido: 2000,
    resumoVendido: 6000, margemForma: 2000, fluxo: 2000, saudeRecebido: 2000 });
  await quitar(cx.relatorio, 4000);
  assert.equal((await ler()).fluxo - venda.fluxo, 4000, 'o fiado pago aparece no fluxo de caixa quando entra');
  const antes = await ler();
  assert.equal((await estornar(id)).status, 201);
  const d = delta(antes, await ler());
  assert.deepEqual([d.margemForma, d.fluxo, d.saudeRecebido, d.resumoRecebido], [-2000, -2000, -2000, -2000]);
});

test('gorjeta não fica fiada: o que entra agora cobre a gorjeta', async () => {
  const antes = JSON.stringify(flowStore.state.order_tips || []);
  const fiada = await fechar('admin', cx.gorjeta, { pago: 0, carteira: { fiadoCentavos: 8000 }, gorjetaCentavos: 2000 });
  assert.deepEqual([fiada.status, fiada.json.error?.code, fiada.json.error?.details?.checkoutNotCommitted], [422, 'GORJETA_FIADA', true]);
  assert.equal(JSON.stringify(flowStore.state.order_tips || []), antes);
  assert.equal((await fechar('admin', cx.gorjeta, { pago: 2000, carteira: { fiadoCentavos: 6000 }, gorjetaCentavos: 2000 })).status, 201);
});

test('cashback não nasce de comanda já estornada', async () => {
  flowStore.state.dynamic_pricing_rules = [{ id: randomUUID(), empresa_id: E1, unidade_id: U1, rule_type: 'off_peak_cashback', eligible_scope: 'off_peak_service',
    cashback_type: 'pct', cashback_value_cents_or_bps: '1000', min_margin_floor_bps: 1000, expiration_fallback_days: 30, is_active: true, created_at: '2026-07-01T00:00:00Z' }];
  const id = await vender(cx.gorjeta, { pago: 6000, carteira: null });
  assert.equal((await estornar(id)).status, 201);
  const antes = await conta(cx.gorjeta);
  const r = await req('/api/contas/checkout/ecossistema', { actor: 'admin', method: 'POST', body: { comandoId: id, clienteId: cx.gorjeta, idempotencyKey: randomUUID() } });
  assert.deepEqual([r.status, r.json.data.cashback], [201, null]);
  assert.deepEqual(await conta(cx.gorjeta), antes);
  flowStore.state.dynamic_pricing_rules = [];
});

test('a gorjeta do profissional é a paga no fechamento, uma vez', async () => {
  const lancar = (comandoId, valorCentavos) => req('/api/contas/checkout/ecossistema', { actor: 'recepcao', method: 'POST',
    body: { comandoId, gorjetas: [{ profissionalId: PROF, valorCentavos }], cashbackOffPeak: false, idempotencyKey: randomUUID() } });
  const gorjetas = () => JSON.stringify([flowStore.state.order_tips || [],
    (flowStore.state.professional_wallet_ledger || []).filter(l => l.tax_classification === 'tip_exempt')]);
  const antes = gorjetas();
  const semGorjeta = await lancar(await vender(cx.antigo, { pago: 6000, carteira: null }), 5000);
  assert.deepEqual([semGorjeta.status, semGorjeta.json.error?.code], [409, 'GORJETA_NAO_PAGA']);
  assert.equal(gorjetas(), antes);
  // Controle: a gorjeta paga no fechamento chega ao profissional uma vez, mesmo com o app antigo repetindo o envio.
  const paga = await vender(cx.antigo, { pago: 7000, carteira: null, gorjetaCentavos: 1000 });
  const comUma = gorjetas();
  assert.notEqual(comUma, antes);
  assert.equal((await lancar(paga, 1000)).status, 201);
  const outra = await lancar(paga, 5000);
  assert.deepEqual([outra.status, outra.json.error?.code], [409, 'GORJETA_JA_DIVIDIDA']);
  assert.equal(gorjetas(), comUma);
});

// ---------- Preço combinado e cortesia por serviço (D-150) ----------
const PRECO = 'comanda:preco';
const comAjuste = (...ajustes) => ajustes.map(ajustePreco => ({ ...corte()[0], ...(ajustePreco ? { ajustePreco } : {}) }));
const COMBINADO = { tipo: 'combinado', valorCentavos: 4500 };
const CORTESIA = { tipo: 'cortesia' };
const itensDe = id => memDb.comando_itens.filter(i => i.comando_id === id);
const cotaParte = id => (flowStore.state.professional_wallet_ledger || []).filter(l => itensDe(id).some(i => i.id === l.source_id));

test('preço combinado: total, comissão e recibo seguem o combinado, e o preço de tabela fica guardado', async () => {
  const id = await vender(cx.antigo, { pago: 4500, carteira: null, itens: comAjuste(COMBINADO) });
  const [item] = itensDe(id);
  assert.deepEqual([item.preco_unitario_centavos, item.valor_liquido_centavos, item.comissao_centavos], [4500, 4500, 1800]);
  assert.deepEqual(cotaParte(id).map(l => l.net_cents), ['1800']);
  const comando = memDb.comandos.find(c => c.id === id);
  assert.equal(comando.snapshot.preview.itens[0].precoTabelaCentavos, 6000);
  assert.deepEqual(comando.snapshot.preview.itens[0].ajustePreco, COMBINADO);
  assert.equal(comando.actor_id, users.admin, 'quem mudou o preço é quem fechou');
  const lista = (await req(`/api/comandas?data=${HOJE}`, { actor: 'admin' })).json.data.comandas.find(c => c.id === id);
  assert.deepEqual([lista.itens[0].ajustePreco, lista.itens[0].precoTabelaCentavos, lista.precoPor], ['combinado', 6000, 'Conta admin']);
  // Histórico não expõe o e-mail de quem fechou quando o nome declarado não está disponível.
  const autor = await getIdentityStore().getAppUser(users.admin);
  const nomeOriginal = autor.nome;
  const emailOriginal = autor.email;
  try {
    autor.nome = null;
    autor.email = 'autor-sem-nome@example.invalid';
    const resultado = await req(`/api/comandas?data=${HOJE}`, { actor: 'admin' });
    assert.equal(resultado.status, 200);
    const semNome = resultado.json.data.comandas.find(c => c.id === id);
    assert.equal(semNome.precoPor, 'alguém da equipe');
    assert.ok(!JSON.stringify(resultado.json).includes(autor.email));
    autor.nome = autor.email.toUpperCase();
    const nomeEmail = await req(`/api/comandas?data=${HOJE}`, { actor: 'admin' });
    assert.equal(nomeEmail.json.data.comandas.find(c => c.id === id).precoPor, 'alguém da equipe');
    assert.equal(comando.actor_id, users.admin);
  } finally {
    autor.nome = nomeOriginal;
    autor.email = emailOriginal;
  }
  const acima = await vender(cx.antigo, { pago: 7000, carteira: null, itens: comAjuste({ tipo: 'combinado', valorCentavos: 7000 }) });
  assert.equal(itensDe(acima)[0].comissao_centavos, 2800);
});

test('cortesia fecha sem pagamento e sem comissão; estornar não devolve dinheiro', async () => {
  const antes = await gaveta();
  const id = await vender(cx.antigo, { carteira: null, itens: comAjuste(CORTESIA) });
  assert.deepEqual([itensDe(id)[0].valor_liquido_centavos, itensDe(id)[0].comissao_centavos, cotaParte(id).length], [0, 0, 0]);
  assert.equal(memDb.comando_pagamentos.filter(p => p.comando_id === id).length, 0, 'nenhum pagamento fictício');
  assert.equal((await caixaDoDia()).ledger.consistente, true);
  const r = await estornar(id);
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal(await gaveta(), antes);
});

test('cortesia ao lado de serviço pago e com gorjeta: só o pago entra, e a gorjeta chega inteira', async () => {
  const antes = await gaveta();
  const id = await vender(cx.antigo, { pago: 7000, carteira: null, gorjetaCentavos: 1000, itens: comAjuste(CORTESIA, null) });
  assert.equal(await gaveta() - antes, 7000);
  assert.deepEqual(itensDe(id).map(i => i.comissao_centavos).sort(), [0, 2400]);
  const soGorjeta = await vender(cx.antigo, { pago: 1000, carteira: null, gorjetaCentavos: 1000, itens: comAjuste(CORTESIA) });
  assert.equal(memDb.comando_gorjetas.find(g => g.comando_id === soGorjeta).valor_liquido_centavos, 1000);
});

test('zero só entra como cortesia escolhida; pedido malformado e pagamento faltando são recusados sem gravar', async () => {
  const antes = memDb.comandos.length;
  const codigo = async (ajuste, extra = {}) => (await fechar('admin', cx.antigo, { carteira: null, pago: 6000, itens: comAjuste(ajuste), ...extra })).json.error?.code;
  for (const a of [{ tipo: 'combinado', valorCentavos: 0 }, { tipo: 'combinado' }, { tipo: 'combinado', valorCentavos: -1 }, { tipo: 'combinado', valorCentavos: 10.5 },
    { tipo: 'combinado', valorCentavos: '4500' }, { tipo: 'combinado', valorCentavos: 100000001 }, { tipo: 'cortesia', valorCentavos: 100 }, { tipo: 'gratis' },
    { ...COMBINADO, autor: users.prof1 }, 'cortesia', [], true]) {
    assert.equal(await codigo(a), 'AJUSTE_PRECO_INVALIDO', JSON.stringify(a));
  }
  assert.equal(await codigo(COMBINADO, { pago: 0 }), 'PAYMENT_REQUIRED');
  assert.equal(await codigo(COMBINADO, { itens: comAjuste(CORTESIA, null), pago: 0 }), 'PAYMENT_REQUIRED', 'a cortesia não cobre o outro serviço');
  assert.equal(await codigo(COMBINADO), 'PAYMENT_TOTAL_MISMATCH');
  assert.equal(await codigo(null, { itens: [{ ...corte()[0], precoUnitarioCentavos: 1 }] }), 'FRONTEND_FINANCIAL_INPUT_FORBIDDEN', 'preço solto continua proibido');
  assert.equal(await codigo(null, { itens: [{ tipo: 'produto', produtoId: randomUUID(), quantidade: 1, ajustePreco: CORTESIA }] }), 'AJUSTE_PRECO_INVALIDO', 'só serviço');
  assert.equal(await codigo(null, { itens: [{ ...corte()[0], assinaturaId: randomUUID(), ajustePreco: CORTESIA }] }), 'AJUSTE_PRECO_COM_PLANO');
  assert.equal(memDb.comandos.length, antes);
});

test('só muda preço, dá cortesia ou desconto quem o proprietário libera; o profissional liberado muda só a própria comanda', async () => {
  const mudar = [{ itens: comAjuste(COMBINADO), pago: 4500 }, { itens: comAjuste(CORTESIA) }, { descontoCentavos: 1500, pago: 4500 }];
  await conceder(M_REC, []);
  for (const actor of ['recepcao', 'prof1']) for (const pedido of mudar) {
    const r = await fechar(actor, cx.antigo, { carteira: null, ...pedido });
    assert.deepEqual([r.status, r.json.error?.code, r.json.error?.details?.action], [403, 'INSUFFICIENT_ROLE', PRECO], `${actor} ${JSON.stringify(pedido)}`);
  }
  const previa = await req('/api/checkout/preview', { actor: 'recepcao', method: 'POST', body: { clienteId: cx.antigo, itens: comAjuste(CORTESIA), payments: [], carteira: null } });
  assert.equal(previa.status, 403, 'a prévia usa a mesma regra');
  assert.equal((await conceder(M_PROF, [PRECO])).status, 200);
  assert.equal((await conceder(M_REC, [PRECO])).status, 200);
  for (const actor of ['recepcao', 'prof1']) for (const pedido of mudar) {
    const r = await fechar(actor, cx.antigo, { carteira: null, ...pedido });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(memDb.comandos.find(c => c.id === r.json.data.saved.comandoId).actor_id, users[actor]);
  }
  const colega = await fechar('prof1', cx.antigo, { carteira: null, itens: [{ ...corte(1, PROF2)[0], ajustePreco: CORTESIA }] });
  assert.equal(colega.status, 403, 'a permissão não abre a comanda do colega');
  assert.equal((await conceder(M_PROF, [])).status, 200);
  assert.equal((await fechar('prof1', cx.antigo, { carteira: null, ...mudar[1] })).status, 403, 'revogada, deixa de valer na hora');
});

test('repetir o fechamento com outro preço é recusado; tirar o ajuste volta à tabela', async () => {
  const key = randomUUID();
  const pedido = { key, pago: 4500, carteira: null, itens: comAjuste(COMBINADO) };
  const id = await vender(cx.antigo, pedido);
  assert.equal((await fechar('admin', cx.antigo, pedido)).json.data.saved.comandoId, id);
  const outro = await fechar('admin', cx.antigo, { ...pedido, itens: comAjuste(CORTESIA) });
  assert.equal(outro.json.error?.code, 'IDEMPOTENCY_MISMATCH');
  const previa = async ajuste => (await req('/api/checkout/preview', { actor: 'admin', method: 'POST',
    body: { clienteId: cx.antigo, itens: [{ ...corte()[0], ...ajuste }], payments: dinheiro(6000), carteira: null } })).json.data;
  const [sem, nulo] = [await previa({}), await previa({ ajustePreco: null })];
  assert.equal(nulo.revisaoFinanceira, sem.revisaoFinanceira);
  assert.ok(!('ajustePreco' in sem.itens[0]) && !('precoTabelaCentavos' in sem.itens[0]), 'comanda sem ajuste não muda de formato');
});

test('cortesia não se confunde com uso de plano do mesmo serviço, profissional e valor', () => {
  const { conferirAjusteComPlano } = require('../src/engines/AjustePrecoEngine');
  const item = { servicoId: CORTE, profissionalId: PROF, precoUnitarioCentavos: 0, ajustePreco: CORTESIA };
  const uso = { servicoId: CORTE, profissionalId: PROF, precoUnitarioCentavos: 0 };
  assert.throws(() => conferirAjusteComPlano([item], [uso]), { code: 'AJUSTE_PRECO_COM_PLANO' });
  assert.doesNotThrow(() => conferirAjusteComPlano([item], [{ ...uso, profissionalId: PROF2 }]));
  assert.doesNotThrow(() => conferirAjusteComPlano([{ ...item, ajustePreco: undefined }], [uso]));
});

test('mudar preço ou dar desconto exige pessoa identificada: integração com acesso ao caixa é recusada', async () => {
  const nova = await req('/api/admin/integrations', { actor: 'admin', method: 'POST', body: { nome: 'Totem', scopes: ['checkout:write'] } });
  assert.equal(nova.status, 201, JSON.stringify(nova.json));
  const previa = async extra => {
    const r = await fetch(base + '/api/checkout/preview', { method: 'POST',
      headers: { authorization: 'Bearer ' + nova.json.data.secret, 'content-type': 'application/json' },
      body: JSON.stringify({ itens: corte(), payments: dinheiro(6000), ...extra }) });
    return [r.status, (await r.json()).error?.code];
  };
  assert.deepEqual(await previa({}), [200, undefined], 'pelo preço de tabela continua como antes');
  assert.deepEqual(await previa({ itens: comAjuste(COMBINADO), payments: dinheiro(4500) }), [403, 'ACTOR_REQUIRED']);
  assert.deepEqual(await previa({ descontoCentavos: 1500, payments: dinheiro(4500) }), [403, 'ACTOR_REQUIRED']);
});

test('o histórico marca só a linha que teve o preço mudado, mesmo com serviços iguais', async () => {
  const marcas = async (pago, ...ajustes) => {
    const id = await vender(cx.antigo, { pago, carteira: null, itens: comAjuste(...ajustes) });
    const c = (await req(`/api/comandas?data=${HOJE}`, { actor: 'admin' })).json.data.comandas.find(x => x.id === id);
    return c.itens.map(i => [i.valorLiquidoCentavos, i.ajustePreco || null]).sort((a, b) => a[0] - b[0]);
  };
  assert.deepEqual(await marcas(10500, COMBINADO, null), [[4500, 'combinado'], [6000, null]]);
  assert.deepEqual(await marcas(9000, COMBINADO, COMBINADO), [[4500, 'combinado'], [4500, 'combinado']]);
  // Combinar o próprio preço de tabela não muda nada: não há ajuste para marcar em nenhuma das linhas iguais.
  assert.deepEqual(await marcas(12000, { tipo: 'combinado', valorCentavos: 6000 }, null), [[6000, null], [6000, null]]);
  const semAjuste = await vender(cx.antigo, { pago: 6000, carteira: null });
  const lista = (await req(`/api/comandas?data=${HOJE}`, { actor: 'admin' })).json.data.comandas;
  assert.ok(!('precoPor' in lista.find(c => c.id === semAjuste)), 'sem preço mudado, ninguém é citado');
});

test('preço combinado e cortesia com limite de fiado, crédito e estorno: tudo pelo valor combinado, e repetir não muda nada', async () => {
  // Limite direto no cadastro: a rota tem teto de pedidos por minuto, testado abaixo.
  const limitar = centavos => { cli(cx.preco).credit_limit_cents = centavos; };
  limitar('4500');
  assert.equal((await fechar('admin', cx.preco, { carteira: { fiadoCentavos: 6000 } })).json.error?.code, 'CREDIT_LIMIT_EXCEEDED');
  const pedido = { key: randomUUID(), itens: comAjuste(COMBINADO), carteira: { fiadoCentavos: 4500 } };
  const fiada = await vender(cx.preco, pedido);
  const gratis = await vender(cx.preco, { carteira: null, itens: comAjuste(CORTESIA) });
  assert.deepEqual(await conta(cx.preco), { credito: 0, divida: 4500 }, 'a cortesia fecha com o limite todo usado e não vira dívida');

  // O mesmo pedido, repetido depois de o limite cair e de a dívida ser paga, devolve a mesma comanda.
  limitar('0');
  await quitar(cx.preco, 4500);
  assert.equal((await fechar('admin', cx.preco, pedido)).json.data.saved.comandoId, fiada);
  assert.deepEqual(await conta(cx.preco), { credito: 0, divida: 0 });

  // Fiado já pago volta como crédito, que paga outro serviço combinado; estornar devolve o combinado, não a tabela.
  assert.equal((await estornar(fiada)).status, 201);
  assert.deepEqual(await conta(cx.preco), { credito: 4500, divida: 0 });
  const noCredito = await vender(cx.preco, { itens: comAjuste(COMBINADO, CORTESIA), carteira: { resgateCentavos: 4500 } });
  assert.deepEqual(await conta(cx.preco), { credito: 0, divida: 0 });
  for (const id of [noCredito, gratis]) assert.equal((await estornar(id)).status, 201);
  assert.deepEqual(await conta(cx.preco), { credito: 4500, divida: 0 });
  assert.equal((await caixaDoDia()).ledger.consistente, true);
});

// ---------- Limite de fiado do cliente (D-151) ----------
test('limite de fiado: a gestão define, o fiado passa a valer e fica quem mudou, de quanto para quanto', async () => {
  const url = `/api/contas/cliente/${cx.limite}/limite-fiado`;
  const mudar = body => req(url, { actor: 'admin', method: 'POST', body });
  const eventos = () => flowStore.state.domain_events.filter(e => e.event_type === 'carteira.limite_fiado_alterado' && e.aggregate_id === cx.limite);
  assert.equal((await fechar('admin', cx.limite, { carteira: { fiadoCentavos: 6000 } })).json.error?.code, 'CREDIT_LIMIT_EXCEEDED', 'cliente novo nasce com limite zero');

  const r = await mudar({ limiteCentavos: 10000, versaoLimite: 0 });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual([r.json.data.conta.credit_limit_cents, r.json.data.conta.remaining_credit_limit_cents, r.json.data.conta.credit_limit_version], ['10000', '10000', 1]);
  assert.equal((await fechar('admin', cx.limite, { pago: 2000, carteira: { fiadoCentavos: 4000 } })).status, 201);
  assert.deepEqual(eventos().map(e => [e.payload_json.limite_anterior_cents, e.payload_json.limite_novo_cents, e.payload_json.actor_id]), [['0', '10000', users.admin]]);

  // Repetir o mesmo pedido (resposta perdida) não grava de novo; outra pessoa mudou antes: recusa.
  assert.equal((await mudar({ limiteCentavos: 10000, versaoLimite: 0 })).status, 200);
  assert.equal(eventos().length, 1);
  assert.equal((await mudar({ limiteCentavos: 50000, versaoLimite: 0 })).json.error?.code, 'LIMITE_JA_MUDOU');

  // Baixar para menos do que o cliente deve não mexe na dívida: só impede fiado novo.
  const baixo = await mudar({ limiteCentavos: 1000, versaoLimite: 1 });
  assert.deepEqual([baixo.status, baixo.json.data.conta.debt_balance_cents, baixo.json.data.conta.remaining_credit_limit_cents], [200, '4000', '0']);
  assert.equal((await fechar('admin', cx.limite, { pago: 5900, carteira: { fiadoCentavos: 100 } })).json.error?.code, 'CREDIT_LIMIT_EXCEEDED');
  const quita = await req(`/api/contas/cliente/${cx.limite}/quitar-fiado`, { actor: 'recepcao', method: 'POST',
    body: { valorCentavos: 4000, formaCode: 'dinheiro', motivo: 'Pagou o fiado', idempotencyKey: 'lim-quita' } });
  assert.equal(quita.status, 201, 'a dívida continua podendo ser paga');
  assert.equal(cli(cx.limite).credit_limit_cents, '1000');
});

test('limite de fiado: pedido antigo que chega de novo nunca reativa um limite revogado', async () => {
  const url = `/api/contas/cliente/${cx.revogado}/limite-fiado`;
  const mudar = (limiteCentavos, versaoLimite) => req(url, { actor: 'admin', method: 'POST', body: { limiteCentavos, versaoLimite } });
  const limite = () => cli(cx.revogado).credit_limit_cents;
  const recusar = async (motivo, ...pedidos) => {
    const antes = limite();
    for (const pedido of pedidos) assert.equal((await mudar(...pedido)).json.error?.code, 'LIMITE_JA_MUDOU', motivo + ': ' + pedido);
    assert.equal(limite(), antes);
  };

  // A gestão confirma "sem fiado"; um pedido de R$ 100 feito antes, da mesma tela, só chega depois.
  assert.equal((await mudar(0, 0)).status, 200);
  await recusar('atrasado', [10000, 0]);

  // Aplicado, revogado e repetido: o valor volta a ser o que o pedido viu, a versão não.
  assert.equal((await mudar(10000, 1)).status, 200);
  assert.equal((await mudar(0, 2)).status, 200);
  await recusar('repetido', [10000, 1], [30000, 2], [30000, 2]);
  assert.equal((await fechar('admin', cx.revogado, { carteira: { fiadoCentavos: 100 } })).json.error?.code, 'CREDIT_LIMIT_EXCEEDED');

  // Outro valor em vigor: nenhum dos anteriores passa por cima dele.
  assert.equal((await mudar(5000, 3)).status, 200);
  await recusar('com outro valor', [0, 0], [10000, 0], [10000, 1], [0, 2], [30000, 2]);
  const conta = await req(`/api/contas/cliente/${cx.revogado}`, { actor: 'admin' });
  assert.deepEqual([conta.json.data.credit_limit_cents, conta.json.data.credit_limit_version], ['5000', 4], 'a ficha recebe a versão junto do valor');
});

test('limite de fiado: só a gestão muda, com valor inteiro e sem negativo; o cadastro do cliente não é atalho', async () => {
  const url = `/api/contas/cliente/${SEM_LIMITE}/limite-fiado`;
  const pedido = { limiteCentavos: 10000, versaoLimite: 0 };
  for (const actor of ['recepcao', 'prof1']) assert.equal((await req(url, { actor, method: 'POST', body: pedido })).status, 403, actor);
  assert.equal((await req(url, { method: 'POST', body: pedido })).status, 401);
  for (const versaoLimite of [-1, 0.5, '0', null]) {
    assert.equal((await req(url, { actor: 'admin', method: 'POST', body: { ...pedido, versaoLimite } })).status, 422, 'versão ' + versaoLimite);
  }
  for (const limiteCentavos of [-1, 10.5, '10000', null, 100000001]) {
    assert.equal((await req(url, { actor: 'admin', method: 'POST', body: { ...pedido, limiteCentavos } })).status, 422, String(limiteCentavos));
  }
  assert.equal((await req(url, { actor: 'admin', method: 'POST', body: { limiteCentavos: 10000 } })).status, 422, 'sem a versão que a tela mostrava');
  assert.equal((await req(`/api/contas/cliente/${randomUUID()}/limite-fiado`, { actor: 'admin', method: 'POST', body: pedido })).status, 404);
  for (const campo of ['credit_limit_cents', 'creditLimitCents', 'limiteCentavos']) {
    const novo = await req('/api/clientes', { actor: 'recepcao', method: 'POST', body: { nome: 'Cliente ' + campo, [campo]: 10000 } });
    assert.ok(!Number(novo.json.data?.credit_limit_cents || 0), 'cadastro: ' + campo);
    const edita = await req(`/api/clientes/${SEM_LIMITE}`, { actor: 'recepcao', method: 'PATCH', body: { nome: 'Cliente', [campo]: 10000 } });
    assert.ok(!Number(edita.json.data?.credit_limit_cents || 0), 'edição: ' + campo);
  }
  assert.equal(cli(SEM_LIMITE).credit_limit_cents, '0');
});

test('limite de fiado: pedidos em laço da mesma pessoa param, sem travar outra', async () => {
  const url = `/api/contas/cliente/${SEM_LIMITE}/limite-fiado`;
  const pedir = actor => req(url, { actor, method: 'POST', body: { limiteCentavos: 0, versaoLimite: 0 } }).then(r => r.status);
  const respostas = [];
  for (let i = 0; i < 31; i++) respostas.push(await pedir('prof1'));
  assert.deepEqual([respostas[0], respostas.at(-1)], [403, 429]);
  assert.equal(await pedir('admin'), 200);
});

test('P0 #324: checkout de horário anônimo com crédito é uma venda e conclui o mesmo ID', async () => {
  const clienteId = cx.identificacao324;
  await depositar(clienteId, 6000);
  const ag = { id: randomUUID(), empresa_id: E1, unidade_id: U1, cliente_id: null, profissional_id: PROF,
    servico_id: CORTE, data: HOJE, horario: '09:00:00', status: 'confirmado' };
  (memDb.agendamentos ??= []).push(ag);
  const pedido = { clienteId, idempotencyKey: randomUUID(), agendamentoId: ag.id, itens: corte(),
    payments: [], carteira: { resgateCentavos: 6000 } };
  const prev = await req('/api/checkout/preview', { actor: 'admin', method: 'POST', body: pedido });
  assert.equal(prev.status, 200, JSON.stringify(prev.json));
  assert.equal(ag.cliente_id, null, 'preview não escreve');
  const antes = (memDb.comandos || []).length;
  const fechar324 = () => req('/api/checkout/close', { actor: 'admin', method: 'POST', body: pedido });
  const r = await fechar324();
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal(r.json.data.vinculoAgenda.aplicado, true);
  assert.equal(ag.cliente_id, clienteId);
  assert.equal(ag.status, 'concluido');
  assert.equal(memDb.comandos.length, antes + 1);
  assert.equal((await conta(clienteId)).credito, 0);
  const replay = await fechar324();
  assert.equal(replay.status, 201, JSON.stringify(replay.json));
  assert.equal(replay.json.data.saved.comandoId, r.json.data.saved.comandoId);
  assert.equal(memDb.comandos.length, antes + 1);
  assert.equal(doCliente(clienteId).filter(l => l.order_id === r.json.data.saved.comandoId).length, 1);
});

test('P0 #324: identificação não substitui titular, cruza unidade nem antecipa horário futuro', async () => {
  const clienteId = cx.identificacao324;
  const ag = { id: randomUUID(), empresa_id: E1, unidade_id: U1, cliente_id: cx.credito, profissional_id: PROF,
    servico_id: CORTE, data: HOJE, horario: '10:00:00', status: 'confirmado' };
  (memDb.agendamentos ??= []).push(ag);
  const pedido = { clienteId, idempotencyKey: randomUUID(), agendamentoId: ag.id, itens: corte(), payments: dinheiro(6000), carteira: null };
  const antes = (memDb.comandos || []).length;
  const enviar = () => req('/api/checkout/close', { actor: 'admin', method: 'POST', body: pedido });
  assert.equal((await enviar()).json.error.code, 'AGENDAMENTO_CLIENTE_ALTERADO');
  assert.equal(ag.cliente_id, cx.credito);
  ag.cliente_id = null; ag.unidade_id = U2;
  assert.equal((await enviar()).status, 403);
  ag.unidade_id = U1; ag.data = '2026-07-16';
  assert.equal((await enviar()).json.error.code, 'AGENDAMENTO_FUTURO');
  assert.equal(ag.cliente_id, null);
  assert.equal((memDb.comandos || []).length, antes);
});

test('cortesia em horário anônimo: identifica o cliente, conclui o mesmo horário e não cobra nada', async () => {
  const clienteId = cx.identificacao324;
  const ag = { id: randomUUID(), empresa_id: E1, unidade_id: U1, cliente_id: null, profissional_id: PROF,
    servico_id: CORTE, data: HOJE, horario: '11:00:00', status: 'confirmado' };
  (memDb.agendamentos ??= []).push(ag);
  const pedido = { clienteId, idempotencyKey: randomUUID(), agendamentoId: ag.id, itens: comAjuste(CORTESIA), payments: [], carteira: null };
  const fechar = () => req('/api/checkout/close', { actor: 'admin', method: 'POST', body: pedido });
  const r = await fechar();
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const id = r.json.data.saved.comandoId;
  assert.deepEqual([ag.cliente_id, ag.status, itensDe(id)[0].comissao_centavos], [clienteId, 'concluido', 0]);
  assert.equal(r.json.data.preview.totals.totalRecebidoCentavos, 0);
  assert.equal((await fechar()).json.data.saved.comandoId, id, 'repetir devolve a mesma venda');
});

test('327: identificação antes da cobrança mantém ID, autor, histórico e permite troca/desfazer protegidos', async () => {
  const ag = { id: randomUUID(), empresa_id: E1, unidade_id: U1, cliente_id: null, profissional_id: PROF,
    servico_id: CORTE, data: HOJE, horario: '11:00:00', status: 'confirmado', deposit_status: 'none' };
  (memDb.agendamentos ??= []).push(ag);
  const antes = (memDb.comandos || []).length;
  const url = `/api/agenda/${ag.id}/identificar-cliente`;
  const identificar = (clienteId, anteriorId = null, eventoId = null, chave = randomUUID(), actor = 'admin') =>
    req(url, { actor, method: 'POST', body: { clienteId, anteriorId, eventoId, chave } });
  const chave = randomUUID();
  const primeira = await identificar(CLI, null, null, chave);
  assert.equal(primeira.status, 200, JSON.stringify(primeira.json));
  assert.match(primeira.headers.get('ratelimit-policy') || '', /q=30; w=60/, 'a rota tem o limite explícito por ator');
  assert.equal(ag.cliente_id, CLI);
  assert.equal(ag.status, 'confirmado');
  const evento1 = primeira.json.data.eventoId;
  const replay = await identificar(CLI, null, null, chave);
  assert.equal(replay.status, 200);
  assert.equal(replay.json.data.eventoId, evento1);
  assert.equal((await identificar(CLI_SEM_FIADO)).status, 409, 'outro aparelho não pode substituir sem prova');
  assert.equal((await identificar(CLI_SEM_FIADO, CLI, evento1, randomUUID(), 'recepcao')).status, 409, 'outro ator não usa prova alheia');
  const segunda = await identificar(CLI_SEM_FIADO, CLI, evento1);
  assert.equal(segunda.status, 200, JSON.stringify(segunda.json));
  assert.equal(ag.cliente_id, CLI_SEM_FIADO);
  assert.equal((await identificar(null, CLI_SEM_FIADO, evento1)).status, 409, 'Desfazer antigo não altera escolha nova');
  const desfeita = await identificar(null, CLI_SEM_FIADO, segunda.json.data.eventoId);
  assert.equal(desfeita.status, 200);
  assert.equal(ag.cliente_id, null);
  assert.equal((await identificar(CLI, null, null, chave)).status, 409, 'retry antigo não ressuscita cliente desfeito');
  assert.equal((memDb.comandos || []).length, antes, 'identificar não cria venda');
  assert.equal(memDb.agendamento_eventos.filter(e => e.agendamento_id === ag.id && e.tipo === 'cliente_identificado').length, 3);
  const nova = await identificar(CLI_CONC);
  assert.equal(nova.status, 200);
  const pedido = { clienteId: CLI_CONC, idempotencyKey: randomUUID(), agendamentoId: ag.id, itens: corte(), payments: dinheiro(6000) };
  const venda = await req('/api/checkout/close', { actor: 'admin', method: 'POST', body: pedido });
  assert.equal(venda.status, 201, JSON.stringify(venda.json));
  assert.equal(ag.status, 'concluido');
  assert.equal(ag.cliente_id, CLI_CONC);
  assert.equal((await identificar(null, CLI_CONC, nova.json.data.eventoId)).status, 409, 'não altera horário vendido');
  assert.equal((await req('/api/checkout/close', { actor: 'admin', method: 'POST', body: pedido })).json.data.saved.comandoId, venda.json.data.saved.comandoId);
  assert.equal(memDb.comandos.length, antes + 1);
});


test('327: unidade, próprio, titular anterior, sinal, grupo e link não mudam por identificação da comanda', async () => {
  const ag = { id: randomUUID(), empresa_id: E1, unidade_id: U1, cliente_id: null, profissional_id: PROF2,
    servico_id: CORTE, data: HOJE, horario: '12:00:00', status: 'confirmado', deposit_status: 'none' };
  (memDb.agendamentos ??= []).push(ag);
  const enviar = (actor = 'admin') => req(`/api/agenda/${ag.id}/identificar-cliente`, { actor, method: 'POST', body: { clienteId: CLI, anteriorId: null, eventoId: null, chave: randomUUID() } });
  assert.equal((await enviar('prof1')).status, 403);
  ag.unidade_id = U2; assert.equal((await enviar()).status, 403); ag.unidade_id = U1;
  ag.cliente_id = CLI_SEM_FIADO; assert.equal((await enviar()).status, 409); ag.cliente_id = null;
  ag.deposit_status = 'pending'; assert.equal((await enviar()).status, 409); ag.deposit_status = 'none';
  ag.grupo_id = randomUUID(); assert.equal((await enviar()).status, 409); ag.grupo_id = null;
  (memDb.agendamento_acessos ??= []).push({ id: randomUUID(), empresa_id: E1, agendamento_id: ag.id, revogado_em: null });
  assert.equal((await enviar()).status, 409);
  assert.equal(ag.cliente_id, null);
  assert.equal(memDb.agendamento_eventos.filter(e => e.agendamento_id === ag.id).length, 0);
});
