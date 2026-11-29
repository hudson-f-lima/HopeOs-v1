// Caixa Cego Gate (D-099): contagem cega do caixa para a recepção, garantida no servidor.
// HTTP real contra o app; banco e identidade em memória. Hoje = quinta 2026-11-26, 12h em São Paulo.
//
// Regra: quem não tem painel:financeiro (a gestão do caixa) não recebe o esperado, a diferença, os totais
// por forma nem o líquido enquanto o dia não foi fechado; depois do fechamento, recebe o resultado gravado
// (esperado, contado e diferença). /caixa/periodo é só da gestão. Diferença ≠ 0 exige justificativa e vira
// alerta do Cockpit (Precisa de você) para a gestão.
//
// Dados da empresa A, calculados à mão:
//   HOJE: comanda c1 com dinheiro 5000 + pix 3000 (bruto 8000). Ajustes: sangria 1000 lançada pela recepção (Rita)
//   e suprimento 2000 lançado pelo gestor. Com fundo 10000: esperado = 10000 + 5000 + 2000 − 1000 = 16000.
//   Sem fundo (0): esperado = 6000.
//   ONTEM e ANTEONTEM: sem venda nem ajuste → esperado 0.
// Empresa B: comanda de HOJE com dinheiro 777700 (sentinela que nunca pode aparecer para A).
process.env.API_ACCESS_TOKEN = process.env.API_ACCESS_TOKEN || 'legacy-caixa-cego-token';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { env } = require('../src/config/env');
const clock = require('../src/config/clock');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { resetRecusasCegas, MAX_RECUSAS_CEGAS } = require('../src/routes/financeiroOps');
const { createAppError } = require('../src/errors');
const { app } = require('../src/app');

const E = env.DEFAULT_EMPRESA_ID;
const EB = 'e9900000-0000-4000-8000-0000000000b1';
const UNIT = 'f9900000-0000-4000-8000-0000000000a1';
const UNIT_B = 'f9900000-0000-4000-8000-0000000000b1';
const HOJE = '2026-11-26';
const ONTEM = '2026-11-25';
const ANTEONTEM = '2026-11-24';
const U = {
  admin: 'c9900000-0000-4000-8000-000000000001', gestor: 'c9900000-0000-4000-8000-000000000002',
  recep: 'c9900000-0000-4000-8000-000000000003', recep2: 'c9900000-0000-4000-8000-000000000004',
  recepFin: 'c9900000-0000-4000-8000-000000000005', prof: 'c9900000-0000-4000-8000-000000000006',
  adminB: 'c9900000-0000-4000-8000-0000000000b1'
};
const PROF = 'a9900000-0000-4000-8000-0000000000a1';
const NOMES = { recep: 'Rita Recepção', recep2: 'Caio Caixa', gestor: 'Gil Gestor', adminB: 'Bia Admin B' };

setIdentityStore(createMemoryIdentityStore({
  app_users: Object.entries(U).map(([k, id]) => ({ id, email: `${k}@t.invalid`, nome: NOMES[k] || k, ativo: true })),
  unidades: [{ id: UNIT, empresa_id: E, nome: 'U', ativo: true }, { id: UNIT_B, empresa_id: EB, nome: 'UB', ativo: true }],
  empresa_memberships: [
    { id: 'm-admin', empresa_id: E, user_id: U.admin, role: 'admin', status: 'ativo' },
    { id: 'm-gestor', empresa_id: E, user_id: U.gestor, role: 'gestor', status: 'ativo' },
    { id: 'm-recep', empresa_id: E, user_id: U.recep, role: 'recepcao', status: 'ativo' },
    { id: 'm-recep2', empresa_id: E, user_id: U.recep2, role: 'recepcao', status: 'ativo' },
    // Controle: recepção com a permissão individual painel:financeiro sai da contagem cega.
    { id: 'm-recepFin', empresa_id: E, user_id: U.recepFin, role: 'recepcao', status: 'ativo', permissoes_extras: ['painel:financeiro'] },
    { id: 'm-prof', empresa_id: E, user_id: U.prof, role: 'profissional', status: 'ativo', profissional_id: PROF },
    { id: 'm-adminB', empresa_id: EB, user_id: U.adminB, role: 'admin', status: 'ativo' }
  ],
  membership_units: ['m-recep', 'm-recep2', 'm-recepFin', 'm-prof'].map(membership_id => ({ membership_id, unit_id: UNIT }))
    .concat([{ membership_id: 'm-adminB', unit_id: UNIT_B }])
}));
const tokens = Object.fromEntries(Object.entries(U).map(([k, id]) => [`h.${k}.s`, id]));
setAuthProvider({ async getUser(t) { if (!tokens[t]) throw createAppError('UNAUTHENTICATED', 'x', 401); return { id: tokens[t] }; } });

const cmd = (id, empresa_id, data, extra = {}) => ({ id, empresa_id, data, hora: '10:00:00', status: 'fechado', gorjeta_bruta_centavos: 0, total_gorjeta_liquida_centavos: 0, ...extra });
const pag = (comando_id, empresa_id, forma_code, valor_centavos) => ({ id: `${comando_id}-${forma_code}`, empresa_id, comando_id, forma_code, valor_centavos, taxa_total_centavos: 0 });
const mov = (comando_id, empresa_id, data, forma_code, valor_centavos) => ({ id: `mv-${comando_id}-${forma_code}`, empresa_id, comando_id, data, tipo: 'entrada_pagamento', forma_code, valor_centavos });
const BANCO = {
  empresas: [{ id: E, nome: 'Salão A', slot_padrao: 30 }, { id: EB, nome: 'Salão B', slot_padrao: 30 }],
  formas_pagamento: [
    { empresa_id: E, code: 'dinheiro', label: 'Dinheiro', taxa_pct: 0, taxa_fixa_centavos: 0, dias_recebimento: 0, ativo: true },
    { empresa_id: E, code: 'pix', label: 'Pix', taxa_pct: 0, taxa_fixa_centavos: 0, dias_recebimento: 0, ativo: true },
    { empresa_id: EB, code: 'dinheiro', label: 'Dinheiro B', taxa_pct: 0, taxa_fixa_centavos: 0, dias_recebimento: 0, ativo: true }
  ],
  profissionais: [{ id: PROF, empresa_id: E, nome: 'Paula', ativo: true, overrides: {}, horario: {} }],
  comandos: [cmd('c1', E, HOJE), cmd('cb1', EB, HOJE)],
  comando_pagamentos: [pag('c1', E, 'dinheiro', 5000), pag('c1', E, 'pix', 3000), pag('cb1', EB, 'dinheiro', 777700)],
  caixa_movimentos: [mov('c1', E, HOJE, 'dinheiro', 5000), mov('c1', E, HOJE, 'pix', 3000), mov('cb1', EB, HOJE, 'dinheiro', 777700)],
  caixa_ajustes: [
    { id: 'aj-rita', empresa_id: E, data: HOJE, tipo: 'sangria', valor_centavos: 1000, motivo: 'depósito', idempotency_key: 'a1', actor_id: U.recep, created_at: '2026-11-26T13:00:00Z' },
    { id: 'aj-gil', empresa_id: E, data: HOJE, tipo: 'suprimento', valor_centavos: 2000, motivo: 'troco', idempotency_key: 'a2', actor_id: U.gestor, created_at: '2026-11-26T13:30:00Z' }
  ],
  caixa_fechamentos: [],
  clientes: [], agendamentos: [], metas: [], comanda_estornos: [], comanda_estorno_itens: [], comando_itens: [],
  assinaturas: [], assinatura_planos: [], assinatura_cobrancas: [], lista_espera: []
};

let base;
let servidor;
let db;
before(async () => {
  db = installMemoryBackend(JSON.parse(JSON.stringify(BANCO)));
  resetRecusasCegas();
  clock.definirRelogio(() => new Date('2026-11-26T15:00:00Z'));
  servidor = http.createServer(app);
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}/api`;
});
after(async () => { clock.definirRelogio(); await new Promise(r => servidor.close(r)); });

function pedir(metodo, rota, { papel = 'admin', body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const headers = papel ? { authorization: `Bearer h.${papel}.s` } : {};
    if (payload !== null) { headers['content-type'] = 'application/json'; headers['content-length'] = Buffer.byteLength(payload); }
    const req = http.request(base + rota, { method: metodo, headers }, res => {
      let raw = ''; res.on('data', c => { raw += c; });
      res.on('end', () => { let corpo = null; try { corpo = JSON.parse(raw); } catch (_) { /* não JSON */ } resolve({ status: res.statusCode, corpo, raw }); });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}
async function quieto(fn) { const w = console.warn; const e = console.error; console.warn = () => {}; console.error = () => {}; try { return await fn(); } finally { console.warn = w; console.error = e; } }
const ler = (papel, qs = `?data=${HOJE}&fundoTrocoCentavos=10000&contadoDinheiroCentavos=15000`) => quieto(() => pedir('GET', `/caixa/fechamento${qs}`, { papel }));
const fechar = (papel, body) => quieto(() => pedir('POST', '/caixa/fechamentos', { papel, body }));
const codigo = r => r.corpo && r.corpo.error && r.corpo.error.code;
const CHAVES_CEGAS_ABERTO = ['ajustes', 'contagemCega', 'data', 'fechado', 'fundoTrocoCentavos', 'persistido', 'quantidadeComandas', 'quantidadeFechamentos', 'ultimoFechamento'];

test('CC01 recepção antes de fechar: só data, situação, fundo, as próprias sangrias e a quantidade de comandas; o contado da query é ignorado', async () => {
  const r = await ler('recep');
  assert.strictEqual(r.status, 200);
  const f = r.corpo.data;
  assert.deepStrictEqual(Object.keys(f).sort(), CHAVES_CEGAS_ABERTO);
  assert.deepStrictEqual([f.contagemCega, f.fechado, f.data, f.fundoTrocoCentavos, f.quantidadeComandas, f.ultimoFechamento], [true, false, HOJE, 10000, 1, null]);
  assert.deepStrictEqual(f.ajustes.itens.map(a => [a.id, a.tipo, a.valorCentavos]), [['aj-rita', 'sangria', 1000]], 'o suprimento do gestor não aparece');
  for (const proibido of ['esperado', 'diferenca', 'porForma', 'liquido', 'totalBruto', 'saldoDoDia']) {
    assert.ok(!r.raw.includes(proibido), `vazou "${proibido}" para a recepção`);
  }
  // Nenhum valor numérico do dia (esperado 16000, bruto 8000, dinheiro 5000, pix 3000, B 777700) no JSON (ids têm "8000").
  const numeros = [...r.raw.matchAll(/:(-?\d+)[,}]/g)].map(m => Number(m[1]));
  assert.deepStrictEqual(numeros.filter(n => [16000, 8000, 5000, 3000, 6000, 777700, -1000].includes(n)), []);
});

test('CC02 gestor e admin veem tudo, sempre (esperado 16000, diferença −1000, as duas linhas de ajuste); recepção com painel:financeiro também (controle negativo)', async () => {
  for (const papel of ['gestor', 'admin', 'recepFin']) {
    const f = (await ler(papel)).corpo.data;
    assert.strictEqual(f.contagemCega, false, papel);
    assert.strictEqual(f.totalBrutoCentavos, 8000, papel);
    assert.deepStrictEqual([f.dinheiro.esperadoCentavos, f.dinheiro.contadoCentavos, f.dinheiro.diferencaCentavos], [16000, 15000, -1000], papel);
    assert.strictEqual(f.ajustes.itens.length, 2, papel);
    assert.ok(f.porForma.length === 2, papel);
  }
});

test('CC03 justificativa obrigatória com diferença: sem ela (ou curta) 422 sem revelar valor e nada gravado; com ela grava em observacao', async () => {
  const sem = await fechar('recep', { contadoDinheiroCentavos: 15000, fundoTrocoCentavos: 10000, idempotencyKey: 'cc03-a' });
  assert.strictEqual(sem.status, 422);
  assert.strictEqual(codigo(sem), 'JUSTIFICATIVA_OBRIGATORIA');
  assert.ok(!/16000|16\.000|160,00|-1000|10,00/.test(sem.raw), 'a recusa não diz o esperado nem a diferença');
  const curta = await fechar('recep', { contadoDinheiroCentavos: 15000, fundoTrocoCentavos: 10000, observacao: 'ok', idempotencyKey: 'cc03-b' });
  assert.strictEqual(codigo(curta), 'JUSTIFICATIVA_OBRIGATORIA');
  const longa = await fechar('recep', { contadoDinheiroCentavos: 15000, fundoTrocoCentavos: 10000, observacao: 'x'.repeat(501), idempotencyKey: 'cc03-c' });
  assert.strictEqual(longa.status, 422);
  assert.strictEqual(codigo(longa), 'INVALID_FIELD');
  assert.strictEqual(db.caixa_fechamentos.length, 0, 'nenhuma recusa grava');
  // A gestão também precisa justificar (a regra é do fechamento, não do papel).
  const gestorSem = await fechar('gestor', { contadoDinheiroCentavos: 15000, fundoTrocoCentavos: 10000, idempotencyKey: 'cc03-g' });
  assert.strictEqual(codigo(gestorSem), 'JUSTIFICATIVA_OBRIGATORIA');
  const ok = await fechar('recep', { contadoDinheiroCentavos: 15000, fundoTrocoCentavos: 10000, observacao: '  Troco dado a mais às 15h  ', idempotencyKey: 'cc03-d' });
  assert.strictEqual(ok.status, 201, ok.raw);
  const d = ok.corpo.data;
  // Depois de gravar, a recepção vê o resultado da conferência: esperado, contado e diferença.
  assert.deepStrictEqual([d.esperadoDinheiroCentavos, d.contadoDinheiroCentavos, d.diferencaCentavos, d.observacao], [16000, 15000, -1000, 'Troco dado a mais às 15h']);
  assert.ok(!('totalBrutoCentavos' in d), 'o total bruto do dia não vai para a recepção');
  assert.strictEqual(db.caixa_fechamentos.length, 1);
  assert.strictEqual(db.caixa_fechamentos[0].observacao, 'Troco dado a mais às 15h');
  assert.strictEqual(db.caixa_fechamentos[0].actor_id, U.recep);
});

test('CC04 recepção depois de fechar: vê esperado, contado e diferença gravados; continua sem total, forma e esperado "de agora"', async () => {
  const r = await ler('recep', `?data=${HOJE}`);
  const f = r.corpo.data;
  assert.strictEqual(f.fechado, true);
  const u = f.ultimoFechamento;
  assert.deepStrictEqual([u.esperadoDinheiroCentavos, u.contadoDinheiroCentavos, u.diferencaCentavos, u.observacao, u.desatualizado], [16000, 15000, -1000, 'Troco dado a mais às 15h', false]);
  for (const c of ['totalBrutoCentavos', 'porForma', 'dinheiro', 'liquidoEsperadoCentavos', 'taxaTotalCentavos']) assert.ok(!(c in f), c);
  assert.ok(!('totalBrutoCentavos' in u));
});

test('CC05 sem diferença a justificativa é dispensada (recepção fecha ONTEM com 0 contado = 0 esperado)', async () => {
  const r = await fechar('recep', { data: ONTEM, contadoDinheiroCentavos: 0, idempotencyKey: 'cc05' });
  assert.strictEqual(r.status, 201, r.raw);
  assert.deepStrictEqual([r.corpo.data.diferencaCentavos, r.corpo.data.observacao], [0, null]);
});

test(`CC06 a recusa não vira teste para achar o esperado: depois de ${MAX_RECUSAS_CEGAS} recusas no dia, a recepção precisa justificar sempre; a gestão não é afetada`, async () => {
  for (const contado of [100, 200, 300]) {
    const r = await fechar('recep2', { data: ANTEONTEM, contadoDinheiroCentavos: contado, idempotencyKey: `cc06-${contado}` });
    assert.strictEqual(codigo(r), 'JUSTIFICATIVA_OBRIGATORIA', String(contado));
  }
  const acertou = await fechar('recep2', { data: ANTEONTEM, contadoDinheiroCentavos: 0, idempotencyKey: 'cc06-0' });
  assert.strictEqual(acertou.status, 422, 'acertar o esperado depois das tentativas não fecha sem justificativa');
  assert.strictEqual(codigo(acertou), 'JUSTIFICATIVA_OBRIGATORIA');
  const justificado = await fechar('recep2', { data: ANTEONTEM, contadoDinheiroCentavos: 0, observacao: 'Recontei a gaveta', idempotencyKey: 'cc06-j' });
  assert.strictEqual(justificado.status, 201, justificado.raw);
  // Controle: outra pessoa no mesmo dia (o gestor) fecha sem justificativa quando confere.
  const gestor = await fechar('gestor', { data: ANTEONTEM, contadoDinheiroCentavos: 0, idempotencyKey: 'cc06-g' });
  assert.strictEqual(gestor.status, 201, gestor.raw);
});

test('CC07 /caixa/periodo: 403 para a recepção e o profissional; 200 para gestor, admin e recepção com painel:financeiro; 401 sem token', async () => {
  const rota = `/caixa/periodo?inicio=2026-11-20&fim=${HOJE}`;
  for (const [papel, st] of [['recep', 403], ['prof', 403], ['gestor', 200], ['admin', 200], ['recepFin', 200], [null, 401]]) {
    assert.strictEqual((await quieto(() => pedir('GET', rota, { papel }))).status, st, String(papel));
  }
  const g = (await pedir('GET', rota, { papel: 'gestor' })).corpo.data;
  assert.strictEqual(g.dias.find(d => d.data === HOJE).fechamento.diferencaCentavos, -1000);
});

test('CC08 diferença vira alerta da gestão (Cockpit / Precisa de você) com quem fechou, valor e justificativa; recepção sem acesso; dia sem diferença não alerta', async () => {
  const r = await pedir('GET', '/cockpit', { papel: 'gestor' });
  assert.strictEqual(r.status, 200, r.raw);
  const alertas = r.corpo.data.alertas.filter(a => a.id.startsWith('diferenca_caixa:'));
  assert.deepStrictEqual(alertas.map(a => a.id), [`diferenca_caixa:${HOJE}`], 'ONTEM e ANTEONTEM fecharam com diferença 0');
  const a = alertas[0];
  assert.deepStrictEqual(a.caixa, { data: HOJE, diferencaCentavos: -1000, fechadoPor: 'Rita Recepção', justificativa: 'Troco dado a mais às 15h' });
  assert.strictEqual(a.impactoCentavos, 1000);
  assert.match(a.titulo, /falta de R\$ 10,00/);
  assert.match(a.porque, /Rita Recepção/);
  assert.deepStrictEqual(a.acao, { rotulo: 'Ver o caixa', destino: 'caixa', data: HOJE });
  assert.strictEqual((await quieto(() => pedir('GET', '/cockpit', { papel: 'recep' }))).status, 403);
  // Fechar de novo o dia sem diferença substitui o fechamento e o alerta some.
  const again = await fechar('gestor', { contadoDinheiroCentavos: 16000, fundoTrocoCentavos: 10000, idempotencyKey: 'cc08-re' });
  assert.strictEqual(again.status, 201, again.raw);
  db.caixa_fechamentos[db.caixa_fechamentos.length - 1].created_at = '2099-01-01T00:00:00Z'; // garante "o mais recente"
  const depois = (await pedir('GET', '/cockpit', { papel: 'gestor' })).corpo.data.alertas.filter(x => x.id.startsWith('diferenca_caixa:'));
  assert.deepStrictEqual(depois, []);
});

test('CC09 isolamento: o fechamento com diferença da empresa B não aparece para A (nem empresa_id na query muda nada); B vê o seu', async () => {
  const b = await fechar('adminB', { contadoDinheiroCentavos: 700000, observacao: 'Sentinela B faltou', idempotencyKey: 'cc09-b' });
  assert.strictEqual(b.status, 201, b.raw);
  assert.strictEqual(b.corpo.data.diferencaCentavos, -77700);
  const a = await pedir('GET', `/cockpit?empresa_id=${EB}&empresaId=${EB}`, { papel: 'gestor' });
  assert.ok(!a.raw.includes('Sentinela B') && !a.raw.includes('777700') && !a.raw.includes('Bia Admin B'), 'A não vê o caixa de B');
  const recepA = await ler('recep', `?data=${HOJE}&empresa_id=${EB}`);
  assert.ok(!recepA.raw.includes('777700') && !recepA.raw.includes('Sentinela'), 'recepção de A não vê B');
  assert.strictEqual(recepA.corpo.data.quantidadeComandas, 1);
  const cockpitB = (await pedir('GET', '/cockpit', { papel: 'adminB' })).corpo.data.alertas.filter(x => x.id.startsWith('diferenca_caixa:'));
  assert.deepStrictEqual(cockpitB.map(x => x.caixa.fechadoPor), ['Bia Admin B']);
});
