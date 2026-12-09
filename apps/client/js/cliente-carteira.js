// Carteira local de reservas do aparelho (D-118) — resolve a perda de múltiplas reservas
// independentes no modo visitante (guest-first) sem depender de login obrigatório.
// Mantém compatibilidade integral com `hopeos.cliente.ultimoToken` e `hopeos.meuHorario.token`.
import { apiBaseDaUrl } from './api-base.js';
import { guardarSlugSalao, guardarUltimoLink, limparUltimoLink, ultimoTokenSessao } from './calendario-cliente.js';
import { tokenGuardado } from './push-cliente.js';

const CHAVE_CARTEIRA = 'hopeos.cliente.reservas.v1';
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const MAX_ITENS = 30;

function localStorageDisponivel() {
  try {
    localStorage.getItem(CHAVE_CARTEIRA);
    return true;
  } catch {
    return false;
  }
}

function lerBruto() {
  try {
    const raw = localStorage.getItem(CHAVE_CARTEIRA);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter(x => x && typeof x === 'object' && TOKEN_RE.test(String(x.token || '')));
  } catch {
    return [];
  }
}

function gravarBruto(lista) {
  try {
    localStorage.setItem(CHAVE_CARTEIRA, JSON.stringify(lista.slice(0, MAX_ITENS)));
  } catch { /* aparelho sem storage */ }
}

export function listarReservasLocais() {
  return lerBruto();
}

export function registrarReservaLocal({ token, slug = '', salaoNome = '', data = '', horario = '', servico = '' } = {}) {
  const limpo = String(token || '').trim();
  if (!TOKEN_RE.test(limpo)) return;
  const atuais = lerBruto().filter(x => x.token !== limpo);
  atuais.unshift({
    token: limpo,
    slug: String(slug || '').trim().toLowerCase(),
    salaoNome: String(salaoNome || '').trim(),
    data: String(data || '').trim(),
    horario: String(horario || '').trim(),
    servico: String(servico || '').trim(),
    atualizadoEm: new Date().toISOString()
  });
  gravarBruto(atuais);
  guardarUltimoLink(limpo);
  if (slug) guardarSlugSalao(slug);
}

export function removerTokenLocal(token) {
  const limpo = String(token || '').trim();
  if (!limpo) return;
  const atuais = lerBruto();
  const prox = atuais.filter(x => x.token !== limpo);
  if (prox.length !== atuais.length) gravarBruto(prox);
  if (ultimoTokenSessao() === limpo) limparUltimoLink();
}

export function removerTokensLocais(tokens = []) {
  const apagar = new Set((tokens || []).map(t => String(t || '').trim()).filter(Boolean));
  if (!apagar.size) return;
  const atuais = lerBruto();
  const prox = atuais.filter(x => !apagar.has(x.token));
  if (prox.length !== atuais.length) gravarBruto(prox);
  if (apagar.has(ultimoTokenSessao())) limparUltimoLink();
}

export function listarTokensLocais(extras = []) {
  const vistos = new Set();
  const out = [];
  const candidatos = [
    ...(Array.isArray(extras) ? extras : []),
    ...lerBruto().map(x => x.token),
    tokenGuardado()
  ];
  // Se localStorage funciona normalmente e foi limpo pelo usuário, não ressuscita token pelo sessionStorage.
  if (!localStorageDisponivel()) candidatos.push(ultimoTokenSessao());
  for (const t of candidatos) {
    const s = String(t || '').trim();
    if (TOKEN_RE.test(s) && !vistos.has(s)) {
      vistos.add(s);
      out.push(s);
    }
  }
  return out;
}

export function limparCarteiraLocal() {
  try { localStorage.removeItem(CHAVE_CARTEIRA); } catch { /* sem storage */ }
  limparUltimoLink();
}

export function urlMeusHorarios(slug = '', loc = location) {
  const u = new URL('meu-horario.html', loc.href);
  const apiBase = apiBaseDaUrl(loc);
  if (apiBase) u.searchParams.set('apiBase', apiBase);
  const limpo = String(slug || '').trim().toLowerCase();
  if (/^[a-z0-9-]{3,60}$/.test(limpo)) u.searchParams.set('s', limpo);
  return u.toString();
}

export function urlReagendar(slug, servicoIds = [], loc = location) {
  const limpo = String(slug || '').trim().toLowerCase();
  if (!/^[a-z0-9-]{3,60}$/.test(limpo)) return '';
  const u = new URL('agendar.html', loc.href);
  const apiBase = apiBaseDaUrl(loc);
  if (apiBase) u.searchParams.set('apiBase', apiBase);
  u.searchParams.set('s', limpo);
  const ids = (Array.isArray(servicoIds) ? servicoIds : [])
    .map(id => String(id || '').trim())
    .filter(id => /^[0-9a-f-]{36}$/i.test(id))
    .slice(0, 4);
  if (ids.length) u.searchParams.set('rebook', ids.join(','));
  return u.toString();
}

// O saldo financeiro depende da reserva autenticada e da unidade resolvida
// pelo servidor. Nunca é gravado na carteira de links do aparelho.
// Lotes de cashback com validade (aditivo na rota da carteira). Aceita só o que tem valor positivo e
// data válida ainda futura; ordena do vencimento mais próximo ao mais distante (ordem do resgate).
// `dias` arredonda para cima: 0,2 dia restante ainda é "vence hoje/amanhã" para o cliente.
export function lotesDaReserva(d, agoraMs = Date.now()) {
  const lista = Array.isArray(d?.lotes) ? d.lotes : [];
  return lista
    .filter(l => /^\d+$/.test(String(l?.valor_centavos)) && BigInt(l.valor_centavos) > 0n && Number.isFinite(Date.parse(l?.expira_em)))
    .map(l => {
      const expira = Date.parse(l.expira_em);
      return { valorCentavos: String(l.valor_centavos), expira, dias: Math.ceil((expira - agoraMs) / 86_400_000) };
    })
    .filter(l => l.expira > agoraMs)
    .sort((a, b) => a.expira - b.expira);
}

export function lerSaldoDaReserva(r) {
  const d = r?.corpo?.data;
  if (r?.status !== 200 || !d || !/^\d+$/.test(String(d.cashback_expiring)) ||
      !/^\d+$/.test(String(d.free_credit_non_expiring))) return null;
  return d;
}
