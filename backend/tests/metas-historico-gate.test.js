// Histórico das metas Gate (D-104, migration 030): motivo obrigatório depois do dia de corte
// (configurável), meta original × revisada, linha do tempo com autor e redução tardia, permissões e
// tenant. Banco e identidade em memória (o espelho da RPC meta_definir); as garantias do banco
// (gatilho, imutabilidade, autor com vínculo) estão em supabase/tests/gate_030.sql.
process.env.API_ACCESS_TOKEN = process.env.API_ACCESS_TOKEN || 'legacy-metas-hist-token';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const assert = require('assert');
const http = require('http');
const { env } = require('../src/config/env');
const clock = require('../src/config/clock');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { exigeMotivo, originais, linhaDoTempo, diaCorteDe } = require('../src/engines/insights/metasHistorico');
const { createAppError } = require('../src/errors');
const { app } = require('../src/app');

const tests = [];
const test = (n, f) => tests.push({ n, f });
const E = env.DEFAULT_EMPRESA_ID;
const EB = 'e0000000-0000-4000-8000-0000000000dd';
const P1 = 'a0000000-0000-4000-8000-0000000000d1'; // Ana
const P2 = 'a0000000-0000-4000-8000-0000000000d2'; // Bia
const PB = 'a0000000-0000-4000-8000-0000000000db';
const UNIT = 'f0000000-0000-4000-8000-0000000000d1';
const MES = '2026-06';
// Relógio em São Paulo (UTC−3): 15:00Z = 12h.
const dia = d => clock.definirRelogio(() => new Date(`2026-06-${String(d).padStart(2, '0')}T15:00:00Z`));

// ---------- Motor ----------
test('H01 motivo: só no mês atual e só depois do dia de corte', () => {
  assert.deepStrictEqual(
    [exigeMotivo({ mes: MES, hoje: '2026-06-10', diaCorte: 10 }), exigeMotivo({ mes: MES, hoje: '2026-06-11', diaCorte: 10 }),
      exigeMotivo({ mes: '2026-07', hoje: '2026-06-25', diaCorte: 10 }), exigeMotivo({ mes: MES, hoje: '2026-06-25', diaCorte: 28 })],
    [false, true, false, false]
  );
  assert.deepStrictEqual([diaCorteDe({}), diaCorteDe({ metas_dia_corte: 20 }), diaCorteDe({ metas_dia_corte: 99 }), diaCorteDe(null)], [10, 20, 10, 10]);
});

test('H02 original = primeiro registro; remover e recriar não muda a original', () => {
  const h = [
    { profissional_id: 'a', mes: MES, tipo: 'faturamento', acao: 'criacao', valor_novo: 100, created_at: '2026-06-01T10:00:00Z' },
    { profissional_id: 'a', mes: MES, tipo: 'faturamento', acao: 'remocao', valor_anterior: 100, valor_novo: null, created_at: '2026-06-02T10:00:00Z' },
    { profissional_id: 'a', mes: MES, tipo: 'faturamento', acao: 'criacao', valor_novo: 70, created_at: '2026-06-03T10:00:00Z' }
  ];
  assert.strictEqual(originais([...h].reverse()).get(`a|${MES}|faturamento`), 100, 'a ordem de chegada não importa');
});

test('H03 redução tardia: só redução/remoção dentro do mês e depois do corte; o fuso do salão decide o dia', () => {
  const ev = (acao, ant, novo, quando) => ({ id: quando, profissional_id: 'a', mes: MES, tipo: 'faturamento', acao, valor_anterior: ant, valor_novo: novo, created_at: quando });
  const r = linhaDoTempo({ fuso: 'America/Sao_Paulo', diaCorte: 10, historico: [
    ev('alteracao', 100, 80, '2026-06-20T12:00:00Z'),  // reduziu depois do corte → tardia
    ev('alteracao', 80, 90, '2026-06-21T12:00:00Z'),   // aumentou → não
    ev('alteracao', 90, 50, '2026-06-05T12:00:00Z'),   // antes do corte → não
    ev('remocao', 50, null, '2026-06-11T02:00:00Z'),   // 23h de 10/06 em São Paulo → ainda é o dia do corte → não
    ev('alteracao', 90, 10, '2026-07-02T12:00:00Z')    // fora do mês da meta → não
  ] });
  const porId = Object.fromEntries(r.map(e => [e.id, e.reducaoTardia]));
  assert.deepStrictEqual(porId, { '2026-06-20T12:00:00Z': true, '2026-06-21T12:00:00Z': false, '2026-06-05T12:00:00Z': false, '2026-06-11T02:00:00Z': false, '2026-07-02T12:00:00Z': false });
  assert.strictEqual(r[0].id, '2026-07-02T12:00:00Z', 'mais novo primeiro');
});

// ---------- HTTP ----------
const U = { admin: 'c0000000-0000-4000-8000-0000000000d1', gestor: 'c0000000-0000-4000-8000-0000000000d2', recep: 'c0000000-0000-4000-8000-0000000000d3', prof: 'c0000000-0000-4000-8000-0000000000d4', adminB: 'c0000000-0000-4000-8000-0000000000d5' };
setIdentityStore(createMemoryIdentityStore({
  app_users: [
    { id: U.admin, email: 'dona@t', nome: 'Dona Rita', ativo: true }, { id: U.gestor, email: 'g@t', nome: 'Gestor Leo', ativo: true },
    { id: U.recep, email: 'r@t', nome: 'Recepção', ativo: true }, { id: U.prof, email: 'p@t', nome: 'Ana', ativo: true }, { id: U.adminB, email: 'b@t', nome: 'Dono B', ativo: true }
  ],
  unidades: [{ id: UNIT, empresa_id: E, nome: 'U', ativo: true }],
  empresa_memberships: [
    { id: 'm1', empresa_id: E, user_id: U.admin, role: 'admin', status: 'ativo' },
    { id: 'm2', empresa_id: E, user_id: U.gestor, role: 'gestor', status: 'ativo' },
    { id: 'm3', empresa_id: E, user_id: U.recep, role: 'recepcao', status: 'ativo' },
    { id: 'm4', empresa_id: E, user_id: U.prof, role: 'profissional', status: 'ativo', profissional_id: P1 },
    { id: 'm5', empresa_id: EB, user_id: U.adminB, role: 'admin', status: 'ativo' }
  ],
  membership_units: ['m2', 'm3', 'm4'].map(membership_id => ({ membership_id, unit_id: UNIT }))
}));
const tokens = { 'h.admin.s': U.admin, 'h.gestor.s': U.gestor, 'h.recep.s': U.recep, 'h.prof.s': U.prof, 'h.adminb.s': U.adminB };
setAuthProvider({ async getUser(t) { if (!tokens[t]) throw createAppError('UNAUTHENTICATED', 'x', 401); return { id: tokens[t] }; } });
const banco = installMemoryBackend({
  empresas: [{ id: E, nome: 'A' }, { id: EB, nome: 'B' }],
  profissionais: [{ id: P1, empresa_id: E, nome: 'Ana', ativo: true }, { id: P2, empresa_id: E, nome: 'Bia', ativo: true }, { id: PB, empresa_id: EB, nome: 'Zeca', ativo: true }],
  comandos: [], comando_itens: [], comanda_estornos: [], comanda_estorno_itens: [], metas: [], metas_historico: []
});

let base;
function request(method, path, { token = 'h.admin.s', body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const headers = token ? { authorization: `Bearer ${token}` } : {};
    if (payload !== null) { headers['content-type'] = 'application/json'; headers['content-length'] = Buffer.byteLength(payload); }
    const req = http.request(base + path, { method, headers }, res => {
      let raw = ''; res.on('data', c => { raw += c; });
      res.on('end', () => { let data = null; try { data = JSON.parse(raw); } catch (_) {} resolve({ status: res.statusCode, data }); });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}
const code = r => r.data && r.data.error && r.data.error.code;
const meta = (body, opts) => request('PUT', '/api/metas', { body: { mes: MES, tipo: 'faturamento', ...body }, ...opts });
const historico = (q = '', opts) => request('GET', `/api/metas/historico?mes=${MES}${q}`, opts);
const doHist = () => banco.metas_historico.filter(h => h.empresa_id === E);

test('H04 antes do corte (dia 5): cria sem motivo; o histórico grava criação com autor e pelo app', async () => {
  dia(5);
  const r = await meta({ profissionalId: P1, valorAlvo: 100000 });
  assert.deepStrictEqual([r.status, r.data.data.acao], [201, 'criacao'], JSON.stringify(r.data));
  const h = doHist();
  assert.deepStrictEqual(h.map(x => [x.acao, x.valor_anterior, x.valor_novo, x.actor_id, x.pelo_app, x.motivo]), [['criacao', null, 100000, U.admin, true, null]]);
  const g = await request('GET', `/api/metas?mes=${MES}`);
  assert.deepStrictEqual([g.data.data.diaCorte, g.data.data.exigeMotivo], [10, false]);
});

test('H05 depois do corte (dia 15): sem motivo é 422 e nada muda; com motivo grava; mesmo valor não pede motivo nem grava', async () => {
  dia(15);
  const antes = JSON.stringify([banco.metas, doHist()]);
  for (const motivo of [undefined, '', '   ']) {
    const r = await meta({ profissionalId: P1, valorAlvo: 80000, motivo });
    assert.deepStrictEqual([r.status, code(r)], [422, 'MOTIVO_OBRIGATORIO'], JSON.stringify(motivo));
  }
  assert.strictEqual(JSON.stringify([banco.metas, doHist()]), antes, 'nada gravado');
  const igual = await meta({ profissionalId: P1, valorAlvo: 100000 });
  assert.deepStrictEqual([igual.status, igual.data.data.acao, doHist().length], [200, 'nenhuma', 1]);
  const ok = await meta({ profissionalId: P1, valorAlvo: 80000, motivo: '  Ana de férias 10 dias  ' }, { token: 'h.gestor.s' });
  assert.deepStrictEqual([ok.status, ok.data.data.acao, ok.data.data.alvo], [200, 'alteracao', 80000]);
  const ult = doHist().at(-1);
  assert.deepStrictEqual([ult.acao, ult.valor_anterior, ult.valor_novo, ult.motivo, ult.actor_id], ['alteracao', 100000, 80000, 'Ana de férias 10 dias', U.gestor]);
  const g = await request('GET', `/api/metas?mes=${MES}`);
  assert.strictEqual(g.data.data.exigeMotivo, true);
  const m = g.data.data.metas.find(x => x.profissionalId === P1);
  assert.deepStrictEqual([m.alvo, m.alvoOriginal, m.revisada], [80000, 100000, true]);
});

test('H06 mês futuro depois do corte não pede motivo; remover pede motivo e vira registro; recriar mantém a original', async () => {
  dia(15);
  const futuro = await request('PUT', '/api/metas', { body: { profissionalId: P2, mes: '2026-07', tipo: 'produtos', valorAlvo: 5000 } });
  assert.strictEqual(futuro.status, 201);
  assert.strictEqual(code(await meta({ profissionalId: P1, valorAlvo: null })), 'MOTIVO_OBRIGATORIO');
  const rem = await meta({ profissionalId: P1, valorAlvo: null, motivo: 'Saiu do salão' });
  assert.deepStrictEqual([rem.status, rem.data.data.acao, banco.metas.some(x => x.profissional_id === P1 && x.mes === MES)], [200, 'remocao', false]);
  const nada = await meta({ profissionalId: P1, valorAlvo: null });
  assert.deepStrictEqual([nada.status, nada.data.data.acao], [200, 'nenhuma'], 'remover o que não existe: sem motivo e sem registro');
  await meta({ profissionalId: P1, valorAlvo: 60000, motivo: 'Voltou' });
  const m = (await request('GET', `/api/metas?mes=${MES}`)).data.data.metas.find(x => x.profissionalId === P1);
  assert.deepStrictEqual([m.alvo, m.alvoOriginal, m.revisada], [60000, 100000, true]);
});

test('H07 linha do tempo: autor, motivo e redução tardia; mais novo primeiro', async () => {
  const r = await historico(`&profissionalId=${P1}`);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.data.data.eventos.map(e => [e.acao, e.valorAnterior, e.valorNovo, e.autor, e.motivo, e.reducaoTardia]), [
    ['criacao', null, 60000, 'Dona Rita', 'Voltou', false],
    ['remocao', 80000, null, 'Dona Rita', 'Saiu do salão', true],
    ['alteracao', 100000, 80000, 'Gestor Leo', 'Ana de férias 10 dias', true],
    ['criacao', null, 100000, 'Dona Rita', null, false]
  ]);
  assert.ok(!JSON.stringify(r.data).includes('@t'), 'sem e-mail de ninguém');
});

test('H08 permissões: profissional vê só o próprio histórico; recepção 403; outra empresa não vê nada; sem token 401', async () => {
  const p = await historico(`&profissionalId=${P2}`, { token: 'h.prof.s' });
  assert.strictEqual(p.status, 200);
  assert.ok(p.data.data.eventos.length > 0 && p.data.data.eventos.every(e => e.profissionalId === P1), 'pediu a Bia, recebe só o dele');
  assert.strictEqual((await historico('', { token: 'h.recep.s' })).status, 403);
  assert.strictEqual((await historico('', { token: null })).status, 401);
  const b = await historico(`&profissionalId=${P1}`, { token: 'h.adminb.s' });
  assert.deepStrictEqual([b.status, b.data.data.eventos], [200, []]);
  assert.strictEqual((await meta({ profissionalId: P1, valorAlvo: 1, motivo: 'x' }, { token: 'h.prof.s' })).status, 403);
});

test('H09 motivo: texto até 500; outro tipo ou mais longo → 422 sem gravar', async () => {
  dia(15);
  const antes = doHist().length;
  for (const motivo of ['x'.repeat(501), 123, { a: 1 }, ['a']]) {
    const r = await meta({ profissionalId: P2, valorAlvo: 1000, motivo });
    assert.deepStrictEqual([r.status, code(r)], [422, 'INVALID_FIELD'], JSON.stringify(motivo).slice(0, 20));
  }
  assert.strictEqual(doHist().length, antes);
  assert.strictEqual((await meta({ profissionalId: P2, valorAlvo: 1000, motivo: 'x'.repeat(500) })).status, 201);
});

test('H10 dia de corte configurável pela gestão: 20 libera o dia 15; fora de 1..28 é 422; recepção não muda; B não afeta A', async () => {
  dia(15);
  for (const v of [0, 29, 10.5, 'dez']) {
    const r = await request('PATCH', '/api/empresa', { body: { metasDiaCorte: v } });
    assert.strictEqual(r.status, 422, String(v));
  }
  assert.strictEqual((await request('PATCH', '/api/empresa', { token: 'h.recep.s', body: { metasDiaCorte: 20 } })).status, 403);
  assert.strictEqual((await request('PATCH', '/api/empresa', { token: 'h.adminb.s', body: { metasDiaCorte: 28 } })).status, 200);
  assert.strictEqual(code(await meta({ profissionalId: P2, valorAlvo: 2000 })), 'MOTIVO_OBRIGATORIO', 'o corte de B não vale para A');
  const ok = await request('PATCH', '/api/empresa', { body: { metasDiaCorte: 20 } });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.data));
  assert.strictEqual(banco.empresas.find(e => e.id === E).metas_dia_corte, 20);
  const g = await request('GET', `/api/metas?mes=${MES}`);
  assert.deepStrictEqual([g.data.data.diaCorte, g.data.data.exigeMotivo], [20, false]);
  assert.strictEqual((await meta({ profissionalId: P2, valorAlvo: 2000 })).status, 200, 'com corte 20, o dia 15 não pede motivo');
  // Controle negativo: o mesmo pedido no dia 21 volta a pedir motivo.
  dia(21);
  assert.strictEqual(code(await meta({ profissionalId: P2, valorAlvo: 3000 })), 'MOTIVO_OBRIGATORIO');
});

test('H11 mês fechado (D-103) continua valendo, com ou sem motivo', async () => {
  clock.definirRelogio(() => new Date('2026-07-02T15:00:00Z'));
  const r = await meta({ profissionalId: P2, valorAlvo: 9000, motivo: 'tentativa' });
  assert.deepStrictEqual([r.status, code(r)], [422, 'MES_FECHADO']);
});

(async () => {
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const oe = console.error; const ow = console.warn; console.error = () => {}; console.warn = () => {};
  let passed = 0; let failed = 0;
  for (const t of tests) {
    try { await t.f(); passed++; process.stdout.write(`✓ ${t.n}\n`); }
    catch (err) { failed++; process.stdout.write(`✗ ${t.n}\n  ${err.message}\n`); }
  }
  clock.definirRelogio();
  console.error = oe; console.warn = ow;
  server.close();
  console.log(`\nHistórico das metas Gate: ${passed}/${tests.length} testes verdes.`);
  if (failed) process.exit(1);
})();
