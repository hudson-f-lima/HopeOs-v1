// A chave de idempotência do caixa só é trocada quando o servidor recusou de vez.
// Sequência perigosa: gravou e a resposta se perdeu → recusa temporária → nova tentativa.
// Com chave nova na última, a sangria seria lançada duas vezes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const erro = status => Object.assign(new Error('falha'), status ? { status } : {});

// Executa a mesma ação três vezes: resposta perdida, `meio` e sucesso. Devolve as chaves enviadas.
async function chavesEnviadas(acao, meio) {
  const campos = new Map();
  const document = { getElementById(id) {
    if (!campos.has(id)) campos.set(id, { value: 'motivo de teste', textContent: '', focus() {} });
    return campos.get(id);
  } };
  const respostas = [erro(), erro(meio), null];
  const enviadas = [];
  let n = 0;
  const contexto = vm.createContext({
    document, sessionPode: () => true, readCents: () => 5000, resetMasked() {}, centsToBRL: String,
    confirmAction: async () => true, genIdempotencyKey: () => `chave-${++n}`,
    api: async (_url, { body }) => {
      enviadas.push(body.idempotencyKey);
      const falha = respostas.shift();
      if (falha) throw falha;
      return { diferencaCentavos: 0 };
    }
  });
  vm.runInContext(readFileSync(new URL('../apps/business/js/ui/caixa.js', import.meta.url), 'utf8')
    .replace(/^import [\s\S]*?;$/gm, '').replace(/^export /gm, ''), contexto);
  vm.runInContext("atualizarCaixa = async () => {}; seletor = { getSelection: () => ({ start: '2026-12-21', end: '2026-12-21' }) };", contexto);
  for (let i = 0; i < 3; i++) await vm.runInContext(`${acao}()`, contexto);
  return enviadas;
}

for (const acao of ['lancarAjuste', 'fecharCaixa']) {
  for (const status of [401, 408, 425, 429, 503]) {
    test(`${acao}: resposta perdida e depois ${status} mantém a mesma chave`, async () => {
      assert.deepEqual(await chavesEnviadas(acao, status), ['chave-1', 'chave-1', 'chave-1']);
    });
  }
  test(`${acao}: recusa definitiva (422) libera uma chave nova`, async () => {
    assert.deepEqual(await chavesEnviadas(acao, 422), ['chave-1', 'chave-1', 'chave-2']);
  });
}
