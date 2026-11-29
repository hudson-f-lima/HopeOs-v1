// Ritmo do dia Gate (D-094): motor puro com números calculados à mão + HTTP (RBAC, tenant do token,
// validação de `data`). Hoje = quinta-feira 2026-11-26, 12h em São Paulo (agoraMinuto 720); mês = 2026-11.
process.env.API_ACCESS_TOKEN = process.env.API_ACCESS_TOKEN || 'legacy-ritmo-token';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const assert = require('assert');
const http = require('http');
const { env } = require('../src/config/env');
const clock = require('../src/config/clock');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { computeRitmoDia } = require('../src/engines/insights/ritmoDia');
const { comandoIdDoAgendamento } = require('../src/services/CheckoutReplay');
const { createAppError } = require('../src/errors');
const { app } = require('../src/app');

const tests = [];
const test = (n, f) => tests.push({ n, f });
const clonar = x => JSON.parse(JSON.stringify(x));

const E = env.DEFAULT_EMPRESA_ID;
const EB = 'e0000000-0000-4000-8000-0000000000ee';
const UNIT = 'f0000000-0000-4000-8000-0000000000e1';
const P1 = 'a0000000-0000-4000-8000-0000000000e1'; // Ana: escala qui, sex, sáb (meta)
const P2 = 'a0000000-0000-4000-8000-0000000000e2'; // Bia: sem meta
const P3 = 'a0000000-0000-4000-8000-0000000000e3'; // Caio: sem horário próprio (meta)
const S1 = 'b0000000-0000-4000-8000-0000000000e1';
const S2 = 'b0000000-0000-4000-8000-0000000000e2';
const C = n => `d0000000-0000-4000-8000-00000000000${n}`;
const HOJE = '2026-11-26';
const AGORA = 720;

// Unidade: seg–sáb 09–18, domingo fechado. Ana trabalha qui, sex e sáb; Caio e Bia não têm horário próprio.
// Dias de trabalho de 26 a 30/11: Ana {26, 27, 28} = 3; Caio e Bia {26, 27, 28, 30} = 4 (domingo 29 fechado).
// Salão = união = {26, 27, 28, 30} = 4.
const aberto = { ativo: true, inicio: '09:00', fim: '18:00' };
const fechado = { ativo: false };
const EMPRESA = { id: E, nome: 'A', slot_padrao: 30, horario_por_dia: { dom: fechado, seg: aberto, ter: aberto, qua: aberto, qui: aberto, sex: aberto, sab: aberto } };
const PROFS = [
  { id: P1, empresa_id: E, nome: 'Ana', ativo: true, overrides: { [S1]: { valor_centavos: 7000 } },
    horario: { dom: fechado, seg: fechado, ter: fechado, qua: fechado, qui: aberto, sex: aberto, sab: aberto } },
  { id: P2, empresa_id: E, nome: 'Bia', ativo: true, overrides: {}, horario: {} },
  { id: P3, empresa_id: E, nome: 'Caio', ativo: true, overrides: {}, horario: {} }
];
// Serviços: S1 60,00 (Ana cobra 70,00), S2 50,00.
const SERVICOS = [
  { id: S1, empresa_id: E, nome: 'Corte', valor_centavos: 6000 },
  { id: S2, empresa_id: E, nome: 'Barba', valor_centavos: 5000 }
];
// Metas de novembro: Ana faturamento 150000 + produtos 30000 = 180000; Caio faturamento 80000. Salão: 260000.
// Bia tem só uma meta de atendimentos (não é de dinheiro) e uma de outubro: nenhuma vale.
const meta = (profissional_id, tipo, valor_alvo, mes = '2026-11') => ({ empresa_id: E, profissional_id, mes, tipo, valor_alvo });
const METAS = [
  meta(P1, 'faturamento', 150000), meta(P1, 'produtos', 30000), meta(P3, 'faturamento', 80000),
  meta(P2, 'atendimentos', 40), meta(P2, 'faturamento', 99999, '2026-10')
];
// Comandas (itens líquidos):
//   c1 03/11 Ana serviço 30000 (i1)          c2 10/11 produto da Ana 5000 (i2) + serviço do Caio 15000 (i3) = 20000
//   c3 20/11 Caio serviço 10000 (i4)         c4 26/11 (hoje) Ana serviço 8000 (i5), vinculada ao agendamento a6
//   c5 30/10 fora do mês (99999)             c6 26/11 ABERTA 5000 (não conta)
// Estornos: e1 em 25/11 de 4000 do i1 (Ana); e2 em 26/11 (hoje) de 1000 do i3 (Caio).
// Salão até ontem (1–25/11): 30000 + 20000 + 10000 − 4000 = 56000.   Feito hoje: 8000 − 1000 = 7000.
// Ana  até ontem: 30000 + 5000 − 4000 = 31000.  Feito hoje 8000.   Caio até ontem: 15000 + 10000 = 25000. Feito hoje −1000.
const cmd = (id, data, itens, extra = {}) => ({ id, empresa_id: E, data, status: 'fechado', cliente_id: C(1), itens_liquidos_centavos: itens, receita_empresa_centavos: itens, total_recebido_centavos: itens, taxa_total_centavos: 0, ...extra });
const COMANDOS = [
  cmd('c1', '2026-11-03', 30000), cmd('c2', '2026-11-10', 20000), cmd('c3', '2026-11-20', 10000),
  cmd('c4', HOJE, 8000, { snapshot: { request: { raw: { agendamentoId: 'a6' } } } }),
  cmd('c5', '2026-10-30', 99999), cmd('c6', HOJE, 5000, { status: 'aberta' })
];
const item = (id, comando_id, tipo, profissional_id, valor) => ({ id, empresa_id: E, comando_id, tipo, profissional_id, valor_liquido_centavos: valor });
const ITENS = [
  item('i1', 'c1', 'servico', P1, 30000), item('i2', 'c2', 'produto', P1, 5000), item('i3', 'c2', 'servico', P3, 15000),
  item('i4', 'c3', 'servico', P3, 10000), item('i5', 'c4', 'servico', P1, 8000), item('i6', 'c5', 'servico', P1, 99999)
];
const ESTORNOS = [
  { id: 'e1', empresa_id: E, comando_id: 'c1', data: '2026-11-25', itens_centavos: 4000, receita_empresa_centavos: 4000, reembolso_centavos: 4000 },
  { id: 'e2', empresa_id: E, comando_id: 'c2', data: HOJE, itens_centavos: 1000, receita_empresa_centavos: 1000, reembolso_centavos: 1000 }
];
const ESTORNO_ITENS = [
  { id: 'x1', empresa_id: E, estorno_id: 'e1', comando_id: 'c1', comando_item_id: 'i1', valor_liquido_centavos: 4000 },
  { id: 'x2', empresa_id: E, estorno_id: 'e2', comando_id: 'c2', comando_item_id: 'i3', valor_liquido_centavos: 1000 }
];
// Agenda de hoje (agora = 12:00). Entram em "já na agenda" (preço do catálogo, override da Ana):
//   a1 Ana 14:00 agendado, Corte → 7000 (override)      a7 Ana 11:30 em atendimento, Barba → 5000 (cliente já está aqui)
//   a3 Caio 15:00 confirmado, Corte → 6000               a8 Bia 16:30 agendado, Corte → 6000
// Ficam de fora: a2 (Ana 10:00, já passou), a4 cancelado, a5 falta, a6 (já fechado na c4), a9 concluído,
//   a10 reagendado, a11 (amanhã).
// Salão: 7000 + 5000 + 6000 + 6000 = 24000, 4 clientes. Ana: 12000, 2 clientes. Caio: 6000, 1 cliente.
const ag = (id, prof, data, horario, status, servico, cliente) => ({ id, empresa_id: E, profissional_id: prof, servico_id: servico, cliente_id: cliente, data, horario, duracao_min: 60, valor_centavos: 0, status });
const AGENDA = [
  ag('a1', P1, HOJE, '14:00:00', 'agendado', S1, C(1)), ag('a2', P1, HOJE, '10:00:00', 'agendado', S1, C(2)),
  ag('a3', P3, HOJE, '15:00:00', 'confirmado', S1, C(2)), ag('a4', P3, HOJE, '16:00:00', 'cancelado', S1, C(5)),
  ag('a5', P3, HOJE, '17:00:00', 'no_show', S1, C(6)), ag('a6', P1, HOJE, '13:00:00', 'agendado', S1, C(1)),
  ag('a7', P1, HOJE, '11:30:00', 'em_atendimento', S2, C(3)), ag('a8', P2, HOJE, '16:30:00', 'agendado', S1, C(4)),
  ag('a9', P3, HOJE, '18:00:00', 'concluido', S1, C(7)), ag('a10', P3, HOJE, '13:30:00', 'reagendado', S1, C(8)),
  ag('a11', P1, '2026-11-27', '10:00:00', 'agendado', S1, C(1))
];
const dados = {
  hoje: HOJE, agoraMinuto: AGORA, empresaId: E, comandos: COMANDOS, estornos: ESTORNOS, comandoItens: ITENS, estornoItens: ESTORNO_ITENS,
  metas: METAS, agendamentos: AGENDA, profissionais: PROFS, servicos: SERVICOS, empresa: EMPRESA
};
const por = (r, id) => r.profissionais.find(p => p.profissionalId === id);

test('R01 salão: meta do mês 2600,00, realizado até ontem 560,00, 4 dias, meta do dia 510,00', () => {
  // metaDia = ceil((260000 − 56000) / 4) = 51000. Faltam 51000 − 7000 (feito) − 24000 (agenda) = 20000; 4 clientes → 5000 cada.
  const m = computeRitmoDia(dados).salao.meta;
  assert.deepStrictEqual(
    [m.metaMesCentavos, m.realizadoAteOntemCentavos, m.diasRestantes, m.metaDiaCentavos, m.feitoHojeCentavos, m.jaNaAgendaCentavos, m.faltaCentavos, m.clientesRestantesHoje, m.faltaPorClienteCentavos, m.estimativa],
    [260000, 56000, 4, 51000, 7000, 24000, 20000, 4, 5000, true]
  );
});

test('R02 profissionais com meta: Ana (3 dias) arredonda para cima; Caio (4 dias) tem estorno de hoje', () => {
  const r = computeRitmoDia(dados);
  assert.deepStrictEqual(r.profissionais.map(p => p.nome), ['Ana', 'Caio'], 'Bia não tem meta de dinheiro: fora da lista');
  // Ana: meta 180000, realizado 31000, 3 dias → ceil(149000 / 3) = 49667. Falta 49667 − 8000 − 12000 = 29667; 2 clientes → ceil(14833,5) = 14834.
  const a = por(r, P1).meta;
  assert.deepStrictEqual(
    [a.metaMesCentavos, a.realizadoAteOntemCentavos, a.diasRestantes, a.metaDiaCentavos, a.feitoHojeCentavos, a.jaNaAgendaCentavos, a.faltaCentavos, a.clientesRestantesHoje, a.faltaPorClienteCentavos],
    [180000, 31000, 3, 49667, 8000, 12000, 29667, 2, 14834]
  );
  // Caio: meta 80000, realizado 25000, 4 dias → ceil(55000 / 4) = 13750. Feito hoje −1000 (estorno). Falta 13750 + 1000 − 6000 = 8750; 1 cliente.
  const c = por(r, P3).meta;
  assert.deepStrictEqual(
    [c.metaMesCentavos, c.realizadoAteOntemCentavos, c.diasRestantes, c.metaDiaCentavos, c.feitoHojeCentavos, c.jaNaAgendaCentavos, c.faltaCentavos, c.clientesRestantesHoje, c.faltaPorClienteCentavos],
    [80000, 25000, 4, 13750, -1000, 6000, 8750, 1, 8750]
  );
  assert.ok(por(r, P1).nota.includes('escala'), 'Ana tem escala própria');
  assert.ok(por(r, P3).nota.includes('expediente da unidade'), 'Caio sem horário: vale o expediente e a nota diz');
});

test('R03 a soma dos profissionais fecha com o salão (mesma definição de receita)', () => {
  const r = computeRitmoDia(dados);
  const soma = campo => r.profissionais.reduce((s, p) => s + p.meta[campo], 0);
  assert.strictEqual(soma('realizadoAteOntemCentavos'), r.salao.meta.realizadoAteOntemCentavos);
  assert.strictEqual(soma('feitoHojeCentavos'), r.salao.meta.feitoHojeCentavos);
  assert.strictEqual(soma('metaMesCentavos'), r.salao.meta.metaMesCentavos);
});

test('R04 cancelado, falta, reagendado, concluído, horário que passou e outro dia não entram em "já na agenda"', () => {
  const sozinho = (id, status, horario = '15:00:00', data = HOJE) => computeRitmoDia({ ...dados, agendamentos: [{ ...ag(id, P3, data, horario, status, S1, C(2)) }] }).salao.meta;
  assert.strictEqual(sozinho('x', 'agendado').jaNaAgendaCentavos, 6000, 'controle: o agendamento comum conta');
  for (const status of ['cancelado', 'no_show', 'reagendado', 'concluido', 'fechado']) {
    const m = sozinho('x', status);
    assert.deepStrictEqual([m.jaNaAgendaCentavos, m.clientesRestantesHoje, m.faltaPorClienteCentavos !== undefined], [0, 0, true], status);
    assert.strictEqual(m.faltaPorClienteCentavos, null, status + ': sem cliente restante, sem "por cliente"');
  }
  assert.strictEqual(sozinho('x', 'agendado', '10:00:00').jaNaAgendaCentavos, 0, 'já passou das 12h');
  assert.strictEqual(sozinho('x', 'agendado', '12:00:00').jaNaAgendaCentavos, 6000, 'no minuto exato ainda conta');
  assert.strictEqual(sozinho('x', 'agendado', '15:00:00', '2026-11-27').jaNaAgendaCentavos, 0, 'amanhã não é hoje');
});

test('R05 agendamento já fechado em comanda não conta duas vezes (vínculo do recibo e id estável)', () => {
  // a6 está fechado na c4 (vínculo no recibo): o dinheiro já está em "feito hoje".
  const base = computeRitmoDia(dados).salao.meta;
  const semVinculo = computeRitmoDia({ ...dados, comandos: COMANDOS.map(c => (c.id === 'c4' ? { ...c, snapshot: undefined } : c)) }).salao.meta;
  assert.strictEqual(semVinculo.jaNaAgendaCentavos - base.jaNaAgendaCentavos, 7000, 'sem o vínculo, a6 (Corte da Ana, 70,00) entraria de novo');
  // Checkout atual: a comanda usa o id estável derivado do agendamento (sem o id no snapshot).
  const estavel = comandoIdDoAgendamento(E, 'a-estavel');
  const agE = ag('a-estavel', P3, HOJE, '16:00:00', 'em_atendimento', S1, C(9));
  const cE = cmd(estavel, HOJE, 6000, { cliente_id: C(9) });
  const aberta = computeRitmoDia({ ...dados, agendamentos: [agE], comandos: [], estornos: [] }).salao.meta;
  assert.strictEqual(aberta.jaNaAgendaCentavos, 6000);
  const fechada = computeRitmoDia({ ...dados, agendamentos: [agE], comandos: [cE], estornos: [] }).salao.meta;
  assert.deepStrictEqual([fechada.jaNaAgendaCentavos, fechada.feitoHojeCentavos], [0, 6000]);
  // Comanda ABERTA (não fechada) não tira o agendamento da agenda: o dinheiro ainda não entrou.
  const aindaAberta = computeRitmoDia({ ...dados, agendamentos: [agE], comandos: [{ ...cE, status: 'aberta' }], estornos: [] }).salao.meta;
  assert.deepStrictEqual([aindaAberta.jaNaAgendaCentavos, aindaAberta.feitoHojeCentavos], [6000, 0]);
});

test('R06 estorno reduz o realizado (no dia do estorno, de qualquer venda)', () => {
  const sem = computeRitmoDia({ ...dados, estornos: [], estornoItens: [] });
  const com = computeRitmoDia(dados);
  assert.deepStrictEqual([sem.salao.meta.realizadoAteOntemCentavos, sem.salao.meta.feitoHojeCentavos], [60000, 8000]);
  assert.deepStrictEqual([com.salao.meta.realizadoAteOntemCentavos, com.salao.meta.feitoHojeCentavos], [56000, 7000]);
  assert.strictEqual(por(sem, P1).meta.realizadoAteOntemCentavos - por(com, P1).meta.realizadoAteOntemCentavos, 4000, 'estorno de ontem sai da Ana');
  assert.strictEqual(por(sem, P3).meta.feitoHojeCentavos - por(com, P3).meta.feitoHojeCentavos, 1000, 'estorno de hoje sai do Caio, de uma venda de 10/11');
  assert.ok(com.salao.meta.metaDiaCentavos > sem.salao.meta.metaDiaCentavos, 'menos realizado, meta do dia maior');
});

test('R07 sem meta: meta nula, o motivo e nenhum número de meta', () => {
  for (const metas of [[], METAS.filter(m => m.profissional_id === P2), [meta(P1, 'faturamento', 150000, '2026-10')]]) {
    const r = computeRitmoDia({ ...dados, metas });
    assert.deepStrictEqual([r.salao.meta, r.salao.motivo, r.profissionais], [null, 'Cadastre a meta do mês', []]);
    assert.ok(!/metaMesCentavos|metaDiaCentavos|faltaCentavos|jaNaAgendaCentavos/.test(JSON.stringify(r)), 'nenhum campo numérico de meta');
  }
  // Só a Ana tem meta: o salão usa a meta dela e o Caio fica fora da lista.
  const so = computeRitmoDia({ ...dados, metas: METAS.filter(m => m.profissional_id === P1) });
  assert.deepStrictEqual([so.salao.meta.metaMesCentavos, so.profissionais.map(p => p.nome)], [180000, ['Ana']]);
});

test('R08 último dia do mês, mês já batido e dia sem trabalho restante não quebram', () => {
  // Segunda 30/11 (último dia): Ana não trabalha; Caio e Bia sim. Realizado até ontem: 56000 + 7000 = 63000.
  const ultimo = computeRitmoDia({ ...dados, hoje: '2026-11-30', agendamentos: [] });
  const s = ultimo.salao.meta;
  assert.deepStrictEqual([s.diasRestantes, s.metaDiaCentavos, s.realizadoAteOntemCentavos, s.feitoHojeCentavos, s.faltaCentavos, s.clientesRestantesHoje, s.faltaPorClienteCentavos],
    [1, 197000, 63000, 0, 197000, 0, null]);
  const ana = por(ultimo, P1);
  assert.deepStrictEqual([ana.meta.diasRestantes, ana.meta.metaDiaCentavos, ana.meta.faltaCentavos, ana.meta.faltaPorClienteCentavos], [0, 0, 0, null]);
  assert.ok(ana.nota.includes('Sem dia de trabalho restante'));
  // Se a Ana tem agenda numa segunda em que não trabalha, hoje conta (há movimento): 1 dia.
  const fora = computeRitmoDia({ ...dados, hoje: '2026-11-30', agendamentos: [ag('z', P1, '2026-11-30', '15:00:00', 'agendado', S1, C(1))] });
  assert.strictEqual(por(fora, P1).meta.diasRestantes, 1);
  // Mês batido: meta 50000 ≤ realizado 56000.
  const batido = computeRitmoDia({ ...dados, metas: [meta(P1, 'faturamento', 50000)] });
  assert.deepStrictEqual([batido.salao.meta.metaDiaCentavos, batido.salao.meta.faltaCentavos], [0, 0]);
  assert.ok(batido.salao.nota.includes('já foi batida'));
  // Primeiro dia do mês: nada realizado até ontem.
  const primeiro = computeRitmoDia({ ...dados, hoje: '2026-11-01', agendamentos: [], comandos: [], estornos: [] });
  assert.deepStrictEqual([primeiro.salao.meta.realizadoAteOntemCentavos, primeiro.salao.meta.diasRestantes], [0, 25]);
});

test('R09 dias de trabalho pela disponibilidade (013): escala, fechamento da unidade e expediente quando a escala não foi publicada', () => {
  const linha = (profissional_id, dia_semana) => ({ empresa_id: E, profissional_id, dia_semana, inicio: '09:00', fim: '18:00', a_cada_semanas: 1, semana_ancora: null });
  const semanal = [1, 2, 3, 4, 5, 6].map(d => linha(null, d)).concat([4, 5, 6].map(d => linha(P1, d)));
  const excecoes = [{ empresa_id: E, profissional_id: null, tipo: 'fechamento', data_inicio: '2026-11-27', data_fim: '2026-11-27', inicio: null, fim: null }];
  const disponibilidade = { semanal, excecoes };
  const profissionais = [{ ...PROFS[0], escala_publicada_em: '2026-01-01T00:00:00Z' }, { ...PROFS[2], horario: undefined }];
  const r = computeRitmoDia({ ...dados, empresa: { ...EMPRESA, disponibilidade }, profissionais });
  // Ana publicada: qui 26 e sáb 28 (sexta 27 a unidade fechou) = 2. Caio não publicado: expediente da unidade = 26, 28, 30 = 3.
  assert.deepStrictEqual([por(r, P1).meta.diasRestantes, por(r, P1).fonteDias], [2, 'escala']);
  assert.deepStrictEqual([por(r, P3).meta.diasRestantes, por(r, P3).fonteDias], [3, 'expediente']);
  assert.ok(por(r, P3).nota.startsWith('Sem escala cadastrada'));
  assert.strictEqual(r.salao.meta.diasRestantes, 3, 'união {26, 28} ∪ {26, 28, 30}');
  // Ausência da Ana em 26 e 28: sobra nenhum dia de escala dela.
  const ausente = [{ empresa_id: E, profissional_id: P1, tipo: 'ausencia', data_inicio: '2026-11-26', data_fim: '2026-11-28' }];
  const a = computeRitmoDia({ ...dados, empresa: { ...EMPRESA, disponibilidade: { semanal, excecoes: excecoes.concat(ausente) } }, profissionais });
  assert.strictEqual(por(a, P1).meta.diasRestantes, 1, 'sem dia de escala, mas há agenda hoje: hoje conta');
});

test('R10 sem dados nenhum: nada inventado e nenhuma exceção', () => {
  const r = computeRitmoDia({ hoje: HOJE });
  assert.deepStrictEqual([r.salao.meta, r.salao.motivo, r.profissionais, r.estimativa], [null, 'Cadastre a meta do mês', [], true]);
});

// ---------- HTTP ----------
const U = { admin: 'c0000000-0000-4000-8000-0000000000e1', gestor: 'c0000000-0000-4000-8000-0000000000e2', recep: 'c0000000-0000-4000-8000-0000000000e3', prof: 'c0000000-0000-4000-8000-0000000000e4', adminB: 'c0000000-0000-4000-8000-0000000000e5' };
setIdentityStore(createMemoryIdentityStore({
  app_users: Object.values(U).map(id => ({ id, email: `${id}@t`, nome: id, ativo: true })),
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
// Empresa B: uma comanda de hoje enorme e uma meta; nada disso pode aparecer para A (nem o contrário).
const PB = 'a0000000-0000-4000-8000-0000000000eb';
installMemoryBackend(clonar({
  empresas: [EMPRESA, { id: EB, nome: 'B', horario_por_dia: EMPRESA.horario_por_dia }],
  profissionais: PROFS.concat([{ id: PB, empresa_id: EB, nome: 'Zeca', ativo: true, overrides: {}, horario: {} }]),
  servicos: SERVICOS, comandos: COMANDOS.concat([cmd('cb', HOJE, 77700, { empresa_id: EB })]), comando_itens: ITENS, comanda_estornos: ESTORNOS, comanda_estorno_itens: ESTORNO_ITENS,
  metas: METAS.concat([{ empresa_id: EB, profissional_id: PB, mes: '2026-11', tipo: 'faturamento', valor_alvo: 555000 }]),
  agendamentos: AGENDA, clientes: []
}));
clock.definirRelogio(() => new Date('2026-11-26T15:00:00Z')); // 12h em São Paulo

let base;
function request(path, token = 'h.admin.s') {
  return new Promise((resolve, reject) => {
    http.get(base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} }, res => {
      let raw = ''; res.on('data', c => { raw += c; });
      res.on('end', () => { let data = null; try { data = JSON.parse(raw); } catch (_) {} resolve({ status: res.statusCode, data }); });
    }).on('error', reject);
  });
}
const numeros = r => ({ salao: r.salao.meta, profissionais: r.profissionais.map(p => [p.profissionalId, p.meta]) });

test('R11 HTTP: admin e gestor recebem o mesmo ritmo do motor (colunas lidas bastam)', async () => {
  const esperado = numeros(computeRitmoDia(dados));
  for (const t of ['h.admin.s', 'h.gestor.s']) {
    const r = await request('/api/cockpit/ritmo', t);
    assert.strictEqual(r.status, 200, t);
    assert.deepStrictEqual([r.data.data.data, r.data.data.mes, r.data.data.estimativa], [HOJE, '2026-11', true], t);
    assert.deepStrictEqual(numeros(r.data.data), esperado, t);
  }
});

test('R12 HTTP RBAC: recepção e profissional 403; sem token 401', async () => {
  assert.strictEqual((await request('/api/cockpit/ritmo', 'h.recep.s')).status, 403);
  assert.strictEqual((await request('/api/cockpit/ritmo', 'h.prof.s')).status, 403);
  assert.strictEqual((await request('/api/cockpit/ritmo', null)).status, 401);
});

test('R13 HTTP isolamento: empresa B só vê a própria meta; empresa_id na query é ignorado', async () => {
  const b = await request(`/api/cockpit/ritmo?empresa_id=${E}`, 'h.adminb.s');
  assert.strictEqual(b.status, 200);
  const m = b.data.data.salao.meta;
  assert.deepStrictEqual([m.metaMesCentavos, m.feitoHojeCentavos, m.jaNaAgendaCentavos], [555000, 77700, 0]);
  assert.deepStrictEqual(b.data.data.profissionais.map(p => p.nome), ['Zeca']);
  assert.ok(!/Ana|Caio|Bia/.test(JSON.stringify(b.data)), 'nada da empresa A');
  const a = await request(`/api/cockpit/ritmo?empresa_id=${EB}`);
  assert.strictEqual(a.data.data.salao.meta.metaMesCentavos, 260000, 'A continua vendo a própria meta');
});

test('R14 HTTP: data inválida 422; data passada usa o dia e o mês pedidos; dia passado não tem "já na agenda"', async () => {
  for (const q of ['data=2026-02-30', 'data=26/11/2026', 'data=amanha', 'data=2026-13-01']) {
    const r = await request('/api/cockpit/ritmo?' + q);
    assert.strictEqual(r.status, 422, q);
    assert.strictEqual(r.data.error?.code ?? r.data.code, 'INVALID_DATE', q);
  }
  // 25/11 (quarta): realizado 1–24 = 30000 + 20000 + 10000 = 60000; feito no dia = −4000 (estorno e1).
  const r = await request('/api/cockpit/ritmo?data=2026-11-25');
  assert.strictEqual(r.status, 200);
  const m = r.data.data.salao.meta;
  assert.deepStrictEqual([r.data.data.data, m.realizadoAteOntemCentavos, m.feitoHojeCentavos, m.jaNaAgendaCentavos], ['2026-11-25', 60000, -4000, 0]);
  // Outro mês sem meta cadastrada: o motivo, sem números.
  const dez = await request('/api/cockpit/ritmo?data=2026-12-10');
  assert.deepStrictEqual([dez.status, dez.data.data.salao.meta, dez.data.data.salao.motivo], [200, null, 'Cadastre a meta do mês']);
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
  console.log(`\nRitmo do dia Gate: ${passed}/${tests.length} testes verdes.`);
  if (failed) process.exit(1);
})();
