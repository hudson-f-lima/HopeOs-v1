// Consultas Brasil Gate: CEP (BrasilAPI → ViaCep), CNPJ e feriados nacionais. Motor puro com valores
// escritos à mão + HTTP real com identidade em memória e fornecedor FALSO (sem rede): reserva do CEP,
// cache, kill switch, RBAC, relógio injetado no fuso de São Paulo e o que sai do servidor (só o valor
// consultado, sem credencial, tenant ou dado de sócio).
process.env.API_ACCESS_TOKEN = process.env.API_ACCESS_TOKEN || 'legacy-consultas-token';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';

const assert = require('assert');
const http = require('http');
const { env } = require('../src/config/env');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const motor = require('../src/engines/consultasBrasil');
const { createConsultasBrasil, setConsultasBrasil } = require('../src/services/consultasBrasil');
const { createAppError } = require('../src/errors');
const { app } = require('../src/app');

const tests = [];
const test = (n, f) => tests.push({ n, f });

// ---------- Motor puro ----------
test('C01 normaliza CEP, CNPJ e ano (ano anterior até +2 a partir de hoje)', () => {
  assert.strictEqual(motor.normalizarCep('01001-000'), '01001000');
  assert.strictEqual(motor.normalizarCep(' 70040912 '), '70040912');
  for (const ruim of ['0100100', '01001-0000', '00000-000', 'abcde-fgh', '01.001-000', null, {}]) assert.strictEqual(motor.normalizarCep(ruim), null, String(ruim));
  // 11.222.333/0001-81: DV1 = 8 e DV2 = 1 pelo módulo 11 (pesos 5..2,9..2 e 6..2,9..2).
  assert.strictEqual(motor.normalizarCnpj('11.222.333/0001-81'), '11222333000181');
  assert.strictEqual(motor.normalizarCnpj('00000000000191'), '00000000000191');
  for (const ruim of ['11.222.333/0001-82', '1122233300018', '11111111111111', 'x1222333000181', '']) assert.strictEqual(motor.normalizarCnpj(ruim), null, ruim);
  assert.deepStrictEqual(['2025', '2026', '2027', '2028'].map(a => motor.validarAno(a, '2026-12-20')), [2025, 2026, 2027, 2028]);
  assert.deepStrictEqual(['2024', '2029', '26', '2026.5', '', undefined].map(a => motor.validarAno(a, '2026-12-20')), [null, null, null, null, null, null]);
});

test('C02 CEP: BrasilAPI e ViaCep viram o mesmo formato; ViaCep { erro } e resposta sem cidade/UF → null', () => {
  const esperado = { cep: '01001000', logradouro: 'Praça da Sé', bairro: 'Sé', cidade: 'São Paulo', uf: 'SP' };
  assert.deepStrictEqual(motor.cepDeBrasilApi({ cep: '01001000', state: 'SP', city: 'São Paulo', neighborhood: 'Sé', street: 'Praça da Sé', location: { x: 1 } }, '01001000'), esperado);
  assert.deepStrictEqual(motor.cepDeViaCep({ cep: '01001-000', logradouro: 'Praça da Sé', complemento: 'lado ímpar', bairro: 'Sé', localidade: 'São Paulo', uf: 'sp', ddd: '11' }, '01001000'), esperado);
  assert.strictEqual(motor.cepDeViaCep({ erro: 'true' }, '01001000'), null);
  assert.strictEqual(motor.cepDeViaCep({ erro: true }, '01001000'), null);
  assert.strictEqual(motor.cepDeBrasilApi({ state: 'XX1', city: 'A' }, '01001000'), null);
  // CEP de cidade pequena: sem rua nem bairro, mas com cidade/UF, ainda serve.
  assert.deepStrictEqual(motor.cepDeBrasilApi({ state: 'MG', city: 'Serra da Saudade' }, '35617000'), { cep: '35617000', logradouro: null, bairro: null, cidade: 'Serra da Saudade', uf: 'MG' });
});

const CNPJ_RESPOSTA = {
  cnpj: '11222333000181', razao_social: 'SALAO EXEMPLO LTDA', nome_fantasia: 'SALAO EXEMPLO', descricao_situacao_cadastral: 'ATIVA',
  descricao_tipo_de_logradouro: 'RUA', logradouro: 'DAS FLORES', numero: '100', complemento: 'SALA 2', bairro: 'CENTRO', municipio: 'CAMPINAS', uf: 'SP', cep: 13010100,
  email: 'contato@exemplo.invalid', ddd_telefone_1: '1900000000', qsa: [{ nome_socio: 'PESSOA FICTICIA', cnpj_cpf_do_socio: '***000000**' }], capital_social: 1000
};
test('C03 CNPJ: só razão social, fantasia, situação e endereço; sem sócios, e-mail, telefone ou capital', () => {
  const r = motor.cnpjDeBrasilApi(CNPJ_RESPOSTA, '11222333000181');
  assert.deepStrictEqual(r, {
    cnpj: '11222333000181', razaoSocial: 'SALAO EXEMPLO LTDA', nomeFantasia: 'SALAO EXEMPLO', situacao: 'ATIVA',
    endereco: { cep: '13010100', logradouro: 'RUA DAS FLORES, 100', bairro: 'CENTRO', cidade: 'CAMPINAS', uf: 'SP' }
  });
  const txt = JSON.stringify(r);
  for (const proibido of ['PESSOA FICTICIA', 'contato@', '1900000000', 'SALA 2', 'capital']) assert.ok(!txt.includes(proibido), proibido);
  // Tipo já no nome não duplica; CEP numérico curto ganha zeros à esquerda; sem razão social → null.
  assert.strictEqual(motor.cnpjDeBrasilApi({ ...CNPJ_RESPOSTA, logradouro: 'RUA DAS FLORES', numero: null }, 'x').endereco.logradouro, 'RUA DAS FLORES');
  assert.strictEqual(motor.cnpjDeBrasilApi({ ...CNPJ_RESPOSTA, cep: 1001000 }, 'x').endereco.cep, '01001000');
  assert.strictEqual(motor.cnpjDeBrasilApi({ ...CNPJ_RESPOSTA, razao_social: '  ' }, 'x'), null);
});

test('C04 feriados: só o ano pedido, data real, sem repetição, em ordem', () => {
  const r = motor.feriadosDeBrasilApi([
    { date: '2026-12-25', name: 'Natal', type: 'national' },
    { date: '2026-01-01', name: 'Confraternização mundial', type: 'national' },
    { date: '2026-12-25', name: 'Natal', type: 'national' },
    { date: '2027-01-01', name: 'Confraternização mundial', type: 'national' },
    { date: '2026-02-30', name: 'Data impossível' },
    { date: '2026-11-20', name: '' },
    null
  ], 2026);
  assert.deepStrictEqual(r, [{ data: '2026-01-01', nome: 'Confraternização mundial', tipo: 'nacional' }, { data: '2026-12-25', nome: 'Natal', tipo: 'nacional' }]);
  assert.strictEqual(motor.feriadosDeBrasilApi({ type: 'error' }, 2026), null);
});

// ---------- HTTP ----------
const E = env.DEFAULT_EMPRESA_ID;
const EB = 'e0000000-0000-4000-8000-0000000000dd';
const UNIT = 'f0000000-0000-4000-8000-0000000000d1';
const P1 = 'a0000000-0000-4000-8000-0000000000d1';
const U = { admin: 'c0000000-0000-4000-8000-0000000000d1', gestor: 'c0000000-0000-4000-8000-0000000000d2', recep: 'c0000000-0000-4000-8000-0000000000d3', prof: 'c0000000-0000-4000-8000-0000000000d4', semVinculo: 'c0000000-0000-4000-8000-0000000000d5', adminB: 'c0000000-0000-4000-8000-0000000000d6' };
setIdentityStore(createMemoryIdentityStore({
  app_users: Object.values(U).map(id => ({ id, email: `${id}@t`, nome: id, ativo: true })),
  unidades: [{ id: UNIT, empresa_id: E, nome: 'U', ativo: true }],
  empresa_memberships: [
    { id: 'm1', empresa_id: E, user_id: U.admin, role: 'admin', status: 'ativo' },
    { id: 'm2', empresa_id: E, user_id: U.gestor, role: 'gestor', status: 'ativo' },
    { id: 'm3', empresa_id: E, user_id: U.recep, role: 'recepcao', status: 'ativo' },
    { id: 'm4', empresa_id: E, user_id: U.prof, role: 'profissional', status: 'ativo', profissional_id: P1 },
    { id: 'm5', empresa_id: E, user_id: U.semVinculo, role: 'profissional', status: 'ativo', profissional_id: null },
    { id: 'm6', empresa_id: EB, user_id: U.adminB, role: 'admin', status: 'ativo' }
  ],
  membership_units: ['m2', 'm3', 'm4', 'm5'].map(membership_id => ({ membership_id, unit_id: UNIT }))
}));
const tokens = { 'h.admin.s': U.admin, 'h.gestor.s': U.gestor, 'h.recep.s': U.recep, 'h.prof.s': U.prof, 'h.semvinculo.s': U.semVinculo, 'h.adminb.s': U.adminB };
setAuthProvider({ async getUser(t) { if (!tokens[t]) throw createAppError('UNAUTHENTICATED', 'x', 401); return { id: tokens[t] }; } });
installMemoryBackend({ empresas: [{ id: E, nome: 'A' }, { id: EB, nome: 'B' }], profissionais: [{ id: P1, empresa_id: E, nome: 'Ana', ativo: true }] });

// Fornecedor falso: cada URL → resposta ou função. Registra o que saiu do servidor.
let rotas = {};
let chamadas = [];
const resposta = (status, json) => ({ ok: status >= 200 && status < 300, status, json: async () => json });
async function fetchFalso(url, opcoes) {
  chamadas.push({ url, opcoes });
  const r = rotas[url];
  if (!r) throw new Error('sem rota no fornecedor falso');
  return typeof r === 'function' ? r() : r;
}
let agora = new Date('2026-12-20T15:00:00Z');
let ligado = true;
function novoServico() {
  rotas = {}; chamadas = [];
  setConsultasBrasil(createConsultasBrasil({ fetchImpl: fetchFalso, now: () => agora, enabled: () => ligado, timeZone: () => 'America/Sao_Paulo' }));
}

const BA_CEP = c => `https://brasilapi.com.br/api/cep/v2/${c}`;
const VIA_CEP = c => `https://viacep.com.br/ws/${c}/json/`;
const BA_CNPJ = c => `https://brasilapi.com.br/api/cnpj/v1/${c}`;
const BA_FER = a => `https://brasilapi.com.br/api/feriados/v1/${a}`;

let base;
function request(path, token = 'h.admin.s') {
  return new Promise((resolve, reject) => {
    http.get(base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} }, res => {
      let raw = ''; res.on('data', c => { raw += c; });
      res.on('end', () => { let data = null; try { data = JSON.parse(raw); } catch (_) {} resolve({ status: res.statusCode, data, raw }); });
    }).on('error', reject);
  });
}
const code = r => r.data && r.data.error && r.data.error.code;

test('C05 CEP pela BrasilAPI; segunda consulta vem do cache (uma chamada só ao fornecedor)', async () => {
  novoServico();
  rotas[BA_CEP('01001000')] = resposta(200, { cep: '01001000', state: 'SP', city: 'São Paulo', neighborhood: 'Sé', street: 'Praça da Sé' });
  const r = await request('/api/consultas/cep?cep=01001-000');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.data.data, { cep: '01001000', logradouro: 'Praça da Sé', bairro: 'Sé', cidade: 'São Paulo', uf: 'SP', fonte: 'brasilapi' });
  const r2 = await request('/api/consultas/cep?cep=01001000', 'h.gestor.s');
  assert.strictEqual(r2.status, 200);
  assert.strictEqual(chamadas.length, 1, 'cache evita a segunda ida');
});

test('C06 reserva do CEP: BrasilAPI 500 ou fora do ar → ViaCep; ViaCep { erro } → 404; os dois fora → 503', async () => {
  novoServico();
  rotas[BA_CEP('13010100')] = resposta(500, null);
  rotas[VIA_CEP('13010100')] = resposta(200, { logradouro: 'Rua Barão de Jaguara', bairro: 'Centro', localidade: 'Campinas', uf: 'SP' });
  let r = await request('/api/consultas/cep?cep=13010100');
  assert.deepStrictEqual([r.status, r.data.data.fonte, r.data.data.cidade], [200, 'viacep', 'Campinas']);
  rotas[BA_CEP('20040002')] = () => { throw new Error('timeout'); };
  rotas[VIA_CEP('20040002')] = resposta(200, { logradouro: 'Rua Primeiro de Março', bairro: 'Centro', localidade: 'Rio de Janeiro', uf: 'RJ' });
  r = await request('/api/consultas/cep?cep=20040002');
  assert.deepStrictEqual([r.status, r.data.data.fonte, r.data.data.uf], [200, 'viacep', 'RJ']);
  rotas[BA_CEP('99999999')] = resposta(404, null);
  rotas[VIA_CEP('99999999')] = resposta(200, { erro: 'true' });
  r = await request('/api/consultas/cep?cep=99999999');
  assert.deepStrictEqual([r.status, code(r)], [404, 'CEP_NAO_ENCONTRADO']);
  rotas[BA_CEP('88888888')] = resposta(503, null);
  rotas[VIA_CEP('88888888')] = resposta(502, null);
  r = await request('/api/consultas/cep?cep=88888888');
  assert.deepStrictEqual([r.status, code(r)], [503, 'CONSULTA_INDISPONIVEL']);
  // Erro não é guardado no cache: o fornecedor voltou, a próxima consulta funciona.
  rotas[BA_CEP('88888888')] = resposta(200, { state: 'SC', city: 'Florianópolis' });
  r = await request('/api/consultas/cep?cep=88888888');
  assert.deepStrictEqual([r.status, r.data.data.cidade], [200, 'Florianópolis']);
});

test('C07 CNPJ: 200 sem sócios/contato; 404 da Receita; dígito errado → 422 sem ir ao fornecedor', async () => {
  novoServico();
  rotas[BA_CNPJ('11222333000181')] = resposta(200, CNPJ_RESPOSTA);
  let r = await request('/api/consultas/cnpj?cnpj=11.222.333/0001-81');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual([r.data.data.razaoSocial, r.data.data.endereco.logradouro], ['SALAO EXEMPLO LTDA', 'RUA DAS FLORES, 100']);
  assert.ok(!r.raw.includes('PESSOA FICTICIA') && !r.raw.includes('contato@') && !r.raw.includes('qsa'), 'sem sócio nem contato na resposta');
  rotas[BA_CNPJ('00000000000191')] = resposta(404, null);
  r = await request('/api/consultas/cnpj?cnpj=00000000000191');
  assert.deepStrictEqual([r.status, code(r)], [404, 'CNPJ_NAO_ENCONTRADO']);
  const antes = chamadas.length;
  r = await request('/api/consultas/cnpj?cnpj=11222333000182');
  assert.deepStrictEqual([r.status, code(r)], [422, 'CNPJ_INVALIDO']);
  r = await request('/api/consultas/cep?cep=123');
  assert.deepStrictEqual([r.status, code(r)], [422, 'CEP_INVALIDO']);
  r = await request('/api/consultas/cep?cep=01001000&cep=02002000');
  assert.deepStrictEqual([r.status, code(r)], [422, 'CEP_INVALIDO'], 'parâmetro repetido não vira lista');
  assert.strictEqual(chamadas.length, antes, 'entrada inválida não sai do servidor');
  rotas[BA_CNPJ('11444777000161')] = resposta(200, { razao_social: '' });
  r = await request('/api/consultas/cnpj?cnpj=11444777000161');
  assert.deepStrictEqual([r.status, code(r)], [503, 'CONSULTA_INDISPONIVEL'], 'resposta sem razão social não vira 200 vazio');
});

test('C08 feriados: ano validado pelo relógio de São Paulo (31/12 23:30 local ainda é 2026)', async () => {
  novoServico();
  rotas[BA_FER(2027)] = resposta(200, [{ date: '2027-01-01', name: 'Confraternização mundial', type: 'national' }, { date: '2027-12-25', name: 'Natal', type: 'national' }]);
  let r = await request('/api/consultas/feriados?ano=2027', 'h.recep.s');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.data.data, { ano: 2027, abrangencia: 'nacional', feriados: [{ data: '2027-01-01', nome: 'Confraternização mundial', tipo: 'nacional' }, { data: '2027-12-25', nome: 'Natal', tipo: 'nacional' }] });
  r = await request('/api/consultas/feriados?ano=2024');
  assert.deepStrictEqual([r.status, code(r)], [422, 'ANO_INVALIDO']);
  // 2027-01-01T02:30Z = 31/12/2026 23:30 em São Paulo: 2029 ainda está fora (+3); em UTC seria aceito.
  agora = new Date('2027-01-01T02:30:00Z');
  r = await request('/api/consultas/feriados?ano=2029');
  assert.deepStrictEqual([r.status, code(r)], [422, 'ANO_INVALIDO']);
  agora = new Date('2027-01-01T03:30:00Z'); // 00:30 de 01/01/2027 local
  rotas[BA_FER(2029)] = resposta(200, []);
  r = await request('/api/consultas/feriados?ano=2029');
  assert.deepStrictEqual([r.status, r.data.data.feriados], [200, []]);
  agora = new Date('2026-12-20T15:00:00Z');
  rotas[BA_FER(2026)] = resposta(500, null);
  r = await request('/api/consultas/feriados?ano=2026');
  assert.deepStrictEqual([r.status, code(r)], [503, 'CONSULTA_INDISPONIVEL']);
});

test('C09 RBAC: CEP/CNPJ só gestão; feriados para quem vê a escala; profissional sem vínculo 403; sem token 401', async () => {
  novoServico();
  rotas[BA_CEP('01001000')] = resposta(200, { state: 'SP', city: 'São Paulo' });
  rotas[BA_FER(2026)] = resposta(200, [{ date: '2026-12-25', name: 'Natal' }]);
  for (const t of ['h.recep.s', 'h.prof.s']) {
    assert.strictEqual((await request('/api/consultas/cep?cep=01001000', t)).status, 403, t);
    assert.strictEqual((await request('/api/consultas/cnpj?cnpj=11222333000181', t)).status, 403, t);
  }
  for (const t of ['h.admin.s', 'h.gestor.s', 'h.recep.s', 'h.prof.s']) assert.strictEqual((await request('/api/consultas/feriados?ano=2026', t)).status, 200, t);
  assert.strictEqual((await request('/api/consultas/feriados?ano=2026', 'h.semvinculo.s')).status, 403);
  for (const p of ['/api/consultas/cep?cep=01001000', '/api/consultas/cnpj?cnpj=11222333000181', '/api/consultas/feriados?ano=2026']) {
    assert.strictEqual((await request(p, null)).status, 401, p);
    assert.strictEqual((await request(p, 'h.invalido.s')).status, 401, p);
  }
  // Outra empresa usa normalmente: o dado é público e global, nada do tenant entra ou sai.
  assert.strictEqual((await request('/api/consultas/cep?cep=01001000&empresa_id=' + E, 'h.adminb.s')).status, 200);
});

test('C10 só o valor sai do servidor: sem Authorization, sem tenant, sem query extra; erro não repete o valor', async () => {
  novoServico();
  rotas[BA_CEP('01001000')] = resposta(200, { state: 'SP', city: 'São Paulo' });
  await request(`/api/consultas/cep?cep=01001000&empresa_id=${EB}&x=1`);
  assert.deepStrictEqual(chamadas.map(c => c.url), [BA_CEP('01001000')]);
  const h = chamadas[0].opcoes.headers;
  assert.deepStrictEqual(Object.keys(h).sort(), ['accept', 'user-agent']);
  assert.ok(!JSON.stringify(chamadas).includes(E) && !JSON.stringify(chamadas).includes('Bearer'));
  assert.strictEqual(chamadas[0].opcoes.redirect, 'error', 'não segue redirecionamento do fornecedor');
  rotas[BA_CEP('12345678')] = resposta(404, null);
  rotas[VIA_CEP('12345678')] = resposta(200, { erro: true });
  const r = await request('/api/consultas/cep?cep=12345-678');
  assert.ok(!r.raw.includes('12345'), 'mensagem de erro sem o CEP');
  const r2 = await request('/api/consultas/cnpj?cnpj=11222333000182');
  assert.ok(!r2.raw.includes('11222333'), 'mensagem de erro sem o CNPJ');
  // O valor nunca vai no caminho (o log de acesso guarda o caminho e descarta a query).
  assert.strictEqual((await request('/api/consultas/cep/01001000')).status, 404);
});

test('C11 CONSULTAS_BRASIL_ENABLED=false: 503 CONSULTA_DESLIGADA e nada sai do servidor', async () => {
  novoServico();
  ligado = false;
  try {
    for (const p of ['/api/consultas/cep?cep=01001000', '/api/consultas/cnpj?cnpj=11222333000181', '/api/consultas/feriados?ano=2026']) {
      const r = await request(p);
      assert.deepStrictEqual([r.status, code(r)], [503, 'CONSULTA_DESLIGADA'], p);
    }
    assert.strictEqual(chamadas.length, 0);
    // Entrada inválida ainda responde 422 (validação antes do interruptor).
    assert.strictEqual((await request('/api/consultas/cep?cep=1')).status, 422);
  } finally { ligado = true; }
  assert.strictEqual(env.CONSULTAS_BRASIL_ENABLED, process.env.CONSULTAS_BRASIL_ENABLED !== 'false', 'padrão ligado; só "false" desliga');
});

(async () => {
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const oe = console.error; const ow = console.warn; const ol = console.log;
  console.error = () => {}; console.warn = () => {}; console.log = () => {};
  let passed = 0; let failed = 0;
  for (const t of tests) {
    try { await t.f(); passed++; process.stdout.write(`✓ ${t.n}\n`); }
    catch (err) { failed++; process.stdout.write(`✗ ${t.n}\n  ${err.message}\n`); }
  }
  console.error = oe; console.warn = ow; console.log = ol;
  server.close();
  console.log(`\nConsultas Brasil Gate: ${passed}/${tests.length} testes verdes.`);
  if (failed) process.exit(1);
})();
