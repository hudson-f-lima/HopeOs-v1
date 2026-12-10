// Configuração estática de runtime (CSP-safe 'self') para evitar roundtrip de ./config.json
// fora de ambientes loopback (localhost, 127.0.0.1, [::1]).
// O valor de DEFAULT_API_BASE é sincronizado no build a partir de packages/shared/public/config.json.

export const DEFAULT_API_BASE = "https://hopeos-v1.onrender.com/api";

export function isLoopbackHost(loc) {
  const raw = typeof loc === 'string' ? loc : loc?.hostname;
  const host = String(raw || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

export async function resolveRuntimeApiBase({
  location = globalThis.location,
  fetchImpl = globalThis.fetch,
  override,
} = {}) {
  if (override) return String(override).trim().replace(/\/+$/, '');
  if (!isLoopbackHost(location) && DEFAULT_API_BASE) {
    return DEFAULT_API_BASE.replace(/\/+$/, '');
  }
  const res = await fetchImpl('./config.json', { cache: 'no-store' });
  if (!res || !res.ok) {
    const err = new Error('Não foi possível carregar a configuração do app.');
    err.status = res?.status || 503;
    throw err;
  }
  const cfg = await res.json();
  if (!cfg || !cfg.apiBase) {
    const err = new Error('config.json sem apiBase');
    err.status = 503;
    throw err;
  }
  return String(cfg.apiBase).trim().replace(/\/+$/, '');
}
