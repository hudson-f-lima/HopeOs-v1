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
