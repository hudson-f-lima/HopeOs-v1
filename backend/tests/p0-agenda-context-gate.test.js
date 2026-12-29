// Fontes canônicas reais, APIs controladas; sem rede, credenciais ou dados pessoais.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const source = file => fs.readFileSync(path.join(root, 'apps/business/js', file), 'utf8');
const moduleUrl = text => 'data:text/javascript;base64,' + Buffer.from(text).toString('base64');
let fixtureSeq = 0;
async function fixture() {
  const key = '__p0Agenda' + ++fixtureSeq;
  const f = { session: { instance: 'session-a', empresa_id: 'empresa-a', unidade_id: 'unidade-a' }, listeners: [], calls: [] };
  f.api = url => new Promise((resolve, reject) => f.calls.push({ url, resolve, reject }));
  f.change = session => { f.session = session; f.listeners.forEach(fn => fn('context')); };
  global[key] = f;
  const header = `const f = globalThis.${key}; const api = f.api; const getSession = () => f.session; const onAuthContextChanged = fn => f.listeners.push(fn);\nconst todayStr = () => '2026-12-07'; const hojeNoSalao = () => '2026-12-07'; const startOfWeek = d => d; const weekDates = d => Array.from({length:7}, (_, i) => d.slice(0,8) + String(Number(d.slice(8)) + i).padStart(2, '0'));\n`;
  f.mod = await import(moduleUrl(header + source('state.js').replace(/^import .*;\n/gm, '')));
  f.mod.state.session = { ...f.session };
  f.request = prefix => {
    const r = f.calls.find(c => !c.used && c.url.startsWith(prefix));
    assert.ok(r, 'pedido esperado: ' + prefix);
    r.used = true;
    return r;
  };
  f.destroy = () => { delete global[key]; };
  return f;
}
async function loadWeek(f, options = { deferExcecoes: true }) {
  const p = f.mod.loadWeekAgenda(options);
  f.request('/agenda/semana').resolve({ '2026-12-07': [{ id: 'current' }] });
  await p;
}
async function gradeModule(f) {
  const key = '__p0Grade' + ++fixtureSeq;
  global[key] = f;
  const mod = await import(moduleUrl(`const {api, mod} = globalThis.${key}; const {state, sessionPode, loadWeekAgenda, findProfissionalNome, capturarContextoAgenda} = mod; const escapeHtml = String;\n` + source('ui/agendaBloqueio.js').replace(/^import .*;\n/gm, '')));
  delete global[key];
  return mod;
}

test('bloqueios adiados: estado pendente antes da resposta, failclosed e erro com retry', async () => {
  const f = await fixture();
  try {
    const { state } = f.mod;
    await loadWeek(f);
    const grade = await gradeModule(f);
    state.gradeDia = { '2026-12-07': { p: { periodos: [] } } };
    assert.equal(state.excecoesStatus, 'nao_solicitado');
    assert.match(grade.motivoIncerto('p', '2026-12-07'), /bloqueios/);
    const pending = f.mod.loadWeekExcecoes();
    assert.equal(state.excecoesStatus, 'pendente');
    assert.equal(state.excecoesFalharam, false);
    assert.match(grade.motivoIncerto('p', '2026-12-07'), /Conferindo/);
    f.request('/disponibilidade?').reject(new Error('offline'));
    await pending;
    assert.equal(state.excecoesStatus, 'erro');
    assert.equal(state.excecoesFalharam, true);
    const retry = f.mod.loadWeekExcecoes();
    f.request('/disponibilidade?').resolve({ excecoes: [{ id: 'bloqueio-atual' }] });
    await retry;
    assert.equal(state.excecoesStatus, 'carregado');
    assert.equal(state.excecoesFalharam, false);
    assert.equal(grade.motivoIncerto('p', '2026-12-07'), null);
    const statusSource = source('ui/agenda.js').match(/function renderStatus\(\) \{[\s\S]*?\n\}/)[0];
    const statusEl = { classList: { toggle() {} } };
    const renderStatus = new Function('state', 'semanaPronta', 'document', 'escapeHtml', 'hhmm', 'sessionPode', statusSource + '; return renderStatus;')(state, () => true, { getElementById: () => statusEl }, String, () => '12:00', f.mod.sessionPode);
    state.excecoesStatus = 'erro'; state.excecoesFalharam = true;
    renderStatus();
    assert.match(statusEl.innerHTML, /btnAgTentar/);
    state.session = { ...state.session, principal: 'user', permissoes: {} };
    const callsBefore = f.calls.length;
    await loadWeek(f);
    assert.equal(f.calls.length, callsBefore + 1, 'sem acesso: apenas a agenda, sem disponibilidade');
    assert.equal(await f.mod.loadWeekExcecoes(), false);
    assert.equal(state.excecoesStatus, 'nao_solicitado');
    assert.match(grade.motivoIncerto('p', '2026-12-07'), /Sem acesso/);
    renderStatus();
    assert.doesNotMatch(statusEl.innerHTML, /Conferindo|btnAgTentar/);
  } finally { f.destroy(); }
});

test('A → B → A descarta sucesso/falha antigos de semana, bloqueios, catálogo e grade', async () => {
  for (const fail of [false, true]) {
    const f = await fixture();
    try {
      const { state } = f.mod;
      const grade = await gradeModule(f);
      const week = f.mod.loadWeekAgenda({ deferExcecoes: true });
      const exc = f.mod.loadWeekExcecoes();
      const catalog = f.mod.loadCatalog();
      const day = grade.carregarGradeDia('2026-12-07');
      const old = [...f.calls];
      old.forEach(r => { r.used = true; });
      const a = { ...f.session };
      f.change({ ...a, empresa_id: 'empresa-b' });
      f.change(a);
      await loadWeek(f);
      const fresh = f.mod.loadWeekExcecoes();
      const latest = f.calls.at(-1);
      latest.used = true; latest.resolve({ excecoes: [{ id: 'fresh' }] });
      await fresh;
      for (const r of old) {
        r.used = true;
        if (fail) r.reject(new Error('old-context'));
        else r.resolve(r.url.startsWith('/catalog') ? { profissionais: [{ id: 'old' }] } : r.url.startsWith('/disponibilidade?') ? { excecoes: [{ id: 'old' }] } : r.url.startsWith('/disponibilidade/grade') ? { profissionais: [{ profissionalId: 'old' }] } : { '2026-12-07': [{ id: 'old' }] });
      }
      assert.equal(await week, false);
      assert.equal(await exc, false);
      assert.equal(await day, false);
      assert.equal(await catalog, false);
      assert.equal(state.weekAgenda['2026-12-07'][0].id, 'current');
      assert.deepEqual(state.weekExcecoes, [{ id: 'fresh' }]);
      assert.equal(state.excecoesStatus, 'carregado');
      assert.deepEqual(state.catalog.profissionais, []);
      assert.deepEqual(state.gradeDia, {});
      assert.deepEqual(state.gradeFalha, {});
    } finally { f.destroy(); }
  }
});

test('semana A → B → A descarta resposta antiga de agenda e grade', async () => {
  const f = await fixture();
  try {
    await loadWeek(f);
    const grade = await gradeModule(f);
    const day = grade.carregarGradeDia('2026-12-07');
    const oldDay = f.request('/disponibilidade/grade');
    const oldWeek = f.mod.loadWeekAgenda({ deferExcecoes: true });
    const oldRequest = f.request('/agenda/semana');
    f.mod.state.currentWeekStart = '2026-12-14';
    await loadWeek(f);
    f.mod.state.currentWeekStart = '2026-12-07';
    await loadWeek(f);
    oldRequest.resolve({ '2026-12-07': [{ id: 'old-week' }] });
    oldDay.resolve({ profissionais: [{ profissionalId: 'old-day' }] });
    assert.equal(await oldWeek, false);
    assert.equal(await day, false);
    assert.equal(f.mod.state.weekAgenda['2026-12-07'][0].id, 'current');
    assert.deepEqual(f.mod.state.gradeDia, {});
  } finally { f.destroy(); }
});

test('troca de unidade sem callback também descarta resposta da semana', async () => {
  const f = await fixture();
  try {
    const week = f.mod.loadWeekAgenda({ deferExcecoes: true });
    f.session = { ...f.session, unidade_id: 'unidade-b' };
    f.request('/agenda/semana').resolve({ '2026-12-07': [{ id: 'old-unit' }] });
    assert.equal(await week, false);
    assert.equal(f.mod.semanaPronta(), false);
  } finally { f.destroy(); }
});

async function monthModule(f) {
  const key = '__p0Month' + ++fixtureSeq;
  f.calendar = { statuses: [], metas: [], month: () => '2026-12', setStatus(s) { this.statuses.push(s); }, setDayMeta(m) { this.metas.push(m); } };
  global[key] = f;
  const header = `const f = globalThis.${key}; const {state, loadWeekAgenda, activeProfissionais, sessionPode, findClienteNome, findServicoNome, findProfissionalNome, capturarContextoAgenda} = f.mod; const api = f.api; const escapeHtml = String; const pickDot = () => 'appointments'; const DOT_PRIORITY = [];\n`;
  const mod = await import(moduleUrl(header + source('ui/agendaMes.js').replace(/^import .*;\n/gm, '') + '\ncal = f.calendar; export { carregarMes };'));
  delete global[key];
  return mod;
}

test('paint → mês aberto → bloqueios deferred não cancela/refaz mês; semanal repinta', async () => {
  const f = await fixture();
  const previousDocument = global.document;
  global.document = { getElementById: () => ({ classList: { contains: () => false } }) };
  try {
    const month = await monthModule(f);
    const { state, stateBus } = f.mod;
    // Executa os listeners reais da agenda; o render é contado em vez de depender de layout.
    let paints = 0;
    const listeners = source('ui/agenda.js').slice(source('ui/agenda.js').indexOf("  stateBus.addEventListener('agenda:updated'"), source('ui/agenda.js').indexOf("  stateBus.addEventListener('agenda:carregando'"));
    new Function('stateBus', 'state', 'showBanner', 'renderDayPills', 'renderWeekStats', 'renderTimeline', 'recarregarMesSeAberto', 'atualizarPaineis', listeners)(stateBus, state, () => {}, () => {}, () => {}, () => paints++, month.recarregarMesSeAberto, () => {});
    await loadWeek(f);
    assert.equal(paints, 1);
    const firstMonth = f.request('/disponibilidade/mes');
    const deferred = f.mod.loadWeekExcecoes();
    f.request('/disponibilidade?').resolve({ excecoes: [{ id: 'block' }] });
    await deferred;
    assert.equal(paints, 3, 'pendente e carregado redesenham a semana');
    assert.equal(f.calls.filter(r => r.url.startsWith('/disponibilidade/mes')).length, 1, 'não refaz mês em agenda:excecoes');
    firstMonth.resolve({ dias: [{ data: '2026-12-07', agendamentos: 1 }] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.calendar.metas.length, 1, 'a resposta mensal inicial ainda é aceita');
  } finally { global.document = previousDocument; f.destroy(); }
});

test('mês descarta resposta de sucesso e erro após contexto A → B → A', async () => {
  for (const fail of [false, true]) {
    const f = await fixture();
    try {
      const month = await monthModule(f);
      const pending = month.carregarMes('2026-12');
      const old = f.request('/disponibilidade/mes');
      const a = { ...f.session };
      f.change({ ...a, empresa_id: 'empresa-b' }); f.change(a);
      if (fail) old.reject(new Error('old-context')); else old.resolve({ dias: [{ data: '2026-12-07' }] });
      await pending;
      assert.equal(f.calendar.metas.length, 0);
      assert.equal(f.calendar.statuses.some(s => s.tipo === 'error'), false);
    } finally { f.destroy(); }
  }
});

test('estoque: duas consultas no mesmo contexto preservam apenas o catálogo mais recente', async () => {
  const f = await fixture();
  try {
    const antigo = f.mod.loadCatalog();
    const pedidoAntigo = f.request('/catalog');
    const novo = f.mod.loadCatalog();
    const pedidoNovo = f.request('/catalog');
    pedidoNovo.resolve({ produtos: [{ id: 'pomada', estoque_atual: 4 }] });
    await novo;
    pedidoAntigo.resolve({ produtos: [{ id: 'pomada', estoque_atual: 5 }] });
    assert.equal(await antigo, false);
    assert.equal(f.mod.state.catalog.produtos[0].estoque_atual, 4);
  } finally { f.destroy(); }
});
