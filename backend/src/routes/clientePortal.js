// Portal autenticado do Cliente (D-118, Migration 034) — montado em /api/cliente ANTES de requireAuth.
// Isolado completamente de B2B: usa requireClienteAuth (JWT Supabase Auth → cliente_contas),
// nunca cria req.auth, nunca consulta empresa_memberships e nunca aceita empresa_id/cliente_id do cliente.
const express = require('express');
const crypto = require('node:crypto');
const { env } = require('../config/env');
const { createAppError } = require('../errors');
const { getAuthProvider } = require('../auth/provider');
const { SupabaseRepository } = require('../repositories/SupabaseRepository');
const { extractBearer, looksLikeJwt, safeEquals } = require('../middleware/auth');
const { criarLimitador, chaveIpPublico } = require('../security/rateLimit');
const { TOKEN_RE, hashToken, criarAcesso } = require('../services/AcessoAgendamento');
const { normalizarWhatsapp } = require('../engines/ReminderEngine');
const {
  SLUG_RE, contextoDoAgendamento, visao, executarConfirmacao, executarCancelamento,
  slotsDaRemarcacao, executarRemarcacao, executarPushAcesso, resolverEmpresaPorSlug,
  canalPush, relogioPublico, erroParaLog
} = require('./publicBooking');

const { perfisVinculados, saldoDasReservas } = require('../services/ReservaClienteLeituras');

const router = express.Router();
const lerCorpo = express.json({ limit: '16kb' });
const limitador = criarLimitador();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const OTP_RE = /^\d{6,8}$/;
const GITHUB_PAGES_ORIGIN = 'https://hudson-f-lima.github.io';
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const STATUS_PROXIMOS = new Set(['agendado', 'confirmado', 'em_atendimento']);

const digest = v => crypto.createHash('sha256').update(String(v || '')).digest('base64url');
const resetRateLimitCliente = () => limitador.limpar();

router.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

function limitarCliente(req, grupo, chaveExtra = '', { limitarChaveGlobal = false, maxIpOverride = null, maxChaveOverride = null } = {}) {
  const windowMs = (Number(env.LOGIN_RATE_LIMIT_WINDOW_MIN) || 15) * 60 * 1000;
  const maxIp = maxIpOverride || Number(env.LOGIN_RATE_LIMIT_IP_MAX) || 40;
  const maxChave = maxChaveOverride || Number(env.LOGIN_RATE_LIMIT_MAX) || 12;
  const ip = digest(chaveIpPublico(req.ip));
  const porIp = limitador.excedeu(`cli-ip|${grupo}|${ip}`, maxIp, windowMs);
  const porChave = !porIp && chaveExtra && limitador.excedeu(`cli-k|${grupo}|${ip}|${digest(chaveExtra)}`, maxChave, windowMs);
  const porGlobal = !porIp && !porChave && limitarChaveGlobal && chaveExtra && limitador.excedeu(`cli-g|${grupo}|${digest(chaveExtra)}`, maxChave, windowMs);
  if (porIp || porChave || porGlobal) {
    throw createAppError('TOO_MANY_ATTEMPTS', 'Muitas tentativas. Aguarde alguns minutos e tente novamente.', 429);
  }
}

function redirectPermitido(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 500) return undefined;
  let u;
  try { u = new URL(raw.trim()); } catch { return undefined; }
  const origens = new Set([GITHUB_PAGES_ORIGIN]);
  if (env.APP_PUBLIC_URL) {
    try { origens.add(new URL(env.APP_PUBLIC_URL).origin); } catch { /* ignora */ }
  }
  for (const o of (env.CORS_ORIGIN || [])) {
    if (o && o !== '*') {
      try {
        const orig = new URL(o).origin;
        if (env.NODE_ENV === 'production' && LOCAL_ORIGIN.test(orig)) continue;
        origens.add(orig);
      } catch { /* ignora */ }
    }
  }
  const okLocal = env.NODE_ENV !== 'production' && LOCAL_ORIGIN.test(u.origin);
  if (!origens.has(u.origin) && !okLocal) return undefined;
  if (u.origin === GITHUB_PAGES_ORIGIN && u.pathname !== '/HopeOs-v1' && !u.pathname.startsWith('/HopeOs-v1/')) {
    return undefined;
  }
  return u.href;
}

function configAuthCliente() {
  const key = String(env.SUPABASE_PUBLISHABLE_KEY || '').trim();
  let url = null;
  try {
    const candidate = new URL(env.SUPABASE_URL);
    const secure = candidate.protocol === 'https:' ||
      (env.NODE_ENV !== 'production' && candidate.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(candidate.hostname));
    if (secure && candidate.pathname === '/' && !candidate.username && !candidate.password && !candidate.search && !candidate.hash) {
      url = candidate.origin;
    }
  } catch (_) { /* ausente */ }
  const configured = Boolean(url && /^sb_publishable_[A-Za-z0-9_-]+$/.test(key));
  const temProvedorEmail = typeof getAuthProvider().sendClientMagicLink === 'function';
  return {
    configured: configured || (env.NODE_ENV !== 'production' && temProvedorEmail),
    supabaseUrl: configured ? url : null,
    providers: {
      google: configured && env.AUTH_GOOGLE_ENABLED === true,
      apple: configured && env.AUTH_APPLE_ENABLED === true,
      magicLink: (configured || env.NODE_ENV !== 'production') && env.AUTH_MAGIC_LINK_ENABLED === true && temProvedorEmail,
      otp: (configured || env.NODE_ENV !== 'production') && env.AUTH_OTP_ENABLED === true && typeof getAuthProvider().verifyClientOtp === 'function'
    },
    privacidadeVersao: env.PUBLIC_BOOKING_AVISO_VERSAO || '2026-12-01'
  };
}

async function garantirContaCliente(user, extra = {}) {
  const repo = new SupabaseRepository(null);
  const existente = await repo.getClienteConta(user.id);
  if (existente && existente.ativo === false) {
    throw createAppError('CONTA_CLIENTE_INATIVA', 'Esta conta está desativada.', 403);
  }
  if (existente && !Object.keys(extra).length) return existente;
  return repo.upsertClienteConta({
    userId: user.id,
    email: user.email || (existente && existente.email) || null,
    nome: extra.nome !== undefined ? extra.nome : (existente ? existente.nome : (user.nome || (user.email ? user.email.split('@')[0] : 'Cliente'))),
    ...(extra.whatsapp !== undefined ? { whatsapp: extra.whatsapp } : {}),
    ...(extra.lembretesAtivos !== undefined ? { lembretesAtivos: extra.lembretesAtivos } : {}),
    ...(extra.privacidadeVersao !== undefined ? { privacidadeVersao: extra.privacidadeVersao } : {}),
    ...(extra.privacidadeAceitoEm !== undefined ? { privacidadeAceitoEm: extra.privacidadeAceitoEm } : {})
  });
}

async function requireClienteAuth(req, res, next) {
  try {
    const token = extractBearer(req);
    if (!token || !looksLikeJwt(token) || (env.API_ACCESS_TOKEN && safeEquals(token, env.API_ACCESS_TOKEN))) {
      throw createAppError('UNAUTHENTICATED', 'Entre com sua conta para continuar.', 401);
    }
    const user = await getAuthProvider().getUser(token);
    if (!user || !user.id) throw createAppError('UNAUTHENTICATED', 'Sessão inválida ou expirada.', 401);
    const conta = await garantirContaCliente(user);
    req.clienteAuth = { principal_type: 'cliente', user_id: user.id, email: user.email || conta.email || null, conta };
    next();
  } catch (err) {
    next(err);
  }
}

function perfilOut(conta, totalSaloes = 0) {
  return {
    userId: conta.user_id,
    email: conta.email || null,
    nome: conta.nome || 'Cliente',
    whatsapp: conta.whatsapp || null,
    lembretesAtivos: conta.lembretes_ativos !== false,
    privacidade: {
      versaoAtual: env.PUBLIC_BOOKING_AVISO_VERSAO || '2026-12-01',
      versaoAceita: conta.privacidade_versao || null,
      aceitoEm: conta.privacidade_aceito_em || null
    },
    totalSaloes
  };
}

// --- Auth Passwordless do Cliente (público, flag-gated) -----------------------

router.get('/auth/config', (req, res) => {
  res.json({ ok: true, data: configAuthCliente() });
});

router.post('/auth/magic-link', lerCorpo, async (req, res, next) => {
  try {
    const cfg = configAuthCliente();
    if (!cfg.providers.magicLink && !cfg.providers.otp) {
      throw createAppError('AUTH_METHOD_DISABLED', 'Entrada por e-mail não está habilitada neste ambiente.', 503);
    }
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    limitarCliente(req, 'magic-link', email, { limitarChaveGlobal: true });
    if (!EMAIL_RE.test(email) || email.length > 254) {
      throw createAppError('INVALID_EMAIL', 'Informe um e-mail válido.', 422);
    }
    const redirectTo = redirectPermitido(req.body?.redirectTo);
    await getAuthProvider().sendClientMagicLink(email, redirectTo);
    res.json({
      ok: true,
      data: {
        enviado: true,
        otpDisponivel: cfg.providers.otp,
        message: 'Enviamos o link e o código de acesso para seu e-mail.'
      }
    });
  } catch (err) { next(err); }
});

router.post('/auth/verificar', lerCorpo, async (req, res, next) => {
  try {
    const cfg = configAuthCliente();
    if (!cfg.providers.otp) {
      throw createAppError('AUTH_METHOD_DISABLED', 'Verificação por código não está habilitada neste ambiente.', 503);
    }
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const codigo = typeof req.body?.codigo === 'string' ? req.body.codigo.replace(/\s+/g, '') : '';
    limitarCliente(req, 'verify-otp', email, { limitarChaveGlobal: true });
    if (!EMAIL_RE.test(email) || !OTP_RE.test(codigo)) {
      throw createAppError('INVALID_OTP', 'Informe o e-mail e o código recebido.', 422);
    }
    const session = await getAuthProvider().verifyClientOtp(email, codigo);
    const conta = await garantirContaCliente(session.user);
    res.json({ ok: true, data: { ...session, perfil: perfilOut(conta) } });
  } catch (err) { next(err); }
});

router.post('/auth/trocar-codigo', lerCorpo, async (req, res, next) => {
  try {
    const cfg = configAuthCliente();
    if (!cfg.providers.google && !cfg.providers.apple && !cfg.providers.magicLink) {
      throw createAppError('AUTH_METHOD_DISABLED', 'Troca de código não está habilitada neste ambiente.', 503);
    }
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    const codeVerifier = typeof req.body?.codeVerifier === 'string' ? req.body.codeVerifier.trim() : '';
    limitarCliente(req, 'pkce', code);
    if (!code || code.length > 256 || !codeVerifier || codeVerifier.length < 20 || codeVerifier.length > 256) {
      throw createAppError('INVALID_PKCE', 'Código de autenticação inválido.', 422);
    }
    const provider = getAuthProvider();
    if (typeof provider.exchangeCodeForSession !== 'function') {
      throw createAppError('AUTH_METHOD_DISABLED', 'Troca de código indisponível neste ambiente.', 503);
    }
    const session = await provider.exchangeCodeForSession(code, codeVerifier);
    const conta = await garantirContaCliente(session.user);
    res.json({ ok: true, data: { ...session, perfil: perfilOut(conta) } });
  } catch (err) { next(err); }
});

router.post('/auth/refresh', lerCorpo, async (req, res, next) => {
  try {
    const refreshToken = typeof req.body?.refresh_token === 'string' ? req.body.refresh_token.trim() : '';
    limitarCliente(req, 'refresh', refreshToken);
    if (!refreshToken) throw createAppError('REFRESH_TOKEN_REQUIRED', 'refresh_token obrigatório.', 422);
    const session = await getAuthProvider().refresh(refreshToken);
    const conta = await garantirContaCliente(session.user);
    res.json({ ok: true, data: { ...session, perfil: perfilOut(conta) } });
  } catch (err) { next(err); }
});

router.post('/auth/logout', async (req, res, next) => {
  try {
    limitarCliente(req, 'logout');
    const token = extractBearer(req);
    if (token && looksLikeJwt(token) && !(env.API_ACCESS_TOKEN && safeEquals(token, env.API_ACCESS_TOKEN))) {
      await getAuthProvider().signOut(token).catch(() => {});
    }
    res.json({ ok: true, data: null });
  } catch (err) { next(err); }
});

// --- Perfil do Cliente (autenticado) -----------------------------------------

router.get('/perfil', requireClienteAuth, async (req, res, next) => {
  try {
    limitarCliente(req, 'perfil', req.clienteAuth.user_id, { maxIpOverride: 120, maxChaveOverride: 60 });
    const vinculos = await new SupabaseRepository(null).listVinculosCliente(req.clienteAuth.user_id);
    const saloes = new Set(vinculos.map(v => v.empresa_id));
    res.json({ ok: true, data: perfilOut(req.clienteAuth.conta, saloes.size) });
  } catch (err) { next(err); }
});

router.patch('/perfil', requireClienteAuth, lerCorpo, async (req, res, next) => {
  try {
    limitarCliente(req, 'perfil-edit', req.clienteAuth.user_id, { maxIpOverride: 60, maxChaveOverride: 30 });
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const extra = {};
    if (Object.hasOwn(body, 'nome')) {
      const nome = String(body.nome || '').trim();
      if (!nome || nome.length > 120) throw createAppError('INVALID_FIELD', 'Informe um nome válido (até 120 caracteres).', 422);
      extra.nome = nome;
    }
    if (Object.hasOwn(body, 'whatsapp')) {
      const bruto = String(body.whatsapp || '').trim();
      if (!bruto) extra.whatsapp = null;
      else {
        const norm = normalizarWhatsapp(bruto);
        if (!norm) throw createAppError('INVALID_FIELD', 'Informe um WhatsApp com DDD válido.', 422);
        extra.whatsapp = norm;
      }
    }
    if (Object.hasOwn(body, 'lembretesAtivos')) {
      if (typeof body.lembretesAtivos !== 'boolean') throw createAppError('INVALID_FIELD', 'lembretesAtivos deve ser booleano.', 422);
      extra.lembretesAtivos = body.lembretesAtivos;
    }
    if (!Object.keys(extra).length) throw createAppError('EMPTY_UPDATE', 'Nenhum campo válido para atualizar.', 422);
    const atualizada = await garantirContaCliente({ id: req.clienteAuth.user_id, email: req.clienteAuth.email }, extra);
    const vinculos = await new SupabaseRepository(null).listVinculosCliente(req.clienteAuth.user_id);
    const saloes = new Set(vinculos.map(v => v.empresa_id));
    res.json({ ok: true, data: perfilOut(atualizada, saloes.size) });
  } catch (err) { next(err); }
});

// --- Vínculo por prova de posse de token (#t=) -------------------------------

router.post('/reservas/vincular', requireClienteAuth, lerCorpo, async (req, res, next) => {
  try {
    limitarCliente(req, 'vincular', req.clienteAuth.user_id);
    const lista = Array.isArray(req.body?.tokens)
      ? req.body.tokens
      : (typeof req.body?.token === 'string' ? [req.body.token] : null);
    if (!lista) throw createAppError('DADOS_INVALIDOS', 'Envie uma lista de tokens para vincular.', 422);
    const tokens = [...new Set(lista.filter(t => typeof t === 'string'))].slice(0, 20);
    const repo = new SupabaseRepository(null);
    let vinculadas = 0;
    let jaVinculadas = 0;
    let ignoradas = 0;
    let conflitos = 0;
    for (const token of tokens) {
      if (!TOKEN_RE.test(token)) { ignoradas++; continue; }
      try {
        const r = await repo.vincularAcessoPorToken(req.clienteAuth.user_id, hashToken(token));
        if (!r || !r.encontrado) ignoradas++;
        else {
          vinculadas += Number(r.vinculados) || 0;
          jaVinculadas += Number(r.ja_vinculados) || 0;
        }
      } catch (err) {
        if (err && err.code === 'TOKEN_JA_VINCULADO') conflitos++;
        else throw err;
      }
    }
    res.json({ ok: true, data: { vinculadas, jaVinculadas, ignoradas, conflitos } });
  } catch (err) { next(err); }
});

// --- Listagem integral e gestão autenticada das reservas ---------------------

async function resolverContextoVinculado(userId, agendamentoId) {
  if (!UUID_RE.test(String(agendamentoId || ''))) {
    throw createAppError('NOT_FOUND', 'Agendamento não encontrado.', 404);
  }
  const vinculos = await new SupabaseRepository(null).listVinculosCliente(userId);
  const v = vinculos.find(x => x.agendamento_id === agendamentoId || (x.grupo_id && x.grupo_id === agendamentoId));
  if (!v) throw createAppError('NOT_FOUND', 'Agendamento não encontrado.', 404);
  const repo = new SupabaseRepository(String(v.empresa_id));
  const ctx = await contextoDoAgendamento(repo, v.agendamento_id, { buscarAcesso: true });
  if (!ctx) throw createAppError('NOT_FOUND', 'Agendamento não encontrado.', 404);
  return { ctx, vinculo: v };
}

async function montarSerieInfo(repo, ag) {
  if (!ag || !ag.serie_id) return null;
  const series = await repo.list('agendamento_series', { empresa_id: repo.empresaId, id: ag.serie_id });
  const s = series[0];
  if (!s) return { id: ag.serie_id, sequencia: ag.serie_seq || 1, total: null, frequencia: null };
  return { id: s.id, sequencia: ag.serie_seq || 1, total: Number(s.ocorrencias) || null, frequencia: s.frequencia || null };
}

router.get('/perfis-familiares', requireClienteAuth, async (req, res, next) => {
  try {
    limitarCliente(req, 'perfis', req.clienteAuth.user_id);
    const slug = req.query?.slug;
    const empresa = typeof slug === 'string' && SLUG_RE.test(slug) && await resolverEmpresaPorSlug(slug);
    const perfis = empresa ? await perfisVinculados(new SupabaseRepository(empresa), req.clienteAuth.user_id) : [];
    res.json({ ok: true, data: { perfis } });
  } catch (err) { next(err); }
});

router.get('/reservas/:id/carteira', requireClienteAuth, async (req, res, next) => {
  try {
    const userId = req.clienteAuth.user_id;
    limitarCliente(req, 'carteira', userId);
    const { ctx } = await resolverContextoVinculado(userId, req.params.id);
    const saldo = await saldoDasReservas(ctx.repo, userId, ctx.ag, relogioPublico().getTime());
    res.json({ ok: true, data: saldo });
  } catch (err) { next(err); }
});

router.get('/reservas', requireClienteAuth, async (req, res, next) => {
  try {
    limitarCliente(req, 'reservas', req.clienteAuth.user_id, { maxIpOverride: 120, maxChaveOverride: 60 });
    let empresaFiltro = null;
    const slug = typeof req.query?.slug === 'string' ? req.query.slug.trim().toLowerCase() : '';
    if (slug) {
      if (!SLUG_RE.test(slug)) return res.json({ ok: true, data: { proximos: [], historico: [], total: 0 } });
      empresaFiltro = await resolverEmpresaPorSlug(slug);
      if (!empresaFiltro) return res.json({ ok: true, data: { proximos: [], historico: [], total: 0 } });
    }
    const vinculos = await new SupabaseRepository(null).listVinculosCliente(req.clienteAuth.user_id, empresaFiltro);
    const vistos = new Set();
    const proximos = [];
    const historico = [];
    const agoraMs = relogioPublico().getTime();

    for (const v of vinculos) {
      const chave = v.grupo_id ? `g:${v.empresa_id}:${v.grupo_id}` : `a:${v.agendamento_id}`;
      if (vistos.has(chave)) continue;
      vistos.add(chave);
      const repo = new SupabaseRepository(String(v.empresa_id));
      const ctx = await contextoDoAgendamento(repo, v.agendamento_id, { buscarAcesso: true });
      if (!ctx) continue;
      // O registro antigo de uma remarcação ('reagendado') já foi substituído pelo novo vínculo;
      // oculta-o da lista do cliente para não duplicar visitas no histórico.
      if (ctx.ag.status === 'reagendado') continue;
      const serieInfo = await montarSerieInfo(repo, ctx.ag);
      const item = visao(ctx, { incluirId: true, serieInfo });
      const ehFuturoAtivo = STATUS_PROXIMOS.has(item.agendamento.status) && Date.parse(item.calendario.fimIso) > agoraMs;
      if (ehFuturoAtivo) proximos.push(item);
      else historico.push(item);
    }

    proximos.sort((a, b) => `${a.agendamento.data} ${a.agendamento.horario}`.localeCompare(`${b.agendamento.data} ${b.agendamento.horario}`));
    historico.sort((a, b) => `${b.agendamento.data} ${b.agendamento.horario}`.localeCompare(`${a.agendamento.data} ${a.agendamento.horario}`));
    res.json({ ok: true, data: { proximos, historico, total: proximos.length + historico.length } });
  } catch (err) { next(err); }
});

router.post('/reservas/:id/confirmar', requireClienteAuth, async (req, res, next) => {
  try {
    limitarCliente(req, 'reserva-acao', req.clienteAuth.user_id, { maxIpOverride: 60, maxChaveOverride: 30 });
    const { ctx } = await resolverContextoVinculado(req.clienteAuth.user_id, req.params.id);
    await executarConfirmacao(ctx, 'conta_cliente');
    const atualizado = await resolverContextoVinculado(req.clienteAuth.user_id, ctx.ag.id);
    const serieInfo = await montarSerieInfo(atualizado.ctx.repo, atualizado.ctx.ag);
    res.json({ ok: true, data: visao(atualizado.ctx, { incluirId: true, serieInfo }) });
  } catch (err) { next(err); }
});

router.post('/reservas/:id/cancelar', requireClienteAuth, async (req, res, next) => {
  try {
    limitarCliente(req, 'reserva-acao', req.clienteAuth.user_id, { maxIpOverride: 60, maxChaveOverride: 30 });
    const { ctx } = await resolverContextoVinculado(req.clienteAuth.user_id, req.params.id);
    await executarCancelamento(ctx, 'conta_cliente');
    const atualizado = await resolverContextoVinculado(req.clienteAuth.user_id, ctx.ag.id);
    const serieInfo = await montarSerieInfo(atualizado.ctx.repo, atualizado.ctx.ag);
    res.json({ ok: true, data: visao(atualizado.ctx, { incluirId: true, serieInfo }) });
  } catch (err) { next(err); }
});

router.post('/reservas/:id/horarios', requireClienteAuth, lerCorpo, async (req, res, next) => {
  try {
    limitarCliente(req, 'reserva-horarios', req.clienteAuth.user_id, { maxIpOverride: 120, maxChaveOverride: 60 });
    const { ctx } = await resolverContextoVinculado(req.clienteAuth.user_id, req.params.id);
    const { slots, opcoes, lim } = await slotsDaRemarcacao(ctx, req.body?.data);
    res.json({ ok: true, data: { data: req.body?.data, slots, ...(opcoes ? { opcoes } : {}), primeiroDia: lim.minimo.data, ultimoDia: lim.ultimoDia } });
  } catch (err) { next(err); }
});

router.post('/reservas/:id/remarcar', requireClienteAuth, lerCorpo, async (req, res, next) => {
  try {
    limitarCliente(req, 'reserva-acao', req.clienteAuth.user_id, { maxIpOverride: 60, maxChaveOverride: 30 });
    const { ctx } = await resolverContextoVinculado(req.clienteAuth.user_id, req.params.id);
    const feito = await executarRemarcacao(ctx, req.body || {}, { origem: 'conta_cliente', userId: req.clienteAuth.user_id });
    const atualizado = await resolverContextoVinculado(req.clienteAuth.user_id, feito.primeiroId);
    const serieInfo = await montarSerieInfo(atualizado.ctx.repo, atualizado.ctx.ag);
    res.json({ ok: true, data: visao(atualizado.ctx, { incluirId: true, serieInfo }) });
  } catch (err) { next(err); }
});

router.post('/reservas/:id/push', requireClienteAuth, lerCorpo, async (req, res, next) => {
  try {
    limitarCliente(req, 'reserva-acao', req.clienteAuth.user_id, { maxIpOverride: 60, maxChaveOverride: 30 });
    const { ctx } = await resolverContextoVinculado(req.clienteAuth.user_id, req.params.id);
    const acao = req.body?.acao;
    if (!['assinar', 'cancelar'].includes(acao)) {
      throw createAppError('DADOS_INVALIDOS', 'Dados inválidos.', 422);
    }
    if (acao === 'cancelar' && (!ctx.acesso || !ctx.acesso.id)) {
      return res.json({ ok: true, data: { ativo: false } });
    }
    if (acao === 'assinar') {
      if (!canalPush().ativo() || ctx.empresa.lembretes_push_ativo === false) {
        throw createAppError('PUSH_INDISPONIVEL', 'Os lembretes por notificação não estão disponíveis.', 422);
      }
      if (!['agendado', 'confirmado'].includes(ctx.ag.status)) {
        throw createAppError('AGENDAMENTO_MUDOU', 'Este agendamento acabou de mudar. Atualize a página.', 409);
      }
    }
    // Garante que exista um agendamento_acessos para pendurar a assinatura push (020)
    if (!ctx.acesso || !ctx.acesso.id) {
      await criarAcesso(ctx.repo, ctx.ag, { timeZone: env.APP_TIMEZONE, agora: relogioPublico() });
      const recarregado = await resolverContextoVinculado(req.clienteAuth.user_id, ctx.ag.id);
      return res.json({ ok: true, data: await executarPushAcesso(recarregado.ctx, req.body || {}) });
    }
    res.json({ ok: true, data: await executarPushAcesso(ctx, req.body || {}) });
  } catch (err) { next(err); }
});

// Erros nunca expõem detalhes internos do banco.
// eslint-disable-next-line no-unused-vars
router.use((err, req, res, next) => {
  if (res.headersSent) return next(err); // P2a: resposta já começou
  if (err && (err.publico || err.statusCode)) {
    const status = err.statusCode || 400;
    if (status < 500) {
      return res.status(status).json({ ok: false, error: { code: err.code || 'ERRO', message: err.message } });
    }
  }
  console.error('[cliente-portal] erro interno:', erroParaLog(err));
  res.status(500).json({ ok: false, error: { code: 'INDISPONIVEL_AGORA', message: 'Não foi possível concluir agora. Tente de novo em instantes.' } });
});

module.exports = { clientePortalRouter: router, resetRateLimitCliente, requireClienteAuth, configAuthCliente };
