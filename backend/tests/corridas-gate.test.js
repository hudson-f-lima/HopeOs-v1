// Corridas Gate: requisições HTTP simultâneas têm um único efeito persistido.
// C01 agendamento interno no mesmo horário; C02 convite para o mesmo e-mail novo; C03 controle negativo do C01.
// Uma barreira segura todas as requisições na porta da gravação e só abre quando a última chega: todas já
// passaram pelas conferências prévias da rota, então a sobreposição não depende da ordem do I/O.
// Limite: o banco é o dublê em memória. A trava real (agendamento_criar, 042) é provada nos gates SQL.
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const Module = require('node:module');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const clock = require('../src/config/clock');
const { createAppError } = require('../src/errors');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { setAuthProvider } = require('../src/auth/provider');
const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');
const { app } = require('../src/app');

const N = 6;
const [E, UNIDADE, ADMIN, SERVICO, PROF, CLIENTE] = Array.from({ length: 6 }, randomUUID);
const DATA = '2026-11-11'; // quarta; "agora" fixo na véspera
const dia = { ativo: true, inicio: '09:00', fim: '18:00' };
const semana = { dom: dia, seg: dia, ter: dia, qua: dia, qui: dia, sex: dia, sab: dia };
const semente = () => ({
  empresas: [{ id: E, nome: 'Salão Teste', horario_por_dia: semana, slot_padrao: 30, buffer_min: 0 }],
  servicos: [{ id: SERVICO, empresa_id: E, nome: 'Corte', valor_centavos: 5000, duracao_min: 30, ativo: true }],
  profissionais: [{ id: PROF, empresa_id: E, nome: 'Profissional Teste', ativo: true, horario: semana, overrides: {} }],
  profissional_servicos: [{ empresa_id: E, profissional_id: PROF, servico_id: SERVICO }],
  clientes: [{ id: CLIENTE, empresa_id: E, nome: 'Cliente Teste', ativo: true }],
  agendamentos: [], agendamento_eventos: []
});

let server, base, identidade, convidar;
before(async () => {
  clock.definirRelogio(() => new Date('2026-11-10T12:00:00Z'));
  identidade = createMemoryIdentityStore({
    app_users: [{ id: ADMIN, email: 'admin@example.test', nome: 'Admin', ativo: true }],
    unidades: [{ id: UNIDADE, empresa_id: E, nome: 'Unidade Teste', ativo: true }],
    empresa_memberships: [{ id: randomUUID(), empresa_id: E, user_id: ADMIN, role: 'admin', status: 'ativo' }]
  });
  setIdentityStore(identidade);
  setAuthProvider({ getUser: async () => ({ id: ADMIN }), inviteUser: (...args) => convidar(...args) });
  server = http.createServer(app).listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  setIdentityStore(); setAuthProvider(); clock.definirRelogio();
  server.close(); await once(server, 'close');
});

async function post(rota, body) {
  const r = await fetch(base + rota, {
    method: 'POST', headers: { authorization: 'Bearer h.admin.s', 'content-type': 'application/json' }, body: JSON.stringify(body)
  });
  return { status: r.status, body: await r.json() };
}
const contar = (rs, status) => rs.filter(r => r.status === status).length;

// Abre quando a N-ésima chamada chega. O prazo só evita travar o teste se alguma nunca chegar;
// nesse caso `chegaram` fica menor que N e a asserção de sobreposição falha.
function barreira() {
  const b = { chegaram: 0 };
  let abrir;
  const aberta = new Promise(resolve => { abrir = resolve; });
  const prazo = setTimeout(abrir, 5000);
  b.passar = () => { if (++b.chegaram === N) { clearTimeout(prazo); abrir(); } return aberta; };
  b.fim = () => { clearTimeout(prazo); abrir(); };
  return b;
}

// Detector do C01, reutilizado no controle negativo: dispara a corrida e devolve o que ficou gravado.
async function corridaDeAgendamento(db) {
  const P = SupabaseRepository.prototype;
  const original = P.criarAgendamento;
  const porta = barreira();
  P.criarAgendamento = async function (args) { await porta.passar(); return original.call(this, args); };
  try {
    const respostas = await Promise.all(Array.from({ length: N }, () => post('/api/agenda', {
      clienteId: CLIENTE, servicoId: SERVICO, profissionalId: PROF, data: DATA, horario: '10:00', aceitarAvisos: true
    })));
    const ativos = db.agendamentos.filter(a => a.empresa_id === E && a.profissional_id === PROF && a.data === DATA
      && String(a.horario).startsWith('10:00') && !['cancelado', 'no_show', 'reagendado'].includes(a.status));
    return { respostas, ativos, chegaram: porta.chegaram };
  } finally { P.criarAgendamento = original; porta.fim(); }
}

test('C01 agendamentos simultâneos no mesmo horário: 1 gravado, os demais recebem 409', async () => {
  const db = installMemoryBackend(semente());
  const { respostas, ativos, chegaram } = await corridaDeAgendamento(db);
  const detalhe = JSON.stringify(respostas);
  assert.equal(chegaram, N, `todas deveriam disputar a gravação: ${detalhe}`);
  assert.equal(ativos.length, 1, 'um único agendamento ativo persistido');
  assert.equal(db.agendamentos.length, 1, 'nem linha cancelada sobra das perdedoras');
  assert.equal(contar(respostas, 201), 1, detalhe);
  assert.equal(contar(respostas, 409), N - 1, detalhe);
  assert.equal(respostas.find(r => r.status === 201).body.data.id, ativos[0].id, 'a resposta de sucesso é a linha gravada');
  for (const r of respostas.filter(x => x.status === 409)) assert.equal(r.body.error.code, 'SCHEDULE_CONFLICT');
});

// O provedor pode responder à segunda criação de dois modos; nenhum pode duplicar pessoa ou vínculo.
for (const [modo, codigo] of [['recusa e-mail repetido', 'USER_ALREADY_EXISTS'], ['devolve a conta já criada', 'MEMBERSHIP_EXISTS']]) {
  test(`C02 convites simultâneos para o mesmo e-mail novo (provedor ${modo}): uma pessoa, um vínculo, sem 5xx`, async () => {
    installMemoryBackend(semente());
    const email = `nova-${randomUUID()}@example.test`;
    const porta = barreira();
    convidar = async destino => {
      await porta.passar(); // todas já consultaram e não acharam a pessoa
      const existente = identidade.db.app_users.find(u => u.email === destino);
      if (existente && codigo === 'USER_ALREADY_EXISTS') throw createAppError(codigo, 'Já existe conta com este e-mail.', 409);
      if (existente) return { id: existente.id, email: destino };
      const pessoa = { id: randomUUID(), email: destino, nome: 'Pessoa Teste', ativo: true };
      identidade.db.app_users.push(pessoa); // espelho do gatilho da 007
      return { id: pessoa.id, email: destino };
    };
    let respostas;
    try {
      // Caixa alternada: a mesma pessoa não vira duas por causa de maiúsculas.
      respostas = await Promise.all(Array.from({ length: N }, (_, i) => post('/api/admin/invites', {
        email: i % 2 ? email.toUpperCase() : email, role: 'recepcao', unitIds: [UNIDADE]
      })));
    } finally { porta.fim(); }
    const detalhe = JSON.stringify(respostas);
    assert.equal(porta.chegaram, N, `todas deveriam disputar o convite: ${detalhe}`);
    const pessoas = identidade.db.app_users.filter(u => u.email.toLowerCase() === email);
    assert.equal(pessoas.length, 1, 'uma só pessoa');
    const vinculos = identidade.db.empresa_memberships.filter(m => m.empresa_id === E && m.user_id !== ADMIN && m.user_id === pessoas[0].id);
    assert.equal(vinculos.length, 1, 'um só vínculo na empresa');
    assert.deepEqual(identidade.db.membership_units.filter(x => x.membership_id === vinculos[0].id).map(x => x.unit_id), [UNIDADE]);
    assert.equal(respostas.filter(r => r.status >= 500).length, 0, detalhe);
    assert.equal(contar(respostas, 201), 1, detalhe);
    assert.equal(contar(respostas, 409), N - 1, detalhe);
    for (const r of respostas.filter(x => x.status === 409)) assert.equal(r.body.error.code, codigo);
  });
}

// Cópia do backend em memória com trecho trocado; o arquivo-fonte não é alterado.
function backendMutante(de, para) {
  const arquivo = require.resolve('../src/dev/memoryBackend.js');
  const fonte = fs.readFileSync(arquivo, 'utf8');
  assert.equal(fonte.split(de).length, 2, `o trecho do mutante deve existir uma única vez: ${de}`);
  const m = new Module(arquivo, module);
  m.filename = arquivo;
  m.paths = Module._nodeModulePaths(path.dirname(arquivo));
  m._compile(fonte.replace(de, () => para), arquivo);
  return m.exports;
}
const GRAVACAO = "return this.insert('agendamentos', { ...agendamento, created_by: createdBy });";
for (const [nome, de, para] of [
  ['sem a conferência de conflito', 'if (!permitirConflito) {', 'if (false) {'],
  ['com conferência e gravação separadas (não atômicas)', GRAVACAO, `await new Promise(setImmediate); ${GRAVACAO}`]
]) {
  test(`C03 controle negativo ${nome}: o detector do C01 acusa mais de 1 linha`, async () => {
    const P = SupabaseRepository.prototype;
    const originais = Object.getOwnPropertyDescriptors(P);
    try {
      const db = backendMutante(de, para).installMemoryBackend(semente());
      const { ativos, chegaram } = await corridaDeAgendamento(db);
      assert.equal(chegaram, N);
      assert.ok(ativos.length > 1, `o mutante deveria gravar em dobro; gravou ${ativos.length}`);
    } finally { Object.defineProperties(P, originais); }
  });
}
