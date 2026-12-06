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
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'dev-memory';
process.env.CORS_ORIGIN = process.env.CORS_ORIGIN || 'http://127.0.0.1:5599';

const { randomUUID, randomBytes } = require('crypto');
const { env } = require('../src/config/env');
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
const hoje = agoraNoFuso(env.APP_TIMEZONE).data;

const db = installMemoryBackend({
  empresas: [{ id: E, nome: 'Salão Dev', whatsapp: '11999990000', slot_padrao: 30, horario_por_dia: semana, intervalo_almoco: false, buffer_min: 0, regua_alerta_faltas: 2, regua_sinal_faltas: 3, salao_parceiro: false,
    // Colunas da migration 016 com os padrões do banco (link desligado).
    online_slug: null, online_ativo: false, online_antecedencia_min: 120, online_janela_dias: 30, online_cancelamento_prazo_min: 120, online_max_futuros: 2, online_mostrar_preco: true, privacidade_contato: null }],
  clientes: [{ id: CLIENTE, empresa_id: E, nome: 'Cliente Teste', ativo: true }],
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
  unidades: [{ id: UNIDADE, empresa_id: E, nome: 'Unidade principal', ativo: true }],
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
  sessoes.set(chaveSessao(access), { ...sessao, exp: Date.now() + 3600e3 });
  refreshes.set(chaveSessao(refresh), sessao);
  return { access_token: access, refresh_token: refresh, expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: conta.id, email: conta.email } };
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
  const sess = novaSessao(conta, { provaSenhaAte: Date.now() + 5 * 60e3 });
  const base = redirectTo || 'http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api';
  const link = `${base}#access_token=${sess.access_token}&refresh_token=${sess.refresh_token}&expires_in=3600&type=${type}`;
  links.push({ email: conta.email, type, link });
  console.log(`[dev] link de ${type} para ${conta.email}: ${link}`);
}
const invalida = () => createAppError('UNAUTHENTICATED', 'Credencial ausente ou invalida.', 401);
setAuthProvider({
  async getUser(token) {
    const s = sessoes.get(chaveSessao(token));
    if (!s || s.exp < Date.now()) throw invalida();
    const c = contas.find(x => x.id === s.userId);
    return { id: c.id, email: c.email, privacy: c.privacy === undefined ? { versao: env.PRIVACY_NOTICE_VERSION, aceito_em: '2026-01-01T00:00:00.000Z' } : c.privacy };
  },
  async acceptPrivacy(token, versao) {
    const s = sessoes.get(chaveSessao(token));
    const c = s && contas.find(x => x.id === s.userId);
    if (!c) throw invalida();
    c.privacy = { versao, aceito_em: new Date().toISOString() };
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
    if (!(prova?.provaSenhaAte > Date.now())) {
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
    sessoes.set(chaveSessao(`otp:${limpo}`), { userId: conta.id, codigo, exp: Date.now() + 10 * 60e3 });
    const base = redirectTo || 'http://127.0.0.1:5599/meu-horario.html?apiBase=http://127.0.0.1:3399/api';
    registrarLink(conta, 'magiclink', base);
  },
  async verifyClientOtp(email, codigo) {
    const limpo = String(email || '').trim().toLowerCase();
    const pend = sessoes.get(chaveSessao(`otp:${limpo}`));
    if (!pend || pend.exp < Date.now() || pend.codigo !== String(codigo || '').trim()) {
      throw createAppError('UNAUTHENTICATED', 'Código inválido ou expirado.', 401);
    }
    sessoes.delete(chaveSessao(`otp:${limpo}`));
    const conta = contas.find(c => c.id === pend.userId);
    if (!conta) throw invalida();
    return novaSessao(conta);
  },
  async exchangeCodeForSession(authCode, codeVerifier) {
    const tx = sessoes.get(chaveSessao(`pkce:${authCode}`));
    if (!tx || tx.exp < Date.now()) throw invalida();
    const challenge = require('node:crypto').createHash('sha256').update(String(codeVerifier || '')).digest('base64url');
    if (challenge !== tx.challenge) throw invalida();
    sessoes.delete(chaveSessao(`pkce:${authCode}`));
    const conta = contas.find(c => c.id === tx.userId);
    if (!conta) throw invalida();
    return novaSessao(conta);
  }
});

const { app } = require('../src/app');
const { MemoryFlowStore } = require('../src/repositories/FlowStore');
const { configurarFluxoFinanceiro } = require('../src/services/configurarFluxoFinanceiro');
const { StripeAdapter } = require('../src/flow/adapters/StripeAdapter');

const planId = randomUUID();
const cycleStart = new Date();
const cycleEnd = new Date(cycleStart);
cycleEnd.setUTCDate(cycleEnd.getUTCDate() + 30);
const flowStore = new MemoryFlowStore({
  empresas: [{ id: E, stripe_b2b_customer_id: 'cus_dev' }],
  unidades: [{ id: UNIDADE, empresa_id: E, ativo: true }],
  saas_plans: [{ id: planId, code: 'dev', name: 'Plano de demonstração', included_units: 1,
    base_price_monthly_cents: 9900, extra_unit_price_cents: 2900, included_features_json: {} }],
  tenant_subscriptions: [{ id: randomUUID(), empresa_id: E, plan_id: planId, status: 'active',
    current_period_start: cycleStart.toISOString(), current_period_end: cycleEnd.toISOString() }]
});
configurarFluxoFinanceiro(app, { store: flowStore, adapters: {
  stripe_b2b: new StripeAdapter({ createBilling: async ({ paymentId }) => ({ id: 'pi_dev_' + paymentId }) })
} });
app.get('/__links', (req, res) => res.json(links));
app.get('/__contas', (req, res) => res.json(contas.map(c => ({ email: c.email, privacy: c.privacy === undefined ? 'seed' : c.privacy }))));
app.get('/__db/:tabela', (req, res) => res.json(db[req.params.tabela] || store.db[req.params.tabela] || []));
// Só neste servidor de desenvolvimento (127.0.0.1, banco em memória): semeia linhas
// que a API real não deixa criar, como comandas de meses passados para um E2E.
app.post('/__db/:tabela', require('express').json(), (req, res) => {
  const tabela = db[req.params.tabela];
  if (!Array.isArray(tabela) || !Array.isArray(req.body)) return res.status(400).json({ ok: false });
  tabela.push(...req.body);
  res.json({ ok: true, total: tabela.length });
});
const port = Number(process.env.PORT || 3399);
app.listen(port, '127.0.0.1', () => {
  console.log(`dev-memory-api em http://127.0.0.1:${port}/api — logins *@dev.local / dev12345`);
  if (env.PUBLIC_BOOKING_LINKS) console.log(`[dev] agendamento online ligado: ${env.PUBLIC_BOOKING_LINKS}`);
});
