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
const { limparLimitesCaixa } = require('../src/routes/financeiroOps');

const JS = resolve(__dirname, '../../apps/business/js');
const TELA = readFileSync(resolve(JS, 'ui/caixa.js'), 'utf8').replace(/^import [\s\S]*?;$/gm, '').replace(/^export /gm, '');
const [E, EB, UN, UNB, ADMIN, RECEP, PROF, OUTRO, DUAS] = Array.from({ length: 9 }, randomUUID);
const TOKENS = { 'h.admin.s': ADMIN, 'h.recep.s': RECEP, 'h.prof.s': PROF, 'h.outro.s': OUTRO, 'h.duas.s': DUAS };
const DIA = '2026-11-10';
const MIN = 60_000;
let agora, server, base, db, criarRegistroDoCaixa;

before(async () => {
  ({ criarRegistroDoCaixa } = await import(pathToFileURL(resolve(JS, 'caixa-pending.js')).href));
  clock.definirRelogio(() => new Date(agora));
  setIdentityStore(createMemoryIdentityStore({
    app_users: Object.values(TOKENS).map(id => ({ id, email: `${id}@example.test`, ativo: true })),
    unidades: [{ id: UN, empresa_id: E, ativo: true }, { id: UNB, empresa_id: EB, ativo: true }],
    empresa_memberships: [[ADMIN, E, 'admin'], [RECEP, E, 'recepcao'], [PROF, E, 'profissional'], [OUTRO, EB, 'admin'], [DUAS, E, 'admin'], [DUAS, EB, 'admin']]
      .map(([user_id, empresa_id, role]) => ({ id: `m-${user_id}${user_id === DUAS ? empresa_id : ''}`, user_id, empresa_id, role, status: 'ativo' })),
    membership_units: [RECEP, PROF].map(u => ({ membership_id: 'm-' + u, unit_id: UN }))
  }));
  setAuthProvider({ getUser: async t => ({ id: TOKENS[t] }) });
  server = http.createServer(app).listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(async () => { presas.forEach(soltar => soltar()); await Promise.allSettled(emCurso); setIdentityStore(); setAuthProvider(); clock.definirRelogio(); server.close(); server.closeAllConnections(); });
const emCurso = []; // envios segurados: terminam antes de o servidor fechar
const presas = []; // gravações seguradas: soltas no fim mesmo se um teste falhar
beforeEach(() => {
  agora = Date.parse(`${DIA}T15:00:00Z`);
  limparLimitesCaixa(); // o relógio volta a cada teste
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
// { segura } = o envio fica parado no servidor, já dentro da gravação, e a pessoa vê queda de rede;
// { gravaE: status } = grava e a resposta vira esse status; número = recusa sem chegar à rota; função = altera a resposta. Vazio = rede normal.
function abrir(disco, { token = 'h.admin.s', posts = [], gets = [], apiReal = null, gestao = true } = {}) {
  const nos = new Map();
  const no = id => {
    let html = ''; // como no DOM, texto e HTML são o mesmo conteúdo; aqui o texto vem com a marcação
    if (!nos.has(id)) nos.set(id, { value: '', get textContent() { return html; }, set textContent(t) { html = String(t); }, get innerHTML() { return html; }, set innerHTML(t) { html = String(t); }, dataset: {}, cents: null, classList: { add() {}, remove() {}, toggle() {} }, focus() { pagina.foco = id; }, querySelector: () => ({ focus() { pagina.foco = `${id} button`; } }) });
    return nos.get(id);
  };
  const sessao = { principal: 'user', user_id: TOKENS[token], empresa_id: token === 'h.outro.s' ? EB : E };
  const pagina = { no, posts, gets, enviados: [], rotas: [], foco: null, state: { session: sessao }, confirma: true, dialogos: [], recargas: [] };
  const api = async (path, { method = 'GET', body } = {}) => {
    const falha = (method === 'POST' ? posts : gets).shift();
    if (method === 'POST') { pagina.enviados.push(structuredClone(body)); pagina.rotas.push(path); }
    if (typeof falha === 'number') throw erro(falha);
    if (falha?.segura) {
      falha.fim = chamar(token, path, { method, body });
      emCurso.push(falha.fim);
      await falha.segura.chegou;
      throw erro(503, 'Tempo esgotado');
    }
    const r = await chamar(token, path, { method, body });
    if (falha === 'perde') throw erro(503, 'Tempo esgotado');
    if (falha?.gravaE) throw erro(falha.gravaE);
    if (r.status >= 400) throw Object.assign(erro(r.status, r.body.error.message), { code: r.body.error.code, details: r.body.error.details });
    return typeof falha === 'function' ? falha(r.body.data) : r.body.data;
  };
  const contexto = vm.createContext({
    document: { getElementById: no }, state: pagina.state, api: apiReal || api, getSession: () => pagina.state.session,
    sessionPode: acao => gestao || acao !== 'painel:financeiro', todayStr: () => DIA, readCents: n => n.cents, resetMasked: n => { n.cents = null; }, centsToBRL: c => 'R$ ' + c,
    escapeHtml: String, CSS: { escape: String }, confirmAction: async d => { pagina.dialogos.push(`${d.title} ${d.message}`); return pagina.confirma; }, genIdempotencyKey: () => randomUUID(),
    criarRegistroDoCaixa: () => criarRegistroDoCaixa({ transacao: disco.transacao })
  });
  vm.runInContext(TELA, contexto);
  contexto.__dia = DIA;
  contexto.__recarregou = d => { pagina.recargas.push(d); };
  contexto.__fim = null;
  vm.runInContext("atualizarCaixa = async () => { modoPeriodo(!diaEscolhido()); __recarregou(diaEscolhido()); }; seletor = { getSelection: () => ({ start: __dia, end: __fim || __dia }), setSelection: s => { __dia = s.start; __fim = s.end; } };", contexto);
  const rodar = codigo => vm.runInContext(codigo, contexto);
  pagina.dia = (d, fim = d) => { contexto.__dia = d; contexto.__fim = fim; };
  pagina.diaNaTela = () => rodar('diaEscolhido()');
  pagina.ofereceIrAoDia = () => /data-caixa-ir-dia/.test(no('caixaFechamentoMsg').innerHTML);
  pagina.irAoDia = () => rodar("typeof irAoDiaCancelado === 'function' && irAoDiaCancelado()");
  pagina.recuperar = () => rodar("typeof recuperarPendencias === 'function' && recuperarPendencias()");
  // Como o clique: a tentativa é a do cartão mostrado (a `n`-ésima, quando há de mais de um dia).
  pagina.cartoes = op => [...no(op === 'ajuste' ? 'caixaPendenteAjuste' : 'caixaPendenteFechamento').innerHTML.matchAll(/data-caixa-tentativa="([^"]+)" data-estado="([^"]+)"/g)].map(([, id, estado]) => ({ id, estado }));
  pagina.agir = (op, acao, n = 0) => rodar(`agirNaPendencia('${op}', '${acao}', ${JSON.stringify(pagina.cartoes(op)[n]?.id)})`);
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

  test(`R03 ${op}: "não localizado" nunca vira "não lançado", nem com o tempo; a mesma tentativa resolve`, async () => {
    const disco = aparelho();
    const p = abrir(disco, { posts: [503] });
    await LANCAR[op](p);
    for (const espera of [2 * MIN, 3 * MIN, 24 * 60 * MIN - 5 * MIN]) {
      agora += espera;
      await p.agir(op, 'conferir');
      await p.agir(op, 'descartar');
      assert.deepEqual([p.estado(op), disco.valores.size], ['pendente', 1]);
      const card = p.no(op === 'ajuste' ? 'caixaPendenteAjuste' : 'caixaPendenteFechamento').innerHTML;
      assert.match(card, /Não localizado no servidor até agora/);
      assert.doesNotMatch(card, /<b>Não lançado|Descartar/);
    }
    agora = Date.parse(`${DIA}T15:10:00Z`);
    await p.agir(op, 'retomar');
    assert.deepEqual([db[TABELA[op]].length, disco.valores.size, p.estado(op)], [1, 0, null]);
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
  assert.equal(p.estado('ajuste'), 'pendente', 'recusa por dia não prova o destino do primeiro envio');
  await p.ajuste(900, 'Café');
  assert.deepEqual(db.caixa_ajustes.map(a => a.data), [DIA, '2026-11-12'], 'hoje opera');
  const q = abrir(disco);
  await q.recuperar();
  assert.equal(q.estado('ajuste'), 'pendente', 'a de ontem continua guardada');
  await q.agir('ajuste', 'retomar');
  assert.equal(q.enviados[0].data, '2026-11-11', 'o reenvio não muda a data');
  assert.equal(db.caixa_ajustes.length, 2);
});

// Para a primeira gravação do caixa no último passo antes do banco, até `soltar()`.
function segurarGravacao() {
  const P = SupabaseRepository.prototype; const inserir = P.insert;
  let avisar; let soltar;
  const chegou = new Promise(r => { avisar = r; }); const livre = new Promise(r => { soltar = r; });
  presas.push(soltar);
  P.insert = async function (...a) { P.insert = inserir; avisar(); await livre; return inserir.apply(this, a); };
  return { chegou, soltar };
}

for (const op of ['ajuste', 'fechamento']) {
  test(`R16 ${op}: gravação atrasada além de 3 min → não descarta, não abre outra, e termina com um efeito`, async () => {
    const disco = aparelho();
    const segura = segurarGravacao(); const envio = { segura };
    const p = abrir(disco, { posts: [envio] });
    await LANCAR[op](p);
    agora += 180_001;
    await p.agir(op, 'conferir');
    const estado = p.estado(op);
    await p.agir(op, 'descartar');
    const q = abrir(disco); // recarga e segunda aba
    await q.recuperar();
    await LANCAR[op](q);
    segura.soltar();
    assert.equal((await envio.fim).status, 201);
    assert.equal(db[TABELA[op]].length, 1, 'um efeito');
    assert.deepEqual([estado, q.enviados.length], ['pendente', 0]);
    await q.agir(op, 'conferir');
    assert.equal(q.estado(op), 'lancado');
    await q.agir(op, 'entendi');
    await LANCAR[op](q);
    assert.equal(db[TABELA[op]].length, 2, 'outro igual, legítimo, continua possível');
  });
}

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

test('R11 duas abas: "Entendi" na tela antiga não solta a intenção nova da outra aba', async () => {
  const disco = aparelho();
  await abrir(disco, { posts: ['perde'], gets: [null, 503] }).ajuste(5000, 'Depósito');
  const [a, b] = [abrir(disco), abrir(disco)];
  await a.recuperar(); await b.recuperar();
  await b.agir('ajuste', 'entendi');
  b.posts.push(503);
  await b.ajuste(700, 'Café');
  await a.agir('ajuste', 'entendi');
  assert.deepEqual([a.estado('ajuste'), disco.valores.size], ['pendente', 1]);
  await a.agir('ajuste', 'retomar');
  assert.deepEqual(db.caixa_ajustes.map(x => x.valor_centavos), [5000, 700]);
});

test('R17 virada do dia: o envio que já passou pela conferência ainda grava depois da recusa do reenvio', async () => {
  const disco = aparelho();
  const segura = segurarGravacao(); const envio = { segura };
  const p = abrir(disco, { posts: [envio] });
  await p.ajuste(5000, 'Depósito');
  agora = Date.parse('2026-11-11T12:00:00Z');
  await p.agir('ajuste', 'retomar');
  assert.equal(p.estado('ajuste'), 'pendente');
  await p.ajuste(5000, 'Depósito');
  assert.deepEqual(db.caixa_ajustes.map(a => a.data), ['2026-11-11']);
  segura.soltar(); await envio.fim;
  await p.agir('ajuste', 'conferir');
  assert.equal(p.estado('ajuste'), 'lancado');
  assert.deepEqual(db.caixa_ajustes.map(a => a.data).sort(), [DIA, '2026-11-11'], 'uma por intenção, cada uma no seu dia');
  assert.equal(new Set(db.caixa_ajustes.map(a => a.idempotency_key)).size, 2);
});

test('R18 api.js real: 401 com gravação em curso não gera segundo POST escondido nem solta a intenção', async () => {
  const fetchReal = globalThis.fetch; const antes = { window: globalThis.window, document: globalThis.document };
  const guarda = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
  const API = 'http://127.0.0.1:3399/api';
  const segura = segurarGravacao(); const posts = []; let atrasado; let renovacoes = 0;
  const ok = data => Response.json({ ok: true, data });
  const credencial = () => ok({ access_token: 'h.admin.s', refresh_token: 'r', expires_in: 3600 });
  globalThis.window = Object.assign(new EventTarget(), { location: new URL(`http://127.0.0.1:5599/index.html?apiBase=${API}`), localStorage: guarda(), sessionStorage: guarda(), crypto: globalThis.crypto, history: { replaceState() {} } });
  globalThis.document = new EventTarget();
  globalThis.fetch = async (alvo, pedido) => {
    if (!String(alvo).startsWith(API)) return fetchReal(alvo, pedido);
    const rota = alvo.slice(API.length);
    if (rota === '/auth/config') return ok({ supabaseUrl: null, publishableKey: null, providers: {} });
    if (rota === '/auth/login') return credencial();
    if (rota === '/auth/refresh') { renovacoes++; return credencial(); }
    const { signal: _, ...resto } = pedido || {};
    if (resto.method !== 'POST') return fetchReal(base + rota, resto);
    posts.push(JSON.parse(resto.body));
    if (posts.length > 1) return fetchReal(base + rota, resto);
    atrasado = fetchReal(base + rota, resto);
    await segura.chegou;
    agora = Date.parse('2026-11-11T12:00:00Z'); // o dia vira com o primeiro envio parado na gravação
    return Response.json({ ok: false, error: { code: 'UNAUTHENTICATED', message: 'Sessão vencida' } }, { status: 401 });
  };
  try {
    const m = await import(pathToFileURL(resolve(JS, 'api.js')).href + '?gate=caixa');
    await m.loadConfig(); await m.login('a@example.test', 'x');
    const disco = aparelho();
    await abrir(disco, { apiReal: m.api }).ajuste(5000, 'Depósito');
    const [enviados, guardadas] = [posts.length, disco.valores.size];
    segura.soltar(); assert.equal((await atrasado).status, 201);
    assert.deepEqual([enviados, guardadas], [1, 1], `POSTs e intenções guardadas (renovações: ${renovacoes})`);
    const q = abrir(disco); // depois de entrar de novo
    await q.recuperar();
    assert.equal(q.estado('ajuste'), 'lancado');
    assert.deepEqual(db.caixa_ajustes.map(a => a.data), [DIA]);
  } finally { segura.soltar(); globalThis.fetch = fetchReal; Object.assign(globalThis, antes); }
});

test('R19 dias diferentes: hoje opera com a de ontem guardada, em abas, atores e empresas isolados', async () => {
  const disco = aparelho();
  await abrir(disco, { posts: [503] }).ajuste(5000, 'Depósito');
  agora = Date.parse('2026-11-11T12:00:00Z');
  const [a, b] = [abrir(disco, { posts: ['perde', 503] }), abrir(disco, { posts: ['perde', 503] })];
  await Promise.all([a.ajuste(5000, 'Depósito'), b.ajuste(5000, 'Depósito')]);
  assert.equal(a.enviados.length + b.enviados.length, 1, 'uma intenção aberta por dia, mesmo com duas abas');
  await a.agir('ajuste', 'conferir');
  assert.deepEqual(a.cartoes('ajuste').map(c => c.estado), ['pendente', 'lancado']);
  assert.match(a.no('caixaPendenteAjuste').innerHTML, /10\/11\/2026[\s\S]*não impede[\s\S]*11\/11\/2026/i);
  for (const token of ['h.recep.s', 'h.outro.s']) {
    const p = abrir(disco, { token });
    await p.recuperar();
    assert.equal(p.estado('ajuste'), null);
  }
  await a.agir('ajuste', 'entendi', 1);
  assert.deepEqual(a.cartoes('ajuste').map(c => c.estado), ['pendente'], 'liberar a de hoje não solta a de ontem');
  assert.deepEqual(db.caixa_ajustes.map(x => x.data), ['2026-11-11']);
});

test('R20 fechamento: a pendência prende só a própria competência', async () => {
  const p = abrir(aparelho(), { posts: [503] });
  await p.fechamento(5000, 'Sobra conferida');
  await p.fechamento(5000, 'Sobra conferida');
  assert.equal(p.enviados.length, 1);
  p.dia('2026-11-09');
  await p.fechamento(5000, 'Sobra conferida');
  assert.deepEqual(db.caixa_fechamentos.map(f => f.data), ['2026-11-09']);
  assert.deepEqual(p.cartoes('fechamento').length, 1);
});

test('R21 registro da versão anterior (uma só tentativa) é lido, não bloqueia hoje e não se perde', async () => {
  const disco = aparelho();
  await abrir(disco, { posts: [503] }).ajuste(5000, 'Depósito');
  const [chave] = disco.valores.keys();
  const guardado = JSON.parse(disco.valores.get(chave));
  const antigo = Array.isArray(guardado) ? guardado[0] : guardado;
  disco.valores.set(chave, JSON.stringify({ ...antigo, ultimoEnvioEm: agora }));
  agora = Date.parse('2026-11-11T12:00:00Z');
  const p = abrir(disco);
  await p.recuperar();
  assert.equal(p.estado('ajuste'), 'pendente');
  await p.ajuste(700, 'Café');
  assert.deepEqual(db.caixa_ajustes.map(a => a.data), ['2026-11-11']);
  await p.recuperar();
  assert.match(p.no('caixaPendenteAjuste').innerHTML, /R\$ 5000/);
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

// ---------- Cancelar uma tentativa de fechamento (guarda do rascunho #236, aqui no dublê) ----------
// O mesmo roteiro da rota roda contra PostgreSQL e PostgREST reais em scripts/prova-caixa-cancelamento.mjs.
const CANCELAR = '/caixa/fechamentos/tentativa/cancelar';
const comGuarda = () => { db = installMemoryBackend({ ...db, caixa_intencoes: [] }); };
// Fechamento sem diferença parado na gravação; uma sangria muda o esperado e o reenvio passa a exigir justificativa.
async function presaPorJustificativa(disco, { token } = {}) {
  const segura = segurarGravacao(); const envio = { segura };
  const p = abrir(disco, { token, posts: [envio] });
  await p.fechamento(0);
  await p.ajuste(5000, 'Depósito');
  assert.ok(!/data-caixa-acao="cancelar"/.test(p.no('caixaPendenteFechamento').innerHTML), 'sem exigência, não oferece cancelar');
  await p.agir('fechamento', 'retomar', p.cartoes('fechamento').findIndex(c => c.id === p.enviados[0].idempotencyKey));
  return { p, envio, segura };
}
const ofereceCancelar = p => /data-caixa-acao="cancelar">Cancelar esta tentativa</.test(p.no('caixaPendenteFechamento').innerHTML);

test('R22 cancelar vence: o envio atrasado não grava, e só depois sai um fechamento novo, com outra chave', async () => {
  comGuarda();
  const disco = aparelho();
  const { p, envio, segura } = await presaPorJustificativa(disco);
  assert.deepEqual([p.estado('fechamento'), ofereceCancelar(p)], ['pendente', true]);
  assert.equal(db.caixa_intencoes.length, 0, 'nada é cancelado sozinho');
  await p.fechamento(0, 'Sangria conferida');
  assert.match(p.msg('fechamento'), /Nada novo foi enviado/, 'antes do desfecho, outro não sai');

  const q = abrir(disco);
  await q.recuperar();
  assert.deepEqual([ofereceCancelar(q), q.enviados.length], [true, 0], 'a opção sobrevive à recarga e nada é enviado');
  await q.agir('fechamento', 'cancelar');
  assert.deepEqual(q.rotas, [CANCELAR], 'cancelar não reenvia nem cria outra tentativa');
  assert.deepEqual([q.estado('fechamento'), disco.valores.size, q.foco], [null, 0, 'caixaJustificativa']);
  assert.match(q.msg('fechamento'), /10\/11\/2026 cancelada: ela não será gravada/);

  segura.soltar();
  const atrasado = await envio.fim;
  assert.deepEqual([atrasado.status, atrasado.body.error.code, atrasado.body.error.details], [409, 'CAIXA_TENTATIVA_NAO_ACEITA', null]);
  assert.equal(db.caixa_fechamentos.length, 0);
  await q.fechamento(0, 'Sangria conferida');
  assert.equal(db.caixa_fechamentos.length, 1);
  assert.notEqual(db.caixa_fechamentos[0].idempotency_key, p.enviados[0].idempotencyKey);
});

test('R23 gravação vence: cancelar mostra o fechamento existente e não duplica', async () => {
  comGuarda();
  const disco = aparelho();
  const { p, envio, segura } = await presaPorJustificativa(disco);
  segura.soltar(); assert.equal((await envio.fim).status, 201);
  const antes = structuredClone(db.caixa_fechamentos);
  await p.agir('fechamento', 'cancelar');
  assert.deepEqual([p.estado('fechamento'), disco.valores.size], ['lancado', 1]);
  assert.match(p.msg('fechamento'), /Nada foi cancelado: este fechamento já estava gravado/);
  assert.deepEqual(db.caixa_fechamentos, antes, 'D-013: o gravado não muda');
  await p.agir('fechamento', 'entendi');
  assert.equal(disco.valores.size, 0);
});

const alterar = mudar => r => { const x = structuredClone(r); mudar(x); return x; };
const incertos = {
  401: 401, 403: 403, 'API antiga (404)': 404, 409: 409, 429: 429, 503: 503, 'resposta perdida': 'perde', 'corpo vazio': () => ({}),
  'sem o pedido': alterar(r => { delete r.pedido; }), 'outra chave': alterar(r => { r.pedido.idempotencyKey = 'x'; }), 'outra empresa': alterar(r => { r.pedido.empresaId = EB; }),
  'outra pessoa': alterar(r => { r.pedido.atorId = RECEP; }), 'outro dia': alterar(r => { r.pedido.data = '2026-11-09'; }), 'outro valor': alterar(r => { r.pedido.contadoDinheiroCentavos = 1; }),
  'outro fundo': alterar(r => { r.pedido.fundoTrocoCentavos = 1; }), 'outro texto': alterar(r => { r.pedido.observacao = 'x'; }),
  'estado desconhecido': alterar(r => { r.estado = 'PENDENTE'; }), 'EFETIVADA sem o fechamento': alterar(r => { r.estado = 'EFETIVADA'; })
};
for (const [nome, falha] of Object.entries(incertos)) {
  test(`R24 cancelamento sem confirmação exata (${nome}) → continua pendente, e repetir resolve`, async () => {
    comGuarda();
    const disco = aparelho();
    const { p } = await presaPorJustificativa(disco);
    const guardada = [...disco.valores.values()];
    p.posts.push(falha);
    await p.agir('fechamento', 'cancelar');
    assert.deepEqual([p.estado('fechamento'), ofereceCancelar(p), p.foco], ['pendente', true, 'caixaPendenteFechamento button']);
    assert.match(p.no('caixaPendenteFechamento').innerHTML, /Cancelamento não confirmado/);
    assert.deepEqual([...disco.valores.values()], guardada);
    await p.fechamento(0, 'Sangria conferida');
    assert.equal(db.caixa_fechamentos.length, 0, 'nenhuma nova antes do desfecho');
    const q = abrir(disco);
    await q.recuperar();
    await q.agir('fechamento', 'cancelar');
    assert.deepEqual([q.estado('fechamento'), disco.valores.size, db.caixa_intencoes.length], [null, 0, 1]);
  });
}

test('R25 banco sem a guarda: 503, nada muda e a tentativa continua', async () => {
  const disco = aparelho();
  const { p, envio, segura } = await presaPorJustificativa(disco);
  await p.agir('fechamento', 'cancelar');
  assert.deepEqual([p.estado('fechamento'), disco.valores.size], ['pendente', 1]);
  assert.match(p.no('caixaPendenteFechamento').innerHTML, /ainda não está disponível/);
  segura.soltar(); assert.equal((await envio.fim).status, 201, 'sem a guarda o atrasado grava: soltar seria duplicar');
  await p.agir('fechamento', 'conferir');
  assert.equal(p.estado('fechamento'), 'lancado');
});

test('R26 cancelamento confirmado, mas o aparelho não apaga → continua guardada e repetir dá o mesmo desfecho', async () => {
  comGuarda();
  const disco = aparelho();
  const { p } = await presaPorJustificativa(disco);
  const real = disco.transacao;
  const q = abrir({ valores: disco.valores, transacao: (c, gravar, d) => (gravar ? Promise.reject(new Error('cheio')) : real(c, gravar, d)) });
  await q.recuperar(); await q.agir('fechamento', 'cancelar');
  assert.equal(disco.valores.size, 1);
  await p.agir('fechamento', 'cancelar');
  assert.deepEqual([disco.valores.size, db.caixa_intencoes.map(i => i.estado)], [0, ['CANCELADA']]);
});

test('R27 duas abas: a que ficou para trás não reenvia nem solta a tentativa nova', async () => {
  comGuarda();
  const disco = aparelho();
  const { p } = await presaPorJustificativa(disco);
  const b = abrir(disco); await b.recuperar(); // cartão da antiga
  await p.agir('fechamento', 'cancelar');
  p.posts.push('perde');
  await p.fechamento(0, 'Sangria conferida'); // nova intenção, gravada, sem resposta
  const antes = [...disco.valores.values()];
  for (const acao of ['cancelar', 'retomar']) {
    b.no('caixaPendenteFechamento').innerHTML = `data-caixa-tentativa="${p.enviados[0].idempotencyKey}" data-estado="pendente"`;
    await b.agir('fechamento', acao);
  }
  assert.deepEqual([b.enviados.length, [...disco.valores.values()]], [0, antes]);
  assert.equal(db.caixa_fechamentos.length, 1);
});

test('R28 duas abas cancelando e reenviando juntas: um só desfecho', async () => {
  comGuarda();
  for (let i = 0; i < 20; i++) {
    agora += MIN; // cada rodada no seu minuto: aqui se prova a disputa, não o limite (R40)
    const k = randomUUID(); const body = { data: DIA, contadoDinheiroCentavos: 7000 + i, fundoTrocoCentavos: 0, observacao: 'Sobra conferida', idempotencyKey: k };
    const rs = await Promise.all(Array.from({ length: 6 }, (_, j) => chamar('h.admin.s', (i + j) % 2 ? CANCELAR : '/caixa/fechamentos', { method: 'POST', body })));
    assert.ok(rs.every(r => r.status !== 429));
    const gravou = db.caixa_fechamentos.filter(f => f.idempotency_key === k).length;
    const estados = new Set(rs.map(r => r.body.data?.estado).filter(Boolean));
    assert.deepEqual([...estados], [gravou ? 'EFETIVADA' : 'CANCELADA']);
  }
});

test('R29 isolamento: cancelar a de hoje não toca a de ontem, nem a de outra pessoa ou empresa', async () => {
  comGuarda();
  const disco = aparelho();
  const ontem = abrir(disco, { posts: [503] }); ontem.dia('2026-11-09');
  await ontem.fechamento(300, 'Ontem conferido');
  for (const token of ['h.recep.s', 'h.outro.s']) await abrir(disco, { token, posts: [503] }).fechamento(400, 'Outro conferido');
  const { p } = await presaPorJustificativa(disco);
  const hoje = p.cartoes('fechamento').findIndex(c => c.id === p.enviados[0].idempotencyKey);
  await p.agir('fechamento', 'cancelar', hoje);
  assert.deepEqual(p.cartoes('fechamento').map(c => c.id), [ontem.enviados[0].idempotencyKey]);
  assert.equal(disco.valores.size, 3);
  assert.deepEqual(db.caixa_intencoes.map(i => i.chave), [p.enviados[0].idempotencyKey]);
});

test('R30 rota de cancelamento: papel, empresa, pessoa e pedido; nada do desfecho alheio nem do esperado', async () => {
  comGuarda();
  const pedido = { data: DIA, contadoDinheiroCentavos: 5000, fundoTrocoCentavos: 0, observacao: 'Sobra conferida' };
  const post = (token, rota, body) => chamar(token, rota, { method: 'POST', body });
  const gravada = { ...pedido, idempotencyKey: 'gravada' }; const cancelada = { ...pedido, idempotencyKey: 'cancelada' };
  assert.equal((await post('h.recep.s', '/caixa/fechamentos', gravada)).status, 201);
  const efetivada = await post('h.recep.s', CANCELAR, gravada);
  assert.deepEqual([efetivada.status, efetivada.body.data.estado, efetivada.body.data.pedido.atorId], [200, 'EFETIVADA', RECEP]);
  const c = await post('h.recep.s', CANCELAR, { ...cancelada, observacao: '  Sobra conferida\u00a0' });
  assert.deepEqual(c.body.data, { estado: 'CANCELADA', pedido: { empresaId: E, atorId: RECEP, idempotencyKey: 'cancelada', ...pedido }, lancamento: null });
  for (const r of [efetivada, c]) assert.ok(!/esperado|diferen|bruto/i.test(JSON.stringify(r.body)), 'D-099');
  assert.equal((await post('h.recep.s', CANCELAR, cancelada)).body.data.estado, 'CANCELADA', 'repetir dá o mesmo');

  // Outra pessoa, ou outro pedido: a mesma recusa para gravada e cancelada, sem dizer qual é.
  for (const [token, muda] of [['h.admin.s', {}], ['h.recep.s', { contadoDinheiroCentavos: 1 }], ['h.recep.s', { data: '2026-11-09' }], ['h.recep.s', { fundoTrocoCentavos: 1 }], ['h.recep.s', { observacao: 'Outra coisa' }]]) {
    const [a, b] = [await post(token, CANCELAR, { ...gravada, ...muda }), await post(token, CANCELAR, { ...cancelada, ...muda })];
    assert.deepEqual([a.status, a.body.error.code, a.body], [409, 'CAIXA_TENTATIVA_DIVERGENTE', b.body]);
  }
  const [envioA, envioB] = [await post('h.admin.s', '/caixa/fechamentos', gravada), await post('h.admin.s', '/caixa/fechamentos', cancelada)];
  assert.deepEqual([envioA.status, envioA.body], [409, envioB.body], 'reenvio com chave alheia também não revela');
  assert.equal((await post('h.outro.s', CANCELAR, cancelada)).body.data.estado, 'CANCELADA', 'outra empresa é outro espaço de chaves');

  assert.equal((await post('h.prof.s', CANCELAR, cancelada)).status, 403);
  assert.equal((await post(null, CANCELAR, cancelada)).status, 401);
  const n = db.caixa_intencoes.length;
  for (const ruim of [{ data: undefined }, { data: '2026-13-01' }, { data: '2999-01-01' }, { contadoDinheiroCentavos: -1 }, { contadoDinheiroCentavos: 1.5 }, { fundoTrocoCentavos: '0' }, { observacao: 'x'.repeat(501) }, { idempotencyKey: '' }, { empresaId: EB }, { actorId: ADMIN }, { extra: 1 }]) {
    assert.equal((await post('h.recep.s', CANCELAR, { ...cancelada, idempotencyKey: 'ruim', ...ruim })).status, 422, JSON.stringify(ruim));
  }
  assert.deepEqual([db.caixa_intencoes.length, db.caixa_fechamentos.length], [n, 1]);
});

test('R31 desfecho incompleto do banco nunca vira resultado', async () => {
  comGuarda();
  const P = SupabaseRepository.prototype; const real = P.cancelarFechamentoCaixa;
  const body = { data: DIA, contadoDinheiroCentavos: 1, idempotencyKey: 'k' };
  try {
    for (const estado of [null, undefined, '', 'PENDENTE', 'EFETIVADA']) {
      P.cancelarFechamentoCaixa = async () => estado;
      const r = await chamar('h.admin.s', CANCELAR, { method: 'POST', body });
      assert.deepEqual([r.status, r.body.error.code], [503, 'CAIXA_DESFECHO_NAO_CONFIRMADO'], String(estado));
    }
  } finally { P.cancelarFechamentoCaixa = real; }
});

test('R32 sessão trocada durante o cancelamento: a tela nova não muda, e a tentativa da pessoa se resolve', async () => {
  comGuarda();
  const disco = aparelho();
  const { p } = await presaPorJustificativa(disco);
  p.posts.push(r => { p.state.session = { principal: 'user', user_id: RECEP, empresa_id: E }; return r; });
  await p.agir('fechamento', 'cancelar');
  assert.equal(p.msg('fechamento'), '');
  assert.equal(disco.valores.size, 0, 'o desfecho confirmado é da pessoa que pediu');
});

test('R33 cancelou sem saber e reenvia a mesma: a recusa não vira desfecho; cancelar de novo confirma', async () => {
  comGuarda();
  const disco = aparelho();
  const { p } = await presaPorJustificativa(disco);
  p.posts.push('perde');
  await p.agir('fechamento', 'cancelar');
  db.caixa_ajustes.length = 0; // sem diferença, o reenvio chega até a guarda
  await p.agir('fechamento', 'retomar');
  assert.deepEqual([p.estado('fechamento'), ofereceCancelar(p), disco.valores.size, db.caixa_fechamentos.length], ['pendente', true, 1, 0]);
  assert.match(p.no('caixaPendenteFechamento').innerHTML, /não aceita mais o envio/);
  await p.agir('fechamento', 'cancelar');
  assert.deepEqual([p.estado('fechamento'), disco.valores.size], [null, 0]);
});

const ONTEM = '2026-11-09';
// Uma tentativa de ontem já cancelável, com outro dia na tela e valores desse outro dia digitados.
async function ontemCancelavel(disco, opcoes) {
  comGuarda();
  const p = abrir(disco, { posts: [503], ...opcoes });
  db.caixa_ajustes.push({ id: randomUUID(), empresa_id: E, unidade_id: null, data: ONTEM, tipo: 'suprimento', valor_centavos: 5000, motivo: 'Troco', idempotency_key: 'x', actor_id: ADMIN });
  p.dia(ONTEM);
  if (opcoes?.gestao === false) await criarRegistroDoCaixa({ transacao: disco.transacao }).iniciar(p.state.session, 'fechamento', { data: ONTEM, contadoDinheiroCentavos: 0, fundoTrocoCentavos: 0, idempotencyKey: randomUUID() });
  else await p.fechamento(0);
  if (opcoes?.gestao === false) { p.posts.length = 0; await p.recuperar(); }
  await p.agir('fechamento', 'retomar');
  assert.ok(ofereceCancelar(p), p.msg('fechamento'));
  p.dia(DIA);
  p.no('caixaContado').cents = 777; p.no('caixaFundo').cents = 88; p.no('caixaJustificativa').value = 'Texto de hoje';
  p.foco = null; p.recargas.length = 0;
  return p;
}
const formulario = p => [p.no('caixaContado').cents, p.no('caixaFundo').cents, p.no('caixaJustificativa').value];

test('R34 cancela a de ontem com hoje na tela: diz os dois dias, não leva à justificativa de hoje; a ação troca o dia sem levar valores', async () => {
  const disco = aparelho();
  const p = await ontemCancelavel(disco);
  await p.agir('fechamento', 'cancelar');
  assert.match(p.msg('fechamento'), /09\/11\/2026 cancelada/);
  assert.match(p.msg('fechamento'), /10\/11\/2026/, 'diz qual dia está na tela');
  assert.notEqual(p.foco, 'caixaJustificativa');
  assert.deepEqual([p.ofereceIrAoDia(), p.diaNaTela(), formulario(p)], [true, DIA, [777, 88, 'Texto de hoje']], 'nada muda sem o toque');
  const antes = p.enviados.length;
  await p.irAoDia();
  assert.deepEqual([p.diaNaTela(), p.recargas, formulario(p), p.foco, p.ofereceIrAoDia()], [ONTEM, [ONTEM], [null, null, ''], 'caixaContado', false]);
  assert.equal(p.enviados.length, antes, 'trocar o dia não envia');
  await p.fechamento(0, 'Sangria de ontem');
  assert.deepEqual(db.caixa_fechamentos.map(f => [f.data, f.observacao]), [[ONTEM, 'Sangria de ontem']]);
});

test('R35 o diálogo final diz o dia, o contado e o fundo; fechar outro dia de propósito continua possível', async () => {
  const p = await ontemCancelavel(aparelho());
  await p.agir('fechamento', 'cancelar');
  p.confirma = false;
  const antes = p.enviados.length;
  await p.fechamento(777, 'Sobra de hoje');
  assert.match(p.dialogos.at(-1), /10\/11\/2026/);
  assert.match(p.dialogos.at(-1), /R\$ 777 contados.*fundo de troco de R\$ 0/);
  assert.equal(p.enviados.length, antes, 'recusar o diálogo não envia');
  p.confirma = true;
  await p.fechamento(777, 'Sobra de hoje');
  assert.deepEqual(db.caixa_fechamentos.map(f => [f.data, f.contado_dinheiro_centavos]), [[DIA, 777]]);
});

test('R36 mesmo dia: orienta e leva à justificativa, sem botão de troca', async () => {
  const p = await ontemCancelavel(aparelho());
  p.dia(ONTEM);
  await p.agir('fechamento', 'cancelar');
  assert.deepEqual([p.foco, p.ofereceIrAoDia(), p.diaNaTela()], ['caixaJustificativa', false, ONTEM]);
  assert.match(p.msg('fechamento'), /09\/11\/2026 cancelada/);
});

test('R37 período na tela (formulário escondido): oferece o dia, sem foco em campo invisível', async () => {
  const p = await ontemCancelavel(aparelho());
  p.dia(ONTEM, DIA);
  await p.agir('fechamento', 'cancelar');
  assert.deepEqual([p.ofereceIrAoDia(), p.foco === 'caixaJustificativa'], [true, false]);
  assert.match(p.msg('fechamento'), /período/);
  await p.irAoDia();
  assert.equal(p.diaNaTela(), ONTEM);
});

test('R38 quem só fecha hoje (D-099): sem botão para um dia que a tela não abre, e a mensagem não traz valores', async () => {
  const p = await ontemCancelavel(aparelho(), { token: 'h.recep.s', gestao: false });
  await p.agir('fechamento', 'cancelar');
  assert.deepEqual([p.ofereceIrAoDia(), p.foco === 'caixaJustificativa'], [false, false]);
  assert.match(p.msg('fechamento'), /09\/11\/2026 cancelada.*só fecha o dia de hoje, 10\/11\/2026.*gestão/);
  assert.doesNotMatch(p.msg('fechamento'), /R\$|esperado|diferença/);
});

test('R39 a oferta não atravessa sessão, dia escolhido, recarga nem outra aba', async () => {
  const disco = aparelho();
  const p = await ontemCancelavel(disco);
  const aba = abrir(disco);
  await aba.recuperar();
  await p.agir('fechamento', 'cancelar');
  assert.ok(p.ofereceIrAoDia());
  await aba.agir('fechamento', 'cancelar'); // já resolvida na outra aba: só refaz a lista
  assert.deepEqual([aba.ofereceIrAoDia(), aba.enviados.length, aba.foco], [false, 0, null]);
  const q = abrir(disco);
  await q.recuperar();
  assert.deepEqual([q.ofereceIrAoDia(), q.enviados.length], [false, 0]);
  p.state.session = { principal: 'user', user_id: RECEP, empresa_id: E };
  await p.irAoDia();
  assert.deepEqual([p.diaNaTela(), formulario(p), p.recargas], [DIA, [777, 88, 'Texto de hoje'], []], 'a outra sessão não tem o dia nem o formulário trocados');
});

// ---------- Limite focal das rotas de tentativa (D-144 segue: o limite global continua desligado) ----------
const FAMILIAS = {
  'consulta de ajuste': { teto: 60, rota: '/caixa/ajustes/tentativa?idempotencyKey=k' },
  'consulta de fechamento': { teto: 60, rota: '/caixa/fechamentos/tentativa?idempotencyKey=k' },
  cancelamento: { teto: 30, rota: CANCELAR, body: { data: DIA, contadoDinheiroCentavos: 0, fundoTrocoCentavos: 0, idempotencyKey: 'k' } }
};
const pedir = async ({ rota, body }, { token = 'h.admin.s', empresa, headers = {} } = {}) => {
  const r = await fetch(base + rota, { method: body ? 'POST' : 'GET', headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(empresa ? { 'x-empresa-id': empresa } : {}), 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  return { status: r.status, espera: r.headers.get('retry-after'), codigo: (await r.json()).error?.code };
};
const gastar = async (familia, opcoes) => { for (let i = 0; i < familia.teto; i++) assert.equal((await pedir(familia, opcoes)).status, 200, `pedido ${i + 1}`); };
// Conta o que chega ao banco durante `acao`.
async function acessos(acao) {
  const P = SupabaseRepository.prototype; const originais = { list: P.list, insert: P.insert, cancelarFechamentoCaixa: P.cancelarFechamentoCaixa }; let n = 0;
  for (const [nome, f] of Object.entries(originais)) P[nome] = function (...a) { n++; return f.apply(this, a); };
  try { await acao(); } finally { Object.assign(P, originais); }
  return n;
}

for (const [nome, familia] of Object.entries(FAMILIAS)) {
  test(`R40 ${nome}: o pedido ${familia.teto + 1} no minuto recebe 429 com espera, sem tocar o banco; a janela libera`, async () => {
    comGuarda();
    await gastar(familia);
    const antes = structuredClone(db.caixa_intencoes);
    const n = await acessos(async () => assert.deepEqual(await pedir(familia), { status: 429, espera: '60', codigo: 'API_RATE_LIMITED' }));
    assert.equal(n, 0);
    assert.deepEqual(db.caixa_intencoes, antes);
    agora += 59_999; assert.equal((await pedir(familia)).status, 429);
    agora += 1; assert.equal((await pedir(familia)).status, 200, 'recusas não prolongam a espera');
  });

  test(`R41 ${nome}: isolado por pessoa, empresa e família; cabeçalho, query e corpo não dão outro teto`, async () => {
    comGuarda();
    await gastar(familia, { token: 'h.duas.s', empresa: E });
    const daPessoa = (extra = {}, f = familia) => pedir(f, { token: 'h.duas.s', empresa: E, ...extra });
    assert.equal((await daPessoa()).status, 429);
    assert.equal((await pedir({ ...familia, body: familia.body && { ...familia.body, idempotencyKey: 'da-colega' } })).status, 200, 'colega da mesma empresa');
    assert.equal((await daPessoa({ empresa: EB })).status, 200, 'a mesma pessoa em outra empresa');
    for (const [outra, f] of Object.entries(FAMILIAS)) if (outra !== nome) assert.equal((await daPessoa({}, f)).status, 200, outra);
    for (const headers of [{ 'x-forwarded-for': '203.0.113.9' }, { 'x-user-id': RECEP }, { 'x-request-id': 'novo' }]) assert.equal((await daPessoa({ headers })).status, 429);
    const sep = familia.rota.includes('?') ? '&' : '?';
    assert.equal((await daPessoa({}, { ...familia, rota: `${familia.rota}${sep}empresa_id=${EB}&actor_id=${RECEP}` })).status, 429);
    assert.equal((await daPessoa({}, { ...familia, rota: familia.rota.replace('/tentativa', '/tentativa/').replace('//', '/') })).status, 429, 'barra a mais');
    assert.equal((await daPessoa({}, { ...familia, rota: familia.rota.replace('caixa', 'CAIXA') })).status, 429, 'maiúsculas');
    if (familia.body) assert.equal((await daPessoa({}, { ...familia, body: { ...familia.body, idempotencyKey: 'outra', empresaId: EB } })).status, 429);
  });

  test(`R42 ${nome}: 200 pedidos juntos passam exatamente ${familia.teto}; sem papel segue 403 e sem sessão 401, sem gastar o teto alheio`, async () => {
    comGuarda();
    const rs = await Promise.all(Array.from({ length: 200 }, () => pedir(familia)));
    assert.deepEqual([200, 429].map(s => rs.filter(r => r.status === s).length), [familia.teto, 200 - familia.teto]);
    assert.equal((await pedir(familia, { token: 'h.prof.s' })).status, 403);
    for (let i = 0; i <= familia.teto; i++) assert.equal((await pedir(familia, { token: null })).status, 401);
    assert.equal((await pedir({ ...familia, body: familia.body && { ...familia.body, idempotencyKey: 'r' } }, { token: 'h.recep.s' })).status, 200);
  });
}

test('R43 consulta limitada na tela: a tentativa e a chave ficam guardadas, recarregar não envia, e depois da janela resolve', async () => {
  const disco = aparelho();
  const p = abrir(disco, { posts: [503] });
  await p.fechamento(5000, 'Sobra conferida');
  await gastarTela(FAMILIAS['consulta de fechamento']);
  const guardada = [...disco.valores.values()];
  const q = abrir(disco);
  await q.recuperar();
  await q.agir('fechamento', 'conferir');
  assert.match(q.no('caixaPendenteFechamento').innerHTML, /Muitas requisições seguidas[\s\S]*pode já ter sido gravado/);
  assert.deepEqual([q.estado('fechamento'), q.enviados.length, db.caixa_fechamentos.length], ['pendente', 0, 0]);
  assert.deepEqual([...disco.valores.values()], guardada, 'mesma tentativa, mesma chave');
  // Fechar não tem este teto: quem está limitado na consulta ainda resolve reenviando a mesma tentativa.
  await q.agir('fechamento', 'retomar');
  assert.deepEqual([db.caixa_fechamentos.map(f => f.idempotency_key), disco.valores.size], [[p.enviados[0].idempotencyKey], 0]);
});
async function gastarTela(familia, opcoes) { for (let i = 0; i < familia.teto; i++) await pedir(familia, opcoes); }

test('R44 cancelamento limitado na tela: nada é cancelado nem solto; depois da janela, recarrega e cancela a mesma', async () => {
  comGuarda();
  const disco = aparelho();
  const { p } = await presaPorJustificativa(disco);
  await gastarTela({ teto: 30, rota: CANCELAR, body: { ...FAMILIAS.cancelamento.body, idempotencyKey: 'outra' } });
  const guardada = [...disco.valores.values()];
  await p.agir('fechamento', 'cancelar');
  assert.match(p.no('caixaPendenteFechamento').innerHTML, /Cancelamento não confirmado\. Muitas requisições seguidas/);
  assert.deepEqual([p.estado('fechamento'), ofereceCancelar(p), db.caixa_intencoes.some(i => i.chave === p.enviados[0].idempotencyKey)], ['pendente', true, false]);
  assert.deepEqual([...disco.valores.values()], guardada);
  agora += 60_000;
  const q = abrir(disco);
  await q.recuperar();
  await q.agir('fechamento', 'cancelar');
  assert.deepEqual([q.enviados[0].idempotencyKey, q.estado('fechamento'), disco.valores.size], [p.enviados[0].idempotencyKey, null, 0]);
  assert.equal(db.caixa_intencoes.find(i => i.chave === p.enviados[0].idempotencyKey).estado, 'CANCELADA');
});

test('R45 ajuste limitado na consulta: nada é guardado nem lançado, e o que a pessoa digitou fica', async () => {
  const disco = aparelho();
  const p = abrir(disco);
  await gastarTela(FAMILIAS['consulta de ajuste']);
  await p.ajuste(5000, 'Depósito');
  assert.match(p.msg('ajuste'), /Não lançado: Muitas requisições seguidas/);
  assert.deepEqual([p.enviados.length, disco.valores.size, db.caixa_ajustes.length, p.no('caixaAjusteMotivo').value], [0, 0, 0, 'Depósito']);
  agora += 60_000;
  await p.ajuste(5000, 'Depósito');
  assert.equal(db.caixa_ajustes.length, 1);
});

test('R46 ritmo intenso e legítimo num minuto cabe no teto: 3 dias pendentes, 2 abas, recargas, reenvios e cancelamentos', async t => {
  comGuarda();
  const disco = aparelho();
  const respostas = []; const original = globalThis.fetch;
  globalThis.fetch = async (url, o) => { const r = await original(url, o); if (/tentativa/.test(url)) respostas.push([new URL(url).pathname, r.status]); return r; };
  try {
    for (const dia of ['2026-11-08', '2026-11-09', DIA]) { const p = abrir(disco, { posts: [503] }); p.dia(dia); await p.fechamento(5000); }
    for (let i = 0; i < 2; i++) await abrir(disco).recuperar();
    const p = abrir(disco);
    await p.recuperar();
    for (let i = 0; i < 3; i++) await p.agir('fechamento', 'retomar', i);
    for (let i = 0; i < 3; i++) await p.agir('fechamento', 'cancelar', 0);
    assert.deepEqual([p.estado('fechamento'), disco.valores.size], [null, 0]);
  } finally { globalThis.fetch = original; }
  assert.ok(respostas.every(([, s]) => s === 200));
  const consultas = respostas.filter(([r]) => /fechamentos\/tentativa$/.test(r)).length;
  t.diagnostic(`ritmo intenso: ${consultas} consultas e ${respostas.length - consultas} cancelamentos no minuto (tetos 60 e 30)`);
  assert.ok(consultas * 2 <= 60, 'folga de pelo menos o dobro');
});

test('R47 limite declarado: vale por processo. Reinício ou segunda instância abre um teto novo; não é cota global', () => {
  const { criarLimiteDeRota } = require('../src/middleware/limiteUso');
  const auth = { principal_type: 'user', empresa_id: E, user_id: ADMIN };
  const passam = limite => Array.from({ length: 50 }, () => { let erro; limite({ auth }, { setHeader() {} }, e => { erro = e; }); return !erro; }).filter(Boolean).length;
  const instancias = [0, 1].map(() => criarLimiteDeRota({ max: 30, janelaSeg: 60, clock: () => 1000 }));
  assert.deepEqual(instancias.map(passam), [30, 30]);
  assert.throws(() => criarLimiteDeRota({ max: 0, janelaSeg: 60 }), /teto/, 'não nasce desligado');
});
