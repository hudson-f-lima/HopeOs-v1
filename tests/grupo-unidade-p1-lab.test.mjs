// Laboratório offline RED→GREEN (HOPE-GRUPO-UNIDADE-P1-LAB):
// Prova o isolamento por unidade em atendimentos multi-serviço (POST /api/agenda/atendimentos),
// propagação para checkout_agendamentos_046, fail-closed em escopo ambíguo/cross-unit/cross-tenant,
// concorrência atômica, paridade SupabaseRepository <-> memoryBackend e contrato do SQL DRAFT ONLY.
// Sem Express/Supabase instalados na VM, usa shim mínimo apenas para dotenv/@supabase/express,
// carregando e executando os módulos reais de backend/src/.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Module from 'node:module';
import { createRequire } from 'node:module';

const ROOT = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);

process.env.APP_TIMEZONE = 'America/Sao_Paulo';
process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = 'lab-offline';
process.env.API_ACCESS_TOKEN = 'lab-offline-token';

// Shim mínimo in-process apenas quando backend/node_modules estiver ausente na VM.
function createMiniRouter() {
  const routes = [];
  const register = (method, p, ...fns) => {
    const keys = [];
    const regexStr = '^' + p.replace(/:([A-Za-z0-9_]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$';
    routes.push({ method, path: p, regex: new RegExp(regexStr), keys, fns: fns.flat() });
  };
  const router = {
    _routes: routes,
    get: (p, ...fns) => register('GET', p, ...fns),
    post: (p, ...fns) => register('POST', p, ...fns),
    patch: (p, ...fns) => register('PATCH', p, ...fns),
    put: (p, ...fns) => register('PUT', p, ...fns),
    delete: (p, ...fns) => register('DELETE', p, ...fns),
    use: () => router
  };
  return router;
}

const origLoad = Module._load;
let usingExpressShim = false;
Module._load = function (request, parent, isMain) {
  if (request === 'dotenv') return { config: () => ({}) };
  if (request === '@supabase/supabase-js') {
    return { createClient: () => ({ rpc: async () => ({ data: null, error: new Error('stub') }) }) };
  }
  if (request === 'express') {
    try { return origLoad.call(this, request, parent, isMain); } catch {
      usingExpressShim = true;
      const express = () => ({ use: () => {}, locals: {} });
      express.Router = createMiniRouter;
      express.json = () => (_req, _res, next) => next();
      express.raw = () => (_req, _res, next) => next();
      return express;
    }
  }
  if (request === 'express-rate-limit') {
    try { return origLoad.call(this, request, parent, isMain); } catch {
      const rateLimit = () => (_req, _res, next) => next();
      return Object.assign(rateLimit, { rateLimit, ipKeyGenerator: ip => String(ip || '127.0.0.1') });
    }
  }
  return origLoad.call(this, request, parent, isMain);
};

const clock = require(path.join(ROOT, 'backend/src/config/clock'));
const { env } = require(path.join(ROOT, 'backend/src/config/env'));
const { setAuthProvider } = require(path.join(ROOT, 'backend/src/auth/provider'));
const { setIdentityStore, createMemoryIdentityStore } = require(path.join(ROOT, 'backend/src/auth/identityStore'));
const { requireAuth } = require(path.join(ROOT, 'backend/src/middleware/auth'));
const { SupabaseRepository } = require(path.join(ROOT, 'backend/src/repositories/SupabaseRepository'));
const { installMemoryBackend } = require(path.join(ROOT, 'backend/src/dev/memoryBackend'));
const { createAppError } = require(path.join(ROOT, 'backend/src/errors'));
const { atendimentoRouter } = require(path.join(ROOT, 'backend/src/routes/atendimento'));
const mainRouter = require(path.join(ROOT, 'backend/src/routes/index'));

// Executa um pedido real através de requireAuth + middleware authorize + handler real do router.
async function invoke(routers, method, rawUrl, { token, body = undefined, headers = {} } = {}) {
  const u = new URL(rawUrl, 'http://127.0.0.1');
  const pathname = u.pathname.replace(/^\/api/, '');
  const query = Object.fromEntries(u.searchParams.entries());
  const normalizedHeaders = {};
  for (const [k, v] of Object.entries(headers)) normalizedHeaders[k.toLowerCase()] = v;
  if (token) normalizedHeaders.authorization = `Bearer ${token}`;

  let matched = null;
  let params = {};
  for (const r of routers) {
    const list = r._routes || (r.stack || []).filter(l => l.route).map(l => {
      const keys = [];
      const p = l.route.path;
      const regex = new RegExp('^' + p.replace(/:([A-Za-z0-9_]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
      return { method: Object.keys(l.route.methods)[0].toUpperCase(), regex, keys, fns: l.route.stack.map(s => s.handle) };
    });
    for (const item of list) {
      if (item.method !== method) continue;
      const m = item.regex.exec(pathname);
      if (m) {
        matched = item;
        item.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
        break;
      }
    }
    if (matched) break;
  }
  assert.ok(matched, `Rota não encontrada: ${method} ${pathname}`);

  const req = {
    method,
    url: rawUrl,
    originalUrl: rawUrl,
    path: pathname,
    params,
    query,
    body,
    headers: normalizedHeaders,
    header(k) { return this.headers[String(k).toLowerCase()]; },
    get(k) { return this.header(k); },
    app: { locals: {} },
    ip: '127.0.0.1'
  };
  let status = 200;
  let payload = null;
  const res = {
    headersSent: false,
    status(code) { status = code; return this; },
    setHeader() { return this; },
    json(data) { payload = data; this.headersSent = true; return this; },
    end() { this.headersSent = true; return this; }
  };

  const chain = [requireAuth, ...matched.fns];
  for (const fn of chain) {
    if (res.headersSent) break;
    await new Promise((resolve, reject) => {
      let settled = false;
      const next = err => { if (settled) return; settled = true; err ? reject(err) : resolve(); };
      try {
        const ret = fn(req, res, next);
        if (ret && typeof ret.then === 'function') {
          ret.then(() => { if (!settled && res.headersSent) { settled = true; resolve(); } }, next);
        } else if (!settled && res.headersSent) {
          settled = true; resolve();
        }
      } catch (err) {
        next(err);
      }
    }).catch(err => {
      status = err.statusCode || err.status || 500;
      payload = { ok: false, error: { code: err.code || 'INTERNAL_ERROR', message: err.message, details: err.details || null } };
      res.headersSent = true;
    });
  }
  return { status, data: payload, shim: usingExpressShim };
}

const E = env.DEFAULT_EMPRESA_ID;
const EB = 'e0000000-0000-4000-8000-0000000000b0';
const UA = 'f0000000-0000-4000-8000-0000000000a1';
const UB = 'f0000000-0000-4000-8000-0000000000b1';
const UEB = 'f0000000-0000-4000-8000-0000000000e1';
const ADMIN = 'c0000000-0000-4000-8000-0000000000a0';
const RECEP_A = 'c0000000-0000-4000-8000-0000000000a1';
const RECEP_B = 'c0000000-0000-4000-8000-0000000000b1';
const PA1 = 'a0000000-0000-4000-8000-0000000000a1';
const PA2 = 'a0000000-0000-4000-8000-0000000000a2';
const PB = 'a0000000-0000-4000-8000-0000000000b1';
const P_SEM_U = 'a0000000-0000-4000-8000-0000000000a9';
const PEB = 'a0000000-0000-4000-8000-0000000000e1';
const CORTE = 'b0000000-0000-4000-8000-0000000000a1';
const BARBA = 'b0000000-0000-4000-8000-0000000000a2';
const CLI_A = 'd0000000-0000-4000-8000-0000000000a1';
const PIX = '50000000-0000-4000-8000-0000000000a1';
const DIA = '2026-12-28';

const manha = { ativo: true, inicio: '09:00', fim: '18:00' };
const semana = { dom: manha, seg: manha, ter: manha, qua: manha, qui: manha, sex: manha, sab: manha };

const GERENTE_B = 'c0000000-0000-4000-8000-0000000000b2';
function setupLab() {
  clock.definirRelogio(() => new Date('2026-12-26T15:00:00Z'));
  setIdentityStore(createMemoryIdentityStore({
    app_users: [
      { id: ADMIN, email: 'admin@lab.test', nome: 'Admin', ativo: true },
      { id: RECEP_A, email: 'recepa@lab.test', nome: 'Recep A', ativo: true },
      { id: RECEP_B, email: 'recepb@lab.test', nome: 'Recep B', ativo: true },
      { id: GERENTE_B, email: 'gerenteb@lab.test', nome: 'Gerente B', ativo: true }
    ],
    unidades: [
      { id: UA, empresa_id: E, nome: 'Unidade A', ativo: true },
      { id: UB, empresa_id: E, nome: 'Unidade B', ativo: true },
      { id: UEB, empresa_id: EB, nome: 'Unidade EB', ativo: true }
    ],
    empresa_memberships: [
      { id: 'm-admin', empresa_id: E, user_id: ADMIN, role: 'admin', status: 'ativo' },
      { id: 'm-ra', empresa_id: E, user_id: RECEP_A, role: 'recepcao', status: 'ativo' },
      { id: 'm-rb', empresa_id: E, user_id: RECEP_B, role: 'recepcao', status: 'ativo' },
      { id: 'm-gb', empresa_id: E, user_id: GERENTE_B, role: 'gerente', status: 'ativo' }
    ],
    membership_units: [
      { membership_id: 'm-ra', unit_id: UA },
      { membership_id: 'm-rb', unit_id: UB },
      { membership_id: 'm-gb', unit_id: UB }
    ]
  }));
  const tokens = { 'u.admin.s': ADMIN, 'u.ra.s': RECEP_A, 'u.rb.s': RECEP_B, 'u.gb.s': GERENTE_B };
  setAuthProvider({
    async getUser(t) {
      if (!tokens[t]) throw createAppError('UNAUTHENTICATED', 'Credencial inválida.', 401);
      return { id: tokens[t] };
    }
  });
  const db = installMemoryBackend({
    empresas: [
      { id: E, nome: 'Salão Multi', horario_por_dia: semana, slot_padrao: 30, buffer_min: 0, salao_parceiro: false },
      { id: EB, nome: 'Tenant B', horario_por_dia: semana, slot_padrao: 30, buffer_min: 0, salao_parceiro: false }
    ],
    unidades: [
      { id: UA, empresa_id: E, nome: 'Unidade A', ativo: true },
      { id: UB, empresa_id: E, nome: 'Unidade B', ativo: true },
      { id: UEB, empresa_id: EB, nome: 'Unidade EB', ativo: true }
    ],
    servicos: [
      { id: CORTE, empresa_id: E, nome: 'Corte', valor_centavos: 5000, duracao_min: 30, ativo: true },
      { id: BARBA, empresa_id: E, nome: 'Barba', valor_centavos: 3000, duracao_min: 30, ativo: true }
    ],
    profissionais: [
      { id: PA1, empresa_id: E, nome: 'Prof A1', ativo: true, unidade_id: UA, horario: semana },
      { id: PA2, empresa_id: E, nome: 'Prof A2', ativo: true, unidade_id: UA, horario: semana },
      { id: PB, empresa_id: E, nome: 'Prof B', ativo: true, unidade_id: UB, horario: semana },
      { id: P_SEM_U, empresa_id: E, nome: 'Prof Sem Unidade', ativo: true, unidade_id: null, horario: semana },
      { id: PEB, empresa_id: EB, nome: 'Prof Tenant B', ativo: true, unidade_id: UEB, horario: semana }
    ],
    profissional_servicos: [],
    clientes: [{ id: CLI_A, empresa_id: E, nome: 'Cliente Grupo A', ativo: true }],
    formas_pagamento: [{ id: PIX, empresa_id: E, nome: 'Pix', ativo: true, taxa_percentual: 0 }],
    agendamentos: [],
    agendamento_eventos: [],
    comandos: [],
    comando_itens: [],
    checkout_agendamentos_046: []
  });
  return db;
}

const routers = [atendimentoRouter, mainRouter];

test('G01 grupo multi-pro na mesma unidade A grava unidade_id=UA (ignora body/query), A vê cada etapa, 046 replica UA, centavos preservados, B bloqueado em listar/ler/cancelar/checkout/estornar', async () => {
  const db = setupLab();
  // Recepção A cria grupo de 2 serviços com PA1 e PA2 (mesma unidade A), tentando forjar UB no body/query.
  const rCriar = await invoke(routers, 'POST', `/api/agenda/atendimentos?unidade_id=${UB}`, {
    token: 'u.ra.s',
    body: {
      data: DIA,
      clienteId: CLI_A,
      unidadeId: UB,
      unidade_id: UB,
      etapas: [
        { servicoId: CORTE, profissionalId: PA1, horario: '10:00', unidade_id: UB },
        { servicoId: BARBA, profissionalId: PA2, horario: '10:30', unidade_id: UB }
      ]
    }
  });
  assert.equal(rCriar.status, 201, JSON.stringify(rCriar.data));
  assert.equal(rCriar.data.data.precoCentavos, 8000, 'soma de centavos sem alteração');
  const grupoId = rCriar.data.data.grupoId;
  const ags = db.agendamentos.filter(a => a.grupo_id === grupoId).sort((a, b) => a.grupo_seq - b.grupo_seq);
  assert.equal(ags.length, 2);
  assert.deepEqual(ags.map(a => a.unidade_id), [UA, UA], 'ambas etapas devem persistir unidade_id=UA');
  assert.deepEqual(ags.map(a => a.valor_centavos), [5000, 3000], 'centavos por etapa preservados');

  // A vê ambas etapas na agenda diária e no detalhe do grupo.
  const listaA = await invoke(routers, 'GET', `/api/agenda?data=${DIA}`, { token: 'u.ra.s' });
  assert.equal(listaA.status, 200);
  assert.deepEqual(listaA.data.data.map(a => a.id).sort(), ags.map(a => a.id).sort(), 'A vê cada etapa');
  const detA = await invoke(routers, 'GET', `/api/agenda/atendimentos/${grupoId}`, { token: 'u.ra.s' });
  assert.equal(detA.status, 200);
  assert.equal(detA.data.data.etapas.length, 2);

  // B NÃO vê na lista, e recebe 403 ao ler, cancelar ou tentar checkout dos agendamentos de A.
  const listaB = await invoke(routers, 'GET', `/api/agenda?data=${DIA}`, { token: 'u.rb.s' });
  assert.equal(listaB.status, 200);
  assert.deepEqual(listaB.data.data, [], 'B não vê grupo da unidade A');

  const detB = await invoke(routers, 'GET', `/api/agenda/atendimentos/${grupoId}`, { token: 'u.rb.s' });
  assert.equal(detB.status, 403);
  assert.equal(detB.data.error.code, 'UNIT_NOT_AUTHORIZED');

  const cancB = await invoke(routers, 'POST', `/api/agenda/atendimentos/${grupoId}/cancelar`, {
    token: 'u.rb.s', body: { escopo: 'todas' }
  });
  assert.equal(cancB.status, 403);
  assert.equal(cancB.data.error.code, 'UNIT_NOT_AUTHORIZED');
  assert.ok(ags.every(a => a.status === 'agendado'), 'nenhuma escrita no cancelamento negado de B');

  // A agenda foi criada para DIA; a guarda de comanda futura da main exige o próprio dia.
  clock.definirRelogio(() => new Date(DIA + 'T15:00:00Z'));
  const chkB = await invoke(routers, 'POST', '/api/checkout/close', {
    token: 'u.rb.s',
    body: {
      idempotencyKey: 'g01-checkout-b/' + grupoId,
      clienteId: CLI_A,
      agendamentoId: ags[0].id,
      agendamentoIds: ags.map(a => a.id),
      itens: [
        { tipo: 'servico', servicoId: CORTE, profissionalId: PA1, quantidade: 1 },
        { tipo: 'servico', servicoId: BARBA, profissionalId: PA2, quantidade: 1 }
      ],
      payments: [{ formaId: PIX, valorCentavos: 8000 }]
    }
  });
  assert.equal(chkB.status, 403, `B checkout deve dar 403, veio ${chkB.status}: ${JSON.stringify(chkB.data)}`);
  assert.equal(db.comandos.length, 0, 'nenhuma comanda criada por B');

  // A conclui checkout do grupo: 046 vínculos replicam unidade_id=UA exata e centavos conciliados.
  const chkA = await invoke(routers, 'POST', '/api/checkout/close', {
    token: 'u.ra.s',
    body: {
      idempotencyKey: 'g01-checkout-a/' + grupoId,
      clienteId: CLI_A,
      agendamentoId: ags[0].id,
      agendamentoIds: ags.map(a => a.id),
      itens: [
        { tipo: 'servico', servicoId: CORTE, profissionalId: PA1, quantidade: 1 },
        { tipo: 'servico', servicoId: BARBA, profissionalId: PA2, quantidade: 1 }
      ],
      payments: [{ formaId: PIX, valorCentavos: 8000 }]
    }
  });
  assert.equal(chkA.status, 201, JSON.stringify(chkA.data));
  const comandoId = chkA.data.data.saved.comandoId;
  const links046 = db.checkout_agendamentos_046.filter(x => x.comando_id === comandoId);
  assert.equal(links046.length, 2, '046 deve vincular ambas etapas');
  assert.deepEqual(links046.map(x => x.unidade_id), [UA, UA], '046 deve replicar unidade_id=UA exata');
  assert.ok(ags.every(a => a.status === 'concluido'), 'ambas etapas do grupo concluídas no checkout');
  const cmd = db.comandos.find(c => c.id === comandoId);
  assert.equal(cmd.total_recebido_centavos, 8000, 'total recebido em centavos intacto');

  // B (recepção UB e gerente UB com comanda:estornar) tenta ler/estornar comanda da unidade A -> 403/404, zero escrita.
  const estGetB = await invoke(routers, 'GET', `/api/comandas/${comandoId}/estornos`, { token: 'u.gb.s' });
  assert.ok([403, 404].includes(estGetB.status), `Gerente B listar estornos: ${estGetB.status}`);
  const estPostRecB = await invoke(routers, 'POST', `/api/comandas/${comandoId}/estorno`, {
    token: 'u.rb.s', body: { motivo: 'tentativa cross-unit', tipo: 'total', motivoCodigo: 'erro_lancamento', idempotencyKey: 'g01-estorno-b/' + comandoId }
  });
  assert.ok([403, 404].includes(estPostRecB.status), `Recep B estornar: ${estPostRecB.status}`);
  const estPostGerB = await invoke(routers, 'POST', `/api/comandas/${comandoId}/estorno`, {
    token: 'u.gb.s', body: { motivo: 'tentativa cross-unit gerente B', tipo: 'total', motivoCodigo: 'erro_lancamento', idempotencyKey: 'g01-estorno-gb/' + comandoId }
  });
  assert.ok([403, 404].includes(estPostGerB.status), `Gerente B estornar: ${estPostGerB.status} ${JSON.stringify(estPostGerB.data)}`);
  assert.equal((db.comanda_estornos || []).length, 0, 'zero estorno gravado por B');
});

test('G02 fail-closed: profissional B, tenant B, cross-unit e escopo ambíguo gravam zero linhas; admin com X-Unidade-Id funciona', async () => {
  const db = setupLab();
  const contar = () => ({ ags: db.agendamentos.length, evs: db.agendamento_eventos.length });

  // 1) Recepção A com profissional da unidade B -> 403, zero escrita.
  const rProfB = await invoke(routers, 'POST', '/api/agenda/atendimentos', {
    token: 'u.ra.s',
    body: { data: DIA, clienteId: CLI_A, etapas: [{ servicoId: CORTE, profissionalId: PA1, horario: '10:00' }, { servicoId: BARBA, profissionalId: PB, horario: '10:30' }] }
  });
  assert.equal(rProfB.status, 403);
  assert.equal(rProfB.data.error.code, 'UNIT_NOT_AUTHORIZED');
  assert.deepEqual(contar(), { ags: 0, evs: 0 });

  // 2) Recepção A com profissional de tenant B -> 422 PROFESSIONAL_NOT_FOUND, zero escrita.
  const rTenantB = await invoke(routers, 'POST', '/api/agenda/atendimentos', {
    token: 'u.ra.s',
    body: { data: DIA, clienteId: CLI_A, etapas: [{ servicoId: CORTE, profissionalId: PEB, horario: '10:00' }] }
  });
  assert.equal(rTenantB.status, 422);
  assert.equal(rTenantB.data.error.code, 'PROFESSIONAL_NOT_FOUND');
  assert.deepEqual(contar(), { ags: 0, evs: 0 });

  // 3) Admin (multiunidade, sem X-Unidade-Id) tentando grupo cross-unit (PA1 em UA + PB em UB) -> 422 ATENDIMENTO_UNIDADE_CONFLITO, zero escrita.
  const rCross = await invoke(routers, 'POST', '/api/agenda/atendimentos', {
    token: 'u.admin.s',
    body: { data: DIA, clienteId: CLI_A, etapas: [{ servicoId: CORTE, profissionalId: PA1, horario: '10:00' }, { servicoId: BARBA, profissionalId: PB, horario: '10:30' }] }
  });
  assert.equal(rCross.status, 422);
  assert.equal(rCross.data.error.code, 'ATENDIMENTO_UNIDADE_CONFLITO');
  assert.deepEqual(contar(), { ags: 0, evs: 0 });

  // 4) Admin (multiunidade, sem X-Unidade-Id) com profissional sem unidade (ambíguo) -> 422 UNIT_REQUIRED, zero escrita.
  const rAmb1 = await invoke(routers, 'POST', '/api/agenda/atendimentos', {
    token: 'u.admin.s',
    body: { data: DIA, clienteId: CLI_A, etapas: [{ servicoId: CORTE, profissionalId: P_SEM_U, horario: '10:00' }, { servicoId: BARBA, profissionalId: PA1, horario: '10:30' }] }
  });
  assert.equal(rAmb1.status, 422);
  assert.equal(rAmb1.data.error.code, 'UNIT_REQUIRED');
  assert.deepEqual(contar(), { ags: 0, evs: 0 });

  const rAmb2 = await invoke(routers, 'POST', '/api/agenda/atendimentos', {
    token: 'u.admin.s',
    body: { data: DIA, clienteId: CLI_A, etapas: [{ servicoId: CORTE, profissionalId: P_SEM_U, horario: '10:00' }] }
  });
  assert.equal(rAmb2.status, 422);
  assert.equal(rAmb2.data.error.code, 'UNIT_REQUIRED');
  assert.deepEqual(contar(), { ags: 0, evs: 0 });

  // 5) Admin COM X-Unidade-Id: UA resolve P_SEM_U + PA1 para UA e grava ambas etapas com UA.
  const rAdmOk = await invoke(routers, 'POST', '/api/agenda/atendimentos', {
    token: 'u.admin.s',
    headers: { 'x-unidade-id': UA },
    body: { data: DIA, clienteId: CLI_A, etapas: [{ servicoId: CORTE, profissionalId: P_SEM_U, horario: '10:00' }, { servicoId: BARBA, profissionalId: PA1, horario: '10:30' }] }
  });
  assert.equal(rAdmOk.status, 201, JSON.stringify(rAdmOk.data));
  assert.deepEqual(db.agendamentos.map(a => a.unidade_id), [UA, UA]);
});

test('G03 atomicidade, concorrência e paridade SupabaseRepository <-> memoryBackend', async () => {
  const db = setupLab();
  const repo = new SupabaseRepository(E);

  // Concorrência: 2 grupos disputando o mesmo horário da etapa 2 -> 1 vence (2 etapas UA), 1 falha 409 (0 parciais).
  const p1 = repo.criarAtendimento({
    etapas: [
      { cliente_id: CLI_A, servico_id: CORTE, profissional_id: PA1, data: DIA, horario: '14:00', duracao_min: 30, valor_centavos: 5000, unidade_id: UA },
      { cliente_id: CLI_A, servico_id: BARBA, profissional_id: PA2, data: DIA, horario: '14:30', duracao_min: 30, valor_centavos: 3000, unidade_id: UA }
    ],
    createdBy: RECEP_A
  });
  const p2 = repo.criarAtendimento({
    etapas: [
      { cliente_id: CLI_A, servico_id: CORTE, profissional_id: PA1, data: DIA, horario: '15:00', duracao_min: 30, valor_centavos: 5000, unidade_id: UA },
      { cliente_id: CLI_A, servico_id: BARBA, profissional_id: PA2, data: DIA, horario: '14:30', duracao_min: 30, valor_centavos: 3000, unidade_id: UA }
    ],
    createdBy: RECEP_A
  });
  const [res1, res2] = await Promise.allSettled([p1, p2]);
  const ok = [res1, res2].filter(x => x.status === 'fulfilled');
  const fail = [res1, res2].filter(x => x.status === 'rejected');
  assert.equal(ok.length, 1);
  assert.equal(fail.length, 1);
  assert.equal(fail[0].reason.code, 'SCHEDULE_CONFLICT');
  assert.equal(db.agendamentos.length, 2, 'nenhuma etapa parcial da chamada concorrente derrotada');
  assert.deepEqual(db.agendamentos.map(a => a.unidade_id), [UA, UA]);

  // Defesa em profundidade no memoryBackend (paridade com SQL RPC): unidade inválida/conflito/ambígua rejeitada.
  await assert.rejects(
    repo.criarAtendimento({
      etapas: [
        { cliente_id: CLI_A, servico_id: CORTE, profissional_id: PA1, data: DIA, horario: '16:00', duracao_min: 30, valor_centavos: 5000, unidade_id: UA },
        { cliente_id: CLI_A, servico_id: BARBA, profissional_id: PB, data: DIA, horario: '16:30', duracao_min: 30, valor_centavos: 3000, unidade_id: UB }
      ],
      createdBy: ADMIN
    }),
    err => err.statusCode === 422 && err.code === 'ATENDIMENTO_UNIDADE_CONFLITO'
  );
  await assert.rejects(
    repo.criarAtendimento({
      etapas: [{ cliente_id: CLI_A, servico_id: CORTE, profissional_id: P_SEM_U, data: DIA, horario: '16:00', duracao_min: 30, valor_centavos: 5000 }],
      createdBy: ADMIN
    }),
    err => err.statusCode === 422 && err.code === 'UNIT_REQUIRED'
  );
  assert.equal(db.agendamentos.length, 2, 'rejeições diretas no backend gravam zero linhas');

  // Paridade da tradução de erros RPC no SupabaseRepository real (sem memoryBackend).
  delete require.cache[require.resolve(path.join(ROOT, 'backend/src/repositories/SupabaseRepository'))];
  const { SupabaseRepository: RealRepo } = require(path.join(ROOT, 'backend/src/repositories/SupabaseRepository'));
  const chamadas = [];
  const fakeRepo = Object.create(RealRepo.prototype);
  fakeRepo.empresaId = E;
  fakeRepo.supabase = {
    async rpc(fn, args) {
      chamadas.push({ fn, args });
      if (args.p_etapas[0].simErro) return { data: null, error: args.p_etapas[0].simErro };
      return { data: { grupo_id: 'g1', agendamentos: args.p_etapas }, error: null };
    }
  };
  await fakeRepo.criarAtendimento({ etapas: [{ unidade_id: UA }], createdBy: RECEP_A });
  assert.equal(chamadas[0].fn, 'atendimento_criar');
  assert.equal(chamadas[0].args.p_etapas[0].unidade_id, UA, 'RPC recebe unidade_id em p_etapas');
  await assert.rejects(
    fakeRepo.criarAtendimento({ etapas: [{ simErro: { code: 'HS403', message: 'UNIT_NOT_AUTHORIZED' } }] }),
    err => err.statusCode === 403 && err.code === 'UNIT_NOT_AUTHORIZED'
  );
  await assert.rejects(
    fakeRepo.criarAtendimento({ etapas: [{ simErro: { code: 'HS422', message: 'UNIDADE_CONFLITO' } }] }),
    err => err.statusCode === 422 && err.code === 'ATENDIMENTO_UNIDADE_CONFLITO'
  );
  await assert.rejects(
    fakeRepo.criarAtendimento({ etapas: [{ simErro: { code: 'HS422', message: 'UNIDADE_OBRIGATORIA' } }] }),
    err => err.statusCode === 422 && err.code === 'UNIT_REQUIRED'
  );
});

test('G04 contrato do SQL DRAFT ONLY: sem número reservado, service_role preservado, INSERT grava unidade_id e rollback documentado', () => {
  const draftPath = path.join(ROOT, 'docs/planning/ATENDIMENTO_CRIAR_UNIDADE_DRAFT.md');
  assert.ok(fs.existsSync(draftPath), 'DOC/LAB DRAFT ONLY deve existir');
  const md = fs.readFileSync(draftPath, 'utf8');
  assert.match(md, /DRAFT ONLY/);
  assert.match(md, /sem número reservado/i);
  assert.match(md, /create or replace function public\.atendimento_criar\(\s*p_empresa_id uuid,\s*p_etapas jsonb,\s*p_created_by uuid default null\s*\) returns jsonb/i);
  assert.match(md, /security definer[\s\S]*set search_path = pg_catalog, public/i);
  assert.match(md, /revoke all on function public\.atendimento_criar\(uuid, jsonb, uuid\) from public, anon, authenticated;/i);
  assert.match(md, /grant execute on function public\.atendimento_criar\(uuid, jsonb, uuid\) to service_role;/i);
  assert.match(md, /insert into public\.agendamentos\s*\([^)]*unidade_id[^)]*\)/i);
  assert.match(md, /pg_advisory_xact_lock/i);
  assert.match(md, /HS403/);
  assert.match(md, /HS422/);
  assert.match(md, /UNIDADE_CONFLITO/);
  assert.match(md, /UNIDADE_OBRIGATORIA/);
  assert.match(md, /Rollback/i);
});
