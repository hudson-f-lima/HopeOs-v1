process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = 'gate-oportunidades';
process.env.APP_TIMEZONE = 'America/Sao_Paulo';

// Oportunidades de hoje (D-090, parte 1): motor puro + rota GET /api/insights/oportunidades.
// Hoje fixo = 2026-11-29. Contas feitas à mão (dias entre datas, calendário real):
//   Ana    shampoo 08-01, 08-31, 09-30  -> intervalos 30 e 30, mediana 30; última 09-30 -> 60 dias (>= 30): ENTRA (cliente)
//   Bia    shampoo 10-10, 11-09         -> intervalo 30; última 11-09 -> 20 dias (< 30): compra recente, NÃO entra
//   Carla  shampoo 07-01, 07-31         -> intervalo 30; sem agendamento hoje: NÃO entra em (a)
//   Joana  shampoo 08-01, 08-31         -> intervalo 30; agendamento de hoje CANCELADO: NÃO entra
//   Salão  shampoo: Ana, Bia, Carla, Joana têm >= 2 compras, todas com mediana 30 -> intervalo do salão = 30
//   Dora   shampoo 09-15 (1 compra)     -> usa o salão (30); 75 dias: ENTRA (salao). A 2ª compra dela está em comanda aberta e não conta
//   Eva    shampoo 11-20 (1 compra)     -> salão 30; 9 dias: NÃO entra
//   Fabi   shampoo 09-01 (1 compra), item estornado por inteiro -> sem compra: NÃO entra
//   Gabi   shampoo 09-01 qtd 2, estorno de 1 -> compra de pé; 89 dias: ENTRA (salao)
//   Hana   shampoo 09-01 e 10-01, a de 10-01 estornada -> 1 compra; 89 dias: ENTRA (salao), não (cliente)
//   Ivo    máscara 09-01 (1 compra, só ele) -> sem base no salão: NÃO entra. Ana também comprou 1 máscara: NÃO entra
//   Ana    comprou 2x um produto inativo (30 dias de intervalo) -> NÃO entra
// Ordem por horário: Ana 09:00, Dora 11:00, Gabi 12:00, Hana 13:00. Soma com preço 8000: 4 x 8000 = 32000.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { before, after, test } = require('node:test');
const clock = require('../src/config/clock');
const { setAuthProvider } = require('../src/auth/provider');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { createAppError } = require('../src/errors');
const { computeOportunidadesHoje } = require('../src/engines/insights/oportunidades');
const { app } = require('../src/app');

const HOJE = '2026-11-29';
const clientes = ['Ana', 'Bia', 'Carla', 'Joana', 'Dora', 'Eva', 'Fabi', 'Gabi', 'Hana', 'Ivo', 'Klara', 'Lia', 'Mia']
  .map(nome => ({ id: nome.toLowerCase(), nome, whatsapp: `1190000${nome.length}` }));
const produtos = [
  { id: 'p-shampoo', nome: 'Shampoo', ativo: true, preco_venda_centavos: 8000 },
  { id: 'p-mascara', nome: 'Máscara', ativo: true, preco_venda_centavos: 12000 },
  { id: 'p-antigo', nome: 'Linha antiga', ativo: false, preco_venda_centavos: 5000 }
];

let seq = 0;
const comandos = [];
const comandoItens = [];
function compra(cliente, produto, data, { qtd = 1, status = 'fechado' } = {}) {
  seq += 1;
  const comando = { id: `cmd-${seq}`, cliente_id: cliente, data, status };
  const item = { id: `it-${seq}`, comando_id: comando.id, tipo: 'produto', produto_id: produto, quantidade: qtd };
  comandos.push(comando); comandoItens.push(item);
  return item;
}
compra('ana', 'p-shampoo', '2026-08-01'); compra('ana', 'p-shampoo', '2026-08-31'); compra('ana', 'p-shampoo', '2026-09-30');
compra('ana', 'p-mascara', '2026-09-01');
compra('ana', 'p-antigo', '2026-08-01'); compra('ana', 'p-antigo', '2026-08-31');
compra('bia', 'p-shampoo', '2026-10-10'); compra('bia', 'p-shampoo', '2026-11-09');
compra('carla', 'p-shampoo', '2026-07-01'); compra('carla', 'p-shampoo', '2026-07-31');
compra('joana', 'p-shampoo', '2026-08-01'); compra('joana', 'p-shampoo', '2026-08-31');
compra('dora', 'p-shampoo', '2026-09-15'); compra('dora', 'p-shampoo', '2026-10-15', { status: 'aberta' });
compra('eva', 'p-shampoo', '2026-11-20');
const itemFabi = compra('fabi', 'p-shampoo', '2026-09-01');
const itemGabi = compra('gabi', 'p-shampoo', '2026-09-01', { qtd: 2 });
compra('hana', 'p-shampoo', '2026-09-01'); const itemHana = compra('hana', 'p-shampoo', '2026-10-01');
compra('ivo', 'p-mascara', '2026-09-01');
const estornoItens = [
  { comando_item_id: itemFabi.id, quantidade: 1 },
  { comando_item_id: itemGabi.id, quantidade: 1 },
  { comando_item_id: itemHana.id, quantidade: 1 }
];
const ag = (cliente, horario, status = 'agendado', data = HOJE) => ({ id: `ag-${cliente}-${data}`, cliente_id: cliente, profissional_id: 'prof-paula', profissional_nome: 'Paula', data, horario: `${horario}:00`, status });
const agendamentosHoje = [
  ag('ana', '09:00'), ag('bia', '10:00'), ag('dora', '11:00'), ag('eva', '11:30'), ag('fabi', '11:45'), ag('gabi', '12:00'),
  ag('hana', '13:00'), ag('ivo', '14:00'), ag('joana', '15:00', 'cancelado')
];
const quemChamar = [
  { clienteId: 'carla', nome: 'Carla', whatsapp: '11911111111', diasDesdeUltima: 120, intervaloMedianoDias: 30, risco: 'critico', valor180dCentavos: 30000, prioridade: 90000 },
  { clienteId: 'dora', nome: 'Dora', whatsapp: '11922222222', diasDesdeUltima: 75, intervaloMedianoDias: 30, risco: 'alto', valor180dCentavos: 10000, prioridade: 20000 },
  { clienteId: 'klara', nome: 'Klara', whatsapp: '11933333333', diasDesdeUltima: 80, intervaloMedianoDias: 30, risco: 'alto', valor180dCentavos: 10000, prioridade: 20000 },
  { clienteId: 'lia', nome: 'Lia', whatsapp: null, diasDesdeUltima: 70, intervaloMedianoDias: 30, risco: 'atencao', valor180dCentavos: 10000, prioridade: 10000 },
  { clienteId: 'mia', nome: 'Mia', whatsapp: '11944444444', diasDesdeUltima: 65, intervaloMedianoDias: 30, risco: 'atencao', valor180dCentavos: 10000, prioridade: 10000 }
];
const agendamentosFuturos = [
  ...agendamentosHoje,
  ag('klara', '10:00', 'agendado', '2026-12-03'),
  ag('mia', '10:00', 'cancelado', '2026-12-04')
];

const entrada = (extra = {}) => ({
  clientes, comandos, comandoItens, estornoItens, agendamentosHoje, agendamentosFuturos, quemChamar, produtos, hoje: HOJE, ...extra
});

test('O01 recompra: só entra quem vem hoje, vencido, com compra não estornada; intervalo do cliente ou do salão', () => {
  const { recompra } = computeOportunidadesHoje(entrada({ financeiro: true }));
  assert.deepEqual(recompra.map(r => [r.clienteNome, r.horario, r.produtoId, r.diasDesdeUltimaCompra, r.intervaloDias, r.origemIntervalo]), [
    ['Ana', '09:00', 'p-shampoo', 60, 30, 'cliente'],
    ['Dora', '11:00', 'p-shampoo', 75, 30, 'salao'],
    ['Gabi', '12:00', 'p-shampoo', 89, 30, 'salao'],
    ['Hana', '13:00', 'p-shampoo', 89, 30, 'salao']
  ]);
  assert.equal(recompra[0].profissionalNome, 'Paula');
  assert.equal(recompra[0].profissionalId, 'prof-paula');
  const nomes = recompra.map(r => r.clienteNome);
  assert.ok(!nomes.includes('Carla'), 'sem agendamento hoje não entra');
  assert.ok(!nomes.includes('Bia') && !nomes.includes('Eva'), 'compra recente não entra');
  assert.ok(!nomes.includes('Joana'), 'agendamento cancelado não conta');
  assert.ok(!nomes.includes('Fabi'), 'compra estornada por inteiro não conta');
  assert.ok(!nomes.includes('Ivo'), 'sem base no salão o produto não entra');
});

test('O02 estorno: parcial deixa a compra de pé; total tira a compra e muda a base do intervalo', () => {
  const { recompra } = computeOportunidadesHoje(entrada());
  assert.ok(recompra.some(r => r.clienteNome === 'Gabi'), 'estorno parcial (1 de 2) mantém a compra');
  const hana = recompra.find(r => r.clienteNome === 'Hana');
  assert.equal(hana.origemIntervalo, 'salao', 'a compra estornada de 10-01 não gera intervalo próprio');
  assert.ok(!recompra.some(r => r.clienteNome === 'Fabi'));
});

test('O03 sem base: 1 cliente com 2 compras não forma intervalo do salão; máscara de Ana não entra; produto inativo não entra', () => {
  const { recompra } = computeOportunidadesHoje(entrada());
  assert.ok(!recompra.some(r => r.produtoId === 'p-mascara'));
  assert.ok(!recompra.some(r => r.produtoId === 'p-antigo'));
  // Só Ana e Bia com 2+ compras (2 clientes < 3): Dora (1 compra) fica sem intervalo.
  const so2 = computeOportunidadesHoje(entrada({
    comandos: comandos.filter(c => !['carla', 'joana'].includes(c.cliente_id)),
    comandoItens: comandoItens.filter(i => !comandos.find(c => c.id === i.comando_id && ['carla', 'joana'].includes(c.cliente_id)))
  })).recompra;
  assert.deepEqual(so2.map(r => r.clienteNome), ['Ana'], 'com 2 clientes na base, só quem tem intervalo próprio entra');
});

test('O04 sem financeiro: nem preço nem soma; com financeiro: preço atual e soma estimada marcada', () => {
  const sem = computeOportunidadesHoje(entrada());
  sem.recompra.forEach(r => assert.ok(!('precoAtualCentavos' in r)));
  assert.ok(!('somaEstimadaCentavos' in sem) && !('estimativa' in sem));
  sem.semHorario.forEach(r => { assert.ok(!('valor180dCentavos' in r)); assert.ok(!('prioridade' in r)); });
  const com = computeOportunidadesHoje(entrada({ financeiro: true }));
  com.recompra.forEach(r => assert.equal(r.precoAtualCentavos, 8000));
  assert.equal(com.somaEstimadaCentavos, 32000);
  assert.equal(com.estimativa, true);
  assert.equal(com.semHorario[0].prioridade, 90000);
});

test('O05 sem horário: exclui quem tem horário de hoje em diante (cancelado não vale); WhatsApp só com contato; ordem recebida', () => {
  const sem = computeOportunidadesHoje(entrada());
  assert.deepEqual(sem.semHorario.map(r => r.clienteId), ['carla', 'lia', 'mia'], 'Dora (hoje) e Klara (dia 03) saem; Mia tem só um cancelado');
  sem.semHorario.forEach(r => assert.ok(!('whatsapp' in r), 'sem contato não há WhatsApp'));
  const com = computeOportunidadesHoje(entrada({ contato: true }));
  assert.deepEqual(com.semHorario.map(r => r.whatsapp), ['11911111111', null, '11944444444']);
  assert.deepEqual(com.semHorario[0], {
    clienteId: 'carla', nome: 'Carla', whatsapp: '11911111111', diasDesdeUltima: 120, intervaloMedianoDias: 30, risco: 'critico'
  });
});

test('O06 entradas vazias: duas listas vazias, sem estourar', () => {
  assert.deepEqual(computeOportunidadesHoje({ hoje: HOJE }), { hoje: HOJE, recompra: [], semHorario: [], insights: [] });
});

// ---------------------------------------------------------------- rota (RBAC, tenant, valores, contato)
const empresa = 'f2000000-0000-4000-8000-000000000001';
const outraEmpresa = 'f2000000-0000-4000-8000-000000000002';
const unidade = 'f2000000-0000-4000-8000-000000000003';
const roles = ['admin', 'gestor', 'recepcao', 'profissional'];
const usuarios = roles.map((papel, i) => ({ id: `a2000000-0000-4000-8000-00000000000${i + 1}`, email: `${papel}@example.invalid`, nome: papel, ativo: true }));
const memberships = roles.map((papel, i) => ({
  id: `b2000000-0000-4000-8000-00000000000${i + 1}`, empresa_id: empresa, user_id: usuarios[i].id, status: 'ativo', role: papel, permissoes_extras: []
}));

// Rota: Ana vem hoje e o shampoo dela (3 compras, intervalo 30, última há 60 dias) venceu; Carla atrasada sem horário.
// O outro salão tem a mesma situação e não pode aparecer.
function semearRota() {
  const E = empresa; const O = outraEmpresa;
  const cmd = (id, cli, data, emp, valor = 10000) => ({ id, empresa_id: emp, cliente_id: cli, data, hora: '10:00:00', status: 'fechado', total_recebido_centavos: valor });
  installMemoryBackend({
    empresas: [{ id: E }, { id: O }],
    clientes: [
      { id: 'r-ana', empresa_id: E, nome: 'Ana', whatsapp: '11900000001' },
      { id: 'r-carla', empresa_id: E, nome: 'Carla', whatsapp: '11900000002' },
      { id: 'r-outra', empresa_id: O, nome: 'Outra', whatsapp: '11900000003' }
    ],
    profissionais: [{ id: 'r-paula', empresa_id: E, nome: 'Paula' }, { id: 'r-outra-prof', empresa_id: O, nome: 'Outra Prof' }],
    produtos: [
      { id: 'r-shampoo', empresa_id: E, nome: 'Shampoo', ativo: true, preco_venda_centavos: 8000 },
      { id: 'r-shampoo-o', empresa_id: O, nome: 'Shampoo do outro', ativo: true, preco_venda_centavos: 9900 }
    ],
    comandos: [
      cmd('r1', 'r-ana', '2026-08-01', E), cmd('r2', 'r-ana', '2026-08-31', E), cmd('r3', 'r-ana', '2026-09-30', E),
      cmd('r4', 'r-carla', '2026-09-01', E), cmd('r5', 'r-carla', '2026-09-08', E), cmd('r6', 'r-carla', '2026-09-15', E), cmd('r7', 'r-carla', '2026-09-22', E),
      cmd('o1', 'r-outra', '2026-08-01', O), cmd('o2', 'r-outra', '2026-08-31', O), cmd('o3', 'r-outra', '2026-09-30', O)
    ],
    comando_itens: [
      { id: 'ri1', empresa_id: E, comando_id: 'r1', tipo: 'produto', produto_id: 'r-shampoo', quantidade: 1 },
      { id: 'ri2', empresa_id: E, comando_id: 'r2', tipo: 'produto', produto_id: 'r-shampoo', quantidade: 1 },
      { id: 'ri3', empresa_id: E, comando_id: 'r3', tipo: 'produto', produto_id: 'r-shampoo', quantidade: 1 },
      { id: 'oi1', empresa_id: O, comando_id: 'o1', tipo: 'produto', produto_id: 'r-shampoo-o', quantidade: 1 },
      { id: 'oi2', empresa_id: O, comando_id: 'o2', tipo: 'produto', produto_id: 'r-shampoo-o', quantidade: 1 },
      { id: 'oi3', empresa_id: O, comando_id: 'o3', tipo: 'produto', produto_id: 'r-shampoo-o', quantidade: 1 }
    ],
    comanda_estorno_itens: [],
    agendamentos: [
      { id: 'ra1', empresa_id: E, cliente_id: 'r-ana', profissional_id: 'r-paula', data: HOJE, horario: '09:00:00', status: 'agendado' },
      { id: 'ro1', empresa_id: O, cliente_id: 'r-outra', profissional_id: 'r-outra-prof', data: HOJE, horario: '08:00:00', status: 'agendado' }
    ]
  });
}

let servidor;
let base;
before(async () => {
  clock.definirRelogio(() => new Date('2026-11-29T15:00:00Z'));
  setIdentityStore(createMemoryIdentityStore({
    app_users: usuarios, empresa_memberships: memberships,
    unidades: [{ id: unidade, empresa_id: empresa, nome: 'Unidade', ativo: true }],
    membership_units: memberships.map(m => ({ membership_id: m.id, unit_id: unidade }))
  }));
  setAuthProvider({
    async getUser(token) {
      const i = roles.indexOf(token.split('.')[1]);
      if (i === -1) throw createAppError('UNAUTHENTICATED', 'Sessão inválida.', 401);
      return usuarios[i];
    }
  });
  servidor = app.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  base = `http://127.0.0.1:${servidor.address().port}/api/insights/oportunidades`;
});
after(async () => {
  clock.definirRelogio();
  if (servidor) await new Promise((resolve, reject) => servidor.close(err => err ? reject(err) : resolve()));
});

async function consultar(papel, query = '') {
  const headers = papel ? { authorization: `Bearer h.${papel}.s` } : {};
  const resposta = await fetch(base + query, { headers });
  return { status: resposta.status, ...(await resposta.json()) };
}

test('O07 rota: recepção vê o operacional e o WhatsApp, sem preço nem soma; empresa_id da query é ignorado', async () => {
  semearRota();
  const r = await consultar('recepcao', `?empresa_id=${outraEmpresa}&financeiro=true`);
  assert.equal(r.status, 200);
  // P5 (D-108): o contrato único vem ao lado; para a recepção, sem chave de valor nenhuma.
  const { insights, ...semInsights } = r.data;
  assert.deepEqual(insights.map(i => [i.id, i.tipo, i.acao.tipo, i.urgencia.nivel, i.confianca.nivel]), [
    ['chamar:r-carla@' + HOJE, 'chamar', 'contato', 'media', 'media'],
    ['recompra:r-ana:r-shampoo@' + HOJE, 'recompra', 'navegar', 'info', 'alta']
  ]);
  assert.ok(!/centavos|preco|valor180/i.test(JSON.stringify(insights)), 'sem valor para a recepção');
  assert.deepEqual(semInsights, {
    hoje: HOJE,
    recompra: [{
      clienteId: 'r-ana', clienteNome: 'Ana', horario: '09:00', profissionalId: 'r-paula', profissionalNome: 'Paula',
      produtoId: 'r-shampoo', produtoNome: 'Shampoo', diasDesdeUltimaCompra: 60, intervaloDias: 30, origemIntervalo: 'cliente'
    }],
    semHorario: [{
      clienteId: 'r-carla', nome: 'Carla', whatsapp: '11900000002', diasDesdeUltima: 68, intervaloMedianoDias: 7, risco: 'critico'
    }]
  });
});

test('O08 rota: admin e gestor veem preço atual e soma estimada; resposta idêntica', async () => {
  semearRota();
  const admin = await consultar('admin');
  assert.equal(admin.status, 200);
  assert.equal(admin.data.recompra[0].precoAtualCentavos, 8000);
  assert.equal(admin.data.somaEstimadaCentavos, 8000);
  assert.equal(admin.data.estimativa, true);
  assert.equal(admin.data.semHorario[0].whatsapp, '11900000002');
  assert.ok(admin.data.semHorario[0].prioridade > 0);
  assert.deepEqual(await consultar('gestor'), admin);
});

test('O09 rota: sem token 401; profissional 403 INSUFFICIENT_ROLE', async () => {
  assert.equal((await consultar()).status, 401);
  const p = await consultar('profissional');
  assert.equal(p.status, 403);
  assert.equal(p.error.code, 'INSUFFICIENT_ROLE');
});
