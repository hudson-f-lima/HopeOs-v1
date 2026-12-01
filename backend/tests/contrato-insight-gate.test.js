// Contrato único de insight Gate (P5, D-108): os 11 campos em todo insight, id por ocorrência, deduplicação
// no servidor (maior urgência fica, herda o impacto, ordem estável), nada executa sozinho, e nenhuma chave de
// valor sem painel:financeiro. Motor puro.
const test = require('node:test');
const assert = require('node:assert/strict');
const { doAlerta, daRecompra, doSemHorario, deduplicar, temaDoAlerta, CAMPOS_DO_CONTRATO } = require('../src/engines/insights/contratoInsight');

const HOJE = '2026-11-26';
const alerta = (id, nivel, impactoCentavos = null, extra = {}) => ({ id, nivel, titulo: id, porque: 'porque', impactoCentavos, acao: { rotulo: 'Ir', destino: 'agenda' }, evidencia: [{ rotulo: 'x', numero: 1, unidade: 'u' }], ...extra });
const recompra = (extra = {}) => ({ clienteId: 'c1', clienteNome: 'Ana', horario: '10:00', produtoId: 'p1', produtoNome: 'Pomada', diasDesdeUltimaCompra: 40, intervaloDias: 30, origemIntervalo: 'cliente', precoAtualCentavos: 5000, ...extra });
const sem = (extra = {}) => ({ clienteId: 'c2', nome: 'Bia', whatsapp: '11999999999', diasDesdeUltima: 60, intervaloMedianoDias: 20, risco: 'critico', valor180dCentavos: 30000, ...extra });

test('C01 todo insight tem os 11 campos do contrato e nada executa sozinho', () => {
  const todos = [
    doAlerta(alerta('gargalo_ocupacao', 'alta', 1000), { hoje: HOJE, de: '2026-10-30' }),
    doAlerta(alerta('diferenca_caixa:2026-11-25', 'media', 500, { caixa: { data: '2026-11-25' } }), { hoje: HOJE, de: '2026-10-30' }),
    daRecompra(recompra(), { hoje: HOJE, financeiro: true }),
    doSemHorario(sem(), { hoje: HOJE, financeiro: true, contato: true })
  ];
  for (const i of todos) {
    for (const campo of CAMPOS_DO_CONTRATO) assert.ok(i[campo] !== undefined, `${i.id}.${campo}`);
    assert.deepEqual([i.autorizacao.executaSozinho, i.autorizacao.exigeConfirmacao], [false, true]);
    assert.ok(['navegar', 'contato'].includes(i.acao.tipo));
  }
  const caixa = todos[1];
  assert.deepEqual([caixa.recorte.de, caixa.recorte.ate, caixa.validade.ate, caixa.deduplicacao.tema, caixa.impacto.estimativa], ['2026-11-25', '2026-11-25', '2026-12-01', 'caixa', false]);
});

test('C02 id da ocorrência: o mesmo tipo em outro dia ou para outro profissional tem outro id', () => {
  const a = doAlerta(alerta('profissional_saturado:p1', 'media'), { hoje: HOJE, de: HOJE });
  const b = doAlerta(alerta('profissional_saturado:p2', 'media'), { hoje: HOJE, de: HOJE });
  const c = doAlerta(alerta('profissional_saturado:p1', 'media'), { hoje: '2026-11-27', de: HOJE });
  assert.equal(new Set([a.id, b.id, c.id]).size, 3);
  assert.deepEqual([a.tipo, a.deduplicacao.tema], ['profissional_saturado', 'profissional_saturado:p1']);
});

test('C03 deduplicação no servidor: mesmo tema vira um; fica a maior urgência e herda o impacto; ordem por urgência e impacto', () => {
  const x = { ...doAlerta(alerta('faltas', 'info', 9000), { hoje: HOJE, de: HOJE }) };
  const y = { ...doAlerta(alerta('faltas', 'alta', null), { hoje: HOJE, de: HOJE }), id: 'faltas#2' };
  const z = doAlerta(alerta('taxas_subiram', 'media', null), { hoje: HOJE, de: HOJE });
  const w = doAlerta(alerta('avulsos_frequentes', 'media', 20000), { hoje: HOJE, de: HOJE });
  const r = deduplicar([x, y, z, w]);
  assert.deepEqual(r.map(i => [i.id, i.urgencia.nivel, i.impacto.centavos]), [['faltas#2', 'alta', 9000], [w.id, 'media', 20000], [z.id, 'media', null]]);
  assert.equal(r[0].deduplicacao.unidos, 2);
  // Controle negativo: temas diferentes não se juntam.
  assert.equal(deduplicar([z, w]).length, 2);
  assert.deepEqual(['gargalo_ocupacao', 'avulsos_frequentes', 'diferenca_caixa:2026-11-25', 'confirmar_amanha', 'novo_tipo'].map(temaDoAlerta), ['agenda_lotada', 'planos_conversao', 'caixa', 'confirmar', 'novo_tipo']);
});

test('C04 sem painel:financeiro, nenhuma chave de valor no insight (recompra e chamar)', () => {
  const r = daRecompra(recompra(), { hoje: HOJE, financeiro: false });
  const s = doSemHorario(sem(), { hoje: HOJE, financeiro: false, contato: false });
  for (const i of [r, s]) assert.ok(!/centavos|preco|valor180/i.test(JSON.stringify(i)), i.id);
  assert.deepEqual([s.acao.tipo, s.acao.destino], ['navegar', 'clientes'], 'sem contato: não oferece WhatsApp');
  // Controle negativo: com financeiro e contato, o valor e o WhatsApp aparecem.
  const sf = doSemHorario(sem(), { hoje: HOJE, financeiro: true, contato: true });
  assert.deepEqual([sf.impacto.centavos, sf.acao.tipo], [30000, 'contato']);
});

test('C05 confiança declarada pela regra do motor: intervalo do cliente é alta, do salão é baixa', () => {
  assert.equal(daRecompra(recompra(), { hoje: HOJE, financeiro: true }).confianca.nivel, 'alta');
  assert.equal(daRecompra(recompra({ origemIntervalo: 'salao' }), { hoje: HOJE, financeiro: true }).confianca.nivel, 'baixa');
});
