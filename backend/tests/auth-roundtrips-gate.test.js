// Caracterização do caminho de autenticação (requireAuth): quantas leituras em série
// (idas e voltas ao provedor/banco) uma requisição paga antes de a rota começar, e quais
// garantias de revogação esse caminho preserva. Sem rede e sem relógio real.
//
// Método: cada leitura do provedor/banco só termina quando o teste libera a "rodada".
// Leituras liberadas na mesma rodada são paralelas; o número de rodadas até requireAuth
// responder é a profundidade em série (a latência é rodadas x tempo de uma ida e volta).
//
// Uso: este gate fixa o comportamento ATUAL (profundidade 4 para admin/gestor e 5 para os
// demais papéis). Uma otimização que paraleliza leituras independentes deve baixar
// PROFUNDIDADE_ATUAL neste arquivo no mesmo PR, sem alterar nenhuma asserção semântica.
const assert = require('node:assert/strict');
const { after, test } = require('node:test');
const { requireAuth } = require('../src/middleware/auth');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');

const PROFUNDIDADE_ATUAL = { admin: 4, gestor: 4, recepcao: 5, profissional: 5 };

const EMP = '10000000-0000-4000-8000-000000000001';
const EMP2 = '10000000-0000-4000-8000-000000000002';
const UN_A = '20000000-0000-4000-8000-0000000000a1';
const UN_B = '20000000-0000-4000-8000-0000000000a2';
const UN_INATIVA = '20000000-0000-4000-8000-0000000000a3';
const U = {
  admin: '30000000-0000-4000-8000-000000000001',
  gestor: '30000000-0000-4000-8000-000000000002',
  recepcao: '30000000-0000-4000-8000-000000000003',
  profissional: '30000000-0000-4000-8000-000000000004',
  inativo: '30000000-0000-4000-8000-000000000005',
  semVinculo: '30000000-0000-4000-8000-000000000006',
  multi: '30000000-0000-4000-8000-000000000007',
  semUnidade: '30000000-0000-4000-8000-000000000008'
};
const TOKEN = Object.fromEntries(Object.keys(U).map(k => [k, `h.${k}.s`]));
const USUARIO_DO_TOKEN = Object.fromEntries(Object.entries(U).map(([k, id]) => [TOKEN[k], id]));

function semente() {
  return {
    app_users: Object.entries(U).map(([k, id]) => ({ id, email: `${k}@example.test`, nome: k, ativo: k !== 'inativo' })),
    unidades: [
      { id: UN_A, empresa_id: EMP, nome: 'A', ativo: true },
      { id: UN_B, empresa_id: EMP, nome: 'B', ativo: true },
      { id: UN_INATIVA, empresa_id: EMP, nome: 'C', ativo: false }
    ],
    empresa_memberships: [
      { id: 'm-admin', empresa_id: EMP, user_id: U.admin, role: 'admin', status: 'ativo' },
      { id: 'm-gestor', empresa_id: EMP, user_id: U.gestor, role: 'gestor', status: 'ativo' },
      { id: 'm-recepcao', empresa_id: EMP, user_id: U.recepcao, role: 'recepcao', status: 'ativo' },
      { id: 'm-prof', empresa_id: EMP, user_id: U.profissional, role: 'profissional', status: 'ativo',
        profissional_id: '40000000-0000-4000-8000-000000000001', permissoes_extras: [] },
      { id: 'm-inativo', empresa_id: EMP, user_id: U.inativo, role: 'recepcao', status: 'ativo' },
      { id: 'm-multi-1', empresa_id: EMP, user_id: U.multi, role: 'gestor', status: 'ativo' },
      { id: 'm-multi-2', empresa_id: EMP2, user_id: U.multi, role: 'gestor', status: 'ativo' },
      { id: 'm-sem-unidade', empresa_id: EMP, user_id: U.semUnidade, role: 'recepcao', status: 'ativo' }
    ],
    membership_units: [
      { membership_id: 'm-recepcao', unit_id: UN_A },
      { membership_id: 'm-prof', unit_id: UN_A },
      { membership_id: 'm-prof', unit_id: UN_INATIVA },
      { membership_id: 'm-inativo', unit_id: UN_A },
      { membership_id: 'm-sem-unidade', unit_id: UN_INATIVA }
    ]
  };
}

function criarRodadas() {
  let fila = [];
  const chamadas = [];
  const atrasar = (nome, produzir) => {
    chamadas.push(nome);
    return new Promise((ok, falha) => fila.push(() => { try { ok(produzir()); } catch (e) { falha(e); } }));
  };
  const liberar = () => { const lote = fila; fila = []; lote.forEach(f => f()); return lote.length; };
  // `iniciar` roda aqui dentro para que as leituras síncronas do início (getUser) entrem na contagem.
  async function executar(iniciar) {
    let terminou = false;
    let resultado;
    let rodadas = 0;
    const antes = chamadas.length;
    iniciar().then(v => { terminou = true; resultado = v; });
    for (let i = 0; i < 200 && !terminou; i++) {
      await new Promise(r => setImmediate(r));
      if (!terminou && liberar()) rodadas++;
    }
    if (!terminou) throw new Error('requireAuth não terminou: leitura pendente sem liberação');
    return { rodadas, chamadas: chamadas.slice(antes), ...resultado };
  }
  return { atrasar, executar };
}

const LEITURAS = ['getAppUser', 'listMembershipsByUser', 'listUnidades', 'listMembershipUnits'];

// Cenário: loja de identidade em memória, opcionalmente decorada, com cada leitura passando
// pelo controlador de rodadas. `base.db` fica acessível para mudar o estado entre requisições.
function cenario(decorar = s => s) {
  const base = createMemoryIdentityStore(semente());
  const r = criarRodadas();
  const decorada = decorar(base);
  const loja = { ...decorada };
  for (const nome of LEITURAS) loja[nome] = (...args) => r.atrasar(nome, () => decorada[nome](...args));
  setIdentityStore(loja);
  setAuthProvider({
    getUser: token => r.atrasar('getUser', () => ({ id: USUARIO_DO_TOKEN[token] }))
  });
  return { base, r };
}

function autenticar(r, papel, cabecalhos = {}) {
  const req = { method: 'GET', headers: { authorization: `Bearer ${TOKEN[papel]}`, ...cabecalhos } };
  return r.executar(() => new Promise(resolve => {
    requireAuth(req, {}, err => resolve({ err: err || null, auth: req.auth }));
  }));
}

after(() => { setIdentityStore(null); setAuthProvider(null); });

// ── Profundidade em série ───────────────────────────────────────────────────────────────
for (const papel of ['admin', 'gestor', 'recepcao', 'profissional']) {
  test(`profundidade em série (${papel}) e leituras exatamente uma vez`, async () => {
    const { r } = cenario();
    const saida = await autenticar(r, papel);
    assert.equal(saida.err, null);
    assert.equal(saida.rodadas, PROFUNDIDADE_ATUAL[papel], `rodadas de ${papel}`);
    const esperadas = ['getUser', 'getAppUser', 'listMembershipsByUser', 'listUnidades'];
    if (papel !== 'admin' && papel !== 'gestor') esperadas.push('listMembershipUnits');
    assert.deepEqual([...saida.chamadas].sort(), [...esperadas].sort(), 'nenhuma leitura extra, repetida ou faltando');
  });
}

// ── Garantias semânticas que qualquer otimização precisa preservar ──────────────────────
test('admin e gestor veem todas as unidades ativas; as demais só as vinculadas e ativas', async () => {
  const { r } = cenario();
  assert.deepEqual([...(await autenticar(r, 'admin')).auth.unit_ids].sort(), [UN_A, UN_B]);
  assert.deepEqual([...(await autenticar(r, 'gestor')).auth.unit_ids].sort(), [UN_A, UN_B]);
  assert.deepEqual((await autenticar(r, 'recepcao')).auth.unit_ids, [UN_A]);
  assert.deepEqual((await autenticar(r, 'profissional')).auth.unit_ids, [UN_A]);
});

test('profissional sem unidade ativa vinculada: NO_UNIT_ACCESS', async () => {
  const { r } = cenario();
  const saida = await autenticar(r, 'semUnidade');
  assert.equal(saida.err.code, 'NO_UNIT_ACCESS');
  assert.equal(saida.err.statusCode, 403);
});

test('usuário desativado na aplicação: USER_INACTIVE', async () => {
  const { r } = cenario();
  const saida = await autenticar(r, 'inativo');
  assert.equal(saida.err.code, 'USER_INACTIVE');
  assert.equal(saida.err.statusCode, 403);
});

test('precedência de erro: usuário inativo vence uma falha de leitura de memberships', async () => {
  const { r } = cenario(base => ({
    ...base,
    async listMembershipsByUser() { throw new Error('falha de infraestrutura simulada'); }
  }));
  const saida = await autenticar(r, 'inativo');
  assert.equal(saida.err.code, 'USER_INACTIVE');
});

test('sem membership ativa: NO_ACTIVE_MEMBERSHIP', async () => {
  const { r } = cenario();
  const saida = await autenticar(r, 'semVinculo');
  assert.equal(saida.err.code, 'NO_ACTIVE_MEMBERSHIP');
});

test('seletores: empresa e unidade fora dos vínculos são recusadas; duas empresas exigem seletor', async () => {
  const { r } = cenario();
  assert.equal((await autenticar(r, 'admin', { 'x-empresa-id': EMP2 })).err.code, 'EMPRESA_NOT_AUTHORIZED');
  assert.equal((await autenticar(r, 'recepcao', { 'x-unidade-id': UN_B })).err.code, 'UNIT_NOT_AUTHORIZED');
  const semSeletor = await autenticar(r, 'multi');
  assert.equal(semSeletor.err.code, 'EMPRESA_SELECTION_REQUIRED');
  assert.equal((await autenticar(r, 'multi', { 'x-empresa-id': EMP2 })).auth.empresa_id, EMP2);
});

test('permissões individuais são relidas a cada requisição (D-032)', async () => {
  const { base, r } = cenario();
  assert.deepEqual((await autenticar(r, 'profissional')).auth.permissoes_extras, []);
  base.db.empresa_memberships.find(m => m.id === 'm-prof').permissoes_extras = ['caixa:ver'];
  assert.deepEqual((await autenticar(r, 'profissional')).auth.permissoes_extras, ['caixa:ver']);
});

// ── Revogação imediata (sem cache): contrato do identityStore e de D-032 ────────────────
async function verificarRevogacaoImediata(decorar) {
  const { base, r } = cenario(decorar);
  const antes = await autenticar(r, 'profissional');
  assert.equal(antes.err, null, 'a primeira requisição deve passar');
  base.db.empresa_memberships.find(m => m.id === 'm-prof').status = 'suspenso';
  const depois = await autenticar(r, 'profissional');
  assert.equal(depois.err?.code, 'NO_ACTIVE_MEMBERSHIP', 'membership suspensa deve valer na próxima requisição');
  const { base: base2, r: r2 } = cenario(decorar);
  assert.equal((await autenticar(r2, 'recepcao')).err, null);
  base2.db.app_users.find(u => u.id === U.recepcao).ativo = false;
  assert.equal((await autenticar(r2, 'recepcao')).err?.code, 'USER_INACTIVE', 'usuário desativado deve valer na próxima requisição');
}

test('revogação de membership e desativação de usuário valem na próxima requisição', async () => {
  await verificarRevogacaoImediata(s => s);
});

// Controle negativo dirigido: um cache de identidade (a opção E rejeitada) atrasa a
// revogação, e a mesma verificação precisa reprová-lo. Se isto passar a "não reprovar",
// o gate acima deixou de detectar cache indevido.
test('controle negativo: um cache de identidade é reprovado pela verificação de revogação', async () => {
  const comCache = base => {
    const memo = new Map();
    const lembrar = nome => async (...args) => {
      const chave = `${nome}:${JSON.stringify(args)}`;
      // Cópia, como um cache real de resposta de rede: guardar referências ao banco em memória
      // deixaria a mutação atravessar o cache e esconderia a defasagem.
      if (!memo.has(chave)) memo.set(chave, structuredClone(await base[nome](...args)));
      return structuredClone(memo.get(chave));
    };
    return { ...base, getAppUser: lembrar('getAppUser'), listMembershipsByUser: lembrar('listMembershipsByUser') };
  };
  await assert.rejects(() => verificarRevogacaoImediata(comCache), assert.AssertionError);
});
