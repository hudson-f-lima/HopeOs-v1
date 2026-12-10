const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '../..');

test('runtime-config: fontes Business e Cliente resolvem o mesmo módulo compartilhado', async () => {
  const shared = await import(pathToFileURL(path.join(ROOT, 'packages/shared/src/runtime-config.js')).href);
  for (const app of ['business', 'client']) {
    const source = await import(pathToFileURL(path.join(ROOT, 'apps', app, 'js/runtime-config.js')).href);
    assert.equal(source.resolveRuntimeApiBase, shared.resolveRuntimeApiBase);
    assert.equal(source.DEFAULT_API_BASE, shared.DEFAULT_API_BASE);
  }
});

function createStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    clear() { map.clear(); }
  };
}

function createWindowMock(localStorage, sessionStorage) {
  return {
    location: {
      hostname: 'app.hopeos.example',
      origin: 'https://app.hopeos.example',
      href: 'https://app.hopeos.example/',
      pathname: '/',
      search: '',
      hash: ''
    },
    history: { replaceState() {} },
    addEventListener() {},
    crypto: { getRandomValues: arr => crypto.randomFillSync(arr) },
    localStorage,
    sessionStorage
  };
}

function createDocMock() {
  const listeners = new Map();
  return {
    readyState: 'complete',
    visibilityState: 'visible',
    activeElement: null,
    documentElement: {},
    querySelectorAll() { return []; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    _listeners: listeners
  };
}

test('runtime-config: pula fetch(./config.json) fora de loopback e preserva em 127.0.0.1/localhost/[::1]', async () => {
  const mod = await import(pathToFileURL(path.join(ROOT, 'packages/shared/src/runtime-config.js')).href);
  assert.ok(typeof mod.DEFAULT_API_BASE === 'string' && mod.DEFAULT_API_BASE.startsWith('https://'));
  assert.equal(mod.isLoopbackHost({ hostname: '127.0.0.1' }), true);
  assert.equal(mod.isLoopbackHost({ hostname: 'localhost' }), true);
  assert.equal(mod.isLoopbackHost({ hostname: '[::1]' }), true);
  assert.equal(mod.isLoopbackHost({ hostname: 'app.hopeos.example' }), false);

  let chamadasProd = 0;
  const prodBase = await mod.resolveRuntimeApiBase({
    location: { hostname: 'app.hopeos.example' },
    fetchImpl: async () => { chamadasProd++; throw new Error('nao deveria buscar config.json fora de loopback'); }
  });
  assert.equal(prodBase, mod.DEFAULT_API_BASE);
  assert.equal(chamadasProd, 0, 'fora de loopback nao deve chamar fetch(./config.json)');

  const chamadasLoopback = [];
  for (const hostname of ['127.0.0.1', 'localhost', '[::1]']) {
    const base = await mod.resolveRuntimeApiBase({
      location: { hostname },
      fetchImpl: async (url, opts) => {
        chamadasLoopback.push({ hostname, url, cache: opts?.cache });
        return { ok: true, async json() { return { apiBase: 'http://127.0.0.1:3399/api/' }; } };
      }
    });
    assert.equal(base, 'http://127.0.0.1:3399/api');
  }
  assert.equal(chamadasLoopback.length, 3);
  assert.ok(chamadasLoopback.every(c => c.url === './config.json' && c.cache === 'no-store'));

  let chamadasOverride = 0;
  const overrideBase = await mod.resolveRuntimeApiBase({
    location: { hostname: '127.0.0.1' },
    override: 'http://127.0.0.1:4400/api/',
    fetchImpl: async () => { chamadasOverride++; }
  });
  assert.equal(overrideBase, 'http://127.0.0.1:4400/api');
  assert.equal(chamadasOverride, 0);
});

test('boot seguro: prefetchMe roda /api/me em paralelo com /api/auth/config e nunca dispara catalog/agenda/onboarding antes de /api/me', async () => {
  const prevWindow = globalThis.window;
  const prevDoc = globalThis.document;
  const prevLocal = globalThis.localStorage;
  const prevSession = globalThis.sessionStorage;
  const prevFetch = globalThis.fetch;

  const localStorage = createStorage();
  const sessionStorage = createStorage();
  const windowMock = createWindowMock(localStorage, sessionStorage);
  const docMock = createDocMock();

  const futureExp = Math.floor(Date.now() / 1000) + 3600;
  localStorage.setItem('hopeos.auth.epoch', 'ep-1');
  localStorage.setItem('hopeos.session', JSON.stringify({
    access_token: 'tok-valid',
    expires_at: futureExp,
    epoch: 'ep-1',
    user: { id: 'user-1', email: 'admin@test.invalid' }
  }));

  const calls = [];
  let resolveAuthConfig;
  let resolveMe;
  const authConfigPromise = new Promise(r => { resolveAuthConfig = r; });
  const mePromise = new Promise(r => { resolveMe = r; });

  globalThis.window = windowMock;
  globalThis.document = docMock;
  globalThis.localStorage = localStorage;
  globalThis.sessionStorage = sessionStorage;
  globalThis.fetch = async (url) => {
    const s = String(url);
    calls.push(s);
    if (s.endsWith('/auth/config')) {
      await authConfigPromise;
      const body = { ok: true, data: { providers: {}, supabaseUrl: '', supabasePublishableKey: '' } };
      return {
        ok: true, status: 200,
        async json() { return body; },
        async text() { return JSON.stringify(body); }
      };
    }
    if (s.endsWith('/me')) {
      await mePromise;
      const body = { ok: true, data: { user: { id: 'user-1' }, empresa_id: 'emp-1', empresas: [{ id: 'emp-1', nome: 'Salão Teste' }] } };
      return {
        ok: true, status: 200,
        async json() { return body; },
        async text() { return JSON.stringify(body); }
      };
    }
    throw new Error('Fetch inesperado no pré-boot: ' + s);
  };

  try {
    const apiMod = await import(pathToFileURL(path.join(ROOT, 'js/api.js')).href + '?t=pos-' + Date.now());
    const cfgPromise = apiMod.loadConfig({ prefetchMe: true });
    await new Promise(r => setTimeout(r, 15));

    assert.ok(calls.some(u => u.endsWith('/me')), 'prefetchMe deve disparar GET /api/me em paralelo');
    assert.ok(calls.some(u => u.endsWith('/auth/config')), 'loadConfig deve disparar GET /api/auth/config');
    assert.equal(calls.some(u => u.includes('config.json')), false, 'fora de loopback nao deve buscar config.json');
    assert.equal(calls.some(u => /\/(catalog|agenda|onboarding)/.test(u)), false, 'nunca dispara rotas de tenant antes de /api/me');

    resolveAuthConfig();
    resolveMe();
    await cfgPromise;

    const meData = await apiMod.fetchMe();
    assert.equal(meData.empresa_id, 'emp-1');
    assert.equal(calls.filter(u => u.endsWith('/me')).length, 1, 'fetchMe deve reutilizar o /api/me prefetched sem duplicar request');
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDoc;
    globalThis.localStorage = prevLocal;
    globalThis.sessionStorage = prevSession;
    globalThis.fetch = prevFetch;
  }
});

test('controle negativo: boot sem /api/me valido falha com AuthError e nao dispara catalog nem agenda/semana', async () => {
  const prevWindow = globalThis.window;
  const prevDoc = globalThis.document;
  const prevLocal = globalThis.localStorage;
  const prevSession = globalThis.sessionStorage;
  const prevFetch = globalThis.fetch;

  const localStorage = createStorage();
  const sessionStorage = createStorage();
  const windowMock = createWindowMock(localStorage, sessionStorage);
  const docMock = createDocMock();

  const futureExp = Math.floor(Date.now() / 1000) + 3600;
  localStorage.setItem('hopeos.auth.epoch', 'ep-neg');
  localStorage.setItem('hopeos.session', JSON.stringify({
    access_token: 'tok-invalid',
    expires_at: futureExp,
    epoch: 'ep-neg',
    user: { id: 'user-bad', email: 'bad@test.invalid' }
  }));

  const calls = [];
  globalThis.window = windowMock;
  globalThis.document = docMock;
  globalThis.localStorage = localStorage;
  globalThis.sessionStorage = sessionStorage;
  globalThis.fetch = async (url) => {
    const s = String(url);
    calls.push(s);
    if (s.endsWith('/auth/config')) {
      const body = { ok: true, data: { providers: {}, supabaseUrl: '', supabasePublishableKey: '' } };
      return {
        ok: true, status: 200,
        async json() { return body; },
        async text() { return JSON.stringify(body); }
      };
    }
    if (s.endsWith('/me')) {
      const body = { ok: false, error: { code: 'UNAUTHORIZED', message: 'Sessão inválida' } };
      return {
        ok: false, status: 401,
        async json() { return body; },
        async text() { return JSON.stringify(body); }
      };
    }
    throw new Error('Fetch de tenant nao permitido sem /api/me valido: ' + s);
  };

  try {
    const apiMod = await import(pathToFileURL(path.join(ROOT, 'js/api.js')).href + '?t=neg-' + Date.now());
    await apiMod.loadConfig({ prefetchMe: true });
    await assert.rejects(() => apiMod.fetchMe(), err => err && err.name === 'AuthError');
    assert.equal(calls.some(u => /\/(catalog|agenda|onboarding)/.test(u)), false, 'sem /api/me valido nao pode disparar catalog/agenda/onboarding');
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDoc;
    globalThis.localStorage = prevLocal;
    globalThis.sessionStorage = prevSession;
    globalThis.fetch = prevFetch;
  }
});

test('ordem de boot em app.js: onboarding/status, catalog e agenda/semana rodam em paralelo SOMENTE apos carregarSessao()', () => {
  const appSrc = fs.readFileSync(path.join(ROOT, 'apps/business/js/app.js'), 'utf8');
  const idxCarregarSessao = appSrc.indexOf('await carregarSessao();');
  const idxParallel = appSrc.indexOf("api('/onboarding/status')");
  const idxCatalog = appSrc.indexOf('loadCatalog({ silent: true })');
  const idxAgenda = appSrc.indexOf('loadWeekAgenda({ deferExcecoes: true, silent: true })');

  assert.ok(idxCarregarSessao > 0, 'carregarSessao() deve existir no boot');
  assert.ok(idxParallel > idxCarregarSessao, 'onboarding/status deve vir apos carregarSessao()');
  assert.ok(idxCatalog > idxCarregarSessao, 'loadCatalog deve vir apos carregarSessao()');
  assert.ok(idxAgenda > idxCarregarSessao, 'loadWeekAgenda deve vir apos carregarSessao()');

  const trecho = appSrc.slice(idxCarregarSessao, idxAgenda + 80);
  assert.match(trecho, /if \(contextChanged\(\)\) return;/, 'guarda contextChanged() obrigatoria apos carregarSessao()');
  assert.match(trecho, /Promise\.all\(\[/, 'onboarding/status, catalog e agenda/semana devem rodar em Promise.all');
});

test('number-mask: evento paste nao chama preventDefault() e formata valor colado no evento input', async () => {
  const prevDoc = globalThis.document;
  const prevMO = globalThis.MutationObserver;
  const prevInput = globalThis.HTMLInputElement;
  class FakeInput {
    constructor(dataset) {
      this.tagName = 'INPUT';
      this.dataset = dataset;
      this.value = '';
    }
    setSelectionRange() {}
  }
  const docMock = createDocMock();
  globalThis.document = docMock;
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.HTMLInputElement = FakeInput;

  try {
    const mod = await import(pathToFileURL(path.join(ROOT, 'apps/business/js/components/number-mask.js')).href + '?t=' + Date.now());
    mod.initNumberMasks();

    const input = new FakeInput({ mask: 'brl' });
    docMock.activeElement = input;

    let prevented = false;
    const pasteEvent = {
      target: input,
      clipboardData: { getData: () => '12,5' },
      preventDefault() { prevented = true; }
    };
    for (const fn of docMock._listeners.get('paste') || []) fn(pasteEvent);
    assert.equal(prevented, false, 'paste nao pode chamar preventDefault() bloqueante');

    input.value = '12,5';
    for (const fn of docMock._listeners.get('input') || []) fn({ target: input });
    assert.equal(input.value, 'R$ 12,50');
  } finally {
    globalThis.document = prevDoc;
    globalThis.MutationObserver = prevMO;
    globalThis.HTMLInputElement = prevInput;
  }
});

test('agendar.html + service-worker.js: skeleton CSP-safe sem inline e SW v1-140 com runtime-config.js', () => {
  const agendarHtml = fs.readFileSync(path.join(ROOT, 'apps/client/agendar.html'), 'utf8');
  assert.match(agendarHtml, /<section id="carregando" class="skeleton-inicio" aria-busy="true"/);
  assert.equal(/<style\b/i.test(agendarHtml), false, 'sem <style> inline em agendar.html');
  assert.equal(/<script(?![^>]*\bsrc=)/i.test(agendarHtml), false, 'sem <script> inline em agendar.html');
  assert.equal(/\bon[a-z]+\s*=/i.test(agendarHtml), false, 'sem handlers inline on*= em agendar.html');
  assert.equal(/\bstyle\s*=/i.test(agendarHtml), false, 'sem atributo style= em agendar.html');
  assert.equal(/fonts\.googleapis\.com|fonts\.gstatic\.com/i.test(agendarHtml), false, 'sem Google Fonts em agendar.html');

  const swSrc = fs.readFileSync(path.join(ROOT, 'apps/business/service-worker.js'), 'utf8');
  // v1-140 ou posterior: versões seguintes (ex.: P1, v1-141) mantêm o runtime-config.js no shell.
  const versaoSw = Number((swSrc.match(/CACHE_NAME\s*=\s*'hope-os-shell-v1-(\d+)-/) || [])[1]);
  assert.ok(versaoSw >= 140, `CACHE_NAME v1-${versaoSw} deve ser >= v1-140`);
  assert.match(swSrc, /'\.\/js\/runtime-config\.js'/);
});
