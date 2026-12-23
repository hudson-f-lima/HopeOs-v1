// Recuperação do caixa: a tela real (apps/business/js/ui/caixa.js) fala com a rota real, com persistência em
// memória e falhas injetadas na rede. Regra provada: exatamente um efeito por intenção, nenhum perdido.
// Limite: IndexedDB é um dublê aqui (o navegador real fica no E2E caixa-recuperacao) e o banco é o dublê
// em memória; a unicidade da chave no Postgres vem dos índices ux_caixa_*_idem da migration 010.
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const http = require('node:http');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const vm = require('node:vm');
const clock = require('../src/config/clock');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { setAuthProvider } = require('../src/auth/provider');
const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');
const { app } = require('../src/app');

const JS = resolve(__dirname, '../../apps/business/js');
const TELA = readFileSync(resolve(JS, 'ui/caixa.js'), 'utf8').replace(/^import [\s\S]*?;$/gm, '').replace(/^export /gm, '');
const [E, EB, UN, UNB, ADMIN, RECEP, PROF, OUTRO] = Array.from({ length: 8 }, randomUUID);
const TOKENS = { 'h.admin.s': ADMIN, 'h.recep.s': RECEP, 'h.prof.s': PROF, 'h.outro.s': OUTRO };
const DIA = '2026-11-10';
const MIN = 60_000;
let agora, server, base, db, criarRegistroDoCaixa;

before(async () => {
  ({ criarRegistroDoCaixa } = await import(pathToFileURL(resolve(JS, 'caixa-pending.js')).href));
  clock.definirRelogio(() => new Date(agora));
  setIdentityStore(createMemoryIdentityStore({
    app_users: Object.values(TOKENS).map(id => ({ id, email: `${id}@example.test`, ativo: true })),
    unidades: [{ id: UN, empresa_id: E, ativo: true }, { id: UNB, empresa_id: EB, ativo: true }],
    empresa_memberships: [[ADMIN, E, 'admin'], [RECEP, E, 'recepcao'], [PROF, E, 'profissional'], [OUTRO, EB, 'admin']]
      .map(([user_id, empresa_id, role]) => ({ id: 'm-' + user_id, user_id, empresa_id, role, status: 'ativo' })),
    membership_units: [RECEP, PROF].map(u => ({ membership_id: 'm-' + u, unit_id: UN }))
  }));
  setAuthProvider({ getUser: async t => ({ id: TOKENS[t] }) });
  server = http.createServer(app).listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { setIdentityStore(); setAuthProvider(); clock.definirRelogio(); server.close(); });
beforeEach(() => {
  agora = Date.parse(`${DIA}T15:00:00Z`);
  db = installMemoryBackend({ empresas: [{ id: E, nome: 'A' }, { id: EB, nome: 'B' }], comandos: [], comando_pagamentos: [], caixa_movimentos: [], formas_pagamento: [], caixa_ajustes: [], caixa_fechamentos: [] });
});

async function chamar(token, path, { method = 'GET', body } = {}) {
  const r = await fetch(base + path, { method, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}
const erro = (status, message = 'falha ' + status) => Object.assign(new Error(message), { status });

function aparelho() {
  const valores = new Map();
  let fila = Promise.resolve();
  return { valores, transacao(chave, gravar, decidir) {
    const acao = fila.then(() => {
      const { retorno, registro } = decidir(valores.get(chave));
      if (gravar && registro === null) valores.delete(chave);
      else if (gravar && registro !== undefined) valores.set(chave, registro);
      return retorno;
    });
    fila = acao.catch(() => {});
    return acao;
  } };
}

// Uma página aberta. `posts`/`gets`: falhas consumidas em ordem. 'perde' = o servidor grava e a resposta some;
// { gravaE: status } = grava e a resposta vira esse status; número = recusa sem chegar à rota; função = altera a resposta. Vazio = rede normal.
function abrir(disco, { token = 'h.admin.s', posts = [], gets = [] } = {}) {
  const nos = new Map();
  const no = id => {
    if (!nos.has(id)) nos.set(id, { value: '', textContent: '', innerHTML: '', dataset: {}, cents: null, classList: { add() {}, remove() {}, toggle() {} }, focus() { pagina.foco = id; } });
    return nos.get(id);
  };
  const sessao = { principal: 'user', user_id: TOKENS[token], empresa_id: token === 'h.outro.s' ? EB : E };
  const pagina = { no, posts, gets, enviados: [], foco: null, state: { session: sessao }, confirma: true };
  const api = async (path, { method = 'GET', body } = {}) => {
    const falha = (method === 'POST' ? posts : gets).shift();
    if (method === 'POST') pagina.enviados.push(structuredClone(body));
    if (typeof falha === 'number') throw erro(falha);
    const r = await chamar(token, path, { method, body });
    if (falha === 'perde') throw erro(503, 'Tempo esgotado');
    if (falha?.gravaE) throw erro(falha.gravaE);
    if (r.status >= 400) throw Object.assign(erro(r.status, r.body.error.message), { code: r.body.error.code, details: r.body.error.details });
    return typeof falha === 'function' ? falha(r.body.data) : r.body.data;
  };
  const contexto = vm.createContext({
    document: { getElementById: no }, state: pagina.state, api, getSession: () => pagina.state.session,
    sessionPode: () => true, readCents: n => n.cents, resetMasked: n => { n.cents = null; }, centsToBRL: c => 'R$ ' + c,
    escapeHtml: String, confirmAction: async () => pagina.confirma, genIdempotencyKey: () => randomUUID(),
    criarRegistroDoCaixa: () => criarRegistroDoCaixa({ transacao: disco.transacao, agora: () => agora })
  });
  vm.runInContext(TELA, contexto);
  contexto.__dia = DIA;
  vm.runInContext('atualizarCaixa = async () => {}; seletor = { getSelection: () => ({ start: __dia, end: __dia }) };', contexto);
  const rodar = codigo => vm.runInContext(codigo, contexto);
  pagina.recuperar = () => rodar("typeof recuperarPendencias === 'function' && recuperarPendencias()");
  pagina.agir = (op, acao) => rodar(`agirNaPendencia('${op}', '${acao}')`);
  pagina.ajuste = (valor, motivo, tipo = 'sangria') => {
    no('caixaAjusteTipo').value = tipo; no('caixaAjusteValor').cents = valor; no('caixaAjusteMotivo').value = motivo;
    return rodar('lancarAjuste()');
  };
  pagina.fechamento = (contado, justificativa = '') => {
    no('caixaContado').cents = contado; no('caixaFundo').cents = 0; no('caixaJustificativa').value = justificativa;
    return rodar('fecharCaixa()');
  };
  pagina.estado = op => no(op === 'ajuste' ? 'caixaPendenteAjuste' : 'caixaPendenteFechamento').dataset.estado || null;
  pagina.msg = op => no(op === 'ajuste' ? 'caixaAjusteMsg' : 'caixaFechamentoMsg').textContent;
  return pagina;
}
const TABELA = { ajuste: 'caixa_ajustes', fechamento: 'caixa_fechamentos' };
const LANCAR = { ajuste: p => p.ajuste(5000, 'Depósito'), fechamento: p => p.fechamento(5000, 'Sobra conferida') };

for (const op of ['ajuste', 'fechamento']) {
  for (const status of [401, 403, 408, 425, 429, 503]) {
    test(`R01 ${op}: gravou, resposta perdida, ${status} no reenvio e recarga → um efeito; o segundo igual é legítimo`, async () => {
      const disco = aparelho();
      const p = abrir(disco, { posts: ['perde', status], gets: op === 'ajuste' ? [null, 503, status] : [503, status] });
      await LANCAR[op](p);
      assert.equal(p.estado(op), 'pendente', p.msg(op));
      await p.agir(op, 'retomar');
      assert.equal(p.estado(op), 'pendente');
      assert.equal(p.enviados.length, 2);
      assert.deepEqual(p.enviados[1], p.enviados[0], 'mesmo pedido e mesma chave');

      const q = abrir(disco);
      await q.recuperar();
      assert.equal(q.estado(op), 'lancado');
      assert.equal(q.enviados.length, 0, 'recarregar nunca reenvia');
      assert.equal(db[TABELA[op]].length, 1);

      await LANCAR[op](q);
      assert.equal(q.enviados.length, 0, 'intenção aberta barra outra');
      await q.agir(op, 'entendi');
      assert.equal(q.estado(op), null);
      await LANCAR[op](q);
      assert.equal(db[TABELA[op]].length, 2, 'dois lançamentos iguais, cada um com a sua intenção');
      assert.equal(new Set(db[TABELA[op]].map(x => x.idempotency_key)).size, 2);
      assert.equal(disco.valores.size, 0);
    });
  }

  for (const status of [401, 403, 409, 422, 429]) {
    test(`R15 ${op}: único envio gravou, mas a resposta virou ${status} → o status não solta a chave`, async () => {
      const disco = aparelho();
      const p = abrir(disco, { posts: [{ gravaE: status }] });
      await LANCAR[op](p);
      assert.deepEqual([p.estado(op), disco.valores.size], ['lancado', 1]);
      await LANCAR[op](p);
      assert.deepEqual([p.enviados.length, db[TABELA[op]].length], [1, 1]);
    });
  }

  test(`R02 ${op}: não chegou ao servidor e a página recarregou → continua guardado e grava uma vez`, async () => {
    const disco = aparelho();
    await LANCAR[op](abrir(disco, { posts: [503] }));
    const p = abrir(disco);
    await p.recuperar();
    assert.equal(p.estado(op), 'pendente');
    assert.equal(db[TABELA[op]].length, 0);
    await p.agir(op, 'retomar');
    assert.equal(db[TABELA[op]].length, 1);
    assert.deepEqual([p.estado(op), disco.valores.size], [null, 0]);
    assert.match(p.msg(op), /Lançado|Caixa fechado/);
  });

  test(`R03 ${op}: "não encontrado" só vira Não lançado depois do prazo; descartar exige isso e o novo grava um`, async () => {
    const disco = aparelho();
    const p = abrir(disco, { posts: [503] });
    await LANCAR[op](p);
    agora += 2 * MIN;
    await p.agir(op, 'descartar');
    assert.equal(p.estado(op), 'pendente', 'envio ainda pode chegar');
    assert.equal(disco.valores.size, 1);
    agora += MIN;
    await p.agir(op, 'conferir');
    assert.equal(p.estado(op), 'nao-lancado');
    await p.agir(op, 'descartar');
    assert.deepEqual([p.estado(op), disco.valores.size, db[TABELA[op]].length], [null, 0, 0]);
    await LANCAR[op](p);
    assert.equal(db[TABELA[op]].length, 1);
  });

  test(`R04 ${op}: resposta 200 que não confere com o pedido não vira sucesso`, async () => {
    const p = abrir(aparelho(), { posts: [d => ({ ...d, id: undefined })], gets: op === 'ajuste' ? [null, 503] : [503] });
    await LANCAR[op](p);
    assert.equal(p.estado(op), 'pendente');
    assert.doesNotMatch(p.msg(op), /Lançado|Caixa fechado/);
  });

  test(`R05 ${op}: sem armazenamento no aparelho, nada é enviado`, async () => {
    const p = abrir({ transacao: async () => { throw new Error('quota'); } });
    await LANCAR[op](p);
    assert.equal(p.enviados.length, 0);
    assert.match(p.msg(op), /nada foi enviado/);
  });
}

for (const [nome, valor, motivo] of [['valor', 7000, 'Depósito'], ['motivo', 5000, 'Lanche da equipe']]) {
  test(`R06 resposta perdida e mudança de ${nome}: mostra o anterior, só lança o novo com liberação explícita`, async () => {
    const p = abrir(aparelho(), { posts: ['perde'], gets: [null, 503] });
    await p.ajuste(5000, 'Depósito');
    await p.ajuste(valor, motivo);
    assert.deepEqual([p.enviados.length, p.estado('ajuste')], [1, 'lancado']);
    assert.match(p.no('caixaPendenteAjuste').innerHTML, /Já lançado[\s\S]*R\$ 5000[\s\S]*Depósito/);
    assert.equal(p.no('caixaAjusteMotivo').value, motivo, 'o que a pessoa digitou fica');
    await p.agir('ajuste', 'entendi');
    await p.ajuste(valor, motivo);
    assert.deepEqual(db.caixa_ajustes.map(a => [a.valor_centavos, a.motivo]), [[5000, 'Depósito'], [valor, motivo]]);
  });
}

test('R07 virada do dia: gravado ontem é reconhecido; não gravado não entra no dia errado', async () => {
  const disco = aparelho();
  await abrir(disco, { posts: ['perde'], gets: [null, 503] }).ajuste(5000, 'Depósito');
  agora = Date.parse('2026-11-11T12:00:00Z');
  const p = abrir(disco);
  await p.recuperar();
  assert.equal(p.estado('ajuste'), 'lancado');
  await p.agir('ajuste', 'retomar');
  assert.deepEqual(db.caixa_ajustes.map(a => a.data), [DIA]);

  p.posts.push(503);
  await p.ajuste(900, 'Café');
  agora = Date.parse('2026-11-12T12:00:00Z');
  await p.agir('ajuste', 'retomar');
  assert.equal(db.caixa_ajustes.length, 1, 'não lança o pedido do dia 11 no dia 12');
  assert.match(p.no('caixaPendenteAjuste').innerHTML, /12\/11\/2026/);
  agora += 3 * MIN;
  await p.agir('ajuste', 'descartar');
  await p.ajuste(900, 'Café');
  assert.deepEqual(db.caixa_ajustes.map(a => a.data), [DIA, '2026-11-12']);
});

test('R08 troca de usuário ou empresa: não vê, não herda nem reenvia; o dono reencontra', async () => {
  const disco = aparelho();
  await abrir(disco, { posts: [503] }).ajuste(5000, 'Depósito');
  for (const token of ['h.recep.s', 'h.outro.s']) {
    const p = abrir(disco, { token });
    await p.recuperar();
    assert.deepEqual([p.estado('ajuste'), p.enviados.length], [null, 0]);
    await p.ajuste(5000, 'Depósito');
  }
  assert.deepEqual(db.caixa_ajustes.map(a => [a.empresa_id, a.actor_id]), [[E, RECEP], [EB, OUTRO]]);
  const dono = abrir(disco);
  await dono.recuperar();
  assert.equal(dono.estado('ajuste'), 'pendente');
  assert.doesNotMatch([...disco.valores.values()].join(), /h\.admin|token|@example/);
});

test('R09 sessão trocada com o envio em curso: a página antiga não mexe na tela e a intenção fica', async () => {
  const disco = aparelho();
  const p = abrir(disco, { posts: [d => { p.state.session = null; return d; }] });
  await p.ajuste(5000, 'Depósito');
  assert.equal(p.msg('ajuste'), '');
  assert.equal(db.caixa_ajustes.length, 1);
});

test('R10 concorrência: duas abas disputam uma intenção; seis POSTs iguais gravam um', async () => {
  const disco = aparelho();
  const [a, b] = [abrir(disco), abrir(disco)];
  a.posts.push('perde');
  await Promise.all([a.ajuste(5000, 'Depósito'), b.ajuste(5000, 'Depósito')]);
  assert.equal(a.enviados.length + b.enviados.length, 1);
  assert.equal(db.caixa_ajustes.length, 1);

  for (const [rota, tabela, body] of [
    ['/caixa/ajustes', 'caixa_ajustes', { tipo: 'suprimento', valorCentavos: 100, motivo: 'Troco', data: DIA, idempotencyKey: 'seis' }],
    ['/caixa/fechamentos', 'caixa_fechamentos', { contadoDinheiroCentavos: 100, observacao: 'Sobra conferida', data: DIA, idempotencyKey: 'seis' }]
  ]) {
    // Barreira na gravação: as seis já passaram pela conferência da chave, então só a unicidade decide.
    const P = SupabaseRepository.prototype; const inserir = P.insert;
    let chegaram = 0; let liberar; const todas = new Promise(r => { liberar = r; }); const prazo = setTimeout(liberar, 5000);
    P.insert = async function (...a) { if (++chegaram === 6) { clearTimeout(prazo); liberar(); } await todas; return inserir.apply(this, a); };
    let rs;
    try { rs = await Promise.all(Array.from({ length: 6 }, () => chamar('h.admin.s', rota, { method: 'POST', body }))); }
    finally { P.insert = inserir; }
    assert.equal(chegaram, 6, 'as seis disputam a gravação');
    assert.equal(db[tabela].filter(x => x.idempotency_key === 'seis').length, 1);
    assert.equal(rs.filter(r => r.status === 201).length, 1, JSON.stringify(rs.map(r => r.status)));
    assert.equal(new Set(rs.map(r => r.body.data.id)).size, 1);
  }
});

test('R11 outra aba reenviou: o descarte com base na consulta antiga é recusado', async () => {
  const disco = aparelho();
  const reg = criarRegistroDoCaixa({ transacao: disco.transacao, agora: () => agora });
  const sessao = { principal: 'user', user_id: ADMIN, empresa_id: E };
  const dados = { tipo: 'sangria', valorCentavos: 1, motivo: 'abc', data: DIA, idempotencyKey: 'k' };
  const t = await reg.iniciar(sessao, 'ajuste', dados);
  agora += 5 * MIN;
  const visto = await reg.ler(sessao, 'ajuste');
  await reg.iniciar(sessao, 'ajuste', { ...dados, valorCentavos: 999 }, t.id);
  agora += 5 * MIN;
  assert.equal(await reg.descartar(sessao, 'ajuste', visto), false);
  assert.equal((await reg.ler(sessao, 'ajuste')).payload.valorCentavos, 1, 'o pedido original não muda');
});

test('R12 justificativa obrigatória: a recusa provada solta a chave; com envio incerto antes, não solta', async () => {
  const disco = aparelho();
  const p = abrir(disco);
  await p.fechamento(5000);
  assert.deepEqual([p.estado('fechamento'), disco.valores.size, p.foco], [null, 0, 'caixaJustificativa']);
  await p.fechamento(5000, 'Sobra conferida');
  assert.equal(db.caixa_fechamentos.length, 1);

  p.posts.push(503);
  await p.fechamento(6000);
  await p.agir('fechamento', 'retomar');
  assert.deepEqual([p.estado('fechamento'), disco.valores.size], ['pendente', 1]);
  assert.equal(db.caixa_fechamentos.length, 1);
});

test('R13 rota: a mesma chave exige o mesmo lançamento por inteiro; o 409 devolve o gravado e nada muda', async () => {
  const aj = { tipo: 'sangria', valorCentavos: 5000, motivo: 'Depósito', data: DIA, idempotencyKey: 'aj' };
  const fe = { contadoDinheiroCentavos: 5000, fundoTrocoCentavos: 0, observacao: 'Sobra conferida', data: DIA, idempotencyKey: 'fe' };
  for (const [rota, tabela, original, mudancas] of [
    ['/caixa/ajustes', 'caixa_ajustes', aj, [{ tipo: 'suprimento' }, { valorCentavos: 1 }, { motivo: 'Outro motivo' }, { data: '2026-11-09' }]],
    ['/caixa/fechamentos', 'caixa_fechamentos', fe, [{ contadoDinheiroCentavos: 1 }, { fundoTrocoCentavos: 1 }, { observacao: 'Outro texto' }, { observacao: undefined }, { data: '2026-11-09' }]]
  ]) {
    const enviar = (body, token = 'h.admin.s') => chamar(token, rota, { method: 'POST', body });
    const criado = await enviar(original);
    assert.equal(criado.status, 201, JSON.stringify(criado.body));
    const foto = structuredClone(db[tabela]);
    for (const m of mudancas) {
      const r = await enviar({ ...original, ...m });
      assert.deepEqual([r.status, r.body.error.code, r.body.error.details.lancamento.id], [409, 'IDEMPOTENCY_MISMATCH', criado.body.data.id], JSON.stringify(m));
    }
    const alheio = await enviar(original, 'h.recep.s');
    assert.deepEqual([alheio.status, alheio.body.error.details.lancamento], [409, null], 'outra pessoa não recebe o lançamento');
    assert.equal((await enviar(original)).body.data.idempotente, true);
    assert.deepEqual(db[tabela], foto);
  }
  const semDia = await chamar('h.admin.s', '/caixa/ajustes', { method: 'POST', body: { ...aj, data: undefined } });
  assert.equal(semDia.body.data.idempotente, true, 'PWA antiga, sem o dia, continua funcionando');
});

test('R14 consulta da tentativa: RBAC, só a própria pessoa e empresa, contagem cega e sem gravar', async () => {
  for (const [rota, body] of [
    ['/caixa/ajustes', { tipo: 'sangria', valorCentavos: 5000, motivo: 'Depósito', idempotencyKey: 'c' }],
    ['/caixa/fechamentos', { contadoDinheiroCentavos: 5000, observacao: 'Sobra conferida', idempotencyKey: 'c' }]
  ]) {
    const consultar = (token, chave = 'c') => chamar(token, `${rota}/tentativa?idempotencyKey=${chave}`);
    assert.equal((await chamar('h.recep.s', rota, { method: 'POST', body })).status, 201);
    const minha = await consultar('h.recep.s');
    assert.deepEqual([minha.status, minha.body.data.gravado, minha.body.data.hoje], [200, true, DIA]);
    assert.ok(!('totalBrutoCentavos' in minha.body.data.lancamento));
    for (const t of ['h.admin.s', 'h.outro.s']) assert.deepEqual((await consultar(t)).body.data, { gravado: false, lancamento: null, hoje: DIA });
    assert.equal((await consultar('h.recep.s', '')).status, 422);
    assert.equal((await consultar('h.prof.s')).status, 403);
    assert.equal((await consultar(null)).status, 401);
  }
  assert.deepEqual([db.caixa_ajustes.length, db.caixa_fechamentos.length], [1, 1]);
});
