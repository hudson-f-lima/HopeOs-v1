// API real (Express + rotas + engines + auth/RBAC) com banco e provedor de identidade
// em memória, para validar a PWA ponta a ponta sem Supabase. Dados sintéticos,
// sem PII. Só para dev/QA — nunca em produção.
//
//   node backend/scripts/dev-memory-api.js            # API em http://127.0.0.1:3399/api
//   python3 -m http.server 5599 --bind 127.0.0.1      # na raiz, serve a PWA
//   abrir http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api
//
// Logins (senha dev12345): admin@dev.local, recepcao@dev.local, profissional@dev.local,
// novo@dev.local (conta sem vínculo: testa Gestão > Equipe)
// DEV_EMPRESA_VAZIA=1 começa com o salão sem configuração (assistente de onboarding).
// GET /__db/:tabela devolve o estado em memória (para asserts de E2E).
// DEV_PUBLIC_SLUG=salao-dev liga o agendamento online para o salão do seed
// (equivale a PUBLIC_BOOKING_LINKS={"salao-dev":"<empresa do seed>"}):
//   http://127.0.0.1:5599/agendar.html?s=salao-dev&apiBase=http://127.0.0.1:3399/api
// DEV_CLOCK_ISO=<ISO-8601> fixa o relógio do servidor via src/config/clock.js (E2E determinístico).
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'dev-memory';
process.env.CORS_ORIGIN = process.env.CORS_ORIGIN || 'http://127.0.0.1:5599';

const { randomUUID, randomBytes } = require('crypto');
const { env } = require('../src/config/env');
const clock = require('../src/config/clock');
if (process.env.DEV_CLOCK_ISO) {
  const fixo = new Date(process.env.DEV_CLOCK_ISO);
  if (Number.isNaN(fixo.getTime())) throw new Error(`DEV_CLOCK_ISO inválido: ${process.env.DEV_CLOCK_ISO}`);
  clock.definirRelogio(() => new Date(fixo.getTime()));
}
const agoraMs = () => clock.agora().getTime();
const { agoraNoFuso } = require('../src/engines/SlotEngine');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { setAuthProvider } = require('../src/auth/provider');
const { createAppError } = require('../src/errors');

const E = env.DEFAULT_EMPRESA_ID;
if (process.env.DEV_PUBLIC_SLUG && !env.PUBLIC_BOOKING_LINKS) {
  env.PUBLIC_BOOKING_LINKS = JSON.stringify({ [process.env.DEV_PUBLIC_SLUG]: E });
}
const PROF = 'aaaaaaaa-0000-4000-8000-000000000001';
const PROF2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const CORTE = 'bbbbbbbb-0000-4000-8000-000000000001';
const BARBA = 'bbbbbbbb-0000-4000-8000-000000000002';
const CLIENTE = 'cccccccc-0000-4000-8000-000000000001';
const UNIDADE = 'ffffffff-0000-4000-8000-000000000001';
const dia = { ativo: true, inicio: '09:00', fim: '13:00' };
const semana = { dom: dia, seg: dia, ter: dia, qua: dia, qui: dia, sex: dia, sab: dia };
const hoje = agoraNoFuso(env.APP_TIMEZONE, clock.agora()).data;

const db = installMemoryBackend({
  unidades: [{ id: UNIDADE, empresa_id: E, nome: 'Unidade principal', ativo: true }],
  empresas: [{ id: E, nome: 'Salão Dev', whatsapp: '11999990000', slot_padrao: 30, horario_por_dia: semana, intervalo_almoco: false, buffer_min: 0, regua_alerta_faltas: 2, regua_sinal_faltas: 3, salao_parceiro: false,
    // Colunas da migration 016 com os padrões do banco (link desligado).
    online_slug: null, online_ativo: false, online_antecedencia_min: 120, online_janela_dias: 30, online_cancelamento_prazo_min: 120, online_max_futuros: 2, online_mostrar_preco: true, privacidade_contato: null }],
  clientes: [{ id: CLIENTE, empresa_id: E, nome: 'Cliente Teste', ativo: true,
    wallet_balance_cents: '4500', debt_balance_cents: '0', credit_limit_cents: '15000', avg_return_cycle_days: 20 }],
  servicos: [
    { id: CORTE, empresa_id: E, nome: 'Corte', valor_centavos: 6000, duracao_min: 60, ativo: true },
    { id: BARBA, empresa_id: E, nome: 'Barba', valor_centavos: 4000, duracao_min: 30, ativo: true }
  ],
  profissionais: [
    { id: PROF, empresa_id: E, nome: 'Ana', ativo: true, horario: semana, overrides: { [CORTE]: { duracao_min: 45 } } },
    { id: PROF2, empresa_id: E, nome: 'Bruno', ativo: true, horario: semana, overrides: {} }
  ],
  profissional_servicos: [
    { empresa_id: E, profissional_id: PROF, servico_id: CORTE },
    { empresa_id: E, profissional_id: PROF, servico_id: BARBA },
    { empresa_id: E, profissional_id: PROF2, servico_id: CORTE }
  ],
  agendamentos: [
    { id: randomUUID(), empresa_id: E, profissional_id: PROF, servico_id: BARBA, cliente_id: CLIENTE, data: hoje, horario: '10:00:00', duracao_min: 30, status: 'agendado', valor_centavos: 4000 },
    { id: randomUUID(), empresa_id: E, profissional_id: PROF2, servico_id: CORTE, cliente_id: CLIENTE, data: hoje, horario: '11:00:00', duracao_min: 60, status: 'agendado', valor_centavos: 6000 },
    // Duas faltas seguidas no passado: a régua de faltas (Onda B) mostra alerta para a Cliente Teste.
    { id: randomUUID(), empresa_id: E, profissional_id: PROF, servico_id: BARBA, cliente_id: CLIENTE, data: '2026-01-05', horario: '10:00:00', duracao_min: 30, status: 'no_show', valor_centavos: 4000 },
    { id: randomUUID(), empresa_id: E, profissional_id: PROF, servico_id: BARBA, cliente_id: CLIENTE, data: '2026-01-12', horario: '10:00:00', duracao_min: 30, status: 'no_show', valor_centavos: 4000 }
  ],
  produtos: [], lista_espera: [], agendamento_eventos: [], cargos: [], servico_categorias: [], comandos: [], comando_itens: [],
  formas_pagamento: [{ empresa_id: E, code: 'pix', label: 'Pix', taxa_pct: 0, taxa_fixa_centavos: 0, dias_recebimento: 0, ativo: true }]
});

// DEV_EMPRESA_VAZIA=1: salão recém-criado (só o nome), para testar o assistente de configuração.
// DEV_PUBLIC_SLUG também liga o link no banco (016), como um salão configurado em Conta → Link
// online: vale a remarcação pelo link pessoal (C2), que exige o link do salão ligado.
if (process.env.DEV_PUBLIC_SLUG) {
  Object.assign(db.empresas[0], { online_slug: process.env.DEV_PUBLIC_SLUG, online_ativo: true, razao_social: 'Salão Dev Ltda', privacidade_contato: 'privacidade@dev.local', endereco: 'Rua Dev, 10', cidade: 'São Paulo' });
}
if (process.env.DEV_EMPRESA_VAZIA === '1') {
  Object.assign(db.empresas[0], { whatsapp: null, horario_por_dia: {} });
  for (const t of ['servicos', 'profissionais', 'profissional_servicos', 'agendamentos', 'formas_pagamento', 'disponibilidade_semanal']) db[t] = [];
}

const contas = [
  { email: 'admin@dev.local', nome: 'Admin Dev', role: 'admin' },
  { email: 'recepcao@dev.local', nome: 'Recepção Dev', role: 'recepcao' },
  { email: 'profissional@dev.local', nome: 'Ana (profissional)', role: 'profissional', profissional_id: PROF },
  { email: 'novo@dev.local', nome: 'Conta sem vínculo', role: null } // para testar Gestão > Equipe
].map(c => ({ ...c, id: randomUUID() }));

const store = createMemoryIdentityStore({
  empresas: db.empresas,
  app_users: contas.map(c => ({ id: c.id, email: c.email, nome: c.nome, ativo: true })),
  unidades: db.unidades,
  empresa_memberships: contas.filter(c => c.role).map(c => ({ id: randomUUID(), empresa_id: E, user_id: c.id, role: c.role, status: 'ativo', profissional_id: c.profissional_id || null }))
});
store.db.membership_units = store.db.empresa_memberships.filter(m => ['recepcao', 'profissional'].includes(m.role)).map(m => ({ membership_id: m.id, unit_id: UNIDADE }));
setIdentityStore(store);

// Provedor fake: tokens opacos no formato JWT, expiram em 1h.
const { chaveSessao } = require('../src/middleware/auth');
const sessoes = new Map();
const refreshes = new Map();
const novaSessao = (conta, { sessionId = randomUUID(), provaSenhaAte = 0 } = {}) => {
  const access = `dev.${randomBytes(18).toString('base64url')}.sig`;
  const refresh = randomBytes(24).toString('base64url');
  const sessao = { userId: conta.id, sessionId, provaSenhaAte };
  sessoes.set(chaveSessao(access), { ...sessao, exp: agoraMs() + 3600e3 });
  refreshes.set(chaveSessao(refresh), sessao);
  return { access_token: access, refresh_token: refresh, expires_in: 3600, expires_at: Math.floor(agoraMs() / 1000) + 3600, user: { id: conta.id, email: conta.email } };
};
function revogarSessoes(userId, sessionId) {
  for (const registros of [sessoes, refreshes]) {
    for (const [key, sessao] of registros) {
      if (sessao.userId === userId && (!sessionId || sessao.sessionId === sessionId)) registros.delete(key);
    }
  }
}
const links = [];
function registrarLink(conta, type, redirectTo) {
  const sess = novaSessao(conta, { provaSenhaAte: agoraMs() + 5 * 60e3 });
  const base = redirectTo || 'http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api';
  const link = `${base}#access_token=${sess.access_token}&refresh_token=${sess.refresh_token}&expires_in=3600&type=${type}`;
  links.push({ email: conta.email, type, link });
  console.log(`[dev] link de ${type} para ${conta.email}: ${link}`);
}
const invalida = () => createAppError('UNAUTHENTICATED', 'Credencial ausente ou invalida.', 401);
setAuthProvider({
  async getUser(token) {
    const s = sessoes.get(chaveSessao(token));
    if (!s || s.exp < agoraMs()) throw invalida();
    const c = contas.find(x => x.id === s.userId);
    return { id: c.id, email: c.email, privacy: c.privacy === undefined ? { versao: env.PRIVACY_NOTICE_VERSION, aceito_em: '2026-01-01T00:00:00.000Z' } : c.privacy };
  },
  async acceptPrivacy(token, versao) {
    const s = sessoes.get(chaveSessao(token));
    const c = s && contas.find(x => x.id === s.userId);
    if (!c) throw invalida();
    c.privacy = { versao, aceito_em: clock.agora().toISOString() };
    return c.privacy;
  },
  async signIn(email, password) {
    const c = contas.find(x => x.email === email);
    if (!c || password !== (c.password || 'dev12345')) throw invalida();
    return novaSessao(c);
  },
  // Convite/recuperação: em vez de e-mail, o link vai para o console e para GET /__links.
  async inviteUser(email, redirectTo) {
    if (contas.some(c => c.email === email)) throw createAppError('USER_ALREADY_EXISTS', 'Já existe conta com este e-mail.', 409);
    const conta = { id: randomUUID(), email, nome: email.split('@')[0], password: randomBytes(16).toString('hex'), privacy: null };
    contas.push(conta);
    store.db.app_users.push({ id: conta.id, email, nome: conta.nome, ativo: true }); // papel do trigger da 007
    registrarLink(conta, 'invite', redirectTo);
    return { id: conta.id, email };
  },
  async recoverPassword(email, redirectTo) {
    const conta = contas.find(c => c.email === email);
    if (conta) registrarLink(conta, 'recovery', redirectTo);
  },
  async setPassword(token, password) {
    const u = await this.getUser(token);
    const prova = sessoes.get(chaveSessao(token));
    if (!(prova?.provaSenhaAte > agoraMs())) {
      throw createAppError('PASSWORD_PROOF_REQUIRED', 'Solicite e abra um novo link para definir a senha.', 403);
    }
    contas.find(c => c.id === u.id).password = password;
    revogarSessoes(u.id);
  },
  async refresh(rt) {
    const s = refreshes.get(chaveSessao(rt));
    if (!s) throw invalida();
    refreshes.delete(chaveSessao(rt));
    return novaSessao(contas.find(x => x.id === s.userId), s);
  },
  async signOut(token) {
    const user = await this.getUser(token);
    const sessionId = sessoes.get(chaveSessao(token))?.sessionId;
    if (sessionId) revogarSessoes(user.id, sessionId);
  },
  // App Cliente (D-118): Magic Link + OTP 123456 + PKCE em memória para E2E local.
  async sendClientMagicLink(email, redirectTo) {
    const limpo = String(email || '').trim().toLowerCase();
    let conta = contas.find(c => c.email === limpo);
    if (!conta) {
      conta = { id: randomUUID(), email: limpo, nome: limpo.split('@')[0], role: null, password: randomBytes(16).toString('hex'), privacy: null };
      contas.push(conta);
      store.db.app_users.push({ id: conta.id, email: limpo, nome: conta.nome, ativo: true });
    }
    const codigo = '123456';
    sessoes.set(chaveSessao(`otp:${limpo}`), { userId: conta.id, codigo, exp: agoraMs() + 10 * 60e3 });
    const base = redirectTo || 'http://127.0.0.1:5599/meu-horario.html?apiBase=http://127.0.0.1:3399/api';
    registrarLink(conta, 'magiclink', base);
  },
  async verifyClientOtp(email, codigo) {
    const limpo = String(email || '').trim().toLowerCase();
    const pend = sessoes.get(chaveSessao(`otp:${limpo}`));
    if (!pend || pend.exp < agoraMs() || pend.codigo !== String(codigo || '').trim()) {
      throw createAppError('UNAUTHENTICATED', 'Código inválido ou expirado.', 401);
    }
    sessoes.delete(chaveSessao(`otp:${limpo}`));
    const conta = contas.find(x => x.id === pend.userId);
    if (!conta) throw invalida();
    return novaSessao(conta);
  },
  async exchangeCodeForSession(authCode, codeVerifier) {
    const tx = sessoes.get(chaveSessao(`pkce:${authCode}`));
    if (!tx || tx.exp < agoraMs()) throw invalida();
    const challenge = require('node:crypto').createHash('sha256').update(String(codeVerifier || '')).digest('base64url');
    if (challenge !== tx.challenge) throw invalida();
    sessoes.delete(chaveSessao(`pkce:${authCode}`));
    const conta = contas.find(x => x.id === tx.userId);
    if (!conta) throw invalida();
    return novaSessao(conta);
  }
});

const { app } = require('../src/app');
const { MemoryFlowStore } = require('../src/repositories/FlowStore');
const { configurarFluxoFinanceiro } = require('../src/services/configurarFluxoFinanceiro');
const { StripeAdapter } = require('../src/flow/adapters/StripeAdapter');

const planId = randomUUID();
const cycleStart = clock.agora();
const cycleEnd = new Date(cycleStart);
cycleEnd.setUTCDate(cycleEnd.getUTCDate() + 30);
const ondaVazia = process.env.DEV_EMPRESA_VAZIA === '1';
const exp7d = new Date(cycleStart.getTime() + 7 * 86400e3).toISOString();
const exp20d = new Date(cycleStart.getTime() + 20 * 86400e3).toISOString();
const flowStore = new MemoryFlowStore({
  empresas: [{ id: E, stripe_b2b_customer_id: 'cus_dev' }],
  unidades: [{ id: UNIDADE, empresa_id: E, ativo: true }],
  clientes: structuredClone(db.clientes),
  profissionais: structuredClone(db.profissionais),
  comandos: [],
  comando_itens: [],
  agendamentos: structuredClone(db.agendamentos),
  assinaturas: structuredClone(db.assinaturas || []),
  client_b2c_subscriptions: [],
  saas_plans: [{ id: planId, code: 'dev', name: 'Plano de demonstração', included_units: 1,
    base_price_monthly_cents: 9900, extra_unit_price_cents: 2900, included_features_json: {} }],
  tenant_subscriptions: [{ id: randomUUID(), empresa_id: E, plan_id: planId, status: 'active',
    current_period_start: cycleStart.toISOString(), current_period_end: cycleEnd.toISOString() }],
  dynamic_pricing_rules: ondaVazia ? [] : [{
    id: randomUUID(), empresa_id: E, unidade_id: UNIDADE, rule_type: 'off_peak_cashback',
    eligible_scope: 'off_peak_service', cashback_type: 'pct', cashback_value_cents_or_bps: '1000',
    min_margin_floor_bps: 2000, expiration_fallback_days: 30, is_active: true, created_at: cycleStart.toISOString()
  }],
  client_wallet_ledger: ondaVazia ? [] : [
    {
      id: randomUUID(), empresa_id: E, unidade_id: UNIDADE, cliente_id: CLIENTE, order_id: null, agendamento_id: null,
      tx_type: 'off_peak_cashback', bucket_type: 'cashback_expiring', amount_cents: '2500', balance_after_cents: '2500',
      expires_at: exp7d, reference_ledger_id: null, idempotency_key: 'seed-lot-1',
      created_at: cycleStart.toISOString(), lot_sequence: '1'
    },
    {
      id: randomUUID(), empresa_id: E, unidade_id: UNIDADE, cliente_id: CLIENTE, order_id: null, agendamento_id: null,
      tx_type: 'off_peak_cashback', bucket_type: 'cashback_expiring', amount_cents: '1000', balance_after_cents: '3500',
      expires_at: exp20d, reference_ledger_id: null, idempotency_key: 'seed-lot-2',
      created_at: cycleStart.toISOString(), lot_sequence: '2'
    },
    {
      id: randomUUID(), empresa_id: E, unidade_id: UNIDADE, cliente_id: CLIENTE, order_id: null, agendamento_id: null,
      tx_type: 'overpayment_credit', bucket_type: 'free_credit_non_expiring', amount_cents: '1000', balance_after_cents: '4500',
      expires_at: null, reference_ledger_id: null, idempotency_key: 'seed-lot-3',
      created_at: cycleStart.toISOString(), lot_sequence: '3'
    }
  ],
  professional_wallet_accounts: ondaVazia ? [] : [
    {
      id: randomUUID(), empresa_id: E, unidade_id: UNIDADE, professional_id: PROF,
      available_balance_cents: '10000', pending_balance_cents: '0', open_vales_balance_cents: '0',
      min_guarantee_monthly_cents: '15000', max_advance_pct: 80, tax_regime: 'salao_parceiro_cnpj',
      updated_at: cycleStart.toISOString()
    },
    {
      id: randomUUID(), empresa_id: E, unidade_id: UNIDADE, professional_id: PROF2,
      available_balance_cents: '12000', pending_balance_cents: '0', open_vales_balance_cents: '0',
      min_guarantee_monthly_cents: '10000', max_advance_pct: 80, tax_regime: 'salao_parceiro_cnpj',
      updated_at: cycleStart.toISOString()
    }
  ],
  professional_wallet_ledger: ondaVazia ? [] : [
    {
      id: randomUUID(), empresa_id: E, unidade_id: UNIDADE, professional_id: PROF,
      source_type: 'seed', source_id: null, reference_ledger_id: null,
      gross_cents: '10000', gateway_fee_cents: '0', supply_cost_cents: '0', net_cents: '10000',
      balance_after_cents: '10000', status: 'posted', tax_classification: 'partner_quota',
      idempotency_key: 'seed-prof-1', created_at: cycleStart.toISOString()
    },
    {
      id: randomUUID(), empresa_id: E, unidade_id: UNIDADE, professional_id: PROF2,
      source_type: 'seed', source_id: null, reference_ledger_id: null,
      gross_cents: '12000', gateway_fee_cents: '0', supply_cost_cents: '0', net_cents: '12000',
      balance_after_cents: '12000', status: 'posted', tax_classification: 'partner_quota',
      idempotency_key: 'seed-prof-2', created_at: cycleStart.toISOString()
    }
  ],
  order_tips: [],
  professional_advances: [],
  professional_settlement_batches: []
}, agoraMs, sincronizarComDb);

// Traz para o estado do fluxo financeiro o que a API em memória criou depois da subida (clientes, comandas,
// formas de pagamento...). A leitura pura (readOnly, #173) precisa do mesmo retrato que a escrita.
function sincronizarComDb(state) {
    const mergeById = (table, defaultsFn) => {
      const prevMap = new Map((state[table] || []).map(r => [r.id, r]));
      const seen = new Set();
      const merged = (db[table] || []).map(row => {
        seen.add(row.id);
        const prev = prevMap.get(row.id) || {};
        return { ...(defaultsFn ? defaultsFn(row) : {}), ...prev, ...row };
      });
      for (const [id, prev] of prevMap) if (!seen.has(id)) merged.push(prev);
      state[table] = merged;
    };
    mergeById('clientes', () => ({
      wallet_balance_cents: '0', debt_balance_cents: '0', credit_limit_cents: '0',
      avg_return_cycle_days: null, cashback_frozen_until: null
    }));
    mergeById('profissionais');
    mergeById('comandos', () => ({
      tips_total_cents: '0', received_amount_cents: '0', balance_delta_cents: '0', cashback_generated_cents: '0'
    }));
    mergeById('comando_itens');
    mergeById('agendamentos');
    if (Array.isArray(db.assinaturas)) mergeById('assinaturas');
    // Formas de pagamento (044: recebimento de carteira com FK em formas_pagamento).
    state.formas_pagamento = structuredClone(db.formas_pagamento || []);
    // Caixa por período (049): o recebimento é carimbado com o caixa aberto.
    state.caixa_periodos = structuredClone(db.caixa_periodos || []);
}
// O esperado do caixa soma os recebimentos, que vivem no fluxo financeiro.
Object.defineProperty(db, 'caixa_recebimentos_carteira', { enumerable: true, get: () => flowStore.state.caixa_recebimentos_carteira || [], set() {} });

const originalFlowTx = flowStore.transaction.bind(flowStore);
flowStore.transaction = function syncedFlowTransaction(work) {
  return originalFlowTx(async (tx) => {
    const result = await work(tx);

    // Só reflete no db se a transação completou sem erro (rollback preserva estado original).
    const clientesAtual = new Map((tx.state.clientes || []).map(c => [c.id, c]));
    for (const cli of db.clientes || []) {
      const upd = clientesAtual.get(cli.id);
      if (upd) {
        for (const k of ['wallet_balance_cents', 'debt_balance_cents', 'credit_limit_cents', 'avg_return_cycle_days', 'cashback_frozen_until']) {
          if (upd[k] !== undefined) cli[k] = upd[k];
        }
      }
    }
    const cmdsAtual = new Map((tx.state.comandos || []).map(c => [c.id, c]));
    for (const cmd of db.comandos || []) {
      const upd = cmdsAtual.get(cmd.id);
      if (upd) {
        for (const k of ['tips_total_cents', 'received_amount_cents', 'balance_delta_cents', 'cashback_generated_cents']) {
          if (upd[k] !== undefined) cmd[k] = upd[k];
        }
      }
    }
    return result;
  });
};

configurarFluxoFinanceiro(app, { store: flowStore, adapters: {
  stripe_b2b: new StripeAdapter({ createBilling: async ({ paymentId }) => ({ id: 'pi_dev_' + paymentId }) })
} });
app.get('/__links', (req, res) => res.json(links));
app.get('/__contas', (req, res) => res.json(contas.map(c => ({ email: c.email, privacy: c.privacy === undefined ? 'seed' : c.privacy }))));
app.get('/__db/:tabela', (req, res) => res.json(db[req.params.tabela] || store.db[req.params.tabela] || flowStore.state[req.params.tabela] || []));
// Só neste servidor de desenvolvimento (127.0.0.1, banco em memória): semeia linhas
// que a API real não deixa criar, como comandas de meses passados para um E2E.
const FLOW_DB_TABLES = new Set([
  'dynamic_pricing_rules', 'client_b2c_subscriptions', 'client_wallet_ledger',
  'professional_wallet_accounts', 'professional_wallet_ledger', 'order_tips',
  'professional_advances', 'professional_settlement_batches', 'caixa_recebimentos_carteira'
]);
app.post('/__db/:tabela', require('express').json(), (req, res) => {
  const name = req.params.tabela;
  let tabela = db[name];
  if (!Array.isArray(tabela) && FLOW_DB_TABLES.has(name)) {
    flowStore.state[name] ??= [];
    tabela = flowStore.state[name];
  }
  if (!Array.isArray(tabela) || !Array.isArray(req.body)) return res.status(400).json({ ok: false });
  tabela.push(...req.body);
  // Escrita direta de fixture também invalida as leituras do processo, como a API autenticada.
  for (const empresa of new Set([E, ...req.body.map(r => r.empresa_id).filter(Boolean)])) {
    require('../src/middleware/painelCache').cachePainel.invalidar(empresa);
  }
  res.json({ ok: true, total: tabela.length });
});
const port = Number(process.env.PORT || 3399);
app.listen(port, '127.0.0.1', () => {
  console.log(`dev-memory-api em http://127.0.0.1:${port}/api — logins *@dev.local / dev12345`);
  if (env.PUBLIC_BOOKING_LINKS) console.log(`[dev] agendamento online ligado: ${env.PUBLIC_BOOKING_LINKS}`);
});
