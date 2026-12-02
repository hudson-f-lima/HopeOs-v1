// Autenticação progressiva sem senha do App Cliente (D-118):
// - Guest-first: nunca exige login para explorar ou agendar.
// - Reutiliza Supabase Auth (Google, Apple, Magic Link e código OTP por e-mail) via /api/cliente/auth/*.
// - Chaves de storage isoladas (`hopeos.cliente.auth.*`), nunca contaminam a sessão do app Business.
// - PKCE nativo via Web Crypto API (zero SDK pesado no bundle do cliente).
// - Zero innerHTML com dados externos: todo texto entra por textContent.
import { listarTokensLocais } from './cliente-carteira.js';

const CHAVE_SESSAO = 'hopeos.cliente.auth.sessao.v1';
const CHAVE_PKCE = 'hopeos.cliente.auth.pkce.v1';
const CHAVE_AUTH_STATE = 'hopeos.cliente.auth.state.v1';
const KNOWN_SUPABASE_ORIGIN = 'https://gsttjozcmdvgstcpadiq.supabase.co';
const PKCE_TTL_MS = 15 * 60 * 1000;

let configCache = null;
let refreshEmVoo = null;

function base64url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function gerarState() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return base64url(bytes);
}

function anexarStateNaUrl(urlStr, state) {
  try {
    const u = new URL(urlStr, location.href);
    u.searchParams.set('auth_state', state);
    return u.toString();
  } catch {
    return urlStr;
  }
}

async function gerarPkce() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const verifier = base64url(bytes);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(hash)) };
}

export function sessaoCliente() {
  try {
    const raw = localStorage.getItem(CHAVE_SESSAO);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!obj || typeof obj.access_token !== 'string' || !obj.access_token) return null;
    return obj;
  } catch {
    return null;
  }
}

export function salvarSessaoCliente(sessao) {
  if (!sessao || !sessao.access_token) {
    try { localStorage.removeItem(CHAVE_SESSAO); } catch { /* ignora */ }
    return null;
  }
  const limpa = {
    access_token: sessao.access_token,
    refresh_token: sessao.refresh_token || null,
    expires_at: Number(sessao.expires_at) || (Math.floor(Date.now() / 1000) + (Number(sessao.expires_in) || 3600)),
    user: sessao.user ? { id: sessao.user.id, email: sessao.user.email || null } : null,
    perfil: sessao.perfil || null
  };
  try { localStorage.setItem(CHAVE_SESSAO, JSON.stringify(limpa)); } catch { /* sem storage */ }
  return limpa;
}

export function limparSessaoCliente() {
  try { localStorage.removeItem(CHAVE_SESSAO); } catch { /* ignora */ }
}

async function reqJson(url, { method = 'GET', body, token } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetch(url, {
      method,
      credentials: 'omit',
      cache: 'no-store',
      signal: ctrl.signal,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    let corpo = null;
    try { corpo = await res.json(); } catch { /* sem JSON */ }
    return { status: res.status, corpo };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function carregarConfigAuth(api) {
  if (configCache && configCache._api === api) return configCache;
  const r = await reqJson(`${api}/cliente/auth/config`);
  if (!r || r.status !== 200 || !r.corpo?.ok) {
    return { configured: false, supabaseUrl: null, providers: { google: false, apple: false, magicLink: false, otp: false }, privacidadeVersao: '2026-12-01' };
  }
  configCache = { ...r.corpo.data, _api: api };
  return configCache;
}

export async function tokenValidoCliente(api) {
  const s = sessaoCliente();
  if (!s) return null;
  const agora = Math.floor(Date.now() / 1000);
  if (s.expires_at && s.expires_at - agora > 60) return s.access_token;
  if (!s.refresh_token) {
    if (s.expires_at && s.expires_at <= agora) { limparSessaoCliente(); return null; }
    return s.access_token;
  }
  if (!refreshEmVoo) {
    refreshEmVoo = reqJson(`${api}/cliente/auth/refresh`, {
      method: 'POST',
      body: { refresh_token: s.refresh_token }
    }).then(r => {
      if (r && r.status === 200 && r.corpo?.ok && r.corpo.data?.access_token) {
        return salvarSessaoCliente(r.corpo.data).access_token;
      }
      if (r && (r.status === 401 || r.status === 403)) limparSessaoCliente();
      return null;
    }).finally(() => { refreshEmVoo = null; });
  }
  return refreshEmVoo;
}

export async function apiCliente(api, caminho, { method = 'GET', body } = {}) {
  const token = await tokenValidoCliente(api);
  if (!token) return { status: 401, corpo: { ok: false, error: { code: 'UNAUTHENTICATED', message: 'Sessão encerrada.' } } };
  const r = await reqJson(`${api}/cliente${caminho}`, { method, body, token });
  if (r && r.status === 401) limparSessaoCliente();
  return r;
}

export async function enviarMagicLink(api, email, redirectTo) {
  const state = gerarState();
  try {
    localStorage.setItem(CHAVE_AUTH_STATE, JSON.stringify({
      email,
      state,
      expiresAt: Date.now() + PKCE_TTL_MS
    }));
  } catch { /* sem storage */ }
  return reqJson(`${api}/cliente/auth/magic-link`, {
    method: 'POST',
    body: { email, redirectTo: redirectTo ? anexarStateNaUrl(redirectTo, state) : undefined }
  });
}

export async function verificarCodigoOtp(api, email, codigo, tokensExtras = []) {
  const r = await reqJson(`${api}/cliente/auth/verificar`, {
    method: 'POST',
    body: { email, codigo }
  });
  if (r && r.status === 200 && r.corpo?.ok && r.corpo.data?.access_token) {
    try { localStorage.removeItem(CHAVE_AUTH_STATE); } catch { /* ignora */ }
    salvarSessaoCliente(r.corpo.data);
    await vincularCarteiraLocal(api, tokensExtras);
  }
  return r;
}

function origemSupabaseSegura(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.origin === KNOWN_SUPABASE_ORIGIN) return u.origin;
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) &&
      ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    return local && (u.protocol === 'http:' || u.protocol === 'https:') ? u.origin : null;
  } catch {
    return null;
  }
}

export async function iniciarOAuthCliente(provider, config, redirectTo) {
  if (!['google', 'apple'].includes(provider)) throw new Error('Provedor inválido.');
  const origem = origemSupabaseSegura(config?.supabaseUrl);
  if (!origem || !config?.providers?.[provider]) throw new Error('Este método de acesso não está ativo.');
  const { verifier, challenge } = await gerarPkce();
  const state = gerarState();
  try {
    sessionStorage.setItem(CHAVE_PKCE, JSON.stringify({
      verifier,
      provider,
      state,
      expiresAt: Date.now() + PKCE_TTL_MS
    }));
  } catch { /* sem storage */ }
  const authUrl = new URL('/auth/v1/authorize', origem);
  authUrl.searchParams.set('provider', provider);
  authUrl.searchParams.set('redirect_to', anexarStateNaUrl(redirectTo, state));
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 's256');
  location.href = authUrl.toString();
}

function limparParametrosAuthUrl() {
  try {
    const u = new URL(location.href);
    for (const k of ['code', 'auth_state', 'error', 'error_description', 'error_code']) u.searchParams.delete(k);
    const hashParams = new URLSearchParams(u.hash.slice(1));
    if (hashParams.has('access_token') || hashParams.has('refresh_token') || hashParams.has('error')) {
      for (const k of ['access_token', 'refresh_token', 'expires_in', 'expires_at', 'token_type', 'type', 'error', 'error_description']) {
        hashParams.delete(k);
      }
      const restante = hashParams.toString();
      u.hash = restante ? `#${restante}` : '';
    }
    history.replaceState(null, '', u.toString());
  } catch { /* ignora */ }
}

export async function concluirCallbackAuth(api, tokensExtras = []) {
  const url = new URL(location.href);
  const code = url.searchParams.get('code');
  const authState = url.searchParams.get('auth_state');
  const hashParams = new URLSearchParams(location.hash.slice(1));
  const accessToken = hashParams.get('access_token');
  const refreshToken = hashParams.get('refresh_token');
  const authError = url.searchParams.get('error_description') || url.searchParams.get('error') || hashParams.get('error_description') || hashParams.get('error');

  if (authError) {
    limparParametrosAuthUrl();
    return { concluido: false, erro: 'Não foi possível concluir o acesso. Tente novamente.' };
  }

  if (code) {
    let pkce = null;
    try { pkce = JSON.parse(sessionStorage.getItem(CHAVE_PKCE) || 'null'); } catch { pkce = null; }
    try { sessionStorage.removeItem(CHAVE_PKCE); } catch { /* ignora */ }
    limparParametrosAuthUrl();
    if (!pkce || !pkce.verifier || !pkce.state || !authState || pkce.state !== authState || pkce.expiresAt < Date.now()) {
      return { concluido: false, erro: 'Sessão de acesso inválida ou expirada. Tente entrar novamente.' };
    }
    const r = await reqJson(`${api}/cliente/auth/trocar-codigo`, {
      method: 'POST',
      body: { code, codeVerifier: pkce.verifier }
    });
    if (!r || r.status !== 200 || !r.corpo?.ok) {
      return { concluido: false, erro: r?.corpo?.error?.message || 'Link de acesso inválido ou expirado.' };
    }
    salvarSessaoCliente(r.corpo.data);
    await vincularCarteiraLocal(api, tokensExtras);
    return { concluido: true, sessao: sessaoCliente() };
  }

  if (accessToken) {
    let intent = null;
    try { intent = JSON.parse(localStorage.getItem(CHAVE_AUTH_STATE) || 'null'); } catch { intent = null; }
    try { localStorage.removeItem(CHAVE_AUTH_STATE); } catch { /* ignora */ }
    limparParametrosAuthUrl();
    // Anti-Login-CSRF e anti-wallet-takeover: só aceita #access_token= iniciado neste navegador com state correspondente.
    if (!intent || !intent.state || !authState || intent.state !== authState || intent.expiresAt < Date.now()) {
      return { concluido: false, erro: 'Por segurança, solicite o acesso neste navegador ou digite o código de 6 dígitos enviado ao seu e-mail.' };
    }
    const r = await reqJson(`${api}/cliente/perfil`, { token: accessToken });
    if (!r || r.status !== 200 || !r.corpo?.ok) {
      return { concluido: false, erro: 'Link de acesso inválido ou expirado. Solicite um novo.' };
    }
    const perfil = r.corpo.data;
    if (intent.email && perfil.email && intent.email !== String(perfil.email).trim().toLowerCase()) {
      return { concluido: false, erro: 'O link aberto não corresponde ao e-mail solicitado neste navegador.' };
    }
    salvarSessaoCliente({
      access_token: accessToken,
      refresh_token: refreshToken || null,
      expires_in: Number(hashParams.get('expires_in')) || 3600,
      user: { id: perfil.userId, email: perfil.email },
      perfil
    });
    await vincularCarteiraLocal(api, tokensExtras);
    return { concluido: true, sessao: sessaoCliente() };
  }

  return { concluido: false };
}

export async function vincularCarteiraLocal(api, tokensExtras = []) {
  const tokens = listarTokensLocais(tokensExtras);
  if (!tokens.length) return { vinculadas: 0, jaVinculadas: 0, ignoradas: 0, conflitos: 0 };
  const r = await apiCliente(api, '/reservas/vincular', { method: 'POST', body: { tokens } });
  if (r && r.status === 200 && r.corpo?.ok) return r.corpo.data;
  return null;
}

export async function carregarPerfilCliente(api) {
  const r = await apiCliente(api, '/perfil');
  if (r && r.status === 200 && r.corpo?.ok) {
    const s = sessaoCliente();
    if (s) salvarSessaoCliente({ ...s, perfil: r.corpo.data });
    return r.corpo.data;
  }
  return null;
}

export async function atualizarPerfilCliente(api, patch) {
  const r = await apiCliente(api, '/perfil', { method: 'PATCH', body: patch });
  if (r && r.status === 200 && r.corpo?.ok) {
    const s = sessaoCliente();
    if (s) salvarSessaoCliente({ ...s, perfil: r.corpo.data });
  }
  return r;
}

export async function sairCliente(api) {
  const s = sessaoCliente();
  if (s && s.access_token) {
    await reqJson(`${api}/cliente/auth/logout`, { method: 'POST', token: s.access_token });
  }
  limparSessaoCliente();
}

// Controlador compartilhado do modal `<dialog id="dlgConta">` (Agendar + Meu horário).
export function iniciarDialogoConta({ dlg, getApi, getRedirectTo, getTokensExtras, onAuthChange, onToast }) {
  if (!dlg) return { abrir: () => {}, fechar: () => {} };
  const q = id => dlg.querySelector(`#${id}`);
  let ultimoEmail = '';
  let configAtual = null;

  function mostrarErro(msg) {
    const el = q('contaErro');
    if (!el) return;
    el.textContent = msg || '';
    el.hidden = !msg;
  }

  function mostrarStatus(msg) {
    const el = q('contaStatus');
    if (!el) return;
    el.textContent = msg || '';
    el.hidden = !msg;
  }

  function fechar() {
    if (typeof dlg.close === 'function' && dlg.open) dlg.close();
    else dlg.removeAttribute('open');
  }

  async function renderizar() {
    mostrarErro('');
    mostrarStatus('');
    const api = getApi();
    const s = sessaoCliente();
    const secLogin = q('contaSecLogin');
    const secOtp = q('contaSecOtp');
    const secPerfil = q('contaSecPerfil');

    if (s && api) {
      secLogin.hidden = true;
      secOtp.hidden = true;
      secPerfil.hidden = false;
      const perfil = (await carregarPerfilCliente(api)) || s.perfil || { nome: 'Cliente', email: s.user?.email || '', whatsapp: '', lembretesAtivos: true };
      q('contaEmailLogado').textContent = perfil.email || 'Conta verificada';
      q('contaNomeInput').value = perfil.nome || '';
      q('contaWhatsappInput').value = perfil.whatsapp || '';
      q('contaLembretesCheck').checked = perfil.lembretesAtivos !== false;
      const versao = perfil.privacidade?.versaoAtual || '2026-12-01';
      q('contaPrivacidadeTexto').textContent = `Seus agendamentos ficam vinculados apenas à sua identidade verificada (aviso LGPD ${versao}). Você pode sair deste aparelho a qualquer momento.`;
      return;
    }

    secPerfil.hidden = true;
    secOtp.hidden = true;
    secLogin.hidden = false;
    configAtual = api ? await carregarConfigAuth(api) : { providers: {} };
    const p = configAtual.providers || {};
    q('btnLoginGoogle').hidden = !p.google;
    q('btnLoginApple').hidden = !p.apple;
    q('formLoginEmail').hidden = !(p.magicLink || p.otp);
    q('contaIndisponivel').hidden = Boolean(p.google || p.apple || p.magicLink || p.otp);
  }

  async function abrir() {
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
    await renderizar();
  }

  q('btnFecharConta')?.addEventListener('click', fechar);
  dlg.addEventListener('click', ev => { if (ev.target === dlg) fechar(); });

  q('btnLoginGoogle')?.addEventListener('click', async () => {
    mostrarErro('');
    try { await iniciarOAuthCliente('google', configAtual, getRedirectTo()); }
    catch (err) { mostrarErro(err.message || 'Não foi possível abrir o Google agora.'); }
  });

  q('btnLoginApple')?.addEventListener('click', async () => {
    mostrarErro('');
    try { await iniciarOAuthCliente('apple', configAtual, getRedirectTo()); }
    catch (err) { mostrarErro(err.message || 'Não foi possível abrir o acesso Apple agora.'); }
  });

  q('formLoginEmail')?.addEventListener('submit', async ev => {
    ev.preventDefault();
    mostrarErro('');
    mostrarStatus('');
    const email = (q('contaEmailInput')?.value || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      mostrarErro('Informe um e-mail válido.');
      q('contaEmailInput')?.focus();
      return;
    }
    const btn = q('btnEnviarLink');
    btn.disabled = true;
    const r = await enviarMagicLink(getApi(), email, getRedirectTo());
    btn.disabled = false;
    if (!r) return mostrarErro('Não foi possível conectar agora. Tente novamente.');
    if (r.status !== 200 || !r.corpo?.ok) {
      return mostrarErro(r.corpo?.error?.message || 'Não foi possível enviar o acesso agora.');
    }
    ultimoEmail = email;
    if (r.corpo.data?.otpDisponivel) {
      q('contaSecLogin').hidden = true;
      q('contaSecOtp').hidden = false;
      q('contaOtpDestino').textContent = `Enviamos um link e um código para ${email}. Abra o link ou digite o código abaixo:`;
      q('contaOtpInput').value = '';
      q('contaOtpInput')?.focus();
    } else {
      mostrarStatus(r.corpo.data?.message || 'Enviamos o link de acesso para seu e-mail.');
    }
  });

  q('formLoginOtp')?.addEventListener('submit', async ev => {
    ev.preventDefault();
    mostrarErro('');
    const codigo = (q('contaOtpInput')?.value || '').replace(/\s+/g, '');
    if (!/^\d{6,8}$/.test(codigo)) {
      mostrarErro('Digite o código numérico recebido no seu e-mail.');
      q('contaOtpInput')?.focus();
      return;
    }
    const btn = q('btnConfirmarOtp');
    btn.disabled = true;
    const r = await verificarCodigoOtp(getApi(), ultimoEmail, codigo, getTokensExtras ? getTokensExtras() : []);
    btn.disabled = false;
    if (!r) return mostrarErro('Não foi possível conectar agora. Tente novamente.');
    if (r.status !== 200 || !r.corpo?.ok) {
      return mostrarErro(r.corpo?.error?.message || 'Código inválido ou expirado.');
    }
    fechar();
    if (onToast) onToast('Conta conectada! Seus horários foram sincronizados.');
    if (onAuthChange) await onAuthChange(sessaoCliente());
  });

  q('btnVoltarLogin')?.addEventListener('click', () => {
    mostrarErro('');
    q('contaSecOtp').hidden = true;
    q('contaSecLogin').hidden = false;
  });

  q('formPerfilCliente')?.addEventListener('submit', async ev => {
    ev.preventDefault();
    mostrarErro('');
    mostrarStatus('');
    const nome = (q('contaNomeInput')?.value || '').trim();
    const whatsapp = (q('contaWhatsappInput')?.value || '').trim();
    const lembretesAtivos = Boolean(q('contaLembretesCheck')?.checked);
    if (!nome) {
      mostrarErro('Informe seu nome.');
      q('contaNomeInput')?.focus();
      return;
    }
    const btn = q('btnSalvarPerfilCliente');
    btn.disabled = true;
    const r = await atualizarPerfilCliente(getApi(), { nome, whatsapp, lembretesAtivos });
    btn.disabled = false;
    if (!r) return mostrarErro('Não foi possível salvar agora.');
    if (r.status !== 200 || !r.corpo?.ok) {
      return mostrarErro(r.corpo?.error?.message || 'Não foi possível salvar os dados.');
    }
    mostrarStatus('Perfil atualizado.');
    if (onToast) onToast('Perfil atualizado.');
    if (onAuthChange) await onAuthChange(sessaoCliente());
  });

  q('btnSairConta')?.addEventListener('click', async () => {
    const btn = q('btnSairConta');
    btn.disabled = true;
    await sairCliente(getApi());
    btn.disabled = false;
    fechar();
    if (onToast) onToast('Você saiu da conta neste aparelho.');
    if (onAuthChange) await onAuthChange(null);
  });

  return { abrir, fechar, renderizar };
}
