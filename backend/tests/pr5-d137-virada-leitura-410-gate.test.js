// PR 5 da saída App Barber (D-137, zero migration): virada de leitura do saldo da equipe para o ledger,
// 410 no POST legado de pagamento e estorno de comanda refletido no ledger (partner_quota negativa e
// tip_reversal da 045) na mesma transação do estorno. Relógio e fixtures fixos; valores à mão.
const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'fixture-local';

const { app } = require('../src/app');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { setAuthProvider } = require('../src/auth/provider');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { MemoryFlowStore } = require('../src/repositories/FlowStore');
const { configurarFluxoFinanceiro } = require('../src/services/configurarFluxoFinanceiro');
const clock = require('../src/config/clock');

// 2026-12-15 15:00 UTC = 12:00 em São Paulo; as comandas são de hoje (o estorno aceita só o dia).
const NOW = Date.parse('2026-12-15T15:00:00Z');
const HOJE = '2026-12-15';
const E = randomUUID();
const EB = randomUUID();
const U = randomUUID();
const UB1 = randomUUID();
const UB2 = randomUUID();
const P1 = randomUUID();
const AG_HISTORICA = randomUUID();
const P2 = randomUUID();
const PB = randomUUID();
const C1 = randomUUID(); // depois do Hotfix H: comissão e gorjeta no ledger
const C2 = randomUUID(); // antes do Hotfix H: gorjeta só no legado (absorvida pela abertura)
const CB = randomUUID(); // empresa B, duas unidades ativas
const I1 = randomUUID();
const I2 = randomUUID();
const IB = randomUUID();
const G1 = randomUUID();
const G2 = randomUUID();
const T1 = randomUUID(); // order_tips de C1: origem da linha de gorjeta no ledger
const users = { admin: randomUUID(), adminB: randomUUID(), gestorSelf: randomUUID(), recepcao: randomUUID(), prof1: randomUUID() };

// Ledger (unidade U), à mão:
//   P1 = eco-comm C1/I1 4000 + order-tip close-tip C1/G1 1000          = 5000
//   P2 = opening_balance 2500 (absorve C2: comissão 2000 + gorjeta 500)  = 2500
// Legado de P1 (só histórico): 4000 + 1000 − vale 1500 = 3500 (diferente do ledger de propósito).
// Estorno total de C1 → P1: −4000 (partner_quota, ref. eco-comm) −1000 (tip_reversal, ref. tip_exempt) = 0.
// Estorno total de C2 → P2: −2000 (partner_quota, sem ref.) −500 (tip_exempt negativa, sem ref.)      = 0.
let server;
let base;
let flowStore;
let banco;

async function req(path, { actor, method = 'GET', body, unidade } = {}) {
  const r = await fetch(base + path, {
    method,
    headers: {
      ...(actor ? { authorization: `Bearer h.${actor}.s` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(unidade ? { 'x-unidade-id': unidade } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: r.status, json: await r.json() };
}
const ledger = pid => (flowStore.state.professional_wallet_ledger || []).filter(r => r.professional_id === pid);
const soma = pid => ledger(pid).reduce((t, r) => t + BigInt(r.net_cents), 0n);
const conta = pid => flowStore.state.professional_wallet_accounts.find(a => a.professional_id === pid);
const MOTIVO = { motivoCodigo: 'erro_lancamento', motivo: 'Lançamento em duplicidade no balcão' };
const estornar = (cid, key, actor = 'admin', unidade) => req(`/api/comandas/${cid}/estorno`, {
  actor, method: 'POST', body: { ...MOTIVO, tipo: 'total', idempotencyKey: key }, unidade
});
const saldoRelatorio = async (pid, actor = 'admin') => {
  const r = await req(`/api/relatorios/meus-ganhos?mes=2026-12&profissionalId=${pid}`, { actor });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json.data.saldo;
};
const linha = (key, pid, cls, cents, source_type, source_id) => ({
  id: randomUUID(), empresa_id: E, unidade_id: U, professional_id: pid, source_type, source_id, reference_ledger_id: null,
  settlement_batch_id: null, gross_cents: String(cents), gateway_fee_cents: '0', supply_cost_cents: '0', net_cents: String(cents),
  balance_after_cents: String(cents), status: 'posted', tax_classification: cls, idempotency_key: key, created_at: `${HOJE}T13:00:00Z`
});
const contaDe = (pid, disponivel) => ({
  id: randomUUID(), empresa_id: E, unidade_id: U, professional_id: pid, available_balance_cents: String(disponivel),
  pending_balance_cents: '0', open_vales_balance_cents: '0', min_guarantee_monthly_cents: '0', max_advance_pct: 80,
  tax_regime: 'salao_parceiro_cnpj', updated_at: `${HOJE}T13:00:00Z`
});

before(async () => {
  clock.definirRelogio(() => new Date(NOW));
  setAuthProvider({ async getUser(token) { const id = users[token.split('.')[1]]; assert.ok(id); return { id }; } });
  const mRec = randomUUID();
  const mProf = randomUUID();
  const memberships = [
    { id: randomUUID(), empresa_id: E, user_id: users.admin, role: 'admin', status: 'ativo' },
    { id: randomUUID(), empresa_id: EB, user_id: users.adminB, role: 'admin', status: 'ativo' },
    { id: randomUUID(), empresa_id: E, user_id: users.gestorSelf, role: 'gestor', profissional_id: P1, status: 'ativo' },
    { id: mRec, empresa_id: E, user_id: users.recepcao, role: 'recepcao', status: 'ativo' },
    { id: mProf, empresa_id: E, user_id: users.prof1, role: 'profissional', profissional_id: P1, status: 'ativo' }
  ];
  const unidades = [
    { id: U, empresa_id: E, nome: 'Matriz', ativo: true },
    { id: UB1, empresa_id: EB, nome: 'B1', ativo: true }, { id: UB2, empresa_id: EB, nome: 'B2', ativo: true }
  ];
  setIdentityStore(createMemoryIdentityStore({
    app_users: Object.values(users).map(id => ({ id, ativo: true })),
    empresas: [{ id: E, nome: 'Salao A' }, { id: EB, nome: 'Salao B' }],
    unidades,
    empresa_memberships: memberships,
    membership_units: [{ membership_id: mRec, unit_id: U }, { membership_id: mProf, unit_id: U }]
  }));
  const profissionais = [
    { id: P1, empresa_id: E, nome: 'Ana', ativo: true }, { id: P2, empresa_id: E, nome: 'Bruno', ativo: true },
    { id: PB, empresa_id: EB, nome: 'Duda', ativo: true }
  ];
  const cmd = (id, empresa_id, total, comissao, gorjeta) => ({
    id, empresa_id, data: HOJE, hora: '10:00', status: 'fechado', servicos_liquidos_centavos: total, itens_liquidos_centavos: total,
    ...(id === C2 ? { snapshot: { request: { raw: { agendamentoId: AG_HISTORICA } } } } : {}),
    gorjeta_bruta_centavos: gorjeta, total_gorjeta_liquida_centavos: gorjeta, total_recebido_centavos: total + gorjeta,
    total_comissao_centavos: comissao, receita_empresa_centavos: total - comissao
  });
  const servico = (id, comando_id, empresa_id, pid, valor, comissao) => ({
    id, comando_id, empresa_id, tipo: 'servico', profissional_id: pid, quantidade: 1, descricao: 'Corte', valor_liquido_centavos: valor,
    total_venda_centavos: valor, comissao_centavos: comissao, receita_empresa_centavos: valor - comissao, taxa_item_centavos: 0, total_custo_centavos: 0
  });
  const gorjeta = (id, comando_id, pid, v) => ({ id, comando_id, empresa_id: E, profissional_id: pid, valor_bruto_centavos: v, valor_liquido_centavos: v, taxa_centavos: 0 });
  const pag = (comando_id, empresa_id, v) => ({ id: randomUUID(), comando_id, empresa_id, forma_code: 'pix', valor_centavos: v, taxa_total_centavos: 0 });
  const mov = (comando_id, empresa_id, v) => ({ id: randomUUID(), comando_id, empresa_id, data: HOJE, tipo: 'entrada_pagamento', forma_code: 'pix', valor_centavos: v });
  banco = installMemoryBackend({
    empresas: [{ id: E, nome: 'Salao A' }, { id: EB, nome: 'Salao B' }],
    unidades, profissionais, produtos: [], clientes: [], formas_pagamento: [],
    comandos: [cmd(C1, E, 10000, 4000, 1000), cmd(C2, E, 5000, 2000, 500), cmd(CB, EB, 3000, 1000, 0)],
    agendamentos: [{ id: AG_HISTORICA, empresa_id: E, unidade_id: U, data: HOJE, status: 'concluido', profissional_id: P2 }],
    comando_itens: [servico(I1, C1, E, P1, 10000, 4000), servico(I2, C2, E, P2, 5000, 2000), servico(IB, CB, EB, PB, 3000, 1000)],
    comando_gorjetas: [gorjeta(G1, C1, P1, 1000), gorjeta(G2, C2, P2, 500)],
    comando_pagamentos: [pag(C1, E, 11000), pag(C2, E, 5500), pag(CB, EB, 3000)],
    caixa_movimentos: [mov(C1, E, 11000), mov(C2, E, 5500), mov(CB, EB, 3000)],
    comissao_pagamentos: [{ id: randomUUID(), empresa_id: E, profissional_id: P1, tipo: 'vale', valor_centavos: 1500, data: HOJE, referencia_mes: null, idempotency_key: 'hist-vale' }]
  });
  const tipKey = `close-tip:${C1}:${G1}`;
  flowStore = new MemoryFlowStore({
    empresas: [{ id: E }, { id: EB }],
    unidades,
    empresa_memberships: memberships.map(({ empresa_id, user_id }) => ({ empresa_id, user_id })),
    profissionais,
    comandos: [{ id: C1, empresa_id: E, data: HOJE, hora: '10:00', tips_total_cents: '1000' }],
    comando_itens: [servico(I1, C1, E, P1, 10000, 4000)],
    order_tips: [{ id: T1, empresa_id: E, unidade_id: U, order_id: C1, professional_id: P1, amount_cents: '1000', tax_classification: 'tip_exempt', idempotency_key: tipKey, created_at: `${HOJE}T13:00:00Z` }],
    professional_wallet_accounts: [contaDe(P1, 5000), contaDe(P2, 2500)],
    professional_wallet_ledger: [
      linha(`eco-comm:${C1}:${I1}`, P1, 'partner_quota', 4000, 'comando_item', I1),
      linha(`order-tip/${tipKey}`, P1, 'tip_exempt', 1000, 'order_tip', T1),
      linha('opening:corte', P2, 'opening_balance', 2500, 'opening_balance', 'corte-2026-12')
    ],
    professional_settlement_batches: [],
    cash_flow_ledger: []
  }, () => NOW);
  configurarFluxoFinanceiro(app, { store: flowStore, clock: () => NOW });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  if (server) await new Promise(r => server.close(r));
  delete app.locals.onda05;
  delete app.locals.saasBusiness;
  clock.definirRelogio(null);
  setIdentityStore(null);
  setAuthProvider(null);
});

test('POST /comissoes/pagamentos legado → 410 depois do RBAC, sem gravar; GET segue como histórico', async () => {
  const antes = banco.comissao_pagamentos.length;
  const body = { profissionalId: P1, tipo: 'pagamento', valorCentavos: 1000, idempotencyKey: 'pr5-legado' };
  const r = await req('/api/comissoes/pagamentos', { actor: 'admin', method: 'POST', body });
  assert.equal(r.status, 410);
  assert.equal(r.json.error.code, 'LEGACY_PAYMENT_GONE');
  assert.equal((await req('/api/comissoes/pagamentos', { method: 'POST', body })).status, 401);
  assert.equal((await req('/api/comissoes/pagamentos', { actor: 'recepcao', method: 'POST', body })).status, 403);
  assert.equal(banco.comissao_pagamentos.length, antes);
  const hist = await req(`/api/comissoes/pagamentos?profissionalId=${P1}`, { actor: 'admin' });
  assert.equal(hist.status, 200);
  assert.equal(hist.json.data.saldoCentavos, 3500, 'histórico legado: 4000 + 1000 − vale 1500');
});

test('leitor L1 (/relatorios/meus-ganhos) devolve o SUM(net_cents) do ledger, não o legado', async () => {
  assert.deepEqual(await saldoRelatorio(P1), { saldoCentavos: 5000, fonte: 'ledger' });
  assert.deepEqual(await saldoRelatorio(P1, 'prof1'), { saldoCentavos: 5000, fonte: 'ledger' }, 'o próprio profissional vê o mesmo centavo');
  assert.deepEqual(await saldoRelatorio(P2), { saldoCentavos: 2500, fonte: 'ledger' });
  const visao = await req('/api/metas/visao?mes=2026-12', { actor: 'admin' });
  assert.equal(visao.status, 200);
  assert.equal(Number(visao.json.data.linhas.find(l => l.profissional_id === P1).liquido_centavos), 5000, 'L3 igual ao L1');
});

test('estorno total de comanda pós-Hotfix H: partner_quota negativa e tip_reversal com referência, atômicos e idempotentes', async () => {
  const r = await estornar(C1, 'pr5-est-c1');
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const comissao = ledger(P1).find(l => l.idempotency_key.startsWith('estorno-comm:'));
  const tip = ledger(P1).find(l => l.idempotency_key.startsWith('estorno-tip:'));
  const original = k => ledger(P1).find(l => l.idempotency_key === k).id;
  assert.deepEqual([comissao.tax_classification, comissao.net_cents, comissao.reference_ledger_id], ['partner_quota', '-4000', original(`eco-comm:${C1}:${I1}`)]);
  assert.deepEqual([tip.tax_classification, tip.net_cents, tip.reference_ledger_id], ['tip_reversal', '-1000', original(`order-tip/close-tip:${C1}:${G1}`)]);
  assert.equal(soma(P1), 0n);
  assert.equal(conta(P1).available_balance_cents, '0');
  assert.deepEqual(await saldoRelatorio(P1), { saldoCentavos: 0, fonte: 'ledger' });
  // Replay do mesmo estorno: nenhuma linha nova no ledger nem evento novo.
  const n = ledger(P1).length;
  const rep = await estornar(C1, 'pr5-est-c1');
  assert.equal(rep.status, 200);
  assert.equal(ledger(P1).length, n);
  const eventos = flowStore.state.domain_events.filter(e => e.event_type === 'equipe.estorno_comanda_lancado');
  assert.equal(eventos.length, 1);
  assert.deepEqual(Object.keys(eventos[0].payload_json).sort(), ['comando_id', 'estorno_id', 'ledger_ids', 'total_cents']);
  assert.deepEqual([eventos[0].payload_json.comando_id, eventos[0].payload_json.total_cents], [C1, '-5000']);
  assert.equal(JSON.stringify(flowStore.state.domain_events).includes(MOTIVO.motivo), false, 'sem texto livre no outbox');
  // Legado preservado (dual-write mantido): estorno da gorjeta ligado à comando_gorjetas (FK da 009).
  const eg = banco.comanda_estorno_gorjetas.find(g => g.comando_id === C1);
  assert.deepEqual([eg.comando_gorjeta_id, eg.valor_liquido_centavos], [G1, 1000]);
});

test('extrato do colaborador: cada linha diz serviço, comanda e motivo do estorno; a soma fecha com o saldo', async () => {
  const r = await req(`/api/contas/colaborador/eu?inicio=${HOJE.slice(0, 7)}-01&fim=${HOJE}`, { actor: 'prof1' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const { entries, resumo, account, saldo_anterior_cents, saldo_final_cents } = r.json.data;
  const comanda = { comanda_id: C1, comanda_data: HOJE, comanda_hora: '10:00' };
  const linhas = Object.fromEntries(entries.map(e => [e.source_type, [e.net_cents, e.dia, e.origem]]));
  assert.deepEqual(linhas, {
    comando_item: ['4000', HOJE, { descricao: 'Corte', ...comanda, motivo_codigo: null }],
    order_tip: ['1000', HOJE, { descricao: null, ...comanda, motivo_codigo: null }],
    comanda_estorno_item: ['-4000', HOJE, { descricao: 'Corte', ...comanda, motivo_codigo: 'erro_lancamento' }],
    comanda_estorno_gorjeta: ['-1000', HOJE, { descricao: null, ...comanda, motivo_codigo: 'erro_lancamento' }]
  });
  assert.deepEqual([saldo_anterior_cents, saldo_final_cents, account.available_balance_cents], ['0', '0', '0']);
  assert.equal(entries.reduce((t, e) => t + BigInt(e.net_cents), BigInt(saldo_anterior_cents)), BigInt(saldo_final_cents));
  // Sintético = analítico: cada grupo é a soma das próprias linhas, e os grupos fecham com o saldo.
  assert.deepEqual(resumo, [
    { grupo: 'comissoes', total_cents: '4000', quantidade: 1 }, { grupo: 'gorjetas', total_cents: '1000', quantidade: 1 },
    { grupo: 'estornos', total_cents: '-5000', quantidade: 2 }
  ]);
  for (const g of resumo) {
    const linhasDoGrupo = entries.filter(e => e.grupo === g.grupo);
    assert.deepEqual([linhasDoGrupo.length, String(linhasDoGrupo.reduce((t, e) => t + BigInt(e.net_cents), 0n))], [g.quantidade, g.total_cents]);
  }
  assert.equal(JSON.stringify(r.json).includes(MOTIVO.motivo), false, 'texto livre do motivo não vai para o extrato');
});

test('estorno de comanda histórica (gorjeta só no legado): compensa sem referência e não quebra a 009', async () => {
  const r = await estornar(C2, 'pr5-est-c2');
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const novas = ledger(P2).filter(l => l.idempotency_key.startsWith('estorno-'));
  assert.deepEqual(novas.map(l => [l.tax_classification, l.net_cents, l.reference_ledger_id]).sort(),
    [['partner_quota', '-2000', null], ['tip_exempt', '-500', null]].sort());
  assert.equal(soma(P2), 0n, 'abertura 2500 − 2000 − 500');
  assert.equal(conta(P2).available_balance_cents, '0');
  assert.equal(banco.comanda_estorno_gorjetas.find(g => g.comando_id === C2).comando_gorjeta_id, G2);
  // Owner 15/12: a tip_exempt negativa usa chave determinística pela linha do estorno; replay não estorna em dobro.
  const tipLegado = novas.find(l => l.tax_classification === 'tip_exempt');
  const linhaEstorno = banco.comanda_estorno_gorjetas.find(g => g.comando_id === C2);
  assert.equal(tipLegado.idempotency_key, `estorno-tip:${r.json.data.estornoId}:${linhaEstorno.id}`);
  const n = ledger(P2).length;
  const rep = await estornar(C2, 'pr5-est-c2');
  assert.equal(rep.status, 200);
  assert.equal(ledger(P2).length, n, 'replay do estorno histórico não duplica');
  assert.equal(soma(P2), 0n);
  // Segundo estorno total da mesma comanda (outra chave) é recusado pela RPC: nenhuma linha nova.
  const outro = await estornar(C2, 'pr5-est-c2-b');
  assert.ok(outro.status >= 400, JSON.stringify(outro.json));
  assert.equal(ledger(P2).length, n);
});

test('estorno: RBAC, próprio dinheiro, isolamento e origem exigida antes da RPC', async () => {
  const estornosAntes = (banco.comanda_estornos || []).length;
  const ledgerAntes = flowStore.state.professional_wallet_ledger.length;
  assert.equal((await estornar(C1, 'pr5-x1', null)).status, 401);
  assert.equal((await estornar(C1, 'pr5-x2', 'recepcao')).status, 403);
  const proprio = await estornar(C1, 'pr5-x3', 'gestorSelf');
  assert.deepEqual([proprio.status, proprio.json.error.code], [403, 'OWN_MONEY_FORBIDDEN']);
  assert.equal((await estornar(C1, 'pr5-x4', 'adminB', UB1)).status, 404, 'comanda de outra empresa');
  const semUnidade = await estornar(CB, 'pr5-x5', 'adminB');
  assert.deepEqual([semUnidade.status, semUnidade.json.error.code], [409, 'COMANDA_UNIDADE_INDETERMINADA'], 'comanda sem origem comprovada');
  assert.equal((banco.comanda_estornos || []).length, estornosAntes);
  assert.equal(flowStore.state.professional_wallet_ledger.length, ledgerAntes);
});
