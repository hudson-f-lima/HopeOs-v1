import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function carregarModulo(caminho, dependencias) {
  const fonte = readFileSync(new URL(caminho, import.meta.url), 'utf8')
    .replace(/^import [\s\S]*?;$/gm, '').replace(/^export /gm, '').replace(/^iniciar\(\);$/m, '');
  const contexto = vm.createContext(dependencias);
  vm.runInContext(fonte, contexto);
  return codigo => vm.runInContext(codigo, contexto);
}

function documento() {
  const elementos = new Map();
  return { getElementById(id) {
    if (!elementos.has(id)) elementos.set(id, {
      classList: { toggle() {} }, querySelectorAll: () => [], replaceChildren() {}
    });
    return elementos.get(id);
  } };
}

for (const falhou of [false, true]) {
  test('Caixa mantém a segunda seleção após ' + (falhou ? 'erro' : 'sucesso') + ' da primeira', async () => {
    const primeira = Promise.withResolvers();
    const exibidos = [];
    const document = documento();
    const executar = carregarModulo('../apps/business/js/ui/caixa.js', {
      document, exibidos, URLSearchParams, stateBus: new EventTarget(), CustomEvent, StaleContextError: class extends Error {}, sessionPode: () => true, readCents: () => null,
      todayStr: () => '2026-12-21', hojeNoSalao: () => '2026-12-21', criarRegistroDoCaixa: () => ({}),
      api: url => url.includes('periodo') ? primeira.promise : Promise.resolve({ data: '2026-12-20' })
    });
    executar(`let selecao = { start: '2026-12-18', end: '2026-12-20' };
      seletor = { getSelection: () => selecao };
      render = f => exibidos.push(f.data);
      renderPeriodo = () => exibidos.push('período antigo');`);
    const antiga = executar('atualizarCaixa()');
    await executar("selecao.start = selecao.end; atualizarCaixa()");
    if (falhou) primeira.reject(new Error('erro antigo'));
    else primeira.resolve({});
    await antiga;
    assert.deepEqual(exibidos, ['2026-12-20']);
    assert.equal(document.getElementById('caixaErro').textContent, '');
  });
}

test('Meu Horário descarta horários da reserva anterior após mudança de sessão', async () => {
  const consulta = Promise.withResolvers();
  const avisos = [];
  const executar = carregarModulo('../apps/client/js/meu-horario.js', {
    document: documento(), consulta, avisos, sessaoCliente: () => ({ user: { id: 'cliente-b' } }),
    vincularCarteiraLocal: () => new Promise(() => {})
  });
  executar(`mostrar = () => {}; limpar = () => {}; ocultarSaldo = () => {};
    aviso = texto => avisos.push(texto); chamarAcaoReserva = () => consulta.promise;`);
  const horarios = executar("carregarHorarios('2026-12-20')");
  executar('recarregarVisaoCompleta()');
  consulta.resolve(null);
  await horarios;
  assert.deepEqual(avisos, []);
});
