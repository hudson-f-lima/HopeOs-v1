import { apiBaseDaUrl } from './api-base.js';

// Configuração de publicação, nunca um override recebido pela URL do usuário.
export function normalizeClientBase(value) {
  if (value === '' || value == null) return '';
  if (typeof value !== 'string' || /[\s\\?#]/.test(value)) throw new Error('Base do cliente deve ser uma URL sem espaços, barras invertidas, query ou fragmento.');
  let url;
  try { url = new URL(value); } catch { throw new Error('Base do cliente deve ser uma URL absoluta HTTP(S).'); }
  if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash) {
    throw new Error('Base do cliente deve usar HTTP(S), sem credenciais, query ou fragmento.');
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url.href;
}

export function clientPageUrl(page, { location, baseUrl = '', slug, token } = {}) {
  if (!['agendar.html', 'meu-horario.html'].includes(page)) throw new Error('Página cliente desconhecida.');
  const url = new URL(page, normalizeClientBase(baseUrl) || location.href);
  if (slug != null) url.searchParams.set('s', slug);
  const apiBase = apiBaseDaUrl(location);
  if (apiBase) url.searchParams.set('apiBase', apiBase);
  if (token != null) url.hash = new URLSearchParams({ t: token }).toString();
  return url.href;
}
