// D-137 — paridade do saldo da equipe ("quanto devo ao profissional") entre os 4 leitores.
// Mesma empresa, mesma unidade, mesma profissional, mesmos dados; quatro respostas:
//   L1 GET /api/relatorios/meus-ganhos  -> data.saldo.saldoCentavos   (legado: comando_* + comissao_pagamentos)
//   L2 computeGanhosLinhas (motor puro) -> saldo.saldoCentavos        (legado, mesmo motor do L1)
//   L3 GET /api/metas/visao             -> linhas[].liquido_centavos  (ledger M16)
//   L4 carregarAlertasFinanceiros       -> passivo_repasse            (ledger M16)
//
// Modo padrão (CI atual): prova que o cenário é reproduzível e que a divergência legado × ledger
// existe e tem o tamanho calculado à mão. Modo alvo (D137_ENFORCE_PARITY=1): exige que os 4
// leitores devolvam SUM(net_cents) do ledger; hoje FALHA de propósito e vira o padrão no PR 5.
//
// Relógio fixo: 2026-12-12 15:00Z (12h em America/Sao_Paulo).
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { env } = require('../src/config/env');
const clock = require('../src/config/clock');
const { app } = require('../src/app');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { createAppError } = require('../src/errors');
const { MemoryFlowStore } = require('../src/repositories/FlowStore');
const { configurarFluxoFinanceiro } = require('../src/services/configurarFluxoFinanceiro');
const { computeGanhosLinhas } = require('../src/engines/insights/ganhosLinhas');
const { carregarAlertasFinanceiros } = require('../src/services/alertasFinanceiros');

const ENFORCE = process.env.D137_ENFORCE_PARITY === '1';
const AGORA = new Date('2026-12-12T15:00:00Z');
const HOJE = '2026-12-12';
const MES = '2026-12';
const A = env.DEFAULT_EMPRESA_ID;
const B = 'e0000000-0000-4000-8000-0000000d137b';
const UNIT = 'f0000000-0000-4000-8000-0000000d1371';
const UNIT_B = 'f0000000-0000-4000-8000-0000000d137b';
const ANA = 'a0000000-0000-4000-8000-0000000d1371';
const ANA_B = 'a0000000-0000-4000-8000-0000000d137b';
const ADMIN = 'c0000000-0000-4000-8000-0000000d1371';
const CORTE = 'b0000000-0000-4000-8000-0000000d1371';
const PLANO = 'f0000000-0000-4000-8000-0000000d137f';
const V1 = 'c1000000-0000-4000-8000-0000000d1371';
const V2 = 'c1000000-0000-4000-8000-0000000d1372';
const V3 = 'c1000000-0000-4000-8000-0000000d1373';
const tokens = { 'h.admin.a': ADMIN };

// ---- Cenário (centavos inteiros, calculado à mão) --------------------------------------------
// V1 2026-11-20, ANTES do Hotfix H: corte 6000 × 40% = 2400 de cota-parte; gorjeta líquida 1000.
//    Só o legado sabe dela (o ledger de produção nunca recebeu vendas sem a 2ª chamada).
// V2 2026-12-12, DEPOIS do Hotfix H: corte 6000 × 40% = 2400; gorjeta líquida 500.
//    Está no legado e no ledger (partner_quota 2400 + tip_exempt 500).
// V3 2026-10-15: atendimento coberto pelo plano fixo_por_uso (1500 por uso). Ciclo 10/01–10/31
//    pago no Pix em 10/01; liberado após o fim do ciclo. Só o legado soma (D-044/045).
// comissao_pagamentos (legado): vale 1000 em 11/25 e pagamento 2000 em 11/30.
//
// Legado = (2400 + 1000) + (2400 + 500) + 1500 − (1000 + 2000) = 4800
// Ledger = 2400 + 500                                            = 2900
// Diferença ledger − legado                                      = −1900
const ESPERADO_LEGADO = 4800;
const ESPERADO_LEDGER = 2900;

const formas = [{ code: 'pix', empresa_id: A, label: 'Pix', ativo: true, taxa_pct: 0, taxa_fixa_centavos: 0, dias_recebimento: 0 }];
const comandos = [
  { id: V1, empresa_id: A, data: '2026-11-20', hora: '10:00', status: 'fechado', cliente_id: null, total_recebido_centavos: 7000 },
  { id: V2, empresa_id: A, data: HOJE, hora: '11:00', status: 'fechado', cliente_id: null, total_recebido_centavos: 6500 },
  { id: V3, empresa_id: A, data: '2026-10-15', hora: '09:00', status: 'fechado', cliente_id: null, total_recebido_centavos: 0 }
];
const item = (id, comando, comissao, valor) => ({ id, empresa_id: A, comando_id: comando, tipo: 'servico', servico_id: CORTE, profissional_id: ANA,
  quantidade: 1, valor_liquido_centavos: valor, comissao_centavos: comissao, comissao_pct: 40, receita_empresa_centavos: valor - comissao });
const comandoItens = [item('i-v1', V1, 2400, 6000), item('i-v2', V2, 2400, 6000), item('i-v3', V3, 0, 0)];
const gorjetas = [
  { id: 'g-v1', empresa_id: A, comando_id: V1, profissional_id: ANA, valor_bruto_centavos: 1000, taxa_centavos: 0, valor_liquido_centavos: 1000 },
  { id: 'g-v2', empresa_id: A, comando_id: V2, profissional_id: ANA, valor_bruto_centavos: 500, taxa_centavos: 0, valor_liquido_centavos: 500 }
];
const pagamentos = [
  { id: 'p-vale', empresa_id: A, profissional_id: ANA, tipo: 'vale', valor_centavos: 1000, data: '2026-11-25' },
  { id: 'p-pag', empresa_id: A, profissional_id: ANA, tipo: 'pagamento', valor_centavos: 2000, data: '2026-11-30' }
];
const assinatura = {
  planos: [{ id: PLANO, empresa_id: A, nome: 'Fixo', preco_centavos: 8000, periodicidade: 'mensal', comissao_regra: 'fixo_por_uso', comissao_fixa_centavos: 1500 }],
  assinaturas: [{ id: 's-d137', empresa_id: A, plano_id: PLANO, cliente_id: 'cli-d137', inicio: '2026-10-01', status: 'ativa' }],
  cobrancas: [{ id: 'k-d137', empresa_id: A, assinatura_id: 's-d137', ciclo_inicio: '2026-10-01', valor_centavos: 8000, estado: 'paga', pago_em: '2026-10-01', forma: 'pix' }],
  usos: [{ id: 'u-d137', empresa_id: A, assinatura_id: 's-d137', ciclo_inicio: '2026-10-01', tipo: 'coberto', profissional_id: ANA, comando_item_id: 'i-v3', servico_id: CORTE, valor_tabela_centavos: 6000 }],
  usosEstornos: [],
  formasPagamento: formas,
  hoje: HOJE
};
const ledgerRow = (key, cls, cents, empresa = A, unidade = UNIT, prof = ANA) => ({
  id: `l-${key}`, empresa_id: empresa, unidade_id: unidade, professional_id: prof, source_type: cls === 'tip_exempt' ? 'order_tip' : 'comando_item',
  source_id: key, reference_ledger_id: null, gross_cents: String(cents), gateway_fee_cents: '0', supply_cost_cents: '0', net_cents: String(cents),
  balance_after_cents: '0', status: 'posted', tax_classification: cls, idempotency_key: key, created_at: `${HOJE}T14:00:00Z`
});

let server;
let base;
let flow;

async function get(url) {
  const r = await fetch(base + url, { headers: { authorization: 'Bearer h.admin.a' } });
  const raw = await r.text();
  return { status: r.status, data: JSON.parse(raw), raw };
}

before(async () => {
  clock.definirRelogio(() => AGORA);
  setIdentityStore(createMemoryIdentityStore({
    app_users: [{ id: ADMIN, email: 'admin@d137.test', nome: 'Admin', ativo: true }],
    unidades: [{ id: UNIT, empresa_id: A, nome: 'Matriz', ativo: true }],
    empresa_memberships: [{ id: 'm-d137', empresa_id: A, user_id: ADMIN, role: 'admin', status: 'ativo' }],
    membership_units: [{ membership_id: 'm-d137', unit_id: UNIT }]
  }));
  setAuthProvider({ async getUser(t) { if (!tokens[t]) throw createAppError('UNAUTHENTICATED', 'Credencial ausente ou invalida.', 401); return { id: tokens[t] }; } });
  installMemoryBackend({
    empresas: [{ id: A, nome: 'Salão D-137' }, { id: B, nome: 'Outro salão' }],
    unidades: [{ id: UNIT, empresa_id: A, nome: 'Matriz', ativo: true }],
    profissionais: [{ id: ANA, empresa_id: A, nome: 'Ana', ativo: true, overrides: {} }, { id: ANA_B, empresa_id: B, nome: 'Ana B', ativo: true, overrides: {} }],
    servicos: [{ id: CORTE, empresa_id: A, nome: 'Corte', valor_centavos: 6000, duracao_min: 30, comissao_pct: 40, ativo: true }],
    formas_pagamento: formas,
    comandos, comando_itens: comandoItens, comando_gorjetas: gorjetas, comissao_pagamentos: pagamentos,
    assinatura_planos: assinatura.planos, assinaturas: assinatura.assinaturas, assinatura_cobrancas: assinatura.cobrancas,
    assinatura_usos: assinatura.usos, assinatura_usos_estornos: []
  });
  flow = new MemoryFlowStore({
    empresas: [{ id: A }, { id: B }],
    unidades: [{ id: UNIT, empresa_id: A, ativo: true }, { id: UNIT_B, empresa_id: B, ativo: true }],
    profissionais: [{ id: ANA, empresa_id: A, nome: 'Ana', ativo: true }, { id: ANA_B, empresa_id: B, nome: 'Ana B', ativo: true }],
    professional_wallet_accounts: [
      { id: 'acc-d137', empresa_id: A, unidade_id: UNIT, professional_id: ANA, available_balance_cents: String(ESPERADO_LEDGER), pending_balance_cents: '0',
        open_vales_balance_cents: '0', min_guarantee_monthly_cents: '0', max_advance_pct: 80, tax_regime: 'salao_parceiro_cnpj', updated_at: `${HOJE}T14:00:00Z` },
      { id: 'acc-d137-b', empresa_id: B, unidade_id: UNIT_B, professional_id: ANA_B, available_balance_cents: '99999', pending_balance_cents: '0',
        open_vales_balance_cents: '0', min_guarantee_monthly_cents: '0', max_advance_pct: 80, tax_regime: 'salao_parceiro_cnpj', updated_at: `${HOJE}T14:00:00Z` }
    ],
    // V2 pelo Hotfix H (mesmas chaves do fechamento) + ruído de OUTRA empresa que não pode vazar.
    professional_wallet_ledger: [
      ledgerRow(`eco-comm:${V2}:i-v2`, 'partner_quota', 2400),
      ledgerRow(`order-tip/close-tip:${V2}:g-v2`, 'tip_exempt', 500),
      ledgerRow('ruido-b', 'partner_quota', 99999, B, UNIT_B, ANA_B)
    ]
  }, () => AGORA.getTime());
  configurarFluxoFinanceiro(app, { store: flow, clock: () => AGORA.getTime() });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  if (server) await new Promise(r => server.close(r));
  delete app.locals.onda05;
  delete app.locals.saasBusiness;
  clock.definirRelogio(null);
  setIdentityStore(null);
  setAuthProvider(null);
});

async function lerOsQuatro() {
  const rel = await get(`/relatorios/meus-ganhos?mes=${MES}&profissionalId=${ANA}`);
  assert.equal(rel.status, 200, rel.raw);
  const L1 = Number(rel.data.data.saldo.saldoCentavos);
  const L2 = Number(computeGanhosLinhas({ comandos, comandoItens, gorjetas, estornos: [], estornoItens: [], estornoGorjetas: [], pagamentos, assinatura, profissionalId: ANA, mes: MES }).saldo.saldoCentavos);
  const visao = await get(`/metas/visao?mes=${MES}`);
  assert.equal(visao.status, 200, visao.raw);
  const linha = visao.data.data.linhas.find(l => l.profissional_id === ANA);
  assert.ok(linha, 'Ana na visão');
  const L3 = Number(linha.liquido_centavos);
  const alertas = await carregarAlertasFinanceiros(flow, { empresa_id: A, unidade_id: UNIT }, { agora: AGORA.getTime(), verFiadoCashback: false, verRepasse: true });
  const L4 = Number((alertas.passivo_repasse.top.find(t => t.professional_id === ANA) || {}).available_balance_cents || 0);
  const ledger = (flow.state.professional_wallet_ledger || []).filter(l => l.empresa_id === A && l.unidade_id === UNIT && l.professional_id === ANA)
    .reduce((s, l) => s + Number(l.net_cents), 0);
  return { L1_relatorios: L1, L2_ganhosLinhas: L2, L3_metasVisao: L3, L4_alertasFinanceiros: L4, ledger, alertas };
}

test('D137-01 cenário reproduzível: fixture isolada por empresa/unidade e valores do ledger à mão', async () => {
  const r = await lerOsQuatro();
  assert.equal(r.ledger, ESPERADO_LEDGER);
  // Isolamento: os 99999 da empresa B não entram no passivo nem na visão da empresa A.
  assert.equal(r.alertas.passivo_repasse.total_centavos, String(ESPERADO_LEDGER));
  assert.equal(r.alertas.passivo_repasse.total_profissionais, 1);
});

test(ENFORCE
  ? 'D137-02 [ALVO] os 4 leitores devolvem SUM(net_cents) do ledger'
  : 'D137-02 [CI] divergência legado × ledger detectada e do tamanho calculado à mão', async () => {
  const r = await lerOsQuatro();
  const leitores = { L1_relatorios: r.L1_relatorios, L2_ganhosLinhas: r.L2_ganhosLinhas, L3_metasVisao: r.L3_metasVisao, L4_alertasFinanceiros: r.L4_alertasFinanceiros };
  console.log(`# D-137 saldos (centavos): ${JSON.stringify(leitores)} ledger=${r.ledger}`);
  if (ENFORCE) {
    for (const [nome, valor] of Object.entries(leitores)) assert.equal(valor, r.ledger, `${nome}=${valor} ≠ ledger=${r.ledger}`);
    return;
  }
  // Fotografia de hoje: dois grupos internamente coerentes que não batem entre si.
  assert.equal(r.L1_relatorios, ESPERADO_LEGADO);
  assert.equal(r.L2_ganhosLinhas, ESPERADO_LEGADO);
  assert.equal(r.L3_metasVisao, ESPERADO_LEDGER);
  assert.equal(r.L4_alertasFinanceiros, ESPERADO_LEDGER);
  assert.equal(r.ledger - r.L1_relatorios, -1900);
});
