// Caixa por período (D-155, migration 049): HTTP real contra o app, com o espelho em memória das RPCs.
// O SQL é provado em supabase/tests/prova_caixa_periodo_draft.mjs; aqui valem a rota, a permissão e a contagem cega.
// Hoje = quinta 2026-11-26, 12h em São Paulo. Contas à mão em cada teste, em centavos.
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { env } = require('../src/config/env');
const clock = require('../src/config/clock');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { createAppError } = require('../src/errors');
const { app } = require('../src/app');

const E = env.DEFAULT_EMPRESA_ID;
const EB = 'e4900000-0000-4000-8000-0000000000b1';
const UNIT = 'f4900000-0000-4000-8000-0000000000a1';
const UNIT_B = 'f4900000-0000-4000-8000-0000000000b1';
const PROF = 'a4900000-0000-4000-8000-0000000000a1';
const SERV = 'b4900000-0000-4000-8000-0000000000a1';
const HOJE = '2026-11-26';
const U = { gestor: 'c4900000-0000-4000-8000-000000000001', recep: 'c4900000-0000-4000-8000-000000000002', recep2: 'c4900000-0000-4000-8000-000000000003', prof: 'c4900000-0000-4000-8000-000000000004', adminB: 'c4900000-0000-4000-8000-0000000000b1' };
const membro = (k, empresa_id, role, extra = {}) => ({ id: `m-${k}`, empresa_id, user_id: U[k], role, status: 'ativo', ...extra });
const tokens = Object.fromEntries(Object.entries(U).map(([k, id]) => [`h.${k}.s`, id]));

const BANCO = {
  empresas: [{ id: E, nome: 'Salão A', slot_padrao: 30 }, { id: EB, nome: 'Salão B', slot_padrao: 30 }],
  unidades: [{ id: UNIT, empresa_id: E, nome: 'U', ativo: true }, { id: UNIT_B, empresa_id: EB, nome: 'UB', ativo: true }],
  servicos: [{ id: SERV, empresa_id: E, nome: 'Corte', valor_centavos: 5000, duracao_min: 30, ativo: true }],
  profissionais: [{ id: PROF, empresa_id: E, nome: 'Caio', ativo: true, comissao_padrao: 40 }],
  profissional_servicos: [{ profissional_id: PROF, servico_id: SERV, empresa_id: E, ativo: true }],
  formas_pagamento: ['dinheiro', 'pix'].map(code => ({ empresa_id: E, code, label: code, taxa_pct: 0, taxa_fixa_centavos: 0, ativo: true })),
  clientes: [], agendamentos: [], comandos: [], comando_itens: [], comando_pagamentos: [], comando_gorjetas: [], caixa_movimentos: [], caixa_ajustes: [], caixa_fechamentos: []
};

let base; let servidor; let db; let n = 0;
const relogio = iso => clock.definirRelogio(() => new Date(iso));
before(async () => {
  setIdentityStore(createMemoryIdentityStore({
    app_users: Object.entries(U).map(([k, id]) => ({ id, email: `${k}@t.invalid`, nome: k === 'recep' ? 'Ana' : k, ativo: true })),
    unidades: BANCO.unidades,
    empresa_memberships: [membro('gestor', E, 'gestor'), membro('recep', E, 'recepcao'), membro('recep2', E, 'recepcao'), membro('prof', E, 'profissional', { profissional_id: PROF }), membro('adminB', EB, 'admin')],
    membership_units: ['gestor', 'recep', 'recep2', 'prof'].map(k => ({ membership_id: `m-${k}`, unit_id: UNIT })).concat([{ membership_id: 'm-adminB', unit_id: UNIT_B }])
  }));
  setAuthProvider({ async getUser(t) { if (!tokens[t]) throw createAppError('UNAUTHENTICATED', 'x', 401); return { id: tokens[t] }; } });
  servidor = http.createServer(app);
  await new Promise(r => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}/api`;
});
beforeEach(() => { relogio('2026-11-26T15:00:00Z'); db = installMemoryBackend(structuredClone(BANCO)); });
after(async () => { clock.definirRelogio(); await new Promise(r => servidor.close(r)); });

async function pedir(papel, metodo, rota, body) {
  const e = console.error; const w = console.warn; console.error = console.warn = () => {};
  try {
    const r = await fetch(base + rota, { method: metodo, headers: { authorization: `Bearer h.${papel}.s`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    const corpo = await r.json();
    return { status: r.status, data: corpo.data, erro: corpo.error?.code, raw: JSON.stringify(corpo) };
  } finally { console.error = e; console.warn = w; }
}
const k = () => `k-${n += 1}`;
const atual = papel => pedir(papel, 'GET', '/caixa/atual');
const abrir = (papel, contadoCentavos, extra = {}) => pedir(papel, 'POST', '/caixa/periodos', { contadoCentavos, idempotencyKey: k(), ...extra });
const ajuste = (papel, tipo, valorCentavos, extra = {}) => pedir(papel, 'POST', '/caixa/ajustes', { tipo, valorCentavos, motivo: 'Compra de café', idempotencyKey: k(), ...extra });
const vender = (forma = 'dinheiro', idempotencyKey = k()) => pedir('recep', 'POST', '/checkout/close', { idempotencyKey, itens: [{ tipo: 'servico', servicoId: SERV, profissionalId: PROF }], payments: [{ formaCode: forma, valorCentavos: 5000 }] });
const fechar = (papel, p, contadoCentavos, extra = {}) => pedir(papel, 'POST', `/caixa/periodos/${p.periodoId}/fechamento`, { cicloId: p.cicloId, data: HOJE, contadoCentavos, ficaCentavos: contadoCentavos, idempotencyKey: k(), ...extra });

test('CP01 quem nunca abriu caixa segue como antes: comanda, retirada e fechamento do dia', async () => {
  assert.strictEqual((await atual('recep')).data.situacao, 'nunca_aberto');
  assert.strictEqual((await vender()).status, 201);
  assert.strictEqual((await ajuste('recep', 'sangria', 1000)).status, 201);
  assert.strictEqual((await pedir('recep', 'POST', '/caixa/fechamentos', { contadoDinheiroCentavos: 4000, idempotencyKey: k() })).status, 201);
});

test('CP02 recepção abre com o nome gravado; segundo aparelho não abre outro; reenvio devolve o mesmo; profissional não abre', async () => {
  const chave = k();
  const a = await abrir('recep', 15000, { idempotencyKey: chave });
  assert.strictEqual(a.status, 201);
  const b = await abrir('recep', 15000, { idempotencyKey: chave });
  assert.deepStrictEqual([b.status, b.data.periodoId, b.data.idempotente], [200, a.data.periodoId, true]);
  assert.strictEqual((await abrir('recep', 14000, { idempotencyKey: chave })).erro, 'IDEMPOTENCY_MISMATCH');
  assert.deepStrictEqual([(await abrir('recep2', 15000)).erro, db.caixa_periodos.length], ['CAIXA_JA_ABERTO', 1]);
  assert.strictEqual((await abrir('prof', 15000)).status, 403);
  assert.strictEqual((await atual('recep2')).data.periodo.abertoPor, 'Ana');
});

test('CP03 contagem cega: a recepção não recebe o esperado nem o que os outros lançaram; a gestão recebe', async () => {
  await abrir('recep', 15000);
  await vender(); await vender('pix');
  await ajuste('recep', 'sangria', 1000); await ajuste('gestor', 'suprimento', 2300);
  const g = (await atual('gestor')).data;
  // 15000 + 5000 − 1000 + 2300 = 21300; pix 5000 fora da gaveta.
  assert.deepStrictEqual([g.periodo.esperadoCentavos, g.periodo.foraDaGavetaCentavos, g.periodo.quantidadeComandas], [21300, 5000, 2]);
  assert.strictEqual(g.periodo.fundoCentavos + g.periodo.movimentos.reduce((s, m) => s + (m.valorCentavos || 0), 0), 21300, 'as linhas somam o esperado');
  const r = await atual('recep');
  assert.deepStrictEqual(r.data.periodo.movimentos.map(m => [m.tipo, m.valorCentavos]), [['retirada', -1000]]);
  for (const proibido of ['esperado', 'foraDaGaveta', 'diferenca', '21300', '2300']) assert.ok(!r.raw.includes(proibido), `vazou "${proibido}"`);
  const c = await pedir('recep', 'POST', `/caixa/periodos/${g.periodo.id}/contagens`, { contadoCentavos: 21000, idempotencyKey: k() });
  assert.deepStrictEqual([c.status, c.data], [201, { idempotente: false }], 'conferir sem fechar não diz se bateu');
  assert.ok(!(await atual('recep')).raw.includes('diferenca'));
  assert.strictEqual((await atual('gestor')).data.periodo.movimentos.at(-1).diferencaCentavos, -300);
});

test('CP04 não bateu: reconta, depois motivo; guarda as contagens; reenvio repete o desfecho; pedido trocado recusa', async () => {
  const p = (await abrir('recep', 15000)).data;
  await vender();
  const k1 = k();
  const r1 = await fechar('recep', p, 19000, { idempotencyKey: k1, motivo: 'chute' });
  assert.deepStrictEqual([r1.status, r1.data], [200, { resultado: 'nao_bateu', idempotente: false }]);
  assert.deepStrictEqual((await fechar('recep', p, 19500)).data, { resultado: 'precisa_motivo', idempotente: false });
  const k2 = k(); const pedido = { ficaCentavos: 15000, destino: 'cofre', motivo: 'Troco errado', idempotencyKey: k2 };
  const f = await fechar('recep', p, 19500, pedido);
  assert.deepStrictEqual([f.status, f.data.resultado, f.data.esperadoCentavos, f.data.diferencaCentavos], [201, 'fechado', 20000, -500]);
  const linha = db.caixa_fechamentos[0];
  assert.deepStrictEqual([linha.fundo_troco_centavos, linha.primeira_contagem_centavos, linha.fica_centavos, linha.destino, linha.quantidade_comandas], [15000, 19000, 15000, 'cofre', 1]);
  const de_novo = await fechar('recep', p, 19500, pedido);
  assert.deepStrictEqual([de_novo.status, de_novo.data.fechamentoId, de_novo.data.idempotente, db.caixa_fechamentos.length], [200, f.data.fechamentoId, true, 1]);
  assert.strictEqual((await fechar('recep', p, 19500, { ...pedido, destino: 'banco' })).erro, 'IDEMPOTENCY_MISMATCH');
  assert.strictEqual((await fechar('recep', p, 19000, { idempotencyKey: k1, motivo: 'chute' })).data.resultado, 'nao_bateu');
  assert.strictEqual((await fechar('recep2', p, 19500)).erro, 'CAIXA_JA_FECHADO');
  const u = (await atual('recep')).data;
  assert.deepStrictEqual([u.situacao, u.sugeridoCentavos, u.ultimoFechamento.saiCentavos, u.ultimoFechamento.podeReabrir], ['fechado', 15000, 4500, false]);
});

test('CP05 caixa fechado: comanda, retirada e fechamento por dia recusam sem gravar; venda já gravada continua respondendo', async () => {
  const p = (await abrir('recep', 0)).data;
  const chave = k(); const v = await vender('dinheiro', chave);
  assert.strictEqual(db.comandos[0].caixa_periodo_id, p.periodoId);
  assert.strictEqual(db.caixa_movimentos[0].caixa_periodo_id, p.periodoId);
  assert.strictEqual((await fechar('recep', p, 5000)).data.resultado, 'fechado');
  // A recusa vem de dentro da transação do checkout: nada foi gravado, e a tela precisa saber para abrir o caixa e seguir com a mesma comanda.
  assert.ok((await vender()).raw.includes('"checkoutNotCommitted":true'));
  const antes = [db.comandos.length, db.comando_itens.length, db.caixa_movimentos.length, db.caixa_ajustes.length];
  assert.deepStrictEqual([(await vender()).erro, (await vender('pix')).erro, (await ajuste('recep', 'sangria', 100)).erro], ['CAIXA_FECHADO', 'CAIXA_FECHADO', 'CAIXA_FECHADO']);
  assert.strictEqual((await pedir('recep', 'POST', '/caixa/fechamentos', { contadoDinheiroCentavos: 5000, idempotencyKey: k() })).erro, 'CAIXA_FECHAR_POR_PERIODO');
  assert.deepStrictEqual([db.comandos.length, db.comando_itens.length, db.caixa_movimentos.length, db.caixa_ajustes.length], antes);
  const replay = await vender('dinheiro', chave);
  assert.deepStrictEqual([replay.status < 300, replay.data.saved.comandoId], [true, v.data.saved.comandoId]);
});

test('CP06 estorno com o caixa fechado recusa sem gravar; com outro aberto, sai do caixa de agora', async () => {
  const p1 = (await abrir('recep', 0)).data;
  const v = (await vender()).data.saved.comandoId;
  await fechar('recep', p1, 5000);
  const estorno = { tipo: 'total', motivoCodigo: 'erro_lancamento', motivo: 'Lançado errado', idempotencyKey: k() };
  const r = await pedir('gestor', 'POST', `/comandas/${v}/estorno`, estorno);
  assert.deepStrictEqual([r.erro, (db.comanda_estornos || []).length], ['CAIXA_FECHADO', 0]);
  const p2 = (await abrir('recep', 5000)).data;
  assert.strictEqual((await pedir('gestor', 'POST', `/comandas/${v}/estorno`, estorno)).status, 201);
  assert.deepStrictEqual([(await atual('gestor')).data.periodo.esperadoCentavos, db.caixa_movimentos.at(-1).caixa_periodo_id], [0, p2.periodoId]);
});

test('CP07 reabrir é da gestão, só até o próximo caixa; o que saiu continua fora e a contagem antiga não fecha o ciclo novo', async () => {
  const p = (await abrir('recep', 10000)).data;
  await fechar('recep', p, 10000, { ficaCentavos: 4000, destino: 'banco' });
  const reabrir = (papel, motivo = 'Contei errado') => pedir(papel, 'POST', `/caixa/periodos/${p.periodoId}/reabertura`, { motivo, idempotencyKey: k() });
  assert.strictEqual((await reabrir('recep')).status, 403);
  const r = await reabrir('gestor');
  assert.strictEqual(r.status, 201);
  assert.notStrictEqual(r.data.cicloId, p.cicloId);
  assert.strictEqual((await atual('gestor')).data.periodo.esperadoCentavos, 4000);
  assert.ok(!(await atual('recep')).raw.includes('6000'), 'a saída do fechamento não entrega o esperado');
  assert.strictEqual((await fechar('recep', p, 4000)).erro, 'CAIXA_CICLO_ALTERADO');
  assert.strictEqual((await fechar('recep', r.data, 4000)).data.resultado, 'fechado');
  assert.strictEqual((await abrir('recep2', 3000)).erro, 'CAIXA_MOTIVO_OBRIGATORIO');
  assert.strictEqual((await abrir('recep2', 3000, { motivo: 'Usaram como troco' })).status, 201);
  assert.strictEqual((await reabrir('gestor', 'Outra vez')).erro, 'CAIXA_SEGUINTE_JA_ABERTO');
});

test('CP08 virada da meia-noite: fecha o caixa que estava na tela; se outro aparelho já fechou e abriu, o toque antigo não fecha o novo', async () => {
  relogio('2026-11-27T02:50:00Z'); // 23h50 do dia 26 em São Paulo
  const p = (await abrir('recep', 10000)).data;
  relogio('2026-11-27T03:05:00Z'); // 0h05 do dia 27
  const f = await fechar('recep', p, 10000);
  assert.deepStrictEqual([f.data.resultado, db.caixa_fechamentos[0].data, db.caixa_fechamentos[0].caixa_periodo_id], ['fechado', HOJE, p.periodoId]);
  await abrir('recep2', 10000);
  assert.strictEqual((await fechar('recep', p, 10000)).erro, 'CAIXA_JA_FECHADO');
  assert.strictEqual((await atual('recep')).data.situacao, 'aberto');
});

test('CP09 vários dias abertos somam tudo; data do fechamento fora da janela recusa', async () => {
  relogio('2026-11-24T12:00:00Z'); const p = (await abrir('recep', 1000)).data; await vender();
  relogio('2026-11-25T15:00:00Z'); await vender();
  relogio('2026-11-26T15:00:00Z'); await vender();
  assert.strictEqual((await fechar('recep', p, 16000, { data: '2026-11-24' })).erro, 'CAIXA_PEDIDO_INVALIDO');
  const f = await fechar('recep', p, 16000);
  assert.deepStrictEqual([f.data.resultado, f.data.diferencaCentavos], ['fechado', 0]);
  assert.deepStrictEqual(db.comandos.map(c => c.data), ['2026-11-24', '2026-11-25', HOJE], 'o relatório continua por dia');
});

test('CP10 desfazer grava o inverso uma vez; recepção só desfaz o que lançou', async () => {
  await abrir('recep', 5000);
  const a = (await ajuste('recep', 'sangria', 1000)).data.id;
  const desfazer = papel => pedir(papel, 'POST', `/caixa/ajustes/${a}/desfazer`, { idempotencyKey: k() });
  assert.strictEqual((await desfazer('recep2')).status, 404);
  assert.strictEqual((await desfazer('recep')).status, 201);
  assert.strictEqual((await desfazer('recep')).status, 409);
  const g = (await atual('gestor')).data.periodo;
  assert.deepStrictEqual([g.esperadoCentavos, g.movimentos.length, g.movimentos[0].desfeita], [5000, 2, true]);
});

test('CP11 a recusa não vira teste do esperado: depois de 3 tentativas cegas, só com motivo', async () => {
  const p = (await abrir('recep', 5000)).data;
  for (const v of [1000, 2000, 3000]) await fechar('recep', p, v);
  assert.strictEqual((await fechar('recep', p, 5000)).erro, 'CAIXA_MOTIVO_OBRIGATORIO', 'nem o valor certo fecha sem motivo');
  assert.strictEqual(db.caixa_contagens.length, 3);
  assert.strictEqual((await fechar('recep', p, 5000, { motivo: 'Contei de novo' })).data.resultado, 'fechado');
});

test('CP12 outra empresa não vê nem fecha este caixa; pedido malformado recusa', async () => {
  const p = (await abrir('recep', 5000)).data;
  assert.strictEqual((await atual('adminB')).data.situacao, 'nunca_aberto');
  assert.strictEqual((await fechar('adminB', p, 5000)).erro, 'CAIXA_NAO_ENCONTRADO');
  assert.strictEqual((await fechar('recep', p, 5000, { cicloId: undefined })).status, 422);
  assert.strictEqual((await fechar('recep', p, 5000, { ficaCentavos: 6000 })).status, 422);
  assert.strictEqual((await fechar('recep', p, 5000, { ficaCentavos: 1000 })).status, 422);
  assert.strictEqual((await fechar('recep', p, 5000, { empresa_id: EB })).erro, 'FORBIDDEN_FIELD');
  assert.strictEqual(db.caixa_periodos[0].fechado_em, null);
});

test('CP13 os parâmetros enviados pelo repositório são os das RPCs da 049', () => {
  const ler = p => require('fs').readFileSync(require('path').join(__dirname, '..', p), 'utf8');
  const sql = ler('../supabase/migrations/049_caixa_por_periodo.sql');
  const repo = ler('src/repositories/SupabaseRepository.js');
  for (const nome of ['caixa_abrir', 'caixa_conferir', 'caixa_fechar', 'caixa_reabrir', 'caixa_periodo_esperado']) {
    const assinatura = sql.match(new RegExp(`create function public\\.${nome}\\(([^)]*)\\)`))[1].split(',').map(a => a.trim().split(' ')[0]).sort();
    const chamada = repo.match(new RegExp(`rpcCaixa\\('${nome}', \\{([^}]*)\\}`))[1];
    assert.deepStrictEqual([...chamada.matchAll(/\b(p_\w+):/g)].map(m => m[1]).concat('p_empresa').sort(), assinatura, nome);
  }
});
