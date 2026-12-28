// Motor puro do calendário (D-127): grade do mês, seleção (um dia, período, várias datas, mês inteiro),
// limites e atalhos (para frente, para trás e de mês). Zero DOM, zero CSS, zero I/O: roda em Node (testes) e no navegador; serve ao Business hoje e
// ao App Cliente depois, sem arrastar código do ERP. Datas sempre 'AAAA-MM-DD'; semana de domingo a sábado,
// como a agenda. "Hoje" vem de quem chama (o app usa o fuso APP_TIMEZONE; o schema não tem fuso por unidade).

export const WEEKDAY_LABELS = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
export const WEEKDAY_NAMES = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
export const MONTH_NAMES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
export const SELECTION_MODES = ['single', 'range', 'multi', 'month'];
export const PRESET_KEYS = ['today', 'tomorrow', 'this_week', 'next_week', 'rest_of_month', 'next_month'];
// Atalhos para trás (D-082/D-088: comandas, estornos, caixa, painel): o que já aconteceu, até hoje.
export const PAST_PRESET_KEYS = ['today', 'yesterday', 'week_to_date', 'month_to_date', 'last_month'];
// Atalhos de mês inteiro (Ganhos, Assinantes): a meta é mensal e a comissão grava o mês de referência.
export const MONTH_PRESET_KEYS = ['this_month', 'last_month'];
// Teto de dias de um período (o servidor também limita em 92).
export const MAX_RANGE_DAYS = 92;
// Prioridade do único ponto por dia: alerta antes de estado, estado antes de atividade.
export const DOT_PRIORITY = ['conflict', 'closed', 'special', 'normal'];

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

// Data real (2027-02-29 não é).
export function isIsoDate(v) {
  if (typeof v !== 'string' || !ISO_RE.test(v)) return false;
  const [a, m, d] = v.split('-').map(Number);
  const x = new Date(Date.UTC(a, m - 1, d));
  return x.getUTCFullYear() === a && x.getUTCMonth() === m - 1 && x.getUTCDate() === d;
}

// Mês 1–12; estouro de dia ou mês é normalizado (toIso(2026, 13, 1) = '2027-01-01').
export function toIso(year, month, day) {
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
}

export function addDays(iso, n) {
  const [a, m, d] = iso.split('-').map(Number);
  return toIso(a, m, d + n);
}

// 'AAAA-MM' + n meses.
export function addMonths(ym, n) {
  const [a, m] = ym.split('-').map(Number);
  return toIso(a, m + n, 1).slice(0, 7);
}

// Dias do intervalo, contando as duas pontas.
export function daysBetween(start, end) {
  return Math.round((Date.parse(end + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / 864e5) + 1;
}

export const weekdayOf = iso => new Date(iso + 'T12:00:00Z').getUTCDay();

// Grade do mês (mês 1–12): sempre 6 semanas de 7 dias (altura fixa, sem salto ao trocar de mês).
export function buildMonthGrid(year, month) {
  const first = toIso(year, month, 1);
  const start = addDays(first, -weekdayOf(first));
  const weeks = [];
  for (let w = 0; w < 6; w++) {
    const week = [];
    for (let i = 0; i < 7; i++) {
      const isoDate = addDays(start, w * 7 + i);
      const [a, m, d] = isoDate.split('-').map(Number);
      week.push({ isoDate, day: d, weekday: i, inCurrentMonth: a === year && m === month });
    }
    weeks.push(week);
  }
  return weeks;
}

export function isDateDisabled(isoDate, minDate = null, maxDate = null) {
  return Boolean((minDate && isoDate < minDate) || (maxDate && isoDate > maxDate));
}

export function emptySelection(mode) {
  if (mode === 'range') return { start: null, end: null };
  if (mode === 'multi') return { dates: [] };
  if (mode === 'month') return { month: null };
  return { date: null };
}

// Próxima seleção depois de tocar em `clickedIso`. Nunca altera `current`.
//   single: o dia tocado;
//   range: primeiro toque abre (end null), segundo fecha em ordem; acima de maxRangeDays corta;
//          com o período completo, o próximo toque recomeça;
//   multi: liga e desliga a data (lista em ordem).
export function normalizeSelection(mode, current, clickedIso, { maxRangeDays = null } = {}) {
  if (!isIsoDate(clickedIso)) return current || emptySelection(mode);
  if (mode === 'range') {
    const c = current || {};
    if (!c.start || c.end) return { start: clickedIso, end: null };
    let [start, end] = [c.start, clickedIso].sort();
    if (maxRangeDays && daysBetween(start, end) > maxRangeDays) end = addDays(start, maxRangeDays - 1);
    return { start, end };
  }
  if (mode === 'month') return { month: ymOf(clickedIso) };
  if (mode === 'multi') {
    const set = new Set((current && current.dates) || []);
    if (set.has(clickedIso)) set.delete(clickedIso); else set.add(clickedIso);
    return { dates: [...set].sort() };
  }
  return { date: clickedIso };
}

export function isSelectionComplete(mode, sel) {
  if (!sel) return false;
  if (mode === 'range') return Boolean(sel.start && sel.end);
  if (mode === 'multi') return Array.isArray(sel.dates) && sel.dates.length > 0;
  if (mode === 'month') return Boolean(sel.month);
  return Boolean(sel.date);
}

// Papel do dia na seleção: 'start' | 'end' | 'single' (início = fim) | 'middle' | 'picked' | null.
export function selectionRole(mode, sel, isoDate) {
  if (!sel) return null;
  if (mode === 'range') {
    const end = sel.end || sel.start;
    if (!sel.start) return null;
    if (isoDate === sel.start && isoDate === end) return 'single';
    if (isoDate === sel.start) return 'start';
    if (isoDate === end) return 'end';
    return isoDate > sel.start && isoDate < end ? 'middle' : null;
  }
  if (mode === 'multi') return (sel.dates || []).includes(isoDate) ? 'picked' : null;
  return sel.date === isoDate ? 'single' : null;
}

// Atalhos: { start, end } ou null. Para frente (escala, folga), para trás (até hoje) e de mês inteiro.
// A semântica para trás é a da D-082: "Esta semana" e "Este mês" terminam hoje.
export function resolvePresetRange(presetKey, todayIso) {
  if (!isIsoDate(todayIso)) return null;
  const [a, m] = todayIso.split('-').map(Number);
  const dow = weekdayOf(todayIso);
  switch (presetKey) {
    case 'today': return { start: todayIso, end: todayIso };
    case 'tomorrow': { const t = addDays(todayIso, 1); return { start: t, end: t }; }
    case 'this_week': return { start: todayIso, end: addDays(todayIso, 6 - dow) };
    case 'next_week': { const s = addDays(todayIso, 7 - dow); return { start: s, end: addDays(s, 6) }; }
    case 'rest_of_month': return { start: todayIso, end: toIso(a, m + 1, 0) };
    case 'next_month': return { start: toIso(a, m + 1, 1), end: toIso(a, m + 2, 0) };
    case 'yesterday': { const t = addDays(todayIso, -1); return { start: t, end: t }; }
    case 'week_to_date': return { start: addDays(todayIso, -dow), end: todayIso };
    case 'month_to_date': return { start: toIso(a, m, 1), end: todayIso };
    case 'last_month': return { start: toIso(a, m - 1, 1), end: toIso(a, m, 0) };
    case 'last_7_days': return { start: addDays(todayIso, -6), end: todayIso };
    case 'next_7_days': return { start: todayIso, end: addDays(todayIso, 6) };
    case 'last_90_days': return { start: addDays(todayIso, -89), end: todayIso };
    case 'this_month': return { start: toIso(a, m, 1), end: toIso(a, m + 1, 0) };
    default: return null;
  }
}

// Atalho que dá exatamente o período (ou null): marca o chip certo quando a tela já chega com datas.
export function presetForRange(range, todayIso, keys = PRESET_KEYS) {
  if (!range || !range.start) return null;
  const end = range.end || range.start;
  return keys.find(k => { const r = resolvePresetRange(k, todayIso); return r && r.start === range.start && r.end === end; }) || null;
}

// O único ponto do dia, pela prioridade (null = sem ponto).
export function pickDot({ conflicts = 0, closed = false, special = false, appointments = 0 } = {}) {
  if (conflicts > 0) return 'conflict';
  if (closed) return 'closed';
  if (special) return 'special';
  if (appointments > 0) return 'normal';
  return null;
}

export const formatDayMonth = iso => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
// '27/11' ou '20/11 a 25/11'.
export const formatRange = (start, end) => (!end || start === end ? formatDayMonth(start) : formatDayMonth(start) + ' a ' + formatDayMonth(end));
export const monthTitle = (year, month) => `${MONTH_NAMES[month - 1].replace(/^./, c => c.toUpperCase())} de ${year}`;
export const ymOf = iso => iso.slice(0, 7);

// Os 12 meses do ano ('AAAA-MM'), para escolher um mês inteiro.
export function buildYearMonths(year) {
  return MONTH_NAMES.map((name, i) => ({ ym: `${year}-${String(i + 1).padStart(2, '0')}`, month: i + 1, name }));
}
