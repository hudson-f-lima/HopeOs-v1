// HopeDateCalendar (D-127): um calendário só para o Business, sobre o motor puro calendar-grid.js.
// Célula limpa: número (tabular), no máximo 1 ponto semântico (conflito > fechado > especial > normal)
// e o resto no aria-label; o detalhe do dia fica com quem usa (faixa ao tocar). Eventos delegados na raiz,
// nada inline (CSP). Atributos estáveis para testes: data-hope-cal, data-dia (+ .fora), data-cal-nav,
// data-atalho, data-dot.
//
// options: { mode: 'single'|'range'|'multi'|'month', presets: ['today', …, 'custom'] | null, initialPreset,
//            minDate, maxDate, maxRangeDays, today: () => 'AAAA-MM-DD', dayMeta: { iso: { dot, label,
//            appointmentsCount, muted } }, label, month: 'AAAA-MM', onSelect(selection, meta),
//            onMonthChange(year, month), onPartial(selection, meta), summary: false (sem o resumo próprio), presetLabels: { chave: 'Rótulo' }, hint: false }
// mode 'month' (Ganhos, Assinantes): a grade é a do ano (12 meses, um toque); seleção { month: 'AAAA-MM' };
// o Personalizado ("Escolher mês") abre e fecha a grade; data-cal-nav troca o ano; meses com data-mes.
// API: getSelection, setSelection, update({ dayMeta, selection }), setDayMeta, setStatus, setMode, reset,
//      goToMonth, month, refresh.
// onSelect só é chamado com a seleção completa (no período, depois do segundo toque).
import {
  WEEKDAY_LABELS, MONTH_NAMES, buildMonthGrid, normalizeSelection, isDateDisabled, resolvePresetRange,
  presetForRange, selectionRole, isSelectionComplete, emptySelection, addMonths, daysBetween, formatDayMonth,
  monthTitle, ymOf, formatRange, buildYearMonths
} from '../../calendar-grid.js';
import { escapeHtml } from '../../utils.js';

export const PRESET_LABELS = {
  today: 'Hoje', tomorrow: 'Amanhã', this_week: 'Esta semana', next_week: 'Próxima semana',
  rest_of_month: 'Resto do mês', next_month: 'Próximo mês', custom: 'Personalizado',
  yesterday: 'Ontem', week_to_date: 'Esta semana', month_to_date: 'Este mês', last_month: 'Mês anterior',
  last_90_days: '90 dias', this_month: 'Este mês',
  last_7_days: 'Últimos 7 dias', next_7_days: 'Próximos 7 dias'
};
export const DOT_LABELS = { conflict: 'conflito', closed: 'fechado', special: 'horário especial', normal: 'com agendamentos' };
// Legenda numa linha só em 390px.
export const DOT_SHORT_LABELS = { conflict: 'conflito', closed: 'fechado', special: 'especial', normal: 'agendado' };
export const FUTURE_PRESETS = ['today', 'tomorrow', 'this_week', 'next_week', 'rest_of_month', 'next_month', 'custom'];
// Para trás (comandas, estornos, caixa), Painel (+ 90 dias), um dia perto de hoje (lembretes) e mês inteiro (ganhos).
export const PAST_PRESETS = ['today', 'yesterday', 'week_to_date', 'month_to_date', 'last_month', 'custom'];
export const PAINEL_PRESETS = ['today', 'yesterday', 'week_to_date', 'month_to_date', 'last_month', 'last_90_days', 'custom'];
export const DAY_PRESETS = ['today', 'tomorrow', 'custom'];
export const MONTH_PRESETS = ['this_month', 'last_month', 'custom'];

const DICA = {
  single: 'Toque no dia.',
  range: 'Toque no primeiro dia e depois no último.',
  rangePending: 'Agora toque no último dia.',
  multi: 'Toque nas datas que quer escolher.',
  month: 'Toque no mês.'
};

export function createHopeDateCalendar(container, options = {}) {
  const today = options.today || (() => new Date().toISOString().slice(0, 10));
  let mode = options.mode || 'single';
  const presets = Array.isArray(options.presets) && options.presets.length ? options.presets : null;
  let dayMeta = options.dayMeta || {};
  let selection = options.selection || emptySelection(mode);
  let preset = presets ? (presets.includes(options.initialPreset) ? options.initialPreset : presets[0]) : null;
  let month = options.month || ymOf(today());
  let status = null; // null | { tipo: 'loading' } | { tipo: 'error', mensagem }
  let monthPickerOpen = false; // só no modo mês: a grade do ano abre no "Escolher mês" e fecha ao escolher
  const labels = { ...PRESET_LABELS, ...(mode === 'month' ? { custom: 'Escolher mês' } : {}), ...(options.presetLabels || {}) };
  const minDate = () => (typeof options.minDate === 'function' ? options.minDate() : options.minDate) || null;
  const maxDate = () => (typeof options.maxDate === 'function' ? options.maxDate() : options.maxDate) || null;

  if (presets && preset && preset !== 'custom') applyPresetSelection(preset);
  container.classList.add('hcal');
  container.setAttribute('data-hope-cal', '');

  function applyPresetSelection(key) {
    const r = resolvePresetRange(key, today());
    if (!r) return false;
    selection = mode === 'single' ? { date: r.start } : mode === 'month' ? { month: ymOf(r.start) } : { start: r.start, end: r.end };
    month = ymOf(r.start);
    return true;
  }

  const gridVisible = () => (mode === 'month' ? !presets || (preset === 'custom' && monthPickerOpen) : !presets || preset === 'custom');
  // Atalho do mês escolhido ('this_month', 'last_month') ou o Personalizado.
  const presetForMonth = ym => (presets || []).find(k => k !== 'custom' && (resolvePresetRange(k, today()) || {}).start?.slice(0, 7) === ym) || 'custom';

  function resumo() {
    if (mode === 'range') {
      if (selection.start && !selection.end) return 'A partir de ' + formatDayMonth(selection.start) + '…';
      if (!selection.start) return '';
      const n = daysBetween(selection.start, selection.end);
      return formatRange(selection.start, selection.end) + (n > 1 ? ' · ' + n + ' dias' : '');
    }
    if (mode === 'multi') return selection.dates.length ? selection.dates.length + ' data(s)' : '';
    if (mode === 'month') { if (!selection.month) return ''; const [a, m] = selection.month.split('-').map(Number); return monthTitle(a, m); }
    return selection.date ? formatDayMonth(selection.date) : '';
  }

  function celula(d, hoje, min, max) {
    const meta = dayMeta[d.isoDate] || {};
    const role = selectionRole(mode, selection, d.isoDate);
    const off = isDateDisabled(d.isoDate, min, max);
    const [, mm, dd] = d.isoDate.split('-').map(Number);
    const cls = ['hcal-dia'];
    if (!d.inCurrentMonth) cls.push('fora');
    if (d.isoDate === hoje) cls.push('hoje');
    if (role) cls.push('sel-' + role);
    if (meta.muted) cls.push('hcal-apagado');
    const partes = [dd + ' de ' + MONTH_NAMES[mm - 1]];
    if (d.isoDate === hoje) partes.push('hoje');
    if (meta.label) partes.push(meta.label);
    else if (meta.dot) partes.push(DOT_LABELS[meta.dot]);
    if (off) partes.push('indisponível');
    const dot = meta.dot && DOT_LABELS[meta.dot] ? meta.dot : '';
    return '<button type="button" class="' + cls.join(' ') + '" data-dia="' + d.isoDate + '"'
      + (dot ? ' data-dot="' + dot + '"' : '')
      + (off ? ' disabled' : '')
      + ' aria-label="' + escapeHtml(partes.join(', ')) + '"'
      + (role ? ' aria-pressed="true"' : mode === 'multi' ? ' aria-pressed="false"' : '') + '>'
      + '<span class="hcal-num">' + d.day + '</span>'
      + '<span class="hcal-dot" aria-hidden="true"></span></button>';
  }

  function render() {
    const hoje = today(); const min = minDate(); const max = maxDate();
    const [a, m] = month.split('-').map(Number);
    const rotulo = escapeHtml(options.label || 'Calendário');
    let html = '';
    if (presets) {
      html += '<div class="hcal-presets" role="group" aria-label="' + rotulo + '">'
        + presets.map(k => '<button type="button" class="hcal-chip' + (k === preset ? ' selected' : '') + '" data-atalho="' + k + '" aria-pressed="' + (k === preset) + '">' + escapeHtml(labels[k] || k) + '</button>').join('')
        + '</div>';
    }
    const r = resumo();
    if ((presets || mode === 'range') && options.summary !== false) html += '<p class="hcal-resumo" role="status">' + escapeHtml(r) + '</p>';
    if (gridVisible() && mode === 'month') html += gradeDoAno(a, rotulo, min, max);
    else if (gridVisible()) {
      const prevOff = min && addMonths(month, -1) < ymOf(min);
      const nextOff = max && addMonths(month, 1) > ymOf(max);
      const semanas = buildMonthGrid(a, m);
      html += '<div class="hcal-cal" role="group" aria-label="' + rotulo + '">'
        + '<div class="hcal-topo"><button type="button" class="hcal-nav" data-cal-nav="-1" aria-label="Mês anterior"' + (prevOff ? ' disabled' : '') + '>‹</button>'
        + '<b class="hcal-titulo" aria-live="polite">' + escapeHtml(monthTitle(a, m)) + '</b>'
        + '<button type="button" class="hcal-nav" data-cal-nav="1" aria-label="Próximo mês"' + (nextOff ? ' disabled' : '') + '>›</button></div>'
        + '<div class="hcal-grade"' + (status && status.tipo === 'loading' ? ' aria-busy="true"' : '') + '>'
        + WEEKDAY_LABELS.map(s => '<span class="hcal-sem" aria-hidden="true">' + s + '</span>').join('')
        + semanas.flat().map(d => celula(d, hoje, min, max)).join('')
        + '</div>'
        + (status && status.tipo === 'error'
          ? '<p class="hcal-erro" role="alert">' + escapeHtml(status.mensagem || 'Não deu para carregar o mês.') + ' <button type="button" class="hcal-chip" data-cal-retry>Tentar de novo</button></p>'
          : '')
        + (options.hint === false ? '' : '<p class="hcal-dica" role="status">' + (mode === 'range' && selection.start && !selection.end ? DICA.rangePending : DICA[mode]) + '</p>')
        + '</div>';
    }
    container.innerHTML = html;
  }

  // Grade do ano (modo mês): meses fora de minDate/maxDate ficam desligados.
  function gradeDoAno(ano, rotulo, min, max) {
    const minYm = min ? ymOf(min) : null; const maxYm = max ? ymOf(max) : null;
    const meses = buildYearMonths(ano).map(({ ym, name }) => {
      const off = (minYm && ym < minYm) || (maxYm && ym > maxYm);
      const sel = ym === selection.month;
      return '<button type="button" class="hcal-mes' + (sel ? ' sel-single' : '') + '" data-mes="' + ym + '"' + (off ? ' disabled' : '')
        + ' aria-pressed="' + sel + '" aria-label="' + escapeHtml(name + ' de ' + ano) + '">' + escapeHtml(name.slice(0, 3)) + '</button>';
    }).join('');
    const prevOff = minYm && Number(minYm.slice(0, 4)) >= ano;
    const nextOff = maxYm && Number(maxYm.slice(0, 4)) <= ano;
    return '<div class="hcal-cal" role="group" aria-label="' + rotulo + '">'
      + '<div class="hcal-topo"><button type="button" class="hcal-nav" data-cal-nav="-1" aria-label="Ano anterior"' + (prevOff ? ' disabled' : '') + '>‹</button>'
      + '<b class="hcal-titulo" aria-live="polite">' + ano + '</b>'
      + '<button type="button" class="hcal-nav" data-cal-nav="1" aria-label="Próximo ano"' + (nextOff ? ' disabled' : '') + '>›</button></div>'
      + '<div class="hcal-meses">' + meses + '</div></div>';
  }

  function emit(meta = {}) {
    // onPartial (opcional): o primeiro toque de um período, para quem mostra um resumo limpar o anterior.
    if (!isSelectionComplete(mode, selection) && mode !== 'multi') { if (options.onPartial) options.onPartial(api.getSelection(), meta); return; }
    if (options.onSelect) options.onSelect(api.getSelection(), meta);
  }

  function goTo(ym, avisar = true) {
    month = ym; render();
    if (avisar && options.onMonthChange) { const [a, m] = ym.split('-').map(Number); options.onMonthChange(a, m); }
  }

  container.addEventListener('click', ev => {
    const b = ev.target.closest && ev.target.closest('[data-atalho], [data-dia], [data-mes], [data-cal-nav], [data-cal-retry]');
    if (!b || b.disabled || !container.contains(b)) return;
    if (b.dataset.calRetry !== undefined) { if (options.onMonthChange) { const [a, m] = month.split('-').map(Number); options.onMonthChange(a, m); } return; }
    if (b.dataset.atalho) {
      preset = b.dataset.atalho;
      if (mode === 'month' && preset === 'custom') {
        monthPickerOpen = !monthPickerOpen;
        if (selection.month) month = selection.month;
        render(); return;
      }
      monthPickerOpen = false;
      if (preset === 'custom') {
        if (mode === 'range' && selection.start && !selection.end) selection = emptySelection(mode);
        month = ymOf((selection.end || selection.start || selection.date) || today());
        render(); return;
      }
      applyPresetSelection(preset); render(); emit({ preset, source: 'preset' }); return;
    }
    if (b.dataset.calNav) { goTo(addMonths(month, Number(b.dataset.calNav) * (mode === 'month' ? 12 : 1))); return; }
    if (b.dataset.mes) {
      selection = { month: b.dataset.mes }; month = b.dataset.mes; monthPickerOpen = false;
      if (presets) preset = presetForMonth(b.dataset.mes);
      render(); emit({ source: 'month', preset }); return;
    }
    const dia = b.dataset.dia;
    selection = normalizeSelection(mode, selection, dia, { maxRangeDays: options.maxRangeDays || null });
    if (presets) preset = 'custom';
    if (!ymOf(dia).startsWith(month)) month = ymOf(dia);
    render();
    emit({ source: 'day', isoDate: dia, day: dayMeta[dia] || null });
  });

  render();

  const api = {
    getSelection: () => (mode === 'multi' ? { dates: [...selection.dates] } : { ...selection }),
    getPreset: () => preset,
    getMode: () => mode,
    month: () => month,
    // Período ou dia vindo de fora (ex.: tocar num dia abre a folga naquele dia): marca o atalho que dá o
    // mesmo intervalo ou o Personalizado. Não chama onSelect.
    setSelection(sel) {
      if (mode === 'month') {
        if (!sel || !/^\d{4}-\d{2}$/.test(sel.month || '')) return;
        selection = { month: sel.month }; month = sel.month; monthPickerOpen = false;
        if (presets) preset = presetForMonth(sel.month);
        render(); return;
      }
      selection = mode === 'range' ? { start: sel.start, end: sel.end || sel.start } : mode === 'multi' ? { dates: [...(sel.dates || [])].sort() } : { date: sel.date || sel.start || null };
      if (presets) preset = presetForRange(mode === 'single' ? { start: selection.date } : selection, today(), presets.filter(k => k !== 'custom')) || 'custom';
      const ref = selection.end || selection.start || selection.date || (selection.dates && selection.dates[0]);
      if (ref) month = ymOf(ref);
      render();
    },
    reset() {
      selection = emptySelection(mode); monthPickerOpen = false;
      preset = presets ? (presets.includes(options.initialPreset) ? options.initialPreset : presets[0]) : null;
      if (presets && preset !== 'custom') applyPresetSelection(preset);
      render();
    },
    // Troca de modo (um dia, período, várias datas). Com { preserve: true }, a data já escolhida vira o
    // ponto de partida do novo modo, em vez de zerar a seleção (calendário de Escalas com 3 modos).
    // Não chama onSelect.
    setMode(m, { preserve = false } = {}) {
      if (m === mode) return;
      const ancora = preserve ? (selection.date || selection.start || (selection.dates || [])[0] || null) : null;
      mode = m;
      selection = !ancora || (minDate() && ancora < minDate()) ? emptySelection(mode)
        : mode === 'range' ? { start: ancora, end: ancora } : mode === 'multi' ? { dates: [ancora] } : { date: ancora };
      render();
    },
    setDayMeta(map) { dayMeta = map || {}; status = null; render(); },
    // Atualiza pontos e/ou seleção numa vez só (um render). Não chama onSelect.
    update({ dayMeta: map, selection: sel } = {}) {
      if (map) { dayMeta = map; status = null; }
      if (sel) return api.setSelection(sel);
      render();
    },
    setStatus(s) { status = s || null; render(); },
    goToMonth(ym, avisar = false) { goTo(ym, avisar); },
    refresh: render
  };
  return api;
}
