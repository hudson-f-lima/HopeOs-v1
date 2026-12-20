const { test } = require('node:test');
const assert = require('node:assert/strict');

// Clock explícito no contrato puro de ações. A API revalida permissões e datas.
test('Ficha de escala protege passado, autoria própria e escopo de profissional', async () => {
  const { state } = await import('../../js/state.js');
  const { acoesExcecao } = await import('../../js/ui/escalas.js');
  const anterior = state.session;
  const hoje = '2030-06-03';
  const bloqueio = { profissionalId: 'ana', tipo: 'bloqueio', dataInicio: hoje, dataFim: hoje };
  try {
    state.session = { principal: 'user', role: 'admin', profissional_id: null,
      permissoes: { 'escala:bloquear': 'total', 'escala:editar': 'total', 'unidade:horario': 'total' } };
    assert.equal(acoesExcecao(bloqueio, hoje).remover, true);
    assert.equal(acoesExcecao(bloqueio, hoje).encurtar, true);
    const autonomia = acoesExcecao({ ...bloqueio, marcadoPeloProfissional: true }, hoje);
    assert.equal(autonomia.remover, false);
    assert.equal(autonomia.encurtar, false);
    assert.match(autonomia.motivo, /próprio profissional/);
    const passado = acoesExcecao({ ...bloqueio, dataInicio: '2030-06-01', dataFim: '2030-06-02' }, hoje);
    assert.equal(passado.remover, false);
    assert.equal(passado.encurtar, false);
    const emCurso = acoesExcecao({ ...bloqueio, tipo: 'ausencia', dataInicio: '2030-06-01', dataFim: '2030-06-05' }, hoje);
    assert.equal(emCurso.remover, false);
    assert.equal(emCurso.encurtar, true);
    state.session = { principal: 'user', role: 'profissional', profissional_id: 'ana',
      permissoes: { 'escala:bloquear': 'proprio' } };
    assert.equal(acoesExcecao({ ...bloqueio, marcadoPeloProfissional: true }, hoje).remover, true);
    assert.equal(acoesExcecao({ ...bloqueio, profissionalId: 'bruno' }, hoje).exibir, false);
    assert.equal(acoesExcecao({ ...bloqueio, profissionalId: null, tipo: 'fechamento' }, hoje).exibir, false);
  } finally { state.session = anterior; }
});

test('falha na consulta de modelos impede confirmação de carga, resposta vazia confirma', async t => {
  const { ensureApiBase } = await import('../../js/api.js');
  const { carregarEscalas } = await import('../../js/ui/escalas.js');
  const { stateBus } = await import('../../js/state.js');
  const location = new URL('http://127.0.0.1:5599/?apiBase=http://127.0.0.1:3399/api');
  globalThis.window = Object.assign(new EventTarget(), {
    location,
    localStorage: { getItem: key => key === 'hopeos.session' ? JSON.stringify({ access_token: 'fixture' }) : null }
  });
  globalThis.document = Object.assign(new EventTarget(), { getElementById: () => null });
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  await ensureApiBase();
  let falha = true;
  let consultas = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (new URL(url).pathname === '/api/disponibilidade/modelos') {
      consultas++;
      return falha ? Response.json({ error: { message: 'Serviço indisponível' } }, { status: 503 })
        : Response.json({ ok: true, data: [] });
    }
    assert.equal(new URL(url).pathname, '/api/disponibilidade');
    return Response.json({ ok: true, data: { unidade: {}, profissionais: [], excecoes: [] } });
  });
  let atualizacoes = 0;
  const atualizada = () => { atualizacoes++; };
  stateBus.addEventListener('escalas:updated', atualizada);
  t.after(() => stateBus.removeEventListener('escalas:updated', atualizada));
  await carregarEscalas();
  assert.equal(consultas, 1);
  assert.equal(atualizacoes, 0, 'a carga parcial não deve emitir sucesso');
  falha = false;
  await carregarEscalas();
  assert.equal(consultas, 2);
  assert.equal(atualizacoes, 1, 'uma lista realmente vazia é uma carga bem-sucedida');
});
