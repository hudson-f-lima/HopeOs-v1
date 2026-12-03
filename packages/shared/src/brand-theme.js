// Motor de identidade visual multi-tenant e extração de paleta (D-119).
// Zero dependências externas: roda em Node (testes) e no navegador (Canvas 2D),
// 100% compatível com CSP estrita (script-src 'self').

export const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
export const THEME_MODES = ['auto', 'light', 'dark'];

export function normalizarHex(valor) {
  const s = String(valor || '').trim();
  if (!HEX_RE.test(s)) return null;
  return s.toUpperCase();
}

export function hexParaRgb(hex) {
  const h = normalizarHex(hex);
  if (!h) return null;
  return {
    r: parseInt(h.slice(1, 3), 16),
    g: parseInt(h.slice(3, 5), 16),
    b: parseInt(h.slice(5, 7), 16)
  };
}

export function rgbParaHex(r, g, b) {
  const clamp = n => Math.max(0, Math.min(255, Math.round(n)));
  const to2 = n => clamp(n).toString(16).padStart(2, '0').toUpperCase();
  return `#${to2(r)}${to2(g)}${to2(b)}`;
}

export function rgbParaHsl(r, g, b) {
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

export function hslParaRgb(h, s, l) {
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

export function luminanciaRelativa(hex) {
  const rgb = hexParaRgb(hex);
  if (!rgb) return 0;
  const lin = c => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(rgb.r) + 0.7152 * lin(rgb.g) + 0.0722 * lin(rgb.b);
}

export function razaoContraste(hexA, hexB) {
  const la = luminanciaRelativa(hexA);
  const lb = luminanciaRelativa(hexB);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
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
    const cand = rgbParaHex(candRgb.r, candRgb.g, candRgb.b);
    atual = cand;
    if (razaoContraste(cand, fundoHex) >= alvo) return cand;
    if (l <= 4 || l >= 96) break;
  }
  return atual;
}

export function calcularHoverHex(hex) {
  const rgb = hexParaRgb(hex);
  if (!rgb) return null;
  const hsl = rgbParaHsl(rgb.r, rgb.g, rgb.b);
  // Reduz 8% na luminosidade; em cores muito escuras (<18%, ex.: #18181B) eleva 8% para manter resposta visual.
  const novaL = hsl.l < 18 ? Math.min(96, hsl.l + 8) : Math.max(4, hsl.l - 8);
  const r2 = hslParaRgb(hsl.h, hsl.s, novaL);
  return rgbParaHex(r2.r, r2.g, r2.b);
}

export function calcularSubtleRgba(hex, alpha = 0.12) {
  const rgb = hexParaRgb(hex);
  if (!rgb) return null;
  const a = Number(alpha).toFixed(2).replace(/0$/, '');
  return `rgba(${rgb.r},${rgb.g},${rgb.b},${a})`;
}

/**
 * Deriva todos os tokens blindados por WCAG AA (>= 4.5:1) a partir da cor primária.
 * Trata logos monocromáticos (Preto Carvão #18181B no claro → Branco Puro #FFFFFF no escuro)
 * e garante contraste de texto/ícone sobre superfícies claras (#FFFFFF) e escuras (#18181B).
 */
export function derivarTokensMarca(primaryHexRaw) {
  let primaryHex = normalizarHex(primaryHexRaw);
  if (!primaryHex) return null;

  const cWhite0 = razaoContraste(primaryHex, '#FFFFFF');
  const cDark0 = razaoContraste(primaryHex, '#09090B');
  let onPrimaryHex = cWhite0 >= cDark0 ? '#FFFFFF' : '#09090B';

  // Garante WCAG AA >= 4.5:1 no botão mesmo na fronteira exata (~4.49:1).
  if (Math.max(cWhite0, cDark0) < 4.5) {
    primaryHex = ajustarParaContraste(primaryHex, onPrimaryHex, 4.55, onPrimaryHex === '#FFFFFF' ? -1 : 1);
  }
  const contrasteBotao = Number(razaoContraste(primaryHex, onPrimaryHex).toFixed(2));
  const hoverHex = calcularHoverHex(primaryHex);
  const subtleRgba = calcularSubtleRgba(primaryHex, 0.12);

  // Adaptação para o modo escuro (#09090B / cartão #18181B):
  const rgb = hexParaRgb(primaryHex);
  const hsl = rgbParaHsl(rgb.r, rgb.g, rgb.b);
  let darkPrimaryHex = primaryHex;
  let darkOnPrimaryHex = onPrimaryHex;
  let darkHoverHex = hoverHex;
  let darkSubtleRgba = calcularSubtleRgba(primaryHex, 0.18);

  if (hsl.s < 12 && hsl.l < 28) {
    // Logo monocromático preto/carvão: no modo escuro vira Branco Puro de alto contraste.
    darkPrimaryHex = '#FFFFFF';
    darkOnPrimaryHex = '#09090B';
    darkHoverHex = '#E4E4E7';
    darkSubtleRgba = 'rgba(255,255,255,0.14)';
  } else if (razaoContraste(primaryHex, '#18181B') < 2.6) {
    // Cor cromática muito escura (ex.: vinho profundo / azul-marinho): ilumina no escuro para destacar do cartão.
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

  // Cor de destaque para texto/ícones ativos sobre fundo claro (#FFFFFF) e escuro (#18181B) >= 4.5:1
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

function ajustarTomMetalico(hex) {
  const rgb = hexParaRgb(hex);
  if (!rgb) return hex;
  const { h, s, l } = rgbParaHsl(rgb.r, rgb.g, rgb.b);
  const croma = (Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b)) / 255;
  const eQuenteMetalico = (h >= 15 && h <= 58) || h >= 330 || h <= 15;
  // Tons metálicos/pastéis lavados (dourado claro, bege, champagne, rosê pálido): ajusta luminosidade para elegância legível.
  if (eQuenteMetalico && s >= 10 && croma <= 0.42 && l > 66) {
    const lAjustada = Math.max(46, Math.min(58, l - 22));
    const sAjustada = Math.min(58, Math.max(36, s));
    const out = hslParaRgb(h, sAjustada, lAjustada);
    return rgbParaHex(out.r, out.g, out.b);
  }
  return hex;
}

function distanciaRgb(a, b) {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/**
 * Núcleo puro de extração de paleta a partir de buffer RGBA (testável em Node sem DOM).
 * Aplica as regras do segmento Beleza, Barbearia & Wellness:
 *  - Ignora pixels transparentes (alpha < 128) e brancos quase puros (> #F4F4F5).
 *  - Trata logos 100% pretos / escala de cinza -> #18181B (claro) / #FFFFFF (escuro) + sugestão de atmosfera escura.
 *  - Ajusta tons metálicos lavados (dourado/cobre/rosê) mantendo elegância e legibilidade.
 */
export function extrairPaletaDePixels(rgba, width, height) {
  const totalPixels = Math.min(Math.floor((rgba?.length || 0) / 4), width * height);
  const amostrasBrutas = [];
  let validos = 0;
  let acromaticos = 0;
  let somaLum = 0;

  for (let i = 0; i < totalPixels; i++) {
    const idx = i * 4;
    const r = rgba[idx];
    const g = rgba[idx + 1];
    const b = rgba[idx + 2];
    const a = rgba[idx + 3];

    if (a < 128) continue;
    if (r > 244 && g > 244 && b > 244) continue; // > #F4F4F5

    validos++;
    const hsl = rgbParaHsl(r, g, b);
    somaLum += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

    if (hsl.s < 12) {
      acromaticos++;
      continue;
    }
    amostrasBrutas.push({ r, g, b, hsl });
  }

  // Sem pixels úteis ou logo predominantemente monocromático (preto/cinza — comum em barbearias minimalistas)
  if (!validos || !amostrasBrutas.length || (acromaticos / validos) >= 0.88) {
    return {
      monocromatico: true,
      atmosferaSugerida: 'dark',
      primariaSugerida: '#18181B',
      amostras: ['#18181B', '#27272A', '#B45309']
    };
  }

  // Quantização determinística em buckets (5 bits por canal = 32x32x32)
  const buckets = new Map();
  for (const p of amostrasBrutas) {
    const qr = p.r >> 3;
    const qg = p.g >> 3;
    const qb = p.b >> 3;
    const key = (qr << 10) | (qg << 5) | qb;
    let entry = buckets.get(key);
    if (!entry) {
      entry = { count: 0, sr: 0, sg: 0, sb: 0, peso: 0 };
      buckets.set(key, entry);
    }
    // Peso privilegia cores presentes com saturação limpa (sem perder tons metálicos elegantes)
    const pesoCroma = 0.65 + Math.min(1, p.hsl.s / 60) * 0.7;
    entry.count++;
    entry.sr += p.r;
    entry.sg += p.g;
    entry.sb += p.b;
    entry.peso += pesoCroma;
  }

  const candidatos = [...buckets.values()]
    .map(e => ({
      r: Math.round(e.sr / e.count),
      g: Math.round(e.sg / e.count),
      b: Math.round(e.sb / e.count),
      count: e.count,
      peso: e.peso
    }))
    .sort((a, b) => b.peso - a.peso);

  // Seleciona até 3 amostras visualmente distintas (distância RGB >= 42)
  const escolhidas = [];
  for (const c of candidatos) {
    if (escolhidas.every(e => distanciaRgb(c, e) >= 42)) {
      escolhidas.push(c);
      if (escolhidas.length === 3) break;
    }
  }
  if (!escolhidas.length && candidatos.length) escolhidas.push(candidatos[0]);

  const amostras = [];
  for (const c of escolhidas) {
    const rawHex = rgbParaHex(c.r, c.g, c.b);
    const ajustada = ajustarTomMetalico(rawHex);
    const tokens = derivarTokensMarca(ajustada);
    const finalHex = tokens ? tokens.primaryHex : ajustada;
    if (!amostras.includes(finalHex)) amostras.push(finalHex);
  }

  // Completa até 3 sugestões harmoniosas se o logo tiver só 1-2 cores sólidas
  if (amostras.length < 3) {
    const baseRgb = hexParaRgb(amostras[0]);
    const baseHsl = rgbParaHsl(baseRgb.r, baseRgb.g, baseRgb.b);
    const extras = [
      rgbParaHex(...Object.values(hslParaRgb(baseHsl.h, Math.min(90, baseHsl.s), Math.max(18, baseHsl.l - 14)))),
      '#18181B'
    ];
    for (const ex of extras) {
      if (amostras.length >= 3) break;
      const t = derivarTokensMarca(ex);
      if (t && !amostras.includes(t.primaryHex)) amostras.push(t.primaryHex);
    }
  }

  const lumMedia = somaLum / validos;
  const proporcaoEscura = acromaticos / validos;
  // Logos com bastante preto/dourado ou luminância média baixa sugerem atmosfera escura (barbearias/estúdios modernos)
  const atmosferaSugerida = (lumMedia < 0.28 || (proporcaoEscura > 0.45 && lumMedia < 0.45)) ? 'dark' : 'light';

  return {
    monocromatico: false,
    atmosferaSugerida,
    primariaSugerida: amostras[0],
    amostras
  };
}

/**
 * Extrai a paleta de um File/Blob ou HTMLImageElement no navegador via Canvas 2D.
 */
export async function extrairPaletaDeImagem(fileOuImg) {
  if (typeof document === 'undefined') {
    throw new Error('extrairPaletaDeImagem exige ambiente de navegador.');
  }
  let img = fileOuImg;
  let objectUrl = null;
  if (typeof Blob !== 'undefined' && fileOuImg instanceof Blob) {
    objectUrl = URL.createObjectURL(fileOuImg);
    img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Não foi possível ler a imagem enviada.'));
      el.src = objectUrl;
    });
  }
  try {
    const maxDim = 96;
    const natW = img.naturalWidth || img.width || maxDim;
    const natH = img.naturalHeight || img.height || maxDim;
    const escala = Math.min(1, maxDim / Math.max(natW, natH));
    const w = Math.max(1, Math.round(natW * escala));
    const h = Math.max(1, Math.round(natH * escala));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    return extrairPaletaDePixels(data, w, h);
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Aplica identidade White-Label no App Cliente (agendar.html e meu-horario.html)
 * sob CSP estrita (style-src sem 'unsafe-inline'): carrega tema.css da API via <link>,
 * aplica atmosfera (data-theme) e renderiza logotipo oficial se presente.
 */
export function aplicarIdentidadePublica({ apiBase, slug, identidade, logoEl = null, nomeSalao = '' } = {}) {
  if (typeof document === 'undefined' || !identidade) return;
  const raiz = document.documentElement;
  raiz.setAttribute('data-brand-scope', 'tenant');

  const modo = identidade.themeMode;
  if (modo === 'light' || modo === 'dark') raiz.setAttribute('data-theme', modo);
  else raiz.removeAttribute('data-theme');

  const metaCor = document.querySelector('meta[name="theme-color"]');
  if (metaCor) {
    if (modo === 'dark') metaCor.setAttribute('content', '#09090b');
    else if (modo === 'light') metaCor.setAttribute('content', '#fafafa');
    else if (normalizarHex(identidade.themePrimaryHex)) metaCor.setAttribute('content', identidade.themePrimaryHex);
  }

  const base = String(apiBase || '').replace(/\/+$/, '');
  const slugLimpo = String(slug || '').trim().toLowerCase();
  const versao = encodeURIComponent(String(identidade.versao || '1'));

  const linkId = 'temaEmpresaCss';
  let link = document.getElementById(linkId);
  if (base && slugLimpo && normalizarHex(identidade.themePrimaryHex)) {
    const href = `${base}/public/agendar/${encodeURIComponent(slugLimpo)}/tema.css?v=${versao}`;
    if (!link) {
      link = document.createElement('link');
      link.id = linkId;
      link.rel = 'stylesheet';
      document.head.appendChild(link);
    }
    if (link.getAttribute('href') !== href) link.setAttribute('href', href);
  } else if (link) {
    link.remove();
  }

  if (logoEl) {
    if (base && slugLimpo && identidade.temLogo) {
      const logoHref = `${base}/public/agendar/${encodeURIComponent(slugLimpo)}/logo?v=${versao}`;
      logoEl.alt = nomeSalao ? ('Logotipo ' + nomeSalao) : 'Logotipo do estabelecimento';
      logoEl.onerror = () => { logoEl.hidden = true; };
      if (logoEl.getAttribute('src') !== logoHref) logoEl.setAttribute('src', logoHref);
      logoEl.hidden = false;
    } else {
      logoEl.hidden = true;
      logoEl.removeAttribute('src');
    }
  }
}

