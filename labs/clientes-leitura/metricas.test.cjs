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
const COB = { desde: '2025-01-01', truncado: false, agendaFuturaCarregada: true };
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
  assert.deepStrictEqual([mes(r, '2026-03').novos, mes(r, '2026-03').entradaParcial], [1, true]);
  assert.deepStrictEqual([mes(r, '2026-12').entradaAberta, mes(r, '2026-11').entradaAberta], [true, false]);
});

test('C05 sem cobertura conhecida: coortes indisponíveis e ausentes parcial', () => {
  const r = calc({ agendamentos: frequente('A', 50) }, { cobertura: { truncado: false } });
  assert.deepStrictEqual([r.coortes.estado, r.coortes.meses, r.ausentes.estado], ['indisponivel', null, 'parcial']);
  assert.deepStrictEqual(aus(r), [1, 1]);
});

test('C06 leitura truncada ou sem declaração: nada é contado', () => {
  for (const cobertura of [{ ...COB, truncado: true }, { desde: '2025-01-01' }]) {
    const r = calc({ agendamentos: frequente('A', 50) }, { cobertura });
    assert.deepStrictEqual([r.coortes.estado, r.coortes.meses], ['indisponivel', null]);
    assert.deepStrictEqual([r.ausentes.estado, ...aus(r), r.ausentes.semAgendaFutura], ['indisponivel', null, null, null]);
    assert.strictEqual(r.semCliente, null);
  }
});

test('C07 janela de 365 dias parcial quando a cobertura começa depois', () => {
  assert.strictEqual(calc({}, { cobertura: { ...COB, desde: addDays(HOJE, -364) } }).ausentes.estado, 'ok');
  assert.strictEqual(calc({}, { cobertura: { ...COB, desde: addDays(HOJE, -363) } }).ausentes.estado, 'parcial');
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
