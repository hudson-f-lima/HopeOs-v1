// Seletor de período (D-088): funções puras de js/ui/periodo.js e o seletor reutilizável com um DOM mínimo.
// Hoje fixo = 2026-11-27 (sexta-feira).
//   P01 atalhos para trás (Comandas, Estornos) continuam como na D-082;
//   P02 atalhos para frente (escala, folga): amanhã, esta semana até sábado, próxima semana dom–sáb,
//       resto do mês, próximo mês;
//   P03 calendário: sem min/max, nada depois de hoje (como antes); com min/max, fora fica desligado;
//   P04 seletor: começa em "Hoje" sem consultar; o primeiro toque do Personalizado não consulta; o segundo
//       consulta o intervalo em ordem; acima de 92 dias corta em 92;
//   P05 seletor para frente: ontem fica desligado no calendário e "Próxima semana" consulta dom–sáb.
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
  const P = await import(pathToFileURL(resolve(raiz, 'js/ui/periodo.js')));

  test('P01 atalhos para trás (Comandas e Estornos) como na D-082', () => {
    assert.deepStrictEqual(P.ATALHOS_POR_TIPO.passado, ['hoje', 'ontem', 'semana', 'mes', 'mesant', 'pers']);
    assert.deepStrictEqual(P.intervaloDoAtalho('ontem', HOJE), { inicio: '2026-11-26', fim: '2026-11-26' });
    assert.deepStrictEqual(P.intervaloDoAtalho('semana', HOJE), { inicio: '2026-11-22', fim: HOJE });
    assert.deepStrictEqual(P.intervaloDoAtalho('mesant', HOJE), { inicio: '2026-10-01', fim: '2026-10-31' });
  });

  test('P02 atalhos para frente', () => {
    assert.deepStrictEqual(P.ATALHOS_POR_TIPO.futuro, ['hoje', 'amanha', 'semanaToda', 'proxSemana', 'mesResto', 'proxMes', 'pers']);
    assert.deepStrictEqual(P.intervaloDoAtalho('amanha', HOJE), { inicio: '2026-11-28', fim: '2026-11-28' });
    assert.deepStrictEqual(P.intervaloDoAtalho('semanaToda', HOJE), { inicio: HOJE, fim: '2026-11-28' });
    assert.deepStrictEqual(P.intervaloDoAtalho('proxSemana', HOJE), { inicio: '2026-11-29', fim: '2026-12-05' });
    assert.deepStrictEqual(P.intervaloDoAtalho('mesResto', HOJE), { inicio: HOJE, fim: '2026-11-30' });
    assert.deepStrictEqual(P.intervaloDoAtalho('proxMes', HOJE), { inicio: '2026-12-01', fim: '2026-12-31' });
    assert.deepStrictEqual(P.intervaloDoAtalho('proxMes', '2026-12-15'), { inicio: '2027-01-01', fim: '2027-01-31' }, 'virada de ano');
  });

  test('P03 calendário: padrão desliga o futuro; min/max desligam fora do intervalo', () => {
    const padrao = P.htmlCalendario('2026-11', { inicio: HOJE, fim: HOJE, hoje: HOJE });
    assert.match(padrao, /data-dia="2026-11-28" disabled/);
    assert.doesNotMatch(padrao, /data-dia="2026-11-26" disabled/);
    const futuro = P.htmlCalendario('2026-11', { inicio: HOJE, fim: HOJE, hoje: HOJE, min: HOJE, max: '2027-02-25' });
    assert.match(futuro, /data-dia="2026-11-26" disabled/);
    assert.doesNotMatch(futuro, /data-dia="2026-11-28" disabled/);
  });

  test('P04 seletor para trás: começa em Hoje; primeiro toque espera; segundo consulta; corta em 92 dias', () => {
    const r = raizFalsa(); const chamadas = [];
    const s = P.criarSeletorPeriodo(r, { tipo: 'passado', hoje: () => HOJE, aoMudar: x => chamadas.push(x) });
    assert.deepStrictEqual(s.periodo(), { inicio: HOJE, fim: HOJE });
    assert.strictEqual(chamadas.length, 0, 'montar não consulta: quem usa carrega o primeiro');
    assert.match(r.innerHTML, /data-atalho="hoje"[^>]*aria-pressed="true"/);
    r.clicar({ atalho: 'ontem' });
    assert.deepStrictEqual(chamadas.pop(), { inicio: '2026-11-26', fim: '2026-11-26' });
    r.clicar({ atalho: 'pers' });
    assert.match(r.innerHTML, /per-cal/);
    r.clicar({ dia: '2026-11-25' });
    assert.strictEqual(chamadas.length, 0, 'o primeiro toque não consulta');
    assert.match(r.innerHTML, /A partir de 25\/11/);
    r.clicar({ dia: '2026-11-20' });
    assert.deepStrictEqual(chamadas.pop(), { inicio: '2026-11-20', fim: '2026-11-25' }, 'em ordem, mesmo tocando o fim antes');
    assert.match(r.innerHTML, /20\/11 a 25\/11 · 6 dias/);
    r.clicar({ dia: '2026-01-01' }); r.clicar({ dia: '2026-11-27' });
    assert.deepStrictEqual(chamadas.pop(), { inicio: '2026-01-01', fim: '2026-04-02' }, 'corta em 92 dias');
    r.clicar({ dia: '2026-11-26' }, true);
    assert.strictEqual(chamadas.length, 0, 'dia desligado não faz nada');
  });

  test('P05 seletor para frente: ontem desligado e "Próxima semana" dom–sáb', () => {
    const r = raizFalsa(); const chamadas = [];
    P.criarSeletorPeriodo(r, { tipo: 'futuro', hoje: () => HOJE, aoMudar: x => chamadas.push(x) });
    assert.doesNotMatch(r.innerHTML, /data-atalho="ontem"|data-atalho="mesant"/);
    r.clicar({ atalho: 'proxSemana' });
    assert.deepStrictEqual(chamadas.pop(), { inicio: '2026-11-29', fim: '2026-12-05' });
    r.clicar({ atalho: 'pers' });
    assert.match(r.innerHTML, /dezembro de 2026/, 'abre no mês do fim do período');
    r.clicar({ calNav: '-1' });
    assert.match(r.innerHTML, /data-dia="2026-11-26" disabled/);
    assert.doesNotMatch(r.innerHTML, /data-dia="2026-11-27" disabled/, 'hoje vale');
  });

  test('P06 modo dia (Lembretes): começa em Amanhã; um toque escolhe o dia; ±30 dias', () => {
    const r = raizFalsa(); const chamadas = [];
    const s = P.criarSeletorPeriodo(r, { tipo: 'dia', inicial: 'amanha', hoje: () => HOJE, aoMudar: x => chamadas.push(x) });
    assert.deepStrictEqual(P.ATALHOS_POR_TIPO.dia, ['hoje', 'amanha', 'pers']);
    assert.deepStrictEqual(s.periodo(), { inicio: '2026-11-28', fim: '2026-11-28' });
    assert.match(r.innerHTML, /data-atalho="amanha"[^>]*aria-pressed="true"/);
    r.clicar({ atalho: 'pers' });
    assert.match(r.innerHTML, /Toque no dia\./);
    r.clicar({ dia: '2026-11-20' });
    assert.deepStrictEqual(chamadas.pop(), { inicio: '2026-11-20', fim: '2026-11-20' }, 'um toque basta');
    r.clicar({ calNav: '-1' });
    assert.match(r.innerHTML, /data-dia="2026-10-27" disabled/, 'mais de 30 dias para trás fica desligado');
    assert.doesNotMatch(r.innerHTML, /data-dia="2026-10-28" disabled/, '30 dias para trás vale');
  });

  test('P07 definirPeriodo: marca o atalho que dá o mesmo intervalo ou o Personalizado; não chama aoMudar', () => {
    const r = raizFalsa(); const chamadas = [];
    const s = P.criarSeletorPeriodo(r, { tipo: 'futuro', hoje: () => HOJE, aoMudar: x => chamadas.push(x) });
    s.definirPeriodo({ inicio: '2026-11-28', fim: '2026-11-28' });
    assert.match(r.innerHTML, /data-atalho="amanha"[^>]*aria-pressed="true"/);
    s.definirPeriodo({ inicio: '2026-12-10', fim: '2026-12-10' });
    assert.match(r.innerHTML, /data-atalho="pers"[^>]*aria-pressed="true"/);
    assert.match(r.innerHTML, /dezembro de 2026/, 'abre no mês do período');
    assert.deepStrictEqual(s.periodo(), { inicio: '2026-12-10', fim: '2026-12-10' });
    assert.strictEqual(chamadas.length, 0);
  });

  test('P08 seletor de mês (Ganhos, Assinantes): atalhos, grade do ano, mês futuro desligado, definirMes', () => {
    const r = raizFalsa(); const chamadas = [];
    const s = P.criarSeletorMes(r, { hoje: () => HOJE, aoMudar: m => chamadas.push(m) });
    assert.strictEqual(s.mes(), '2026-11');
    assert.match(r.innerHTML, /data-mes-atalho="mes"[^>]*aria-pressed="true"/);
    assert.match(r.innerHTML, /novembro de 2026/);
    r.clicar({ mesAtalho: 'mesant' });
    assert.strictEqual(chamadas.pop(), '2026-10');
    r.clicar({ mesAtalho: 'escolher' });
    assert.match(r.innerHTML, /data-mes="2026-12" disabled/, 'mês depois do atual desligado');
    assert.match(r.innerHTML, /data-mes-atalho="escolher"[^>]*aria-pressed="false"/, 'outubro é o "Mês anterior", não "Escolher"');
    r.clicar({ anoNav: '-1' });
    assert.match(r.innerHTML, /<b>2025<\/b>/);
    r.clicar({ mes: '2025-07' });
    assert.strictEqual(chamadas.pop(), '2025-07');
    assert.match(r.innerHTML, /data-mes-atalho="escolher"[^>]*aria-pressed="true"/);
    assert.doesNotMatch(r.innerHTML, /per-meses/, 'a grade fecha depois de escolher');
    s.definirMes('2026-11');
    assert.strictEqual(chamadas.length, 0, 'definirMes não consulta');
    assert.match(r.innerHTML, /data-mes-atalho="mes"[^>]*aria-pressed="true"/);
    const r2 = raizFalsa();
    P.criarSeletorMes(r2, { hoje: () => HOJE, inicial: '2026-10' });
    assert.match(r2.innerHTML, /data-mes-atalho="mesant"[^>]*aria-pressed="true"/, 'inicial');
  });

  // ---- D-127: motor puro do HopeDateCalendar (packages/shared/src/calendarGrid.js) e o componente ----
  const C = await import(pathToFileURL(resolve(raiz, 'packages/shared/src/calendarGrid.js')));
  const H = await import(pathToFileURL(resolve(raiz, 'js/ui/components/dateCalendar.js')));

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

  test('P12 atalhos para frente iguais aos da D-088 (paridade com intervaloDoAtalho)', () => {
    const mapa = { today: 'hoje', tomorrow: 'amanha', this_week: 'semanaToda', next_week: 'proxSemana', rest_of_month: 'mesResto', next_month: 'proxMes' };
    for (const hoje of [HOJE, '2026-11-29', '2026-12-31', '2028-02-28']) {
      for (const [k, antigo] of Object.entries(mapa)) {
        const velho = P.intervaloDoAtalho(antigo, hoje);
        assert.deepStrictEqual(C.resolvePresetRange(k, hoje), { start: velho.inicio, end: velho.fim }, `${k} em ${hoje}`);
      }
    }
    assert.strictEqual(C.resolvePresetRange('ontem', HOJE), null);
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

  let ok = 0;
  for (const { n, f } of tests) {
    try { await f(); ok++; console.log(`✓ ${n}`); } catch (err) { console.log(`✗ ${n}\n   ${err.message}`); }
  }
  console.log(`\nSeletor de período Gate: ${ok}/${tests.length} testes verdes.`);
  process.exit(ok === tests.length ? 0 : 1);
})();
