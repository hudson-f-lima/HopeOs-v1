// Lab opt-in, descartável (HOPE-GRUPO-UNIDADE-PG-02 — DRAFT ONLY / NÃO MESCLAR).
// Adapta o padrão comprovado de #261/#263: Supabase local descartável (PG17 + GoTrue Auth + PostgREST)
// + API Express real + PostgresFlowStore + SQL DRAFT ONLY extraído de docs/planning/ATENDIMENTO_CRIAR_UNIDADE_DRAFT.md.
// Nunca executa contra produção, nunca usa credenciais reais e nunca integra suíte obrigatória.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, randomBytes } = require('node:crypto');
const { once } = require('node:events');

function guard(ok, label) {
  if (!ok) throw Error('LAB_GUARD: ' + label);
}

function extrairSqlDraft(mdPath) {
  const md = fs.readFileSync(mdPath, 'utf8');
  const m = /```sql\r?\n([\s\S]*?)\r?\n```/.exec(md);
  guard(m && m[1].includes('create or replace function public.atendimento_criar'), 'extrair bloco SQL UP do doc DRAFT ONLY');
  return m[1];
}

function extrairSqlRollback019(mig019Path) {
  const raw = fs.readFileSync(mig019Path, 'utf8');
  const start = raw.indexOf('create or replace function public.atendimento_criar(');
  const end = raw.indexOf('commit;', start);
  guard(start >= 0 && end > start, 'extrair definição original de public.atendimento_criar da 019');
  return 'begin;\n' + raw.slice(start, end) + '\ncommit;\n';
}

(async () => {
  guard(process.env.KORTEX_TEST_DB_DISPOSABLE === '1', 'disposable flag');
  const lab = fs.realpathSync(process.env.LAB_ROOT);
  const status = fs.realpathSync(process.env.LAB_STATUS_FILE);
  guard(
    path.basename(lab).startsWith('hope-grupo-pg.') &&
      status === path.join(lab, 'status.env') &&
      fs.existsSync(path.join(lab, 'supabase', 'config.json')),
    'isolated status file'
  );

  const f = {};
  for (const line of fs.readFileSync(status, 'utf8').split(/\r?\n/)) {
    const m = /^(API_URL|DB_URL|ANON_KEY|SERVICE_ROLE_KEY|PUBLISHABLE_KEY|SECRET_KEY)="([^"\r\n]+)"$/.exec(line);
    if (m) {
      guard(!Object.hasOwn(f, m[1]), 'duplicate variable');
      f[m[1]] = m[2];
    }
  }

  let api;
  let db;
  try {
    api = new URL(f.API_URL);
    db = new URL(f.DB_URL);
  } catch {
    throw Error('LAB_GUARD: endpoints missing');
  }

  const local = u => ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) && !u.search && !u.hash;
  guard(local(api) && api.protocol === 'http:' && api.port === '54321' && api.pathname === '/' && !api.username && !api.password, 'local API only');
  guard(local(db) && ['postgresql:', 'postgres:'].includes(db.protocol) && db.port === '54322' && db.pathname === '/postgres' && db.username === 'postgres' && db.password === 'postgres', 'local PG only');

  const sk = f.SERVICE_ROLE_KEY || f.SECRET_KEY;
  const pk = f.PUBLISHABLE_KEY || f.ANON_KEY;
  guard(sk && pk && sk !== pk, 'separate generated keys');

  const root = path.resolve(__dirname, '../../..');
  const sqlUpDraft = extrairSqlDraft(path.join(root, 'docs/planning/ATENDIMENTO_CRIAR_UNIDADE_DRAFT.md'));
  const sqlDown019 = extrairSqlRollback019(path.join(root, 'supabase/migrations/019_atendimento_multiservico.sql'));

  const { offlineEnv } = await import('../../../scripts/run-offline-gate.mjs');
  Object.assign(process.env, offlineEnv({}), {
    NODE_ENV: 'test',
    PORT: '3399',
    CORS_ORIGIN: 'http://127.0.0.1:5599',
    APP_PUBLIC_URL: 'http://127.0.0.1:5599/index.html',
    SUPABASE_URL: api.origin,
    DATABASE_URL: db.href,
    SUPABASE_SECRET_KEY: sk,
    SUPABASE_SERVICE_ROLE_KEY: '',
    SUPABASE_PUBLISHABLE_KEY: pk,
    LEMBRETES_INTERVALO_MS: '0',
    PUBLIC_BOOKING_LINKS: '',
    API_ACCESS_TOKEN: '',
    APP_TIMEZONE: 'America/Sao_Paulo'
  });

  const { createClient } = require('@supabase/supabase-js');
  const { Pool } = require('pg');
  const { opcoesPoolPostgres } = require('../../src/db/postgresPool');
  const { app } = require('../../src/app');
  const { iniciarServidor } = require('../../src/server');
  const clock = require('../../src/config/clock');

  const policy = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
  const svc = createClient(api.origin, sk, policy);
  const pub = jwt => createClient(api.origin, pk, { ...policy, ...(jwt ? { global: { headers: { Authorization: 'Bearer ' + jwt } } } : {}) });
  const pool = new Pool(opcoesPoolPostgres(db.href));
  const query = async (sql, args) => (await pool.query(sql, args)).rows;

  let server;
  let base;

  try {
    const [{ version, dia, db: dbname }] = await query(
      "select current_setting('server_version_num')::int version, current_date::text dia, current_database() db"
    );
    const major = Math.trunc(version / 10000);
    guard((major === 17 || major === 16) && dbname === 'postgres', 'PG17/PG16 local');
    console.log('PG_VERSION:', version, 'MAJOR:', major, 'DIA:', dia);

    // 08:00 SP garante que todos os horários de teste (09:00..17:30) estejam no futuro no dia local,
    // mantendo dia == hoje para checkout e estorno real.
    clock.definirRelogio(() => new Date(dia + 'T08:00:00-03:00'));
    server = iniciarServidor();
    await once(server, 'listening');
    assert.equal(app.locals.onda05.store.constructor.name, 'PostgresFlowStore');
    base = 'http://127.0.0.1:' + server.address().port + '/api';

    async function http(route, { method, body, token, empresa, unidade } = {}) {
      const m = method || (body ? 'POST' : 'GET');
      const r = await fetch(base + route, {
        method: m,
        headers: {
          ...(token ? { authorization: 'Bearer ' + token } : {}),
          ...(empresa ? { 'x-empresa-id': empresa } : {}),
          ...(unidade ? { 'x-unidade-id': unidade } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {})
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15000)
      });
      const text = await r.text();
      let json = null;
      try { json = JSON.parse(text); } catch { json = { raw: text }; }
      return { status: r.status, json };
    }

    const ok = (r, statusCode, label) => {
      assert.equal(r.status, statusCode, `${label} status=${r.status} err=${JSON.stringify(r.json?.error || r.json).slice(0, 240)}`);
      assert.equal(r.json?.ok, true, `${label} ok=true`);
      return r.json.data;
    };

    async function criarUsuario(nome) {
      const email = randomUUID() + '@example.invalid';
      const password = randomBytes(24).toString('hex');
      const { data, error } = await svc.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { nome },
        app_metadata: { hopeos_privacy: { versao: '2026-11-10', aceito_em: new Date().toISOString() } }
      });
      assert.ok(!error && data.user?.id, 'createUser ' + nome);
      return { id: data.user.id, email, password };
    }

    async function logar(u) {
      const d = ok(await http('/auth/login', { body: { email: u.email, password: u.password } }), 200, 'login ' + u.email);
      assert.equal(d.user.id, u.id);
      assert.equal(d.access_token.split('.').length, 3);
      return d.access_token;
    }

    // -----------------------------------------------------------------------
    // Fixture sintética:
    // - Tenant A (multiunidade): UA e UB; adminA (sem filtro), recepA/gestorA (UA), recepB/gestorB (UB);
    //   profissionais PA1, PA2, PB; serviços CORTE (5000¢, 30m) e BARBA (3000¢, 30m).
    // - Tenant B (isolamento cross-tenant): U_EB, adminB, PEB.
    // - Tenant C (single-unit, compatibilidade API N-1): U_C, adminC, PC1, PC2.
    // -----------------------------------------------------------------------
    const EA = randomUUID();
    const UA = randomUUID();
    const UB = randomUUID();
    const PA1 = randomUUID();
    const PA2 = randomUUID();
    const PB = randomUUID();
    const CORTE = randomUUID();
    const BARBA = randomUUID();
    const EB = randomUUID();
    const UEB = randomUUID();
    const PEB = randomUUID();
    const EC = randomUUID();
    const UC = randomUUID();
    const PC1 = randomUUID();
    const PC2 = randomUUID();
    const SC1 = randomUUID();
    const SC2 = randomUUID();

    const uAdminA = await criarUsuario('Lab Admin A');
    const uRecepA = await criarUsuario('Lab Recep A');
    const uGestorA = await criarUsuario('Lab Gestor A');
    const uRecepB = await criarUsuario('Lab Recep B');
    const uGestorB = await criarUsuario('Lab Gestor B');
    const uAdminB = await criarUsuario('Lab Admin B');
    const uAdminC = await criarUsuario('Lab Admin C');

    const mRecepA = randomUUID();
    const mGestorA = randomUUID();
    const mRecepB = randomUUID();
    const mGestorB = randomUUID();

    const c = await pool.connect();
    try {
      await c.query('begin');
      // Tenant A (2 unidades ativas: UA e UB)
      await c.query('insert into public.empresas(id,nome,telefone,buffer_min) values($1,$2,$3,0)', [EA, 'Lab Multi A', '11999990001']);
      await c.query('insert into public.unidades(id,empresa_id,nome,ativo) values($1,$2,$3,true),($4,$2,$5,true)', [UA, EA, 'Unidade A', UB, 'Unidade B']);
      await c.query("insert into public.empresa_memberships(empresa_id,user_id,role) values($1,$2,'admin')", [EA, uAdminA.id]);
      await c.query("insert into public.empresa_memberships(id,empresa_id,user_id,role) values($1,$2,$3,'recepcao')", [mRecepA, EA, uRecepA.id]);
      await c.query("insert into public.empresa_memberships(id,empresa_id,user_id,role) values($1,$2,$3,'gestor')", [mGestorA, EA, uGestorA.id]);
      await c.query("insert into public.empresa_memberships(id,empresa_id,user_id,role) values($1,$2,$3,'recepcao')", [mRecepB, EA, uRecepB.id]);
      await c.query("insert into public.empresa_memberships(id,empresa_id,user_id,role) values($1,$2,$3,'gestor')", [mGestorB, EA, uGestorB.id]);
      await c.query('insert into public.membership_units(membership_id,unit_id) values($1,$2),($3,$2),($4,$5),($6,$5)', [mRecepA, UA, mGestorA, mRecepB, UB, mGestorB]);

      for (const [pid, nome] of [[PA1, 'Prof A1'], [PA2, 'Prof A2'], [PB, 'Prof B']]) {
        await c.query('insert into public.profissionais(id,empresa_id,nome,escala_publicada_em,escala_publicada_por) values($1,$2,$3,now(),$4)', [pid, EA, nome, uAdminA.id]);
      }
      await c.query('insert into public.servicos(id,empresa_id,nome,duracao_min,valor_centavos,comissao_pct) values($1,$2,$3,30,5000,50),($4,$2,$5,30,3000,50)', [CORTE, EA, 'Corte', BARBA, 'Barba']);
      for (const pid of [PA1, PA2, PB]) {
        await c.query('insert into public.profissional_servicos(empresa_id,profissional_id,servico_id) values($1,$2,$3),($1,$2,$4)', [EA, pid, CORTE, BARBA]);
      }
      await c.query("insert into public.formas_pagamento(empresa_id,code,label,taxa_pct,taxa_fixa_centavos,dias_recebimento,ativo) values($1,'pix','Pix',0,0,0,true)", [EA]);
      await c.query("insert into public.disponibilidade_semanal(empresa_id,unidade_id,profissional_id,dia_semana,inicio,fim,created_by) select $1,$2,null,d,'09:00','18:00',$3 from generate_series(0,6) d", [EA, UA, uAdminA.id]);
      for (const [pid, uid] of [[PA1, UA], [PA2, UA], [PB, UB]]) {
        await c.query("insert into public.disponibilidade_semanal(empresa_id,unidade_id,profissional_id,dia_semana,inicio,fim,created_by) select $1,$2,$3,d,'09:00','18:00',$4 from generate_series(0,6) d", [EA, uid, pid, uAdminA.id]);
      }
      await c.query('insert into public.no_show_governance_policies(empresa_id,unidade_id) values($1,$2),($1,$3)', [EA, UA, UB]);

      // Tenant B
      await c.query('insert into public.empresas(id,nome,telefone,buffer_min) values($1,$2,$3,0)', [EB, 'Lab Tenant B', '11999990002']);
      await c.query('insert into public.unidades(id,empresa_id,nome,ativo) values($1,$2,$3,true)', [UEB, EB, 'Unidade EB']);
      await c.query("insert into public.empresa_memberships(empresa_id,user_id,role) values($1,$2,'admin')", [EB, uAdminB.id]);
      await c.query('insert into public.profissionais(id,empresa_id,nome,escala_publicada_em,escala_publicada_por) values($1,$2,$3,now(),$4)', [PEB, EB, 'Prof Tenant B', uAdminB.id]);

      // Tenant C (single-unit — reproduz cenário exato do MVP + compatibilidade API N-1)
      await c.query('insert into public.empresas(id,nome,telefone,buffer_min) values($1,$2,$3,0)', [EC, 'Lab Single C', '11999990003']);
      await c.query('insert into public.unidades(id,empresa_id,nome,ativo) values($1,$2,$3,true)', [UC, EC, 'Unidade C']);
      await c.query("insert into public.empresa_memberships(empresa_id,user_id,role) values($1,$2,'admin')", [EC, uAdminC.id]);
      await c.query('insert into public.profissionais(id,empresa_id,nome,escala_publicada_em,escala_publicada_por) values($1,$2,$3,now(),$4),($5,$2,$6,now(),$4)', [PC1, EC, 'Prof C1', uAdminC.id, PC2, 'Prof C2']);
      await c.query('insert into public.servicos(id,empresa_id,nome,duracao_min,valor_centavos,comissao_pct) values($1,$2,$3,30,4000,50),($4,$2,$5,30,2000,50)', [SC1, EC, 'Corte C', SC2, 'Barba C']);
      for (const pid of [PC1, PC2]) {
        await c.query('insert into public.profissional_servicos(empresa_id,profissional_id,servico_id) values($1,$2,$3),($1,$2,$4)', [EC, pid, SC1, SC2]);
      }
      await c.query("insert into public.formas_pagamento(empresa_id,code,label,taxa_pct,taxa_fixa_centavos,dias_recebimento,ativo) values($1,'pix','Pix',0,0,0,true)", [EC]);
      await c.query("insert into public.disponibilidade_semanal(empresa_id,unidade_id,profissional_id,dia_semana,inicio,fim,created_by) select $1,$2,null,d,'09:00','18:00',$3 from generate_series(0,6) d", [EC, UC, uAdminC.id]);
      for (const pid of [PC1, PC2]) {
        await c.query("insert into public.disponibilidade_semanal(empresa_id,unidade_id,profissional_id,dia_semana,inicio,fim,created_by) select $1,$2,$3,d,'09:00','18:00',$4 from generate_series(0,6) d", [EC, UC, pid, uAdminC.id]);
      }
      await c.query('commit');
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }

    const tokAdminA = await logar(uAdminA);
    const tokRecepA = await logar(uRecepA);
    const tokGestorA = await logar(uGestorA);
    const tokRecepB = await logar(uRecepB);
    const tokGestorB = await logar(uGestorB);
    await logar(uAdminB);
    const tokAdminC = await logar(uAdminC);

    const cliA = ok(await http('/clientes', { body: { nome: 'Cliente Grupo A' }, token: tokRecepA, empresa: EA, unidade: UA }), 201, 'criar cliente A');
    const cliC = ok(await http('/clientes', { body: { nome: 'Cliente Grupo C' }, token: tokAdminC, empresa: EC }), 201, 'criar cliente C');

    // -----------------------------------------------------------------------
    // FASE 1 — RED (sobre 001..047 com atendimento_criar original da 019):
    // 1a) Multiunidade (EA): grupo criado por recepA grava unidade_id=NULL e fica invisível/bloqueado (P1).
    // 1b) Single-unit (EC, réplica MVP): grupo + checkout grava agendamentos.unidade_id=NULL e 046.unidade_id=NULL
    //     enquanto professional_wallet_ledger recebe UC.
    // -----------------------------------------------------------------------
    const rRedA = ok(
      await http('/agenda/atendimentos', {
        body: {
          data: dia,
          clienteId: cliA.id,
          etapas: [
            { servicoId: CORTE, profissionalId: PA1, horario: '09:00' },
            { servicoId: BARBA, profissionalId: PA2, horario: '09:30' }
          ]
        },
        token: tokRecepA,
        empresa: EA
      }),
      201,
      'RED multiunidade criar grupo sob 019'
    );
    const redAgsA = await query('select id, unidade_id, grupo_seq from public.agendamentos where empresa_id=$1 and grupo_id=$2 order by grupo_seq', [EA, rRedA.grupoId]);
    assert.equal(redAgsA.length, 2);
    assert.deepEqual(redAgsA.map(a => a.unidade_id), [null, null], 'RED EA esperado: 019 grava unidade_id=NULL nas duas etapas');
    const redListRecepA = ok(await http('/agenda?data=' + dia, { token: tokRecepA, empresa: EA }), 200, 'RED lista recepA');
    assert.equal(redListRecepA.filter(a => a.grupo_id === rRedA.grupoId).length, 0, 'RED EA esperado: recepA não vê grupo com unidade_id=NULL');

    const rRedC = ok(
      await http('/agenda/atendimentos', {
        body: {
          data: dia,
          clienteId: cliC.id,
          etapas: [
            { servicoId: SC1, profissionalId: PC1, horario: '09:00' },
            { servicoId: SC2, profissionalId: PC2, horario: '09:30' }
          ]
        },
        token: tokAdminC,
        empresa: EC
      }),
      201,
      'RED single-unit criar grupo sob 019'
    );
    const redAgsC = await query('select id, unidade_id, grupo_seq from public.agendamentos where empresa_id=$1 and grupo_id=$2 order by grupo_seq', [EC, rRedC.grupoId]);
    assert.deepEqual(redAgsC.map(a => a.unidade_id), [null, null], 'RED EC esperado: 019 grava unidade_id=NULL');
    const redCloseC = ok(
      await http('/checkout/close', {
        body: {
          clienteId: cliC.id,
          agendamentoId: redAgsC[0].id,
          agendamentoIds: redAgsC.map(a => a.id),
          idempotencyKey: 'red-grupo-c/' + rRedC.grupoId,
          itens: [
            { tipo: 'servico', servicoId: SC1, profissionalId: PC1, quantidade: 1 },
            { tipo: 'servico', servicoId: SC2, profissionalId: PC2, quantidade: 1 }
          ],
          payments: [{ formaCode: 'pix', valorCentavos: 6000 }]
        },
        token: tokAdminC,
        empresa: EC
      }),
      201,
      'RED single-unit checkout sob 019'
    );
    const red046C = await query('select agendamento_id, unidade_id from public.checkout_agendamentos_046 where empresa_id=$1 and comando_id=$2 order by agendamento_id', [EC, redCloseC.saved.comandoId]);
    assert.equal(red046C.length, 2);
    assert.deepEqual(red046C.map(x => x.unidade_id), [null, null], 'RED EC esperado: 046 replica unidade_id=NULL sob 019');
    const redLedgerC = await query('select unidade_id from public.professional_wallet_ledger where empresa_id=$1', [EC]);
    assert.ok(redLedgerC.length >= 2 && redLedgerC.every(l => l.unidade_id === UC), 'RED EC esperado: ledger já tem UC enquanto 046 ficou NULL');
    console.log('PASS [1/8] RED comprovado sobre 019..047: multiunidade invisível (EA) e single-unit 046=NULL vs ledger=UC (EC).');

    // -----------------------------------------------------------------------
    // FASE 2 — Aplicar SQL DRAFT ONLY (UP) exclusivamente no PG17 descartável
    // -----------------------------------------------------------------------
    await pool.query(sqlUpDraft);
    const [privs] = await query(`
      select
        has_function_privilege('anon', 'public.atendimento_criar(uuid,jsonb,uuid)', 'execute') as anon_exec,
        has_function_privilege('authenticated', 'public.atendimento_criar(uuid,jsonb,uuid)', 'execute') as auth_exec,
        has_function_privilege('service_role', 'public.atendimento_criar(uuid,jsonb,uuid)', 'execute') as svc_exec
    `);
    assert.deepEqual(privs, { anon_exec: false, auth_exec: false, svc_exec: true }, 'privilégios de atendimento_criar preservados');
    console.log('PASS [2/8] SQL DRAFT ONLY aplicado no PG17 descartável; execute restrito a service_role.');

    // -----------------------------------------------------------------------
    // FASE 3 — GREEN: Grupo A1+A2, body/query malicioso ignorado, isolamento A vs B
    // -----------------------------------------------------------------------
    const rGreen = ok(
      await http(`/agenda/atendimentos?unidade_id=${UB}`, {
        body: {
          data: dia,
          clienteId: cliA.id,
          unidadeId: UB,
          unidade_id: UB,
          etapas: [
            { servicoId: CORTE, profissionalId: PA1, horario: '10:00', unidade_id: UB },
            { servicoId: BARBA, profissionalId: PA2, horario: '10:30', unidade_id: UB }
          ]
        },
        token: tokRecepA,
        empresa: EA
      }),
      201,
      'GREEN criar grupo A1+A2 com body malicioso UB'
    );
    assert.equal(rGreen.precoCentavos, 8000, 'soma centavos intacta');
    const greenAgs = await query('select id, unidade_id, valor_centavos, status, grupo_seq from public.agendamentos where empresa_id=$1 and grupo_id=$2 order by grupo_seq', [EA, rGreen.grupoId]);
    assert.equal(greenAgs.length, 2);
    assert.deepEqual(greenAgs.map(a => a.unidade_id), [UA, UA], 'ambas etapas devem persistir UA');
    assert.deepEqual(greenAgs.map(a => a.valor_centavos), [5000, 3000], 'centavos por etapa preservados');

    // Header malicioso X-Unidade-Id: UB por recepA -> 403, zero escrita
    const cntBefore = Number((await query('select count(*)::int n from public.agendamentos where empresa_id=$1', [EA]))[0].n);
    const badHdr = await http('/agenda/atendimentos', {
      body: {
        data: dia,
        clienteId: cliA.id,
        etapas: [
          { servicoId: CORTE, profissionalId: PA1, horario: '11:00' },
          { servicoId: BARBA, profissionalId: PA2, horario: '11:30' }
        ]
      },
      token: tokRecepA,
      empresa: EA,
      unidade: UB
    });
    assert.equal(badHdr.status, 403, 'recepA com X-Unidade-Id UB deve dar 403');
    assert.equal(Number((await query('select count(*)::int n from public.agendamentos where empresa_id=$1', [EA]))[0].n), cntBefore, 'zero escrita no header malicioso');

    // A vê cada etapa; B não vê e é bloqueado em ler/cancelar/checkout
    const listA = ok(await http('/agenda?data=' + dia, { token: tokRecepA, empresa: EA }), 200, 'lista A');
    assert.deepEqual(
      listA.filter(a => a.grupo_id === rGreen.grupoId).map(a => a.id).sort(),
      greenAgs.map(a => a.id).sort(),
      'A vê ambas etapas do grupo'
    );
    const detA = ok(await http('/agenda/atendimentos/' + rGreen.grupoId, { token: tokRecepA, empresa: EA }), 200, 'detalhe A');
    assert.equal(detA.etapas.length, 2);

    const listB = ok(await http('/agenda?data=' + dia, { token: tokRecepB, empresa: EA }), 200, 'lista B');
    assert.deepEqual(listB, [], 'B não vê agendamentos da unidade A');

    const detB = await http('/agenda/atendimentos/' + rGreen.grupoId, { token: tokRecepB, empresa: EA });
    assert.equal(detB.status, 403);
    assert.equal(detB.json?.error?.code, 'UNIT_NOT_AUTHORIZED');

    const cancB = await http('/agenda/atendimentos/' + rGreen.grupoId + '/cancelar', { body: { escopo: 'todas' }, token: tokRecepB, empresa: EA });
    assert.equal(cancB.status, 403);
    assert.equal(cancB.json?.error?.code, 'UNIT_NOT_AUTHORIZED');
    assert.deepEqual(
      (await query('select status from public.agendamentos where empresa_id=$1 and grupo_id=$2 order by grupo_seq', [EA, rGreen.grupoId])).map(r => r.status),
      ['agendado', 'agendado'],
      'cancelamento negado de B não altera banco'
    );

    const chkB = await http('/checkout/close', {
      body: {
        clienteId: cliA.id,
        agendamentoId: greenAgs[0].id,
        agendamentoIds: greenAgs.map(a => a.id),
        idempotencyKey: 'chk-b-neg/' + rGreen.grupoId,
        itens: [
          { tipo: 'servico', servicoId: CORTE, profissionalId: PA1, quantidade: 1 },
          { tipo: 'servico', servicoId: BARBA, profissionalId: PA2, quantidade: 1 }
        ],
        payments: [{ formaCode: 'pix', valorCentavos: 8000 }]
      },
      token: tokRecepB,
      empresa: EA
    });
    assert.equal(chkB.status, 403, 'checkout de B no grupo de A deve dar 403');
    console.log('PASS [3/8] GREEN grupo A1+A2 grava UA (ignora body/query UB), A lê e B bloqueado (403, 0 escrita).');

    // -----------------------------------------------------------------------
    // FASE 4 — Controles negativos HTTP + RPC direto (fail-closed)
    // -----------------------------------------------------------------------
    const countAgs = async () => Number((await query('select count(*)::int n from public.agendamentos where empresa_id=$1', [EA]))[0].n);
    const beforeNeg = await countAgs();

    // 4a. Tenant B prof via API -> 422 PROFESSIONAL_NOT_FOUND
    const rTenB = await http('/agenda/atendimentos', {
      body: { data: dia, clienteId: cliA.id, etapas: [{ servicoId: CORTE, profissionalId: PEB, horario: '11:00' }] },
      token: tokRecepA,
      empresa: EA
    });
    assert.equal(rTenB.status, 422);
    assert.equal(rTenB.json?.error?.code, 'PROFESSIONAL_NOT_FOUND');

    // 4b. Admin multiunidade sem X-Unidade-Id (ambíguo) -> 422 UNIT_REQUIRED
    const rAmb = await http('/agenda/atendimentos', {
      body: {
        data: dia,
        clienteId: cliA.id,
        etapas: [
          { servicoId: CORTE, profissionalId: PA1, horario: '11:00' },
          { servicoId: BARBA, profissionalId: PA2, horario: '11:30' }
        ]
      },
      token: tokAdminA,
      empresa: EA
    });
    assert.equal(rAmb.status, 422);
    assert.equal(rAmb.json?.error?.code, 'UNIT_REQUIRED');
    assert.equal(await countAgs(), beforeNeg, 'negativos HTTP gravam zero linhas');

    // 4c. Controles negativos diretos no RPC SQL PG17 (defesa em profundidade)
    async function expectRpcErr(etapas, createdBy, code, msgPart) {
      await assert.rejects(
        pool.query('select public.atendimento_criar($1, $2::jsonb, $3)', [EA, JSON.stringify(etapas), createdBy]),
        err => err.code === code && String(err.message || '').includes(msgPart)
      );
    }
    const baseE1 = { cliente_id: cliA.id, servico_id: CORTE, profissional_id: PA1, data: dia, horario: '12:00', duracao_min: 30, valor_centavos: 5000 };
    const baseE2 = { cliente_id: cliA.id, servico_id: BARBA, profissional_id: PA2, data: dia, horario: '12:30', duracao_min: 30, valor_centavos: 3000 };

    await expectRpcErr([{ ...baseE1, unidade_id: UA }, { ...baseE2, unidade_id: UB }], uAdminA.id, 'HS422', 'UNIDADE_CONFLITO');
    await expectRpcErr([{ ...baseE1, unidade_id: UA }, baseE2], uAdminA.id, 'HS422', 'UNIDADE_OBRIGATORIA');
    await expectRpcErr([{ ...baseE1, unidade_id: UEB }], uAdminA.id, 'HS422', 'UNIDADE_INVALIDA');
    await expectRpcErr([{ ...baseE1, unidade_id: UB }, { ...baseE2, unidade_id: UB }], uRecepA.id, 'HS403', 'UNIT_NOT_AUTHORIZED');
    await expectRpcErr([baseE1, baseE2], uAdminA.id, 'HS422', 'UNIDADE_OBRIGATORIA');
    assert.equal(await countAgs(), beforeNeg, 'todos os negativos RPC gravam zero linhas');

    // 4d. Admin COM X-Unidade-Id: UA funciona e persiste UA
    const rAdmOk = ok(
      await http('/agenda/atendimentos', {
        body: {
          data: dia,
          clienteId: cliA.id,
          etapas: [
            { servicoId: CORTE, profissionalId: PA1, horario: '11:00' },
            { servicoId: BARBA, profissionalId: PA2, horario: '11:30' }
          ]
        },
        token: tokAdminA,
        empresa: EA,
        unidade: UA
      }),
      201,
      'admin com X-Unidade-Id UA'
    );
    assert.deepEqual(
      (await query('select unidade_id from public.agendamentos where empresa_id=$1 and grupo_id=$2 order by grupo_seq', [EA, rAdmOk.grupoId])).map(r => r.unidade_id),
      [UA, UA]
    );
    console.log('PASS [4/8] Negativos fail-closed HTTP + RPC PG17 (0 linhas gravadas) e admin com X-Unidade-Id OK.');

    // -----------------------------------------------------------------------
    // FASE 5 — Compatibilidade API antiga (N-1 omitindo unidade_id em p_etapas)
    // -----------------------------------------------------------------------
    // 5a. Ator de unidade única (recepA) em empresa multiunidade sem unidade_id -> resolve UA
    const n1Recep = await query('select public.atendimento_criar($1, $2::jsonb, $3) res', [
      EA,
      JSON.stringify([
        { ...baseE1, horario: '12:00' },
        { ...baseE2, horario: '12:30' }
      ]),
      uRecepA.id
    ]);
    assert.deepEqual(n1Recep[0].res.agendamentos.map(a => a.unidade_id), [UA, UA], 'N-1 ator unidade única resolve UA');

    // 5b. Empresa single-unit (EC) sem unidade_id -> resolve UC
    const n1Single = await query('select public.atendimento_criar($1, $2::jsonb, $3) res', [
      EC,
      JSON.stringify([
        { cliente_id: null, servico_id: SC1, profissional_id: PC1, data: dia, horario: '12:00', duracao_min: 30, valor_centavos: 4000 },
        { cliente_id: null, servico_id: SC2, profissional_id: PC2, data: dia, horario: '12:30', duracao_min: 30, valor_centavos: 2000 }
      ]),
      uAdminC.id
    ]);
    assert.deepEqual(n1Single[0].res.agendamentos.map(a => a.unidade_id), [UC, UC], 'N-1 empresa single-unit resolve UC');
    console.log('PASS [5/8] Compatibilidade API antiga (N-1 sem unidade_id) comprovada em ator único e empresa única.');

    // -----------------------------------------------------------------------
    // FASE 6 — Concorrência real no PG17 (HTTP paralelo + RPC paralelo em 2 sessões PG)
    // -----------------------------------------------------------------------
    const beforeConc = await countAgs();
    const [hc1, hc2] = await Promise.all([
      http('/agenda/atendimentos', {
        body: {
          data: dia,
          clienteId: cliA.id,
          etapas: [
            { servicoId: CORTE, profissionalId: PA1, horario: '14:00' },
            { servicoId: BARBA, profissionalId: PA2, horario: '14:30' }
          ]
        },
        token: tokRecepA,
        empresa: EA
      }),
      http('/agenda/atendimentos', {
        body: {
          data: dia,
          clienteId: cliA.id,
          etapas: [
            { servicoId: CORTE, profissionalId: PA1, horario: '15:00' },
            { servicoId: BARBA, profissionalId: PA2, horario: '14:30' }
          ]
        },
        token: tokRecepA,
        empresa: EA
      })
    ]);
    const hStatuses = [hc1.status, hc2.status].sort((a, b) => a - b);
    assert.deepEqual(hStatuses, [201, 409], 'concorrência HTTP deve ter 1x201 e 1x409: ' + JSON.stringify(hStatuses));
    assert.equal(await countAgs(), beforeConc + 2, 'zero etapa parcial na concorrência HTTP');

    // Concorrência direta em 2 conexões PG17 (exercita pg_advisory_xact_lock + HS409)
    const [c1, c2] = await Promise.all([pool.connect(), pool.connect()]);
    try {
      const rpcA = c1.query('select public.atendimento_criar($1, $2::jsonb, $3)', [
        EA,
        JSON.stringify([
          { ...baseE1, horario: '16:00', unidade_id: UA },
          { ...baseE2, horario: '16:30', unidade_id: UA }
        ]),
        uRecepA.id
      ]);
      const rpcB = c2.query('select public.atendimento_criar($1, $2::jsonb, $3)', [
        EA,
        JSON.stringify([
          { ...baseE1, horario: '17:00', unidade_id: UA },
          { ...baseE2, horario: '16:30', unidade_id: UA }
        ]),
        uRecepA.id
      ]);
      const settled = await Promise.allSettled([rpcA, rpcB]);
      const wins = settled.filter(x => x.status === 'fulfilled');
      const loses = settled.filter(x => x.status === 'rejected');
      assert.equal(wins.length, 1, 'exatamente 1 vencedor no RPC paralelo');
      assert.equal(loses.length, 1, 'exatamente 1 perdedor no RPC paralelo');
      assert.equal(loses[0].reason.code, 'HS409', 'perdedor RPC paralelo deve retornar HS409');
      assert.equal(await countAgs(), beforeConc + 4, 'zero etapa parcial na concorrência PG17');
    } finally {
      c1.release();
      c2.release();
    }
    console.log('PASS [6/8] Concorrência real PG17 (HTTP e 2 conexões paralelas): 1 vencedor, 1 conflito 409/HS409, 0 parciais.');

    // -----------------------------------------------------------------------
    // FASE 7 — Checkout + vínculos 046 + centavos + estorno + B bloqueado + RLS/PostgREST 047
    // -----------------------------------------------------------------------
    const chkA = ok(
      await http('/checkout/close', {
        body: {
          clienteId: cliA.id,
          agendamentoId: greenAgs[0].id,
          agendamentoIds: greenAgs.map(a => a.id),
          idempotencyKey: 'green-grupo/' + rGreen.grupoId,
          itens: [
            { tipo: 'servico', servicoId: CORTE, profissionalId: PA1, quantidade: 1 },
            { tipo: 'servico', servicoId: BARBA, profissionalId: PA2, quantidade: 1 }
          ],
          payments: [{ formaCode: 'pix', valorCentavos: 8000 }]
        },
        token: tokRecepA,
        empresa: EA
      }),
      201,
      'checkout GREEN grupo A'
    );
    const comandoId = chkA.saved.comandoId;
    const links046 = await query('select agendamento_id, unidade_id from public.checkout_agendamentos_046 where empresa_id=$1 and comando_id=$2 order by agendamento_id', [EA, comandoId]);
    assert.equal(links046.length, 2, '046 vincula ambas etapas');
    assert.deepEqual(links046.map(x => x.unidade_id), [UA, UA], '046 replica unidade_id=UA exata');
    assert.deepEqual(
      (await query('select status from public.agendamentos where empresa_id=$1 and grupo_id=$2 order by grupo_seq', [EA, rGreen.grupoId])).map(r => r.status),
      ['concluido', 'concluido']
    );
    const [cmdRow] = await query('select total_recebido_centavos from public.comandos where empresa_id=$1 and id=$2', [EA, comandoId]);
    assert.equal(Number(cmdRow.total_recebido_centavos), 8000, 'total recebido 8000 centavos');

    const itemIds = (await query('select id from public.comando_itens where empresa_id=$1 and comando_id=$2 order by id', [EA, comandoId])).map(r => r.id);
    const ledgerBefore = await query(
      "select id, unidade_id, source_type, net_cents::text from public.professional_wallet_ledger where empresa_id=$1 and source_type='comando_item' and source_id=any($2::text[]) order by id",
      [EA, itemIds]
    );
    assert.equal(ledgerBefore.length, 2, '2 lançamentos no ledger (PA1 e PA2)');
    assert.deepEqual(ledgerBefore.map(l => l.unidade_id), [UA, UA], 'ledger com unidade_id=UA');
    const sumBig = (rows, k) => rows.reduce((n, r) => n + BigInt(r[k]), 0n);
    assert.equal(sumBig(ledgerBefore, 'net_cents'), 4000n, 'comissão 50% de 8000¢ = 4000¢');

    // Unidade B (gestorB no escopo X-Unidade-Id UB e recepB restrita a UB) bloqueada de ler/estornar comanda da UA
    const estGetB = await http('/comandas/' + comandoId + '/estornos', { token: tokGestorB, empresa: EA, unidade: UB });
    assert.ok([403, 404].includes(estGetB.status), 'gestorB (escopo UB) ler estornos UA: ' + estGetB.status);
    const estPostB = await http('/comandas/' + comandoId + '/estorno', {
      body: { tipo: 'total', idempotencyKey: 'est-b-neg/' + comandoId, motivoCodigo: 'erro_lancamento', motivo: 'Tentativa B' },
      token: tokGestorB,
      empresa: EA,
      unidade: UB
    });
    assert.ok([403, 404].includes(estPostB.status), 'gestorB (escopo UB) estornar UA: ' + estPostB.status);
    const estRecepB = await http('/comandas/' + comandoId + '/estorno', {
      body: { tipo: 'total', idempotencyKey: 'est-rb-neg/' + comandoId, motivoCodigo: 'erro_lancamento', motivo: 'Tentativa Recep B' },
      token: tokRecepB,
      empresa: EA
    });
    assert.ok([403, 404].includes(estRecepB.status), 'recepB estornar UA: ' + estRecepB.status);
    assert.equal((await query('select id from public.comanda_estornos where empresa_id=$1 and comando_id=$2', [EA, comandoId])).length, 0, 'zero estorno por B');

    // Gestor A (escopo UA) realiza estorno total -> centavos líquidos conciliam em 0
    const estOk = ok(
      await http('/comandas/' + comandoId + '/estorno', {
        body: { tipo: 'total', idempotencyKey: 'est-a-ok/' + comandoId, motivoCodigo: 'erro_lancamento', motivo: 'Lab estorno integral' },
        token: tokGestorA,
        empresa: EA,
        unidade: UA
      }),
      201,
      'estorno total gestorA'
    );
    assert.ok(estOk.estornoId);
    const caixaRows = await query('select valor_centavos::text from public.caixa_movimentos where empresa_id=$1 and comando_id=$2', [EA, comandoId]);
    assert.equal(sumBig(caixaRows, 'valor_centavos'), 0n, 'caixa reconcilia 0 centavos após estorno');
    const ledgerAll = await query(
      `select id, unidade_id, source_type, net_cents::text
         from public.professional_wallet_ledger
        where empresa_id=$1 and unidade_id=$2 and professional_id=any($3::uuid[])
        order by id`,
      [EA, UA, [PA1, PA2]]
    );
    assert.ok(ledgerAll.some(l => BigInt(l.net_cents) < 0n), 'estorno grava contrapartida negativa no ledger');
    for (const orig of ledgerBefore) {
      assert.ok(ledgerAll.some(r => r.id === orig.id && r.net_cents === orig.net_cents), 'D-013 ledger original imutável');
    }
    assert.equal(sumBig(ledgerAll, 'net_cents'), 0n, 'saldo líquido no ledger concilia em 0 centavos após estorno integral');

    // RLS / PostgREST + 047: anon e authenticated sem acesso direto a tabelas nem RPC atendimento_criar
    for (const client of [pub(), pub(tokRecepA), pub(tokAdminA)]) {
      const rpcDenied = await client.rpc('atendimento_criar', { p_empresa_id: EA, p_etapas: [] });
      assert.ok(rpcDenied.error, 'PostgREST anon/authenticated não executa atendimento_criar');
      for (const tbl of ['agendamentos', 'comandos', 'checkout_agendamentos_046', 'professional_wallet_ledger', 'no_show_governance_policies']) {
        const resTbl = await client.from(tbl).select('*').limit(1);
        assert.ok(resTbl.error && !resTbl.data, 'leitura direta negada em ' + tbl);
      }
    }
    console.log('PASS [7/8] Checkout 046=UA, centavos=8000, estorno=0 líquido, B bloqueado e PostgREST/RLS/047 comprovados.');

    // -----------------------------------------------------------------------
    // FASE 8 — Rollback SQL (DOWN -> 019) no banco descartável sem perder dados nem privilégios
    // -----------------------------------------------------------------------
    await pool.query(sqlDown019);
    const [privsDown] = await query(`
      select
        has_function_privilege('anon', 'public.atendimento_criar(uuid,jsonb,uuid)', 'execute') as anon_exec,
        has_function_privilege('authenticated', 'public.atendimento_criar(uuid,jsonb,uuid)', 'execute') as auth_exec,
        has_function_privilege('service_role', 'public.atendimento_criar(uuid,jsonb,uuid)', 'execute') as svc_exec
    `);
    assert.deepEqual(privsDown, { anon_exec: false, auth_exec: false, svc_exec: true }, 'privilégios preservados após DOWN');
    assert.deepEqual(
      (await query('select unidade_id from public.agendamentos where empresa_id=$1 and grupo_id=$2 order by grupo_seq', [EA, rGreen.grupoId])).map(r => r.unidade_id),
      [UA, UA],
      'linhas existentes preservadas após DOWN'
    );
    assert.deepEqual(
      (await query('select unidade_id from public.checkout_agendamentos_046 where empresa_id=$1 and comando_id=$2 order by agendamento_id', [EA, comandoId])).map(r => r.unidade_id),
      [UA, UA],
      'vínculos 046 preservados após DOWN'
    );
    console.log('PASS [8/8] Rollback SQL DOWN->019 comprovado no PG17 descartável (privilégios e dados preservados).');
    console.log('PASS HOPE-GRUPO-UNIDADE-PG-02 (8/8 fases em PG' + major + ' + GoTrue Auth + PostgREST + Express reais).');
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    clock.definirRelogio();
    await pool.end();
  }
})().catch(e => {
  console.error(
    'LAB_FAIL',
    e.code || e.name,
    String(e.message || '').replace(/(Bearer|postgres(?:ql)?:\/\/|sb_secret_)[^\s]+/gi, '[redacted]').slice(0, 500),
    String(e.stack || '').split('\n').find(x => x.includes('grupo-unidade-pg-lab.cjs')) || ''
  );
  process.exitCode = 1;
});
