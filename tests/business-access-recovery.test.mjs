import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const app = readFileSync(new URL('../apps/business/js/app.js', import.meta.url), 'utf8');
const onboarding = readFileSync(new URL('../apps/business/js/ui/onboarding.js', import.meta.url), 'utf8');
const deferred = () => { let resolve, reject; const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
function dom() {
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) {
      const classes = new Set(id === 'appRoot' ? [] : ['hidden']);
      nodes.set(id, { id, value: '', validity: { valid: true }, disabled: false, textContent: '',
        classList: { add: key => classes.add(key), remove: key => classes.delete(key), contains: key => classes.has(key), toggle(key, force) { if (force ?? !classes.has(key)) classes.add(key); else classes.delete(key); } },
        focus() {}, querySelectorAll: () => [], click() { this.onclick?.(); } });
    }
    return nodes.get(id);
  };
  return { get, document: { getElementById: get } };
}
function loginHarness(source = app, existingSession = 0) {
  const ui = dom();
  const buttons = ['btnLogin', 'btnValidarCodigo'].map(ui.get);
  ui.get('loginForm').querySelectorAll = () => buttons;
  ui.get('loginEmail').value = 'admin@example.test';
  ui.get('loginSenha').value = 'fixture-password';
  let confirmation = deferred();
  let sessions = existingSession, logins = 0, confirmations = 0;
  const sandbox = { document: ui.document, Date, setTimeout, AuthError: class extends Error {}, authFeatures: {},
    hide: id => ui.get(id).classList.add('hidden'), show: id => ui.get(id).classList.remove('hidden'),
    getSession: () => sessions, login: async () => { logins++; sessions++; },
    carregarSessao: async () => { confirmations++; await confirmation.promise; ui.get('loginScreen').classList.add('hidden'); },
  };
  vm.createContext(sandbox);
  vm.runInContext(source.slice(source.indexOf('function runLogin('), source.indexOf('function runDefinirSenha(')), sandbox);
  const ready = sandbox.runLogin();
  const submit = () => ui.get('loginForm').onsubmit({ preventDefault() {} });
  return { ...ui, buttons, ready, submit, confirmation, replaceConfirmation: () => { confirmation = deferred(); return confirmation; }, counts: () => ({ logins, confirmations }) };
}

test('primeiro submit espera /me, bloqueia duplicados e conclui uma única vez', async () => {
  const h = loginHarness();
  let done = false;
  h.ready.then(() => { done = true; });
  h.submit(); await tick(); h.submit(); await tick();
  assert.deepEqual(h.counts(), { logins: 1, confirmations: 1 });
  assert.equal(done, false);
  assert.ok(h.buttons.every(button => button.disabled));
  assert.equal(h.get('loginEmail').disabled, true);
  h.confirmation.resolve(); await h.ready; await tick();
  assert.equal(h.get('loginScreen').classList.contains('hidden'), true);
  h.submit(); await tick();
  assert.deepEqual(h.counts(), { logins: 1, confirmations: 1 });
});

test('falha na confirmação mantém mensagem e permite tentar /me novamente sem segundo login', async () => {
  const h = loginHarness();
  h.submit(); await tick();
  h.confirmation.reject(new Error('Servidor indisponível. Tente novamente.'));
  await tick();
  assert.match(h.get('loginErro').textContent, /Servidor indisponível/);
  assert.ok(h.buttons.every(button => !button.disabled));
  h.submit(); await tick();
  assert.deepEqual(h.counts(), { logins: 1, confirmations: 2 });
});

test('sessão preexistente não dispensa autenticação da tentativa atual', async () => {
  const h = loginHarness(app, 1);
  h.submit(); await tick();
  assert.equal(h.counts().logins, 1);
  h.confirmation.resolve(); await h.ready;
});

test('editar credenciais após falha não reutiliza a autenticação anterior', async () => {
  const h = loginHarness();
  h.submit(); await tick();
  h.confirmation.reject(new Error('Servidor indisponível')); await tick();
  const retry = h.replaceConfirmation();
  h.get('loginEmail').value = 'outra@example.test';
  h.get('loginEmail').oninput();
  h.submit(); await tick();
  assert.deepEqual(h.counts(), { logins: 2, confirmations: 2 });
  retry.resolve(); await h.ready;
});

test('vínculo terminal inválido exige autenticar a próxima tentativa', async () => {
  const h = loginHarness();
  h.submit(); await tick();
  h.confirmation.reject(Object.assign(new Error('Sem vínculo ativo'), { code: 'NO_ACTIVE_MEMBERSHIP' }));
  await tick();
  const retry = h.replaceConfirmation();
  h.submit(); await tick();
  assert.equal(h.counts().logins, 2);
  retry.resolve(); await h.ready;
});

function onboardingHarness(source = onboarding) {
  const ui = dom();
  const first = deferred();
  let requests = 0;
  const status = { proximaFase: 'empresa', fases: [{ id: 'empresa', titulo: 'Empresa' }] };
  const sandbox = { document: ui.document, sessionStorage: { getItem: () => null },
    api: async path => { if (path === '/onboarding/presets') { requests++; if (requests === 1) return first.promise; return {}; } return path === '/onboarding/status' ? status : {}; },
    lerEmpresa: async () => ({ nome: 'Salão fixture' }), escapeHtml: value => String(value ?? ''),
  };
  vm.createContext(sandbox);
  vm.runInContext(source.replace(/^import .*;$/gm, '').replace(/export /g, ''), sandbox);
  return { ...ui, first, open: sandbox.abrirOnboarding, requests: () => requests };
}

test('assistente preserva Gestão durante carregamento/falha, permite retry e restaura ao adiar', async () => {
  const h = onboardingHarness();
  const opening = h.open();
  assert.equal(h.open(), opening, 'cliques concorrentes compartilham a abertura');
  assert.equal(h.get('appRoot').classList.contains('hidden'), false);
  h.first.reject(new Error('Falha nos presets'));
  await assert.rejects(opening, /Falha nos presets/);
  assert.equal(h.get('appRoot').classList.contains('hidden'), false);
  assert.equal(h.get('onboardingScreen').classList.contains('hidden'), true);
  const retry = h.open(); await tick();
  assert.equal(h.requests(), 2);
  assert.equal(h.get('onboardingScreen').classList.contains('hidden'), false);
  assert.equal(h.get('appRoot').classList.contains('hidden'), true);
  h.get('btnOnbDepois').onclick(); await retry;
  assert.equal(h.get('appRoot').classList.contains('hidden'), false);
});

test('Gestão não abre folha vazia quando o destino está ausente', () => {
  const start = app.indexOf("  document.getElementById('subtabRow').addEventListener");
  const end = app.indexOf("  const fechar =", start);
  let onClick, banners = 0, modals = 0;
  const document = { getElementById: id => id === 'subtabRow' ? { addEventListener: (_, handler) => { onClick = handler; } } : null,
    querySelectorAll: () => { throw new Error('Não deve esconder conteúdo com destino ausente'); } };
  vm.runInNewContext(app.slice(start, end), { document, showBanner: () => banners++, openModal: () => modals++ });
  onClick({ target: { closest: () => ({ dataset: { subtab: 'inexistente' }, classList: { contains: () => false } }) } });
  assert.equal(banners, 1);
  assert.equal(modals, 0);
});


test('falha de módulo da Gestão fica no container e outro módulo continua montando', () => {
  const nodes = new Map(['equipe', 'online'].map(id => [id, {
    children: [{ hidden: false, inert: false }], notices: [],
    querySelector() { return this.notices[0]; }, append(node) { this.notices.push(node); }
  }]));
  const document = { getElementById: id => nodes.get(id.replace('subtab-', '')),
    createElement: () => ({ dataset: {}, setAttribute() {} }) };
  const sandbox = { document };
  vm.createContext(sandbox);
  vm.runInContext(app.slice(app.indexOf('function montarModuloGestao('), app.indexOf('function initNavegacao(')), sandbox);
  sandbox.montarModuloGestao(['equipe'], () => { throw new Error('Falha injetada'); });
  let mounted = false;
  sandbox.montarModuloGestao(['online'], () => { mounted = true; });
  assert.equal(mounted, true);
  assert.equal(nodes.get('equipe').notices.length, 1);
  assert.match(nodes.get('equipe').notices[0].textContent, /outras áreas continuam/);
  assert.equal(nodes.get('online').children[0].hidden, false);
  const ui = dom();
  const agenda = ui.get('tab-agenda');
  const state = { activeTab: 'gestao', session: null };
  const navSandbox = { document: { getElementById: ui.get, querySelectorAll: selector => selector === '.tab-content' ? [agenda, ui.get('tab-gestao')] : [] },
    state, tabScroll: new Map(), window: { scrollY: 0, scrollTo() {} }, hide() {} };
  const showTab = app.slice(app.indexOf('export function showTab('), app.indexOf('// Horários e escalas')).replace('export ', '');
  vm.runInNewContext(showTab + "\nshowTab('agenda');", navSandbox);
  assert.equal(state.activeTab, 'agenda');
  assert.equal(agenda.classList.contains('hidden'), false);
});
