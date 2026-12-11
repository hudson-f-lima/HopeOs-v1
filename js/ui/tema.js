// Seletor de tema em Conta (D-031) + Tema Dinâmico da Marca do Estabelecimento (D-119).
// Precedência (Opção A aprovada):
// - Escolha pessoal em Minha Conta ('claro' | 'escuro') prevalece neste aparelho.
// - Quando o usuário está em 'auto' (padrão), usa a atmosfera definida pelo salão (themeMode).
// - Tokens --brand-* são derivados com contraste WCAG AA >= 4,5:1 e escopados a data-brand-scope="tenant".
import { derivarTokensMarca } from '../brand-theme.js';

const CHAVE = 'hopeos.tema';
const COR_BARRA = { light: '#fafafa', dark: '#09090b' };
const BRAND_VARS = ['--brand-primary', '--brand-on-primary', '--brand-hover', '--brand-subtle', '--brand-accent'];

let identidadeAtiva = null;
let mediaDark = null;
let controlesVinculados = false;

function preferenciaPessoal() {
  try {
    const t = localStorage.getItem(CHAVE);
    return t === 'claro' || t === 'escuro' ? t : 'auto';
  } catch (_) {
    return 'auto';
  }
}

function modoEfetivoAtual() {
  const pessoal = preferenciaPessoal();
  if (pessoal === 'claro') return 'light';
  if (pessoal === 'escuro') return 'dark';
  const empresaModo = identidadeAtiva?.themeMode;
  if (empresaModo === 'light' || empresaModo === 'dark') return empresaModo;
  const sysDark = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  return sysDark ? 'dark' : 'light';
}

function aplicarTokensCor() {
  const raiz = document.documentElement;
  if (!identidadeAtiva?.themePrimaryHex) {
    for (const v of BRAND_VARS) raiz.style.removeProperty(v);
    return;
  }
  const tokens = derivarTokensMarca(identidadeAtiva.themePrimaryHex);
  if (!tokens) {
    for (const v of BRAND_VARS) raiz.style.removeProperty(v);
    return;
  }
  const escuro = modoEfetivoAtual() === 'dark';
  raiz.setAttribute('data-brand-scope', 'tenant');
  raiz.style.setProperty('--brand-primary', escuro ? tokens.darkPrimaryHex : tokens.primaryHex);
  raiz.style.setProperty('--brand-on-primary', escuro ? tokens.darkOnPrimaryHex : tokens.onPrimaryHex);
  raiz.style.setProperty('--brand-hover', escuro ? tokens.darkHoverHex : tokens.hoverHex);
  raiz.style.setProperty('--brand-subtle', escuro ? tokens.darkSubtleRgba : tokens.subtleRgba);
  raiz.style.setProperty('--brand-accent', escuro ? tokens.accentDarkHex : tokens.accentLightHex);
}


function sincronizarSwitch() {
  const input = document.getElementById('gestaoThemeSwitch');
  if (!input) return;
  const modo = document.documentElement.getAttribute('data-theme');
  const escuro = modo === 'dark' || (!modo && Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches));
  input.checked = escuro;
  input.setAttribute('aria-checked', String(escuro));
}

function escolherTema(valor) {
  try {
    if (valor === 'auto') localStorage.removeItem(CHAVE);
    else localStorage.setItem(CHAVE, valor);
  } catch (_) { /* mantém o comportamento local mesmo sem armazenamento */ }
  aplicar(valor);
}

function aplicar(temaPessoal) {
  const raiz = document.documentElement;
  const empresaModo = identidadeAtiva?.themeMode;
  let temaFinal = null;
  if (temaPessoal === 'claro') temaFinal = 'light';
  else if (temaPessoal === 'escuro') temaFinal = 'dark';
  else if (empresaModo === 'light' || empresaModo === 'dark') temaFinal = empresaModo;

  if (temaFinal === 'light') raiz.setAttribute('data-theme', 'light');
  else if (temaFinal === 'dark') raiz.setAttribute('data-theme', 'dark');
  else raiz.removeAttribute('data-theme');

  document.querySelectorAll('meta[name="theme-color"]').forEach(m => {
    const original = m.dataset.original || m.getAttribute('content');
    m.dataset.original = original;
    m.setAttribute('content', temaFinal === 'light' ? COR_BARRA.light : temaFinal === 'dark' ? COR_BARRA.dark : original);
  });
  aplicarTokensCor();
  document.querySelectorAll('input[name="tema"]').forEach(input => { input.checked = input.value === temaPessoal; });
  sincronizarSwitch();
}

export function aplicarTemaEmpresa(identidade) {
  identidadeAtiva = identidade || null;
  document.documentElement.setAttribute('data-brand-scope', 'tenant');
  aplicar(preferenciaPessoal());
}

export function limparTemaEmpresa() {
  identidadeAtiva = null;
  const raiz = document.documentElement;
  for (const v of BRAND_VARS) raiz.style.removeProperty(v);
  raiz.removeAttribute('data-role');
  aplicar(preferenciaPessoal());
}

export function initTema() {
  const atual = preferenciaPessoal();
  aplicar(atual);
  if (!controlesVinculados) {
    document.querySelectorAll('input[name="tema"]').forEach(input => {
      input.addEventListener('change', () => { if (input.checked) escolherTema(input.value); });
    });
    document.getElementById('gestaoThemeSwitch')?.addEventListener('change', ev => {
      escolherTema(ev.currentTarget.checked ? 'escuro' : 'claro');
    });
    controlesVinculados = true;
  }
  if (typeof window !== 'undefined' && window.matchMedia && !mediaDark) {
    mediaDark = window.matchMedia('(prefers-color-scheme: dark)');
    mediaDark.addEventListener?.('change', () => { aplicarTokensCor(); sincronizarSwitch(); });
  }
}
