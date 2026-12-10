// Máscara numérica RTL (estilo caixa eletrônico) para moeda (BRL) e porcentagem.
// Vive só na camada visual: o payload continua sendo `int` em centavos ou `number` (float),
// exatamente como cada rota já recebia. JS nativo (Intl), sem dependências, CSP estrita.
//
// Uso declarativo: <input data-mask="currency|percent" [data-allow-negative="true"]
//   [data-mask-optional="true"]>. Em template: `<input ${maskAttrs('currency', cents)} id="x"/>`.
// Opcional: enquanto o campo não for tocado (nem hidratado com valor), a leitura devolve `null`,
// para manter a diferença entre "não informado" e 0,00 no payload.
const NF = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MAX_DIGITS = 12;
const AFFIX = { currency: ['R$ ', ''], percent: ['', '%'] };
const SELECTOR = 'input[data-mask]';

function affix(type) { return AFFIX[type] || AFFIX.currency; }

// Centésimos (int) -> texto canônico. Nunca "NaN", "" nem "-0,00".
export function formatHundredths(h, type = 'currency', allowNegative = false) {
  const n = Math.trunc(Number(h)) || 0;
  const [pre, suf] = affix(type);
  return (allowNegative && n < 0 ? '-' : '') + pre + NF.format(Math.abs(n) / 100) + suf;
}

const digitsToHundredths = raw => Number(String(raw ?? '').replace(/\D/g, '').replace(/^0+/, '').slice(0, MAX_DIGITS) || 0);

// Digitação: "150" -> "1,50". Texto vazio -> zero.
export function maskRTL(raw, { type = 'currency', allowNegative = false } = {}) {
  const h = digitsToHundredths(raw);
  return formatHundredths(allowNegative && h > 0 && /-/.test(String(raw)) ? -h : h, type, allowNegative);
}

// Colagem: aceita decimal explícito ("12,5", "50.00", "1.250,50"); ponto único com 3 casas = milhar.
export function parseDecimalText(text) {
  let s = String(text ?? '').replace(/[^\d.,-]/g, '');
  const neg = s.includes('-');
  s = s.replace(/-/g, '');
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  let sep = lastComma;
  if (sep < 0 && lastDot >= 0 && s.indexOf('.') === lastDot && s.length - lastDot - 1 <= 2) sep = lastDot;
  let int = sep >= 0 ? s.slice(0, sep) : s;
  const frac = sep >= 0 ? s.slice(sep + 1).replace(/\D/g, '') : '';
  int = int.replace(/\D/g, '').replace(/^0+/, '').slice(0, MAX_DIGITS - 2);
  let h = Number(int || 0) * 100 + Number((frac + '00').slice(0, 2));
  if (frac.length > 2 && Number(frac[2]) >= 5) h += 1;
  return neg && h > 0 ? -h : h;
}

// Unmask: texto mascarado -> centavos (int) ou number (float). Nunca NaN.
export function unmaskToCents(text, { allowNegative = false } = {}) {
  const h = digitsToHundredths(text);
  return allowNegative && h > 0 && /-/.test(String(text)) ? -h : h;
}
export function unmaskToNumber(text, opts) { return unmaskToCents(text, opts) / 100; }

// Hidratação (banco -> tela). Centavos já são centésimos; `number` (50 ou 50.00) vira 5000. Nunca divide por 100.
const hasValue = v => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const toHundredths = (v, unit) => (!hasValue(v) ? 0
  : unit === 'cents' ? Math.round(Number(v)) : Math.round(Number((Number(v) * 100).toPrecision(15))));
const defaultUnit = type => (type === 'percent' ? 'number' : 'cents');

export const formatCents = (cents, opts = {}) => formatHundredths(toHundredths(cents, 'cents'), 'currency', opts.allowNegative);
export const formatReais = (reais, opts = {}) => formatHundredths(toHundredths(reais, 'number'), 'currency', opts.allowNegative);
export const formatPercent = (pct, opts = {}) => formatHundredths(toHundredths(pct, 'number'), 'percent', opts.allowNegative);

const optsOf = el => ({ type: el.dataset.mask, allowNegative: el.dataset.allowNegative === 'true' });
const hydratedNumbers = new WeakMap();

export function setMasked(el, value, unit, { preservePrecision = false } = {}) {
  if (!el) return;
  const { type, allowNegative } = optsOf(el);
  const valueUnit = unit || defaultUnit(type);
  el.value = formatHundredths(toHundredths(value, valueUnit), type, allowNegative);
  hydratedNumbers.delete(el);
  if (preservePrecision && valueUnit === 'number' && hasValue(value)) {
    hydratedNumbers.set(el, allowNegative ? Number(value) : Math.abs(Number(value)));
  }
  if (hasValue(value)) el.dataset.maskTouched = '1'; else delete el.dataset.maskTouched;
}

export function resetMasked(el) { setMasked(el, null); }

function readHundredths(el) {
  if (!el) return 0;
  if (el.dataset.maskOptional === 'true' && el.dataset.maskTouched !== '1') return null;
  return unmaskToCents(el.value, optsOf(el));
}
export function readCents(el) { return readHundredths(el); }
export function readNumber(el) {
  const h = readHundredths(el);
  return h === null ? null : hydratedNumbers.get(el) ?? h / 100;
}

// Atributos para campos criados por template. `touched:false` mostra um valor padrão sem enviá-lo.
export function maskAttrs(type, value, { unit, optional = false, allowNegative = false, touched } = {}) {
  const has = hasValue(value);
  const marcado = touched === undefined ? has : touched;
  const h = toHundredths(value, unit || defaultUnit(type));
  return `type="text" inputmode="numeric" autocomplete="off" data-mask="${type}"`
    + (optional ? ' data-mask-optional="true"' : '')
    + (allowNegative ? ' data-allow-negative="true"' : '')
    + (marcado ? ' data-mask-touched="1"' : '')
    + ` value="${formatHundredths(h, type, allowNegative)}"`;
}

// ---------- Binding por delegação (estáticos e dinâmicos) ----------
const isMasked = el => el instanceof HTMLInputElement && el.dataset.mask !== undefined;

function caretToEnd(el) {
  const fim = el.value.length - (el.dataset.mask === 'percent' ? 1 : 0);
  try { el.setSelectionRange(fim, fim); } catch { /* tipo sem seleção */ }
}

function ensureZero(el) {
  if (!el.value.trim()) el.value = formatHundredths(0, el.dataset.mask);
}

function aplicar(el, h) {
  el.dataset.maskTouched = '1';
  const { type, allowNegative } = optsOf(el);
  el.value = formatHundredths(h, type, allowNegative);
  caretToEnd(el);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function scan(raiz) {
  if (raiz.matches && raiz.matches(SELECTOR)) ensureZero(raiz);
  if (raiz.querySelectorAll) raiz.querySelectorAll(SELECTOR).forEach(ensureZero);
}

let iniciado = false;
export function initNumberMasks() {
  if (iniciado || typeof document === 'undefined') return;
  iniciado = true;
  const pendingPaste = new WeakMap();
  // Captura: a máscara roda antes dos handlers do próprio campo, que já leem o texto formatado.
  document.addEventListener('input', ev => {
    const el = ev.target;
    if (!isMasked(el)) return;
    hydratedNumbers.delete(el);
    if (pendingPaste.has(el)) {
      const pasted = pendingPaste.get(el);
      pendingPaste.delete(el);
      const { type, allowNegative } = optsOf(el);
      const h = parseDecimalText(pasted);
      el.dataset.maskTouched = '1';
      el.value = formatHundredths(allowNegative ? h : Math.abs(h), type, allowNegative);
      if (document.activeElement === el) caretToEnd(el);
      return;
    }
    if (/\d/.test(el.value)) el.dataset.maskTouched = '1';
    else delete el.dataset.maskTouched;
    const f = maskRTL(el.value, optsOf(el));
    if (el.value !== f) el.value = f;
    if (document.activeElement === el) caretToEnd(el);
  }, true);
  document.addEventListener('keydown', ev => {
    const el = ev.target;
    if (!isMasked(el) || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const { type, allowNegative } = optsOf(el);
    if (ev.key === 'Backspace' && el.selectionStart === el.selectionEnd) {
      ev.preventDefault();
      aplicar(el, Math.floor(unmaskToCents(el.value) / 10) * (allowNegative && /-/.test(el.value) ? -1 : 1));
    } else if (ev.key === 'Delete' && el.selectionStart === el.selectionEnd) {
      ev.preventDefault();
    } else if (ev.key === '-' && allowNegative) {
      ev.preventDefault();
      const h = unmaskToCents(el.value);
      aplicar(el, /-/.test(el.value) ? h : -h);
    } else if (ev.key === '-' || ev.key === '+') {
      ev.preventDefault();
    }
    void type;
  }, true);
  document.addEventListener('paste', ev => {
    const el = ev.target;
    if (!isMasked(el)) return;
    const text = ev.clipboardData ? ev.clipboardData.getData('text') : '';
    if (!text) return;
    pendingPaste.set(el, text);
    setTimeout(() => { if (pendingPaste.get(el) === text) pendingPaste.delete(el); }, 0);
  }, true);
  document.addEventListener('focusin', ev => {
    const el = ev.target;
    if (!isMasked(el)) return;
    ensureZero(el);
  });
  document.addEventListener('click', ev => {
    const el = ev.target;
    if (isMasked(el) && el.selectionStart === el.selectionEnd) caretToEnd(el);
  });
  document.addEventListener('focusout', ev => { if (isMasked(ev.target)) ensureZero(ev.target); });

  const ligar = () => {
    scan(document);
    new MutationObserver(muts => {
      for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) scan(n);
    }).observe(document.documentElement, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ligar, { once: true });
  else ligar();
}
