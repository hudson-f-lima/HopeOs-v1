// Comandas por período Gate (D-082): GET /api/comandas com `data` (um dia, como antes) ou `inicio`/`fim`.
// HTTP real contra o app; banco e identidade em memória. Hoje = 2026-11-26.
//
// Fixture (centavos; esperado à mão):
//   k1 2026-11-03 10:00  recebido 5000
//   k2 2026-11-20 09:00  recebido 8000, estorno parcial reembolsando 2000
//   k3 2026-11-20 15:00  recebido 3000
//   k4 2026-10-31 18:00  recebido 9999  (fora de novembro)
//   kb empresa B, 2026-11-20, 7777 (nunca aparece)
// Novembro (01–26): 3 comandas, recebido 5000+8000+3000 = 16000, estornado 2000; ordem k3, k2, k1.
// Só 20/11 via `data`: 2 comandas (k3, k2), recebido 11000.
process.env.API_ACCESS_TOKEN = process.env.API_ACCESS_TOKEN || 'legacy-periodo-token';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const assert = require('assert');
const http = require('http');
const { env } = require('../src/config/env');
const clock = require('../src/config/clock');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, getIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { createAppError } = require('../src/errors');
const { app } = require('../src/app');

const E = env.DEFAULT_EMPRESA_ID;
const EB = 'e0000000-0000-4000-8000-0000000000fb';
const ADMIN = 'c0000000-0000-4000-8000-0000000000f1';
const GESTOR = 'c0000000-0000-4000-8000-0000000000f4';
const PROFU = 'c0000000-0000-4000-8000-0000000000f3';
const UNIT2 = 'f0000000-0000-4000-8000-0000000000f2';
const UNIT = 'f0000000-0000-4000-8000-0000000000f1';
const ANA = 'a0000000-0000-4000-8000-0000000000f2';

setIdentityStore(createMemoryIdentityStore({
  app_users: [{ id: GESTOR, email: 'gestor@p.test', nome: 'Gestor', ativo: true }, { id: ADMIN, email: 'admin@p.test', nome: 'Admin', ativo: true }, { id: PROFU, email: 'ana@p.test', nome: 'Ana', ativo: true }],
  unidades: [{ id: UNIT, empresa_id: E, nome: 'U', ativo: true }, { id: UNIT2, empresa_id: E, nome: 'U2', ativo: true }],
  empresa_memberships: [
    { id: 'm4', empresa_id: E, user_id: GESTOR, role: 'gestor', status: 'ativo' },
    { id: 'm1', empresa_id: E, user_id: ADMIN, role: 'admin', status: 'ativo' },
    { id: 'm3', empresa_id: E, user_id: PROFU, role: 'profissional', status: 'ativo', profissional_id: ANA }
  ],
  membership_units: [{ membership_id: 'm4', unit_id: UNIT }, { membership_id: 'm3', unit_id: UNIT }]
}));
const tokens = { 'p.gestor.s': GESTOR, 'p.admin.s': ADMIN, 'p.prof.s': PROFU };
setAuthProvider({ async getUser(t) { if (!tokens[t]) throw createAppError('UNAUTHENTICATED', 'x', 401); return { id: tokens[t] }; } });

let memoria;
const com = (id, data, hora, recebido, empresa_id = E) => ({ id, empresa_id, data, hora, status: 'fechado', cliente_id: null, created_at: `${data}T${hora}Z`, total_recebido_centavos: recebido, itens_liquidos_centavos: recebido });
memoria = installMemoryBackend({
  empresas: [{ id: E, nome: 'A', horario_por_dia: {} }, { id: EB, nome: 'B', horario_por_dia: {} }],
  profissionais: [{ id: ANA, empresa_id: E, nome: 'Ana', ativo: true }],
  clientes: [], agendamentos: [],
  comandos: [com('k1', '2026-11-03', '10:00:00', 5000), com('k2', '2026-11-20', '09:00:00', 8000), com('k3', '2026-11-20', '15:00:00', 3000), com('k4', '2026-10-31', '18:00:00', 9999), com('kb', '2026-11-20', '12:00:00', 7777, EB)],
  comando_itens: [], comando_pagamentos: [],
  comanda_estornos: [{ id: 'e2', empresa_id: E, comando_id: 'k2', tipo: 'parcial', data: '2026-11-21', reembolso_centavos: 2000, itens_centavos: 2000 }],
  comanda_estorno_itens: [], comanda_estorno_pagamentos: []
});

let base;
function request(p, token = 'p.admin.s', unidadeId, empresaId) {
  return new Promise((resolve, reject) => {
    const req = http.request(base + p, { headers: token ? { authorization: `Bearer ${token}`, ...(unidadeId ? { 'X-Unidade-Id': unidadeId } : {}), ...(empresaId ? { 'X-Empresa-Id': empresaId } : {}) } : {} }, res => {
      let raw = ''; res.on('data', c => { raw += c; });
      res.on('end', () => { let data = null; try { data = JSON.parse(raw); } catch (_) {} resolve({ status: res.statusCode, data, headers: res.headers }); });
    });
    req.on('error', reject); req.end();
  });
}
const code = r => r.data && r.data.error && r.data.error.code;

const tests = [];
const test = (n, f) => tests.push({ n, f });

test('CP01 novembro: 3 comandas da empresa, mais recentes primeiro; resumo do servidor (recebido 16000, estornado 2000)', async () => {
  const r = await request('/api/comandas?inicio=2026-11-01&fim=2026-11-26');
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  const d = r.data.data;
  assert.deepStrictEqual([d.inicio, d.fim], ['2026-11-01', '2026-11-26']);
  assert.deepStrictEqual(d.comandas.map(c => c.id), ['k3', 'k2', 'k1']);
  assert.deepStrictEqual(d.resumo, { comandas: 3, vendidoCentavos: 16000, recebidoCentavos: 16000, estornadoCentavos: 2000 });
});

test('CP02 `data` continua valendo (um dia): 20/11 → k3, k2; resumo 11000', async () => {
  const d = (await request('/api/comandas?data=2026-11-20')).data.data;
  assert.deepStrictEqual([d.data, d.inicio, d.fim], ['2026-11-20', '2026-11-20', '2026-11-20']);
  assert.deepStrictEqual(d.comandas.map(c => c.id), ['k3', 'k2']);
  assert.strictEqual(d.resumo.recebidoCentavos, 11000);
});

test('CP03 intervalo inválido: invertido, mais de 92 dias, data inválida, só fim → 422', async () => {
  assert.strictEqual(code(await request('/api/comandas?inicio=2026-11-20&fim=2026-11-01')), 'INVALID_RANGE');
  assert.strictEqual(code(await request('/api/comandas?inicio=2026-08-01&fim=2026-11-01')), 'RANGE_TOO_LONG'); // 93 dias
  assert.strictEqual((await request('/api/comandas?inicio=2026-08-27&fim=2026-11-26')).status, 200); // 92 dias
  assert.strictEqual(code(await request('/api/comandas?inicio=2026-13-01&fim=2026-11-26')), 'INVALID_DATE');
  assert.strictEqual(code(await request('/api/comandas?fim=2026-11-26')), 'INVALID_DATE');
});

test('CP04 permissão: profissional sem comanda:historico → 403; sem token → 401', async () => {
  assert.strictEqual((await request('/api/comandas?inicio=2026-11-01&fim=2026-11-26', 'p.prof.s')).status, 403);
  assert.strictEqual((await request('/api/comandas?inicio=2026-11-01&fim=2026-11-26', null)).status, 401);
});

test('CP05 unidade selecionada: vínculo da agenda decide; sem vínculo não atravessa unidade e resumo acompanha filtro', async () => {
  const db = memoria.db || memoria;
  const linhas = db.comandos;
  const agendamentos = db.agendamentos;
  const aid = 'b0000000-0000-4000-8000-000000000001';
  const bid = 'b0000000-0000-4000-8000-000000000002';
  agendamentos.push({ id: aid, empresa_id: E, unidade_id: UNIT }, { id: bid, empresa_id: E, unidade_id: UNIT2 });
  const vendaA = 'd0000000-0000-4000-8000-000000000001';
  const vendaB = 'd0000000-0000-4000-8000-000000000002';
  const vendas = [
    { ...com(vendaA, '2026-11-20', '09:00:00', 100), snapshot: { request: { raw: { agendamentoId: aid } } } },
    { ...com(vendaB, '2026-11-20', '09:00:00', 200), snapshot: { request: { raw: { agendamentoId: bid } } } }
  ];
  linhas.push(...vendas);
  try {
    const r = await request('/api/comandas?data=2026-11-20', 'p.admin.s', UNIT);
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.deepStrictEqual(r.data.data.comandas.map(c => c.id), [vendaA]);
    assert.strictEqual(r.data.data.resumo.recebidoCentavos, 100);
    const parcial = await request('/api/comandas?data=2026-11-20', 'p.gestor.s', UNIT);
    assert.strictEqual(parcial.status, 200);
    assert.deepStrictEqual(parcial.data.data.comandas.map(c => c.id), [vendaA]);
    assert.strictEqual((await request(`/api/comandas/${vendaB}/estornos`, 'p.gestor.s', UNIT)).status, 404);
    assert.strictEqual((await request(`/api/comandas/${vendaA}/estornos`, 'p.gestor.s', UNIT)).status, 200);
    const todas = await request('/api/comandas?data=2026-11-20');
    assert.deepStrictEqual(todas.data.data.comandas.map(c => c.id), ['k3', 'k2', vendaB, vendaA]);
  } finally {
    linhas.splice(linhas.length - vendas.length);
    agendamentos.splice(agendamentos.length - 2);
  }
});

test('CP06 recibo da agenda pelo vínculo 046, não pela data: agrupado, estorno, sem efeito e isolamento', async () => {
  const db = memoria.db || memoria;
  const aid = 'b0000000-0000-4000-8000-000000000006';
  const bid = 'b0000000-0000-4000-8000-000000000007';
  const cid = 'b0000000-0000-4000-8000-000000000008';
  const outro = 'b0000000-0000-4000-8000-000000000009';
  const venda = 'd0000000-0000-4000-8000-000000000006';
  const v2 = 'd0000000-0000-4000-8000-000000000007';
  const tamanhos = Object.fromEntries(['agendamentos','comandos','checkout_agendamentos_046','comanda_estornos'].map(k => [k, db[k].length]));
  db.agendamentos.push(...[aid,bid,cid,outro].map((id,i) => ({ id, empresa_id: E, unidade_id: i===3 ? UNIT2 : UNIT, data: '2026-11-05', status:'concluido' })));
  db.comandos.push(com(venda,'2026-11-20','09:00:00',5000), com(v2,'2026-11-20','09:00:00',10000));
  db.checkout_agendamentos_046.push(...[aid,bid].map(agendamento_id => ({empresa_id:E, agendamento_id, comando_id:venda, unidade_id:UNIT})), { empresa_id: E, agendamento_id:outro, comando_id:v2, unidade_id:UNIT2 });
  db.comanda_estornos.push({id:'est334',empresa_id:E,comando_id:venda,tipo:'parcial',data:'2026-11-21',reembolso_centavos:2000,itens_centavos:2000});
  try {
    const antes = JSON.stringify(db);
    for (const id of [aid,bid]) {
      const r = await request('/api/agenda/'+id+'/comanda','p.gestor.s',UNIT);
      assert.strictEqual(r.status,200,JSON.stringify(r.data));
      assert.strictEqual(r.data.data.comanda.id,venda);
      assert.strictEqual(r.data.data.comanda.data,'2026-11-20');
      assert.strictEqual(r.data.data.comanda.totalRecebidoCentavos,5000);
      assert.strictEqual(r.data.data.comanda.status,'estornado_parcial');
      assert.strictEqual(r.data.data.quantidadeHorarios,2);
      assert.strictEqual(r.data.data.comanda.estornavel,false);
    }
    assert.strictEqual((await request('/api/agenda/'+cid+'/comanda','p.gestor.s',UNIT)).status,404);
    assert.strictEqual((await request('/api/agenda/'+outro+'/comanda','p.gestor.s',UNIT)).status,404);
    const negada = await request('/api/agenda/'+aid+'/comanda','p.prof.s',UNIT);
    assert.strictEqual(negada.status,403);
    assert(negada.headers['ratelimit-policy'], 'limite da rota deve preceder a autorização');
    assert.strictEqual((await request('/api/agenda/'+aid+'/comanda',null)).status,401);
    assert.strictEqual(JSON.stringify(db),antes);
    // Se uma outra etapa do recibo pertence a outra unidade, nem o horário
    // autorizado permite revelar itens de todo o grupo.
    db.checkout_agendamentos_046.push({empresa_id:E,agendamento_id:outro,comando_id:venda,unidade_id:UNIT2});
    assert.strictEqual((await request('/api/agenda/'+aid+'/comanda','p.gestor.s',UNIT)).status,404);
    db.checkout_agendamentos_046.pop();
  } finally { for (const [k,n] of Object.entries(tamanhos)) db[k].splice(n); }
});

test('CP07 limite focal de consulta: escopo por ator e empresa, sem alterações financeiras', async () => {
  const db = memoria.db || memoria;
  const memberships = getIdentityStore().db.empresa_memberships;
  const horarioA = 'b0000000-0000-4000-8000-000000000010';
  const horarioB = 'b0000000-0000-4000-8000-000000000011';
  const vendaA = 'd0000000-0000-4000-8000-000000000010';
  const vendaB = 'd0000000-0000-4000-8000-000000000011';
  const tamanhos = Object.fromEntries(['agendamentos','comandos','checkout_agendamentos_046'].map(k => [k, db[k].length]));
  memberships.push({ id: 'm5', empresa_id: EB, user_id: ADMIN, role: 'admin', status: 'ativo' });
  db.agendamentos.push(
    {id:horarioA,empresa_id:E,unidade_id:UNIT,data:'2026-11-20',status:'concluido'},
    {id:horarioB,empresa_id:EB,unidade_id:null,data:'2026-11-20',status:'concluido'}
  );
  db.comandos.push(com(vendaA,'2026-11-20','09:00:00',5000), com(vendaB,'2026-11-20','09:00:00',6000,EB));
  db.checkout_agendamentos_046.push(
    {empresa_id:E,agendamento_id:horarioA,comando_id:vendaA,unidade_id:UNIT},
    {empresa_id:EB,agendamento_id:horarioB,comando_id:vendaB,unidade_id:null}
  );
  try {
    const antes = JSON.stringify(db);
    const rotaA = '/api/agenda/'+horarioA+'/comanda';
    for (let i=0; i<30; i++) {
      const r = await request(rotaA, 'p.admin.s', UNIT, E);
      assert.strictEqual(r.status, 200);
    }
    const limitada = await request(rotaA, 'p.admin.s', UNIT, E);
    assert.strictEqual(limitada.status, 429);
    assert.strictEqual(code(limitada), 'API_RATE_LIMITED');
    assert(Number(limitada.headers['retry-after']) > 0);
    assert.strictEqual((await request(rotaA, 'p.gestor.s', UNIT, E)).status, 200);
    assert.strictEqual((await request('/api/agenda/'+horarioB+'/comanda', 'p.admin.s', undefined, EB)).status, 200);
    assert.strictEqual(JSON.stringify(db), antes);
  } finally {
    memberships.pop();
    for (const [k,n] of Object.entries(tamanhos)) db[k].splice(n);
  }
});

(async () => {
  clock.definirRelogio(() => new Date('2026-11-26T15:00:00Z'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const origErr = console.error; console.error = () => {};
  let ok = 0;
  for (const { n, f } of tests) {
    try { await f(); ok++; console.log(`✓ ${n}`); } catch (err) { console.log(`✗ ${n}\n   ${err.message}`); }
  }
  console.error = origErr;
  server.close();
  console.log(`\nComandas por período Gate: ${ok}/${tests.length} testes verdes.`);
  process.exit(ok === tests.length ? 0 : 1);
})();
