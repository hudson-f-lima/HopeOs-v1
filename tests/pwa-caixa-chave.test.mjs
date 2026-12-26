// A chave de idempotência do caixa nunca é trocada por causa do status HTTP: só a prova do servidor
// (`caixaNaoGravado`) ou a confirmação solta a tentativa. A recuperação completa, com rota e persistência,
// está em backend/tests/caixa-recuperacao-gate.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { criarRegistroDoCaixa } from '../apps/business/js/caixa-pending.js';

const erro = (status, details = null) => Object.assign(new Error('falha'), { status, details });

// Três envios: resposta perdida (ou nada), `meio` e sucesso. Devolve as chaves enviadas.
async function chavesEnviadas(op, primeira, meio) {
  const campos = new Map();
  const document = { getElementById(id) {
    if (!campos.has(id)) campos.set(id, { value: 'motivo de teste', textContent: '', dataset: {}, focus() {}, classList: { add() {}, remove() {}, toggle() {} } });
    return campos.get(id);
  } };
  const valores = new Map();
  const transacao = async (chave, _gravar, decidir) => {
    const { retorno, registro } = decidir(valores.get(chave));
    if (registro === null) valores.delete(chave); else if (registro !== undefined) valores.set(chave, registro);
    return retorno;
  };
  const respostas = [primeira, meio, null].filter(x => x !== undefined);
  const enviadas = [];
  let n = 0;
  const state = { session: { principal: 'user', user_id: 'u', empresa_id: 'e' } };
  const contexto = vm.createContext({
    document, state, getSession: () => state.session, criarRegistroDoCaixa: () => criarRegistroDoCaixa({ transacao }),
    sessionPode: () => true, readCents: () => 5000, resetMasked() {}, centsToBRL: String, escapeHtml: String,
    confirmAction: async () => true, genIdempotencyKey: () => `chave-${++n}`,
    api: async (_url, { body } = {}) => {
      if (!body) return { gravado: false, lancamento: null, hoje: '2026-12-21' };
      enviadas.push(body.idempotencyKey);
      const falha = respostas.shift();
      if (falha) throw falha;
      return { id: 'x', diferencaCentavos: 0, ...body };
    }
  });
  vm.runInContext(readFileSync(new URL('../apps/business/js/ui/caixa.js', import.meta.url), 'utf8')
    .replace(/^import [\s\S]*?;$/gm, '').replace(/^export /gm, ''), contexto);
  vm.runInContext("atualizarCaixa = async () => {}; seletor = { getSelection: () => ({ start: '2026-12-21', end: '2026-12-21' }) };", contexto);
  const total = respostas.length;
  for (let i = 0; i < total; i++) await vm.runInContext(valores.size ? `agirNaPendencia('${op}', 'retomar', 'chave-1')` : { ajuste: 'lancarAjuste()', fechamento: 'fecharCaixa()' }[op], contexto);
  return enviadas;
}

for (const op of ['ajuste', 'fechamento']) {
  for (const status of [401, 403, 408, 409, 422, 425, 429, 503]) {
    test(`${op}: resposta perdida e depois ${status} mantém a mesma chave`, async () => {
      assert.deepEqual(await chavesEnviadas(op, erro(), erro(status)), ['chave-1', 'chave-1', 'chave-1']);
    });
  }
  test(`${op}: recusa provada depois de resposta perdida ainda mantém a chave`, async () => {
    assert.deepEqual(await chavesEnviadas(op, erro(), erro(422, { caixaNaoGravado: true })), ['chave-1', 'chave-1', 'chave-1']);
  });
  test(`${op}: recusa provada no único envio libera uma chave nova`, async () => {
    assert.deepEqual(await chavesEnviadas(op, undefined, erro(422, { caixaNaoGravado: true })), ['chave-1', 'chave-2']);
  });
}
