// Disponibilidade Gate (D-033, migration 013): precedência da disponibilidade, cenário
// obrigatório do domingo excepcional, servidor recusando fora da disponibilidade, permissões,
// conflitos com agendamentos e profissionais novos x existentes. Banco e identidade em memória;
// o que só o banco garante (formas, trilha imutável, acesso) está em gate_013.sql.
process.env.API_ACCESS_TOKEN = process.env.API_ACCESS_TOKEN || 'legacy-disp-token';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const assert = require('assert');
const http = require('http');
const { env } = require('../src/config/env');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { disponibilidadeDoDia, subtrair, intersecao } = require('../src/engines/DisponibilidadeEngine');
const { createAppError } = require('../src/errors');
const { app } = require('../src/app');
const { createHash } = require('crypto');

const tests = [];
const test = (n, f) => tests.push({ n, f });
const E = env.DEFAULT_EMPRESA_ID;
const UNIT = 'f0000000-0000-4000-8000-0000000000d1';
const P = { edu: 'a0000000-0000-4000-8000-0000000000d1', a: 'a0000000-0000-4000-8000-0000000000d2', b: 'a0000000-0000-4000-8000-0000000000d3', c: 'a0000000-0000-4000-8000-0000000000d4' };
const S60 = 'b0000000-0000-4000-8000-0000000000d1';
const U = { admin: 'c0000000-0000-4000-8000-000000000d01', gestor: 'c0000000-0000-4000-8000-000000000d02', recep: 'c0000000-0000-4000-8000-000000000d03', edu: 'c0000000-0000-4000-8000-000000000d04' };
const ident = createMemoryIdentityStore({
  app_users: Object.entries(U).map(([k, id]) => ({ id, email: `${k}@t`, nome: k, ativo: true })),
  unidades: [{ id: UNIT, empresa_id: E, nome: 'U', ativo: true }],
  empresa_memberships: [
    { id: 'd0000000-0000-4000-8000-000000000d01', empresa_id: E, user_id: U.admin, role: 'admin', status: 'ativo' },
    { id: 'd0000000-0000-4000-8000-000000000d02', empresa_id: E, user_id: U.gestor, role: 'gestor', status: 'ativo' },
    { id: 'd0000000-0000-4000-8000-000000000d03', empresa_id: E, user_id: U.recep, role: 'recepcao', status: 'ativo' },
    { id: 'd0000000-0000-4000-8000-000000000d04', empresa_id: E, user_id: U.edu, role: 'profissional', status: 'ativo', profissional_id: P.edu }
  ],
  membership_units: ['recep', 'edu'].map(k => ({ membership_id: `d0000000-0000-4000-8000-000000000d0${k === 'recep' ? 3 : 4}`, unit_id: UNIT }))
});
setIdentityStore(ident);
const TOK = Object.fromEntries(Object.keys(U).map(k => [`h.${k}.s`, U[k]]));
setAuthProvider({ async getUser(t) { if (!TOK[t]) throw createAppError('UNAUTHENTICATED', 'x', 401); return { id: TOK[t] }; } });

// Datas: D = um domingo daqui a 2–8 dias (sempre no futuro); D7 = o domingo seguinte; SEG = segunda depois de D.
const add = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const D = (() => { let d = add(hoje, 2); while (new Date(`${d}T12:00:00Z`).getUTCDay() !== 0) d = add(d, 1); return d; })();
const D7 = add(D, 7);
const SEG = add(D, 1);
const horarioSemDomingo = Object.fromEntries(['seg', 'ter', 'qua', 'qui', 'sex', 'sab'].map(k => [k, { ativo: true, inicio: '09:00', fim: '19:00' }]));
const db = installMemoryBackend({
  empresas: [{ id: E, nome: 'Salão', horario_por_dia: { ...horarioSemDomingo, dom: { ativo: false } }, slot_padrao: 30, buffer_min: 0 }],
  profissionais: [
    { id: P.edu, empresa_id: E, nome: 'Eduardo', ativo: true, horario: {} },
    { id: P.a, empresa_id: E, nome: 'Ana', ativo: true, horario: {} },
    { id: P.b, empresa_id: E, nome: 'Bruno', ativo: true, horario: {} },
    { id: P.c, empresa_id: E, nome: 'Carla', ativo: true, horario: {} }
  ],
  servicos: [{ id: S60, empresa_id: E, nome: 'Corte longo', valor_centavos: 8000, duracao_min: 60, ativo: true }],
  clientes: [], agendamentos: [], lista_espera: [], comandos: [], comando_itens: []
});

let base;
function request(method, p, { token = 'h.admin.s', body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const headers = token ? { authorization: `Bearer ${token}` } : {};
    if (payload !== null) { headers['content-type'] = 'application/json'; headers['content-length'] = Buffer.byteLength(payload); }
    const req = http.request(base + p, { method, headers }, res => {
      let raw = ''; res.on('data', c => { raw += c; });
      res.on('end', () => { let data = null; try { data = JSON.parse(raw); } catch (_) {} resolve({ status: res.statusCode, data }); });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}
const code = r => r.data && r.data.error && r.data.error.code;
const slots = async (prof, data, token = 'h.admin.s') => {
  const r = await request('GET', `/api/agenda/slots?data=${data}&profissionalId=${prof}&servicoId=${S60}`, { token });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  return r.data.data;
};
const horas = s => s.slots.map(x => x.horario);
const excecao = (body, token = 'h.admin.s') => request('POST', '/api/disponibilidade/excecoes', { token, body });
const agendar = (prof, data, horario, extra = {}, token = 'h.recep.s') => request('POST', '/api/agenda', { token, body: { servicoId: S60, profissionalId: prof, data, horario, ...extra } });

// ---------- motor ----------
test('D01 motor: precedência (fechamento > exceção da unidade > semanal; ausência > exceção do profissional > semanal; bloqueio retira)', () => {
  const semanal = [
    { profissional_id: null, dia_semana: 1, inicio: '09:00', fim: '19:00' },
    { profissional_id: 'p', dia_semana: 1, inicio: '09:00', fim: '19:00' }
  ];
  const prof = { id: 'p', escala_publicada_em: 'x' };
  const seg = '2026-11-16';
  const dia = (excecoes, p = prof) => disponibilidadeDoDia({ data: seg, semanal, excecoes, profissional: p });
  assert.deepStrictEqual(dia([]).periodos, [{ start: 540, end: 1140 }]);
  assert.strictEqual(dia([{ tipo: 'fechamento', data_inicio: seg, data_fim: seg }]).codigo, 'UNIDADE_FECHADA');
  assert.deepStrictEqual(dia([{ tipo: 'horario', data_inicio: seg, data_fim: seg, inicio: '10:00', fim: '12:00' }]).periodos, [{ start: 600, end: 720 }]);
  assert.strictEqual(dia([{ profissional_id: 'p', tipo: 'ausencia', data_inicio: seg, data_fim: seg }]).codigo, 'AUSENCIA');
  assert.deepStrictEqual(dia([{ profissional_id: 'p', tipo: 'bloqueio', data_inicio: seg, data_fim: seg, inicio: '12:00', fim: '13:00' }]).periodos, [{ start: 540, end: 720 }, { start: 780, end: 1140 }]);
  assert.deepStrictEqual(dia([{ tipo: 'fechamento', data_inicio: seg, data_fim: seg, inicio: '18:00', fim: '19:00' }]).periodos, [{ start: 540, end: 1080 }], 'fechamento parcial');
  assert.strictEqual(dia([], { id: 'p', escala_publicada_em: null }).codigo, 'ESCALA_NAO_PUBLICADA');
  assert.strictEqual(disponibilidadeDoDia({ data: '2026-11-15', semanal, excecoes: [], profissional: prof }).codigo, 'UNIDADE_SEM_HORARIO', 'domingo sem regra: nada');
  const alt = [{ profissional_id: null, dia_semana: 1, inicio: '09:00', fim: '12:00', a_cada_semanas: 2, semana_ancora: seg }, { profissional_id: 'p', dia_semana: 1, inicio: '09:00', fim: '12:00' }];
  assert.strictEqual(disponibilidadeDoDia({ data: seg, semanal: alt, excecoes: [], profissional: prof }).codigo, 'OK');
  assert.strictEqual(disponibilidadeDoDia({ data: '2026-11-23', semanal: alt, excecoes: [], profissional: prof }).codigo, 'UNIDADE_SEM_HORARIO', 'escala alternada: semana sim, semana não');
  assert.deepStrictEqual(subtrair([{ start: 0, end: 100 }], [{ start: 20, end: 30 }, { start: 90, end: 200 }]), [{ start: 0, end: 20 }, { start: 30, end: 90 }]);
  assert.deepStrictEqual(intersecao([{ start: 0, end: 50 }], [{ start: 40, end: 60 }]), [{ start: 40, end: 50 }]);
});

test('D02 existentes mantêm o horário (conversão) e o domingo segue fechado', async () => {
  const seg = await slots(P.edu, SEG);
  assert.ok(horas(seg).includes('09:00') && horas(seg).includes('18:00') && !horas(seg).includes('18:30'), JSON.stringify(horas(seg)));
  const dom = await slots(P.edu, D);
  assert.deepStrictEqual([dom.slots.length, dom.disponibilidade.codigo], [0, 'UNIDADE_SEM_HORARIO']);
});

// ---------- cenário obrigatório ----------
test('D03 cenário: unidade abre no domingo D das 08 às 16; Eduardo 08–12, Ana 09–15, Bruno 10–16 com intervalo 12–13', async () => {
  assert.strictEqual((await excecao({ tipo: 'horario', dataInicio: D, dataFim: D, periodos: [{ inicio: '08:00', fim: '16:00' }], motivo: 'Domingo excepcional' })).status, 201);
  const ed = await slots(P.edu, D);
  assert.deepStrictEqual([ed.slots.length, ed.disponibilidade.codigo], [0, 'FOLGA'], 'abrir a unidade não libera ninguém');
  for (const [p, periodos] of [[P.edu, [{ inicio: '08:00', fim: '12:00' }]], [P.a, [{ inicio: '09:00', fim: '15:00' }]], [P.b, [{ inicio: '10:00', fim: '12:00' }, { inicio: '13:00', fim: '16:00' }]]]) {
    const r = await excecao({ profissionalId: p, tipo: 'horario', dataInicio: D, dataFim: D, periodos });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  }
});

test('D04 (1, 2, 3) só no domingo D e só para os escolhidos; os outros domingos seguem fechados', async () => {
  assert.ok(horas(await slots(P.edu, D)).includes('08:00'));
  for (const p of [P.edu, P.a, P.b]) assert.strictEqual((await slots(p, D7)).slots.length, 0, 'domingo seguinte fechado');
  const carla = await slots(P.c, D);
  assert.deepStrictEqual([carla.slots.length, carla.disponibilidade.codigo], [0, 'FOLGA']);
  const origem = await request('GET', `/api/disponibilidade/dia?data=${D}&profissionalId=${P.c}`);
  assert.ok(/não trabalha/.test(origem.data.data.origem), 'origem da regra explicada');
});

test('D05 (4, 5) intervalo do Bruno nunca oferecido; serviço de 60 min não passa do fim de cada período', async () => {
  const ultimo = s => horas(s).sort().pop();
  assert.strictEqual(ultimo(await slots(P.edu, D)), '11:00');
  assert.strictEqual(ultimo(await slots(P.a, D)), '14:00');
  const b = horas(await slots(P.b, D));
  assert.strictEqual(b.sort().pop(), '15:00');
  assert.ok(!b.some(h => h > '11:00' && h < '13:00'), `nada atravessa o intervalo: ${b}`);
  assert.ok(b.includes('11:00') && b.includes('13:00'), 'controle negativo: as bordas do intervalo continuam');
});

test('D06 (6) bloqueio e agendamento existentes são respeitados; servidor recusa fora da disponibilidade', async () => {
  assert.strictEqual((await excecao({ profissionalId: P.a, tipo: 'bloqueio', dataInicio: D, dataFim: D, periodos: [{ inicio: '10:00', fim: '11:00' }] }, 'h.recep.s')).status, 201);
  const a = horas(await slots(P.a, D));
  assert.ok(!a.includes('10:00') && !a.includes('09:30') && a.includes('11:00'), `bloqueio da Ana: ${a}`);
  assert.strictEqual((await agendar(P.b, D, '14:00')).status, 201);
  const b = horas(await slots(P.b, D));
  assert.ok(!b.includes('14:00') && !b.includes('13:30') && !b.includes('14:30') && b.includes('13:00') && b.includes('15:00'), `agendamento do Bruno: ${b}`);
  const fora = await agendar(P.b, D, '12:00');
  assert.deepStrictEqual([fora.status, code(fora)], [409, 'FORA_DA_DISPONIBILIDADE'], 'intervalo recusado no servidor');
  const carla = await agendar(P.c, D, '10:00');
  assert.strictEqual(code(carla), 'FORA_DA_DISPONIBILIDADE', 'profissional fora da escala recusado');
  const forcado = await agendar(P.b, D, '12:00', { foraDaDisponibilidade: true });
  assert.strictEqual(forcado.status, 201, 'encaixe forçado por quem tem agenda:encaixar');
  assert.ok(db.agendamento_eventos.some(e => e.agendamento_id === forcado.data.data.id && e.tipo === 'criado' && JSON.stringify(e.payload || e).includes('fora_da_disponibilidade')), 'registrado');
});

test('D07 (7) sem permissão não altera: recepção e profissional não abrem a unidade; profissional só bloqueia a própria agenda', async () => {
  for (const token of ['h.recep.s', 'h.edu.s']) {
    const r = await excecao({ tipo: 'fechamento', dataInicio: D7, dataFim: D7 }, token);
    assert.deepStrictEqual([r.status, code(r)], [403, 'INSUFFICIENT_ROLE'], token);
    const s = await request('PUT', `/api/disponibilidade/profissionais/${P.c}/semanal`, { token, body: { periodos: [] } });
    assert.strictEqual(s.status, 403, `${token} não muda escala`);
  }
  assert.strictEqual((await excecao({ profissionalId: P.c, tipo: 'horario', dataInicio: D7, dataFim: D7, periodos: [{ inicio: '09:00', fim: '10:00' }] }, 'h.recep.s')).status, 403, 'recepção não define horário excepcional');
  const outro = await excecao({ profissionalId: P.a, tipo: 'bloqueio', dataInicio: SEG, dataFim: SEG, periodos: [{ inicio: '09:00', fim: '10:00' }] }, 'h.edu.s');
  assert.deepStrictEqual([outro.status, code(outro)], [403, 'NOT_OWN_RESOURCE']);
  const proprio = await excecao({ profissionalId: P.edu, tipo: 'bloqueio', dataInicio: SEG, dataFim: SEG, periodos: [{ inicio: '09:00', fim: '10:00' }], motivo: 'Médico' }, 'h.edu.s');
  assert.strictEqual(proprio.status, 201, 'profissional bloqueia o próprio horário');
  const gestor = await excecao({ tipo: 'fechamento', dataInicio: add(D7, 14), dataFim: add(D7, 14), motivo: 'Feriado' }, 'h.gestor.s');
  assert.strictEqual(gestor.status, 201, 'controle negativo: gerente fecha a unidade');
  assert.strictEqual((await request('POST', '/api/disponibilidade/excecoes', { token: process.env.API_ACCESS_TOKEN, body: { tipo: 'fechamento', dataInicio: D7, dataFim: D7 } })).status, 401, 'token legado não muda escala');
});

test('D08 (8) mudança que afeta agendamento mostra o conflito e não grava sem decisão; nada é cancelado', async () => {
  const ag = await agendar(P.edu, D, '11:00');
  assert.strictEqual(ag.status, 201);
  const exc = db.disponibilidade_excecoes.find(e => e.profissional_id === P.edu && e.data_inicio === D && e.tipo === 'horario');
  const sem = await request('DELETE', `/api/disponibilidade/excecoes/${exc.id}`, { body: {} });
  assert.deepStrictEqual([sem.status, code(sem)], [409, 'CONFLITOS_PENDENTES']);
  const lista = sem.data.error.details.afetados;
  assert.deepStrictEqual(lista.map(a => [a.horario, a.profissional]), [['11:00', 'Eduardo']]);
  assert.ok(db.disponibilidade_excecoes.some(e => e.id === exc.id), 'nada gravado');
  const proprio = await excecao({ profissionalId: P.edu, tipo: 'ausencia', dataInicio: D, dataFim: D, decisoes: [{ agendamentoId: ag.data.data.id, decisao: 'manter' }] }, 'h.edu.s');
  assert.strictEqual(proprio.status, 403, 'profissional não decide conflito: precisa de escala:conflitos');
  const com = await request('DELETE', `/api/disponibilidade/excecoes/${exc.id}`, { body: { decisoes: [{ agendamentoId: ag.data.data.id, decisao: 'manter' }] } });
  assert.strictEqual(com.status, 200, JSON.stringify(com.data));
  assert.strictEqual(db.agendamentos.find(a => a.id === ag.data.data.id).status, 'agendado', 'o agendamento continua lá');
  const ev = db.disponibilidade_eventos[db.disponibilidade_eventos.length - 1];
  assert.deepStrictEqual([ev.acao, ev.actor_id, ev.decisoes[0].decisao, ev.antes.length], ['excecao_remover', U.admin, 'manter', 1], 'trilha com quem, o quê e a decisão');
});

test('D09 (9) profissional novo fica indisponível até a escala ser publicada; publicar libera', async () => {
  const novo = await request('POST', '/api/profissionais', { body: { nome: 'Novato' } });
  assert.strictEqual(novo.status, 201, JSON.stringify(novo.data));
  const id = novo.data.data.id;
  const antes = await slots(id, SEG);
  assert.deepStrictEqual([antes.slots.length, antes.disponibilidade.codigo], [0, 'ESCALA_NAO_PUBLICADA']);
  assert.strictEqual(code(await agendar(id, SEG, '10:00')), 'FORA_DA_DISPONIBILIDADE');
  const pub = await request('PUT', `/api/disponibilidade/profissionais/${id}/semanal`, { body: { periodos: [{ diaSemana: 1, inicio: '09:00', fim: '13:00' }, { diaSemana: 1, inicio: '14:00', fim: '18:00' }] } });
  assert.strictEqual(pub.status, 200, JSON.stringify(pub.data));
  const depois = horas(await slots(id, SEG));
  assert.ok(depois.includes('09:00') && depois.includes('17:00') && !depois.includes('12:30'), `${depois}`);
  assert.ok(horas(await slots(P.a, SEG)).includes('09:00'), 'existente não muda');
});

test('D10 entradas inválidas e outra empresa são recusadas', async () => {
  for (const body of [
    { tipo: 'horario', dataInicio: D, dataFim: D, periodos: [{ inicio: '16:00', fim: '08:00' }] },
    { tipo: 'horario', dataInicio: D, dataFim: D, periodos: [{ inicio: '08:00', fim: '12:00' }, { inicio: '11:00', fim: '13:00' }] },
    { tipo: 'ausencia', dataInicio: D, dataFim: D },
    { tipo: 'fechamento', dataInicio: D7, dataFim: D },
    { tipo: 'fechamento', dataInicio: '2026-02-30', dataFim: '2026-02-30' },
    { profissionalId: P.a, tipo: 'ausencia', dataInicio: D, dataFim: D, periodos: [{ inicio: '08:00', fim: '09:00' }] },
    { tipo: 'fechamento', dataInicio: D7, dataFim: D7, empresa_id: E }
  ]) {
    assert.strictEqual((await excecao(body)).status, 422, JSON.stringify(body));
  }
  const fora = await excecao({ profissionalId: 'a0000000-0000-4000-8000-0000000000ff', tipo: 'ausencia', dataInicio: D, dataFim: D });
  assert.strictEqual(fora.status, 404);
});

test('D11 visão do profissional: vê só a própria escala; a gestão vê todos', async () => {
  const meu = await request('GET', '/api/disponibilidade', { token: 'h.edu.s' });
  assert.deepStrictEqual(meu.data.data.profissionais.map(p => p.nome), ['Eduardo']);
  assert.ok(meu.data.data.excecoes.every(e => !e.profissionalId || e.profissionalId === P.edu));
  const todos = await request('GET', '/api/disponibilidade');
  assert.ok(todos.data.data.profissionais.length >= 5);
  assert.strictEqual((await request('GET', `/api/disponibilidade/dia?data=${D}&profissionalId=${P.a}`, { token: 'h.edu.s' })).status, 403);
});

test('D12 Red Team: profissionalId que não é texto não vira "unidade" para escapar da permissão', async () => {
  for (const id of [[], [''], [null], 5, {}]) {
    const prof = await excecao({ profissionalId: id, tipo: 'fechamento', dataInicio: add(D7, 21), dataFim: add(D7, 21) }, 'h.edu.s');
    assert.strictEqual(prof.status, 403, `profissional com ${JSON.stringify(id)}: ${prof.status}`);
    const rec = await excecao({ profissionalId: id, tipo: 'fechamento', dataInicio: add(D7, 21), dataFim: add(D7, 21) }, 'h.recep.s');
    assert.strictEqual(rec.status, 403, `recepção com ${JSON.stringify(id)}`);
    const adm = await excecao({ profissionalId: id, tipo: 'fechamento', dataInicio: add(D7, 21), dataFim: add(D7, 21) });
    assert.strictEqual(adm.status, 422, `admin com ${JSON.stringify(id)} recusado como entrada inválida`);
  }
  assert.ok(!db.disponibilidade_excecoes.some(e => e.data_inicio === add(D7, 21)), 'nada gravado');
});

test('D13 Red Team: zerar o horário da unidade não desliga a checagem do servidor', async () => {
  const semanalAntes = db.disponibilidade_semanal.filter(r => !r.profissional_id).map(r => ({ diaSemana: r.dia_semana, inicio: r.inicio, fim: r.fim }));
  const zera = await request('PUT', '/api/disponibilidade/unidade/semanal', { body: { periodos: [], decisoes: db.agendamentos.map(a => ({ agendamentoId: a.id, decisao: 'manter' })) } });
  assert.strictEqual(zera.status, 200, JSON.stringify(zera.data));
  const r = await agendar(P.a, add(SEG, 7), '03:00');
  assert.deepStrictEqual([r.status, code(r)], [409, 'FORA_DA_DISPONIBILIDADE']);
  assert.strictEqual((await request('PUT', '/api/disponibilidade/unidade/semanal', { body: { periodos: semanalAntes } })).status, 200);
});

test('D14 Red Team: conversão mantém o dia em que só o profissional tinha horário', () => {
  const { periodosDaUnidade, periodosDoProfissional, periodosExtrasDaUnidade } = require('../src/engines/disponibilidadeLegado');
  const empresa = { horario_por_dia: { seg: { ativo: true, inicio: '09:00', fim: '18:00' }, dom: { ativo: false } } };
  const prof = { horario: { seg: { ativo: true, inicio: '10:00', fim: '20:00' }, dom: { ativo: true, inicio: '09:00', fim: '13:00' } } };
  const unidade = periodosDaUnidade(empresa);
  const dele = periodosDoProfissional(prof, empresa);
  const extras = periodosExtrasDaUnidade(unidade, [dele]);
  assert.deepStrictEqual(extras, [{ diaSemana: 0, inicio: '09:00', fim: '13:00' }]);
  const semanal = [...unidade, ...extras].map(x => ({ profissional_id: null, dia_semana: x.diaSemana, inicio: x.inicio, fim: x.fim }))
    .concat(dele.map(x => ({ profissional_id: 'p', dia_semana: x.diaSemana, inicio: x.inicio, fim: x.fim })));
  const domingo = disponibilidadeDoDia({ data: '2026-11-22', semanal, excecoes: [], profissional: { id: 'p', escala_publicada_em: 'x' } });
  assert.deepStrictEqual(domingo.periodos, [{ start: 540, end: 780 }], 'domingo dele continua 09–13, como antes');
  const outro = disponibilidadeDoDia({ data: '2026-11-22', semanal, excecoes: [], profissional: { id: 'q', escala_publicada_em: 'x' } });
  assert.strictEqual(outro.codigo, 'FOLGA', 'quem não tinha domingo continua sem');
});

// ---------- Onda 2 (D-035): lote e modelos ----------
const lote = (body, token = 'h.admin.s') => request('POST', '/api/disponibilidade/lote', { token, body });
const SAB2 = add(D7, 6);

test('D15 lote com prévia: simular não grava; mostra quem, o quê, afetados e inválidos', async () => {
  const antes = db.disponibilidade_excecoes.length;
  const r = await lote({ profissionalIds: [P.a, P.b, 'a0000000-0000-4000-8000-0000000000ff'], operacao: { tipo: 'ausencia', dataInicio: SAB2, dataFim: SAB2, motivo: 'Treinamento' }, simular: true });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  const p = r.data.data;
  assert.deepStrictEqual([p.simulado, p.alvos.map(x => x.nome).sort(), p.operacoes.excecoes, p.invalidos.length], [true, ['Ana', 'Bruno'], 2, 1]);
  assert.ok(/Ausência/.test(p.alteracao));
  assert.strictEqual(db.disponibilidade_excecoes.length, antes, 'prévia não grava');
  const sem = await lote({ profissionalIds: [P.a, 'a0000000-0000-4000-8000-0000000000ff'], operacao: { tipo: 'ausencia', dataInicio: SAB2, dataFim: SAB2 } });
  assert.deepStrictEqual([sem.status, code(sem)], [422, 'LOTE_INVALIDO'], 'não aplica com item inválido');
});

test('D16 lote aplica tudo de uma vez: ausência para dois e fechamento da unidade, com trilha', async () => {
  const ev = db.disponibilidade_eventos.length;
  const r = await lote({ profissionalIds: [P.a, P.b], operacao: { tipo: 'ausencia', dataInicio: SAB2, dataFim: SAB2, motivo: 'Treinamento' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  for (const p of [P.a, P.b]) assert.strictEqual((await slots(p, SAB2)).disponibilidade.codigo, 'AUSENCIA');
  assert.ok(horas(await slots(P.edu, SAB2)).length > 0, 'controle negativo: quem não foi escolhido continua');
  const fecha = await lote({ incluirUnidade: true, operacao: { tipo: 'fechamento', dataInicio: add(SAB2, 1), dataFim: add(SAB2, 1), motivo: 'Feriado' } });
  assert.strictEqual(fecha.status, 200, JSON.stringify(fecha.data));
  assert.ok(db.disponibilidade_eventos.length > ev, 'trilha gravada');
});

test('D17 lote que afeta agendamento: 409 com a lista; com decisão, aplica e mantém', async () => {
  const sab3 = add(SAB2, 7);
  const ag = await agendar(P.a, sab3, '10:00');
  assert.strictEqual(ag.status, 201, JSON.stringify(ag.data));
  const r = await lote({ profissionalIds: [P.a, P.b], operacao: { tipo: 'ausencia', dataInicio: sab3, dataFim: sab3 } });
  assert.deepStrictEqual([r.status, code(r)], [409, 'CONFLITOS_PENDENTES']);
  assert.deepStrictEqual(r.data.error.details.afetados.map(a => a.profissional), ['Ana']);
  const ok = await lote({ profissionalIds: [P.a, P.b], operacao: { tipo: 'ausencia', dataInicio: sab3, dataFim: sab3 }, decisoes: [{ agendamentoId: ag.data.data.id, decisao: 'manter' }] });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(db.agendamentos.find(a => a.id === ag.data.data.id).status, 'agendado');
});

test('D18 modelos: criar, nome único, editar, duplicar, arquivar e reativar', async () => {
  const c = await request('POST', '/api/disponibilidade/modelos', { body: { nome: 'Equipe de sábado', periodos: [{ diaSemana: 6, inicio: '08:00', fim: '14:00' }] } });
  assert.strictEqual(c.status, 201, JSON.stringify(c.data));
  const id = c.data.data.id;
  assert.deepStrictEqual(code(await request('POST', '/api/disponibilidade/modelos', { body: { nome: ' equipe de SÁBADO ' } })), 'MODEL_NAME_EXISTS');
  assert.strictEqual((await request('PATCH', `/api/disponibilidade/modelos/${id}`, { body: { periodos: [{ diaSemana: 6, inicio: '08:00', fim: '13:00' }] } })).data.data.periodos[0].fim, '13:00');
  const dup = await request('POST', `/api/disponibilidade/modelos/${id}/duplicar`, { body: {} });
  assert.deepStrictEqual([dup.status, dup.data.data.nome], [201, 'Equipe de sábado (cópia)']);
  assert.strictEqual((await request('PATCH', `/api/disponibilidade/modelos/${dup.data.data.id}`, { body: { arquivado: true } })).data.data.arquivado, true);
  const lista = (await request('GET', '/api/disponibilidade/modelos')).data.data.map(m => m.nome);
  assert.deepStrictEqual(lista, ['Equipe de sábado'], 'arquivado sai da lista');
  assert.strictEqual((await request('GET', '/api/disponibilidade/modelos?arquivados=1')).data.data.length, 2);
  for (const body of [{ nome: '' }, { nome: 'x'.repeat(81) }, { nome: 'Ok', periodos: [{ diaSemana: 9, inicio: '08:00', fim: '09:00' }] }]) {
    assert.strictEqual((await request('POST', '/api/disponibilidade/modelos', { body })).status, 422, JSON.stringify(body));
  }
});

test('D19 aplicar modelo num período cria horário excepcional só nos dias do modelo; mudar o modelo não muda o aplicado', async () => {
  const [m] = (await request('GET', '/api/disponibilidade/modelos')).data.data;
  const sab4 = add(SAB2, 14);
  assert.strictEqual((await lote({ incluirUnidade: true, profissionalIds: [P.c], operacao: { modeloId: m.id, modo: 'periodo', dataInicio: add(sab4, -1), dataFim: add(sab4, 1) } })).status, 200);
  const carla = await slots(P.c, sab4);
  assert.deepStrictEqual([horas(carla)[0], horas(carla).sort().pop()], ['08:00', '12:00'], `${horas(carla)}`);
  assert.ok(!db.disponibilidade_excecoes.some(e => e.profissional_id === P.c && e.data_inicio !== sab4 && e.tipo === 'horario' && e.data_inicio >= add(sab4, -1) && e.data_inicio <= add(sab4, 1)), 'só o sábado do período');
  await request('PATCH', `/api/disponibilidade/modelos/${m.id}`, { body: { periodos: [{ diaSemana: 6, inicio: '09:00', fim: '10:00' }] } });
  assert.strictEqual(horas(await slots(P.c, sab4))[0], '08:00', 'aplicado continua igual');
  const semanal = await lote({ profissionalIds: [P.c], operacao: { modeloId: m.id, modo: 'semanal' } });
  assert.strictEqual(semanal.status, 200, JSON.stringify(semanal.data));
  assert.deepStrictEqual(db.disponibilidade_semanal.filter(r => r.profissional_id === P.c).map(r => `${r.dia_semana} ${r.inicio}-${r.fim}`), ['6 09:00-10:00'], 'como semana padrão substitui a escala dela');
});

test('D20 lote e modelos: só gestão; recepção, profissional e legado recusados', async () => {
  for (const [token, status] of [['h.recep.s', 403], ['h.edu.s', 403], [process.env.API_ACCESS_TOKEN, 401]]) {
    assert.strictEqual((await lote({ profissionalIds: [P.a], operacao: { tipo: 'ausencia', dataInicio: SAB2, dataFim: SAB2 }, simular: true }, token)).status, status, `lote ${token}`);
    assert.strictEqual((await request('GET', '/api/disponibilidade/modelos', { token })).status, status, `modelos ${token}`);
  }
  assert.strictEqual((await lote({ profissionalIds: [P.a], operacao: { tipo: 'ausencia', dataInicio: SAB2, dataFim: SAB2 }, simular: true }, 'h.gestor.s')).status, 200, 'controle negativo: gerente pode');
});

// ---------- D-046: bloqueio do próprio profissional é dele; histórico imutável com cópia ----------
test('D21 bloqueio marcado pelo profissional: só ele remove; gestão, recepção e admin recebem 403', async () => {
  const lista = (await request('GET', '/api/disponibilidade')).data.data.excecoes;
  const dele = lista.find(e => e.profissionalId === P.edu && e.tipo === 'bloqueio' && e.motivo === 'Médico');
  assert.ok(dele && dele.marcadoPeloProfissional === true, 'a lista marca o bloqueio como do profissional');
  for (const token of ['h.admin.s', 'h.gestor.s', 'h.recep.s']) {
    const r = await request('DELETE', `/api/disponibilidade/excecoes/${dele.id}`, { token, body: {} });
    assert.deepStrictEqual([r.status, code(r)], [403, 'BLOQUEIO_DO_PROFISSIONAL'], token);
  }
  assert.ok(db.disponibilidade_excecoes.some(e => e.id === dele.id), 'continua na agenda');
  // Controle negativo: bloqueio que a gestão marcou para ele, a gestão remove.
  const g = await excecao({ profissionalId: P.edu, tipo: 'bloqueio', dataInicio: SEG, dataFim: SEG, periodos: [{ inicio: '15:00', fim: '16:00' }], motivo: '=HYPERLINK("http://x")' }, 'h.gestor.s');
  assert.strictEqual(g.status, 201);
  const daGestao = (await request('GET', '/api/disponibilidade')).data.data.excecoes.find(e => e.id === g.data.data.ids[0]);
  assert.strictEqual(daGestao.marcadoPeloProfissional, false);
  assert.strictEqual((await request('DELETE', `/api/disponibilidade/excecoes/${daGestao.id}`, { token: 'h.gestor.s', body: {} })).status, 200, 'o da gestão a gestão remove');
  // O próprio profissional remove o seu (cancelar é livre; a trilha guarda).
  const r = await request('DELETE', `/api/disponibilidade/excecoes/${dele.id}`, { token: 'h.edu.s', body: {} });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
});

test('D22 histórico de bloqueios: da trilha imutável, com origem, só o seu para o profissional, CSV com SHA-256', async () => {
  const h = await request('GET', '/api/disponibilidade/bloqueios/historico', { token: 'h.edu.s' });
  assert.strictEqual(h.status, 200, JSON.stringify(h.data));
  const { itens, csv, sha256 } = h.data.data;
  assert.ok(itens.length >= 4 && itens.every(i => i.profissionalId === P.edu), 'profissional vê só o próprio');
  const chave = i => [i.acao, i.inicio, i.origem].join(' ');
  const ks = itens.map(chave);
  for (const k of ['marcou 09:00 profissional', 'removeu 09:00 profissional', 'marcou 15:00 equipe', 'removeu 15:00 equipe']) assert.ok(ks.includes(k), `${k} em ${ks}`);
  assert.ok(itens.find(i => i.inicio === '15:00').feitoPor === 'gestor', 'nome de quem fez');
  assert.ok(itens.every((i, n) => !n || itens[n - 1].quando >= i.quando), 'mais recente primeiro');
  assert.strictEqual(createHash('sha256').update(csv, 'utf8').digest('hex'), sha256, 'SHA-256 confere com o CSV');
  assert.ok(csv.startsWith('evento,seq,hash,quando,acao,') && csv.includes(`"'=HYPERLINK(""http://x"")"`), 'fórmula de planilha neutralizada');
  const outro = await request('GET', `/api/disponibilidade/bloqueios/historico?profissionalId=${P.a}`, { token: 'h.edu.s' });
  assert.ok(outro.data.data.itens.every(i => i.profissionalId === P.edu), 'pedir outro profissional não vaza');
  const daAna = await request('GET', `/api/disponibilidade/bloqueios/historico?profissionalId=${P.a}`);
  assert.ok(daAna.status === 200 && daAna.data.data.itens.every(i => i.profissionalId === P.a), 'gestão filtra por profissional');
  assert.strictEqual((await request('GET', '/api/disponibilidade/bloqueios/historico', { token: process.env.API_ACCESS_TOKEN })).status, 401, 'token legado não lê');
  assert.strictEqual((await request('GET', '/api/disponibilidade/bloqueios/historico?profissionalId=x')).status, 422);
});

// ---------- D-046 Onda 1 (023): encurtar, aceite da escala, corrente da trilha ----------
test('D23 encurtar: só dentro do original; o do profissional só ele; o da gestão a gestão; vai para o histórico', async () => {
  const marca = (body, token) => excecao({ profissionalId: P.edu, tipo: 'bloqueio', dataInicio: SEG, dataFim: SEG, ...body }, token);
  const dele = await marca({ periodos: [{ inicio: '13:00', fim: '16:00' }], motivo: 'Curso' }, 'h.edu.s');
  assert.strictEqual(dele.status, 201, JSON.stringify(dele.data));
  const id = dele.data.data.ids[0];
  const enc = (body, token = 'h.edu.s', alvo = id) => request('POST', `/api/disponibilidade/excecoes/${alvo}/encurtar`, { token, body });
  for (const token of ['h.admin.s', 'h.gestor.s', 'h.recep.s']) {
    const r = await enc({ fim: '15:00' }, token);
    assert.deepStrictEqual([r.status, code(r)], [403, 'BLOQUEIO_DO_PROFISSIONAL'], token);
  }
  for (const body of [{ inicio: '12:00' }, { fim: '17:00' }, { fim: '13:00' }, { inicio: '13:00', fim: '16:00' }, { dataInicio: D }]) {
    const r = await enc(body);
    assert.strictEqual(r.status, 422, `${JSON.stringify(body)} ${JSON.stringify(r.data)}`);
  }
  assert.strictEqual((await enc({ fim: 'xx' })).status, 422);
  const ok = await enc({ fim: '14:30' });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.data));
  assert.deepStrictEqual([ok.data.data.antes.fim, ok.data.data.depois.fim, ok.data.data.depois.id], ['16:00', '14:30', id], 'mesmo bloqueio, menor');
  // D-079: a grade parte do início da janela liberada (14:30) e anda pela duração.
  assert.ok(horas(await slots(P.edu, SEG)).includes('14:30'), 'o horário liberado volta a ser oferecido');
  const g = await marca({ periodos: [{ inicio: '17:00', fim: '18:00' }] }, 'h.gestor.s');
  assert.strictEqual((await enc({ fim: '17:30' }, 'h.recep.s', g.data.data.ids[0])).status, 200, 'o da equipe a equipe encurta');
  const aus = await excecao({ profissionalId: P.edu, tipo: 'ausencia', dataInicio: add(SEG, 21), dataFim: add(SEG, 23) }, 'h.edu.s');
  const ausId = aus.data.data.ids[0];
  assert.strictEqual((await enc({ inicio: '09:00', fim: '10:00' }, 'h.edu.s', ausId)).status, 422, 'ausência não ganha horário');
  assert.strictEqual((await enc({ dataFim: add(SEG, 21) }, 'h.edu.s', ausId)).status, 200, 'ausência encurtada pelas datas');
  const fechamento = db.disponibilidade_excecoes.find(e => !e.profissional_id);
  assert.strictEqual((await enc({ dataFim: fechamento.data_inicio }, 'h.admin.s', fechamento.id)).status, 422, 'exceção da unidade não se encurta');
  const h = (await request('GET', '/api/disponibilidade/bloqueios/historico', { token: 'h.edu.s' })).data.data;
  const e = h.itens.find(i => i.acao === 'encurtou' && i.inicio === '13:00');
  assert.ok(e && e.fim === '14:30' && e.origem === 'profissional' && /era .* 13:00–16:00/.test(e.detalhe), JSON.stringify(e));
});

test('D24 aceite da escala: só o próprio, só a última, idempotente; a gestão vê a situação', async () => {
  const def = await request('PUT', `/api/disponibilidade/profissionais/${P.edu}/semanal`, { body: { periodos: [{ diaSemana: 1, inicio: '09:00', fim: '19:00' }, { diaSemana: 2, inicio: '09:00', fim: '19:00' }], decisoes: [] } });
  assert.strictEqual(def.status, 200, JSON.stringify(def.data));
  const sit = async (token = 'h.admin.s') => (await request('GET', '/api/disponibilidade', { token })).data.data.profissionais.find(p => p.id === P.edu).aceite;
  const pend = await sit();
  assert.strictEqual(pend.situacao, 'pendente');
  const aceitar = (eventoId, token = 'h.edu.s') => request('POST', '/api/disponibilidade/escala/aceitar', { token, body: { eventoId } });
  assert.deepStrictEqual([(await aceitar(pend.eventoId, 'h.admin.s')).status, code(await aceitar(pend.eventoId, 'h.admin.s'))], [403, 'SO_O_PROFISSIONAL'], 'admin não aceita pelo profissional');
  assert.strictEqual((await aceitar('x')).status, 422);
  const r = await aceitar(pend.eventoId);
  assert.deepStrictEqual([r.status, r.data.data.jaAceita], [200, false], JSON.stringify(r.data));
  assert.strictEqual((await aceitar(pend.eventoId)).data.data.jaAceita, true, 'idempotente');
  const aceita = await sit('h.edu.s');
  assert.ok(aceita.situacao === 'aceita' && aceita.aceitaEm, JSON.stringify(aceita));
  await request('PUT', `/api/disponibilidade/profissionais/${P.edu}/semanal`, { body: { periodos: [{ diaSemana: 1, inicio: '10:00', fim: '19:00' }, { diaSemana: 2, inicio: '09:00', fim: '19:00' }], decisoes: [] } });
  assert.strictEqual((await sit()).situacao, 'pendente', 'escala nova volta a pedir aceite');
  const velho = await aceitar(pend.eventoId);
  assert.ok(velho.status === 422 && /A escala mudou/.test(velho.data.error.message), JSON.stringify(velho.data));
  const h = (await request('GET', '/api/disponibilidade/bloqueios/historico', { token: 'h.edu.s' })).data.data.itens;
  const ac = h.find(i => i.acao === 'aceitou_escala');
  assert.ok(ac && ac.origem === 'profissional' && ac.detalhe === 'Seg 09:00–19:00; Ter 09:00–19:00', JSON.stringify(ac));
  assert.ok(h.some(i => i.acao === 'definiu_escala' && i.origem === 'equipe' && i.detalhe.startsWith('Seg 10:00')), 'definição da escala no histórico');
});

test('D25 corrente da trilha: íntegra; adulterar um evento é detectado; o CSV leva o último elo', async () => {
  const c = await request('GET', '/api/disponibilidade/cadeia', { token: 'h.edu.s' });
  assert.ok(c.status === 200 && c.data.data.ok === true && c.data.data.total > 5, JSON.stringify(c.data));
  const h = (await request('GET', '/api/disponibilidade/bloqueios/historico', { token: 'h.edu.s' })).data.data;
  assert.ok(h.csv.includes(`hash ${c.data.data.ultimoHash}`) && h.itens.every(i => i.seq && /^[0-9a-f]{64}$/.test(i.hash)), 'CSV com o último elo; itens com seq e hash');
  const alvo = db.disponibilidade_eventos.find(e => e.seq === 3);
  const original = alvo.depois;
  alvo.depois = [];
  const quebra = (await request('GET', '/api/disponibilidade/cadeia')).data.data;
  alvo.depois = original;
  assert.deepStrictEqual([quebra.ok, quebra.quebraEm, quebra.motivo], [false, 3, 'o conteúdo do evento foi alterado']);
  assert.strictEqual((await request('GET', '/api/disponibilidade/cadeia')).data.data.ok, true, 'restaurado, volta a conferir');
  assert.strictEqual((await request('GET', '/api/disponibilidade/cadeia', { token: process.env.API_ACCESS_TOKEN })).status, 401);
});

test('D26 grade do dia: horário de trabalho de cada um sem tirar bloqueios; folga e unidade fechada com o código; profissional só a sua', async () => {
  const g = await request('GET', `/api/disponibilidade/grade?data=${SEG}`);
  assert.strictEqual(g.status, 200, JSON.stringify(g.data));
  const edu = g.data.data.profissionais.find(p => p.profissionalId === P.edu);
  assert.deepStrictEqual([edu.codigo, edu.periodos], ['OK', [{ inicio: '10:00', fim: '19:00' }]], 'escala da segunda (D24) inteira, sem recortar os bloqueios');
  assert.ok(db.disponibilidade_excecoes.some(e => e.profissional_id === P.edu && e.tipo === 'bloqueio' && e.data_inicio === SEG), 'há bloqueio no dia (não sai da grade)');
  const dom = await request('GET', `/api/disponibilidade/grade?data=${D7}`);
  assert.ok(dom.data.data.profissionais.every(p => p.periodos.length === 0 && p.codigo !== 'OK'), JSON.stringify(dom.data.data));
  const proprio = await request('GET', `/api/disponibilidade/grade?data=${SEG}`, { token: 'h.edu.s' });
  assert.deepStrictEqual(proprio.data.data.profissionais.map(p => p.profissionalId), [P.edu], 'profissional vê só a sua coluna');
  assert.strictEqual((await request('GET', '/api/disponibilidade/grade?data=x')).status, 422);
});

// ---------- D-050: calendário do mês e datas não consecutivas ----------
test('D27 calendário do mês: unidade especial e fechada por dia; conflito mantido aparece; profissional vê só o seu', async () => {
  const mes = D.slice(0, 7);
  const r = await request('GET', `/api/disponibilidade/mes?mes=${mes}`);
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  const dia = d => r.data.data.dias.find(x => x.data === d);
  assert.strictEqual(r.data.data.dias.length, new Date(Date.UTC(+mes.slice(0, 4), +mes.slice(5, 7), 0)).getUTCDate(), 'todos os dias do mês');
  assert.strictEqual(dia(D).unidade, 'especial', 'domingo D com horário excepcional');
  assert.ok(dia(D).conflitos >= 1, `agendamento mantido fora da escala no D08 aparece: ${JSON.stringify(dia(D))}`);
  const outroDomingo = r.data.data.dias.find(x => x.data !== D && new Date(`${x.data}T12:00:00Z`).getUTCDay() === 0 && !db.disponibilidade_excecoes.some(e => !e.profissional_id && e.data_inicio <= x.data && x.data <= e.data_fim));
  if (outroDomingo) assert.strictEqual(outroDomingo.unidade, 'sem_horario', 'domingo comum: unidade sem horário');
  const feriado = add(D7, 14);
  const f = await request('GET', `/api/disponibilidade/mes?mes=${feriado.slice(0, 7)}`);
  assert.strictEqual(f.data.data.dias.find(x => x.data === feriado).unidade, 'fechada', 'feriado fechado');
  const prof = await request('GET', `/api/disponibilidade/mes?mes=${mes}&profissionalIds=${P.a}`, { token: 'h.edu.s' });
  const somaProf = prof.data.data.dias.reduce((n, x) => n + x.agendamentos, 0);
  const doEdu = db.agendamentos.filter(a => a.profissional_id === P.edu && String(a.data).startsWith(mes) && ['agendado', 'confirmado', 'aguardando', 'em_atendimento'].includes(a.status)).length;
  assert.strictEqual(somaProf, doEdu, 'profissional: só os próprios, mesmo pedindo outro');
  assert.strictEqual((await request('GET', '/api/disponibilidade/mes?mes=2026-13')).status, 422);
});

test('D28 lote em datas não consecutivas: cria só nas datas escolhidas, prévia diz quais; limites', async () => {
  const d1 = add(SEG, 14); const d2 = add(SEG, 16); const meio = add(SEG, 15);
  const corpo = { profissionalIds: [P.a, P.b], operacao: { tipo: 'ausencia', datas: [d2, d1, d1], motivo: 'Curso' } };
  const prev = await request('POST', '/api/disponibilidade/lote', { token: 'h.gestor.s', body: { ...corpo, simular: true } });
  assert.strictEqual(prev.status, 200, JSON.stringify(prev.data));
  assert.ok(/em 2 data\(s\)/.test(prev.data.data.alteracao) && prev.data.data.operacoes.excecoes === 4, JSON.stringify(prev.data.data));
  const ap = await request('POST', '/api/disponibilidade/lote', { token: 'h.gestor.s', body: corpo });
  assert.strictEqual(ap.status, 200, JSON.stringify(ap.data));
  const criadas = db.disponibilidade_excecoes.filter(e => [P.a, P.b].includes(e.profissional_id) && e.motivo === 'Curso');
  assert.deepStrictEqual([...new Set(criadas.map(e => e.data_inicio))].sort(), [d1, d2]);
  assert.ok(criadas.every(e => e.data_inicio === e.data_fim) && !criadas.some(e => e.data_inicio === meio), 'o dia do meio não foi tocado');
  const bloq = await request('POST', '/api/disponibilidade/lote', { token: 'h.gestor.s', body: { profissionalIds: [P.a], operacao: { tipo: 'bloqueio', datas: [d1, d2], periodos: [{ inicio: '12:00', fim: '13:00' }] }, simular: true } });
  assert.strictEqual(bloq.data.data.operacoes.excecoes, 2, 'bloqueio: um por data');
  const muitas = Array.from({ length: 63 }, (_, i) => add(SEG, 30 + i));
  for (const datas of [[], muitas, ['2026-02-30'], 'x']) {
    const r = await request('POST', '/api/disponibilidade/lote', { token: 'h.gestor.s', body: { profissionalIds: [P.a], operacao: { tipo: 'ausencia', datas }, simular: true } });
    assert.strictEqual(r.status, 422, JSON.stringify(datas).slice(0, 40));
  }
});

// ---------- Onda 2: hardening de borda (sem migration) ----------
const clock = require('../src/config/clock');
const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');

test('D29 semanas alternadas (a_cada_semanas > 1) recusadas com 400 em toda rota que grava semanal; nada gravado', async () => {
  const antes = JSON.stringify(db.disponibilidade_semanal);
  const alt = { diaSemana: 2, inicio: '09:00', fim: '12:00', aCadaSemanas: 2, semanaAncora: SEG };
  const snake = { diaSemana: 2, inicio: '09:00', fim: '12:00', a_cada_semanas: '3' };
  for (const [m, p, body] of [
    ['PUT', `/api/disponibilidade/profissionais/${P.c}/semanal`, { periodos: [alt] }],
    ['PUT', `/api/disponibilidade/profissionais/${P.c}/semanal`, { periodos: [snake] }],
    ['PUT', '/api/disponibilidade/unidade/semanal', { periodos: [alt] }],
    ['POST', '/api/disponibilidade/lote', { profissionalIds: [P.c], operacao: { tipo: 'semanal', periodos: [alt] } }],
    ['POST', '/api/disponibilidade/modelos', { nome: 'Alternada', periodos: [alt] }]
  ]) {
    const r = await request(m, p, { body });
    assert.deepStrictEqual([r.status, code(r)], [400, 'SEMANAS_ALTERNADAS_DESABILITADAS'], `${m} ${p}: ${JSON.stringify(r.data)}`);
    assert.ok(/semanas alternadas ainda não estão habilitadas/.test(r.data.error.message));
  }
  assert.strictEqual(JSON.stringify(db.disponibilidade_semanal), antes, 'nenhuma escala gravada');
  const invalido = await request('PUT', `/api/disponibilidade/profissionais/${P.c}/semanal`, { body: { periodos: [{ ...alt, aCadaSemanas: 0 }] } });
  assert.strictEqual(invalido.status, 422, 'valor fora de 1 continua 422');
});

test('D30 exceção que cobre dia anterior a hoje (fuso da operação): DELETE e encurtar recusados (409); hoje e futuro seguem', async () => {
  // Relógio fixo. Primeiro 13/03/2030 02:30 UTC = 12/03 23:30 em São Paulo: em UTC já é dia 13, no
  // fuso da operação ainda é dia 12. Prova que "hoje" segue APP_TIMEZONE, não UTC.
  const HOJE = '2030-03-13';
  clock.definirRelogio(() => new Date('2030-03-13T02:30:00Z')); // 12/03 23:30 em SP: "hoje" ainda é 12/03
  try {
    const cria = async body => {
      // Fixture histórica: a API agora recusa criar no passado (R01). Preserve a
      // prova de DELETE/encurtar sobre registros já existentes, sem contornar a API.
      if (body.dataInicio < new Intl.DateTimeFormat('en-CA', { timeZone: env.APP_TIMEZONE }).format(clock.agora())) {
        const id = require('crypto').randomUUID();
        const periodo = body.periodos?.[0] || {};
        db.disponibilidade_excecoes.push({ id, empresa_id: E, profissional_id: body.profissionalId || null,
          tipo: body.tipo, data_inicio: body.dataInicio, data_fim: body.dataFim, ...periodo, motivo: body.motivo });
        return id;
      }
      const r = await excecao(body); assert.strictEqual(r.status, 201, JSON.stringify(r.data)); return r.data.data.ids[0];
    };
    const ontemSP = await cria({ profissionalId: P.a, tipo: 'ausencia', dataInicio: '2030-03-11', dataFim: '2030-03-11', motivo: 'Onda2' });
    const doDia12 = await cria({ profissionalId: P.a, tipo: 'ausencia', dataInicio: '2030-03-12', dataFim: '2030-03-12', motivo: 'Onda2' });
    // Em UTC já é dia 13; no fuso da operação, o dia 12 ainda é hoje: remover é permitido.
    assert.strictEqual((await request('DELETE', `/api/disponibilidade/excecoes/${doDia12}`, { body: {} })).status, 200, 'hoje no fuso de SP (UTC já virou)');
    assert.strictEqual(code(await request('DELETE', `/api/disponibilidade/excecoes/${ontemSP}`, { body: {} })), 'EXCECAO_PASSADA');

    clock.definirRelogio(() => new Date('2030-03-13T15:00:00Z')); // 13/03 12:00 em SP
    const passada = await cria({ profissionalId: P.b, tipo: 'ausencia', dataInicio: '2030-03-10', dataFim: '2030-03-12', motivo: 'Onda2' });
    const emCurso = await cria({ profissionalId: P.b, tipo: 'ausencia', dataInicio: '2030-03-11', dataFim: '2030-03-20', motivo: 'Onda2' });
    const blocCurso = await cria({ profissionalId: P.c, tipo: 'bloqueio', dataInicio: '2030-03-12', dataFim: '2030-03-15', periodos: [{ inicio: '10:00', fim: '12:00' }] });
    const deHoje = await cria({ profissionalId: P.c, tipo: 'bloqueio', dataInicio: HOJE, dataFim: HOJE, periodos: [{ inicio: '14:00', fim: '15:00' }] });
    const futura = await cria({ profissionalId: P.c, tipo: 'bloqueio', dataInicio: '2030-03-18', dataFim: '2030-03-19', periodos: [{ inicio: '14:00', fim: '16:00' }] });
    const unidadeCurso = await cria({ tipo: 'fechamento', dataInicio: '2030-03-12', dataFim: '2030-03-14', motivo: 'Onda2' });
    const existe = id => db.disponibilidade_excecoes.some(e => e.id === id);
    const del = id => request('DELETE', `/api/disponibilidade/excecoes/${id}`, { body: {} });
    const enc = (id, body) => request('POST', `/api/disponibilidade/excecoes/${id}/encurtar`, { body });

    for (const id of [passada, emCurso, blocCurso, unidadeCurso]) {
      const r = await del(id);
      assert.deepStrictEqual([r.status, code(r)], [409, 'EXCECAO_PASSADA'], JSON.stringify(r.data));
      assert.ok(existe(id), 'continua gravada');
    }
    assert.deepStrictEqual([(await enc(passada, { dataFim: '2030-03-11' })).status, code(await enc(passada, { dataFim: '2030-03-11' }))], [409, 'EXCECAO_PASSADA'], 'toda no passado');
    for (const [id, body, msg] of [
      [emCurso, { dataInicio: HOJE }, 'apaga dias passados pelo início'],
      [emCurso, { dataFim: '2030-03-11' }, 'apaga o dia 12 (ontem)'],
      [blocCurso, { inicio: '11:00' }, 'muda o horário dos dias passados']
    ]) assert.strictEqual(code(await enc(id, body)), 'EXCECAO_PASSADA', msg);
    const ok1 = await enc(emCurso, { dataFim: HOJE });
    assert.strictEqual(ok1.status, 200, `encerra hoje sem tocar no passado: ${JSON.stringify(ok1.data)}`);
    const ok2 = await enc(blocCurso, { dataFim: '2030-03-12' });
    assert.strictEqual(ok2.status, 200, `encerra ontem, preservando o passado: ${JSON.stringify(ok2.data)}`);
    assert.strictEqual((await enc(futura, { dataInicio: '2030-03-19', inicio: '15:00' })).status, 200, 'futuro: encurtar livre');
    assert.strictEqual((await del(deHoje)).status, 200, 'de hoje: remove');
    assert.strictEqual((await del(futura)).status, 200, 'futura: remove');
    assert.ok(!existe(deHoje) && !existe(futura));
  } finally { clock.definirRelogio(); }
});

test('D31 isolamento por empresa: exceção passada de outra empresa é 404 (não 409) no DELETE e no encurtar; nada muda', async () => {
  const OUTRA = 'e0000000-0000-4000-8000-0000000000d9';
  const id = '95000000-0000-4000-8000-0000000000d9';
  db.disponibilidade_excecoes.push({ id, empresa_id: OUTRA, unidade_id: null, profissional_id: P.a, tipo: 'ausencia', data_inicio: '2020-01-01', data_fim: '2020-01-02', inicio: null, fim: null, motivo: 'Outra' });
  const foto = JSON.stringify(db.disponibilidade_excecoes.find(e => e.id === id));
  for (const r of [await request('DELETE', `/api/disponibilidade/excecoes/${id}`, { body: {} }), await request('POST', `/api/disponibilidade/excecoes/${id}/encurtar`, { body: { dataFim: '2020-01-01' } })]) {
    assert.deepStrictEqual([r.status, code(r)], [404, 'NOT_FOUND'], 'não revela a exceção alheia');
  }
  assert.strictEqual(JSON.stringify(db.disponibilidade_excecoes.find(e => e.id === id)), foto);
});

test('D32 recepção autenticada segue tolerante: falha ao ler a versão da escala não impede agendar (só o link público falha fechado)', async () => {
  const livre = (await slots(P.b, D)).slots.map(s => s.horario).find(h => h >= '15:00');
  assert.ok(livre, 'há horário livre do Bruno no domingo D');
  const proto = SupabaseRepository.prototype; const original = proto.versaoDisponibilidade;
  proto.versaoDisponibilidade = async () => { throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); };
  let r;
  try { r = await agendar(P.b, D, livre); } finally { proto.versaoDisponibilidade = original; }
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
});

// ---------- Onda 1: dia especial, prévia de impacto e status de login ----------
test('D33 prévia do dia especial: segunda sem ninguém → equipe vazia; folga/férias preservada; escala de sábado; escopo e empresa', async () => {
  clock.definirRelogio(() => new Date('2030-03-13T15:00:00Z')); // quarta 13/03/2030, 12:00 em SP
  try {
    const SEG2 = '2030-03-18';
    const semana = (ini, fim, sab) => [2, 3, 4, 5].map(d => ({ diaSemana: d, inicio: ini, fim })).concat(sab ? [{ diaSemana: 6, ...sab }] : []);
    assert.strictEqual((await request('PUT', '/api/disponibilidade/unidade/semanal', { body: { periodos: semana('09:00', '19:00', { inicio: '08:00', fim: '18:00' }) } })).status, 200);
    const sabados = { [P.a]: { inicio: '08:00', fim: '14:00' }, [P.b]: { inicio: '09:00', fim: '13:00' } };
    for (const [id, sab] of db.profissionais.filter(x => x.empresa_id === E && x.ativo !== false).map(x => [x.id, sabados[x.id] || null])) {
      const r = await request('PUT', `/api/disponibilidade/profissionais/${id}/semanal`, { body: { periodos: semana('09:00', '18:00', sab) } });
      assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    }
    assert.strictEqual((await excecao({ profissionalId: P.b, tipo: 'ausencia', dataInicio: '2030-03-16', dataFim: '2030-03-22', motivo: 'Férias' })).status, 201);
    db.profissionais.push({ id: 'a0000000-0000-4000-8000-0000000000e9', empresa_id: 'e0000000-0000-4000-8000-0000000000e9', nome: 'De outra empresa', ativo: true, horario: {} });

    const r = await request('GET', `/api/disponibilidade/previa?data=${SEG2}&periodos=09:00-18:00`);
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    const v = r.data.data;
    assert.deepStrictEqual([v.diaSemana, v.equipeVazia, v.atendem, v.unidade.estado], [1, true, 0, 'especial'], JSON.stringify(v));
    const de = id => v.profissionais.find(x => x.profissionalId === id);
    assert.deepStrictEqual([de(P.b).ausente, de(P.b).motivoAusencia], [true, 'Férias'], 'férias preservada aparece');
    assert.deepStrictEqual(de(P.a).sabado, [{ inicio: '08:00', fim: '14:00' }], 'escala de sábado da Ana');
    assert.deepStrictEqual(de(P.c).sabado, [], 'Carla sem sábado');
    assert.ok(!v.profissionais.some(x => x.nome === 'De outra empresa'), 'só a empresa do login');
    assert.strictEqual(de(P.a).codigo, 'FOLGA');
    const fechada = await request('GET', `/api/disponibilidade/previa?data=${SEG2}`);
    assert.strictEqual(fechada.data.data.unidade.estado, 'sem_horario', 'sem abrir: segunda sem horário');
    const terca = await request('GET', '/api/disponibilidade/previa?data=2030-03-19');
    assert.strictEqual(terca.data.data.equipeVazia, false, 'terça: a equipe trabalha');
    const proprio = await request('GET', `/api/disponibilidade/previa?data=${SEG2}`, { token: 'h.edu.s' });
    assert.deepStrictEqual(proprio.data.data.profissionais.map(x => x.profissionalId), [P.edu], 'profissional vê só a sua linha');
    for (const q of ['data=2030-02-30', `data=${SEG2}&periodos=18:00-09:00`, `data=${SEG2}&periodos=x`]) {
      assert.strictEqual((await request('GET', `/api/disponibilidade/previa?${q}`)).status, 422, q);
    }
  } finally { clock.definirRelogio(); }
});

test('D34 dia especial: grava unidade + equipe numa vez; recusa sobrescrever férias; permissões; passado; aviso NINGUEM_ATENDE nas exceções', async () => {
  clock.definirRelogio(() => new Date('2030-03-13T15:00:00Z'));
  try {
    const SEG2 = '2030-03-18';
    const contar = () => db.disponibilidade_excecoes.filter(e => e.data_inicio === SEG2 && e.tipo === 'horario').length;
    const dia = body => request('POST', '/api/disponibilidade/dia-especial', { body });
    const antes = contar();
    const comFerias = await dia({ data: SEG2, periodos: [{ inicio: '09:00', fim: '18:00' }], equipe: [{ profissionalId: P.b, periodos: [{ inicio: '09:00', fim: '13:00' }] }] });
    assert.deepStrictEqual([comFerias.status, code(comFerias)], [409, 'PROFISSIONAL_AUSENTE'], JSON.stringify(comFerias.data));
    assert.deepStrictEqual(comFerias.data.error.details.profissionais.map(x => x.nome), ['Bruno']);
    assert.strictEqual(contar(), antes, 'nada gravado');
    assert.strictEqual((await request('POST', '/api/disponibilidade/dia-especial', { token: 'h.recep.s', body: { data: SEG2, periodos: [{ inicio: '09:00', fim: '18:00' }] } })).status, 403, 'recepção não abre a unidade');
    assert.strictEqual((await dia({ data: '2030-03-12', periodos: [{ inicio: '09:00', fim: '18:00' }] })).status, 422, 'ontem: recusado');
    const forasteiro = await dia({ data: SEG2, periodos: [{ inicio: '09:00', fim: '18:00' }], equipe: [{ profissionalId: 'a0000000-0000-4000-8000-0000000000e9', periodos: [{ inicio: '09:00', fim: '12:00' }] }] });
    assert.strictEqual(forasteiro.status, 404, 'profissional de outra empresa');

    const ok = await dia({ data: SEG2, periodos: [{ inicio: '09:00', fim: '18:00' }], motivo: 'Véspera', equipe: [{ profissionalId: P.a, periodos: [{ inicio: '08:00', fim: '14:00' }] }] });
    assert.strictEqual(ok.status, 201, JSON.stringify(ok.data));
    assert.deepStrictEqual([ok.data.data.excecoes, ok.data.data.impacto.equipeVazia, ok.data.data.impacto.atendem], [2, false, 1]);
    assert.strictEqual(contar(), antes + 2);
    assert.ok(db.disponibilidade_excecoes.some(e => e.profissional_id === P.b && e.tipo === 'ausencia' && e.data_inicio <= SEG2 && SEG2 <= e.data_fim), 'férias intacta');
    const depois = (await request('GET', `/api/disponibilidade/previa?data=${SEG2}`)).data.data;
    assert.deepStrictEqual(depois.profissionais.find(x => x.profissionalId === P.a).periodos, [{ inicio: '09:00', fim: '14:00' }], 'Ana atende dentro do horário da unidade');

    const vazia = await excecao({ tipo: 'horario', dataInicio: '2030-03-25', dataFim: '2030-03-25', periodos: [{ inicio: '09:00', fim: '18:00' }] });
    assert.strictEqual(vazia.status, 201);
    assert.deepStrictEqual(vazia.data.data.avisos, [{ codigo: 'NINGUEM_ATENDE', datas: ['2030-03-25'], mensagem: 'Em 1 data(s) a unidade abre e nenhum profissional trabalha.' }]);
    const comGente = await excecao({ tipo: 'horario', dataInicio: '2030-03-19', dataFim: '2030-03-19', periodos: [{ inicio: '09:00', fim: '20:00' }] });
    assert.strictEqual(comGente.data.data.avisos, undefined, 'terça com equipe: sem aviso');
  } finally { clock.definirRelogio(); }
});

test('D35 status de login: temLogin só para profissional com acesso ativo ao app', async () => {
  const r = await request('GET', '/api/disponibilidade');
  const t = Object.fromEntries(r.data.data.profissionais.map(p => [p.id, p.temLogin]));
  assert.deepStrictEqual([t[P.edu], t[P.a], t[P.b], t[P.c]], [true, false, false, false], JSON.stringify(t));
});

test('F11 dia especial grava desligados como ausência no mesmo lote, respeita autoria e tenant', async () => {
  const data = '2035-04-01';
  const antes = db.disponibilidade_excecoes.length;
  const aplicar = SupabaseRepository.prototype.aplicarLoteDisponibilidade;
  let chamadas = 0; let payload;
  SupabaseRepository.prototype.aplicarLoteDisponibilidade = function (p) { chamadas++; payload = p; return aplicar.call(this, p); };
  try {
    const body = { data, periodos: [{ inicio: '08:00', fim: '20:00' }], equipe: [
      { profissionalId: P.a, ativo: false }, { profissionalId: P.b, desligar: true },
      { profissionalId: P.c, periodos: [{ inicio: '09:00', fim: '12:00' }, { inicio: '14:00', fim: '18:00' }] }
    ] };
    const r = await request('POST', '/api/disponibilidade/dia-especial', { body });
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    assert.strictEqual(chamadas, 1, 'unidade + equipe na mesma transação/lote');
    assert.deepStrictEqual(payload.excecoes.filter(x => x.tipo === 'ausencia').map(x => x.profissionalId), [P.a, P.b]);
    assert.strictEqual(payload.excecoes.filter(x => x.profissionalId === P.c).length, 2);
    assert.strictEqual(db.disponibilidade_excecoes.length - antes, 5);
    assert.ok(!payload.excecoes.some(x => [P.a, P.b].includes(x.profissionalId) && x.tipo === 'horario'), 'controle negativo: desligar não grava horário');
    const snapshot = JSON.stringify(db.disponibilidade_excecoes);
    const foreignId = require('crypto').randomUUID();
    db.profissionais.push({ id: foreignId, empresa_id: require('crypto').randomUUID(), nome: 'Outro tenant', ativo: true });
    const fora = await request('POST', '/api/disponibilidade/dia-especial', { body: { ...body, equipe: [{ profissionalId: foreignId, ativo: false }] } });
    assert.strictEqual(fora.status, 404, 'id de outra empresa ou inexistente não entra no lote');
    const recep = await request('POST', '/api/disponibilidade/dia-especial', { token: 'h.recep.s', body });
    assert.strictEqual(recep.status, 403);
    assert.strictEqual(JSON.stringify(db.disponibilidade_excecoes), snapshot);
  } finally { SupabaseRepository.prototype.aplicarLoteDisponibilidade = aplicar; }

  for (const tipo of ['ausencia', 'bloqueio']) {
    const dia = tipo === 'ausencia' ? '2035-04-02' : '2035-04-03';
    const propria = await excecao({ profissionalId: P.edu, tipo, dataInicio: dia, ...(tipo === 'bloqueio' ? { periodos: [{ inicio: '10:00', fim: '12:00' }] } : {}) }, 'h.edu.s');
    assert.strictEqual(propria.status, 201, JSON.stringify(propria.data));
    const snapshot = JSON.stringify(db.disponibilidade_excecoes);
    for (const equipe of [[{ profissionalId: P.edu, ativo: false }], [{ profissionalId: P.edu, periodos: [{ inicio: '09:00', fim: '18:00' }] }]]) {
      const r = await request('POST', '/api/disponibilidade/dia-especial', { body: { data: dia, periodos: [{ inicio: '08:00', fim: '20:00' }], equipe } });
      assert.deepStrictEqual([r.status, code(r)], [403, 'BLOQUEIO_DO_PROFISSIONAL'], 'autoria antes de ausência409, inclusive horário ativo');
    }
    assert.strictEqual(JSON.stringify(db.disponibilidade_excecoes), snapshot);
    const previa = await request('GET', `/api/disponibilidade/previa?data=${dia}`);
    assert.strictEqual(previa.data.data.profissionais.find(p => p.profissionalId === P.edu).marcadoPeloProfissional, true);
  }
});

test('R01 exceções e lotes rejeitam passado com400 pelo APP_TIMEZONE, inclusive modelos/datas avulsas', async () => {
  clock.definirRelogio(() => new Date('2030-03-13T02:30:00Z')); // hoje SP=12, UTC=13
  const snapshot = JSON.stringify(db.disponibilidade_excecoes);
  try {
    const modelo = await request('POST', '/api/disponibilidade/modelos', { body: { nome: 'Modelo R01', periodos: [{ diaSemana: 1, inicio: '09:00', fim: '18:00' }] } });
    assert.strictEqual(modelo.status, 201, JSON.stringify(modelo.data));
    const modeloId = modelo.data.data.id;
    for (const [path, body] of [
      ['/api/disponibilidade/excecoes', { profissionalId: P.c, tipo: 'ausencia', dataInicio: '2030-03-11' }],
      ['/api/disponibilidade/lote', { profissionalIds: [P.c], operacao: { tipo: 'ausencia', dataInicio: '2030-03-11' } }],
      ['/api/disponibilidade/lote', { profissionalIds: [P.c], operacao: { tipo: 'ausencia', datas: ['2030-03-14', '2030-03-11'] }, simular: true }],
      ['/api/disponibilidade/lote', { profissionalIds: [P.c], operacao: { modeloId, modo: 'periodo', dataInicio: '2030-03-11', dataFim: '2030-03-14' }, simular: true }]
    ]) {
      const r = await request('POST', path, { body });
      assert.deepStrictEqual([r.status, code(r)], [400, 'DATA_PASSADA'], JSON.stringify(r.data));
    }
    assert.strictEqual(JSON.stringify(db.disponibilidade_excecoes), snapshot);
    const hojeSP = await excecao({ profissionalId: P.c, tipo: 'ausencia', dataInicio: '2030-03-12' });
    assert.strictEqual(hojeSP.status, 201, 'controle negativo: hoje local permitido embora UTC já seja13');
  } finally { clock.definirRelogio(); }
});

// D-130 (migration 043): PUT /disponibilidade/dias troca o dia inteiro numa chamada só ao banco.
// Valores esperados contados à mão: ver cada passo.
test('D43 dia inteiro: troca atômica, volta ao padrão, nada-mudou sem evento, fatia férias, bloqueio intocado, D-046, conflito, permissões e passado', async () => {
  const put = (body, token = 'h.admin.s') => request('PUT', '/api/disponibilidade/dias', { token, body });
  const SEG3 = '2035-05-07'; // segunda
  const daUnidade = d => db.disponibilidade_excecoes.filter(e => !e.profissional_id && e.data_inicio <= d && e.data_fim >= d);
  const doProf = (p, d) => db.disponibilidade_excecoes.filter(e => e.profissional_id === p && e.data_inicio <= d && e.data_fim >= d);
  const eventos = () => db.disponibilidade_eventos.filter(e => e.empresa_id === E).length;
  const substituir = SupabaseRepository.prototype.substituirDiasDisponibilidade;
  let chamadas = 0;
  SupabaseRepository.prototype.substituirDiasDisponibilidade = function (x) { chamadas++; return substituir.call(this, x); };
  try {
    // 1) Unidade com 2 períodos + Ana com 1: 3 linhas, 1 chamada, 1 evento de criação.
    let ev = eventos();
    let r = await put({ datas: [SEG3], motivo: 'Mutirão', alvos: [
      { profissionalId: null, tipo: 'horario', periodos: [{ inicio: '08:00', fim: '12:00' }, { inicio: '13:00', fim: '20:00' }] },
      { profissionalId: P.a, tipo: 'horario', periodos: [{ inicio: '08:00', fim: '12:00' }] }] });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.deepStrictEqual([chamadas, r.data.data.mudou, r.data.data.gravadas, daUnidade(SEG3).length, doProf(P.a, SEG3).length, eventos() - ev], [1, true, 3, 2, 1, 1]);
    // 2) Fecha o dia: os 2 horários da unidade saem e entra 1 fechamento (remover + criar = 2 eventos); Ana não muda.
    ev = eventos();
    r = await put({ datas: [SEG3], motivo: 'Feriado', alvos: [{ profissionalId: null, tipo: 'fechamento' }] });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.deepStrictEqual([r.data.data.removidas, daUnidade(SEG3).map(e => e.tipo), doProf(P.a, SEG3).length, eventos() - ev], [2, ['fechamento'], 1, 2]);
    // 3) Volta ao padrão; repetir não grava evento e devolve a mesma versão.
    r = await put({ datas: [SEG3], alvos: [{ profissionalId: null, tipo: 'padrao' }] });
    assert.deepStrictEqual([r.status, daUnidade(SEG3).length], [200, 0]);
    ev = eventos(); const versao = r.data.data.versao;
    r = await put({ datas: [SEG3], alvos: [{ profissionalId: null, tipo: 'padrao' }] });
    assert.deepStrictEqual([r.status, r.data.data.mudou, r.data.data.versao, eventos() - ev], [200, false, versao, 0], 'controle: nada mudou, nada grava');
    // 4) Férias do Bruno de 10 a 15/05 e um bloqueio no dia 12: trocar 12 e 13 por horário fatia em 10–11 e 14–15.
    assert.strictEqual((await excecao({ profissionalId: P.b, tipo: 'ausencia', dataInicio: '2035-05-10', dataFim: '2035-05-15', motivo: 'Férias' })).status, 201);
    assert.strictEqual((await excecao({ profissionalId: P.b, tipo: 'bloqueio', dataInicio: '2035-05-12', periodos: [{ inicio: '08:00', fim: '09:00' }] })).status, 201);
    r = await put({ datas: ['2035-05-13', '2035-05-12'], alvos: [{ profissionalId: P.b, tipo: 'horario', periodos: [{ inicio: '09:00', fim: '12:00' }] }] });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    const ferias = db.disponibilidade_excecoes.filter(e => e.profissional_id === P.b && e.tipo === 'ausencia' && e.motivo === 'Férias' && e.data_inicio >= '2035-05-01').map(e => `${e.data_inicio}..${e.data_fim}`).sort();
    assert.deepStrictEqual(ferias, ['2035-05-10..2035-05-11', '2035-05-14..2035-05-15']);
    assert.deepStrictEqual(doProf(P.b, '2035-05-12').map(e => e.tipo).sort(), ['bloqueio', 'horario'], 'bloqueio nunca é tocado');
    // 5) D-046: folga que o Eduardo marcou só ele muda; nada é gravado.
    assert.strictEqual((await excecao({ profissionalId: P.edu, tipo: 'ausencia', dataInicio: '2035-05-20' }, 'h.edu.s')).status, 201);
    let snap = JSON.stringify(db.disponibilidade_excecoes);
    r = await put({ datas: ['2035-05-20'], alvos: [{ profissionalId: P.edu, tipo: 'padrao' }] });
    assert.deepStrictEqual([r.status, code(r)], [403, 'BLOQUEIO_DO_PROFISSIONAL']);
    assert.strictEqual(JSON.stringify(db.disponibilidade_excecoes), snap);
    // 6) Conflito: agendamento da Carla numa terça; fechar a unidade pede decisão; com "manter" grava.
    const TER = '2035-05-08';
    db.agendamentos.push({ id: require('crypto').randomUUID(), empresa_id: E, profissional_id: P.c, servico_id: S60, cliente_id: null, data: TER, horario: '10:00', duracao_min: 60, status: 'agendado' });
    r = await put({ datas: [TER], alvos: [{ profissionalId: null, tipo: 'fechamento' }] });
    assert.deepStrictEqual([r.status, code(r), r.data.error.details.afetados.length], [409, 'CONFLITOS_PENDENTES', 1]);
    assert.strictEqual(daUnidade(TER).length, 0, 'sem decisão nada é gravado');
    const decisoes = r.data.error.details.afetados.map(a => ({ agendamentoId: a.agendamentoId, decisao: 'manter' }));
    r = await put({ datas: [TER], alvos: [{ profissionalId: null, tipo: 'fechamento' }], decisoes });
    assert.deepStrictEqual([r.status, daUnidade(TER).map(e => e.tipo)], [200, ['fechamento']]);
    // 7) Recusas antes do banco: passado, tipo do alvo, repetidos, outra empresa, sem login, recepção.
    snap = JSON.stringify(db.disponibilidade_excecoes); chamadas = 0;
    for (const [body, st, c, token] of [
      [{ datas: [add(hoje, -1)], alvos: [{ profissionalId: null, tipo: 'padrao' }] }, 400, 'DATA_PASSADA'],
      [{ datas: [SEG3], alvos: [{ profissionalId: null, tipo: 'ausencia' }] }, 422, 'INVALID_FIELD'],
      [{ datas: [SEG3], alvos: [{ profissionalId: P.a, tipo: 'fechamento' }] }, 422, 'INVALID_FIELD'],
      [{ datas: [SEG3], alvos: [{ profissionalId: P.a, tipo: 'bloqueio', periodos: [{ inicio: '09:00', fim: '10:00' }] }] }, 422, 'INVALID_FIELD'],
      [{ datas: [SEG3], alvos: [{ profissionalId: null, tipo: 'horario', periodos: [{ inicio: '09:00', fim: '12:00' }, { inicio: '11:00', fim: '13:00' }] }] }, 422, 'INVALID_FIELD'],
      [{ datas: [SEG3, SEG3], alvos: [{ profissionalId: null, tipo: 'padrao' }] }, 422, 'INVALID_FIELD'],
      [{ datas: [SEG3], alvos: [{ profissionalId: null, tipo: 'padrao' }, { profissionalId: null, tipo: 'fechamento' }] }, 422, 'INVALID_FIELD'],
      [{ datas: Array.from({ length: 93 }, (_, i) => add('2035-06-01', i)), alvos: [{ profissionalId: null, tipo: 'padrao' }] }, 422, 'INVALID_FIELD'],
      [{ datas: [SEG3], alvos: [{ profissionalId: require('crypto').randomUUID(), tipo: 'padrao' }] }, 404, 'PROFESSIONAL_NOT_FOUND'],
      [{ datas: [SEG3], alvos: [{ profissionalId: null, tipo: 'padrao' }] }, 401, undefined, null],
      [{ datas: [SEG3], alvos: [{ profissionalId: null, tipo: 'fechamento' }] }, 403, undefined, 'h.recep.s']
    ]) {
      const x = await put(body, token === undefined ? 'h.admin.s' : token);
      assert.strictEqual(x.status, st, `${JSON.stringify(body).slice(0, 80)} → ${JSON.stringify(x.data)}`);
      if (c) assert.strictEqual(code(x), c);
    }
    assert.deepStrictEqual([chamadas, JSON.stringify(db.disponibilidade_excecoes) === snap], [0, true], 'nenhuma recusa chega ao banco');
    // 8) Recepção usa a folha só para folga (escala:bloquear): dá e tira folga; horário e unidade são recusados.
    const QUA = '2035-05-09';
    r = await put({ datas: [QUA], alvos: [{ profissionalId: P.a, tipo: 'ausencia' }] }, 'h.recep.s');
    assert.deepStrictEqual([r.status, doProf(P.a, QUA).map(e => e.tipo)], [200, ['ausencia']], JSON.stringify(r.data));
    r = await put({ datas: [QUA], alvos: [{ profissionalId: P.a, tipo: 'padrao' }] }, 'h.recep.s');
    assert.deepStrictEqual([r.status, doProf(P.a, QUA).length], [200, 0], 'recepção tira a folga que deu');
    snap = JSON.stringify(db.disponibilidade_excecoes);
    r = await put({ datas: [QUA], alvos: [{ profissionalId: P.a, tipo: 'horario', periodos: [{ inicio: '09:00', fim: '12:00' }] }] }, 'h.recep.s');
    assert.strictEqual(r.status, 403, 'recepção não define horário de profissional');
    assert.strictEqual((await put({ datas: [SEG3], alvos: [{ profissionalId: P.a, tipo: 'padrao' }] }, 'h.recep.s')).status, 403, 'nem tira o horário especial que a gestão deu (Ana em SEG3)');
    assert.strictEqual(JSON.stringify(db.disponibilidade_excecoes), snap);
    // 9) A trilha encadeada (023) continua íntegra depois de tudo.
    assert.strictEqual((await new SupabaseRepository(E).conferirCadeiaDisponibilidade()).ok, true);
  } finally { SupabaseRepository.prototype.substituirDiasDisponibilidade = substituir; }
});

// ---------- leituras com período: a agenda histórica não é lida para conferir uma mudança ----------
async function espiarLeituras(fn) {
  const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');
  const original = SupabaseRepository.prototype.list;
  const leituras = [];
  SupabaseRepository.prototype.list = async function (tabela, filtros, opcoes = {}) {
    const linhas = await original.call(this, tabela, filtros, opcoes);
    leituras.push({ tabela, opcoes, linhas });
    return linhas;
  };
  try { await fn(leituras); } finally { SupabaseRepository.prototype.list = original; }
}
const semIntegral = leituras => {
  const agenda = leituras.filter(l => l.tabela === 'agendamentos');
  assert.ok(agenda.length, 'a rota leu a agenda');
  for (const l of agenda) assert.ok(l.opcoes.inicio && l.opcoes.campos && l.opcoes.ordem === 'id', `leitura integral de agendamentos: ${JSON.stringify(l.opcoes)}`);
  return agenda;
};

test('D44 afetados: agenda lida só no período, clientes só por id (lotes de 100); lista e ordem preservadas', async () => {
  clock.definirRelogio(() => new Date('2036-03-12T15:00:00Z')); // quarta 12/03/2036, 12:00 em SP
  const antes = { ag: db.agendamentos, cli: db.clientes, exc: JSON.stringify(db.disponibilidade_excecoes) };
  try {
    const id = (pref, n) => `${pref}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const ag = (n, data, horario, extra = {}) => ({ id: id('e', n), empresa_id: E, profissional_id: P.a, servico_id: S60, cliente_id: id('9', n), data, horario, duracao_min: 60, status: 'agendado', ...extra });
    const [ONTEM, HOJE, Q13, S14] = ['2036-03-11', '2036-03-12', '2036-03-13', '2036-03-14'];
    db.agendamentos = [
      ag(7, S14, '09:00:00'), ag(5, Q13, '10:00:00'), ag(4, Q13, '10:00:00'), ag(3, Q13, '09:00:00', { cliente_id: null }), ag(2, HOJE, '16:00:00'),
      ag(1, ONTEM, '10:00:00'), ag(6, Q13, '11:00:00', { status: 'cancelado' }), ag(8, '2036-03-18', '10:00:00'), ag(9, Q13, '10:00:00', { profissional_id: P.c }),
      ag(10, Q13, '10:00:00', { empresa_id: 'ffffffff-0000-4000-8000-000000000001' })
    ];
    db.clientes = Array.from({ length: 10 }, (_, i) => ({ id: id('9', i + 1), empresa_id: E, nome: `Cliente ${i + 1}`, telefone: '000' }));
    const ausencia = (dataInicio, dataFim) => excecao({ profissionalId: P.a, tipo: 'ausencia', dataInicio, dataFim });

    // `de` = hoje, `ate` = sexta: o de ontem, o cancelado, o de terça, o da Carla e o de outra empresa ficam fora.
    await espiarLeituras(async leituras => {
      const r = await ausencia(HOJE, S14);
      assert.deepStrictEqual([r.status, code(r)], [409, 'CONFLITOS_PENDENTES'], JSON.stringify(r.data));
      assert.deepStrictEqual(r.data.error.details.afetados, [
        [2, HOJE, '16:00', 'Cliente 2'], [3, Q13, '09:00', null], [4, Q13, '10:00', 'Cliente 4'], [5, Q13, '10:00', 'Cliente 5'], [7, S14, '09:00', 'Cliente 7']
      ].map(([n, data, horario, cliente]) => ({ agendamentoId: id('e', n), data, horario, profissional: 'Ana', cliente, status: 'agendado' })));
      const [agenda] = semIntegral(leituras);
      assert.deepStrictEqual([agenda.opcoes.inicio, agenda.opcoes.fim], [HOJE, S14]);
      assert.ok(!agenda.linhas.some(a => a.data === ONTEM), 'passado nem é lido');
      const clientes = leituras.filter(l => l.tabela === 'clientes');
      assert.deepStrictEqual(clientes.map(l => [l.opcoes.ids, l.opcoes.campos]), [[[2, 4, 5, 7].map(n => id('9', n)), 'id,nome']], 'só os clientes afetados');
    });

    // Sem `de`/`ate` (escala semanal): começa hoje, sem fim, e o passado continua fora.
    await espiarLeituras(async leituras => {
      const r = await request('PUT', `/api/disponibilidade/profissionais/${P.a}/semanal`, { body: { periodos: [] } });
      assert.deepStrictEqual([r.status, code(r)], [409, 'CONFLITOS_PENDENTES'], JSON.stringify(r.data));
      assert.deepStrictEqual(r.data.error.details.afetados.map(a => a.agendamentoId), [2, 3, 4, 5, 7, 8].map(n => id('e', n)));
      const [agenda] = semIntegral(leituras);
      assert.deepStrictEqual([agenda.opcoes.inicio, agenda.opcoes.fim], [HOJE, undefined]);
    });

    // 201 afetados: três lotes de clientes, nenhum acima de 100, todos os nomes preenchidos.
    db.agendamentos = Array.from({ length: 201 }, (_, i) => ag(1000 + i, Q13, '10:00:00'));
    db.clientes = db.agendamentos.map(a => ({ id: a.cliente_id, empresa_id: E, nome: `N ${a.id}` }));
    await espiarLeituras(async leituras => {
      const r = await ausencia(Q13, Q13);
      assert.ok(r.data.error.details.afetados.length === 201 && r.data.error.details.afetados.every(a => a.cliente === `N ${a.agendamentoId}`));
      assert.deepStrictEqual(leituras.filter(l => l.tabela === 'clientes').map(l => l.opcoes.ids.length).sort((a, b) => b - a), [100, 100, 1]);
    });
    assert.strictEqual(JSON.stringify(db.disponibilidade_excecoes), antes.exc, 'nada gravado sem decisão');

    // Nenhum afetado: grava, e clientes não é lido (nem na conferência depois da gravação).
    db.agendamentos = [ag(1, ONTEM, '10:00:00')];
    await espiarLeituras(async leituras => {
      const r = await ausencia(Q13, Q13);
      assert.strictEqual(r.status, 201, JSON.stringify(r.data));
      assert.strictEqual(semIntegral(leituras).length, 2, 'antes e depois da gravação');
      assert.strictEqual(leituras.filter(l => l.tabela === 'clientes').length, 0);
    });
  } finally {
    db.agendamentos = antes.ag; db.clientes = antes.cli; db.disponibilidade_excecoes = JSON.parse(antes.exc);
    clock.definirRelogio();
  }
});

test('D45 calendário do mês: agenda lida do dia 1 ao último dia real (fevereiro, bissexto, 30 e 31 dias)', async () => {
  const antes = db.agendamentos;
  try {
    // Ano 0000 não existe no Postgres: recusa aqui, sem virar 500 na leitura.
    assert.strictEqual((await request('GET', '/api/disponibilidade/mes?mes=0000-05')).status, 422);
    const ag = (data, status = 'agendado') => ({ id: require('crypto').randomUUID(), empresa_id: E, profissional_id: P.a, servico_id: S60, cliente_id: null, data, horario: '03:00:00', duracao_min: 60, status });
    for (const [mes, fim, vizinhos] of [
      ['2026-02', '2026-02-28', ['2026-01-31', '2026-03-01']], ['2028-02', '2028-02-29', ['2028-01-31', '2028-03-01']],
      ['2026-04', '2026-04-30', ['2026-03-31', '2026-05-01']], ['2026-12', '2026-12-31', ['2026-11-30', '2027-01-01']]
    ]) {
      db.agendamentos = [ag(`${mes}-01`), ag(fim), ag(fim, 'cancelado'), ...vizinhos.map(d => ag(d))];
      await espiarLeituras(async leituras => {
        const r = await request('GET', `/api/disponibilidade/mes?mes=${mes}`);
        assert.strictEqual(r.status, 200, JSON.stringify(r.data));
        const agenda = semIntegral(leituras);
        assert.deepStrictEqual(agenda.map(l => [l.opcoes.inicio, l.opcoes.fim]), [[`${mes}-01`, fim]]);
        const { dias } = r.data.data;
        assert.strictEqual(dias[dias.length - 1].data, fim);
        assert.deepStrictEqual(dias.filter(d => d.agendamentos).map(d => [d.data, d.agendamentos, d.conflitos]), [[`${mes}-01`, 1, 1], [fim, 1, 1]], 'primeiro e último dia contam; vizinhos e cancelado não');
      });
    }
  } finally { db.agendamentos = antes; }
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
  console.error = oe; console.warn = ow;
  server.close();
  console.log(`\nDisponibilidade Gate: ${passed}/${tests.length} testes verdes.`);
  if (failed) process.exit(1);
})();
