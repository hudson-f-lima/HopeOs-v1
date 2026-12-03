// Fonte única da verdade no backend para identidade visual multi-tenant (D-119).
// - Valida themeMode e themePrimaryHex.
// - Recalcula todos os tokens derivados (WCAG AA >= 4.5:1, hover, subtle, variantes escuras).
// - Gera CSS estático seguro (zero interpolação livre -> impossibilidade estrutural de CSS injection).
const crypto = require('crypto');
const { createAppError } = require('../errors');

const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
const THEME_MODES = ['auto', 'light', 'dark'];

function normalizarHex(valor) {
  const s = String(valor || '').trim();
  if (!HEX_RE.test(s)) return null;
  return s.toUpperCase();
}

function hexParaRgb(hex) {
  const h = normalizarHex(hex);
  if (!h) return null;
  return {
    r: parseInt(h.slice(1, 3), 16),
    g: parseInt(h.slice(3, 5), 16),
    b: parseInt(h.slice(5, 7), 16)
  };
}

function rgbParaHex(r, g, b) {
  const clamp = n => Math.max(0, Math.min(255, Math.round(n)));
  const to2 = n => clamp(n).toString(16).padStart(2, '0').toUpperCase();
  return `#${to2(r)}${to2(g)}${to2(b)}`;
}

function rgbParaHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (d !== 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: s * 100, l: l * 100 };
}

function hslParaRgb(h, s, l) {
  const hn = ((h % 360) + 360) % 360;
  const sn = Math.max(0, Math.min(100, s)) / 100;
  const ln = Math.max(0, Math.min(100, l)) / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = ln - c / 2;
  let r1 = 0, g1 = 0, b1 = 0;
  if (hn < 60) [r1, g1, b1] = [c, x, 0];
  else if (hn < 120) [r1, g1, b1] = [x, c, 0];
  else if (hn < 180) [r1, g1, b1] = [0, c, x];
  else if (hn < 240) [r1, g1, b1] = [0, x, c];
  else if (hn < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return {
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255)
  };
}

function luminanciaRelativa(hex) {
  const rgb = hexParaRgb(hex);
  if (!rgb) return 0;
  const lin = c => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(rgb.r) + 0.7152 * lin(rgb.g) + 0.0722 * lin(rgb.b);
}

function razaoContraste(hexA, hexB) {
  const la = luminanciaRelativa(hexA);
  const lb = luminanciaRelativa(hexB);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function ajustarParaContraste(hex, fundoHex, alvo, direcao) {
  let atual = normalizarHex(hex);
  if (!atual) return null;
  if (razaoContraste(atual, fundoHex) >= alvo) return atual;
  const rgb = hexParaRgb(atual);
  const hsl = rgbParaHsl(rgb.r, rgb.g, rgb.b);
  let l = hsl.l;
  for (let i = 0; i < 60; i++) {
    l = Math.max(4, Math.min(96, l + direcao * 1.5));
    const candRgb = hslParaRgb(hsl.h, hsl.s, l);
    atual = rgbParaHex(candRgb.r, candRgb.g, candRgb.b);
    if (razaoContraste(atual, fundoHex) >= alvo) return atual;
    if (l <= 4 || l >= 96) break;
  }
  return atual;
}

function calcularHoverHex(hex) {
  const rgb = hexParaRgb(hex);
  if (!rgb) return null;
  const hsl = rgbParaHsl(rgb.r, rgb.g, rgb.b);
  const novaL = hsl.l < 18 ? Math.min(96, hsl.l + 8) : Math.max(4, hsl.l - 8);
  const r2 = hslParaRgb(hsl.h, hsl.s, novaL);
  return rgbParaHex(r2.r, r2.g, r2.b);
}

function calcularSubtleRgba(hex, alpha = 0.12) {
  const rgb = hexParaRgb(hex);
  if (!rgb) return null;
  const a = Number(alpha).toFixed(2).replace(/0$/, '');
  return `rgba(${rgb.r},${rgb.g},${rgb.b},${a})`;
}

function derivarTokensMarca(primaryHexRaw) {
  let primaryHex = normalizarHex(primaryHexRaw);
  if (!primaryHex) return null;

  const cWhite0 = razaoContraste(primaryHex, '#FFFFFF');
  const cDark0 = razaoContraste(primaryHex, '#09090B');
  const onPrimaryHex = cWhite0 >= cDark0 ? '#FFFFFF' : '#09090B';

  if (Math.max(cWhite0, cDark0) < 4.5) {
    primaryHex = ajustarParaContraste(primaryHex, onPrimaryHex, 4.55, onPrimaryHex === '#FFFFFF' ? -1 : 1);
  }
  const contrasteBotao = Number(razaoContraste(primaryHex, onPrimaryHex).toFixed(2));
  const hoverHex = calcularHoverHex(primaryHex);
  const subtleRgba = calcularSubtleRgba(primaryHex, 0.12);

  const rgb = hexParaRgb(primaryHex);
  const hsl = rgbParaHsl(rgb.r, rgb.g, rgb.b);
  let darkPrimaryHex = primaryHex;
  let darkOnPrimaryHex = onPrimaryHex;
  let darkHoverHex = hoverHex;
  let darkSubtleRgba = calcularSubtleRgba(primaryHex, 0.18);

  if (hsl.s < 12 && hsl.l < 28) {
    darkPrimaryHex = '#FFFFFF';
    darkOnPrimaryHex = '#09090B';
    darkHoverHex = '#E4E4E7';
    darkSubtleRgba = 'rgba(255,255,255,0.14)';
  } else if (razaoContraste(primaryHex, '#18181B') < 2.6) {
    darkPrimaryHex = ajustarParaContraste(primaryHex, '#18181B', 3.4, 1);
    const dw = razaoContraste(darkPrimaryHex, '#FFFFFF');
    const dd = razaoContraste(darkPrimaryHex, '#09090B');
    darkOnPrimaryHex = dw >= dd ? '#FFFFFF' : '#09090B';
    if (Math.max(dw, dd) < 4.5) {
      darkPrimaryHex = ajustarParaContraste(darkPrimaryHex, darkOnPrimaryHex, 4.55, darkOnPrimaryHex === '#FFFFFF' ? -1 : 1);
    }
    darkHoverHex = calcularHoverHex(darkPrimaryHex);
    darkSubtleRgba = calcularSubtleRgba(darkPrimaryHex, 0.18);
  }

  const accentLightHex = ajustarParaContraste(primaryHex, '#FFFFFF', 4.5, -1);
  const accentDarkHex = ajustarParaContraste(darkPrimaryHex, '#18181B', 4.5, 1);

  return {
    primaryHex,
    onPrimaryHex,
    hoverHex,
    subtleRgba,
    contrasteBotao,
    darkPrimaryHex,
    darkOnPrimaryHex,
    darkHoverHex,
    darkSubtleRgba,
    accentLightHex,
    accentDarkHex
  };
}

const CAMPOS_PERMITIDOS_IDENTIDADE = new Set(['themeMode', 'themePrimaryHex', 'resetar']);

/**
 * Valida o payload de PATCH /empresa/identidade (ou /unidades/:id/identidade) e
 * recomputa todos os tokens derivados exclusivamente no servidor.
 */
function validarECalcularIdentidade(body, { permitirNullMode = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw createAppError('INVALID_PAYLOAD', 'Envie um objeto com os dados de identidade.', 422);
  }
  const extra = Object.keys(body).find(k => !CAMPOS_PERMITIDOS_IDENTIDADE.has(k));
  if (extra) {
    throw createAppError('FORBIDDEN_FIELD', `Campo não permitido: ${extra}`, 422, { field: extra });
  }

  const out = {};
  if (body.resetar === true) {
    return {
      theme_mode: permitirNullMode ? null : 'auto',
      theme_primary_hex: null,
      theme_on_primary_hex: null,
      theme_hover_hex: null,
      theme_subtle_rgba: null,
      theme_updated_at: new Date().toISOString()
    };
  }

  if (body.themeMode !== undefined) {
    if (body.themeMode === null && permitirNullMode) {
      out.theme_mode = null;
    } else {
      const m = String(body.themeMode || '').trim().toLowerCase();
      if (!THEME_MODES.includes(m)) {
        throw createAppError('INVALID_FIELD', 'themeMode deve ser auto, light ou dark.', 422, { field: 'themeMode' });
      }
      out.theme_mode = m;
    }
  }

  if (body.themePrimaryHex !== undefined) {
    if (body.themePrimaryHex === null || body.themePrimaryHex === '') {
      out.theme_primary_hex = null;
      out.theme_on_primary_hex = null;
      out.theme_hover_hex = null;
      out.theme_subtle_rgba = null;
    } else {
      const hex = normalizarHex(body.themePrimaryHex);
      if (!hex) {
        throw createAppError('INVALID_FIELD', 'themePrimaryHex deve ser um hexadecimal válido (#RRGGBB).', 422, { field: 'themePrimaryHex' });
      }
      const tokens = derivarTokensMarca(hex);
      out.theme_primary_hex = tokens.primaryHex;
      out.theme_on_primary_hex = tokens.onPrimaryHex;
      out.theme_hover_hex = tokens.hoverHex;
      out.theme_subtle_rgba = tokens.subtleRgba;
    }
  }

  if (!Object.keys(out).length) {
    throw createAppError('EMPTY_UPDATE', 'Nenhum campo válido para atualizar.', 422);
  }
  out.theme_updated_at = new Date().toISOString();
  return out;
}

/**
 * Resolve a identidade efetiva aplicando herança (unidade sobrescreve empresa quando preenchida).
 */
function resolverIdentidadeEfetiva(empresa, unidade = null) {
  const u = unidade || {};
  const e = empresa || {};
  const primaryHex = normalizarHex(u.theme_primary_hex) || normalizarHex(e.theme_primary_hex) || null;
  const themeMode = (u.theme_mode && THEME_MODES.includes(u.theme_mode))
    ? u.theme_mode
    : ((e.theme_mode && THEME_MODES.includes(e.theme_mode)) ? e.theme_mode : 'auto');
  const logoPath = u.logo_path || e.logo_path || null;
  const tokens = primaryHex ? derivarTokensMarca(primaryHex) : null;
  const updatedAt = u.theme_updated_at || e.theme_updated_at || null;
  const versao = crypto
    .createHash('sha256')
    .update(`${logoPath || ''}|${themeMode}|${primaryHex || ''}|${updatedAt || ''}`)
    .digest('hex')
    .slice(0, 12);

  return {
    temLogo: Boolean(logoPath),
    personalizado: Boolean(primaryHex || themeMode !== 'auto' || logoPath),
    themeMode,
    themePrimaryHex: tokens ? tokens.primaryHex : null,
    themeOnPrimaryHex: tokens ? tokens.onPrimaryHex : null,
    themeHoverHex: tokens ? tokens.hoverHex : null,
    themeSubtleRgba: tokens ? tokens.subtleRgba : null,
    contrasteBotao: tokens ? tokens.contrasteBotao : null,
    tokens,
    versao
  };
}

function identidadePublica(empresa, unidade = null) {
  const id = resolverIdentidadeEfetiva(empresa, unidade);
  return {
    temLogo: id.temLogo,
    personalizado: id.personalizado,
    themeMode: id.themeMode,
    themePrimaryHex: id.themePrimaryHex,
    themeOnPrimaryHex: id.themeOnPrimaryHex,
    themeHoverHex: id.themeHoverHex,
    themeSubtleRgba: id.themeSubtleRgba,
    contrasteBotao: id.contrasteBotao,
    versao: id.versao
  };
}

/**
 * Gera stylesheet determinístico e 100% imune a CSS injection.
 * Compatível com CSP estrita (style-src sem 'unsafe-inline') no App Cliente e na PWA Business.
 */
function gerarCssTema(empresa, { unidade = null, app = 'client' } = {}) {
  const id = resolverIdentidadeEfetiva(empresa, unidade);
  if (!id.tokens) {
    return '/* identidade padrao kortexos */\n';
  }
  const t = id.tokens;
  // Dupla validação defensiva antes de serializar CSS
  const hexes = [t.primaryHex, t.onPrimaryHex, t.hoverHex, t.darkPrimaryHex, t.darkOnPrimaryHex, t.darkHoverHex, t.accentLightHex, t.accentDarkHex];
  if (hexes.some(h => !HEX_RE.test(h))) {
    return '/* tokens invalidos ignorados */\n';
  }

  if (app === 'business') {
    return [
      '/* Identidade da marca — Portal Business (D-119) */',
      ':root[data-brand-scope="tenant"]{',
      `  --brand-primary:${t.primaryHex};`,
      `  --brand-on-primary:${t.onPrimaryHex};`,
      `  --brand-hover:${t.hoverHex};`,
      `  --brand-subtle:${t.subtleRgba};`,
      `  --brand-accent:${t.accentLightHex};`,
      '  --primary:var(--brand-primary);',
      '  --on-primary:var(--brand-on-primary);',
      '  --primary-soft:var(--brand-subtle);',
      '  --md-primary:var(--brand-primary);',
      '  --md-on-primary:var(--brand-on-primary);',
      '}',
      ':root[data-brand-scope="tenant"][data-theme="dark"]{',
      `  --brand-primary:${t.darkPrimaryHex};`,
      `  --brand-on-primary:${t.darkOnPrimaryHex};`,
      `  --brand-hover:${t.darkHoverHex};`,
      `  --brand-subtle:${t.darkSubtleRgba};`,
      `  --brand-accent:${t.accentDarkHex};`,
      '}',
      '@media (prefers-color-scheme:dark){',
      '  :root[data-brand-scope="tenant"]:not([data-theme="light"]){',
      `    --brand-primary:${t.darkPrimaryHex};`,
      `    --brand-on-primary:${t.darkOnPrimaryHex};`,
      `    --brand-hover:${t.darkHoverHex};`,
      `    --brand-subtle:${t.darkSubtleRgba};`,
      `    --brand-accent:${t.accentDarkHex};`,
      '  }',
      '}',
      ''
    ].join('\n');
  }

  // App Cliente (agendar.html / meu-horario.html)
  return [
    '/* Identidade White-Label — App Cliente (D-119) */',
    ':root[data-brand-scope="tenant"]{',
    `  --brand-primary:${t.primaryHex};`,
    `  --brand-on-primary:${t.onPrimaryHex};`,
    `  --brand-hover:${t.hoverHex};`,
    `  --brand-subtle:${t.subtleRgba};`,
    `  --brand-accent:${t.accentLightHex};`,
    '  --primaria:var(--brand-primary);',
    '  --primaria-escura:var(--brand-hover);',
    '  --sobre-primaria:var(--brand-on-primary);',
    '  --selecao:var(--brand-subtle);',
    '  --selecao-borda:var(--brand-accent);',
    '  --foco:var(--brand-accent);',
    '}',
    ':root[data-brand-scope="tenant"][data-theme="dark"]{',
    `  --brand-primary:${t.darkPrimaryHex};`,
    `  --brand-on-primary:${t.darkOnPrimaryHex};`,
    `  --brand-hover:${t.darkHoverHex};`,
    `  --brand-subtle:${t.darkSubtleRgba};`,
    `  --brand-accent:${t.accentDarkHex};`,
    '}',
    '@media (prefers-color-scheme:dark){',
    '  :root[data-brand-scope="tenant"]:not([data-theme="light"]){',
    `    --brand-primary:${t.darkPrimaryHex};`,
    `    --brand-on-primary:${t.darkOnPrimaryHex};`,
    `    --brand-hover:${t.darkHoverHex};`,
    `    --brand-subtle:${t.darkSubtleRgba};`,
    `    --brand-accent:${t.accentDarkHex};`,
    '  }',
    '}',
    ''
  ].join('\n');
}

module.exports = {
  HEX_RE,
  THEME_MODES,
  normalizarHex,
  luminanciaRelativa,
  razaoContraste,
  derivarTokensMarca,
  validarECalcularIdentidade,
  resolverIdentidadeEfetiva,
  identidadePublica,
  gerarCssTema
};
