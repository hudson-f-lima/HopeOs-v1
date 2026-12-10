process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = 'gate-painel-desempenho';
process.env.APP_TIMEZONE = 'America/Sao_Paulo';

// D-096 — Desempenho da abertura do Painel. Duas provas:
//   1. Equivalência: as contas otimizadas (rebooking por cliente com busca binária, ranking RFM ordenado e
//      formatador de fuso guardado) dão o MESMO JSON que o código anterior, numa fixture grande com semente fixa
//      (painel-desempenho-fixture.js). As impressões abaixo foram gravadas rodando o código anterior à D-096
//      (commit ecc8477) sobre essa mesma fixture; o controle negativo prova que a impressão sente uma mudança.
//   2. Rota GET /api/painel/resumo: cada parte é o mesmo JSON das rotas de detalhe, com a mesma permissão,
//      isolada por empresa, com a retenção lida uma vez; parte que falha não derruba a outra.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const { before, after, test } = require('node:test');
const clock = require('../src/config/clock');
const { setAuthProvider } = require('../src/auth/provider');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');
const { createAppError } = require('../src/errors');
const retention = require('../src/engines/insights/retention');
const { RetentionService, computeRebookingRate } = require('../src/services/RetentionService');
const { gerarFixture } = require('./painel-desempenho-fixture');
const { app } = require('../src/app');

const sha = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const fixture = gerarFixture();
const { EMPRESA, OUTRA_EMPRESA, HOJE } = fixture;
const semear = (tabelas = fixture.tabelas) => installMemoryBackend(structuredClone(tabelas));

// sha256 do JSON de loadRetentionInsights / loadOportunidadesHoje no código anterior à D-096 (mesma fixture).
const REFERENCIA = {
  'op-sem': { retencao: '77a2f86711b730735acec8d2b23dd238c07fc4f2da7279383af6f7f500fd9189', oportunidades: '4dd2d140821f697282396abb75cc454fa1057240e20d79d36756084e8383b3cb' },
  'op-contato': { retencao: '94c1f66cfd8db7ade9374fd5adc8c6add17b1aaf3d1f0074c4de55890b57bda3', oportunidades: 'df7127f20d15bc5a0f81692d36ebd85c018bd6d918b96199aebea8f89352beb4' },
  'fin-sem': { retencao: 'bd2f24edcdda57bdf94dec2c4aa05d9e3e3e4c38f0e07bb4d9d21155d671d6df', oportunidades: '8d4b9cb28853687c68ac53e9cf08aebfb79f0a20dae410b9768b47a59a27c1de' },
  'fin-contato': { retencao: '30a321c626beb87faa2387e57788a7de09fbee293ff8ba412cdffce42b16a1fc', oportunidades: '627143e8aa02858cd58e97d1abd6ad944914ad6ff7f001378292c18aac9db7c2' }
};
const COMBINACOES = [false, true].flatMap(financeiro => [false, true].map(contato => ({
  financeiro, contato, chave: `${financeiro ? 'fin' : 'op'}-${contato ? 'contato' : 'sem'}`
})));

// ---- Referência: as versões anteriores à D-096, copiadas como estavam ----
function offsetMinutosAnterior(timeZone, instante) {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
    }).formatToParts(instante).map(x => [x.type, x.value]));
    const local = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
    return Math.round((local - instante.getTime()) / 60000);
  } catch (_) {
    return 0;
  }
}
function scheduledDateTimeAnterior(agendamento, timeZone) {
  const raw = String(agendamento.data || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const m = /^(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(String(agendamento.horario || ''));
  const comoUtc = new Date(`${raw}T${m ? `${m[1]}:${m[2]}` : '00:00'}:00Z`);
  if (Number.isNaN(comoUtc.getTime())) return null;
  return new Date(comoUtc.getTime() - offsetMinutosAnterior(timeZone, comoUtc) * 60000);
}
function commandCreatedAtAnterior(command) {
  if (command.created_at) {
    const created = new Date(command.created_at);
    if (!Number.isNaN(created.getTime())) return created;
  }
  if (command.data) {
    const created = scheduledDateTimeAnterior({ data: command.data, horario: command.hora || '00:00' }, 'America/Sao_Paulo');
    if (created && !Number.isNaN(created.getTime())) return created;
  }
  return null;
}
function computeRebookingRateAnterior(comandos, agendamentos) {
  const eligible = (comandos || []).filter(command => command.cliente_id && commandCreatedAtAnterior(command));
  if (!eligible.length) return 0;
  let rebooked = 0;
  eligible.forEach(command => {
    const commandCreated = commandCreatedAtAnterior(command);
    const hasRebooking = (agendamentos || []).some(agendamento => {
      if (agendamento.cliente_id !== command.cliente_id || !agendamento.created_at) return false;
      const created = new Date(agendamento.created_at);
      if (Number.isNaN(created.getTime())) return false;
      const delta = created - commandCreated;
      return delta >= 0 && delta <= (24 * 60 * 60 * 1000);
    });
    if (hasRebooking) rebooked += 1;
  });
  return Math.round((rebooked / eligible.length) * 1000) / 10;
}
function scoreRankAnterior(values, value, higherIsBetter) {
  const nums = values.filter(v => Number.isFinite(v));
  if (!nums.length) return 3;
  if (nums.every(v => v === nums[0])) return null;
  const rankCount = higherIsBetter ? nums.filter(v => v <= value).length : nums.filter(v => v >= value).length;
  return Math.max(1, Math.min(5, Math.ceil((rankCount / nums.length) * 5)));
}

// ---- 1. Equivalência ----

test('D01 retenção e oportunidades: o mesmo JSON do código anterior (impressão gravada), nas 4 combinações de permissão', async () => {
  semear();
  const svc = new RetentionService(EMPRESA);
  for (const { financeiro, contato, chave } of COMBINACOES) {
    const ret = await svc.loadRetentionInsights({ financeiro, contato, hoje: HOJE });
    const op = await svc.loadOportunidadesHoje({ financeiro, contato, hoje: HOJE });
    assert.equal(sha(ret), REFERENCIA[chave].retencao, `retenção ${chave}`);
    // D-108: as oportunidades ganharam `insights` (o contrato único, ao lado). O resto do JSON segue idêntico ao anterior.
    const { insights, ...opAnterior } = op;
    assert.equal(sha(opAnterior), REFERENCIA[chave].oportunidades, `oportunidades ${chave}`);
    assert.equal(insights.length, op.recompra.length + op.semHorario.length, `um insight por oportunidade ${chave}`);
    if (!financeiro) assert.ok(!/centavos/i.test(JSON.stringify(insights)), `sem valor no contrato ${chave}`);
  }
  // A fixture não é trivial: há quem chamar, rebooking, recompra e sem horário.
  const ret = await svc.loadRetentionInsights({ financeiro: true, hoje: HOJE });
  const op = await svc.loadOportunidadesHoje({ financeiro: true, hoje: HOJE });
  assert.ok(ret.quemChamar.length === 20 && ret.rebookingRatePct > 0 && ret.rebookingRatePct < 100, JSON.stringify(ret.rebookingRatePct));
  assert.ok(op.recompra.length > 0 && op.semHorario.length > 0);
});

test('D02 controle negativo: tirar o agendamento da janela de 24 h muda o rebooking e a impressão', async () => {
  const tabelas = structuredClone(fixture.tabelas);
  const comandos = tabelas.comandos.filter(c => c.empresa_id === EMPRESA);
  // Uma comanda que conta como rebooking por um único agendamento: empurrá-lo para 24 h + 1 ms tira o rebooking.
  const porCliente = Map.groupBy(tabelas.agendamentos.filter(a => a.cliente_id && a.created_at), a => a.cliente_id);
  const alvo = comandos.map(c => {
    const t = Date.parse(c.created_at);
    if (!c.cliente_id || Number.isNaN(t)) return null;
    const dentro = (porCliente.get(c.cliente_id) || []).filter(a => { const d = Date.parse(a.created_at) - t; return d >= 0 && d <= 864e5; });
    return dentro.length === 1 ? { c, a: dentro[0], t } : null;
  }).find(Boolean);
  assert.ok(alvo, 'a fixture precisa ter um caso isolado para o controle');
  assert.equal(computeRebookingRate([alvo.c], tabelas.agendamentos), 100);
  alvo.a.created_at = new Date(alvo.t + 864e5 + 1).toISOString();
  assert.equal(computeRebookingRate([alvo.c], tabelas.agendamentos), 0);
  assert.equal(computeRebookingRateAnterior([alvo.c], tabelas.agendamentos), 0);
  // Na fixture inteira: agendamentos criados 3 dias depois mudam o número e a impressão gravada.
  const antes = computeRebookingRate(comandos, tabelas.agendamentos);
  for (const a of tabelas.agendamentos) if (a.created_at && !Number.isNaN(Date.parse(a.created_at))) a.created_at = new Date(Date.parse(a.created_at) + 3 * 864e5).toISOString();
  const depois = computeRebookingRate(comandos, tabelas.agendamentos);
  assert.notEqual(depois, antes);
  assert.equal(depois, computeRebookingRateAnterior(comandos, tabelas.agendamentos));
  semear(tabelas);
  const ret = await new RetentionService(EMPRESA).loadRetentionInsights({ hoje: HOJE });
  assert.notEqual(sha(ret), REFERENCIA['op-sem'].retencao);
});

test('D03 rebooking: a versão nova e a anterior dão o mesmo número na fixture e nas bordas da janela de 24 h', () => {
  const comandos = fixture.tabelas.comandos.filter(c => c.empresa_id === EMPRESA);
  const agendamentos = fixture.tabelas.agendamentos.filter(a => a.empresa_id === EMPRESA);
  assert.equal(computeRebookingRate(comandos, agendamentos), computeRebookingRateAnterior(comandos, agendamentos));
  const t0 = '2026-11-01T13:00:00.000Z';
  const em = ms => new Date(Date.parse(t0) + ms).toISOString();
  const casos = [
    [[{ cliente_id: 'a', created_at: t0 }], [{ cliente_id: 'a', created_at: t0 }]], // mesmo instante: conta
    [[{ cliente_id: 'a', created_at: t0 }], [{ cliente_id: 'a', created_at: em(-1) }]], // 1 ms antes: não
    [[{ cliente_id: 'a', created_at: t0 }], [{ cliente_id: 'a', created_at: em(864e5) }]], // 24 h em ponto: conta
    [[{ cliente_id: 'a', created_at: t0 }], [{ cliente_id: 'a', created_at: em(864e5 + 1) }]], // 24 h + 1 ms: não
    [[{ cliente_id: 'a', created_at: t0 }], [{ cliente_id: 'b', created_at: t0 }, { cliente_id: null, created_at: t0 }]], // outro cliente
    [[{ cliente_id: 'a', created_at: t0 }, { cliente_id: null, created_at: t0 }], [{ cliente_id: 'a', created_at: 'x' }, { cliente_id: 'a' }]],
    [[{ cliente_id: 'a', data: '2026-11-01', hora: '10:00:00' }], [{ cliente_id: 'a', created_at: '2026-11-01T13:00:00.000Z' }]], // sem created_at: data + hora no fuso
    [[{ cliente_id: 'a', data: '2026-11-01' }, { cliente_id: 'a', data: 'nada' }], [{ cliente_id: 'a', created_at: '2026-11-01T03:30:00.000Z' }]],
    [[], []], [null, null]
  ];
  for (const [c, a] of casos) assert.equal(computeRebookingRate(c, a), computeRebookingRateAnterior(c, a), JSON.stringify([c, a]));
});

test('D04 fuso: o formatador guardado dá o mesmo instante que um formatador novo, inclusive em horário de verão e fuso inválido', () => {
  const fusos = ['America/Sao_Paulo', 'America/New_York', 'Europe/Lisbon', 'Asia/Kolkata', 'Fuso/Inexistente'];
  const datas = ['2018-11-04', '2019-02-16', '2019-02-17', '2026-03-08', '2026-11-01', '2026-03-29', '2026-10-25', '2026-11-29'];
  const horas = ['00:00', '00:30:00', '01:59', '02:30:00', '12:00', '23:59:59.5'];
  for (const fuso of fusos) for (const data of datas) for (const horario of horas) {
    const novo = retention.scheduledDateTime({ data, horario }, fuso);
    const antigo = scheduledDateTimeAnterior({ data, horario }, fuso);
    assert.equal(novo && novo.toISOString(), antigo && antigo.toISOString(), `${fuso} ${data} ${horario}`);
  }
  // getCommandTime usa o mesmo formatador quando a comanda só tem created_at.
  assert.equal(retention.getCommandTime({ created_at: '2026-11-29T12:34:00Z' }), '09:34');
});

test('D05 ranking RFM: as notas R, F e M são as mesmas da conta anterior (lista inteira, com empates)', () => {
  const comandos = fixture.tabelas.comandos.filter(c => c.empresa_id === EMPRESA);
  const { clientes } = retention.computeRfm(comandos, HOJE);
  assert.ok(clientes.length > 500);
  const r = clientes.map(e => e.diasDesdeUltima); const f = clientes.map(e => e.visitas180d); const m = clientes.map(e => e.valor180dCentavos);
  assert.ok(new Set(f).size < f.length, 'a fixture precisa ter empates');
  for (const e of clientes) {
    // assignScores: nota dinâmica, ou a regra fixa quando a dinâmica não existe (null, todos iguais).
    const rAnt = scoreRankAnterior(r, e.diasDesdeUltima, false); const fAnt = scoreRankAnterior(f, e.visitas180d, true); const mAnt = scoreRankAnterior(m, e.valor180dCentavos, true);
    assert.ok(rAnt !== null && fAnt !== null && mAnt !== null, 'a fixture tem valores diferentes nas três notas');
    assert.deepEqual([e.rScore, e.fScore, e.mScore], [rAnt, fAnt, mAnt], e.clienteId);
  }
  // Todos iguais: a nota dinâmica não existe (null) e vale a regra fixa, como antes.
  const iguais = [{ id: '1', cliente_id: 'x', data: '2026-11-20', status: 'fechado' }, { id: '2', cliente_id: 'y', data: '2026-11-20', status: 'fechado' }];
  const dois = retention.computeRfm(iguais, HOJE).clientes;
  assert.deepEqual(dois.map(e => [e.rScore, e.fScore, e.mScore]), [[5, 1, 3], [5, 1, 3]]);
});

// ---- 2. Rota GET /api/painel/resumo ----

const unidade = 'd0960000-0000-4000-8000-0000000000aa';
const roles = ['admin', 'gestor', 'recepcao', 'recepcaoComFinanceiro', 'profissional'];
const usuarios = roles.map((papel, i) => ({ id: `d0961000-0000-4000-8000-00000000000${i + 1}`, email: `${papel}@example.invalid`, nome: papel, ativo: true }));
const memberships = roles.map((papel, i) => ({
  id: `d0962000-0000-4000-8000-00000000000${i + 1}`, empresa_id: EMPRESA, user_id: usuarios[i].id, status: 'ativo',
  role: papel === 'recepcaoComFinanceiro' ? 'recepcao' : papel,
  profissional_id: papel === 'profissional' ? fixture.tabelas.profissionais[0].id : null,
  permissoes_extras: papel === 'recepcaoComFinanceiro' ? ['painel:financeiro'] : []
}));

let servidor; let base;
before(async () => {
  clock.definirRelogio(() => new Date(HOJE + 'T15:00:00Z'));
  setIdentityStore(createMemoryIdentityStore({
    app_users: usuarios, empresa_memberships: memberships,
    unidades: [{ id: unidade, empresa_id: EMPRESA, nome: 'Unidade', ativo: true }],
    membership_units: memberships.map(m => ({ membership_id: m.id, unit_id: unidade }))
  }));
  setAuthProvider({
    async getUser(token) {
      const i = roles.indexOf(String(token).split('.')[1]);
      if (i === -1) throw createAppError('UNAUTHENTICATED', 'Sessão inválida.', 401);
      return usuarios[i];
    }
  });
  servidor = app.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  base = `http://127.0.0.1:${servidor.address().port}/api`;
});
after(async () => {
  clock.definirRelogio();
  if (servidor) await new Promise((resolve, reject) => servidor.close(err => (err ? reject(err) : resolve())));
});

async function get(papel, rota) {
  const headers = papel ? { authorization: `Bearer h.${papel}.s` } : {};
  const r = await fetch(base + rota, { headers });
  return { status: r.status, ...(await r.json()) };
}

// Conta as leituras por tabela enquanto `fn` roda.
async function contarLeituras(fn) {
  const P = SupabaseRepository.prototype;
  const original = P.list;
  const contagem = {};
  P.list = function (tabela, ...resto) { contagem[tabela] = (contagem[tabela] || 0) + 1; return original.call(this, tabela, ...resto); };
  try { await fn(); } finally { P.list = original; }
  return contagem;
}

test('R01 sem token 401; profissional 403 INSUFFICIENT_ROLE', async () => {
  semear();
  assert.equal((await get(null, '/painel/resumo')).status, 401);
  const prof = await get('profissional', '/painel/resumo');
  assert.equal(prof.status, 403);
  assert.equal(prof.error.code, 'INSUFFICIENT_ROLE');
});

test('R02 cada parte é o mesmo JSON da rota de detalhe, papel a papel (admin, gestor, recepção, recepção com financeiro)', async () => {
  semear();
  for (const papel of ['admin', 'gestor', 'recepcao', 'recepcaoComFinanceiro']) {
    const resumo = await get(papel, '/painel/resumo');
    assert.equal(resumo.status, 200, papel);
    assert.deepEqual(Object.keys(resumo.data).sort(), ['oportunidades', 'retencao']);
    assert.deepEqual(resumo.data.retencao, { ok: true, data: (await get(papel, '/insights/retention')).data }, papel + ' retenção');
    assert.deepEqual(resumo.data.oportunidades, { ok: true, data: (await get(papel, '/insights/oportunidades')).data }, papel + ' oportunidades');
  }
});

test('R03 permissão: a recepção não recebe campo financeiro; o gestor recebe; WhatsApp só com clientes:contato', async () => {
  semear();
  const recepcao = (await get('recepcao', '/painel/resumo')).data;
  const ret = recepcao.retencao.data; const op = recepcao.oportunidades.data;
  assert.ok(!('segmentos' in ret) && !('assinaturaCandidatos' in ret));
  assert.ok(ret.quemChamar.length && ret.quemChamar.every(q => !('valor180dCentavos' in q) && !('prioridade' in q) && 'whatsapp' in q));
  assert.ok(!('somaEstimadaCentavos' in op) && !('estimativa' in op));
  assert.ok(op.recompra.length && op.recompra.every(x => !('precoAtualCentavos' in x)));
  assert.ok(op.semHorario.every(x => !('valor180dCentavos' in x) && !('prioridade' in x)));
  const gestor = (await get('gestor', '/painel/resumo')).data;
  assert.ok(Array.isArray(gestor.retencao.data.segmentos) && Number.isInteger(gestor.oportunidades.data.somaEstimadaCentavos));
  assert.ok(gestor.retencao.data.quemChamar.every(q => Number.isInteger(q.valor180dCentavos)));
  // Controle negativo: os mesmos campos existem na resposta do gestor; a ausência na recepção é filtro, não falta de dado.
  assert.ok(gestor.oportunidades.data.recompra.every(x => Number.isInteger(x.precoAtualCentavos)));
});

test('R04 isolamento: empresa_id da query é ignorado e nada da outra empresa aparece', async () => {
  semear();
  const normal = await get('admin', '/painel/resumo');
  const tentativa = await get('admin', `/painel/resumo?empresa_id=${OUTRA_EMPRESA}&financeiro=false`);
  assert.deepEqual(tentativa.data, normal.data);
  const texto = JSON.stringify(normal.data);
  for (const linha of [...fixture.tabelas.clientes, ...fixture.tabelas.comandos].filter(x => x.empresa_id === OUTRA_EMPRESA)) assert.ok(!texto.includes(linha.id));
  assert.ok(!texto.includes('Intruso'));
});

test('R05 a retenção é lida uma vez: clientes e comandas 1 vez no resumo contra 2 vezes nas duas rotas', async () => {
  semear();
  const duasRotas = await contarLeituras(async () => { await get('admin', '/insights/retention'); await get('admin', '/insights/oportunidades'); });
  const resumo = await contarLeituras(() => get('admin', '/painel/resumo'));
  assert.deepEqual({ clientes: duasRotas.clientes, comandos: duasRotas.comandos }, { clientes: 3, comandos: 3 });
  assert.deepEqual({ clientes: resumo.clientes, comandos: resumo.comandos, agendamentos: resumo.agendamentos }, { clientes: 1, comandos: 1, agendamentos: 2 });
  // agendamentos: 1 da retenção (criação) + 1 das oportunidades (de hoje em diante), como antes.
  assert.equal(duasRotas.agendamentos, 3);
});

test('R06 parte que falha não derruba a outra; falha na leitura da retenção marca as duas', async () => {
  semear();
  const P = SupabaseRepository.prototype;
  const original = P.list;
  try {
    P.list = function (tabela, ...resto) { if (tabela === 'produtos') throw createAppError('X_PRODUTOS', 'Falha simulada nos produtos', 503); return original.call(this, tabela, ...resto); };
    const soOport = await get('admin', '/painel/resumo');
    assert.equal(soOport.status, 200);
    assert.equal(soOport.data.retencao.ok, true);
    const { requestId, ...erro } = soOport.data.oportunidades.error;
    assert.deepEqual({ ok: soOport.data.oportunidades.ok, error: erro }, { ok: false, error: { code: 'X_PRODUTOS', message: 'Falha simulada nos produtos', details: null } });
    assert.match(requestId, /^[0-9a-f]{8}$/, 'erro 5xx traz o código para o suporte, como o das rotas');

    P.list = function (tabela, ...resto) { if (tabela === 'comando_itens' && !resto[0]?.tipo) throw new Error('relation "comando_itens" detalhe interno'); return original.call(this, tabela, ...resto); };
    const semBase = await get('admin', '/painel/resumo');
    assert.equal(semBase.status, 200);
    for (const parte of ['retencao', 'oportunidades']) {
      assert.equal(semBase.data[parte].ok, false);
      assert.equal(semBase.data[parte].error.code, 'INTERNAL_ERROR');
      assert.ok(!semBase.data[parte].error.message.includes('relation'), 'detalhe do banco não vaza');
      assert.ok(semBase.data[parte].error.requestId);
    }
  } finally { P.list = original; }
  // Controle: sem falha simulada, as duas partes voltam ok.
  const ok = await get('admin', '/painel/resumo');
  assert.ok(ok.data.retencao.ok && ok.data.oportunidades.ok);
});

test('Precisa de você exclui cliente com agenda ativa futura na unidade em uso', async () => {
  semear();
  const unidade = '11111111-1111-4111-8111-111111111119';
  const svc = new RetentionService(EMPRESA, unidade);
  const base = await svc.lerBaseRetencao({});
  const antes = await svc.loadRetentionInsights({ hoje: HOJE });
  assert.ok(antes.quemChamar.length > 0);
  const alvo = antes.quemChamar[0].clienteId;
  const agenda = { cliente_id: alvo, data: HOJE, status: 'confirmado', unidade_id: unidade };
  const ler = svc.lerBaseRetencao.bind(svc);
  svc.lerBaseRetencao = async () => ({ ...await ler({}), agendamentos: [...base.agendamentos, agenda] });
  assert.ok(!(await svc.loadRetentionInsights({ hoje: HOJE })).quemChamar.some(c => c.clienteId === alvo));
  for (const controle of [{ status: 'cancelado' }, { status: 'concluido' }, { unidade_id: 'outra-unidade' }, { data: '2000-01-01' }]) {
    Object.assign(agenda, { data: HOJE, status: 'confirmado', unidade_id: unidade }, controle);
    assert.ok((await svc.loadRetentionInsights({ hoje: HOJE })).quemChamar.some(c => c.clienteId === alvo), JSON.stringify(controle));
  }
});
