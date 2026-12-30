// Exercita os módulos UI reais com DOM mínimo e API controlada, sem regras financeiras duplicadas.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../../..');
function carregar(nome, globals = {}, mutar = s => s) {
  let source = fs.readFileSync(path.join(root, 'apps/business/js/ui', nome), 'utf8');
  source = mutar(source).replace(/^import[\s\S]*?;\n/gm, '').replace(/^export \{[^}]*\};?$/gm, '').replace(/^export /gm, '');
  const context = vm.createContext(globals);
  vm.runInContext(source, context);
  return { context, run: s => vm.runInContext(s, context) };
}
function dom() {
  const nodes = new Map();
  const node = id => {
    if (!nodes.has(id)) {
      const classes = new Set(id.startsWith('folha') ? ['hidden'] : []);
      nodes.set(id, { id, value: '50', dataset: {}, textContent: '', listeners: {}, hidden: false,
        classList: { contains: c => classes.has(c), add: c => classes.add(c), remove: c => classes.delete(c),
          toggle(c, force) { const add = force ?? !classes.has(c); add ? classes.add(c) : classes.delete(c); return add; } },
        addEventListener(type, fn) { this.listeners[type] = fn; }, setAttribute() {}, focus() {},
        querySelector: () => ({ focus() {}, scrollTop: 0 }), querySelectorAll: () => [] });
    }
    return nodes.get(id);
  };
  return { node, document: { getElementById: node, querySelectorAll: () => [], addEventListener() {} } };
}
const common = {
  state: { catalog: { servicos: [], profissionais: [] } }, sessionPode: () => true,
  stateBus: { addEventListener() {}, dispatchEvent() {} },
  centsToBRL: n => { assert.ok(Number.isSafeInteger(n), 'UI deve formatar apenas centavos inteiros'); return (n / 100).toFixed(2).replace('.', ','); },
  temOcupacaoRealizada: d => Boolean(d && Object.hasOwn(d, 'ocupacaoRealizadaPct')),
  atualizandoOcupacao: 'Ocupação em atualização',
  CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } }
};
async function painel(mutar) {
  const { node, document } = dom();
  const ui = carregar('cockpit.js', { ...common, document }, mutar);
  ui.run('initCockpit()');
  assert.match(node('ckSimConverterRes').textContent, /Dados insuficientes/);
  ui.run('dados = { ocupacao: { ocupacaoRealizadaPct: 20 }, simulador: { avulsosFrequentes: 3, planoMaisBaratoMensalCentavos: 9491, minutosOciosos28d: 28, minutosFalta30d: 10, receitaPorMinutoCentavos: 10.5 } }');
  node('ckSimConverter').listeners.input();
  assert.match(node('ckSimConverterRes').textContent, /142,37\/mês/);
  node('ckSimConverter').value = '0';
  node('ckSimConverter').listeners.input();
  assert.match(node('ckSimConverterRes').textContent, /0,00\/mês/);
  assert.equal(node('ckSimConverter').disabled, false);
  ui.run('dados.simulador.planoMaisBaratoMensalCentavos = NaN');
  node('ckSimConverter').listeners.input();
  assert.match(node('ckSimConverterRes').textContent, /Dados insuficientes/);
  const bento = carregar('painelBento.js', { ...common, document, localStorage: { getItem() {}, setItem() {} },
    onAuthContextChanged() {}, window: { addEventListener() {} }, MutationObserver: class { observe() {} } });
  bento.run('initPainelBento()');
  node('painelBento').listeners.click({ target: { closest: () => ({ dataset: { folha: 'folhaSimulador' } }) } });
  assert.equal(node('folhaSimulador').classList.contains('hidden'), false, 'clique abre a folha real');
  assert.equal(node('appRoot').inert, true);
}
async function planos(mutar) {
  const { node, document } = dom();
  const out = { textContent: '' }; const button = { disabled: false };
  const values = { servicoId: 's', profissionalId: 'p', data: '2026-11-18', horario: '10:00', usosNoCiclo: '0', foraDaRegraNoCiclo: '0' };
  let calls = 0; let resolve; let response = { situacao: 'coberto', cobrarCentavos: 123, precoTabelaCentavos: 9876, motivos: [], consomeUso: true };
  const form = { classList: { contains: c => c === 'plano-sim' }, closest: () => ({ dataset: { plano: 'plano /1' } }),
    querySelector(selector) { if (selector === '.plano-sim-resultado') return out; if (selector === '[type="submit"]') return button; return { value: values[selector.match(/data-s="(.*?)"/)[1]] }; } };
  const ui = carregar('planos.js', { ...common, document, api: (url, options) => {
    calls++; assert.equal(url, '/assinaturas/planos/plano%20%2F1/simular'); assert.equal(options.body.usosNoCiclo, 0);
    return new Promise((r, reject) => { resolve = () => response instanceof Error ? reject(response) : r(response); });
  } }, mutar);
  ui.run('initPlanos()');
  const submit = () => node('planosConteudo').listeners.submit({ target: form, preventDefault() {} });
  const finish = async () => { resolve(); await new Promise(r => setImmediate(r)); };
  submit(); assert.equal(out.textContent, 'Simulando…'); assert.equal(button.disabled, true);
  submit(); assert.equal(calls, 1, 'clique repetido não duplica requisição');
  await finish(); assert.match(out.textContent, /1,23 de 98,76/); assert.equal(button.disabled, false);
  values.usosNoCiclo = '-1'; submit(); assert.match(out.textContent, /Dados insuficientes/); assert.equal(calls, 1);
  values.usosNoCiclo = '0'; response = { ...response, cobrarCentavos: NaN }; submit(); await finish();
  assert.match(out.textContent, /Dados insuficientes/); assert.equal(button.disabled, false);
  response = new Error('Falha de rede. Tente novamente.'); submit(); await finish();
  assert.equal(out.textContent, response.message); assert.equal(button.disabled, false);
  assert.match(ui.run('simuladorHtml({ itens: [] })'), /font-variant-numeric:tabular-nums/);
}
module.exports = { painel, planos };
