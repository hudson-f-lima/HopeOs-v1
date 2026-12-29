process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = 'm24-fixture';
process.env.APP_TIMEZONE = 'America/Sao_Paulo';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { decisionCardM24 } = require('../src/engines/insights/decisionCardM24');
const { metricasDoPeriodo } = require('../src/engines/insights/metricasPeriodo');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { setAuthProvider } = require('../src/auth/provider');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { app } = require('../src/app');
const clock = require('../src/config/clock');
const periodo = { inicio: '2026-11-23', fim: '2026-11-29', label: '23–29/11', escopo: 'empresa', timezone: 'America/Sao_Paulo' };
function contrato(motivo = 'ocupacao', delta = -800) {
  const comparativo = {
    rendimento_anterior_cents: 6000, delta_total_cents: delta,
    delta_preco_cents: 0, delta_ocupacao_cents: 0, delta_comissao_cents: 0,
    principal_motivo: motivo, status_comparativo: 'disponivel'
  };
  comparativo[{ preco: 'delta_preco_cents', ocupacao: 'delta_ocupacao_cents', comissao: 'delta_comissao_cents' }[motivo]] = delta;
  return { periodo, rendimento_hora_cents: 6000 + delta, status_base: 'disponivel', status_comparativo: 'disponivel', comparativo };
}
for (const motivo of ['preco', 'ocupacao', 'comissao']) {
  for (const delta of [-800, 800]) {
    test(motivo + ' informa ' + (delta > 0 ? 'alta' : 'queda') + ' com os valores oficiais', () => {
      const metricas = contrato(motivo, delta);
      const copia = structuredClone(metricas);
      const card = decisionCardM24(metricas);
      assert.equal(card.estado, delta > 0 ? 'alta' : 'queda');
      assert.match(card.titulo, delta > 0 ? /subiu.*8,00/ : /caiu.*8,00/);
      assert.equal(card.cta.destino, motivo === 'ocupacao' ? 'agenda' : 'desempenho');
      assert.equal(card.cta.tipo, 'navegar');
      assert.equal(card.auto_executavel, false);
      assert.deepEqual(card.detalhamento, {
        periodo, rendimento_hora_cents: 6000 + delta, delta_total_cents: delta,
        delta_preco_cents: metricas.comparativo.delta_preco_cents,
        delta_ocupacao_cents: metricas.comparativo.delta_ocupacao_cents,
        delta_comissao_cents: metricas.comparativo.delta_comissao_cents
      });
      assert.deepEqual(metricas, copia);
      assert.notEqual(decisionCardM24(contrato(motivo, -delta)).titulo, card.titulo);
    });
  }
}
test('estado sem base e histórico insuficiente não recomendam ação', () => {
  for (const metricas of [
    { ...contrato(), status_base: 'sem_base', rendimento_hora_cents: null },
    { ...contrato(), status_comparativo: 'dados_insuficientes' },
    { ...contrato(), comparativo: null }
  ]) {
    const card = decisionCardM24(metricas);
    assert.equal(card.estado, 'dados_insuficientes');
    assert.equal(card.titulo, 'Dados insuficientes');
    assert.equal(card.cta, null);
    assert.equal(card.auto_executavel, false);
  }
});
test('contrato incompleto ou centavos inválidos permanece neutro', () => {
  for (const valor of [undefined, NaN, Infinity, 1.5]) {
    const entrada = contrato();
    entrada.comparativo.delta_total_cents = valor;
    const card = decisionCardM24(entrada);
    assert.equal(card.estado, 'dados_insuficientes');
    assert.equal(card.cta, null);
  }
  assert.equal(decisionCardM24({ ...contrato(), status_base: 'desconhecido' }).estado, 'dados_insuficientes');
});
test('dia sem escala usa ausência de base oficial e não produz recomendação', () => {
  const metricas = metricasDoPeriodo({
    comandos: [], comandoItens: [], estornos: [], estornoItens: [], agendamentos: [], profissionais: [], empresa: {}
  }, periodo.inicio, periodo.fim, periodo.timezone);
  assert.equal(metricas.status_base, 'sem_base');
  const card = decisionCardM24(metricas);
  assert.equal(card.cta, null);
  assert.equal(card.detalhamento.rendimento_hora_cents, null);
});
test('estabilidade não inventa direção e causa segue o sinal da contribuição oficial', () => {
  const estavel = decisionCardM24(contrato('ocupacao', 0));
  assert.equal(estavel.estado, 'estavel');
  assert.equal(estavel.cta, null);
  assert.equal(estavel.detalhamento.delta_total_cents, 0);
  const metricas = contrato('preco', -200);
  Object.assign(metricas.comparativo, { delta_preco_cents: 1000, delta_ocupacao_cents: -600, delta_comissao_cents: -600 });
  assert.match(decisionCardM24(metricas).explicacao, /maior receita/);
});
const E = 'a2400000-0000-4000-8000-000000000001';
const U = 'a2400000-0000-4000-8000-000000000002';
let server, base;
function identidade(role) {
  setIdentityStore(createMemoryIdentityStore({
    app_users: [{ id: U, email: 'm24@example.invalid', ativo: true }],
    empresa_memberships: [{ id: E, empresa_id: E, user_id: U, status: 'ativo', role }]
  }));
}
before(async () => {
  clock.definirRelogio(() => new Date('2026-12-24T18:00:00.000Z'));
  installMemoryBackend({ empresas: [{ id: E }] });
  identidade('admin');
  setAuthProvider({ async getUser() { return { id: U, email: 'm24@example.invalid' }; } });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port + '/api';
});
after(async () => { clock.definirRelogio(); if (server) await new Promise(resolve => server.close(resolve)); });
test('API M13 entrega a mesma decisão nos três recortes e exige RBAC financeiro', async () => {
  const rotas = ['/painel/metricas', '/cockpit/metricas', '/desempenho/metricas'];
  const respostas = [];
  for (const rota of rotas) {
    const url = base + rota + '?start_date=2026-11-23&end_date=2026-11-29';
    assert.equal((await fetch(url)).status, 401);
    const response = await fetch(url, { headers: { authorization: 'Bearer h.admin.s' } });
    assert.equal(response.status, 200);
    const { data } = await response.json();
    assert.deepEqual(data.decisao_rendimento, decisionCardM24(data));
    respostas.push(data);
  }
  assert.deepEqual(respostas[0], respostas[1]);
  assert.deepEqual(respostas[1], respostas[2]);
  for (const role of ['recepcao', 'profissional']) {
    identidade(role);
    for (const rota of rotas) {
      const response = await fetch(base + rota + '?start_date=2026-11-23&end_date=2026-11-29', { headers: { authorization: 'Bearer h.' + role + '.s' } });
      assert.equal(response.status, 403);
      const erro = JSON.stringify(await response.json());
      assert.equal(erro.includes('decisao_rendimento'), false);
      assert.equal(erro.includes('raio_x'), false);
    }
  }
});
