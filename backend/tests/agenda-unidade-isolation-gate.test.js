// Gate de isolamento por unidade na agenda (Red Team 2026-12-10, P1). HTTP real contra o app;
// banco e identidade em memória; relógio fixo. Empresa A com unidades UA e UB: a recepção vinculada só
// à UA não lê nem altera agendamentos da UB nem o legado sem unidade; o admin (todas as unidades) lê e
// opera tudo; X-Unidade-Id restringe o admin; a empresa B (uma unidade só) continua vendo o legado.
process.env.APP_TIMEZONE = 'America/Sao_Paulo';
process.env.API_ACCESS_TOKEN = process.env.API_ACCESS_TOKEN || 'legacy-unidade-token';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const assert = require('assert');
const http = require('http');
const { env } = require('../src/config/env');
const clock = require('../src/config/clock');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { createAppError } = require('../src/errors');
const { app } = require('../src/app');

const E = env.DEFAULT_EMPRESA_ID;
const EB = 'e0000000-0000-4000-8000-0000000000b0';
const UA = 'f0000000-0000-4000-8000-0000000000a1';
const UB = 'f0000000-0000-4000-8000-0000000000b1';
const UEB = 'f0000000-0000-4000-8000-0000000000e1';
const ADMIN = 'c0000000-0000-4000-8000-0000000000a0';
const RECEP = 'c0000000-0000-4000-8000-0000000000a2';
const RECEPEB = 'c0000000-0000-4000-8000-0000000000e2';
const PA = 'a0000000-0000-4000-8000-0000000000a1';
const PB = 'a0000000-0000-4000-8000-0000000000b1';
const PEB = 'a0000000-0000-4000-8000-0000000000e1';
const SERV = 'b0000000-0000-4000-8000-0000000000a1';
const SERVEB = 'b0000000-0000-4000-8000-0000000000e1';
const CA = 'd0000000-0000-4000-8000-0000000000a1';
const CB = 'd0000000-0000-4000-8000-0000000000b1';
const CB2 = 'd0000000-0000-4000-8000-0000000000b2';
const CEB = 'd0000000-0000-4000-8000-0000000000e1';
const AGA = '90000000-0000-4000-8000-0000000000a1';
const AGB = '90000000-0000-4000-8000-0000000000b1';
const AGB2 = '90000000-0000-4000-8000-0000000000b2';
const AGN = '90000000-0000-4000-8000-0000000000c1';
const AGEB = '90000000-0000-4000-8000-0000000000e1';
const SERIE = '80000000-0000-4000-8000-0000000000b1';
const GRUPO = '70000000-0000-4000-8000-0000000000b1';
const D = '2026-11-24';
const DE = '2026-11-23';
const TEL_B = '11900000002';

setIdentityStore(createMemoryIdentityStore({
  app_users: [
    { id: ADMIN, email: 'admin@u.test', nome: 'Admin', ativo: true },
    { id: RECEP, email: 'recep@u.test', nome: 'Recep A', ativo: true },
    { id: RECEPEB, email: 'recep@ub.test', nome: 'Recep EB', ativo: true }
  ],
  unidades: [
    { id: UA, empresa_id: E, nome: 'Unidade A', ativo: true },
    { id: UB, empresa_id: E, nome: 'Unidade B', ativo: true },
    { id: UEB, empresa_id: EB, nome: 'Única', ativo: true }
  ],
  empresa_memberships: [
    { id: 'm1', empresa_id: E, user_id: ADMIN, role: 'admin', status: 'ativo' },
    { id: 'm2', empresa_id: E, user_id: RECEP, role: 'recepcao', status: 'ativo' },
    { id: 'm3', empresa_id: EB, user_id: RECEPEB, role: 'recepcao', status: 'ativo' }
  ],
  membership_units: [{ membership_id: 'm2', unit_id: UA }, { membership_id: 'm3', unit_id: UEB }]
}));
const tokens = { 'u.admin.s': ADMIN, 'u.recep.s': RECEP, 'u.recepeb.s': RECEPEB };
setAuthProvider({ async getUser(t) { if (!tokens[t]) throw createAppError('UNAUTHENTICATED', 'x', 401); return { id: tokens[t] }; } });

const ag = (id, empresa, cli, prof, unidade, extra = {}) => ({ id, empresa_id: empresa, unidade_id: unidade, cliente_id: cli, profissional_id: prof, servico_id: empresa === E ? SERV : SERVEB, data: D, horario: '10:00:00', duracao_min: 30, status: 'agendado', ...extra });
const db = installMemoryBackend({
  empresas: [{ id: E, nome: 'Multi', horario_por_dia: {} }, { id: EB, nome: 'Uma', horario_por_dia: {} }],
  servicos: [
    { id: SERV, empresa_id: E, nome: 'Corte', valor_centavos: 3000, duracao_min: 30, ativo: true },
    { id: SERVEB, empresa_id: EB, nome: 'Corte', valor_centavos: 3000, duracao_min: 30, ativo: true }
  ],
  profissionais: [
    { id: PA, empresa_id: E, nome: 'Prof A', ativo: true, unidade_id: UA },
    { id: PB, empresa_id: E, nome: 'Prof B', ativo: true, unidade_id: UB },
    { id: PEB, empresa_id: EB, nome: 'Prof EB', ativo: true }
  ],
  clientes: [
    { id: CA, empresa_id: E, nome: 'Cliente A', ativo: true, telefone: '11900000001' },
    { id: CB, empresa_id: E, nome: 'Cliente B Sigilo', ativo: true, telefone: TEL_B },
    { id: CB2, empresa_id: E, nome: 'Outra', ativo: true },
    { id: CEB, empresa_id: EB, nome: 'Cliente EB', ativo: true }
  ],
  agendamentos: [
    ag(AGA, E, CA, PA, UA),
    ag(AGB, E, CB, PB, UB, { horario: '11:00:00', observacoes: 'obs B', serie_id: SERIE, serie_seq: 1, grupo_id: GRUPO, grupo_seq: 1 }),
    ag(AGB2, E, CB, PB, UB, { horario: '13:00:00' }),
    ag(AGN, E, CB, PB, null, { horario: '12:00:00' }),
    ag(AGEB, EB, CEB, PEB, null, { horario: '09:00:00' })
  ],
  agendamento_series: [{ id: SERIE, empresa_id: E, cliente_id: CB, servico_id: SERV, profissional_id: PB, frequencia: 'semanal', data_inicio: D, horario: '11:00:00', ocorrencias: 1, status: 'ativa' }],
  agendamento_eventos: [{ id: 'ev1', empresa_id: E, agendamento_id: AGB, tipo: 'origem_link_publico', payload: {}, created_at: '2026-11-23T14:00:00Z' }]
});

let base;
function req(method, p, { body, token = 'u.recep.s', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(base + p, { method, headers: { authorization: `Bearer ${token}`, ...(data ? { 'content-type': 'application/json' } : {}), ...headers } }, res => {
      let raw = ''; res.on('data', c => { raw += c; });
      res.on('end', () => { let j = null; try { j = JSON.parse(raw); } catch (_) {} resolve({ status: res.statusCode, data: j, raw }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const contem = (r, ...marcas) => marcas.some(m => r.raw.includes(m));
const linha = id => db.agendamentos.find(a => a.id === id);
const negado = (r, nome) => {
  assert.strictEqual(r.status, 403, `${nome}: esperado 403, veio ${r.status} ${r.raw.slice(0, 120)}`);
  assert.strictEqual(r.data?.error?.code, 'UNIT_NOT_AUTHORIZED', `${nome}: código ${r.data?.error?.code}`);
};

const tests = [];
const test = (n, f) => tests.push({ n, f });

test('U01 leituras da recepção da UA não trazem a UB, o legado sem unidade nem telefone da UB', async () => {
  for (const p of [`/api/agenda/semana?de=${DE}&marcadores=1`, `/api/agenda?data=${D}&marcadores=1`, `/api/agenda/lembretes?data=${D}`, '/api/agenda/online-novos']) {
    const r = await req('GET', p);
    assert.strictEqual(r.status, 200, `${p}: ${r.status}`);
    assert.ok(!contem(r, AGB, AGB2, AGN, 'Sigilo', TEL_B), `${p} vazou dado da UB ou legado`);
  }
  const semana = await req('GET', `/api/agenda/semana?de=${DE}`);
  assert.deepStrictEqual(semana.data.data[D].map(a => a.id), [AGA], 'semana deve trazer só o horário da UA');
});

test('U02 por id: UB e legado sem unidade dão 403 e nada muda', async () => {
  const antes = { durB: linha(AGB2).duracao_min, cliB: linha(AGB2).cliente_id, stN: linha(AGN).status, stB: linha(AGB).status };
  for (const id of [AGB, AGN]) negado(await req('GET', `/api/agenda/${id}/historico`), `historico ${id}`);
  for (const id of [AGB2, AGN]) negado(await req('PATCH', `/api/agenda/${id}/duracao`, { body: { duracaoMin: 40, foraDaDisponibilidade: true } }), `duracao ${id}`);
  for (const id of [AGB2, AGN]) negado(await req('POST', `/api/agenda/${id}/trocar-cliente`, { body: { clienteId: CB2, motivo: 'correcao' } }), `trocar-cliente ${id}`);
  for (const id of [AGB2, AGN]) negado(await req('POST', `/api/agenda/${id}/link-cliente`), `link-cliente ${id}`);
  for (const id of [AGB, AGN]) negado(await req('PATCH', `/api/agenda/${id}/status`, { body: { novoStatus: 'confirmado' } }), `status ${id}`);
  negado(await req('PATCH', `/api/agenda/${AGB2}/status`, { body: { novoStatus: 'reagendado', data: '2026-11-26', horario: '15:00' } }), 'status reagendado UB');
  assert.deepStrictEqual({ durB: linha(AGB2).duracao_min, cliB: linha(AGB2).cliente_id, stN: linha(AGN).status, stB: linha(AGB).status }, antes, 'nenhuma escrita podia acontecer');
  assert.ok(!(db.agendamento_acessos || []).some(x => x.agendamento_id === AGB2), 'nenhum link de cliente da UB');
});

test('U03 adjacentes: série e atendimento com etapa da UB dão 403', async () => {
  negado(await req('GET', `/api/agenda/series/${SERIE}`), 'serie');
  negado(await req('POST', `/api/agenda/series/${SERIE}/cancelar`, { body: { escopo: 'todos', agendamentoId: AGB } }), 'serie cancelar');
  negado(await req('GET', `/api/agenda/atendimentos/${GRUPO}`), 'atendimento');
  negado(await req('POST', `/api/agenda/atendimentos/${GRUPO}/cancelar`, { body: { escopo: 'todas' } }), 'atendimento cancelar');
  assert.strictEqual(linha(AGB).status, 'agendado');
});

test('U04 criar: profissional da UB é 403; da UA grava a UA; unidade no body ou na query não decide', async () => {
  negado(await req('POST', '/api/agenda', { body: { clienteId: CB, servicoId: SERV, profissionalId: PB, data: '2026-11-25', horario: '15:00', foraDaDisponibilidade: true } }), 'criar prof UB');
  const r = await req('POST', `/api/agenda?unidade_id=${UB}`, { body: { clienteId: CA, servicoId: SERV, profissionalId: PA, data: '2026-11-25', horario: '16:00', unidadeId: UB, unidade_id: UB, foraDaDisponibilidade: true } });
  assert.strictEqual(r.status, 201, `criar prof UA: ${r.status} ${r.raw.slice(0, 160)}`);
  assert.strictEqual(linha(r.data.data.id).unidade_id, UA, 'unidade gravada deve ser a do profissional (UA), nunca a do body');
  negado(await req('GET', `/api/agenda/semana?de=${DE}`, { headers: { 'x-unidade-id': UB } }), 'seletor de unidade alheia');
});

test('U05 controle positivo: admin de todas as unidades lê e opera UA, UB e legado', async () => {
  const r = await req('GET', `/api/agenda/semana?de=${DE}`, { token: 'u.admin.s' });
  const ids = r.data.data[D].map(a => a.id);
  assert.ok([AGA, AGB, AGB2, AGN].every(id => ids.includes(id)), `admin deve ver tudo: ${ids}`);
  const st = await req('PATCH', `/api/agenda/${AGN}/status`, { token: 'u.admin.s', body: { novoStatus: 'confirmado' } });
  assert.strictEqual(st.status, 200, `admin confirma legado: ${st.status}`);
  assert.strictEqual((await req('GET', `/api/agenda/${AGB}/historico`, { token: 'u.admin.s' })).status, 200);
});

test('U06 X-Unidade-Id restringe o admin à unidade escolhida', async () => {
  const r = await req('GET', `/api/agenda/semana?de=${DE}`, { token: 'u.admin.s', headers: { 'x-unidade-id': UA } });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.data.data[D].map(a => a.id).filter(id => id !== undefined && [AGA, AGB, AGB2, AGN].includes(id)), [AGA]);
  negado(await req('GET', `/api/agenda/${AGB}/historico`, { token: 'u.admin.s', headers: { 'x-unidade-id': UA } }), 'admin com seletor UA lendo UB');
});

test('U07 empresa de uma unidade: recepção continua vendo e operando o legado sem unidade', async () => {
  const r = await req('GET', `/api/agenda?data=${D}`, { token: 'u.recepeb.s' });
  assert.deepStrictEqual(r.data.data.map(a => a.id), [AGEB]);
  const st = await req('PATCH', `/api/agenda/${AGEB}/status`, { token: 'u.recepeb.s', body: { novoStatus: 'confirmado' } });
  assert.strictEqual(st.status, 200, `legado na empresa de uma unidade: ${st.status}`);
});


// Comandas (D-149) consulta /agenda/semana, e só depois aplica os status de checkout.
test('U08 Agenda e Comandas preservam dia local e unidade perto da meia-noite', async () => {
  const { readFileSync } = require('node:fs');
  const { agoraNoFuso } = require('../src/engines/SlotEngine');
  const ui = readFileSync(require.resolve('../../apps/business/js/ui/comandas.js'), 'utf8');
  assert.ok(ui.includes('/agenda/semana?de='), 'Comandas usa /agenda/semana');
  assert.ok(ui.includes('abertosDe(l || [])'), 'filtro de checkout aplicado na mesma resposta');
  const statusLiteral = /const ABERTOS = (\[[^;]+\]);/.exec(ui);
  assert.ok(statusLiteral);
  const abertos = Function('return (' + statusLiteral[1] + ')')();
  const snapshot = structuredClone(db.agendamentos);
  try {
    db.agendamentos.push(
      ag('meia-ua', E, CA, PA, UA, { data: '2026-12-01', horario: '23:55:00', status: 'em_atendimento' }),
      ag('meia-concluido', E, CA, PA, UA, { data: '2026-12-01', horario: '22:00:00', status: 'concluido' }),
      ag('meia-cancelado', E, CA, PA, UA, { data: '2026-12-01', status: 'cancelado' }),
      ag('meia-ub', E, CB, PB, UB, { data: '2026-12-01', status: 'concluido' }),
      ag('outro-dia', E, CA, PA, UA, { data: '2026-12-02', status: 'concluido' }));
    for (const instante of ['2026-12-02T02:59:00Z', '2026-12-02T03:01:00Z']) {
      clock.definirRelogio(() => new Date(instante));
      const diaLocal = agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data;
      assert.strictEqual(diaLocal, instante.includes('02:59') ? '2026-12-01' : '2026-12-02');
      const r = await req('GET', '/api/agenda?data=2026-12-01', { token: 'u.admin.s', headers: { 'x-unidade-id': UA } });
      assert.strictEqual(r.status, 200);
      assert.deepStrictEqual(r.data.data.map(a => a.id).sort(), ['meia-cancelado', 'meia-concluido', 'meia-ua']);
      const semana = await req('GET', '/api/agenda/semana?de=2026-12-01&ate=2026-12-02', { token: 'u.admin.s', headers: { 'x-unidade-id': UA } });
      assert.strictEqual(semana.status, 200);
      assert.deepStrictEqual(semana.data.data['2026-12-01'].map(a => a.id).sort(), ['meia-cancelado', 'meia-concluido', 'meia-ua']);
      const checkout = semana.data.data['2026-12-01'].filter(a => abertos.includes(a.status));
      assert.deepStrictEqual(checkout.map(a => a.id).sort(), ['meia-ua'], 'checkout inclui pendentes; concluído/cancelado só na agenda ou histórico financeiro');
      // Controles negativos: outra unidade e outro dia não podem repetir a lista da UA/dia 01.
      const outra = await req('GET', '/api/agenda?data=2026-12-01', { token: 'u.admin.s', headers: { 'x-unidade-id': UB } });
      assert.deepStrictEqual(outra.data.data.map(a => a.id), ['meia-ub']);
      const seguinte = await req('GET', '/api/agenda?data=2026-12-02');
      assert.deepStrictEqual(seguinte.data.data.map(a => a.id), ['outro-dia']);
    }
  } finally {
    db.agendamentos.splice(0, db.agendamentos.length, ...snapshot);
    clock.definirRelogio(() => new Date('2026-11-23T15:00:00Z'));
  }
});

test('U09 atendimento multi-serviço persiste unidade_id derivada de auth+prof, ignora body e falha fechado em cross-unit', async () => {
  const SERV2 = 'b0000000-0000-4000-8000-0000000000a2';
  const PA2 = 'a0000000-0000-4000-8000-0000000000a2';
  const diaGrupo = '2026-11-27';
  const manha = { ativo: true, inicio: '09:00', fim: '18:00' };
  const sem = { dom: manha, seg: manha, ter: manha, qua: manha, qui: manha, sex: manha, sab: manha };
  const snapEmpHorario = structuredClone(db.empresas[0].horario_por_dia);
  const snapDisp = structuredClone(db.disponibilidade_semanal || []);
  const hadUnidades = Object.hasOwn(db, 'unidades');
  const snapUnidades = hadUnidades ? structuredClone(db.unidades) : null;
  const snapServ = structuredClone(db.servicos);
  const snapProf = structuredClone(db.profissionais);
  const snapAg = structuredClone(db.agendamentos);
  const snapEv = structuredClone(db.agendamento_eventos || []);
  try {
    db.empresas[0].horario_por_dia = sem;
    db.unidades = [
      ...(db.unidades || []),
      { id: UA, empresa_id: E, nome: 'Unidade A', ativo: true },
      { id: UB, empresa_id: E, nome: 'Unidade B', ativo: true }
    ];
    db.disponibilidade_semanal = db.disponibilidade_semanal || [];
    for (const profId of [null, PA, PA2, PB]) {
      for (let d = 0; d <= 6; d++) {
        db.disponibilidade_semanal.push({ id: `u09-${profId || 'emp'}-${d}`, empresa_id: E, profissional_id: profId, dia_semana: d, inicio: '09:00', fim: '18:00', a_cada_semanas: 1, semana_ancora: null });
      }
    }
    db.servicos.push({ id: SERV2, empresa_id: E, nome: 'Barba', valor_centavos: 2000, duracao_min: 30, ativo: true });
    db.profissionais.forEach(p => { if (p.empresa_id === E) p.horario = sem; });
    db.profissionais.push({ id: PA2, empresa_id: E, nome: 'Prof A2', ativo: true, unidade_id: UA, horario: sem, escala_publicada_em: '2026-01-01T00:00:00.000Z' });

    // Multi-pro na mesma unidade UA ignora unidade_id forjada no body/query e grava UA nas duas etapas.
    const r = await req('POST', `/api/agenda/atendimentos?unidade_id=${UB}`, {
      body: {
        data: diaGrupo, clienteId: CA, unidadeId: UB, unidade_id: UB,
        etapas: [
          { servicoId: SERV, profissionalId: PA, horario: '10:00', unidade_id: UB },
          { servicoId: SERV2, profissionalId: PA2, horario: '10:30', unidade_id: UB }
        ]
      }
    });
    assert.strictEqual(r.status, 201, `criar grupo UA: ${r.status} ${r.raw.slice(0, 160)}`);
    const criadas = db.agendamentos.filter(a => a.grupo_id === r.data.data.grupoId);
    assert.strictEqual(criadas.length, 2);
    assert.deepStrictEqual(criadas.map(a => a.unidade_id), [UA, UA], 'ambas etapas devem gravar UA');

    // Cross-unit (PA em UA + PB em UB) pelo admin sem X-Unidade-Id: 422, zero escrita.
    const antes = db.agendamentos.length;
    const cross = await req('POST', '/api/agenda/atendimentos', {
      token: 'u.admin.s',
      body: {
        data: diaGrupo, clienteId: CA,
        etapas: [{ servicoId: SERV, profissionalId: PA, horario: '14:00' }, { servicoId: SERV2, profissionalId: PB, horario: '14:30' }]
      }
    });
    assert.strictEqual(cross.status, 422, `cross-unit: ${cross.status} ${cross.raw.slice(0, 120)}`);
    assert.strictEqual(cross.data?.error?.code, 'ATENDIMENTO_UNIDADE_CONFLITO');
    assert.strictEqual(db.agendamentos.length, antes, 'cross-unit não grava');
  } finally {
    db.empresas[0].horario_por_dia = snapEmpHorario;
    db.disponibilidade_semanal.splice(0, db.disponibilidade_semanal.length, ...snapDisp);
    if (hadUnidades) db.unidades = snapUnidades; else delete db.unidades;
    db.servicos.splice(0, db.servicos.length, ...snapServ);
    db.profissionais.splice(0, db.profissionais.length, ...snapProf);
    db.agendamentos.splice(0, db.agendamentos.length, ...snapAg);
    if (Array.isArray(db.agendamento_eventos)) db.agendamento_eventos.splice(0, db.agendamento_eventos.length, ...snapEv);
  }
});

(async () => {
  clock.definirRelogio(() => new Date('2026-11-23T15:00:00Z'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const origErr = console.error; const origLog = console.log; console.error = () => {};
  let ok = 0;
  for (const { n, f } of tests) {
    try { await f(); ok++; origLog(`✓ ${n}`); } catch (err) { origLog(`✗ ${n}\n   ${err.message}`); }
  }
  console.error = origErr;
  server.close();
  origLog(`\nAgenda Unidade Gate: ${ok}/${tests.length} testes verdes.`);
  process.exit(ok === tests.length ? 0 : 1);
})();
