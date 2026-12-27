'use strict';
// Fixtures sintéticas; "hoje" injetado. Datas e contagens calculadas à mão.
const test = require('node:test');
const assert = require('node:assert');
const { computeClientesLeitura } = require('./metricas.cjs');
const { computePiloto } = require('../../backend/src/engines/insights/piloto');
const { addDays } = require('../../backend/src/engines/insights/retention');

const E = 'empresa-a';
const HOJE = '2026-12-26';
let seq = 0;
const ag = (cliente_id, data, status = 'concluido', extra = {}) => ({ id: `a${++seq}`, empresa_id: E, cliente_id, data, horario: '10:00', status, ...extra });
const cmd = (id, cliente_id, data, status = 'fechado') => ({ id, empresa_id: E, cliente_id, data, status });
const item = (comando_id, tipo = 'servico') => ({ empresa_id: E, comando_id, tipo, profissional_id: tipo === 'servico' ? 'p1' : null });
const COB = { desde: '2025-01-01', historicoCompleto: true, truncado: false, agendaFuturaCarregada: true };
const calc = (dados = {}, extra = {}) => computeClientesLeitura({ empresaId: E, hoje: HOJE, cobertura: COB, agendamentos: [], comandos: [], comandoItens: [], ...dados, ...extra });
const mes = (r, m) => r.coortes.meses.find(x => x.mes === m);
const par = j => [j.elegiveis, j.voltaram, j.taxa];
// três visitas, a última há `idade` dias
const frequente = (id, idade) => [ag(id, addDays(HOJE, -(idade + 20))), ag(id, addDays(HOJE, -(idade + 10))), ag(id, addDays(HOJE, -idade))];
const aus = r => [r.ausentes.frequentes, r.ausentes.ausentes];

test('C01 coorte 30 dias: dia 30 conta, dia 31 não', () => {
  const r = calc({ agendamentos: [
    ag('A', '2026-03-01'), ag('A', '2026-03-31'), // +30
    ag('B', '2026-03-01'), ag('B', '2026-04-01')  // +31
  ] });
  assert.deepStrictEqual(par(mes(r, '2026-03').janelas[30]), [2, 1, 50]);
  assert.deepStrictEqual(par(mes(r, '2026-03').janelas[60]), [2, 2, 100]);
});

test('C02 coorte aberta é censurada: fecha só quando o último dia do mês + N <= hoje', () => {
  const dados = { agendamentos: [ag('A', '2026-11-01'), ag('A', '2026-11-05')] };
  const aberta = mes(calc(dados, { hoje: '2026-12-29' }), '2026-11').janelas[30];
  assert.deepStrictEqual([aberta.estado, aberta.taxa, aberta.elegiveis, aberta.emMaturacao], ['aberta', null, 1, 0]);
  const fechada = mes(calc(dados, { hoje: '2026-12-30' }), '2026-11').janelas[30];
  assert.deepStrictEqual([fechada.estado, fechada.taxa], ['fechada', 100]);
});

test('C03 zero é diferente de ausente', () => {
  const r = calc({ agendamentos: [ag('A', '2026-03-10')] });
  assert.deepStrictEqual(par(mes(r, '2026-03').janelas[30]), [1, 0, 0]);
  assert.deepStrictEqual([mes(r, '2026-04').novos, ...par(mes(r, '2026-04').janelas[30])], [0, 0, 0, null]);
});

test('C04 cobertura: antes do 1º dia comprovado ninguém é novo; mês de início é parcial', () => {
  const r = calc({ agendamentos: [ag('A', '2026-02-10'), ag('A', '2026-03-20'), ag('B', '2026-03-20')] },
    { cobertura: { ...COB, desde: '2026-03-15' } });
  assert.strictEqual(r.coortes.clientesAnterioresACobertura, 1);
  assert.strictEqual(r.coortes.meses[0].mes, '2026-03');
  assert.deepStrictEqual([mes(r, '2026-03').primeirosRegistrados, mes(r, '2026-03').novos, mes(r, '2026-03').entradaParcial], [1, null, true]);
  assert.deepStrictEqual([mes(r, '2026-12').entradaAberta, mes(r, '2026-11').entradaAberta], [true, false]);
});

test('C05 sem cobertura comprovada: tudo indisponível, sem zero inferido', () => {
  const r = calc({ agendamentos: frequente('A', 50) }, { cobertura: { truncado: false } });
  assert.deepStrictEqual([r.coortes.estado, r.coortes.meses, r.ausentes.estado], ['indisponivel', null, 'indisponivel']);
  assert.deepStrictEqual([...aus(r), r.semCliente], [null, null, null]);
});

test('C06 leitura truncada ou sem declaração: nada é contado', () => {
  for (const cobertura of [{ ...COB, truncado: true }, { desde: '2025-01-01' }]) {
    const r = calc({ agendamentos: frequente('A', 50) }, { cobertura });
    assert.deepStrictEqual([r.coortes.estado, r.coortes.meses], ['indisponivel', null]);
    assert.deepStrictEqual([r.ausentes.estado, ...aus(r), r.ausentes.semAgendaFutura], ['indisponivel', null, null, null]);
    assert.strictEqual(r.semCliente, null);
  }
});

test('C07 cobertura menor que 365 dias: ausentes indisponíveis, não zero', () => {
  assert.strictEqual(calc({}, { cobertura: { ...COB, desde: addDays(HOJE, -364) } }).ausentes.estado, 'ok');
  const curta = calc({ agendamentos: frequente('A', 50) }, { cobertura: { ...COB, desde: addDays(HOJE, -363) } });
  assert.deepStrictEqual([curta.ausentes.estado, ...aus(curta), curta.semCliente], ['indisponivel', null, null, null]);
  assert.strictEqual(curta.coortes.estado, 'ok', 'coorte só depende do início comprovado');
});

test('C08 primeiro registrado só é novo com histórico completo comprovado', () => {
  const agendamentos = [ag('A', '2026-03-10'), ag('A', '2026-04-01')];
  const completo = mes(calc({ agendamentos }), '2026-03');
  assert.deepStrictEqual([completo.primeirosRegistrados, completo.novos], [1, 1]);
  for (const historicoCompleto of [undefined, false, 'sim']) {
    const r = calc({ agendamentos }, { cobertura: { ...COB, historicoCompleto } });
    assert.deepStrictEqual([r.coortes.estado, mes(r, '2026-03').primeirosRegistrados, mes(r, '2026-03').novos], ['parcial', 1, null]);
    assert.deepStrictEqual(par(mes(r, '2026-03').janelas[30]), [1, 1, 100]);
  }
  // Visita anterior ao início declarado contradiz "histórico completo": volta a parcial.
  const contradiz = calc({ agendamentos: [...agendamentos, ag('B', '2024-12-01')] });
  assert.deepStrictEqual([contradiz.coortes.estado, mes(contradiz, '2026-03').novos], ['parcial', null]);
});

test('A01 45 dias não é ausente; 46 é', () => {
  assert.deepStrictEqual(aus(calc({ agendamentos: [...frequente('A', 45), ...frequente('B', 46)] })), [2, 1]);
});

test('A02 janela de 365 dias: visita em hoje-364 conta, em hoje-365 não', () => {
  const tres = primeira => [ag('A', addDays(HOJE, -primeira)), ag('A', addDays(HOJE, -100)), ag('A', addDays(HOJE, -90))];
  assert.deepStrictEqual(aus(calc({ agendamentos: tres(364) })), [1, 1]);
  assert.deepStrictEqual(aus(calc({ agendamentos: tres(365) })), [0, 0]);
});

test('A03 exige 3 dias distintos: duplicatas cliente x dia contam uma vez', () => {
  const d = addDays(HOJE, -60);
  const r = calc({
    agendamentos: [ag('A', d), ag('A', d, 'fechado'), ag('A', addDays(HOJE, -70))],
    comandos: [cmd('k1', 'A', d)], comandoItens: [item('k1'), item('k1')]
  });
  assert.deepStrictEqual(aus(r), [0, 0]);
});

test('A04 só serviço elegível: comanda de produto ou não fechada não é visita', () => {
  const base = [ag('A', addDays(HOJE, -80)), ag('A', addDays(HOJE, -70))];
  const d = addDays(HOJE, -60);
  assert.deepStrictEqual(aus(calc({ agendamentos: base, comandos: [cmd('k1', 'A', d)], comandoItens: [item('k1', 'produto')] })), [0, 0]);
  assert.deepStrictEqual(aus(calc({ agendamentos: base, comandos: [cmd('k1', 'A', d, 'aberto')], comandoItens: [item('k1')] })), [0, 0]);
  assert.deepStrictEqual(aus(calc({ agendamentos: base, comandos: [cmd('k1', 'A', d)], comandoItens: [item('k1')] })), [1, 1]);
});

test('A05 agenda futura é sinal separado, não exclusão; sem carga = desconhecida', () => {
  const agendamentos = [...frequente('A', 50), ...frequente('B', 50), ag('A', HOJE, 'agendado'), ag('B', addDays(HOJE, 5), 'cancelado')];
  const r = calc({ agendamentos });
  assert.deepStrictEqual([r.ausentes.ausentes, r.ausentes.comAgendaFutura, r.ausentes.semAgendaFutura], [2, 1, 1]);
  const s = calc({ agendamentos }, { cobertura: { desde: '2025-01-01', truncado: false } });
  assert.deepStrictEqual([s.ausentes.ausentes, s.ausentes.comAgendaFutura, s.ausentes.semAgendaFutura], [2, null, null]);
});

test('A06 atendimento sem cliente é contado à parte; visita com data futura é descartada', () => {
  const d = addDays(HOJE, -10);
  const r = calc({
    agendamentos: [ag(null, d), ag(null, addDays(HOJE, -400)), ag('A', addDays(HOJE, 1))],
    comandos: [cmd('k1', null, d)], comandoItens: [item('k1')]
  });
  assert.deepStrictEqual(r.semCliente, { agendamentosRealizados: 1, comandasServico: 1 });
  assert.strictEqual(r.visitasComDataFutura, 1);
  assert.strictEqual(mes(r, '2026-12').novos, 0);
});

test('A07 comanda fechada sem nenhum item não é visita, mas aparece no contador', () => {
  const r = calc({ comandos: [cmd('k1', 'A', '2026-05-10'), cmd('k2', 'A', '2026-05-11'), cmd('k3', 'A', '2026-05-12', 'aberto')], comandoItens: [item('k2', 'produto')] });
  assert.deepStrictEqual([r.comandasSemItens, mes(r, '2026-05').primeirosRegistrados], [1, 0]);
});

// Casos-limite do Owner, com o corte em 24/12/2026 e datas literais.
const CORTE = '2026-12-24';
const visitas = (id, ...datas) => datas.map(d => ag(id, d));

test('O01 corte 24/12: última em 08/11 (46 dias) entra, em 09/11 (45 dias) não', () => {
  const agendamentos = [...visitas('A', '2026-09-01', '2026-10-01', '2026-11-08'), ...visitas('B', '2026-09-01', '2026-10-01', '2026-11-09')];
  assert.deepStrictEqual(aus(calc({ agendamentos }, { hoje: CORTE })), [2, 1]);
});

test('O02 três serviços no mesmo dia são uma visita, não três', () => {
  const d = '2026-10-01';
  const r = calc({
    agendamentos: visitas('A', d, d, d), comandos: [cmd('k1', 'A', d)], comandoItens: [item('k1'), item('k1'), item('k1')]
  }, { hoje: CORTE });
  assert.deepStrictEqual(aus(r), [0, 0]);
});

test('O03 agenda futura válida marca o subconjunto reativável e não tira ninguém do histórico', () => {
  const base = ['A', 'B'].flatMap(id => visitas(id, '2026-08-01', '2026-09-01', '2026-10-01'));
  const sem = calc({ agendamentos: base }, { hoje: CORTE });
  const com = calc({ agendamentos: [...base, ag('A', '2027-01-05', 'confirmado')] }, { hoje: CORTE });
  assert.deepStrictEqual([sem.ausentes.ausentes, sem.ausentes.semAgendaFutura], [2, 2]);
  assert.deepStrictEqual([com.ausentes.ausentes, com.ausentes.comAgendaFutura, com.ausentes.semAgendaFutura], [2, 1, 1]);
});

test('O04 primeira 24/11 com retorno 24/12 conta; primeira 25/11 fica em observação', () => {
  const agendamentos = [...visitas('A', '2026-11-24', '2026-12-24'), ...visitas('B', '2026-11-25', '2026-12-20')];
  const j = mes(calc({ agendamentos }, { hoje: CORTE }), '2026-11').janelas[30];
  assert.deepStrictEqual([j.elegiveis, j.voltaram, j.emMaturacao, j.estado, j.taxa], [1, 1, 1, 'aberta', null]);
});

test('O05 retorno depois de 30 dias não entra na janela de 30', () => {
  const j = mes(calc({ agendamentos: visitas('A', '2026-10-01', '2026-11-01') }, { hoje: CORTE }), '2026-10').janelas; // +31
  assert.deepStrictEqual([j[30].elegiveis, j[30].voltaram, j[60].voltaram], [1, 0, 1]);
});

test('U01 recorte por unidade falha fechado: comanda não tem unidade', () => {
  const r = calc({ agendamentos: frequente('A', 50).map(a => ({ ...a, unidade_id: 'u1' })) }, { unidadeId: 'u1' });
  assert.deepStrictEqual([r.coortes.estado, r.coortes.meses, r.ausentes.estado, ...aus(r), r.semCliente], ['indisponivel', null, 'indisponivel', null, null, null]);
  assert.match(r.ausentes.motivo, /unidade/i);
});

test('T01 linha de outra empresa ou sem empresa_id falha fechado, em qualquer coleção', () => {
  for (const chave of ['agendamentos', 'comandos', 'comandoItens']) {
    for (const empresa_id of ['empresa-b', undefined]) {
      assert.throws(() => calc({ [chave]: [{ empresa_id, data: '2026-01-01', status: 'fechado' }] }), /outra empresa/);
    }
  }
  assert.throws(() => calc({}, { empresaId: undefined }), /empresaId/);
});

test('T02 datas civis obrigatórias: nada de fallback para created_at em UTC', () => {
  assert.throws(() => calc({ comandos: [{ id: 'k', empresa_id: E, cliente_id: 'A', status: 'fechado', created_at: '2026-01-01T02:00:00Z' }] }), /data civil/);
  assert.throws(() => calc({}, { hoje: '2026-02-30' }), /data civil/);
});

test('S01 saída só com agregados: nenhum id de cliente', () => {
  const r = calc({ agendamentos: frequente('cliente-secreto', 50) });
  assert.ok(!JSON.stringify(r).includes('cliente-secreto'));
  assert.strictEqual(r.origemCliente, 'indisponivel');
});

test('P01 paridade com computePiloto (D-028) em 60 e 90 dias, mês a mês', () => {
  const agendamentos = [
    ag('A', '2026-05-01'), ag('A', '2026-06-30'),  // +60
    ag('B', '2026-05-15'), ag('B', '2026-08-13'),  // +90
    ag('C', '2026-05-31'), ag('C', '2026-09-30'),
    ag('D', '2026-05-20')
  ];
  const r = mes(calc({ agendamentos }), '2026-05');
  for (const n of [60, 90]) {
    const p = computePiloto({ agendamentos, de: '2026-05-01', ate: '2026-05-31', hoje: HOJE, retornoDias: n }).retornoClienteNovo;
    assert.deepStrictEqual(par(r.janelas[n]), [p.denominador, p.numerador, p.taxa]);
  }
});
