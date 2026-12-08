// Portal Autenticado do Cliente Gate (D-118, Migration 034).
// HTTP real contra Express + memoryBackend. Cobre:
// - Guest-first: agendar múltiplos serviços e 2ª reserva independente sem login + /meu-agendamento/lote;
// - Autenticação sem senha (config por flags, Magic Link + OTP, PKCE, refresh, logout);
// - Vínculo criptográfico por posse de token (vincular) cobrindo grupo_id multi-serviço e serie_id;
// - Recuperação integral em novo dispositivo (GET /api/cliente/reservas: próximos + histórico);
// - Gestão autenticada (confirmar, remarcar preservando vínculo, cancelar, perfil);
// - Controles negativos Red Team: isolamento B2B (403 NO_ACTIVE_MEMBERSHIP), anti-takeover (conflitos),
//   cross-user (404), família com mesmo WhatsApp sem vazamento, compatibilidade com link legado #t=.
process.env.API_ACCESS_TOKEN = process.env.API_ACCESS_TOKEN || 'legacy-cli-token';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || 'gate';
process.env.SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_gate_cli';
process.env.AUTH_MAGIC_LINK_ENABLED = 'true';
process.env.AUTH_OTP_ENABLED = 'true';
process.env.AUTH_GOOGLE_ENABLED = 'true';
process.env.AUTH_APPLE_ENABLED = 'true';
process.env.NODE_ENV = 'test';

const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const { env } = require('../src/config/env');
const clock = require('../src/config/clock');
const { setAuthProvider } = require('../src/auth/provider');
const { setIdentityStore, createMemoryIdentityStore } = require('../src/auth/identityStore');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { createAppError } = require('../src/errors');
const { criarAcesso } = require('../src/services/AcessoAgendamento');
const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');
const publico = require('../src/routes/publicBooking');
const { resetRateLimitCliente } = require('../src/routes/clientePortal');
const { app } = require('../src/app');

const AGORA = new Date('2026-11-10T12:00:00Z'); // 09:00 America/Sao_Paulo
const DIA1 = '2026-11-11';
const DIA2 = '2026-11-12';
const DIA3 = '2026-11-13';
const A = env.DEFAULT_EMPRESA_ID;
const CORTE = 'b0000000-0000-4000-8000-000000000101';
const BARBA = 'b0000000-0000-4000-8000-000000000102';
const ANA = 'a0000000-0000-4000-8000-000000000101';
const U1 = 'c0000000-0000-4000-8000-000000000201';
const U2 = 'c0000000-0000-4000-8000-000000000202';
const SERIE = 'e0000000-0000-4000-8000-000000000301';

const dia = { ativo: true, inicio: '09:00', fim: '18:00' };
const semana = { dom: dia, seg: dia, ter: dia, qua: dia, qui: dia, sex: dia, sab: dia };

setIdentityStore(createMemoryIdentityStore({
  app_users: [
    { id: U1, email: 'maria@cliente.test', nome: 'Maria', ativo: true },
    { id: U2, email: 'atacante@cliente.test', nome: 'Outro', ativo: true }
  ],
  unidades: [{ id: 'f0000000-0000-4000-8000-000000000101', empresa_id: A, nome: 'U', ativo: true }],
  empresa_memberships: [] // Nenhum cliente tem membership B2B!
}));

const otps = new Map();
const pkceTx = new Map();
const tokensJwt = new Map([
  ['jwt.u1.sig', { id: U1, email: 'maria@cliente.test' }],
  ['jwt.u2.sig', { id: U2, email: 'atacante@cliente.test' }]
]);

setAuthProvider({
  async getUser(jwt) {
    const u = tokensJwt.get(jwt);
    if (!u) throw createAppError('UNAUTHENTICATED', 'Credencial ausente ou invalida.', 401);
    return u;
  },
  async sendClientMagicLink(email) {
    otps.set(email, { codigo: '123456', user: email === 'maria@cliente.test' ? { id: U1, email } : { id: U2, email } });
  },
  async verifyClientOtp(email, codigo) {
    const o = otps.get(email);
    if (!o || o.codigo !== codigo) throw createAppError('UNAUTHENTICATED', 'Código inválido.', 401);
    otps.delete(email);
    const tok = o.user.id === U1 ? 'jwt.u1.sig' : 'jwt.u2.sig';
    return { access_token: tok, refresh_token: `rt-${o.user.id}`, expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: o.user };
  },
  async exchangeCodeForSession(code, verifier) {
    const tx = pkceTx.get(code);
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    if (!tx || tx.challenge !== challenge) throw createAppError('UNAUTHENTICATED', 'PKCE inválido.', 401);
    pkceTx.delete(code);
    return { access_token: 'jwt.u1.sig', refresh_token: `rt-${U1}`, expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: U1, email: 'maria@cliente.test' } };
  },
  async refresh(rt) {
    if (rt === `rt-${U1}`) return { access_token: 'jwt.u1.sig', refresh_token: `rt-${U1}`, expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: U1, email: 'maria@cliente.test' } };
    throw createAppError('UNAUTHENTICATED', 'Refresh inválido.', 401);
  },
  async signOut() {}
});

const db = installMemoryBackend({
  empresas: [{
    id: A, nome: 'Salão Portal', whatsapp: '11911112222', endereco: 'Rua A, 10', cidade: 'São Paulo',
    horario_por_dia: semana, slot_padrao: 30, buffer_min: 0,
    online_slug: 'salao-portal', online_ativo: true, online_antecedencia_min: 60, online_janela_dias: 30,
    online_cancelamento_prazo_min: 120, online_max_futuros: 6, online_mostrar_preco: true
  }],
  servicos: [
    { id: CORTE, empresa_id: A, nome: 'Corte', valor_centavos: 5000, duracao_min: 30, slot_min: 30, ativo: true },
    { id: BARBA, empresa_id: A, nome: 'Barba', valor_centavos: 3500, duracao_min: 30, slot_min: 30, ativo: true }
  ],
  profissionais: [
    { id: ANA, empresa_id: A, nome: 'Ana Souza', ativo: true, aceita_online: true }
  ],
  profissional_servicos: [
    { empresa_id: A, profissional_id: ANA, servico_id: CORTE },
    { empresa_id: A, profissional_id: ANA, servico_id: BARBA }
  ],
  clientes: [
    // Dois clientes na família com o MESMO WhatsApp (027): filho não pode vazar para conta da mãe!
    { id: 'd0000000-0000-4000-8000-000000000111', empresa_id: A, nome: 'Maria', whatsapp: '11988887777', ativo: true, created_at: '2026-01-01T00:00:00Z' },
    { id: 'd0000000-0000-4000-8000-000000000112', empresa_id: A, nome: 'Pedro (filho)', whatsapp: '11988887777', ativo: true, created_at: '2026-02-01T00:00:00Z' }
  ],
  agendamento_series: [
    { id: SERIE, empresa_id: A, cliente_id: 'd0000000-0000-4000-8000-000000000111', servico_id: CORTE, profissional_id: ANA, frequencia: 'semanal', horario: '16:00', duracao_min: 30, data_inicio: DIA3, ocorrencias: 2, status: 'ativa' }
  ],
  agendamentos: [
    // Reserva do filho (mesmo WhatsApp, NÃO pode aparecer para Maria)
    { id: '90000000-0000-4000-8000-000000000901', empresa_id: A, cliente_id: 'd0000000-0000-4000-8000-000000000112', profissional_id: ANA, servico_id: CORTE, data: DIA3, horario: '11:00', duracao_min: 30, valor_centavos: 5000, status: 'agendado' },
    // Série recorrente de Maria (2 ocorrências)
    { id: '90000000-0000-4000-8000-000000000902', empresa_id: A, cliente_id: 'd0000000-0000-4000-8000-000000000111', profissional_id: ANA, servico_id: CORTE, data: DIA3, horario: '16:00', duracao_min: 30, valor_centavos: 5000, status: 'agendado', serie_id: SERIE, serie_seq: 1 },
    { id: '90000000-0000-4000-8000-000000000903', empresa_id: A, cliente_id: 'd0000000-0000-4000-8000-000000000111', profissional_id: ANA, servico_id: CORTE, data: '2026-11-20', horario: '16:00', duracao_min: 30, valor_centavos: 5000, status: 'agendado', serie_id: SERIE, serie_seq: 2 }
  ]
});

clock.definirRelogio(() => new Date(AGORA));
publico.setRelogioParaTestes(() => new Date(AGORA));

let server;
let base;
async function req(method, p, { body, token } = {}) {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

(async () => {
  server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
  resetRateLimitCliente();
  publico.resetRateLimitPublico();

  try {
    // 1. Auth config expõe flags reais sem segredos
    const cfg = await req('GET', '/cliente/auth/config');
    assert.strictEqual(cfg.status, 200);
    assert.strictEqual(cfg.json.data.providers.magicLink, true);
    assert.strictEqual(cfg.json.data.providers.otp, true);
    assert.strictEqual(cfg.json.data.providers.google, true);
    assert.strictEqual(cfg.json.data.providers.apple, true);
    assert.strictEqual('publishableKey' in cfg.json.data, false);
    console.log('✓ C01 /cliente/auth/config expõe apenas provedores habilitados sem segredos');

    // 2. Visitante cria reserva #1 (multi-serviço Corte + Barba) e reserva #2 (outro dia) sem login
    const op = await req('POST', '/public/agendar/salao-portal/opcoes', {
      body: { data: DIA1, itens: [{ servicoId: CORTE }, { servicoId: BARBA }] }
    });
    assert.strictEqual(op.status, 200);
    const escolha = op.json.data.opcoes[0];
    const r1 = await req('POST', '/public/agendar/salao-portal', {
      body: {
        data: DIA1,
        etapas: escolha.etapas.map(e => ({ servicoId: e.servicoId, profissionalId: e.profissionalId, horario: e.horario })),
        versaoOferta: escolha.versaoOferta,
        nome: 'Maria', whatsapp: '11 98888-7777', consentimento: true
      }
    });
    assert.strictEqual(r1.status, 201, JSON.stringify(r1.json));
    const tok1 = r1.json.data.link;

    const r2 = await req('POST', '/public/agendar/salao-portal', {
      body: {
        servicoId: CORTE, profissionalId: ANA, data: DIA2, horario: '10:00',
        nome: 'Maria', whatsapp: '11 98888-7777', consentimento: true
      }
    });
    assert.strictEqual(r2.status, 201, JSON.stringify(r2.json));
    const tok2 = r2.json.data.link;

    // 3. Visitante recupera AMBAS as reservas via /public/meu-agendamento/lote (P0 mesmo aparelho)
    const lote = await req('POST', '/public/meu-agendamento/lote', { body: { tokens: [tok1, tok2, 'invalido'] } });
    assert.strictEqual(lote.status, 200);
    assert.strictEqual(lote.json.data.itens.length, 2);
    assert.deepStrictEqual(lote.json.data.invalidos, ['invalido']);
    console.log('✓ C02 visitante sem login cria multi-serviço + 2ª reserva e recupera ambas via /lote');

    // 4. Magic Link + OTP + vínculo criptográfico de tok1, tok2 e token de recorrência
    const ml = await req('POST', '/cliente/auth/magic-link', { body: { email: 'maria@cliente.test' } });
    assert.strictEqual(ml.status, 200);
    const ver = await req('POST', '/cliente/auth/verificar', { body: { email: 'maria@cliente.test', codigo: '123456' } });
    assert.strictEqual(ver.status, 200);
    const jwt1 = ver.json.data.access_token;

    // Também gera token para a série recorrente de Maria
    const tokSerie = await criarAcesso(new SupabaseRepository(A), db.agendamentos.find(a => a.id === '90000000-0000-4000-8000-000000000902'), { timeZone: env.APP_TIMEZONE, agora: AGORA });
    const vinc = await req('POST', '/cliente/reservas/vincular', { token: jwt1, body: { tokens: [tok1, tok2, tokSerie] } });
    assert.strictEqual(vinc.status, 200);
    // tok1 (2 etapas) + tok2 (1) + tokSerie (2 ocorrências da série) = 5 linhas vinculadas
    assert.strictEqual(vinc.json.data.vinculadas, 5);
    assert.strictEqual(vinc.json.data.conflitos, 0);
    console.log('✓ C03 login passwordless + claim vincula multi-serviço, reserva independente e recorrência');

    // 5. Recuperação integral em novo dispositivo (GET /cliente/reservas + filtro ?slug=)
    const resList = await req('GET', '/cliente/reservas', { token: jwt1 });
    assert.strictEqual(resList.status, 200);
    // 4 visitas distintas: 1 grupo (2 etapas) + 1 simples + 2 da série
    assert.strictEqual(resList.json.data.proximos.length, 4);
    // Filho com mesmo WhatsApp NÃO pode aparecer!
    assert.ok(!resList.json.data.proximos.some(x => x.id === '90000000-0000-4000-8000-000000000901'), 'reserva de familiar com mesmo WhatsApp não pode vazar');
    const visitaSerie = resList.json.data.proximos.find(x => x.serie && x.serie.id === SERIE);
    assert.ok(visitaSerie && visitaSerie.serie.total === 2, 'metadados de recorrência presentes');
    // Filtro ?slug= deve funcionar sem 500 (Red Team #2)
    const porSlug = await req('GET', '/cliente/reservas?slug=salao-portal', { token: jwt1 });
    assert.strictEqual(porSlug.status, 200, JSON.stringify(porSlug.json));
    assert.strictEqual(porSlug.json.data.proximos.length, 4);
    const slugInexistente = await req('GET', '/cliente/reservas?slug=salao-nao-existe', { token: jwt1 });
    assert.strictEqual(slugInexistente.status, 200);
    assert.strictEqual(slugInexistente.json.data.total, 0);
    console.log('✓ C04 recuperação integral cross-device (4 visitas + recorrência + filtro ?slug=) sem vazar familiar');

    // 6. Confirmar, remarcar (propagando vínculo!) e cancelar autenticado + MAX_REMARCACOES em recorrência sem acesso prévio
    const grupoVisita = resList.json.data.proximos.find(x => Array.isArray(x.etapas) && x.etapas.length === 2);
    const simplesVisita = resList.json.data.proximos.find(x => x.agendamento.data === DIA2);
    const conf = await req('POST', `/cliente/reservas/${grupoVisita.id}/confirmar`, { token: jwt1 });
    assert.strictEqual(conf.status, 200);
    assert.strictEqual(conf.json.data.agendamento.status, 'confirmado');

    const rem = await req('POST', `/cliente/reservas/${simplesVisita.id}/remarcar`, { token: jwt1, body: { data: DIA2, horario: '14:00' } });
    assert.strictEqual(rem.status, 200, JSON.stringify(rem.json));
    assert.strictEqual(rem.json.data.agendamento.horario, '14:00');
    const novoId = rem.json.data.id;
    assert.notStrictEqual(novoId, simplesVisita.id);

    const canc = await req('POST', `/cliente/reservas/${novoId}/cancelar`, { token: jwt1 });
    assert.strictEqual(canc.status, 200);
    assert.strictEqual(canc.json.data.agendamento.status, 'cancelado');
    assert.strictEqual(canc.json.data.rebooking.disponivel, true);

    // Ocorrência #2 da série (sem agendamento_acessos prévio) também respeita MAX_REMARCACOES = 3 (Red Team #4)
    let idSerieAtual = '90000000-0000-4000-8000-000000000903';
    for (const hRem of ['10:00', '11:00', '12:00']) {
      const rr = await req('POST', `/cliente/reservas/${idSerieAtual}/remarcar`, { token: jwt1, body: { data: '2026-11-20', horario: hRem } });
      assert.strictEqual(rr.status, 200, `remarcação ${hRem} falhou: ${JSON.stringify(rr.json)}`);
      idSerieAtual = rr.json.data.id;
    }
    const quarta = await req('POST', `/cliente/reservas/${idSerieAtual}/remarcar`, { token: jwt1, body: { data: '2026-11-20', horario: '13:00' } });
    assert.strictEqual(quarta.status, 422, '4ª remarcação deve ser bloqueada mesmo sem acesso prévio');
    // Histórico não duplica linhas antigas 'reagendado'
    const aposRem = await req('GET', '/cliente/reservas', { token: jwt1 });
    assert.ok(!aposRem.json.data.historico.some(x => x.agendamento.status === 'remarcado'), 'registros reagendado substituídos não poluem histórico');
    console.log('✓ C05 gestão autenticada: confirmar grupo, remarcar com vínculo + teto MAX_REMARCACOES em recorrência e cancelar com rebooking');

    // 7. Reserva criada já autenticada nasce vinculada automaticamente sem sobrescrever perfil existente (Red Team #11)
    const perf = await req('PATCH', '/cliente/perfil', { token: jwt1, body: { nome: 'Maria Silva', whatsapp: '11 98888-7777', lembretesAtivos: false } });
    assert.strictEqual(perf.status, 200);
    assert.strictEqual(perf.json.data.nome, 'Maria Silva');
    assert.strictEqual(perf.json.data.lembretesAtivos, false);

    const r3 = await req('POST', '/public/agendar/salao-portal', {
      token: jwt1,
      body: { servicoId: BARBA, profissionalId: ANA, data: DIA2, horario: '15:00', nome: 'Outro Familiar', whatsapp: '11 97777-6666', consentimento: true }
    });
    assert.strictEqual(r3.status, 201);
    const perfDepois = await req('GET', '/cliente/perfil', { token: jwt1 });
    assert.strictEqual(perfDepois.json.data.nome, 'Maria Silva', 'agendar para familiar não sobrescreve nome da conta');
    const aposR3 = await req('GET', '/cliente/reservas', { token: jwt1 });
    assert.ok(aposR3.json.data.proximos.some(x => x.agendamento.data === DIA2 && x.agendamento.horario === '15:00'));

    // Propagação de vínculo quando a recepção/equipe remarca via sincronizarVinculoAposRemarcacao (Red Team #5)
    const reservaR3 = aposR3.json.data.proximos.find(x => x.agendamento.data === DIA2 && x.agendamento.horario === '15:00');
    const novoRecepcao = await new SupabaseRepository(A).criarAgendamento({
      agendamento: { cliente_id: db.agendamentos.find(a => a.id === reservaR3.id).cliente_id, servico_id: BARBA, profissional_id: ANA, data: DIA2, horario: '16:30', duracao_min: 30, valor_centavos: 3500, status: 'agendado' },
      permitirConflito: false, ignorarId: reservaR3.id, createdBy: null
    });
    await new SupabaseRepository(A).updateScoped('agendamentos', reservaR3.id, { status: 'reagendado' });
    await publico.sincronizarVinculoAposRemarcacao(new SupabaseRepository(A), reservaR3.id, [novoRecepcao]);
    const aposRecepcao = await req('GET', '/cliente/reservas', { token: jwt1 });
    assert.ok(aposRecepcao.json.data.proximos.some(x => x.id === novoRecepcao.id), 'remarcação da recepção aparece imediatamente no portal do cliente');
    console.log('✓ C06 reserva autenticada preserva perfil existente e remarcação da recepção propaga vínculo');

    // 8. PKCE exchange funciona com validação SHA-256
    const verifier = 'v'.repeat(43);
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    pkceTx.set('code-ok', { challenge });
    const pkOk = await req('POST', '/cliente/auth/trocar-codigo', { body: { code: 'code-ok', codeVerifier: verifier } });
    assert.strictEqual(pkOk.status, 200);
    assert.strictEqual(pkOk.json.data.access_token, 'jwt.u1.sig');
    const pkFail = await req('POST', '/cliente/auth/trocar-codigo', { body: { code: 'code-ok', codeVerifier: 'x'.repeat(43) } });
    assert.strictEqual(pkFail.status, 401);
    console.log('✓ C07 PKCE troca código com verificação SHA-256 e rejeita reuso/verifier inválido');

    // 9. Controles negativos Red Team: B2B 403, anti-takeover, token expirado, cross-user 404, link legado preservado
    const b2bClientes = await req('GET', '/clientes', { token: jwt1 });
    assert.strictEqual(b2bClientes.status, 403);
    assert.strictEqual(b2bClientes.json.error.code, 'NO_ACTIVE_MEMBERSHIP');
    const b2bCockpit = await req('GET', '/cockpit', { token: jwt1 });
    assert.strictEqual(b2bCockpit.status, 403);

    // Token expirado NÃO pode ser reivindicado (Red Team #6)
    const tokExpirado = await criarAcesso(new SupabaseRepository(A), db.agendamentos.find(a => a.id === '90000000-0000-4000-8000-000000000901'), { timeZone: env.APP_TIMEZONE, agora: new Date('2026-10-01T00:00:00Z') });
    db.agendamento_acessos[db.agendamento_acessos.length - 1].expira_em = '2026-11-01T00:00:00Z';
    const claimExp = await req('POST', '/cliente/reservas/vincular', { token: 'jwt.u2.sig', body: { tokens: [tokExpirado] } });
    assert.strictEqual(claimExp.status, 200);
    assert.strictEqual(claimExp.json.data.vinculadas, 0);
    assert.strictEqual(claimExp.json.data.ignoradas, 1);

    // Usuário 2 tentando reivindicar token da Maria (anti-takeover)
    const seq = await req('POST', '/cliente/reservas/vincular', { token: 'jwt.u2.sig', body: { tokens: [tok1] } });
    assert.strictEqual(seq.status, 200);
    assert.strictEqual(seq.json.data.vinculadas, 0);
    assert.strictEqual(seq.json.data.conflitos, 1);

    // Usuário 2 tentando ver/cancelar reserva da Maria → 404
    const crossCanc = await req('POST', `/cliente/reservas/${grupoVisita.id}/cancelar`, { token: 'jwt.u2.sig' });
    assert.strictEqual(crossCanc.status, 404);
    const u2List = await req('GET', '/cliente/reservas', { token: 'jwt.u2.sig' });
    assert.strictEqual(u2List.json.data.proximos.length, 0);

    // Link legado #t= continua funcionando sem login
    const legado = await req('POST', '/public/meu-agendamento', { body: { token: tok1 } });
    assert.strictEqual(legado.status, 200);
    assert.strictEqual(legado.json.data.agendamento.status, 'confirmado');
    console.log('✓ C08 Red Team: isolamento B2B (403), token expirado bloqueado, anti-takeover, cross-user (404) e link legado (#t=) verdes');

    const propria = db.agendamentos.find(a => a.id === '90000000-0000-4000-8000-000000000902');
    const outro = db.agendamentos.find(a => a.id === '90000000-0000-4000-8000-000000000901');
    const cliente = db.clientes.find(c => c.id === propria.cliente_id);
    cliente.shared_phone_family = true;
    db.clientes.find(c => c.id === outro.cliente_id).shared_phone_family = true;
    propria.unidade_id = '10000000-0000-4000-8000-000000000444';
    const perfis = await req('GET', '/cliente/perfis-familiares?slug=salao-portal', { token: jwt1 });
    assert.ok(perfis.json.data.perfis.some(p => p.primeiro_nome === 'Maria'));
    assert.ok(!JSON.stringify(perfis.json).includes('Pedro'));
    assert.ok(!JSON.stringify(perfis.json).includes(cliente.whatsapp));
    const perfil = perfis.json.data.perfis.find(p => p.primeiro_nome === 'Maria');
    const pedidoPerfil = { servicoId: CORTE, profissionalId: ANA, data: DIA3, horario: '12:00',
      consentimento: true, perfil_reserva_id: perfil.reserva_id };
    const usurpado = await req('POST', '/public/agendar/salao-portal', { token: 'jwt.u2.sig', body: pedidoPerfil });
    assert.equal(usurpado.status, 404);
    const autorizado = await req('POST', '/public/agendar/salao-portal', { token: jwt1, body: pedidoPerfil });
    assert.equal(autorizado.status, 201, JSON.stringify(autorizado.json));
    assert.equal(db.agendamentos.at(-1).cliente_id, cliente.id);

    db.no_show_governance_policies = [{ empresa_id: A, unidade_id: propria.unidade_id, is_active: true, free_cancel_cutoff_min: 360 }];
    const leituras = await req('GET', '/cliente/reservas', { token: jwt1 });
    const comRegra = leituras.json.data.proximos.find(v => v.id === propria.id);
    assert.equal(comRegra.prazo.free_cancel_cutoff_min, 360);
    assert.equal(Date.parse(comRegra.calendario.inicioIso) - Date.parse(comRegra.prazo.free_cancel_until), 360 * 60_000);
    const loteCarteira = { empresa_id: A, unidade_id: propria.unidade_id, cliente_id: cliente.id,
      agendamento_id: propria.id, bucket_type: 'cashback_expiring', expires_at: '2026-12-01T00:00:00Z', amount_cents: '500' };
    db.client_wallet_ledger = [
      { ...loteCarteira, id: 'credito' }, { ...loteCarteira, id: 'uso', reference_ledger_id: 'credito', agendamento_id: null, amount_cents: '-50' },
      { ...loteCarteira, id: 'livre', bucket_type: 'free_credit_non_expiring', expires_at: null, amount_cents: '9007199254740993' },
      { ...loteCarteira, id: 'de-outro', agendamento_id: outro.id },
      { ...loteCarteira, id: 'expirado', expires_at: AGORA.toISOString() },
      { ...loteCarteira, id: 'outra-unidade', unidade_id: 'outra' }
    ];
    const carteira = await req('GET', '/cliente/reservas/' + propria.id + '/carteira', { token: jwt1 });
    assert.deepEqual(carteira.json.data, { cashback_expiring: '450', free_credit_non_expiring: '9007199254740993',
      lotes: [{ valor_centavos: '450', expira_em: '2026-12-01T00:00:00.000Z' }] });
    assert.equal((await req('GET', '/cliente/reservas/' + propria.id + '/carteira', { token: 'jwt.u2.sig' })).status, 404);
    propria.deposit_status = 'paid';
    propria.deposit_amount_required_cents = '1000';
    const antesStatus = propria.status;
    const protegida = await req('POST', '/cliente/reservas/' + propria.id + '/cancelar', { token: jwt1 });
    assert.equal(protegida.status, 409);
    assert.equal(protegida.json.error.code, 'CANCELAMENTO_COM_SINAL');
    assert.equal(propria.status, antesStatus);
    const { resolvePublicBookingClient } = require('../src/growth/clientIdentityResolver');
    const homonimos = [cliente, { ...cliente, id: 'outro' }];
    assert.equal(resolvePublicBookingClient(homonimos, A, '5511988887777', 'Maria', cliente.id).clienteId, cliente.id);
    assert.equal(resolvePublicBookingClient(homonimos, A, '5511988887777', 'Maria').recusado, true);
    console.log('✓ C09 perfil familiar e carteira com lotes próprios, expiração e política da unidade');
    console.log('\nCliente Portal Gate: 9/9 cenários verdes.');
  } finally {
    server.close();
  }
})().catch(err => {
  console.error('FALHA cliente-portal-gate:', err);
  process.exit(1);
});
