// PR 6 da saída App Barber (M16, zero migration): tela "Pagar a equipe" e liberação dos pagamentos D-137.
// Prova (1) o plano somente leitura GET /contas/equipe/lotes (exceções, total do lote vindo do servidor,
// próprio dinheiro, isolamento e RBAC), (2) os fluxos que a tela dispara — fechar semana, pagar 1 pessoa,
// pagar a equipe, estornar lote — com as chaves determinísticas da UI e (3) os contratos estáticos da PWA:
// assets modulares registrados, CSP sem inline, nenhum POST legado e rótulo histórico em Ganhos.
// Relógio e fixtures fixos; valores à mão.
const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { readFileSync, readdirSync, statSync } = require('node:fs');
const { join, resolve } = require('node:path');

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'fixture-local';
// Trava operacional ligada no preparo (auditoria #210); o controle negativo desliga e religa no PR 6.
process.env.EQUIPE_PAGAMENTOS_LIBERADOS = 'true';
process.env.APP_TIMEZONE = 'America/Sao_Paulo';

const { app } = require('../src/app');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { setAuthProvider } = require('../src/auth/provider');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { MemoryFlowStore } = require('../src/repositories/FlowStore');
const { configurarFluxoFinanceiro } = require('../src/services/configurarFluxoFinanceiro');
const clock = require('../src/config/clock');

const ROOT = resolve(__dirname, '../..');
const BUSINESS = join(ROOT, 'apps/business');
const ler = rel => readFileSync(join(ROOT, rel), 'utf8');

// 2026-07-15 (quarta) 15:00 UTC = 12:00 em São Paulo. Semana fechada (domingo a sábado anterior): 05–11/07.
const NOW = Date.parse('2026-07-15T15:00:00Z');
const INICIO = '2026-07-05';
const FIM = '2026-07-11';
const E1 = randomUUID();
const E2 = randomUUID();
const U1 = randomUUID();
const U2 = randomUUID();
const ANA = randomUUID();
const BRUNO = randomUUID();
const CAIO = randomUUID();
const EVA = randomUUID();
const DUDA = randomUUID();
const users = { admin: randomUUID(), adminB: randomUUID(), gestorSelf: randomUUID(), recepcao: randomUUID(), prof1: randomUUID() };

let server;
let base;
let flowStore;
let estadoInicial;

async function req(path, { actor, method = 'GET', body } = {}) {
  const r = await fetch(base + path, {
    method,
    headers: { ...(actor ? { authorization: `Bearer h.${actor}.s` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: r.status, json: await r.json() };
}
const entrada = (pid, cls, net, dia, key) => ({
  id: randomUUID(), empresa_id: E1, unidade_id: U1, professional_id: pid, source_type: 'fixture', source_id: randomUUID(),
  reference_ledger_id: null, settlement_batch_id: null, gross_cents: String(net), gateway_fee_cents: '0', supply_cost_cents: '0',
  net_cents: String(net), balance_after_cents: String(net), status: 'posted', tax_classification: cls, idempotency_key: key,
  created_at: `${dia}T12:00:00Z`
});
const caixa = () => flowStore.state.cash_flow_ledger || [];
const plano = async (actor = 'admin', inicio = INICIO, fim = FIM) => {
  const r = await req(`/api/contas/equipe/lotes?inicio=${inicio}&fim=${fim}`, { actor });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json.data;
};
const linha = (p, pid) => p.linhas.find(l => l.profissional_id === pid);
const revisar = (l, valor = Number(l.lote.liquido_centavos)) => ({
  loteId: l.lote.id, profissionalId: l.profissional_id, valorCentavos: valor
});
const revisarEquipe = p => p.linhas.filter(l => l.situacao === 'PAGAVEL').map(l => revisar(l));
// Mesmas chaves que apps/business/js/ui/pagarEquipe.js monta (determinísticas por intenção).
const chavePagamento = (tipo, revisados, total) => {
  const revisao = {
    periodoInicio: INICIO, periodoFim: FIM, valorRevisadoCentavos: Number(total),
    lotesRevisados: [...revisados].sort((a, b) => a.loteId.localeCompare(b.loteId))
  };
  return `pe-pay:${createHash('sha256').update(JSON.stringify([tipo, revisao])).digest('hex')}`;
};
const fechar = (pid, reabertura = 0, { actor = 'admin', inicio = INICIO, fim = FIM } = {}) => req(`/api/contas/colaborador/${pid}/fechamentos`, {
  actor, method: 'POST', body: { periodoInicio: inicio, periodoFim: fim, nfseReferencia: null, idempotencyKey: `pe-fechar:${U1}:${pid}:${inicio}:${fim}:${reabertura}` }
});
const pagar = (revisao, key, actor = 'admin') => req(`/api/contas/equipe/${revisao.profissionalId}/pagamentos`, {
  actor, method: 'POST', body: { periodoInicio: INICIO, periodoFim: FIM, valorRevisadoCentavos: revisao.valorCentavos, lotesRevisados: [revisao], idempotencyKey: key }
});
const pagarEquipe = (valor, lotesRevisados, key, actor = 'admin') => req('/api/contas/equipe/pagamentos', {
  actor, method: 'POST', body: { periodoInicio: INICIO, periodoFim: FIM, valorRevisadoCentavos: valor, lotesRevisados, idempotencyKey: key }
});
const estornar = id => req(`/api/contas/equipe/lotes/${id}/estorno`, {
  actor: 'admin', method: 'POST', body: { motivo: 'Pagamento devolvido no teste', idempotencyKey: `pe-estorno:${id}` }
});

function isolarEstado(t) {
  const antes = structuredClone(flowStore.state);
  t.after(() => { flowStore.state = antes; });
}

before(async () => {
  clock.definirRelogio(() => new Date(NOW));
  setAuthProvider({ async getUser(token) { const id = users[token.split('.')[1]]; assert.ok(id); return { id }; } });
  const mRec = randomUUID();
  const mProf = randomUUID();
  const memberships = [
    { id: randomUUID(), empresa_id: E1, user_id: users.admin, role: 'admin', status: 'ativo' },
    { id: randomUUID(), empresa_id: E2, user_id: users.adminB, role: 'admin', status: 'ativo' },
    { id: randomUUID(), empresa_id: E1, user_id: users.gestorSelf, role: 'gestor', profissional_id: ANA, status: 'ativo' },
    { id: mRec, empresa_id: E1, user_id: users.recepcao, role: 'recepcao', status: 'ativo' },
    { id: mProf, empresa_id: E1, user_id: users.prof1, role: 'profissional', profissional_id: ANA, status: 'ativo' }
  ];
  const unidades = [{ id: U1, empresa_id: E1, nome: 'Matriz', ativo: true }, { id: U2, empresa_id: E2, nome: 'Filial B', ativo: true }];
  setIdentityStore(createMemoryIdentityStore({
    app_users: Object.values(users).map(id => ({ id, ativo: true })),
    empresas: [{ id: E1, nome: 'Salao A' }, { id: E2, nome: 'Salao B' }],
    unidades,
    empresa_memberships: memberships,
    membership_units: [{ membership_id: mRec, unit_id: U1 }, { membership_id: mProf, unit_id: U1 }]
  }));
  const profissionais = [
    { id: ANA, empresa_id: E1, nome: 'Ana', ativo: true }, { id: BRUNO, empresa_id: E1, nome: 'Bruno', ativo: true },
    { id: CAIO, empresa_id: E1, nome: 'Caio', ativo: true }, { id: EVA, empresa_id: E1, nome: 'Eva', ativo: true },
    { id: DUDA, empresa_id: E2, nome: 'Duda', ativo: true }
  ];
  installMemoryBackend({ empresas: [{ id: E1, nome: 'Salao A' }, { id: E2, nome: 'Salao B' }], unidades, profissionais });
  const contaDe = (pid, disponivel) => ({
    id: randomUUID(), empresa_id: E1, unidade_id: U1, professional_id: pid, available_balance_cents: String(disponivel),
    pending_balance_cents: '0', open_vales_balance_cents: '0', min_guarantee_monthly_cents: '0', max_advance_pct: 80,
    tax_regime: 'salao_parceiro_cnpj', updated_at: '2026-07-01T00:00:00Z'
  });
  // Saldos à mão (SUM net_cents):
  //   Ana   = 6000 (cota) + 1000 (bônus)                 = 7000; lote 05–11/07 = 7000.
  //   Bruno = 4000 (cota)                                 = 4000; lote = 4000.
  //   Caio  = 2500 (cota) − 1000 (abatimento em 13/07)    = 1500; lote = 2500 -> acima do saldo (divergência).
  //   Eva   = sem lançamento                              = 0   -> saldo zero.
  flowStore = new MemoryFlowStore({
    empresas: [{ id: E1 }, { id: E2 }],
    unidades,
    empresa_memberships: memberships.map(({ empresa_id, user_id }) => ({ empresa_id, user_id })),
    profissionais,
    professional_wallet_accounts: [contaDe(ANA, 7000), contaDe(BRUNO, 4000), contaDe(CAIO, 1500)],
    professional_wallet_ledger: [
      entrada(ANA, 'partner_quota', 6000, '2026-07-06', 'fx-ana-cota'),
      entrada(ANA, 'bonus', 1000, '2026-07-07', 'fx-ana-bonus'),
      entrada(BRUNO, 'partner_quota', 4000, '2026-07-08', 'fx-bruno-cota'),
      entrada(CAIO, 'partner_quota', 2500, '2026-07-09', 'fx-caio-cota'),
      entrada(CAIO, 'advance_offset', -1000, '2026-07-13', 'fx-caio-abate')
    ],
    professional_settlement_batches: [],
    cash_flow_ledger: []
  }, () => NOW);
  estadoInicial = structuredClone(flowStore.state);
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

test('PR6-01 plano: RBAC (comissoes:pagar), isolamento por empresa/unidade e query sem autoridade', async () => {
  const sem = await req(`/api/contas/equipe/lotes?inicio=${INICIO}&fim=${FIM}`);
  assert.equal(sem.status, 401);
  for (const actor of ['prof1', 'recepcao']) {
    const r = await req(`/api/contas/equipe/lotes?inicio=${INICIO}&fim=${FIM}`, { actor });
    assert.equal(r.status, 403, `${actor} não vê o plano da equipe`);
  }
  const intruso = await req(`/api/contas/equipe/lotes?inicio=${INICIO}&fim=${FIM}&empresa_id=${E2}`, { actor: 'admin' });
  assert.equal(intruso.status, 422, 'empresa_id na query é recusado');
  assert.equal((await req(`/api/contas/equipe/lotes?inicio=2026-07-11&fim=${FIM}x`, { actor: 'admin' })).status, 422);
  const b = await plano('adminB');
  assert.equal(b.unidade_id, U2);
  assert.ok(!b.linhas.some(l => [ANA, BRUNO, CAIO, EVA].includes(l.profissional_id)), 'empresa B não enxerga a equipe da A');
  const a = await plano();
  assert.equal(a.unidade_id, U1);
  assert.equal(a.unidade_nome, 'Matriz');
  assert.ok(!a.linhas.some(l => l.profissional_id === DUDA));
});

test('PR6-02 semana fechada: exceções no topo e total do lote vindo do servidor', async () => {
  let p = await plano();
  assert.deepEqual([ANA, BRUNO, CAIO, EVA].map(id => linha(p, id).situacao), ['SEM_LOTE', 'SEM_LOTE', 'SEM_LOTE', 'SEM_LOTE']);
  assert.equal(linha(p, EVA).saldo_centavos, '0');
  assert.equal(p.lote.total_centavos, '0');
  for (const [pid, esperado] of [[ANA, '7000'], [BRUNO, '4000'], [CAIO, '2500']]) {
    const r = await fechar(pid);
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.data.batch.net_payout_cents, esperado);
  }
  assert.equal((await fechar(BRUNO)).status, 200, 'mesma intenção (chave determinística) = replay, sem lote duplicado');
  assert.equal((flowStore.state.professional_settlement_batches || []).length, 3);
  p = await plano();
  assert.equal(linha(p, ANA).situacao, 'PAGAVEL');
  assert.equal(linha(p, ANA).lote.liquido_centavos, '7000');
  assert.equal(linha(p, ANA).lote.comissao_centavos, '6000');
  assert.equal(linha(p, ANA).lote.bonus_centavos, '1000');
  assert.equal(linha(p, BRUNO).situacao, 'PAGAVEL');
  assert.equal(linha(p, CAIO).situacao, 'ACIMA_DO_SALDO');
  assert.equal(linha(p, CAIO).saldo_centavos, '1500');
  assert.equal(linha(p, EVA).situacao, 'SEM_LOTE');
  assert.deepEqual(p.lote, { total_centavos: '11000', quantidade: 2, bloqueios: [{ profissional_id: CAIO, code: 'PAYMENT_EXCEEDS_BALANCE' }] });
  assert.equal(linha(p, ANA).proprio_bloqueado, false, 'admin não é barrado pela regra do próprio dinheiro');
  // Gestor que também é a Ana: a linha dela vem marcada e o lote fica bloqueado (mesma regra da escrita).
  const g = await plano('gestorSelf');
  assert.equal(linha(g, ANA).proprio_bloqueado, true);
  assert.ok(g.lote.bloqueios.some(x => x.profissional_id === ANA && x.code === 'OWN_MONEY_FORBIDDEN'));
  const ana = revisar(linha(g, ANA));
  assert.equal((await pagar(ana, chavePagamento('pessoa', [ana], '7000'), 'gestorSelf')).status, 403);
  assert.equal(caixa().length, 0, 'leitura e recusas não escrevem caixa');
});

test('PR6-03 pagar 1 pessoa: valor revisado, saída de caixa 1:1, replay e travas de valor', async () => {
  const p = await plano();
  const bruno = linha(p, BRUNO);
  const key = chavePagamento('pessoa', [revisar(bruno)], bruno.lote.liquido_centavos);
  assert.equal((await pagar(revisar(bruno, 0), key + ':zero')).status, 422, 'pagamento <= 0 recusado');
  const divergente = await pagar(revisar(bruno, 4001), key + ':maior');
  assert.equal(divergente.status, 409);
  assert.equal(divergente.json.error.code, 'PAYMENT_PLAN_CHANGED');
  const caio = linha(p, CAIO);
  const acima = await pagar(revisar(caio), chavePagamento('pessoa', [revisar(caio)], '2500'));
  assert.equal(acima.status, 422);
  assert.equal(acima.json.error.code, 'PAYMENT_EXCEEDS_BALANCE');
  const pago = await pagar(revisar(bruno), key);
  assert.equal(pago.status, 201, JSON.stringify(pago.json));
  assert.equal((await pagar(revisar(bruno), key)).status, 200, 'duplo toque / resposta perdida = replay idempotente');
  const saidas = caixa().filter(c => c.direction === 'outflow');
  assert.equal(saidas.length, 1);
  assert.equal(saidas[0].net_cents, '4000');
  const depois = await plano();
  assert.equal(linha(depois, BRUNO).situacao, 'JA_PAGO');
  assert.equal(linha(depois, BRUNO).saldo_centavos, '0', 'saldo revalidado na hora, sem F5');
  assert.equal(depois.historico[0].lote_id, bruno.lote.id);
  assert.equal(depois.historico[0].status, 'paid');
  assert.deepEqual(depois.lote, { total_centavos: '7000', quantidade: 1, bloqueios: [{ profissional_id: CAIO, code: 'PAYMENT_EXCEEDS_BALANCE' }] });
});

test('PR6-04 pagar a equipe: lote atômico com o total do plano; próprio dinheiro barra o lote', async () => {
  // Nova venda do Caio entra no ledger: a divergência some na próxima leitura (revalidação).
  flowStore.state.professional_wallet_ledger.push(entrada(CAIO, 'partner_quota', 1000, '2026-07-14', 'fx-caio-venda'));
  const p = await plano();
  assert.equal(linha(p, CAIO).situacao, 'PAGAVEL');
  assert.deepEqual(p.lote, { total_centavos: '9500', quantidade: 2, bloqueios: [] });
  const revisados = revisarEquipe(p);
  const key = chavePagamento('equipe', revisados, p.lote.total_centavos);
  assert.equal((await pagarEquipe(9500, revisados, key + ':g', 'gestorSelf')).status, 403, 'lote com o próprio gestor é recusado inteiro');
  assert.equal((await pagarEquipe(9500, revisados, key, 'prof1')).status, 403, 'profissional comum não paga');
  const pago = await pagarEquipe(Number(p.lote.total_centavos), revisados, key);
  assert.equal(pago.status, 201, JSON.stringify(pago.json));
  assert.equal(pago.json.data.total_cents, '9500');
  assert.equal(pago.json.data.paid.length, 2);
  assert.ok(pago.json.data.exceptions.some(x => x.professional_id === BRUNO && x.code === 'BATCH_ALREADY_PAID'));
  assert.equal((await pagarEquipe(9500, revisados, key)).status, 200, 'replay do lote');
  const depois = await plano();
  assert.deepEqual([ANA, BRUNO, CAIO].map(id => linha(depois, id).situacao), ['JA_PAGO', 'JA_PAGO', 'JA_PAGO']);
  assert.deepEqual([ANA, CAIO].map(id => linha(depois, id).saldo_centavos), ['0', '0']);
  assert.equal(depois.lote.quantidade, 0);
  assert.equal(caixa().filter(c => c.direction === 'outflow').reduce((t, c) => t + BigInt(c.net_cents), 0n), 13500n);
});

test('PR6-05 estornar lote: payout_reversal + entrada no caixa, lote Estornado e saldo recomposto', async () => {
  const p = await plano();
  const h = p.historico.find(x => x.profissional_id === BRUNO);
  assert.equal(h.status, 'paid');
  const corpo = { motivo: 'Pago em duplicidade por engano', idempotencyKey: `pe-estorno:${h.lote_id}` };
  assert.equal((await req(`/api/contas/equipe/lotes/${h.lote_id}/estorno`, { actor: 'prof1', method: 'POST', body: corpo })).status, 403);
  assert.equal((await req(`/api/contas/equipe/lotes/${h.lote_id}/estorno`, { actor: 'adminB', method: 'POST', body: corpo })).status, 404);
  assert.equal((await req(`/api/contas/equipe/lotes/${h.lote_id}/estorno`, { actor: 'admin', method: 'POST', body: { ...corpo, motivo: '' } })).status, 422);
  const r = await req(`/api/contas/equipe/lotes/${h.lote_id}/estorno`, { actor: 'admin', method: 'POST', body: corpo });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal((await req(`/api/contas/equipe/lotes/${h.lote_id}/estorno`, { actor: 'admin', method: 'POST', body: corpo })).status, 200, 'replay');
  const reversao = flowStore.state.professional_wallet_ledger.filter(l => l.tax_classification === 'payout_reversal');
  assert.equal(reversao.length, 1);
  assert.equal(reversao[0].net_cents, '4000');
  assert.equal(caixa().filter(c => c.direction === 'inflow').length, 1);
  const depois = await plano();
  assert.equal(depois.historico.find(x => x.lote_id === h.lote_id).status, 'reversed');
  const bruno = linha(depois, BRUNO);
  assert.equal(bruno.saldo_centavos, '4000', 'saldo recomposto na hora');
  assert.equal(bruno.situacao, 'SEM_LOTE');
  assert.equal(bruno.estornados_no_periodo, 1);
  // Re-pagamento: nova chave de fechamento (reabertura 1) gera outro lote; o revertido nunca reabre.
  assert.equal((await fechar(BRUNO, 0)).status, 200, 'a chave antiga devolve o lote revertido (replay), não cria outro');
  const novo = await fechar(BRUNO, 1);
  assert.equal(novo.status, 201, JSON.stringify(novo.json));
  assert.notEqual(novo.json.data.batch.id, h.lote_id);
  assert.equal(linha(await plano(), BRUNO).situacao, 'PAGAVEL');
});

test('PR6-06 PWA: assets modulares registrados, CSP sem inline, nenhum POST legado e rótulo histórico', () => {
  const html = ler('apps/business/index.html');
  assert.match(html, /<link rel="stylesheet" href="css\/pagar-equipe\.css"\/>/);
  assert.match(html, /id="pagarEquipe"/);
  assert.match(html, /id="btnPagarEquipe"/);
  assert.doesNotMatch(html, /\son[a-z]+=/i, 'sem handler inline');
  assert.doesNotMatch(html, /<style[\s>]/i, 'sem <style> inline');
  for (const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    assert.match(m[0], /\ssrc=/, 'todo <script> é externo');
    assert.equal(m[1].trim(), '');
  }
  const assets = JSON.parse(ler('scripts/public-assets.json')).business;
  assert.ok(assets.includes('js/ui/pagarEquipe.js') && assets.includes('css/pagar-equipe.css'));
  const sw = ler('apps/business/service-worker.js');
  assert.match(sw, /'\.\/js\/ui\/pagarEquipe\.js'/);
  assert.match(sw, /'\.\/css\/pagar-equipe\.css'/);
  assert.ok(Number((sw.match(/CACHE_NAME = 'hope-os-shell-v1-(\d+)-/) || [])[1]) >= 153, 'cache na v1-153 ou posterior');
  assert.match(ler('apps/business/js/app.js'), /initPagarEquipe\(\)/);
  assert.doesNotMatch(ler('apps/business/css/app.css'), /pagar-equipe|\.pe-/, 'estilo da tela fora do app.css');
  const css = ler('apps/business/css/pagar-equipe.css');
  assert.match(css, /tabular-nums/);
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(-webkit-)?backdrop-filter:none/g, ''), /backdrop-filter/, 'zero backdrop-filter ativo');
  assert.match(css, /min-height:48px/);
  const js = ler('apps/business/js/ui/pagarEquipe.js');
  assert.doesNotMatch(js, /style=|\.style\./, 'sem estilo inline (CSP)');
  for (const rota of ['/contas/equipe/lotes?', '/contas/equipe/pagamentos', '/pagamentos`', '/estorno`', '/fechamentos`']) assert.ok(js.includes(rota), rota);
  assert.doesNotMatch(js, /BigInt\([^)]*\)\s*\+|reduce\(/, 'sem soma de valores no navegador (D-137)');
  assert.match(js, /isOfflineCheckoutBlocked\(\)/, 'não envia pagamento offline');
  assert.match(js, /if \(enviando/, 'proteção contra duplo toque');
  // Nenhuma chamada restante ao POST legado (410) em apps/business/js.
  const arquivos = [];
  const andar = d => { for (const n of readdirSync(d)) { const f = join(d, n); if (statSync(f).isDirectory()) { if (n !== 'vendor') andar(f); } else if (f.endsWith('.js')) arquivos.push(f); } };
  andar(join(BUSINESS, 'js'));
  for (const f of arquivos) assert.doesNotMatch(readFileSync(f, 'utf8'), /comissoes\/pagamentos['"`](?![^\n]*\/estorno)/, f);
  assert.match(ler('apps/business/js/ui/ganhosLinhas.js'), /saldo a pagar \(histórico\) · somente leitura/);
  assert.match(ler('apps/business/js/ui/ganhos.js'), /equipe:abrir-pagamento/);
  assert.match(ler('apps/business/js/ui/ganhos.js'), /mgPagar'\)\.classList\.toggle\('hidden',!sessionPode\('comissoes:pagar'\)\)/);
});

test('PR6-07 POST legado continua 410 para a gestão (fluxo D-137 é o único de escrita)', async () => {
  const r = await req('/api/comissoes/pagamentos', { actor: 'admin', method: 'POST', body: { profissionalId: BRUNO, tipo: 'pagamento', valorCentavos: 100 } });
  assert.equal(r.status, 410);
  assert.equal(r.json.error.code, 'LEGACY_PAYMENT_GONE');
});

test('PR6-08 trava EQUIPE_PAGAMENTOS_LIBERADOS: desligada recusa pagar/estornar (409) sem gravar; ligada volta a operar', async () => {
  const antes = { ledger: flowStore.state.professional_wallet_ledger.length, caixa: caixa().length,
    lotes: JSON.stringify(flowStore.state.professional_settlement_batches.map(b => [b.id, b.status])) };
  const p = await plano();
  assert.equal(p.liberado, true);
  const bruno = linha(p, BRUNO);
  assert.equal(bruno.situacao, 'PAGAVEL');
  const pagoAna = p.historico.find(h => h.profissional_id === ANA && h.status === 'paid');
  assert.ok(pagoAna);
  const keyBruno = chavePagamento('pessoa', [revisar(bruno)], bruno.lote.liquido_centavos);
  const estorno = { motivo: 'Teste da trava', idempotencyKey: `pe-estorno:${pagoAna.lote_id}` };
  process.env.EQUIPE_PAGAMENTOS_LIBERADOS = 'false';
  try {
    const travado = await plano();
    assert.equal(travado.liberado, false, 'GET informa a trava para a tela');
    assert.equal(linha(travado, BRUNO).situacao, 'PAGAVEL', 'a leitura continua disponível para conferência');
    for (const r of [
      await pagar(revisar(bruno), keyBruno),
      await pagarEquipe(Number(travado.lote.total_centavos), revisarEquipe(travado), chavePagamento('equipe', revisarEquipe(travado), travado.lote.total_centavos)),
      await req(`/api/contas/equipe/lotes/${pagoAna.lote_id}/estorno`, { actor: 'admin', method: 'POST', body: estorno })
    ]) {
      assert.equal(r.status, 409, JSON.stringify(r.json));
      assert.equal(r.json.error.code, 'PAGAMENTOS_NAO_LIBERADOS');
    }
    // Autorização vem antes da trava: profissional comum e próprio dinheiro continuam 403.
    assert.equal((await pagar(revisar(bruno), keyBruno, 'prof1')).status, 403);
    const proprio = await pagar(revisar(linha(p, ANA)), 'pe-trava-proprio', 'gestorSelf');
    assert.deepEqual([proprio.status, proprio.json.error.code], [403, 'OWN_MONEY_FORBIDDEN']);
    process.env.EQUIPE_PAGAMENTOS_LIBERADOS = '';
    assert.equal((await pagar(revisar(bruno), keyBruno)).status, 409, 'ausente = desligada');
    assert.equal(flowStore.state.professional_wallet_ledger.length, antes.ledger, 'nada no ledger');
    assert.equal(caixa().length, antes.caixa, 'nada no caixa');
    assert.equal(JSON.stringify(flowStore.state.professional_settlement_batches.map(b => [b.id, b.status])), antes.lotes, 'lotes intactos');
  } finally { process.env.EQUIPE_PAGAMENTOS_LIBERADOS = 'true'; }
  // Controle positivo: religada, a mesma intenção paga e estorna.
  assert.equal((await pagar(revisar(bruno), keyBruno)).status, 201);
  assert.equal((await req(`/api/contas/equipe/lotes/${pagoAna.lote_id}/estorno`, { actor: 'admin', method: 'POST', body: estorno })).status, 201);
  assert.equal((await plano()).liberado, true);
});

test('PR6-09 tela: sem liberação mostra o motivo e oculta as ações de escrita; contexto trocado descarta a resposta', () => {
  const js = ler('apps/business/js/ui/pagarEquipe.js');
  assert.match(js, /export function htmlTrava\(liberado\)/);
  assert.match(js, /\(!liberado \? '' : `<button[^`]*data-pe-pagar=/);
  assert.match(js, /if \(dados\.liberado !== true\) \{\n\s+return `<div class="pe-lote">[^\n]*<\/div>`;/);
  assert.doesNotMatch(js.match(/if \(dados\.liberado !== true\) \{\n[^\n]*\n/)[0], /pePagarLote/);
  assert.match(js, /estornado \|\| !liberado \? ''/);
  assert.match(js, /const fechar = liberado && podeFecharSemana\(l\)/);
  assert.match(js, /if \(mudou\(\)\) return;/);
  assert.match(js, /e instanceof StaleContextError \|\| mudou\(\)\) return;/);
});

test('PR6-10 fechamento recorta a semana em dias de São Paulo (APP_TIMEZONE), não em dias UTC', async () => {
  const em = (cls, net, instante, key) => ({ ...entrada(EVA, cls, net, '2026-07-01', key), created_at: instante });
  flowStore.state.professional_wallet_ledger.push(
    em('partner_quota', 700, '2026-07-12T02:30:00Z', 'fx-eva-sabado-22h30'), // 11/07 23:30 em SP: dentro da semana
    em('partner_quota', 300, '2026-07-05T02:30:00Z', 'fx-eva-sabado-anterior'), // 04/07 23:30 em SP: semana anterior
    em('bonus', 200, '2026-07-05T03:30:00Z', 'fx-eva-domingo-00h30') // 05/07 00:30 em SP: dentro
  );
  const r = await fechar(EVA);
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal(r.json.data.batch.pure_commission_cents, '700');
  assert.equal(r.json.data.batch.bonus_cents, '200');
  assert.equal(r.json.data.batch.net_payout_cents, '900', 'recorte UTC daria 500 (perde a venda de sábado à noite)');
});

test('PR6-11 lote substituído pelo mesmo valor invalida o plano da equipe e não grava', async t => {
  isolarEstado(t);
  assert.equal((await fechar(ANA, 1)).status, 201);
  const antigo = await plano();
  const aprovados = revisarEquipe(antigo);
  assert.deepEqual(aprovados.map(l => l.profissionalId).sort(), [ANA, EVA].sort());
  const total = Number(antigo.lote.total_centavos);
  const ana = linha(antigo, ANA);
  assert.equal((await pagar(revisar(ana), 'pr6-11-pagar-ana')).status, 201);
  assert.equal((await estornar(ana.lote.id)).status, 201);
  assert.equal((await fechar(ANA, 2)).status, 201);

  const novo = await plano();
  assert.equal(novo.lote.total_centavos, antigo.lote.total_centavos);
  assert.equal(novo.lote.quantidade, antigo.lote.quantidade);
  assert.notEqual(linha(novo, ANA).lote.id, ana.lote.id);
  const antes = structuredClone(flowStore.state);
  const soTotal = await pagarEquipe(total, undefined, 'pr6-11-sem-lotes');
  assert.equal(soTotal.status, 422, JSON.stringify(soTotal.json));
  const r = await pagarEquipe(total, aprovados, 'pr6-11-plano-antigo');
  assert.equal(r.status, 409, JSON.stringify(r.json));
  assert.equal(r.json.error.code, 'PAYMENT_PLAN_CHANGED');
  const atuais = revisarEquipe(novo);
  const [primeiro, segundo] = atuais;
  const trocados = [
    { ...primeiro, valorCentavos: segundo.valorCentavos },
    { ...segundo, valorCentavos: primeiro.valorCentavos }
  ];
  const valoresTrocados = await pagarEquipe(total, trocados, 'pr6-11-valores-trocados');
  assert.deepEqual([valoresTrocados.status, valoresTrocados.json.error?.code], [409, 'PAYMENT_PLAN_CHANGED']);
  assert.deepEqual(flowStore.state, antes, 'lotes, contas, ledger, caixa e outbox intactos');
  const atual = await pagarEquipe(total, atuais, 'pr6-11-plano-atual');
  assert.equal(atual.status, 201, JSON.stringify(atual.json));
});

test('PR6-12 trava off recusa fechar a semana sem alterar parcela de vale, lote ou ledger', async t => {
  isolarEstado(t);
  flowStore.state = structuredClone(estadoInicial);
  const conta = flowStore.state.professional_wallet_accounts.find(a => a.professional_id === ANA);
  conta.min_guarantee_monthly_cents = '31000'; // 7000 para os sete dias, acima dos 6000 de comissão pura.
  conta.open_vales_balance_cents = '1000';
  flowStore.state.professional_advances = [{
    id: randomUUID(), empresa_id: E1, unidade_id: U1, professional_id: ANA,
    total_amount_cents: '1000', installments_total: 2, installments_paid: 0,
    remaining_amount_cents: '1000', status: 'open', created_at: '2026-07-03T12:00:00Z'
  }];
  const antes = structuredClone(flowStore.state);
  process.env.EQUIPE_PAGAMENTOS_LIBERADOS = 'false';
  try {
    const r = await fechar(ANA, 1);
    assert.equal(r.status, 409, JSON.stringify(r.json));
    assert.equal(r.json.error.code, 'PAGAMENTOS_NAO_LIBERADOS');
    assert.deepEqual(flowStore.state, antes);
    const proprio = await fechar(ANA, 1, { actor: 'gestorSelf' });
    assert.deepEqual([proprio.status, proprio.json.error.code], [403, 'OWN_MONEY_FORBIDDEN']);
    assert.equal((await fechar(ANA, 1, { actor: 'prof1' })).status, 403);
  } finally { process.env.EQUIPE_PAGAMENTOS_LIBERADOS = 'true'; }

  const r = await fechar(ANA, 1);
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal(r.json.data.batch.min_guarantee_topup_cents, '1000');
  assert.equal(r.json.data.batch.advances_offset_cents, '500');
  assert.equal(flowStore.state.professional_advances[0].installments_paid, 1);
  assert.equal(flowStore.state.professional_wallet_ledger.length, antes.professional_wallet_ledger.length + 1);
});

test('PR6-13 data civil permanece na semana e instante usa o fuso em fechamento e extrato', async t => {
  isolarEstado(t);
  const inicio = '2026-06-07';
  const fim = '2026-06-13';
  const comData = (data, valor, chave) => ({ ...entrada(EVA, 'partner_quota', valor, data, chave), created_at: data });
  flowStore.state.professional_wallet_ledger.push(
    comData(inicio, 300, 'fx-civil-domingo'),
    comData('2026-06-07T02:00:00Z', 500, 'fx-instante-sabado-anterior'), // 06/06 23h em SP
    comData('2026-06-14T02:00:00Z', 700, 'fx-instante-sabado'), // 13/06 23h em SP
    comData('2026-06-14', 1100, 'fx-civil-domingo-seguinte')
  );
  const extrato = await req(`/api/contas/colaborador/${EVA}?inicio=${inicio}&fim=${fim}`, { actor: 'admin' });
  assert.equal(extrato.status, 200, JSON.stringify(extrato.json));
  assert.equal(extrato.json.data.totals_cents.partner_quota, '1000');
  const r = await fechar(EVA, 0, { inicio, fim });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal(r.json.data.batch.pure_commission_cents, '1000');
  assert.equal(r.json.data.batch.net_payout_cents, '1000');
});

test('PR6-14 histórico com 200 lotes mais recentes não esconde o lote aberto do período', async t => {
  isolarEstado(t);
  const eva = linha(await plano(), EVA);
  assert.equal(eva.situacao, 'PAGAVEL');
  const historico = Array.from({ length: 200 }, (_, i) => ({
    id: randomUUID(), empresa_id: E1, unidade_id: U1, professional_id: ANA,
    period_start: '2026-07-12', period_end: '2026-07-18', status: 'reversed', net_payout_cents: '7000',
    created_at: new Date(NOW + (i + 1) * 1000).toISOString(), paid_at: new Date(NOW + 300_000).toISOString()
  }));
  flowStore.state.professional_settlement_batches.push(...historico);
  const p = await plano();
  assert.equal(linha(p, EVA).situacao, 'PAGAVEL');
  assert.equal(linha(p, EVA).lote.id, eva.lote.id);
  assert.equal(p.lote.total_centavos, '900');
  assert.deepEqual(p.historico.map(l => l.lote_id), historico.slice(-20).reverse().map(l => l.id));
});

test('PR6-16 replay da equipe devolve os pagamentos originais depois de estorno e novo lote', async t => {
  isolarEstado(t);
  assert.equal((await fechar(ANA, 1)).status, 201);
  const p = await plano();
  const revisados = revisarEquipe(p);
  const total = Number(p.lote.total_centavos);
  const key = chavePagamento('equipe', revisados, total);
  const pago = await pagarEquipe(total, revisados, key);
  assert.equal(pago.status, 201, JSON.stringify(pago.json));
  const anaPago = pago.json.data.paid.find(l => l.professional_id === ANA);
  assert.ok(anaPago.payout_ledger_id && anaPago.cash_flow_entry_id);
  assert.equal((await estornar(anaPago.batch_id)).status, 201);
  const reaberto = await fechar(ANA, 2);
  assert.equal(reaberto.status, 201, JSON.stringify(reaberto.json));
  const novo = reaberto.json.data.batch;
  assert.notEqual(novo.id, anaPago.batch_id);
  const antes = structuredClone(flowStore.state);

  const replay = await pagarEquipe(total, [...revisados].reverse(), key);
  assert.equal(replay.status, 200, JSON.stringify(replay.json));
  assert.equal(replay.json.data.idempotent, true);
  const pagamentos = ({ json }) => json.data.paid.map(l => [l.batch_id, l.payout_ledger_id, l.cash_flow_entry_id]).sort();
  assert.deepEqual(pagamentos(replay), pagamentos(pago));
  const ana = linha(await plano(), ANA);
  assert.equal(ana.lote.id, novo.id);
  assert.equal(ana.situacao, 'PAGAVEL');
  const outroPlano = revisados.map(l => l.profissionalId === ANA ? { ...l, loteId: novo.id } : l);
  const conflito = await pagarEquipe(total, outroPlano, key);
  assert.equal(conflito.status, 409, JSON.stringify(conflito.json));
  assert.equal(conflito.json.error.code, 'IDEMPOTENCY_CONFLICT');
  assert.deepEqual(flowStore.state, antes, 'replay e conflito deixam o novo lote, caixa e ledger intactos');
});

test('PR6-17 soma gorjeta e estorno e recusa subtotal negativo sem escrita', async t => {
  isolarEstado(t);
  const inicio = '2026-06-14';
  const fim = '2026-06-20';
  const original = entrada(EVA, 'tip_exempt', 500, '2026-06-15', 'fx-gorjeta');
  const estorno = {
    ...entrada(EVA, 'tip_reversal', -500, '2026-06-16', 'fx-gorjeta-estorno'), reference_ledger_id: original.id
  };
  flowStore.state.professional_wallet_ledger.push(
    entrada(EVA, 'partner_quota', 900, '2026-06-15', 'fx-cota-com-gorjeta'), original, estorno
  );
  const resumo = (de, ate) => req(`/api/contas/colaborador/${EVA}?inicio=${de}&fim=${ate}`, { actor: 'admin' });
  const zerado = await resumo(inicio, fim);
  assert.equal(zerado.status, 200, JSON.stringify(zerado.json));
  assert.equal(zerado.json.data.totals_cents.tip_exempt, '0');
  const fechado = await fechar(EVA, 0, { inicio, fim });
  assert.equal(fechado.status, 201, JSON.stringify(fechado.json));
  assert.equal(fechado.json.data.batch.tips_cents, '0');
  assert.equal(fechado.json.data.batch.net_payout_cents, '900');

  const gorjetaAnterior = entrada(EVA, 'tip_exempt', 300, '2026-06-21', 'fx-gorjeta-anterior');
  flowStore.state.professional_wallet_ledger.push(gorjetaAnterior, {
    ...entrada(EVA, 'tip_reversal', -300, '2026-06-28', 'fx-gorjeta-estorno-tardio'), reference_ledger_id: gorjetaAnterior.id
  });
  const negativo = { inicio: '2026-06-28', fim: '2026-07-04' };
  const extrato = await resumo(negativo.inicio, negativo.fim);
  assert.equal(extrato.status, 200, JSON.stringify(extrato.json));
  assert.equal(extrato.json.data.totals_cents.tip_exempt, '-300');
  const antes = structuredClone(flowStore.state);
  const recusado = await fechar(EVA, 0, negativo);
  assert.equal(recusado.status, 409, JSON.stringify(recusado.json));
  assert.equal(recusado.json.error.code, 'TIP_SUBTOTAL_NEGATIVE');
  assert.deepEqual(flowStore.state, antes);
});
