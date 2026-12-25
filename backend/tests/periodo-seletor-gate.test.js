// Seletor de período (D-088) sobre o HopeDateCalendar (D-127, fase 2): o motor puro
// packages/shared/src/calendarGrid.js e o componente js/ui/components/dateCalendar.js com um DOM mínimo.
// O antigo js/ui/periodo.js saiu; os valores esperados são os mesmos da D-082/D-088.
// Hoje fixo = 2026-11-27 (sexta-feira).
//   P01 atalhos para trás (Comandas, Estornos, Caixa, Painel) como na D-082;
//   P02 atalhos para frente (escala, folga): amanhã, esta semana até sábado, próxima semana dom–sáb,
//       resto do mês, próximo mês;
//   P03 calendário: para trás nada depois de hoje; para frente nada antes de hoje;
//   P04 período: começa em "Hoje" sem consultar; o primeiro toque do Personalizado não consulta; o segundo
//       consulta o intervalo em ordem; acima de 92 dias corta em 92;
//   P05 período para frente: sem atalhos para trás e "Próxima semana" consulta dom–sáb;
//   P06 um dia (Lembretes) ±30 dias; P07 setSelection/reset; P08 mês (Ganhos, Assinantes);
//   P15 troca de modo preservando a data (calendário de Escalas com 3 modos).
//   P09–P14 (D-127): motor puro do HopeDateCalendar (grade, seleção, limites, atalhos com paridade D-088,
//       ponto do dia) e o componente com DOM mínimo.
const assert = require('assert');
const { resolve } = require('path');
const { pathToFileURL } = require('url');
const raiz = resolve(__dirname, '../..');
const HOJE = '2026-11-27';

const tests = [];
const test = (n, f) => tests.push({ n, f });

function raizFalsa() {
  let ouvinte = null;
  const r = {
    innerHTML: '',
    addEventListener: (tipo, f) => { if (tipo === 'click') ouvinte = f; },
    contains: () => true,
    clicar(dataset, disabled = false) { ouvinte({ target: { closest: () => ({ dataset, disabled }) } }); }
  };
  return r;
}

(async () => {
  // ---- D-127 fase 2: tudo sobre o HopeDateCalendar (motor + componente). Mesmos valores da D-082/D-088. ----
  const C = await import(pathToFileURL(resolve(raiz, 'packages/shared/src/calendarGrid.js')));
  const H = await import(pathToFileURL(resolve(raiz, 'js/ui/components/dateCalendar.js')));
  const montar = opts => { const r = Object.assign(raizFalsa(), { classList: { add() {} }, setAttribute() {} }); const chamadas = []; const cal = H.createHopeDateCalendar(r, { today: () => HOJE, onSelect: s => chamadas.push(s), ...opts }); return { r, cal, chamadas }; };

  test('P01 atalhos para trás (Comandas, Estornos, Caixa, Painel) como na D-082', () => {
    assert.deepStrictEqual(H.PAST_PRESETS, ['today', 'yesterday', 'week_to_date', 'month_to_date', 'last_month', 'custom']);
    assert.deepStrictEqual(H.PAST_PRESETS.map(k => H.PRESET_LABELS[k]), ['Hoje', 'Ontem', 'Esta semana', 'Este mês', 'Mês anterior', 'Personalizado']);
    assert.deepStrictEqual(C.resolvePresetRange('yesterday', HOJE), { start: '2026-11-26', end: '2026-11-26' });
    assert.deepStrictEqual(C.resolvePresetRange('week_to_date', HOJE), { start: '2026-11-22', end: HOJE }, 'domingo até hoje');
    assert.deepStrictEqual(C.resolvePresetRange('month_to_date', HOJE), { start: '2026-11-01', end: HOJE }, 'dia 1 até hoje');
    assert.deepStrictEqual(C.resolvePresetRange('last_month', HOJE), { start: '2026-10-01', end: '2026-10-31' });
    assert.deepStrictEqual(C.resolvePresetRange('last_month', '2027-01-15'), { start: '2026-12-01', end: '2026-12-31' }, 'virada de ano');
    assert.deepStrictEqual(C.resolvePresetRange('last_month', '2028-03-31'), { start: '2028-02-01', end: '2028-02-29' }, 'fevereiro bissexto');
    assert.deepStrictEqual(C.resolvePresetRange('week_to_date', '2026-11-29'), { start: '2026-11-29', end: '2026-11-29' }, 'no domingo, só hoje');
    assert.deepStrictEqual(C.resolvePresetRange('this_month', HOJE), { start: '2026-11-01', end: '2026-11-30' });
    assert.strictEqual(C.MAX_RANGE_DAYS, 92);
    assert.strictEqual(C.formatRange('2026-11-20', '2026-11-25'), '20/11 a 25/11');
    assert.strictEqual(C.formatRange(HOJE, HOJE), '27/11');
  });

  test('P02 atalhos para frente', () => {
    assert.deepStrictEqual(H.FUTURE_PRESETS, ['today', 'tomorrow', 'this_week', 'next_week', 'rest_of_month', 'next_month', 'custom']);
    assert.deepStrictEqual(C.resolvePresetRange('tomorrow', HOJE), { start: '2026-11-28', end: '2026-11-28' });
    assert.deepStrictEqual(C.resolvePresetRange('this_week', HOJE), { start: HOJE, end: '2026-11-28' });
    assert.deepStrictEqual(C.resolvePresetRange('next_week', HOJE), { start: '2026-11-29', end: '2026-12-05' });
    assert.deepStrictEqual(C.resolvePresetRange('rest_of_month', HOJE), { start: HOJE, end: '2026-11-30' });
    assert.deepStrictEqual(C.resolvePresetRange('next_month', HOJE), { start: '2026-12-01', end: '2026-12-31' });
    assert.deepStrictEqual(C.resolvePresetRange('next_month', '2026-12-15'), { start: '2027-01-01', end: '2027-01-31' }, 'virada de ano');
  });

  test('P03 calendário para trás: nada depois de hoje; para frente: nada antes de hoje', () => {
    const tras = montar({ mode: 'range', presets: H.PAST_PRESETS, maxDate: () => HOJE });
    tras.r.clicar({ atalho: 'custom' });
    assert.match(tras.r.innerHTML, /data-dia="2026-11-28"[^>]* disabled/);
    assert.doesNotMatch(tras.r.innerHTML, /data-dia="2026-11-26"[^>]* disabled/);
    assert.match(tras.r.innerHTML, /data-cal-nav="1" aria-label="Próximo mês" disabled/, 'não avança para depois do mês de hoje');
    const frente = montar({ mode: 'range', presets: H.FUTURE_PRESETS, minDate: () => HOJE });
    frente.r.clicar({ atalho: 'custom' });
    assert.match(frente.r.innerHTML, /data-dia="2026-11-26"[^>]* disabled/);
    assert.doesNotMatch(frente.r.innerHTML, /data-dia="2026-11-28"[^>]* disabled/);
  });

  test('P04 período para trás: começa em Hoje sem consultar; primeiro toque espera; segundo consulta em ordem; corta em 92', () => {
    const { r, cal, chamadas } = montar({ mode: 'range', presets: H.PAST_PRESETS, maxDate: () => HOJE, maxRangeDays: C.MAX_RANGE_DAYS });
    assert.deepStrictEqual(cal.getSelection(), { start: HOJE, end: HOJE });
    assert.strictEqual(chamadas.length, 0, 'montar não consulta: quem usa carrega o primeiro');
    assert.match(r.innerHTML, /data-atalho="today"[^>]*aria-pressed="true"/);
    r.clicar({ atalho: 'yesterday' });
    assert.deepStrictEqual(chamadas.pop(), { start: '2026-11-26', end: '2026-11-26' });
    r.clicar({ atalho: 'month_to_date' });
    assert.deepStrictEqual(chamadas.pop(), { start: '2026-11-01', end: HOJE });
    r.clicar({ atalho: 'custom' });
    assert.match(r.innerHTML, /hcal-grade/);
    assert.strictEqual(chamadas.length, 0, 'abrir o Personalizado não consulta');
    r.clicar({ dia: '2026-11-25' });
    assert.strictEqual(chamadas.length, 0, 'o primeiro toque não consulta');
    assert.match(r.innerHTML, /A partir de 25\/11/);
    r.clicar({ dia: '2026-11-20' });
    assert.deepStrictEqual(chamadas.pop(), { start: '2026-11-20', end: '2026-11-25' }, 'em ordem, mesmo tocando o fim antes');
    assert.match(r.innerHTML, /20\/11 a 25\/11 · 6 dias/);
    r.clicar({ dia: '2026-01-01' }); r.clicar({ dia: '2026-11-27' });
    assert.deepStrictEqual(chamadas.pop(), { start: '2026-01-01', end: '2026-04-02' }, 'corta em 92 dias');
    r.clicar({ dia: '2026-11-26' }, true);
    assert.strictEqual(chamadas.length, 0, 'dia desligado não faz nada');
  });

  test('P05 período para frente: sem atalhos para trás e "Próxima semana" dom–sáb', () => {
    const { r, chamadas } = montar({ mode: 'range', presets: H.FUTURE_PRESETS, minDate: () => HOJE });
    assert.doesNotMatch(r.innerHTML, /data-atalho="yesterday"|data-atalho="last_month"/);
    r.clicar({ atalho: 'next_week' });
    assert.deepStrictEqual(chamadas.pop(), { start: '2026-11-29', end: '2026-12-05' });
    r.clicar({ atalho: 'custom' });
    assert.match(r.innerHTML, /Dezembro de 2026/, 'abre no mês do fim do período');
  });

  test('P06 um dia (Lembretes): começa em Amanhã; um toque escolhe; ±30 dias', () => {
    const { r, cal, chamadas } = montar({ mode: 'single', presets: H.DAY_PRESETS, initialPreset: 'tomorrow', minDate: () => C.addDays(HOJE, -30), maxDate: () => C.addDays(HOJE, 30) });
    assert.deepStrictEqual(H.DAY_PRESETS, ['today', 'tomorrow', 'custom']);
    assert.deepStrictEqual(cal.getSelection(), { date: '2026-11-28' });
    assert.match(r.innerHTML, /data-atalho="tomorrow"[^>]*aria-pressed="true"/);
    r.clicar({ atalho: 'custom' });
    assert.match(r.innerHTML, /Toque no dia\./);
    r.clicar({ dia: '2026-11-20' });
    assert.deepStrictEqual(chamadas.pop(), { date: '2026-11-20' }, 'um toque basta');
    r.clicar({ calNav: '-1' });
    assert.match(r.innerHTML, /data-dia="2026-10-27"[^>]* disabled/, 'mais de 30 dias para trás fica desligado');
    assert.doesNotMatch(r.innerHTML, /data-dia="2026-10-28"[^>]* disabled/, '30 dias para trás vale');
  });

  test('P07 setSelection: marca o atalho que dá o mesmo intervalo ou o Personalizado; não chama onSelect', () => {
    const { r, cal, chamadas } = montar({ mode: 'single', presets: H.DAY_PRESETS });
    cal.setSelection({ date: '2026-11-28' });
    assert.match(r.innerHTML, /data-atalho="tomorrow"[^>]*aria-pressed="true"/);
    cal.setSelection({ date: '2026-12-10' });
    assert.match(r.innerHTML, /data-atalho="custom"[^>]*aria-pressed="true"/);
    assert.match(r.innerHTML, /Dezembro de 2026/, 'abre no mês do dia');
    const p = montar({ mode: 'range', presets: H.PAST_PRESETS });
    p.cal.setSelection({ start: '2026-10-01', end: '2026-10-31' });
    assert.match(p.r.innerHTML, /data-atalho="last_month"[^>]*aria-pressed="true"/);
    p.cal.reset();
    assert.deepStrictEqual(p.cal.getSelection(), { start: HOJE, end: HOJE }, 'reset volta ao atalho inicial');
    assert.strictEqual(chamadas.length + p.chamadas.length, 0);
  });

  test('P08 mês (Ganhos, Assinantes): atalhos, grade do ano, mês futuro desligado, setSelection', () => {
    const { r, cal, chamadas } = montar({ mode: 'month', presets: H.MONTH_PRESETS, maxDate: () => HOJE });
    assert.deepStrictEqual(cal.getSelection(), { month: '2026-11' });
    assert.match(r.innerHTML, /data-atalho="this_month"[^>]*aria-pressed="true"/);
    assert.match(r.innerHTML, />Escolher mês</);
    assert.match(r.innerHTML, /Novembro de 2026/);
    r.clicar({ atalho: 'last_month' });
    assert.deepStrictEqual(chamadas.pop(), { month: '2026-10' });
    r.clicar({ atalho: 'custom' });
    assert.match(r.innerHTML, /data-mes="2026-12" disabled/, 'mês depois do atual desligado');
    assert.match(r.innerHTML, /data-cal-nav="1" aria-label="Próximo ano" disabled/);
    r.clicar({ calNav: '-1' });
    assert.match(r.innerHTML, /<b class="hcal-titulo"[^>]*>2025<\/b>/);
    r.clicar({ mes: '2025-07' });
    assert.deepStrictEqual(chamadas.pop(), { month: '2025-07' });
    assert.match(r.innerHTML, /data-atalho="custom"[^>]*aria-pressed="true"/);
    assert.doesNotMatch(r.innerHTML, /hcal-meses/, 'a grade fecha depois de escolher');
    cal.setSelection({ month: '2026-10' });
    assert.strictEqual(chamadas.length, 0, 'setSelection não consulta');
    assert.match(r.innerHTML, /data-atalho="last_month"[^>]*aria-pressed="true"/);
    assert.ok(!/(?:data-mes-atalho|per-mes|per-cal)/.test(r.innerHTML), 'sem marcação do seletor antigo');
  });

  // ---- D-127: motor puro do HopeDateCalendar (packages/shared/src/calendarGrid.js) e o componente ----

  test('P09 grade do mês: 6 semanas dom–sáb; bissexto; mês que começa no domingo', () => {
    const fev28 = C.buildMonthGrid(2028, 2);
    assert.strictEqual(fev28.length, 6);
    assert.ok(fev28.every(w => w.length === 7 && w[0].weekday === 0 && w[6].weekday === 6));
    assert.strictEqual(fev28.flat().filter(d => d.inCurrentMonth).length, 29, '2028 é bissexto');
    assert.strictEqual(C.buildMonthGrid(2027, 2).flat().filter(d => d.inCurrentMonth).length, 28);
    const nov26 = C.buildMonthGrid(2026, 11); // 01/11/2026 é domingo
    assert.deepStrictEqual(nov26[0][0], { isoDate: '2026-11-01', day: 1, weekday: 0, inCurrentMonth: true });
    const dez26 = C.buildMonthGrid(2026, 12); // 01/12/2026 é terça: começa em 29/11
    assert.strictEqual(dez26[0][0].isoDate, '2026-11-29');
    assert.strictEqual(dez26[0][0].inCurrentMonth, false);
    assert.strictEqual(dez26[5][6].isoDate, '2027-01-09');
    assert.ok(C.isIsoDate('2028-02-29') && !C.isIsoDate('2027-02-29') && !C.isIsoDate('2026-13-01'));
  });

  test('P10 seleção: single, range em ordem (inverte), teto de dias, recomeço e multi', () => {
    assert.deepStrictEqual(C.normalizeSelection('single', { date: '2026-12-01' }, '2026-12-05'), { date: '2026-12-05' });
    const r1 = C.normalizeSelection('range', { start: null, end: null }, '2026-12-20');
    assert.deepStrictEqual(r1, { start: '2026-12-20', end: null }, 'primeiro toque espera o segundo');
    assert.ok(!C.isSelectionComplete('range', r1));
    assert.deepStrictEqual(C.normalizeSelection('range', r1, '2026-12-03'), { start: '2026-12-03', end: '2026-12-20' }, 'invertido fica em ordem');
    assert.deepStrictEqual(C.normalizeSelection('range', { start: '2026-12-01', end: null }, '2027-06-01', { maxRangeDays: 92 }), { start: '2026-12-01', end: '2027-03-02' });
    assert.deepStrictEqual(C.normalizeSelection('range', { start: '2026-12-01', end: '2026-12-02' }, '2026-12-09'), { start: '2026-12-09', end: null }, 'completo recomeça');
    let m = C.normalizeSelection('multi', { dates: [] }, '2026-12-12');
    m = C.normalizeSelection('multi', m, '2026-12-10');
    assert.deepStrictEqual(m, { dates: ['2026-12-10', '2026-12-12'] });
    assert.deepStrictEqual(C.normalizeSelection('multi', m, '2026-12-12'), { dates: ['2026-12-10'] }, 'toque de novo desliga');
    assert.deepStrictEqual(C.normalizeSelection('range', r1, 'lixo'), r1, 'data inválida não muda nada');
    assert.strictEqual(C.selectionRole('range', { start: '2026-12-03', end: '2026-12-05' }, '2026-12-04'), 'middle');
  });

  test('P11 limites: antes de minDate e depois de maxDate ficam desligados', () => {
    assert.strictEqual(C.isDateDisabled('2026-11-26', HOJE, null), true);
    assert.strictEqual(C.isDateDisabled(HOJE, HOJE, null), false);
    assert.strictEqual(C.isDateDisabled('2027-03-01', HOJE, '2027-02-26'), true);
    assert.strictEqual(C.isDateDisabled('2026-11-26', null, null), false);
  });

  test('P12 atalhos com a semântica da D-088 (antigo periodo.js, removido na fase 2) em datas de borda', () => {
    // Referência independente: a mesma regra escrita à mão (semana dom–sáb; meses com Date.UTC).
    const iso = (a, m, d) => new Date(Date.UTC(a, m - 1, d)).toISOString().slice(0, 10);
    const ref = (k, h) => {
      const [a, m, d] = h.split('-').map(Number); const dow = new Date(Date.UTC(a, m - 1, d)).getUTCDay();
      return ({ today: [h, h], tomorrow: [iso(a, m, d + 1), iso(a, m, d + 1)], yesterday: [iso(a, m, d - 1), iso(a, m, d - 1)],
        this_week: [h, iso(a, m, d + 6 - dow)], next_week: [iso(a, m, d + 7 - dow), iso(a, m, d + 13 - dow)],
        rest_of_month: [h, iso(a, m + 1, 0)], next_month: [iso(a, m + 1, 1), iso(a, m + 2, 0)],
        week_to_date: [iso(a, m, d - dow), h], month_to_date: [iso(a, m, 1), h], last_month: [iso(a, m - 1, 1), iso(a, m, 0)] })[k];
    };
    const chaves = ['today', 'tomorrow', 'yesterday', 'this_week', 'next_week', 'rest_of_month', 'next_month', 'week_to_date', 'month_to_date', 'last_month'];
    for (const hoje of [HOJE, '2026-11-29', '2026-12-31', '2027-01-01', '2028-02-28', '2028-03-01']) {
      for (const k of chaves) {
        const [start, end] = ref(k, hoje);
        assert.deepStrictEqual(C.resolvePresetRange(k, hoje), { start, end }, `${k} em ${hoje}`);
      }
    }
    assert.strictEqual(C.resolvePresetRange('ontem', HOJE), null, 'chaves antigas em português não existem mais');
    assert.strictEqual(C.presetForRange({ start: '2026-11-29', end: '2026-12-05' }, HOJE), 'next_week');
    assert.strictEqual(C.presetForRange({ start: '2026-11-29', end: '2026-12-06' }, HOJE), null);
  });

  test('P13 um ponto por dia, pela prioridade conflito > fechado > especial > normal', () => {
    assert.strictEqual(C.pickDot({ conflicts: 1, closed: true, special: true, appointments: 3 }), 'conflict');
    assert.strictEqual(C.pickDot({ closed: true, special: true, appointments: 3 }), 'closed');
    assert.strictEqual(C.pickDot({ special: true, appointments: 3 }), 'special');
    assert.strictEqual(C.pickDot({ appointments: 3 }), 'normal');
    assert.strictEqual(C.pickDot({}), null);
  });

  test('P14 componente: célula limpa com data-dot; atalho preenche; update; período só avisa completo; passado desligado', () => {
    const raizCal = Object.assign(raizFalsa(), { classList: { add() {} }, setAttribute() {} });
    const avisos = [];
    const cal = H.createHopeDateCalendar(raizCal, {
      mode: 'range', presets: H.FUTURE_PRESETS, today: () => HOJE, minDate: () => HOJE, maxRangeDays: 92,
      dayMeta: { '2026-11-30': { dot: 'closed', label: 'fechado, Feriado' } }, onSelect: (s, meta) => avisos.push([s, meta.preset || meta.source])
    });
    assert.deepStrictEqual(cal.getSelection(), { start: HOJE, end: HOJE }, 'começa em Hoje');
    assert.doesNotMatch(raizCal.innerHTML, /data-dia=/, 'com atalhos, a grade só abre no Personalizado');
    raizCal.clicar({ atalho: 'next_week' });
    assert.deepStrictEqual(avisos.pop(), [{ start: '2026-11-29', end: '2026-12-05' }, 'next_week']);
    raizCal.clicar({ atalho: 'custom' });
    assert.match(raizCal.innerHTML, /data-dia="2026-11-30" data-dot="closed"[^>]*aria-label="30 de novembro, fechado, Feriado"/);
    raizCal.clicar({ calNav: '-1' });
    assert.match(raizCal.innerHTML, /Novembro de 2026/);
    assert.match(raizCal.innerHTML, /data-dia="2026-11-26" disabled/, 'ontem desligado');
    assert.match(raizCal.innerHTML, /data-cal-nav="-1" aria-label="Mês anterior" disabled/, 'não volta para antes do mês de hoje');
    assert.ok(!/[✕★⚠]/.test(raizCal.innerHTML), 'sem símbolo na célula');
    const dots = raizCal.innerHTML.match(/<button type="button" class="hcal-dia[^"]*"[^>]*>.*?<\/button>/g);
    assert.strictEqual(dots.length, 42);
    assert.ok(dots.every(b => (b.match(/hcal-dot/g) || []).length === 1), 'um ponto (vazio ou não) por célula');
    cal.update({ dayMeta: { '2026-11-30': { dot: 'conflict', label: 'conflito' } } });
    assert.match(raizCal.innerHTML, /data-dia="2026-11-30" data-dot="conflict"/, 'update troca o ponto');
    assert.strictEqual(avisos.length, 0, 'update não avisa');
    raizCal.clicar({ dia: '2026-12-10' });
    assert.strictEqual(avisos.length, 0, 'primeiro toque não avisa');
    raizCal.clicar({ dia: '2026-12-02' });
    assert.deepStrictEqual(avisos.pop()[0], { start: '2026-12-02', end: '2026-12-10' });
  });

  test('P15 setMode com preserve: a data escolhida vira o início do novo modo; sem preserve, zera; passado não vira âncora', () => {
    const parciais = [];
    const { r, cal, chamadas } = montar({ mode: 'single', selection: { date: '2026-12-02' }, minDate: () => null, onPartial: s => parciais.push(s) });
    cal.setMode('range', { preserve: true });
    assert.deepStrictEqual(cal.getSelection(), { start: '2026-12-02', end: '2026-12-02' });
    cal.setMode('multi', { preserve: true });
    assert.deepStrictEqual(cal.getSelection(), { dates: ['2026-12-02'] });
    assert.match(r.innerHTML, /data-dia="2026-12-02"[^>]*aria-pressed="true"/);
    cal.setMode('single', { preserve: true });
    assert.deepStrictEqual(cal.getSelection(), { date: '2026-12-02' });
    cal.setMode('range');
    assert.deepStrictEqual(cal.getSelection(), { start: null, end: null }, 'sem preserve, como antes: zera');
    r.clicar({ dia: '2026-12-05' });
    assert.deepStrictEqual(parciais.pop(), { start: '2026-12-05', end: null }, 'onPartial avisa o primeiro toque do período');
    assert.strictEqual(chamadas.length, 0, 'trocar de modo e o primeiro toque não chamam onSelect');
    const p = montar({ mode: 'single', selection: { date: '2026-11-20' }, minDate: () => HOJE });
    p.cal.setMode('multi', { preserve: true });
    assert.deepStrictEqual(p.cal.getSelection(), { dates: [] }, 'dia antes de minDate não vira âncora');
  });

  test('P16 Painel 90 dias (HOPE-UX-PERIOD-01): janela móvel inclusiva até hoje, bordas de ano/bissexto, <= 92 dias e controles negativos', () => {
    assert.deepStrictEqual(H.PAINEL_PRESETS, ['today', 'yesterday', 'week_to_date', 'month_to_date', 'last_month', 'last_90_days', 'custom']);
    assert.strictEqual(H.PRESET_LABELS.last_90_days, '90 dias');
    // Preserva PAST_PRESETS inalterado para Comandas, Estornos e Caixa.
    assert.strictEqual(H.PAST_PRESETS.includes('last_90_days'), false);

    // Janela móvel inclusiva até a data real disponível (inclusive mês incompleto), virada de ano, bissexto e não-bissexto.
    const casos = [
      [HOJE, '2026-08-30', HOJE],
      ['2027-01-15', '2026-10-18', '2027-01-15'],
      ['2028-03-31', '2028-01-02', '2028-03-31'],
      ['2027-03-31', '2027-01-01', '2027-03-31']
    ];
    for (const [hoje, start, end] of casos) {
      const r = C.resolvePresetRange('last_90_days', hoje);
      assert.deepStrictEqual(r, { start, end }, `90 dias em ${hoje}`);
      assert.strictEqual(C.daysBetween(r.start, r.end), 90, `90 dias inclusivos em ${hoje}`);
      assert.ok(C.daysBetween(r.start, r.end) <= C.MAX_RANGE_DAYS, 'dentro do limite de 92 dias');
    }

    // Controles negativos: data inválida e intervalo de 91 dias não casam com last_90_days.
    assert.strictEqual(C.resolvePresetRange('last_90_days', '2027-02-29'), null, 'data inexistente retorna null');
    assert.strictEqual(C.presetForRange({ start: '2026-08-29', end: HOJE }, HOJE, ['last_90_days']), null, '91 dias não casa com 90 dias');
    assert.strictEqual(C.presetForRange({ start: '2026-08-30', end: HOJE }, HOJE, H.PAST_PRESETS.filter(k => k !== 'custom')), null, 'PAST_PRESETS não casa com 90 dias');
    assert.strictEqual(C.presetForRange({ start: '2026-08-30', end: HOJE }, HOJE, H.PAINEL_PRESETS.filter(k => k !== 'custom')), 'last_90_days');

    // Componente HopeDateCalendar no modo do Painel: começa em "Este mês", troca para "90 dias", setSelection e reset preservados.
    const { r, cal, chamadas } = montar({ mode: 'range', presets: H.PAINEL_PRESETS, initialPreset: 'month_to_date', maxDate: () => HOJE, maxRangeDays: C.MAX_RANGE_DAYS });
    assert.deepStrictEqual(cal.getSelection(), { start: '2026-11-01', end: HOJE }, 'padrão continua Este mês');
    assert.match(r.innerHTML, /data-atalho="last_90_days"[^>]*>90 dias</);
    r.clicar({ atalho: 'last_90_days' });
    assert.deepStrictEqual(chamadas.pop(), { start: '2026-08-30', end: HOJE });
    assert.strictEqual(cal.getPreset(), 'last_90_days');
    assert.match(r.innerHTML, /data-atalho="last_90_days"[^>]*aria-pressed="true"/);
    assert.match(r.innerHTML, /30\/08 a 27\/11 · 90 dias/);
    cal.reset();
    assert.strictEqual(cal.getPreset(), 'month_to_date', 'reset volta ao padrão Este mês');
    assert.deepStrictEqual(cal.getSelection(), { start: '2026-11-01', end: HOJE });
    cal.setSelection({ start: '2026-08-30', end: HOJE });
    assert.strictEqual(cal.getPreset(), 'last_90_days', 'setSelection reconhece 90 dias');
    assert.strictEqual(chamadas.length, 0, 'reset e setSelection não disparam onSelect');
    // Personalizado continua cortando em 92 dias.
    r.clicar({ atalho: 'custom' });
    r.clicar({ dia: '2026-01-01' }); r.clicar({ dia: HOJE });
    assert.deepStrictEqual(chamadas.pop(), { start: '2026-01-01', end: '2026-04-02' }, 'teto de 92 dias preservado');
  });

  test('P17 25/12/2026 SP ao vivo vs snapshot 24/12 (sem misturar) e nota gestor vs recepção (HOPE-UX-PERIOD-03)', async () => {
    // Ao vivo 25/12/2026 SP -> 27/09 a 25/12; snapshot histórico até 24/12/2026 -> 26/09 a 24/12 (não misturar).
    const aoVivo = C.resolvePresetRange('last_90_days', '2026-12-25');
    const snap24 = C.resolvePresetRange('last_90_days', '2026-12-24');
    assert.deepStrictEqual(aoVivo, { start: '2026-09-27', end: '2026-12-25' });
    assert.deepStrictEqual(snap24, { start: '2026-09-26', end: '2026-12-24' });
    assert.strictEqual(C.daysBetween(aoVivo.start, aoVivo.end), 90);
    assert.strictEqual(C.daysBetween(snap24.start, snap24.end), 90);
    assert.strictEqual(C.formatRange(aoVivo.start, aoVivo.end), '27/09 a 25/12');
    assert.strictEqual(C.formatRange(snap24.start, snap24.end), '26/09 a 24/12');
    assert.strictEqual(C.presetForRange(aoVivo, '2026-12-24', ['last_90_days']), null, 'faixa ao vivo 25/12 não casa no snapshot até 24/12');
    assert.strictEqual(C.presetForRange(snap24, '2026-12-25', ['last_90_days']), null, 'faixa snapshot 24/12 não casa no ao vivo 25/12');

    // Nota do Painel: gestor distingue período, contas mensais, indicadores de hoje e cobertura; recepção preserva "A Agenda segue".
    const prevWin = globalThis.window; const prevDoc = globalThis.document; const prevLoc = globalThis.localStorage;
    const raizP = Object.assign(raizFalsa(), { classList: { add() {}, remove() {} }, setAttribute() {} });
    const notaP = { textContent: '' };
    const ckTitulo = { textContent: '' };
    const nos = { painelPeriodo: raizP, painelPeriodoNota: notaP, ckTitulo };
    globalThis.window = { location: { hostname: 'localhost', search: '', origin: 'http://localhost', pathname: '/' }, addEventListener() {}, removeEventListener() {} };
    globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    globalThis.document = { getElementById: id => nos[id] || null, querySelectorAll: () => [], createElement: () => ({ className: '', dataset: {}, textContent: '' }), addEventListener() {} };
    try {
      const { state } = await import(pathToFileURL(resolve(raiz, 'js/state.js')));
      const { todayStr } = await import(pathToFileURL(resolve(raiz, 'js/utils.js')));
      const P = await import(pathToFileURL(resolve(raiz, 'js/ui/painelPeriodo.js')));
      const hoje = todayStr();
      const faixa90 = C.resolvePresetRange('last_90_days', hoje);
      const intervalo90 = C.formatRange(faixa90.start, faixa90.end);
      const mesExt = P.mesPorExtenso(hoje.slice(0, 7));

      state.session = { principal: 'user', user_id: 'gestor-1', empresa_id: 'emp-1', role: 'admin', permissoes: { 'painel:financeiro': 'total' } };
      P.initPainelPeriodo();
      raizP.clicar({ atalho: 'last_90_days' });
      assert.strictEqual(
        notaP.textContent,
        `Período selecionado: ${intervalo90}. Contas mensais: ${mesExt}. Indicadores de hoje: hoje. Dados conforme cobertura disponível.`
      );
      assert.ok(!notaP.textContent.includes('Os cartões seguem'), 'nota gestor não deve generalizar "Os cartões seguem"');
      assert.strictEqual(P.mesDoPainel(), hoje.slice(0, 7));

      // Recepção preserva nota "A Agenda segue ..."
      state.session = { principal: 'user', user_id: 'rec-1', empresa_id: 'emp-1', role: 'recepcao', permissoes: { 'agenda:ver': 'total' } };
      P.pintarEscopos();
      assert.strictEqual(
        notaP.textContent,
        `A Agenda segue ${C.formatRange(hoje.slice(0, 7) + '-01', hoje)}; o que é de hoje continua de hoje.`
      );
    } finally {
      globalThis.window = prevWin; globalThis.document = prevDoc; globalThis.localStorage = prevLoc;
    }
  });

  let ok = 0;
  for (const { n, f } of tests) {
    try { await f(); ok++; console.log(`✓ ${n}`); } catch (err) { console.log(`✗ ${n}\n   ${err.message}`); }
  }
  console.log(`\nSeletor de período Gate: ${ok}/${tests.length} testes verdes.`);
  process.exit(ok === tests.length ? 0 : 1);
})();
