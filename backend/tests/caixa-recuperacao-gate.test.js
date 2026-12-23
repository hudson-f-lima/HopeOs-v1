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
after(() => { setIdentityStore(); setAuthProvider(); clock.definirRelogio(); presas.forEach(soltar => soltar()); server.close(); server.closeAllConnections(); });
const presas = []; // gravações seguradas: soltas no fim mesmo se um teste falhar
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
// { segura } = o envio fica parado no servidor, já dentro da gravação, e a pessoa vê queda de rede;
// { gravaE: status } = grava e a resposta vira esse status; número = recusa sem chegar à rota; função = altera a resposta. Vazio = rede normal.
function abrir(disco, { token = 'h.admin.s', posts = [], gets = [], apiReal = null } = {}) {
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
    if (falha?.segura) {
      falha.fim = chamar(token, path, { method, body });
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
    sessionPode: () => true, readCents: n => n.cents, resetMasked: n => { n.cents = null; }, centsToBRL: c => 'R$ ' + c,
    escapeHtml: String, confirmAction: async () => pagina.confirma, genIdempotencyKey: () => randomUUID(),
    criarRegistroDoCaixa: () => criarRegistroDoCaixa({ transacao: disco.transacao })
  });
  vm.runInContext(TELA, contexto);
  contexto.__dia = DIA;
  vm.runInContext('atualizarCaixa = async () => {}; seletor = { getSelection: () => ({ start: __dia, end: __dia }) };', contexto);
  const rodar = codigo => vm.runInContext(codigo, contexto);
  pagina.dia = d => { contexto.__dia = d; };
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
