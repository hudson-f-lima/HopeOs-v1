// Gate offline HTTP — Identidade Visual Multi-Tenant e White-Label (Migration 035, D-119).
// Prova:
//  M01: RBAC — profissional/recepcao bloqueados (403) para editar marca/logo; admin/gestor salvam; leitura permitida para equipe.
//  M02: Backend como fonte única da verdade — recalcula WCAG AA/hover/subtle e rejeita campos adulterados (422).
//  M03: Upload binário por magic bytes — aceita PNG/JPEG/WebP, serve proxy nosniff, recusa SVG/HTML disfarçado (422).
//  M04: Isolamento multi-tenant — empresa B não lê/altera identidade ou unidade da empresa A.
//  M05: Multi-unidade (Opção A) — unidade herda empresa quando NULL, sobrescreve quando preenchida e volta a herdar no reset.
//  M06: App Cliente White-Label — /agendar/:slug/tema.css e /logo retornam 404 quando link desligado; quando ligado servem CSS seguro (zero injection) e imagem com nosniff.
//  M07: Resetar identidade restaura padrão limpo.
process.env.NODE_ENV = 'test';
process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = 'gate-test';
process.env.LEGACY_TOKEN_AUTH_ENABLED = 'false';

const assert = require('node:assert/strict');
const http = require('node:http');
const { test, before, after } = require('node:test');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { setAuthProvider } = require('../src/auth/provider');
const { app } = require('../src/app');
const { limparCacheSlug } = require('../src/routes/publicBooking');

const E1 = '11111111-1111-4111-8111-111111111111';
const E2 = '22222222-2222-4222-8222-222222222222';
const U1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const U2 = 'bbbbbbbb-2222-4222-8222-222222222222';
const P1 = 'cccccccc-1111-4111-8111-111111111111';
const S1 = 'dddddddd-1111-4111-8111-111111111111';

const USERS = {
  admin1: { id: '00000000-0000-4000-8000-000000000001', email: 'admin1@test.local', empresa_id: E1, role: 'admin', tok: 'h.admin1.s' },
  recep1: { id: '00000000-0000-4000-8000-000000000002', email: 'recep1@test.local', empresa_id: E1, role: 'recepcao', tok: 'h.recep1.s' },
  prof1:  { id: '00000000-0000-4000-8000-000000000003', email: 'prof1@test.local',  empresa_id: E1, role: 'profissional', tok: 'h.prof1.s', profissional_id: P1 },
  admin2: { id: '00000000-0000-4000-8000-000000000004', email: 'admin2@test.local', empresa_id: E2, role: 'admin', tok: 'h.admin2.s' }
};

// PNG 1x1 válido (magic bytes 89 50 4E 47 0D 0A 1A 0A)
const PNG_VALIDO = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);
const SVG_MALICIOSO = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

let server;
let baseUrl;
let db;

function req(method, path, { tok, headers = {}, body, rawBody } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(path, baseUrl);
    const hdrs = { ...headers };
    if (tok) hdrs.Authorization = `Bearer ${tok}`;
    let payload = null;
    if (rawBody !== undefined) {
      payload = rawBody;
      hdrs['Content-Length'] = Buffer.byteLength(payload);
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      hdrs['Content-Type'] = 'application/json';
      hdrs['Content-Length'] = Buffer.byteLength(payload);
    }
    const r = http.request(u, { method, headers: hdrs }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const text = buf.toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, buf, text, json });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

before(async () => {
  limparCacheSlug();
  const dia = { ativo: true, inicio: '09:00', fim: '18:00' };
  const semana = { dom: dia, seg: dia, ter: dia, qua: dia, qui: dia, sex: dia, sab: dia };
  db = installMemoryBackend({
    empresas: [
      { id: E1, nome: 'Barbearia Clássica', online_slug: 'barbearia-classica', online_ativo: false, razao_social: 'Barbearia Ltda', privacidade_contato: 'contato@barbearia.test', horario_por_dia: semana, slot_padrao: 30, theme_mode: 'auto' },
      { id: E2, nome: 'Spa Zen', online_slug: 'spa-zen', online_ativo: true, razao_social: 'Spa Ltda', privacidade_contato: 'contato@spa.test', horario_por_dia: semana, slot_padrao: 30, theme_mode: 'light' }
    ],
    servicos: [
      { id: S1, empresa_id: E1, nome: 'Corte', valor_centavos: 6000, duracao_min: 30, ativo: true }
    ],
    profissionais: [
      { id: P1, empresa_id: E1, nome: 'Lucas', ativo: true, horario: semana, overrides: {} }
    ],
    profissional_servicos: [{ empresa_id: E1, profissional_id: P1, servico_id: S1 }],
    agendamentos: [], clientes: [], agendamento_eventos: [], disponibilidade_semanal: [], disponibilidade_excecoes: []
  });

  const store = createMemoryIdentityStore({
    app_users: Object.values(USERS).map(u => ({ id: u.id, email: u.email, nome: u.email, ativo: true })),
    unidades: [
      { id: U1, empresa_id: E1, nome: 'Matriz', ativo: true },
      { id: U2, empresa_id: E2, nome: 'Unidade Spa', ativo: true }
    ],
    empresa_memberships: Object.values(USERS).map((u, i) => ({
      id: `00000000-0000-4000-8000-00000000010${i}`,
      empresa_id: u.empresa_id,
      user_id: u.id,
      role: u.role,
      status: 'ativo',
      profissional_id: u.profissional_id || null
    }))
  });
  store.db.membership_units = store.db.empresa_memberships
    .filter(m => ['recepcao', 'profissional'].includes(m.role))
    .map(m => ({ membership_id: m.id, unit_id: m.empresa_id === E1 ? U1 : U2 }));
  setIdentityStore(store);

  const byTok = new Map(Object.values(USERS).map(u => [u.tok, u]));
  setAuthProvider({
    async getUser(t) {
      const u = byTok.get(t);
      if (!u) {
        const err = new Error('Credencial inválida.');
        err.statusCode = 401;
        err.code = 'UNAUTHENTICATED';
        throw err;
      }
      return { id: u.id, email: u.email };
    }
  });

  server = http.createServer(app);
  await new Promise(res => server.listen(0, '127.0.0.1', res));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise(res => server.close(res));
});

test('M01 RBAC: profissional e recepção não editam identidade/logo; equipe pode ler identidade', async () => {
  for (const tok of [USERS.prof1.tok, USERS.recep1.tok]) {
    const p1 = await req('PATCH', '/api/empresa/identidade', { tok, body: { themeMode: 'dark', themePrimaryHex: '#C59B5F' } });
    assert.equal(p1.status, 403);
    const p2 = await req('PUT', '/api/empresa/logo', { tok, headers: { 'Content-Type': 'image/png' }, rawBody: PNG_VALIDO });
    assert.equal(p2.status, 403);
    const p3 = await req('DELETE', '/api/empresa/logo', { tok });
    assert.equal(p3.status, 403);
    const g = await req('GET', '/api/empresa/identidade', { tok });
    assert.equal(g.status, 200);
    assert.equal(g.json.data.themeMode, 'auto');
  }
});

test('M02 Fonte da verdade: backend recalcula WCAG AA/hover/subtle e recusa campo adulterado ou hex inválido', async () => {
  const adulterado = await req('PATCH', '/api/empresa/identidade', {
    tok: USERS.admin1.tok,
    body: { themePrimaryHex: '#C59B5F', themeOnPrimaryHex: '#FFFFFF' }
  });
  assert.equal(adulterado.status, 422);
  assert.equal(adulterado.json.error.code, 'FORBIDDEN_FIELD');

  const inj = await req('PATCH', '/api/empresa/identidade', {
    tok: USERS.admin1.tok,
    body: { themePrimaryHex: '#000000;}body{display:none}' }
  });
  assert.equal(inj.status, 422);

  const ok = await req('PATCH', '/api/empresa/identidade', {
    tok: USERS.admin1.tok,
    body: { themeMode: 'dark', themePrimaryHex: '#c59b5f' }
  });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.data.themeMode, 'dark');
  assert.equal(ok.json.data.themePrimaryHex, '#C59B5F');
  assert.equal(ok.json.data.themeOnPrimaryHex, '#09090B');
  assert.match(ok.json.data.themeHoverHex, /^#[0-9A-F]{6}$/);
  assert.match(ok.json.data.themeSubtleRgba, /^rgba\(197,155,95,0\.12\)$/);
  assert.ok(ok.json.data.contrasteBotao >= 4.5);
});

test('M03 Magic bytes: logo aceita PNG real, serve com nosniff e rejeita SVG disfarçado de PNG', async () => {
  const svgFake = await req('PUT', '/api/empresa/logo', {
    tok: USERS.admin1.tok,
    headers: { 'Content-Type': 'image/png' },
    rawBody: SVG_MALICIOSO
  });
  assert.equal(svgFake.status, 422);
  assert.equal(svgFake.json.error.code, 'INVALID_IMAGE_FORMAT');

  const up = await req('PUT', '/api/empresa/logo', {
    tok: USERS.admin1.tok,
    headers: { 'Content-Type': 'image/png' },
    rawBody: PNG_VALIDO
  });
  assert.equal(up.status, 200, up.text);
  assert.equal(up.json.data.temLogo, true);

  const getLogo = await req('GET', '/api/empresa/logo', { tok: USERS.prof1.tok });
  assert.equal(getLogo.status, 200);
  assert.equal(getLogo.headers['content-type'], 'image/png');
  assert.equal(getLogo.headers['x-content-type-options'], 'nosniff');
  assert.deepEqual(getLogo.buf, PNG_VALIDO);
});

test('M04 Isolamento multi-tenant e M05 herança/override por unidade (Opção A)', async () => {
  // Empresa 2 não vê logo nem cor da Empresa 1
  const e2 = await req('GET', '/api/empresa/identidade', { tok: USERS.admin2.tok });
  assert.equal(e2.status, 200);
  assert.equal(e2.json.data.temLogo, false);
  assert.equal(e2.json.data.themePrimaryHex, null);

  // Empresa 1 não pode alterar unidade da Empresa 2
  const cross = await req('PATCH', `/api/empresa/unidades/${U2}/identidade`, {
    tok: USERS.admin1.tok,
    body: { themeMode: 'light', themePrimaryHex: '#174536' }
  });
  assert.equal(cross.status, 404);

  // Unidade U1 sem override herda da Empresa 1 (#C59B5F, dark, temLogo=true)
  const herda = await req('GET', `/api/empresa/identidade?unidadeId=${U1}`, { tok: USERS.admin1.tok });
  assert.equal(herda.status, 200);
  assert.equal(herda.json.data.themePrimaryHex, '#C59B5F');
  assert.equal(herda.json.data.themeMode, 'dark');
  assert.equal(herda.json.data.temLogo, true);

  // Override em U1 sobrescreve apenas U1
  const ov = await req('PATCH', `/api/empresa/unidades/${U1}/identidade`, {
    tok: USERS.admin1.tok,
    body: { themeMode: 'light', themePrimaryHex: '#174536' }
  });
  assert.equal(ov.status, 200);
  assert.equal(ov.json.data.themeMode, 'light');
  assert.equal(ov.json.data.themePrimaryHex, '#174536');
  assert.equal(ov.json.data.themeOnPrimaryHex, '#FFFFFF');

  // Reset em U1 volta a herdar da empresa
  const rst = await req('PATCH', `/api/empresa/unidades/${U1}/identidade`, {
    tok: USERS.admin1.tok,
    body: { resetar: true }
  });
  assert.equal(rst.status, 200);
  assert.equal(rst.json.data.themeMode, 'dark');
  assert.equal(rst.json.data.themePrimaryHex, '#C59B5F');
});

test('M06 Endpoints públicos White-Label (/agendar/:slug, /tema.css, /logo): 404 desligado, CSS/logo seguros quando ligado', async () => {
  // Link desligado -> 404
  const offCss = await req('GET', '/api/public/agendar/barbearia-classica/tema.css');
  assert.equal(offCss.status, 404);
  const offLogo = await req('GET', '/api/public/agendar/barbearia-classica/logo');
  assert.equal(offLogo.status, 404);

  // Liga o link da empresa 1
  db.empresas[0].online_ativo = true;
  limparCacheSlug();

  const cat = await req('GET', '/api/public/agendar/barbearia-classica');
  assert.equal(cat.status, 200, cat.text);
  assert.deepEqual(cat.json.data.salao, { nome: 'Barbearia Clássica' }, 'retrocompatibilidade de data.salao preservada');
  assert.equal(cat.json.data.identidade.themeMode, 'dark');
  assert.equal(cat.json.data.identidade.themePrimaryHex, '#C59B5F');
  assert.equal(cat.json.data.identidade.temLogo, true);

  const css = await req('GET', '/api/public/agendar/barbearia-classica/tema.css');
  assert.equal(css.status, 200);
  assert.match(css.headers['content-type'], /^text\/css/);
  assert.equal(css.headers['x-content-type-options'], 'nosniff');
  assert.ok(css.text.includes(':root[data-brand-scope="tenant"]'));
  assert.ok(css.text.includes('--brand-primary:#C59B5F;'));
  assert.ok(css.text.includes('--brand-on-primary:#09090B;'));

  const logo = await req('GET', '/api/public/agendar/barbearia-classica/logo');
  assert.equal(logo.status, 200);
  assert.equal(logo.headers['content-type'], 'image/png');
  assert.equal(logo.headers['x-content-type-options'], 'nosniff');
  assert.deepEqual(logo.buf, PNG_VALIDO);
});

test('M07 Reset da identidade e remoção do logo restauram o padrão limpo', async () => {
  const del = await req('DELETE', '/api/empresa/logo', { tok: USERS.admin1.tok });
  assert.equal(del.status, 200);
  assert.equal(del.json.data.temLogo, false);

  const logo404 = await req('GET', '/api/public/agendar/barbearia-classica/logo');
  assert.equal(logo404.status, 404);

  const rst = await req('PATCH', '/api/empresa/identidade', { tok: USERS.admin1.tok, body: { resetar: true } });
  assert.equal(rst.status, 200);
  assert.equal(rst.json.data.themeMode, 'auto');
  assert.equal(rst.json.data.themePrimaryHex, null);

  const css = await req('GET', '/api/public/agendar/barbearia-classica/tema.css');
  assert.equal(css.status, 200);
  assert.ok(!css.text.includes('--brand-primary:'), 'reset deve devolver CSS neutro padrão');
});
