process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = 'm13-fixture';
process.env.APP_TIMEZONE = 'America/Sao_Paulo';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { metricasDoPeriodo, ponteShapley } = require('../src/engines/insights/metricasPeriodo');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { setAuthProvider } = require('../src/auth/provider');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { app } = require('../src/app');
const E = 'a1300000-0000-4000-8000-000000000001';
const U = 'a1300000-0000-4000-8000-000000000002';
const P = 'a1300000-0000-4000-8000-000000000003';
const dados = {
  empresa: { id: E, disponibilidade: { semanal: [
    { profissional_id: null, dia_semana: 1, inicio: '09:00', fim: '10:00' },
    { profissional_id: P, dia_semana: 1, inicio: '09:00', fim: '10:00' }
  ] } },
  profissionais: [{ id: P, empresa_id: E, ativo: true }],
  comandos: [{ id: 'venda', empresa_id: E, data: '2026-11-23', status: 'fechado', itens_liquidos_centavos: 10000 }],
  comandoItens: [{ id: 'item', empresa_id: E, comando_id: 'venda', profissional_id: P, tipo: 'servico', valor_liquido_centavos: 10000, receita_empresa_centavos: 6000 }],
  estornos: [], estornoItens: [],
  agendamentos: [{ id: 'agenda', empresa_id: E, data: '2026-11-23', profissional_id: P, horario: '09:00', duracao_min: 30, status: 'concluido' }]
};
test('escala exclui dia sem expediente, serviço usa parte do salão e sem histórico não inventa comparação', () => {
  const r = metricasDoPeriodo(dados, '2026-11-23', '2026-11-24', 'America/Sao_Paulo');
  assert.equal(r.rendimento_hora_cents, 6000);
  assert.equal(r.comparativo, null);
  assert.equal(r.status_comparativo, 'dados_insuficientes');
  assert.equal(r.periodo.escopo, 'empresa');
  const alterado = structuredClone(dados);
  alterado.comandoItens[0].receita_empresa_centavos = 5000;
  assert.notEqual(metricasDoPeriodo(alterado, '2026-11-23', '2026-11-24', 'America/Sao_Paulo').rendimento_hora_cents, r.rendimento_hora_cents);
  assert.equal(metricasDoPeriodo(dados, '2026-11-24', '2026-11-24', 'America/Sao_Paulo').status_base, 'sem_base');
});
test('dois períodos com produção usam serviços e fecham a ponte sem incluir produtos', () => {
  const entrada = structuredClone(dados);
  entrada.comandos.push({ ...entrada.comandos[0], id: 'anterior', data: '2026-11-16' });
  entrada.comandoItens.push({ ...entrada.comandoItens[0], id: 'item-anterior', comando_id: 'anterior', valor_liquido_centavos: 8000, receita_empresa_centavos: 4000 });
  entrada.comandoItens.push({ ...entrada.comandoItens[0], id: 'produto', tipo: 'produto', valor_liquido_centavos: 999999, receita_empresa_centavos: 999999 });
  entrada.agendamentos.push({ ...entrada.agendamentos[0], id: 'agenda-anterior', data: '2026-11-16', duracao_min: 20 });
  const r = metricasDoPeriodo(entrada, '2026-11-23', '2026-11-29', 'America/Sao_Paulo');
  assert.equal(r.rendimento_hora_cents, 6000);
  assert.equal(r.comparativo.rendimento_anterior_cents, 4000);
  assert.equal(r.comparativo.delta_total_cents, 2000);
  assert.equal(r.comparativo.delta_preco_cents + r.comparativo.delta_ocupacao_cents + r.comparativo.delta_comissao_cents, 2000);
});
test('Shapley fecha exatamente em centavos inclusive arredondamento e sinais', () => {
  for (let i = 1; i < 100; i++) {
    const a = [201.37 + i, .43, .71];
    const b = [134.17, .62 + i / 1000, .83];
    const rendimento = f => Math.round(f[0] * f[1] * f[2]);
    const r = ponteShapley({ fatores: a, rendimento: rendimento(a) }, { fatores: b, rendimento: rendimento(b) });
    assert.equal(r.delta_preco_cents + r.delta_ocupacao_cents + r.delta_comissao_cents, rendimento(a) - rendimento(b));
  }
});
test('estorno retroativo fica isolado do ticket limpo', () => {
  const entrada = { ...dados, estornos: [{ id: 'est', comando_id: 'antiga', data: '2026-11-23', itens_centavos: 1500 }] };
  const r = metricasDoPeriodo(entrada, '2026-11-23', '2026-11-23', 'America/Sao_Paulo');
  assert.equal(r.ticket_medio_limpo_cents, 10000);
  assert.equal(r.estornos_retroativos_cents, 1500);
});
let server, base;
before(async () => {
  installMemoryBackend({
    empresas: [dados.empresa], profissionais: dados.profissionais, comandos: dados.comandos,
    comando_itens: dados.comandoItens, agendamentos: dados.agendamentos
  });
  setIdentityStore(createMemoryIdentityStore({
    app_users: [{ id: U, email: 'admin@example.invalid', ativo: true }],
    empresa_memberships: [{ id: E, empresa_id: E, user_id: U, status: 'ativo', role: 'admin' }]
  }));
  setAuthProvider({ async getUser() { return { id: U, email: 'admin@example.invalid' }; } });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port + '/api';
});
after(async () => { if (server) await new Promise(resolve => server.close(resolve)); });
test('Painel, Cockpit e Desempenho retornam contrato idêntico e exigem sessão', async () => {
  const resultados = [];
  for (const rota of ['/painel/metricas', '/cockpit', '/desempenho/metricas']) {
    const url = base + rota + '?start_date=2026-11-23&end_date=2026-11-24';
    assert.equal((await fetch(url)).status, 401);
    const resposta = await fetch(url, { headers: { authorization: 'Bearer h.admin.s' } });
    assert.equal(resposta.status, 200);
    resultados.push((await resposta.json()).data);
  }
  assert.deepEqual(resultados[0], resultados[1]);
  assert.deepEqual(resultados[1], resultados[2]);
  setIdentityStore(createMemoryIdentityStore({
    app_users: [{ id: U, email: 'recepcao@example.invalid', ativo: true }],
    empresa_memberships: [{ id: E, empresa_id: E, user_id: U, status: 'ativo', role: 'recepcao' }]
  }));
  for (const rota of ['/painel/metricas', '/cockpit', '/desempenho/metricas']) {
    const resposta = await fetch(base + rota + '?start_date=2026-11-23&end_date=2026-11-24', { headers: { authorization: 'Bearer h.recepcao.s' } });
    assert.equal(resposta.status, 403);
  }
});
