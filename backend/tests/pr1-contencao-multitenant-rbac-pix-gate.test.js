// HTTP real com identidade, repositório e ledger em memória.
process.env.APP_TIMEZONE = 'America/Sao_Paulo';
process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = 'pr1-fixture';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test, before, after } = require('node:test');
const { app } = require('../src/app');
const clock = require('../src/config/clock');
const { setAuthProvider } = require('../src/auth/provider');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { configurarFluxoFinanceiro } = require('../src/services/configurarFluxoFinanceiro');
const { MemoryFlowStore } = require('../src/repositories/FlowStore');
const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');

const E = randomUUID();
const ES = randomUUID();
const A = randomUUID();
const B = randomUUID();
const U = randomUUID();
const PA = randomUUID();
const PB = randomUUID();
const PS = randomUUID();
const PT = randomUUID();
const AG_A = randomUUID();
const AG_B = randomUUID();
const AGENDA_VENDA_B = randomUUID();
const AG_ABERTA = randomUUID();
const SERV = randomUUID();
const CARGO = randomUUID();
const VENDAS_LEGADAS = [randomUUID(), randomUUID()];
const CA = randomUUID();
const CB = randomUUID();
const CLIENTE = randomUUID();
const CLIENTE_CHECKOUT = randomUUID();
const VAZIA = randomUUID();
const MISTA = randomUUID();
const PLANO = randomUUID();
const ASSINATURA = randomUUID();
const USO_PROPRIO = randomUUID();
const ITEM_A = randomUUID();
const DIA = '2026-07-22';

const unidades = [[A,E],[B,E],[U,ES]].map(([id, empresa_id]) => ({ id, empresa_id, ativo: true }));
const empresas = [E, ES].map(id => ({ id, ativo: true }));
const profissionais = [[PA,E],[PB,E],[PS,ES],[PT,ES]].map(([id, empresa_id]) => ({
  id, empresa_id, ativo: true, nome: 'Profissional', modelo_comissao: 'bruto_salao', horario: {}, overrides: {},
  ...(id === PA ? { chave_pix: 'repasse@example.test', email: 'interna@example.test' } : {})
}));
const perfis = {
  admin: { role: 'admin', empresa_id: E },
  filialA: { role: 'recepcao', empresa_id: E, unidade: A, permissoes_extras: ['painel:financeiro'] },
  filialB: { role: 'recepcao', empresa_id: E, unidade: B, permissoes_extras: ['painel:financeiro', 'comanda:estornar'] },
  editor: { role: 'recepcao', empresa_id: E, unidade: A, permissoes_extras: ['catalogo:editar'] },
  gestor: { role: 'gestor', empresa_id: ES, profissional_id: PS },
  autorizado: { role: 'gestor', empresa_id: ES, profissional_id: PS, permissoes_extras: ['financeiro:proprio'] }
};
const memberships = Object.entries(perfis).map(([token, { unidade, ...dados }]) => ({
  ...dados, token, unidade, id: randomUUID(), user_id: randomUUID(), status: 'ativo'
}));
const sale = (id, raw, cliente_id = null) => ({
  id, empresa_id: E, cliente_id, status: 'fechado', data: DIA, itens_liquidos_centavos: 1000, total_recebido_centavos: 1000,
  snapshot: { request: { raw } }
});
const agenda = (id, unidade_id, cliente_id, status) => ({
  id, empresa_id: E, unidade_id, cliente_id, status, data: DIA, horario: '14:00', profissional_id: unidade_id === A ? PA : PB
});

let db, store, server, base;
let estornosChamados = 0;
let escritasLedger = 0;
before(async () => {
  clock.definirRelogio(() => new Date(DIA + 'T15:00:00Z'));
  setAuthProvider({ async getUser(token) { return { id: memberships.find(m => token === 'h.' + m.token + '.s')?.user_id }; } });
  setIdentityStore(createMemoryIdentityStore({
    empresas, unidades,
    app_users: memberships.map(({ user_id }) => ({ id: user_id, ativo: true })),
    empresa_memberships: memberships,
    membership_units: memberships.filter(m => m.unidade).map(m => ({ membership_id: m.id, unit_id: m.unidade }))
  }));
  db = installMemoryBackend({
    empresas, unidades, profissionais,
    cargos: [{ id: CARGO, empresa_id: E, nome: 'Cargo de teste', comissao_pct: 70, ativo: true }],
    servicos: [{ id: SERV, empresa_id: E, nome: 'Corte', valor_centavos: 6000, duracao_min: 30, comissao_pct: 40, ativo: true }],
    profissional_servicos: [{ empresa_id: E, profissional_id: PA, servico_id: SERV }],
    formas_pagamento: [{ empresa_id: E, code: 'pix', label: 'Pix', taxa_pct: 0, taxa_fixa_centavos: 0, dias_recebimento: 0, ativo: true }],
    clientes: [CLIENTE, CLIENTE_CHECKOUT].map(id => ({ id, empresa_id: E, nome: 'Cadastro global', ativo: true })),
    agendamentos: [
      agenda(AG_A, A, null, 'concluido'),
      agenda(AG_B, B, CLIENTE, 'agendado'),
      agenda(AGENDA_VENDA_B, B, CLIENTE, 'concluido'),
      { ...agenda(AG_ABERTA, A, CLIENTE_CHECKOUT, 'em_atendimento'), servico_id: SERV, duracao_min: 30 }
    ],
    comandos: [
      sale(CA, { agendamentoId: AG_A }),
      sale(CB, { agendamentoId: AGENDA_VENDA_B }, CLIENTE),
      sale(MISTA, { agendamentoIds: [AG_A, AGENDA_VENDA_B] }),
      sale(VAZIA, {}),
      ...VENDAS_LEGADAS.map(id => ({ ...sale(id, {}), empresa_id: ES, produtos_liquidos_centavos: 1000 }))
    ],
    comando_itens: [
      { id: ITEM_A, comando_id: CA, empresa_id: E, tipo: 'servico', profissional_id: PA,
        quantidade: 1, valor_liquido_centavos: 1000, comissao_centavos: 500, receita_empresa_centavos: 500 },
      ...VENDAS_LEGADAS.map(comando_id => ({ id: randomUUID(), comando_id, empresa_id: ES, tipo: 'produto',
        quantidade: 1, valor_liquido_centavos: 1000, comissao_centavos: 0, receita_empresa_centavos: 1000 }))
    ],
    comando_pagamentos: [
      { id: randomUUID(), empresa_id: E, comando_id: CA, forma_code: 'pix', valor_centavos: 1000 },
      ...VENDAS_LEGADAS.map(comando_id => ({ id: randomUUID(), comando_id, empresa_id: ES, forma_code: 'pix', valor_centavos: 1000 }))
    ],
    assinatura_planos: [{ id: PLANO, empresa_id: ES, periodicidade: 'mensal', comissao_regra: 'rateio', comissao_percentual: 50 }],
    assinaturas: [{ id: ASSINATURA, empresa_id: ES, plano_id: PLANO, cliente_id: randomUUID(), inicio: '2026-06-01', status: 'ativa' }],
    assinatura_cobrancas: [{ id: randomUUID(), empresa_id: ES, assinatura_id: ASSINATURA, ciclo_inicio: '2026-06-01',
      estado: 'paga', pago_em: '2026-06-01T12:00:00Z', valor_centavos: 12000, forma: 'pix',
      comissao_regra: 'rateio', comissao_percentual: 50, taxa_pct: 0, taxa_fixa_centavos: 0 }],
    assinatura_usos: [[USO_PROPRIO, PS], [randomUUID(), PT]].map(([id, profissional_id]) => ({
      id, profissional_id, empresa_id: ES, assinatura_id: ASSINATURA, tipo: 'coberto',
      ciclo_inicio: '2026-06-01', data: '2026-06-15', valor_tabela_centavos: 5000
    })),
    assinatura_usos_estornos: []
  });
  store = new MemoryFlowStore({ empresas, unidades, profissionais,
    professional_wallet_ledger: [{ id: randomUUID(), empresa_id: E, unidade_id: A, professional_id: PA,
      source_type: 'comando_item', source_id: ITEM_A, idempotency_key: 'eco-comm:' + CA + ':' + ITEM_A,
      tax_classification: 'partner_quota', gross_cents: '500', net_cents: '500', status: 'posted' }]
  });
  configurarFluxoFinanceiro(app, { store, adapters: {} });
  const profAccount = app.locals.onda05.professionalAccount;
  const post = profAccount.postLedgerEntry.bind(profAccount);
  profAccount.postLedgerEntry = (...args) => { escritasLedger++; return post(...args); };
  const original = SupabaseRepository.prototype.estornarComanda;
  SupabaseRepository.prototype.estornarComanda = function (...args) {
    estornosChamados++;
    return original.apply(this, args);
  };
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port + '/api';
});
after(async () => { if (server) await new Promise(resolve => server.close(resolve)); });

async function req(path, actor, method = 'GET', body, headers = {}) {
  const r = await fetch(base + path, {
    method, headers: { authorization: 'Bearer h.' + actor + '.s', 'content-type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: r.status, json: await r.json() };
}

test('BUG-03 estorno de outra unidade e origem indeterminada são recusados antes da RPC', async () => {
  const usar = (id, actor) => req('/comandas/' + id + '/estorno', actor, 'POST', {
    tipo: 'total', idempotencyKey: randomUUID(), motivoCodigo: 'outro', motivo: 'Controle sintético do escopo'
  });
  const estado = () => structuredClone([db.caixa_movimentos, db.comanda_estornos, store.state]);
  const antes = estado();
  assert.equal((await usar(CA, 'filialB')).status, 404);
  for (const id of [MISTA, VAZIA]) {
    const r = await usar(id, 'admin');
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, 'COMANDA_UNIDADE_INDETERMINADA');
  }
  assert.equal(estornosChamados, 0);
  assert.deepEqual(estado(), antes);
  assert.equal((await usar(CA, 'admin')).status, 201, 'origem comprovada dispensa seleção de unidade');
  const compensacao = store.state.professional_wallet_ledger.find(r => r.source_type === 'comanda_estorno_item');
  assert.equal(compensacao?.unidade_id, A);
  assert.equal(compensacao.net_cents, '-500');
});

test('046 preview e fechamento recusam grupo multiunidade antes de gravar', async () => {
  const ids = [randomUUID(), randomUUID()];
  db.agendamentos.push(...ids.map((id, i) => ({
    ...agenda(id, i ? B : A, CLIENTE_CHECKOUT, 'em_atendimento'), servico_id: SERV
  })));
  const antes = structuredClone([db.agendamentos, db.comandos, db.caixa_movimentos, store.state]);
  for (const acao of ['preview', 'close']) {
    const resposta = await req('/checkout/' + acao, 'admin', 'POST', {
      clienteId: CLIENTE_CHECKOUT, agendamentoIds: ids, idempotencyKey: randomUUID(),
      itens: [{ tipo: 'servico', servicoId: SERV, profissionalId: PA }],
      payments: [{ formaCode: 'pix', valorCentavos: 6000 }]
    });
    assert.equal(resposta.status, 409, JSON.stringify(resposta.json));
    assert.equal(resposta.json.error.code, 'AGENDAMENTO_ESCOPO_INVALIDO');
  }
  assert.deepEqual([db.agendamentos, db.comandos, db.caixa_movimentos, store.state], antes);
  db.agendamentos = db.agendamentos.filter(a => !ids.includes(a.id));
});

test('RT-01 checkout sem sinal respeita a unidade autorizada e selecionada antes de escrever', async () => {
  const fechar = (actor, unidade) => req('/checkout/close', actor, 'POST', {
    clienteId: CLIENTE_CHECKOUT, agendamentoId: AG_ABERTA, idempotencyKey: randomUUID(),
    itens: [{ tipo: 'servico', servicoId: SERV, profissionalId: PA }],
    payments: [{ formaCode: 'pix', valorCentavos: 6000 }]
  }, { 'X-Unidade-Id': unidade });
  const estado = () => structuredClone([
    db.comandos, db.comando_itens, db.comando_pagamentos, db.agendamentos,
    db.agendamento_eventos, db.caixa_movimentos, store.state
  ]);
  const antes = estado();
  for (const actor of ['filialB', 'admin']) {
    const r = await fechar(actor, B);
    assert.equal(r.status, 403);
    assert.equal(r.json.error.code, 'UNIT_NOT_AUTHORIZED');
    assert.deepEqual(estado(), antes);
  }
  const autorizado = await fechar('filialA', A);
  assert.equal(autorizado.status, 201, JSON.stringify(autorizado.json));
  assert.equal(db.agendamentos.find(a => a.id === AG_ABERTA).status, 'concluido');
  assert.ok(store.state.professional_wallet_ledger.some(r => r.unidade_id === A && r.net_cents === '2400'));
});

test('RT-02 estorno de produto legado sem origem segue na única unidade ativa com e sem Onda05', async () => {
  const onda05 = app.locals.onda05;
  try {
    for (const [index, id] of VENDAS_LEGADAS.entries()) {
      if (index === 1) delete app.locals.onda05;
      const r = await req('/comandas/' + id + '/estorno', 'gestor', 'POST', {
        tipo: 'total', idempotencyKey: randomUUID(), motivoCodigo: 'outro', motivo: 'Controle sintético do escopo'
      });
      assert.equal(r.status, 201, JSON.stringify(r.json));
      assert.ok(db.comanda_estornos.some(e => e.comando_id === id));
    }
  } finally {
    app.locals.onda05 = onda05;
  }
});

test('BUG-17 editor altera nome e preserva Pix e e-mail. Escrita sensível e máscara são recusadas', async () => {
  const p = '/profissionais/' + PA;
  const editar = (actor, campos) => req(p, actor, 'PATCH', campos);
  assert.equal((await editar('editor', { nome: 'Outro nome' })).status, 200);
  for (const [actor, patch, status] of [
    ['editor', { email: null }, 403],
    ['editor', { chave_pix: 'outro@example.test' }, 403],
    ['admin', { chavePix: '****test' }, 422],
    ['admin', { cpf_cnpj: '***.***.***-00' }, 422]
  ]) assert.equal((await editar(actor, patch)).status, status);
  const original = db.profissionais.find(p => p.id === PA);
  assert.equal(original.chave_pix, 'repasse@example.test');
  assert.equal(original.email, 'interna@example.test');
  assert.equal((await editar('admin', { chavePix: 'alterado@example.test' })).status, 200);
});

test('BUG-17 RBAC cobre comissão, cargo e criação com campos sensíveis', async () => {
  const patch = '/profissionais/' + PA;
  const antes = structuredClone(db.profissionais);
  for (const campo of [{ comissao_pct: 70 }, { comissaoPct: 70 }, { cargo_id: CARGO }, { cargoId: CARGO }]) {
    const r = await req(patch, 'editor', 'PATCH', campo);
    assert.equal(r.status, 403);
    assert.equal(r.json.error.code, 'PROFESSIONAL_SENSITIVE_FIELDS_FORBIDDEN');
  }
  for (const campo of [
    { chave_pix: 'nova@example.test' }, { cpfCnpj: '52998224725' },
    { modelo_comissao: 'dividido' }, { comissaoPct: 70 }, { cargo_id: CARGO }
  ]) {
    const r = await req('/profissionais', 'editor', 'POST', { nome: 'Cadastro de teste', ...campo });
    assert.equal(r.status, 403);
    assert.equal(r.json.error.code, 'PROFESSIONAL_SENSITIVE_FIELDS_FORBIDDEN');
  }
  assert.deepEqual(db.profissionais, antes);
  const cadastro = await req('/profissionais', 'editor', 'POST', { nome: 'Cadastro sem dados financeiros' });
  assert.equal(cadastro.status, 201);
  assert.equal(cadastro.json.data.modelo_comissao, 'bruto_salao');
  assert.equal((await req(patch, 'admin', 'PATCH', { cargoId: CARGO, modeloComissao: 'dividido' })).status, 200);
  assert.equal((await req(patch, 'admin', 'PATCH', { comissaoPct: 70 })).status, 422);
});

test('BUG-16 Ficha preserva cadastro global e limita visitas e totais à unidade', async () => {
  const p = '/clientes/' + CLIENTE + '/ficha';
  const r = await req(p, 'filialA');
  assert.equal(r.status, 200);
  const dados = r.json.data;
  assert.equal(dados.cliente.id, CLIENTE);
  assert.equal(dados.proximoAgendamento, null);
  assert.equal(dados.financeiro.totalComandas, 0);
  assert.equal(dados.financeiro.totalGastoCentavos, 0);
  assert.equal(JSON.stringify(dados).includes(AGENDA_VENDA_B), false);
  const autorizado = (await req(p, 'filialB')).json.data;
  assert.equal(autorizado.proximoAgendamento.id, AG_B);
  assert.equal(autorizado.financeiro.totalComandas, 1);
});

test('BUG-15 sincronização autoriza o plano todo antes de escrever, inclusive quem saiu do rateio', async () => {
  const sync = actor => req('/contas/equipe/assinaturas/sincronizar', actor, 'POST', { idempotencyKey: randomUUID() });
  const assertBloqueado = async () => {
    const antes = structuredClone(store.state);
    const escritas = escritasLedger;
    const r = await sync('gestor');
    assert.equal(r.status, 403);
    assert.equal(r.json.error.code, 'OWN_MONEY_FORBIDDEN');
    assert.equal(escritasLedger, escritas);
    assert.deepEqual(store.state, antes);
  };
  await assertBloqueado();
  assert.equal((await sync('autorizado')).status, 201);
  db.assinatura_usos_estornos.push({ id: randomUUID(), empresa_id: ES, uso_id: USO_PROPRIO });
  await assertBloqueado();
  assert.equal((await sync('autorizado')).status, 201);
  assert.ok(store.state.professional_wallet_ledger.some(r => r.professional_id === PS && r.net_cents === '-3000'));
});
