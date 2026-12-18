const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { runInNewContext } = require('node:vm');
process.env.APP_TIMEZONE = 'America/Sao_Paulo';
const { contaFaseB, provasFinanceiras } = require('./fixtures/fase-b-m16');
provasFinanceiras(test);

class Elemento {
  listeners = new Map();
  classList = { toggle() {}, add() {}, remove() {} };
  value = '';
  textContent = '';
  isConnected = true;
  disabled = false;
  open = false;

  addEventListener(nome, listener) {
    const existentes = this.listeners.get(nome) || [];
    this.listeners.set(nome, [...existentes, listener]);
  }

  disparar(nome, campos = {}) {
    for (const fn of this.listeners.get(nome) || []) {
      fn({ currentTarget: this, preventDefault() {}, ...campos });
    }
  }

  dispatchEvent(ev) { this.disparar(ev.type, ev); }
}

const fonte = readFileSync(resolve(__dirname, '../../apps/business/js/ui/contasOnda05.js'), 'utf8')
  .replace(/^import .*\n/gm, '').replace(/^export /gm, '');
const flush = () => new Promise(resolve => setImmediate(resolve));

function drawer(post, get = id => Promise.resolve({ account: { professional_id: id }, pagamentos_liberados: true })) {
  const stateBus = new Elemento();
  const state = { activeTab: 'metas', session: { empresa_id: 'emp-a', unit_id: 'un-a', role: 'admin' } };
  const elementos = new Map(['mgDrawer', 'ganhosMes', 'mgLote', 'ganhosContaOnda05'].map(id => [id, new Elemento()]));
  const el = id => elementos.get(id) || null;
  const requisicoes = [];
  let atualizacoes = 0;
  let novaChave = 0;
  let idsRenderizados = [];
  Object.defineProperty(el('ganhosContaOnda05'), 'innerHTML', { set(html) {
    for (const id of idsRenderizados) {
      el(id).isConnected = false;
      elementos.delete(id);
    }
    idsRenderizados = Array.from(html.matchAll(/ id="([^"]+)"/g), m => m[1]);
    for (const id of idsRenderizados) elementos.set(id, new Elemento());
    for (const [tipo, ids] of [
      ['Vale', ['o5ValeValor', 'o5ValeParcelas', 'btnO5LancarVale']],
      ['Lote', ['o5LoteInicio', 'o5LoteFim', 'o5LoteNfse', 'btnO5GerarLote']]
    ]) {
      const form = el(`o5${tipo}Form`);
      if (form) {
        const inputs = ids.map(el);
        form.querySelectorAll = () => inputs;
      }
    }
  } });

  const api = (path, options) => {
    requisicoes.push({ path, options });
    if (options?.method === 'POST') return post(path, options.body);
    return get(path.split('/').at(-1).split('?')[0]);
  };
  const authListeners = [];
  stateBus.addEventListener('ganhos:conta-atualizada', () => atualizacoes++);
  runInNewContext(fonte + '\ninitContasOnda05();', {
    api, state, stateBus, onAuthContextChanged: f => authListeners.push(f),
    document: { getElementById: el }, window: new Elemento(), Event, sessionPode: () => true,
    readCents: e => Number(e.value), setMasked: (e, v) => { e.value = String(v); },
    maskAttrs: () => '', escapeHtml: String, centsToBRL: String,
    genIdempotencyKey: () => 'fixture-' + ++novaChave
  }, { filename: 'contasOnda05.js' });

  return {
    el, requisicoes, state,
    atualizacoes: () => atualizacoes,
    abrir: async (profissionalId, mes = '2026-07', novoDrawer = true) => {
      el('ganhosMes').value = mes;
      el('mgDrawer').open = true;
      stateBus.disparar('ganhos:profissional-carregado', { detail: { profissionalId, mes, novoDrawer } });
      await flush();
    },
    fechar: () => {
      el('mgDrawer').open = false;
      el('mgDrawer').disparar('close');
    },
    mudarUnidade: () => {
      state.session = { ...state.session, unit_id: 'un-b' };
      authListeners.forEach(fn => fn());
    },
    vale: (valor = 2000, parcelas = 2) => {
      el('o5ValeValor').value = String(valor);
      el('o5ValeParcelas').value = String(parcelas);
      el('o5ValeForm').disparar('input');
      el('o5ValeForm').disparar('submit');
    }
  };
}

test('BUG-12: resposta perdida após commit conserva a chave no drawer e cria um único débito', async () => {
  const conta = await contaFaseB();
  await conta.lancar('2026-07-08', 10000);
  const chaves = [];
  const f = drawer(async (_url, body) => {
    chaves.push(body.idempotencyKey);
    const result = await conta.concederVale(body.idempotencyKey);
    if (chaves.length === 1) throw new TypeError('Rede interrompida após commit');
    assert.equal(result.idempotent, true);
    return result;
  });
  await f.abrir(conta.professional_id);
  f.vale();
  await flush();
  assert.match(f.el('o5ValeMsg').textContent, /após commit/);
  await f.abrir(conta.professional_id, '2026-07', false); // refetch por foco, mesma intenção
  assert.equal(f.el('o5ValeValor').value, '2000');
  f.el('o5ValeForm').disparar('submit');
  await flush();
  assert.equal(chaves.length, 2);
  assert.equal(chaves[0], chaves[1]);
  assert.deepEqual((await conta.ledger()).filter(r => r.source_type === 'professional_advance').map(r => r.net_cents), ['-2000']);
  assert.equal((await conta.vales()).length, 1);
  assert.match(f.el('o5ValeMsg').textContent, /registrado em 2x/);
});

test('BUG-32: resposta de vale ou lote antigo não refaz GET, altera botão ou avisa no contexto novo', async () => {
  for (const { tipo, troca, falha } of [
    { tipo: 'Vale', troca: 'profissional', falha: false },
    { tipo: 'Lote', troca: 'unidade', falha: false },
    { tipo: 'Vale', troca: 'periodo', falha: true },
    { tipo: 'Lote', troca: 'reabertura', falha: true }
  ]) {
    const pendentes = [];
    const f = drawer(() => new Promise((resolve, reject) => pendentes.push({ resolve, reject })));
    await f.abrir('prof-a');
    if (tipo === 'Vale') f.vale(); else f.el('o5LoteForm').disparar('submit');
    assert.equal(pendentes.length, 1);

    if (troca === 'unidade') f.mudarUnidade();
    if (troca === 'reabertura') f.fechar();
    await f.abrir(troca === 'profissional' ? 'prof-b' : 'prof-a', troca === 'periodo' ? '2026-08' : '2026-07');
    if (tipo === 'Vale') f.vale(); else f.el('o5LoteForm').disparar('submit');
    assert.equal(pendentes.length, 2);
    const msg = f.el(`o5${tipo}Msg`);
    const texto = msg.textContent;
    const botao = f.el(tipo === 'Vale' ? 'btnO5LancarVale' : 'btnO5GerarLote');
    const chamadas = f.requisicoes.length;
    if (falha) pendentes[0].reject(new Error('erro no drawer anterior'));
    else pendentes[0].resolve({ advance: { id: 'vale-antigo' }, batch: { status: 'draft' } });
    await flush();
    assert.equal(f.requisicoes.length, chamadas, troca);
    assert.equal(f.atualizacoes(), 0, troca);
    assert.equal(f.el(`o5${tipo}Msg`), msg, troca);
    assert.equal(msg.textContent, texto, troca);
    assert.equal(botao.disabled, true, troca);
    pendentes[1].reject(new Error('erro no drawer atual'));
    await flush();
    assert.equal(botao.disabled, false, troca);
    assert.match(msg.textContent, /drawer atual/, troca);
  }
});

test('BUG-32: revalidação do extrato iniciada após commit perde o efeito se o drawer fechar', async () => {
  let responder;
  let pedidosDoExtrato = 0;
  const f = drawer(async () => ({ advance: { id: 'vale-confirmado' } }), id => {
    if (++pedidosDoExtrato === 2) return new Promise(resolve => { responder = resolve; });
    return Promise.resolve({ account: { professional_id: id }, pagamentos_liberados: true });
  });
  await f.abrir('prof-a');
  f.vale();
  await flush();
  assert.equal(pedidosDoExtrato, 2);
  f.fechar();
  await f.abrir('prof-b');
  const botaoNovo = f.el('btnO5LancarVale');
  responder({ account: { professional_id: 'prof-a' }, pagamentos_liberados: true });
  await flush();
  assert.equal(f.el('btnO5LancarVale'), botaoNovo);
  assert.equal(f.atualizacoes(), 0);
  assert.equal(f.el('o5ValeMsg').textContent, '');
});
