// PR-4b (D-141) — Paridade PostgreSQL 17 real × memoryBackend em 10 casos idênticos da migration 046.
// Executado pelo runner scripts/run-onda05-postgres-gate.mjs (KORTEX_TEST_DB_DISPOSABLE=1, loopback).
process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = 'pr4b-pg17-parity-fixture';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test, before, after } = require('node:test');
const { Pool } = require('pg');
const { opcoesPoolPostgres } = require('../src/db/postgresPool');
const { SupabaseRepository } = require('../src/repositories/SupabaseRepository');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { comandoIdDoAgendamento } = require('../src/services/CheckoutReplay');
const { setAuthProvider } = require('../src/auth/provider');
const { getSupabase } = require('../src/db/supabaseClient');
const { PostgresFlowStore, MemoryFlowStore } = require('../src/repositories/FlowStore');
const { configurarFluxoFinanceiro } = require('../src/services/configurarFluxoFinanceiro');

// Todos os métodos: o memoryBackend troca mais do que os cinco usados aqui.
const OriginalProto = Object.fromEntries(Object.getOwnPropertyNames(SupabaseRepository.prototype)
  .filter(nome => nome !== 'constructor').map(nome => [nome, SupabaseRepository.prototype[nome]]));

let pool;

function restaurarPrototipoReal() {
  Object.assign(SupabaseRepository.prototype, OriginalProto);
}

// Adaptador mínimo de PostgREST sobre o próprio pool PostgreSQL 17 local para testar também a via .rpc e .from('checkout_agendamentos_046').
function criarStubSupabaseSobrePg(pgPool) {
  return {
    async rpc(fnName, params) {
      const c = await pgPool.connect();
      try {
        if (fnName === 'checkout_close_autoria') {
          const { rows } = await c.query(
            'select public.checkout_close_autoria($1,$2::jsonb,$3::jsonb,$4,$5) as data',
            [params.p_empresa_id, params.p_payload, params.p_preview, params.p_actor_id, params.p_integration_id]
          );
          return { data: rows[0].data, error: null };
        }
        if (fnName === 'checkout_close_assinatura') {
          const { rows } = await c.query(
            'select public.checkout_close_assinatura($1,$2::jsonb,$3::jsonb,$4::jsonb,$5,$6) as data',
            [params.p_empresa_id, params.p_payload, params.p_preview, JSON.stringify(params.p_usos), params.p_actor_id, params.p_integration_id]
          );
          return { data: rows[0].data, error: null };
        }
        if (fnName === 'comanda_estornar') {
          const { rows } = await c.query(
            'select public.comanda_estornar($1,$2,$3::jsonb,$4) as data',
            [params.p_empresa_id, params.p_comando_id, params.p_payload, params.p_actor_id]
          );
          return { data: rows[0].data, error: null };
        }
        throw new Error(`RPC não suportada no adaptador de teste: ${fnName}`);
      } catch (err) {
        return { data: null, error: { code: err.code, message: err.message, details: err.detail || null } };
      } finally {
        c.release();
      }
    },
    from(table) {
      const state = { eq: {}, in: {}, nulo: [], limitVal: null, patch: null, apagar: false };
      const runQuery = async () => {
        const clauses = [];
        const vals = [];
        for (const [k, v] of Object.entries(state.eq)) {
          vals.push(v);
          clauses.push(`${k} = $${vals.length}`);
        }
        for (const [k, arr] of Object.entries(state.in)) {
          vals.push(arr);
          clauses.push(`${k}::text = any($${vals.length}::text[])`);
        }
        for (const k of state.nulo) clauses.push(`${k} is null`);
        const where = clauses.length ? `where ${clauses.join(' and ')}` : '';
        if (state.patch || state.apagar) {
          const colunas = Object.entries(state.patch || {}).map(([k, v]) => { vals.push(v); return `${k} = $${vals.length}`; });
          const comando = state.apagar ? `delete from public.${table} t` : `update public.${table} t set ${colunas.join(', ')}`;
          const { rows } = await pgPool.query(`${comando} ${where} returning to_jsonb(t) as linha`, vals);
          return { data: rows.map(r => r.linha), error: null };
        }
        const lim = state.limitVal ? `limit ${Number(state.limitVal)}` : '';
        // to_jsonb devolve datas como texto, igual ao PostgREST.
        const { rows } = await pgPool.query(`select to_jsonb(t) as linha from public.${table} t ${where} order by 1 ${lim}`, vals);
        return { data: rows.map(r => r.linha), error: null };
      };
      const b = {
        select() { return b; },
        eq(k, v) { state.eq[k] = v; return b; },
        in(k, v) { state.in[k] = v; return b; },
        is(k) { state.nulo.push(k); return b; },
        update(patch) { state.patch = patch; return b; },
        delete() { state.apagar = true; return b; },
        async single() {
          const { data } = await runQuery();
          return data.length === 1 ? { data: data[0], error: null } : { data: null, error: { code: 'PGRST116', message: `${data.length} linhas` } };
        },
        order() { return b; },
        limit(n) { state.limitVal = n; return runQuery(); },
        range(from, to) { state.limitVal = to - from + 1; return runQuery(); },
        then(res, rej) { return runQuery().then(res, rej); }
      };
      return b;
    }
  };
}

function criarIdsCenarios() {
  const [agExtraMenor, agSingle] = [randomUUID(), randomUUID()].sort();
  const f = {
    empresa: randomUUID(),
    u1: randomUUID(),
    u2: randomUUID(),
    ator: randomUUID(),
    membership: randomUUID(),
    cliente: randomUUID(),
    servico: randomUUID(),
    prof: randomUUID(),
    plano: randomUUID(),
    assinatura: randomUUID(),
    agSingle,
    agNov1: randomUUID(),
    agNov2: randomUUID(),
    agU2: randomUUID(),
    ag20: [...Array.from({ length: 20 }, () => randomUUID()), agExtraMenor]
  };
  return f;
}

function previewServico(f, preco = 1000, qtdItens = 1) {
  const total = preco * qtdItens;
  return {
    totals: {
      subtotalServicosCentavos: total,
      servicosLiquidosCentavos: total,
      itensLiquidosCentavos: total,
      totalRecebidoCentavos: total,
      receitaEmpresaCentavos: total
    },
    payments: total === 0 ? [] : [{ formaCode: 'pix', valorCentavos: total }],
    gorjetas: [],
    itens: Array.from({ length: qtdItens }, () => ({
      tipo: 'servico',
      servicoId: f.servico,
      profissionalId: f.prof,
      quantidade: 1,
      descricao: 'Corte 046',
      precoUnitarioCentavos: preco,
      valorBrutoCentavos: preco,
      valorLiquidoCentavos: preco,
      totalVendaCentavos: preco,
      receitaEmpresaCentavos: preco
    }))
  };
}

async function rodarDezCasosDeParidade(driver) {
  const f = driver.f;
  const repo = driver.repo;
  const resultados = [];

  // Caso 1: fechamento individual + temComandaDoAgendamento + list(vinculosAgenda)
  assert.equal(await repo.temComandaDoAgendamento(f.agSingle), false);
  const cmdSingleId = comandoIdDoAgendamento(f.empresa, f.agSingle);
  const r1 = await driver.close({
    payload: { id: cmdSingleId, idempotencyKey: 'p-1', clienteId: f.cliente, agendamentoId: f.agSingle, data: '2026-12-20', hora: '10:00' },
    preview: previewServico(f, 1000),
    unidadeOrigemId: f.u1
  });
  assert.equal(r1.idempotent, false);
  assert.equal(await repo.temComandaDoAgendamento(f.agSingle), true);
  const viaVinculo = await repo.list('comandos', { empresa_id: f.empresa }, {
    vinculosAgenda: [{ agendaId: f.agSingle, comandaId: randomUUID() }]
  });
  assert.deepEqual(viaVinculo.map(c => c.id), [cmdSingleId]);
  resultados.push({ caso: 1, ok: true, vinculos: await driver.contarVinculos() });

  // Caso 2: replay idempotente devolve idempotent=true sem novo vínculo
  const r2 = await driver.close({
    payload: { id: cmdSingleId, idempotencyKey: 'p-1', clienteId: f.cliente, agendamentoId: f.agSingle, data: '2026-12-20', hora: '10:00' },
    preview: previewServico(f, 1000),
    unidadeOrigemId: f.u1
  });
  assert.equal(r2.idempotent, true);
  assert.equal(r2.comandoId, cmdSingleId);
  resultados.push({ caso: 2, idempotent: r2.idempotent, vinculos: await driver.contarVinculos() });

  // Caso 3: estorno integral preserva vínculo permanente e recusa reuso da mesma agenda com 409 AGENDAMENTO_COMANDA_JA_FECHADA
  await driver.estornar(cmdSingleId);
  let erro3 = null;
  try {
    await driver.close({
      payload: { id: randomUUID(), idempotencyKey: 'p-3-reuso', clienteId: f.cliente, agendamentoId: f.agSingle, data: '2026-12-20', hora: '10:05' },
      preview: previewServico(f, 1000),
      unidadeOrigemId: f.u1
    });
  } catch (err) {
    erro3 = { code: err.code, statusCode: err.statusCode };
  }
  assert.deepEqual(erro3, { code: 'AGENDAMENTO_COMANDA_JA_FECHADA', statusCode: 409 });
  resultados.push({ caso: 3, erro: erro3, vinculos: await driver.contarVinculos() });

  // Caso 4: grupo sobreposto com primeira chave diferente ([ag20[20], agSingle]) recusado atomicamente com 409 AGENDAMENTO_COMANDA_JA_FECHADA
  let erro4 = null;
  try {
    const grp = [f.ag20[20], f.agSingle];
    await driver.close({
      payload: {
        id: comandoIdDoAgendamento(f.empresa, [...grp].sort()[0]),
        idempotencyKey: 'p-4-sobreposto',
        clienteId: f.cliente,
        agendamentoId: f.ag20[20],
        agendamentoIds: grp,
        data: '2026-12-20',
        hora: '10:10'
      },
      preview: previewServico(f, 1000, 2),
      unidadeOrigemId: f.u1
    });
  } catch (err) {
    erro4 = { code: err.code, statusCode: err.statusCode };
  }
  assert.deepEqual(erro4, { code: 'AGENDAMENTO_COMANDA_JA_FECHADA', statusCode: 409 });
  assert.equal(await repo.temComandaDoAgendamento(f.ag20[20]), false);
  resultados.push({ caso: 4, erro: erro4, vinculos: await driver.contarVinculos() });

  // Caso 5: grupo multiunidade ([ag20[20] em U1, agU2 em U2]) recusado atomicamente com 409 AGENDAMENTO_ESCOPO_INVALIDO ("origem alterada")
  let erro5 = null;
  try {
    const grpMulti = [f.ag20[20], f.agU2];
    await driver.close({
      payload: {
        id: comandoIdDoAgendamento(f.empresa, [...grpMulti].sort()[0]),
        idempotencyKey: 'p-5-multi',
        clienteId: f.cliente,
        agendamentoId: f.ag20[20],
        agendamentoIds: grpMulti,
        data: '2026-12-20',
        hora: '10:15'
      },
      preview: previewServico(f, 1000, 2),
      unidadeOrigemId: null
    });
  } catch (err) {
    erro5 = { code: err.code, statusCode: err.statusCode, temOrigemAlterada: /origem alterada/i.test(err.message) };
  }
  assert.deepEqual(erro5, { code: 'AGENDAMENTO_ESCOPO_INVALIDO', statusCode: 409, temOrigemAlterada: true });
  resultados.push({ caso: 5, erro: erro5, vinculos: await driver.contarVinculos() });

  // Caso 6: 21 agendas recusadas com 422 AGENDAMENTO_LISTA_INVALIDA; 20 agendas aceitas gravando 20 vínculos
  let erro6 = null;
  try {
    await driver.close({
      payload: {
        id: randomUUID(),
        idempotencyKey: 'p-6-21',
        clienteId: f.cliente,
        agendamentoId: f.ag20[0],
        agendamentoIds: f.ag20,
        data: '2026-12-20',
        hora: '10:20'
      },
      preview: previewServico(f, 1000, 21),
      unidadeOrigemId: f.u1
    });
  } catch (err) {
    erro6 = { code: err.code, statusCode: err.statusCode };
  }
  assert.deepEqual(erro6, { code: 'AGENDAMENTO_LISTA_INVALIDA', statusCode: 422 });

  const vinte = f.ag20.slice(0, 20);
  const r6ok = await driver.close({
    payload: {
      id: comandoIdDoAgendamento(f.empresa, [...vinte].sort()[0]),
      idempotencyKey: 'p-6-20',
      clienteId: f.cliente,
      agendamentoId: vinte[0],
      agendamentoIds: vinte,
      data: '2026-12-20',
      hora: '10:25'
    },
    preview: previewServico(f, 1000, 20),
    unidadeOrigemId: f.u1
  });
  assert.equal(r6ok.idempotent, false);
  resultados.push({ caso: 6, erro21: erro6, vinculos: await driver.contarVinculos() });

  // Caso 7: venda avulsa não cria linha em checkout_agendamentos_046
  const antes7 = await driver.contarVinculos();
  const r7 = await driver.close({
    payload: { id: randomUUID(), idempotencyKey: 'p-7-avulsa', clienteId: f.cliente, data: '2026-12-20', hora: '10:30' },
    preview: previewServico(f, 1000),
    unidadeOrigemId: f.u1
  });
  assert.equal(r7.idempotent, false);
  assert.equal(await driver.contarVinculos(), antes7);
  resultados.push({ caso: 7, vinculos: await driver.contarVinculos() });

  // Caso 8: BUG-25 — atendimento de 30/11 fechado em 20/12 grava comandos.data=2026-12-20 e assinatura_usos.data=2026-11-30
  const cmdNov1Id = comandoIdDoAgendamento(f.empresa, f.agNov1);
  const usoNovPayload = [{
    assinaturaId: f.assinatura,
    servicoId: f.servico,
    profissionalId: f.prof,
    precoUnitarioCentavos: 0,
    cicloInicio: '2026-11-01',
    tipo: 'coberto',
    consomeUso: true,
    valorTabelaCentavos: 1000,
    valorCobradoCentavos: 0,
    acao: null,
    motivos: []
  }];
  const r8 = await driver.closeAssinatura({
    payload: { id: cmdNov1Id, idempotencyKey: 'p-8-nov1', clienteId: f.cliente, agendamentoId: f.agNov1, data: '2026-12-20', hora: '11:00' },
    preview: previewServico(f, 0),
    usos: usoNovPayload,
    unidadeOrigemId: f.u1
  });
  assert.equal(r8.idempotent, false);
  const datas8 = await driver.datasComandaEUso(cmdNov1Id);
  assert.deepEqual(datas8, { dataComanda: '2026-12-20', dataUso: '2026-11-30', cicloInicio: '2026-11-01' });
  resultados.push({ caso: 8, datas: datas8, vinculos: await driver.contarVinculos() });

  // Caso 9: BUG-14 — cota esgotada no ciclo de novembro (limite_por_ciclo = 1) falha atomicamente com 409 ASSINATURA_REGRA_ALTERADA
  let erro9 = null;
  try {
    await driver.closeAssinatura({
      payload: {
        id: comandoIdDoAgendamento(f.empresa, f.agNov2),
        idempotencyKey: 'p-9-nov2',
        clienteId: f.cliente,
        agendamentoId: f.agNov2,
        data: '2026-12-20',
        hora: '11:05'
      },
      preview: previewServico(f, 0),
      usos: usoNovPayload,
      unidadeOrigemId: f.u1
    });
  } catch (err) {
    erro9 = { code: err.code, statusCode: err.statusCode };
  }
  assert.deepEqual(erro9, { code: 'ASSINATURA_REGRA_ALTERADA', statusCode: 409 });
  assert.equal(await repo.temComandaDoAgendamento(f.agNov2), false);
  resultados.push({ caso: 9, erro: erro9, vinculos: await driver.contarVinculos() });

  // Caso 10: P0002 (item da comanda divergente do uso no ciclo livre de dezembro) -> 409 ASSINATURA_USO_SEM_ITEM sem resíduo
  let erro10 = null;
  try {
    await driver.closeAssinatura({
      payload: { id: randomUUID(), idempotencyKey: 'p-10-p0002', clienteId: f.cliente, data: '2026-12-20', hora: '11:10' },
      preview: previewServico(f, 1000),
      usos: [{ ...usoNovPayload[0], cicloInicio: '2026-12-01', precoUnitarioCentavos: 0 }],
      unidadeOrigemId: f.u1
    });
  } catch (err) {
    erro10 = { code: err.code, statusCode: err.statusCode };
  }
  assert.deepEqual(erro10, { code: 'ASSINATURA_USO_SEM_ITEM', statusCode: 409 });
  resultados.push({ caso: 10, erro: erro10, vinculos: await driver.contarVinculos() });

  return resultados;
}

before(() => {
  pool = new Pool(opcoesPoolPostgres(process.env.DATABASE_URL));
});

after(async () => {
  restaurarPrototipoReal();
  if (pool) await pool.end();
});

test('D-141 PG17 × memoryBackend: 10 casos idênticos de paridade + via transacional pg, via PostgREST e REPEATABLE READ', async () => {
  // 1) Execução em PostgreSQL 17 real (alternando via transacional pg e via PostgREST .rpc)
  restaurarPrototipoReal();
  const fPg = criarIdsCenarios();
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('insert into public.empresas(id,nome) values($1,$2)', [fPg.empresa, 'Paridade PG17 046']);
    await c.query('insert into public.unidades(id,empresa_id,nome) values($1,$2,$3),($4,$5,$6)', [fPg.u1, fPg.empresa, 'U1', fPg.u2, fPg.empresa, 'U2']);
    await c.query('insert into public.app_users(id,email,nome) values($1,$2,$3)', [fPg.ator, `pg17-${fPg.ator}@example.invalid`, 'Ator PG17']);
    await c.query("insert into public.empresa_memberships(id,empresa_id,user_id,role) values($1,$2,$3,'admin')", [fPg.membership, fPg.empresa, fPg.ator]);
    await c.query('insert into public.clientes(id,empresa_id,nome) values($1,$2,$3)', [fPg.cliente, fPg.empresa, 'Cli PG17']);
    await c.query('insert into public.servicos(id,empresa_id,nome,valor_centavos) values($1,$2,$3,1000)', [fPg.servico, fPg.empresa, 'Corte PG17']);
    await c.query('insert into public.profissionais(id,empresa_id,nome) values($1,$2,$3)', [fPg.prof, fPg.empresa, 'Prof PG17']);
    await c.query("insert into public.assinatura_planos(id,empresa_id,nome,preco_centavos,comissao_regra) values($1,$2,'Mensal',9500,'tabela')", [fPg.plano, fPg.empresa]);
    await c.query('insert into public.assinatura_plano_itens(empresa_id,plano_id,servico_id,limite_por_ciclo) values($1,$2,$3,1)', [fPg.empresa, fPg.plano, fPg.servico]);
    await c.query("insert into public.assinaturas(id,empresa_id,cliente_id,plano_id,inicio,status) values($1,$2,$3,$4,'2026-11-01','ativa')",
      [fPg.assinatura, fPg.empresa, fPg.cliente, fPg.plano]);
    await c.query(`insert into public.assinatura_cobrancas(empresa_id,assinatura_id,ciclo_inicio,vencimento,valor_centavos,estado,pago_em)
      values($1,$2,'2026-11-01','2026-11-01',9500,'paga','2026-11-01'),($1,$2,'2026-12-01','2026-12-01',9500,'paga','2026-12-01')`,
      [fPg.empresa, fPg.assinatura]);

    await c.query('insert into public.agendamentos(id,empresa_id,unidade_id,cliente_id,profissional_id,servico_id,data,horario) values($1,$2,$3,$4,$5,$6,$7,$8)',
      [fPg.agSingle, fPg.empresa, fPg.u1, fPg.cliente, fPg.prof, fPg.servico, '2026-12-20', '09:00']);
    await c.query('insert into public.agendamentos(id,empresa_id,unidade_id,cliente_id,profissional_id,servico_id,data,horario) values($1,$2,$3,$4,$5,$6,$7,$8)',
      [fPg.agNov1, fPg.empresa, fPg.u1, fPg.cliente, fPg.prof, fPg.servico, '2026-11-30', '09:00']);
    await c.query('insert into public.agendamentos(id,empresa_id,unidade_id,cliente_id,profissional_id,servico_id,data,horario) values($1,$2,$3,$4,$5,$6,$7,$8)',
      [fPg.agNov2, fPg.empresa, fPg.u1, fPg.cliente, fPg.prof, fPg.servico, '2026-11-30', '10:00']);
    await c.query('insert into public.agendamentos(id,empresa_id,unidade_id,cliente_id,profissional_id,servico_id,data,horario) values($1,$2,$3,$4,$5,$6,$7,$8)',
      [fPg.agU2, fPg.empresa, fPg.u2, fPg.cliente, fPg.prof, fPg.servico, '2026-12-20', '10:00']);
    for (let i = 0; i < fPg.ag20.length; i += 1) {
      const hh = String(8 + Math.floor(i / 4)).padStart(2, '0');
      const mm = String((i % 4) * 15).padStart(2, '0');
      await c.query('insert into public.agendamentos(id,empresa_id,unidade_id,cliente_id,profissional_id,servico_id,data,horario,duracao_min) values($1,$2,$3,$4,$5,$6,$7,$8,15)',
        [fPg.ag20[i], fPg.empresa, fPg.u1, fPg.cliente, fPg.prof, fPg.servico, '2026-12-19', `${hh}:${mm}`]);
    }
    await c.query('commit');
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }

  const repoPg = new SupabaseRepository(fPg.empresa);
  repoPg.supabase = criarStubSupabaseSobrePg(pool);
  let toggleTx = false;
  const comOuSemTx = async fn => {
    toggleTx = !toggleTx;
    if (!toggleTx) return fn(undefined); // via PostgREST .rpc
    const client = await pool.connect();
    try {
      await client.query('begin');
      const out = await fn(client);
      await client.query('commit');
      return out;
    } catch (err) {
      await client.query('rollback');
      throw err;
    } finally {
      client.release();
    }
  };

  const resPg17 = await rodarDezCasosDeParidade({
    f: fPg,
    repo: repoPg,
    close: ({ payload, preview, unidadeOrigemId }) => comOuSemTx(transactionClient =>
      repoPg.saveCheckoutClose({ payload, resolved: payload, preview, autoria: { actorId: fPg.ator }, transactionClient, unidadeOrigemId })
    ),
    closeAssinatura: ({ payload, preview, usos, unidadeOrigemId }) => comOuSemTx(transactionClient =>
      repoPg.saveCheckoutCloseAssinatura({ payload, resolved: payload, preview, autoria: { actorId: fPg.ator }, usos, transactionClient, unidadeOrigemId })
    ),
    estornar: async comandoId => {
      const todayRow = await pool.query('select current_date::text as d');
      return repoPg.estornarComanda(
        comandoId,
        { idempotencyKey: 'est-pg17', tipo: 'total', motivoCodigo: 'erro_lancamento', motivo: 'Paridade 046', data: todayRow.rows[0].d },
        fPg.ator
      );
    },
    contarVinculos: async () => Number((await pool.query('select count(*) as n from public.checkout_agendamentos_046 where empresa_id=$1', [fPg.empresa])).rows[0].n),
    datasComandaEUso: async comandoId => {
      const r = await pool.query(
        `select c.data::text as "dataComanda", u.data::text as "dataUso", u.ciclo_inicio::text as "cicloInicio"
         from public.comandos c join public.assinatura_usos u on u.comando_id = c.id where c.id = $1`,
        [comandoId]
      );
      return r.rows[0];
    }
  });

  // Prova adicional PG17 real: REPEATABLE READ em transação pg dispara 0A000 -> traduzido para ASSINATURA_REQUER_READ_COMMITTED (500)
  const rrClient = await pool.connect();
  try {
    await rrClient.query('begin isolation level repeatable read');
    await assert.rejects(
      () => repoPg.saveCheckoutCloseAssinatura({
        payload: { id: randomUUID(), idempotencyKey: 'rr-pg17', clienteId: fPg.cliente, data: '2026-12-20', hora: '12:00' },
        resolved: {},
        preview: previewServico(fPg, 0),
        autoria: { actorId: fPg.ator },
        usos: [],
        transactionClient: rrClient,
        unidadeOrigemId: fPg.u1
      }),
      err => err.code === 'ASSINATURA_REQUER_READ_COMMITTED' && [undefined, 500].includes(err.statusCode)
    );
  } finally {
    await rrClient.query('rollback');
    rrClient.release();
  }

  // 2) Execução dos MESMOS 10 casos no memoryBackend
  const fMem = criarIdsCenarios();
  setIdentityStore(createMemoryIdentityStore({
    empresas: [{ id: fMem.empresa, ativo: true }],
    unidades: [{ id: fMem.u1, empresa_id: fMem.empresa, ativo: true }, { id: fMem.u2, empresa_id: fMem.empresa, ativo: true }],
    app_users: [{ id: fMem.ator, ativo: true }],
    empresa_memberships: [{ id: fMem.membership, empresa_id: fMem.empresa, user_id: fMem.ator, role: 'admin', status: 'ativo' }],
    membership_units: []
  }));
  const dbMem = installMemoryBackend({
    empresas: [{ id: fMem.empresa, nome: 'Paridade Mem 046', ativo: true }],
    unidades: [{ id: fMem.u1, empresa_id: fMem.empresa, ativo: true }, { id: fMem.u2, empresa_id: fMem.empresa, ativo: true }],
    clientes: [{ id: fMem.cliente, empresa_id: fMem.empresa, nome: 'Cli Mem' }],
    servicos: [{ id: fMem.servico, empresa_id: fMem.empresa, nome: 'Corte Mem', valor_centavos: 1000 }],
    profissionais: [{ id: fMem.prof, empresa_id: fMem.empresa, nome: 'Prof Mem' }],
    assinatura_planos: [{ id: fMem.plano, empresa_id: fMem.empresa, nome: 'Mensal', preco_centavos: 9500, periodicidade: 'mensal', comissao_regra: 'tabela' }],
    assinatura_plano_itens: [{ id: randomUUID(), empresa_id: fMem.empresa, plano_id: fMem.plano, servico_id: fMem.servico, limite_por_ciclo: 1, intervalo_min_dias: null }],
    assinaturas: [{ id: fMem.assinatura, empresa_id: fMem.empresa, cliente_id: fMem.cliente, plano_id: fMem.plano, inicio: '2026-11-01', status: 'ativa' }],
    assinatura_cobrancas: [
      { id: randomUUID(), empresa_id: fMem.empresa, assinatura_id: fMem.assinatura, ciclo_inicio: '2026-11-01', vencimento: '2026-11-01', valor_centavos: 9500, estado: 'paga', pago_em: '2026-11-01' },
      { id: randomUUID(), empresa_id: fMem.empresa, assinatura_id: fMem.assinatura, ciclo_inicio: '2026-12-01', vencimento: '2026-12-01', valor_centavos: 9500, estado: 'paga', pago_em: '2026-12-01' }
    ],
    agendamentos: [
      { id: fMem.agSingle, empresa_id: fMem.empresa, unidade_id: fMem.u1, cliente_id: fMem.cliente, profissional_id: fMem.prof, servico_id: fMem.servico, data: '2026-12-20', horario: '09:00' },
      { id: fMem.agNov1, empresa_id: fMem.empresa, unidade_id: fMem.u1, cliente_id: fMem.cliente, profissional_id: fMem.prof, servico_id: fMem.servico, data: '2026-11-30', horario: '09:00' },
      { id: fMem.agNov2, empresa_id: fMem.empresa, unidade_id: fMem.u1, cliente_id: fMem.cliente, profissional_id: fMem.prof, servico_id: fMem.servico, data: '2026-11-30', horario: '10:00' },
      { id: fMem.agU2, empresa_id: fMem.empresa, unidade_id: fMem.u2, cliente_id: fMem.cliente, profissional_id: fMem.prof, servico_id: fMem.servico, data: '2026-12-20', horario: '10:00' },
      ...fMem.ag20.map((id, i) => ({
        id,
        empresa_id: fMem.empresa,
        unidade_id: fMem.u1,
        cliente_id: fMem.cliente,
        profissional_id: fMem.prof,
        servico_id: fMem.servico,
        data: '2026-12-19',
        horario: `${String(8 + Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`
      }))
    ]
  });

  const repoMem = new SupabaseRepository(fMem.empresa);
  const resMem = await rodarDezCasosDeParidade({
    f: fMem,
    repo: repoMem,
    close: ({ payload, preview, unidadeOrigemId }) =>
      repoMem.saveCheckoutClose({ payload, resolved: payload, preview, autoria: { actorId: fMem.ator }, unidadeOrigemId }),
    closeAssinatura: ({ payload, preview, usos, unidadeOrigemId }) =>
      repoMem.saveCheckoutCloseAssinatura({ payload, resolved: payload, preview, autoria: { actorId: fMem.ator }, usos, unidadeOrigemId }),
    estornar: comandoId => repoMem.estornarComanda(
      comandoId,
      { idempotencyKey: 'est-mem', tipo: 'total', motivoCodigo: 'erro_lancamento', motivo: 'Paridade 046', data: new Date().toISOString().slice(0, 10) },
      fMem.ator
    ),
    contarVinculos: async () => dbMem.checkout_agendamentos_046.filter(x => x.empresa_id === fMem.empresa).length,
    datasComandaEUso: async comandoId => {
      const cmd = dbMem.comandos.find(x => x.id === comandoId);
      const uso = dbMem.assinatura_usos.find(x => x.comando_id === comandoId);
      return { dataComanda: cmd.data, dataUso: uso.data, cicloInicio: uso.ciclo_inicio };
    }
  });

  // Paridade estrita banco PostgreSQL 17 === memoryBackend nos 10 casos
  assert.equal(resPg17.length, 10);
  assert.deepEqual(resMem, resPg17);
  restaurarPrototipoReal();
});

// D-146: crédito, fiado e troco no fechamento, por HTTP, com as RPCs e travas do PostgreSQL. O mesmo roteiro
// roda em memória e os resultados têm de ser iguais.
async function comApi(store, f, roteiro) {
  const { app } = require('../src/app');
  setIdentityStore(createMemoryIdentityStore({
    app_users: [{ id: f.ator, ativo: true }], empresas: [{ id: f.empresa, nome: 'Carteira', ativo: true }],
    unidades: [f.u1, f.u2].map(id => ({ id, empresa_id: f.empresa, nome: id, ativo: true })),
    empresa_memberships: [{ id: f.membership, empresa_id: f.empresa, user_id: f.ator, role: 'admin', status: 'ativo' }]
  }));
  setAuthProvider({ async getUser() { return { id: f.ator }; } });
  configurarFluxoFinanceiro(app, { store });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const post = async (rota, body, unidade = f.u1) => {
    const r = await fetch(base + rota, { method: 'POST', body: JSON.stringify(body),
      headers: { authorization: 'Bearer h.ator.s', 'content-type': 'application/json', 'x-unidade-id': unidade } });
    const json = await r.json();
    return { status: r.status, code: json.error?.code, data: json.data, raw: JSON.stringify(json) };
  };
  try { return await roteiro(post); }
  finally {
    await new Promise(resolve => server.close(resolve));
    delete app.locals.onda05;
    delete app.locals.saasBusiness;
    setIdentityStore(null);
    setAuthProvider(null);
  }
}

const contar = respostas => respostas.reduce((o, r) => {
  const k = [r.status, r.code].filter(Boolean).join(' ');
  return { ...o, [k]: (o[k] || 0) + 1 };
}, {});

async function roteiroDaCarteira(f, store, linhas) {
  const saida = {};
  const estado = async cliente => {
    const conta = (await linhas('clientes', { id: cliente }))[0];
    const comandas = await linhas('comandos', { cliente_id: cliente });
    const ids = comandas.map(c => c.id);
    const deles = async (tabela, campo) => (await linhas(tabela)).filter(l => ids.includes(l[campo]));
    const soma = (lista, campo) => lista.reduce((t, l) => t + Number(l[campo]), 0);
    return { credito: Number(conta.wallet_balance_cents), divida: Number(conta.debt_balance_cents), comandas: comandas.length,
      ledger: soma(await linhas('client_wallet_ledger', { cliente_id: cliente }), 'amount_cents'),
      vendido: soma(comandas, 'total_recebido_centavos'), pagamentos: soma(await deles('comando_pagamentos', 'comando_id'), 'valor_centavos'),
      estornos: (await deles('comanda_estornos', 'comando_id')).length };
  };
  await comApi(store, f, async post => {
    const fechar = (cliente, { pago = 0, carteira = null, key = randomUUID(), unidade, ajustePreco } = {}) => post('/checkout/close', { idempotencyKey: key, clienteId: cliente,
      itens: [{ tipo: 'servico', servicoId: f.servico, profissionalId: f.prof, ...(ajustePreco ? { ajustePreco } : {}) }], payments: pago ? [{ formaCode: 'pix', valorCentavos: pago }] : [], carteira }, unidade);
    const depositar = async (cliente, valorCentavos) => {
      const r = await post(`/contas/cliente/${cliente}/creditos`, { valorCentavos, formaCode: 'pix', motivo: 'Crédito de teste', idempotencyKey: randomUUID() });
      assert.equal(r.status, 201, r.raw);
    };
    const estornar = (id, extra = {}) => post(`/comandas/${id}/estorno`, { tipo: 'total', motivoCodigo: 'erro_lancamento', motivo: 'Estorno de teste', idempotencyKey: randomUUID(), ...extra });
    const oito = fn => Promise.all(Array.from({ length: 8 }, (_, i) => fn(i)));
    const [disputa, limite, volta, misto, gasto, preco] = f.clientes;

    // Oito comandas disputam o mesmo crédito.
    await depositar(disputa, 1000);
    saida.credito = [contar(await oito(() => fechar(disputa, { carteira: { resgateCentavos: 1000 } }))), await estado(disputa)];

    // Oito comandas fiadas em duas unidades: o limite de R$ 25 é da empresa inteira.
    saida.fiado = [contar(await oito(i => fechar(limite, { carteira: { fiadoCentavos: 1000 }, unidade: i % 2 ? f.u2 : f.u1 }))), await estado(limite)];

    // Oito pessoas mudam o limite do mesmo cliente (D-151): uma grava, as outras são avisadas, e a dívida fica igual.
    saida.limite = [contar(await oito(i => post(`/contas/cliente/${limite}/limite-fiado`, { limiteCentavos: 100 * (i + 1), versaoLimite: 0 }, i % 2 ? f.u2 : f.u1))),
      (await estado(limite)).divida, (await linhas('domain_events', { event_type: 'carteira.limite_fiado_alterado' })).length];

    // Partes iguais em dinheiro, crédito e fiado: fechar repetido e estornar repetido, ao mesmo tempo, têm um efeito.
    await depositar(volta, 400);
    const key = randomUUID();
    const pedido = { pago: 300, carteira: { resgateCentavos: 400, fiadoCentavos: 300 }, key };
    const fechadas = await oito(() => fechar(volta, pedido));
    const ids = new Set(fechadas.filter(r => r.status === 201).map(r => r.data.saved.comandoId));
    assert.equal(ids.size, 1, fechadas.map(r => r.raw).join('\n'));
    const antes = await estado(volta);
    const chave = randomUUID();
    const estornos = await oito(() => estornar([...ids][0], { idempotencyKey: chave }));
    assert.deepEqual(estornos.map(r => r.status).sort(), [200, 200, 200, 200, 200, 200, 200, 201], estornos.map(r => r.raw).join('\n'));
    const { cashbackJaUsadoCentavos, ...carteira } = estornos.find(r => r.status === 201).data.carteira;
    saida.estorno = [antes, carteira, await estado(volta)];
    assert.equal((await estornar([...ids][0])).status, 409, 'não há mais o que estornar');

    // Fechar, estornar e receber o mesmo cliente ao mesmo tempo, em ordens diferentes: ninguém trava ninguém.
    // Fiado só sem crédito (D-153): duas ficam fiadas antes do depósito e duas usam o crédito depois.
    const fiadas = await Promise.all([1, 2].map(() => fechar(misto, { pago: 500, carteira: { fiadoCentavos: 500 } })));
    await depositar(misto, 5000);
    assert.equal((await fechar(misto, { pago: 500, carteira: { fiadoCentavos: 500 } })).code, 'CREDITO_DISPONIVEL');
    const abertas = [...fiadas, ...await Promise.all([1, 2].map(() => fechar(misto, { pago: 500, carteira: { resgateCentavos: 500 } })))];
    assert.deepEqual(contar(abertas), { 201: 4 }, abertas.map(r => r.raw).join('\n'));
    const juntos = await Promise.all(abertas.flatMap(r => [estornar(r.data.saved.comandoId), fechar(misto, { pago: 1000, carteira: { trocoCentavos: 100, trocoFormaCode: 'pix' } })]));
    assert.deepEqual(contar(juntos), { 201: 8 }, juntos.map(r => r.raw).join('\n'));
    saida.misto = await estado(misto);

    // Cashback já gasto (D-148): oito pedidos do mesmo estorno descontam uma vez do crédito que restou.
    await store.transaction(tx => require('../src/repositories/Onda05Repository').savePricingRule(tx, { empresa_id: f.empresa, unidade_id: f.u1 },
      { eligible_scope: 'off_peak_service', cashback_type: 'fixed', cashback_value_cents_or_bps: 100, min_margin_floor_bps: 0 }));
    const gerou = (await fechar(gasto, { pago: 1000 })).data.saved.comandoId;
    const cb = await post('/contas/checkout/ecossistema', { comandoId: gerou, clienteId: gasto, idempotencyKey: randomUUID() });
    assert.equal(cb.data?.cashback?.cashback_cents, '100', cb.raw);
    assert.equal((await fechar(gasto, { pago: 900, carteira: { resgateCentavos: 100 } })).status, 201);
    await depositar(gasto, 1000);
    const chaveGasto = randomUUID();
    const descontos = await oito(() => estornar(gerou, { idempotencyKey: chaveGasto }));
    assert.deepEqual(descontos.map(r => r.status).sort(), [200, 200, 200, 200, 200, 200, 200, 201], descontos.map(r => r.raw).join('\n'));
    assert.deepEqual([...new Set(descontos.map(r => r.data.carteira.cashbackDescontadoCentavos))], [100]);
    saida.gasto = await estado(gasto);

    // Preço combinado e cortesia (D-150): gravam o valor efetivo, guardam o de tabela e estornam só o que entrou.
    saida.preco = [];
    for (const [ajustePreco, pago] of [[{ tipo: 'combinado', valorCentavos: 700 }, 700], [{ tipo: 'cortesia' }, 0]]) {
      const r = await fechar(preco, { ajustePreco, pago });
      assert.equal(r.status, 201, r.raw);
      const id = r.data.saved.comandoId;
      const [item] = await linhas('comando_itens', { comando_id: id });
      const [comando] = await linhas('comandos', { id });
      const e = await estornar(id);
      assert.equal(e.status, 201, e.raw);
      saida.preco.push([item.preco_unitario_centavos, comando.snapshot.preview.itens[0].precoTabelaCentavos, comando.snapshot.preview.itens[0].ajustePreco.tipo,
        comando.actor_id === f.ator, (await linhas('comando_pagamentos', { comando_id: id })).length]);
    }
    saida.preco.push(await estado(preco));
  });
  return saida;
}

// O limite cai (D-151) enquanto uma comanda fiada espera a trava: vale o limite novo, não o que a prévia leu.
async function limiteBaixaDuranteAComanda(f, q) {
  const cliente = f.clientes[5];
  await comApi(new PostgresFlowStore(pool), f, async post => {
    const fiar = () => post('/checkout/close', { idempotencyKey: randomUUID(), clienteId: cliente, payments: [],
      itens: [{ tipo: 'servico', servicoId: f.servico, profissionalId: f.prof }], carteira: { fiadoCentavos: 1000 } });
    const divida = async () => Number((await q('select debt_balance_cents from public.clientes where id=$1', [cliente])).rows[0].debt_balance_cents);
    const gestao = await pool.connect();
    try {
      await gestao.query('begin');
      await gestao.query('update public.clientes set credit_limit_cents=500 where id=$1', [cliente]);
      const comanda = fiar();
      const pid = gestao.processID;
      for (let i = 0; ; i++) {
        const { rows } = await q('select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid]);
        if (rows.length) break;
        assert.ok(i < 500, 'a comanda precisa esperar a trava do limite');
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      await gestao.query('commit');
      const r = await comanda;
      assert.equal(r.code, 'CREDIT_LIMIT_EXCEEDED', r.raw);
      assert.equal(await divida(), 0);
    } finally { await gestao.query('rollback'); gestao.release(); }

    // Pela API, na ordem que calhar: ou a comanda entra antes, ou é recusada. Depois da redução, mais nenhuma.
    assert.equal((await post(`/contas/cliente/${cliente}/limite-fiado`, { limiteCentavos: 1000, versaoLimite: 0 })).status, 200);
    const [venda, reducao] = await Promise.all([fiar(), post(`/contas/cliente/${cliente}/limite-fiado`, { limiteCentavos: 500, versaoLimite: 1 })]);
    assert.equal(reducao.status, 200, reducao.raw);
    assert.ok(venda.status === 201 || venda.code === 'CREDIT_LIMIT_EXCEEDED', venda.raw);
    assert.equal(await divida(), venda.status === 201 ? 1000 : 0);
    assert.equal((await fiar()).code, 'CREDIT_LIMIT_EXCEEDED');
  });
}

const cenarioDaCarteira = () => ({ empresa: randomUUID(), u1: randomUUID(), u2: randomUUID(), ator: randomUUID(), membership: randomUUID(),
  servico: randomUUID(), prof: randomUUID(), clientes: Array.from({ length: 6 }, () => randomUUID()) });

test('D-146 PG17 × memória: carteira no fechamento e no estorno, com oito pedidos ao mesmo tempo', async () => {
  restaurarPrototipoReal();
  const f = cenarioDaCarteira();
  const q = (sql, vals) => pool.query(sql, vals);
  await q('insert into public.empresas(id,nome) values($1,$2)', [f.empresa, 'Carteira PG']);
  for (const u of [f.u1, f.u2]) await q('insert into public.unidades(id,empresa_id,nome) values($1,$2,$3)', [u, f.empresa, u]);
  await q('insert into public.app_users(id,email,nome) values($1,$2,$3)', [f.ator, `carteira-${f.ator}@example.invalid`, 'Ator']);
  await q("insert into public.empresa_memberships(id,empresa_id,user_id,role) values($1,$2,$3,'admin')", [f.membership, f.empresa, f.ator]);
  await q('insert into public.servicos(id,empresa_id,nome,valor_centavos) values($1,$2,$3,1000)', [f.servico, f.empresa, 'Corte']);
  await q('insert into public.profissionais(id,empresa_id,nome) values($1,$2,$3)', [f.prof, f.empresa, 'Prof']);
  await q("insert into public.formas_pagamento(empresa_id,code,label) values($1,'pix','Pix')", [f.empresa]);
  for (const c of f.clientes) await q('insert into public.clientes(id,empresa_id,nome,credit_limit_cents) values($1,$2,$3,2500)', [c, f.empresa, 'Cliente']);

  const real = getSupabase();
  const originais = { from: real.from, rpc: real.rpc };
  Object.assign(real, criarStubSupabaseSobrePg(pool));
  let noBanco;
  try {
    noBanco = await roteiroDaCarteira(f, new PostgresFlowStore(pool), async (tabela, filtro = {}) => {
      const extra = Object.keys(filtro).map((k, i) => ` and ${k} = $${i + 2}`).join('');
      return (await q(`select * from public.${tabela} where empresa_id = $1${extra}`, [f.empresa, ...Object.values(filtro)])).rows;
    });
    await limiteBaixaDuranteAComanda(f, q);
  } finally { Object.assign(real, originais); }

  const m = cenarioDaCarteira();
  const base = {
    empresas: [{ id: m.empresa, nome: 'Carteira memória', ativo: true }],
    unidades: [m.u1, m.u2].map(id => ({ id, empresa_id: m.empresa, nome: id, ativo: true })),
    clientes: m.clientes.map(id => ({ id, empresa_id: m.empresa, nome: 'Cliente', wallet_balance_cents: '0', debt_balance_cents: '0', credit_limit_cents: '2500' })),
    servicos: [{ id: m.servico, empresa_id: m.empresa, nome: 'Corte', valor_centavos: 1000, ativo: true }],
    profissionais: [{ id: m.prof, empresa_id: m.empresa, nome: 'Prof', ativo: true }],
    formas_pagamento: [{ empresa_id: m.empresa, code: 'pix', label: 'Pix', ativo: true }]
  };
  const db = installMemoryBackend(structuredClone(base));
  const store = new MemoryFlowStore(structuredClone(base));
  const emMemoria = await roteiroDaCarteira(m, store, async (tabela, filtro = {}) =>
    ((['clientes', 'client_wallet_ledger', 'domain_events'].includes(tabela) ? store.state : db)[tabela] || [])
      .filter(l => l.empresa_id === m.empresa && Object.entries(filtro).every(([k, v]) => l[k] === v)));
  restaurarPrototipoReal();

  assert.deepEqual(noBanco.credito, [{ 201: 1, '422 INSUFFICIENT_WALLET_BALANCE': 7 },
    { credito: 0, divida: 0, comandas: 1, ledger: 0, vendido: 1000, pagamentos: 1000, estornos: 0 }]);
  assert.deepEqual(noBanco.fiado, [{ 201: 2, '422 CREDIT_LIMIT_EXCEEDED': 6 },
    { credito: 0, divida: 2000, comandas: 2, ledger: -2000, vendido: 2000, pagamentos: 2000, estornos: 0 }]);
  assert.deepEqual(noBanco.limite, [{ 200: 1, '409 LIMITE_JA_MUDOU': 7 }, 2000, 1]);
  assert.deepEqual(noBanco.estorno[1], { dinheiroDevolvidoCentavos: 300, creditoDevolvidoCentavos: 400, fiadoCanceladoCentavos: 300,
    fiadoPagoViraCreditoCentavos: 0, cashbackCanceladoCentavos: 0, cashbackDescontadoCentavos: 0 });
  assert.deepEqual([noBanco.estorno[2].credito, noBanco.estorno[2].divida, noBanco.estorno[2].estornos], [400, 0, 1]);
  assert.deepEqual([noBanco.misto.credito, noBanco.misto.divida, noBanco.misto.comandas, noBanco.misto.estornos], [5400, 0, 8, 4]);
  assert.deepEqual([noBanco.gasto.credito, noBanco.gasto.divida, noBanco.gasto.ledger, noBanco.gasto.estornos], [900, 0, 900, 1]);
  assert.deepEqual(noBanco.preco, [[700, 1000, 'combinado', true, 1], [0, 1000, 'cortesia', true, 0],
    { credito: 0, divida: 0, comandas: 2, ledger: 0, vendido: 700, pagamentos: 700, estornos: 2 }]);
  assert.deepEqual(emMemoria, noBanco);
});

test('repositório no PG17: leitura e gravação por id ficam na empresa do repositório', async () => {
  restaurarPrototipoReal();
  const q = (sql, vals) => pool.query(sql, vals);
  const criar = async nome => {
    const e = Object.fromEntries(['empresa', 'cliente', 'prof', 'servico', 'agenda', 'comanda', 'pagamento'].map(k => [k, randomUUID()]));
    await q('insert into public.empresas(id,nome) values($1,$2)', [e.empresa, nome]);
    await q('insert into public.clientes(id,empresa_id,nome) values($1,$2,$3)', [e.cliente, e.empresa, 'Cliente']);
    await q('insert into public.profissionais(id,empresa_id,nome) values($1,$2,$3)', [e.prof, e.empresa, 'Prof']);
    await q('insert into public.servicos(id,empresa_id,nome,valor_centavos) values($1,$2,$3,1000)', [e.servico, e.empresa, 'Corte']);
    await q("insert into public.formas_pagamento(empresa_id,code,label) values($1,'pix','Pix')", [e.empresa]);
    await q(`insert into public.agendamentos(id,empresa_id,cliente_id,profissional_id,servico_id,data,horario,duracao_min,status)
      values($1,$2,$3,$4,$5,'2026-12-28','10:00',30,'agendado')`, [e.agenda, e.empresa, e.cliente, e.prof, e.servico]);
    await q("insert into public.comandos(id,empresa_id,data,status) values($1,$2,'2026-12-28','fechado')", [e.comanda, e.empresa]);
    await q("insert into public.comando_pagamentos(id,empresa_id,comando_id,forma_code,valor_centavos) values($1,$2,$3,'pix',1000)", [e.pagamento, e.empresa, e.comanda]);
    const repo = new SupabaseRepository(e.empresa);
    repo.supabase = criarStubSupabaseSobrePg(pool);
    return { ...e, repo };
  };
  const a = await criar('Empresa A');
  const b = await criar('Empresa B');
  const fotografia = async e => (await q(`select
    (select to_jsonb(t) from public.clientes t where id=$2) cliente, (select to_jsonb(t) from public.profissionais t where id=$3) prof,
    (select to_jsonb(t) from public.agendamentos t where id=$4) agenda, (select to_jsonb(t) from public.formas_pagamento t where empresa_id=$1) forma`,
  [e.empresa, e.cliente, e.prof, e.agenda])).rows[0];
  const semLinha = { code: 'PGRST116' };
  const patchAgenda = { status: 'confirmado' };
  const atendimento = { cliente_id: a.cliente, profissional_id: a.prof };

  // B conhece os ids de A, mas não lê nem grava nada dela.
  const antes = await fotografia(a);
  for (const [tabela, id] of [['clientes', a.cliente], ['profissionais', a.prof], ['agendamentos', a.agenda], ['comandos', a.comanda]]) {
    assert.equal(await b.repo.getByIdScoped(tabela, id), null, tabela);
  }
  assert.deepEqual(await b.repo.listPagamentosDasComandas([a.comanda]), []);
  assert.deepEqual(await b.repo.listDasComandas('comando_pagamentos', [a.comanda]), []);
  await assert.rejects(b.repo.updateScoped('clientes', a.cliente, { nome: 'Trocado' }), semLinha);
  await assert.rejects(b.repo.updateScoped('profissionais', a.prof, { nome: 'Trocado' }), semLinha);
  assert.equal(await b.repo.atualizarStatusSe('agendamentos', a.agenda, ['agendado'], patchAgenda), null);
  assert.equal(await b.repo.atualizarStatusAgendamentoSe(a.agenda, ['agendado'], patchAgenda, atendimento), null);
  await b.repo.deleteScoped('clientes', a.cliente);
  await b.repo.updateFormaPagamento('pix', { label: 'Pix da B' });
  assert.deepEqual(await fotografia(a), antes);

  // Os mesmos métodos funcionam na própria empresa.
  assert.equal((await a.repo.getByIdScoped('clientes', a.cliente)).id, a.cliente);
  assert.deepEqual((await a.repo.listPagamentosDasComandas([a.comanda])).map(p => p.id), [a.pagamento]);
  assert.deepEqual((await a.repo.listDasComandas('comando_pagamentos', [a.comanda])).map(p => p.id), [a.pagamento]);
  assert.equal((await a.repo.updateScoped('clientes', a.cliente, { nome: 'Novo nome' })).nome, 'Novo nome');
  assert.equal((await a.repo.atualizarStatusSe('agendamentos', a.agenda, ['agendado'], patchAgenda)).status, 'confirmado');
  assert.equal((await a.repo.atualizarStatusAgendamentoSe(a.agenda, ['confirmado'], { status: 'agendado' }, atendimento)).status, 'agendado');
  assert.equal((await fotografia(b)).forma.label, 'Pix da B');
  const avulso = randomUUID();
  await q("insert into public.clientes(id,empresa_id,nome) values($1,$2,'Avulso')", [avulso, a.empresa]);
  await a.repo.deleteScoped('clientes', avulso);
  assert.equal(await a.repo.getByIdScoped('clientes', avulso), null);
});

test('P0 #324 PG17: identificar on checkout, rollback e corrida por um mesmo horário', async () => {
  restaurarPrototipoReal();
  const f = cenarioDaCarteira();
  const q = (sql, vals) => pool.query(sql, vals);
  await q('insert into public.empresas(id,nome) values($1,$2)', [f.empresa, 'Identificação PG']);
  for (const u of [f.u1, f.u2]) await q('insert into public.unidades(id,empresa_id,nome) values($1,$2,$3)', [u, f.empresa, u]);
  await q('insert into public.app_users(id,email,nome) values($1,$2,$3)', [f.ator, `identificacao-${f.ator}@example.invalid`, 'Ator']);
  await q("insert into public.empresa_memberships(id,empresa_id,user_id,role) values($1,$2,$3,'admin')", [f.membership, f.empresa, f.ator]);
  await q('insert into public.servicos(id,empresa_id,nome,valor_centavos) values($1,$2,$3,1000)', [f.servico, f.empresa, 'Corte']);
  await q('insert into public.profissionais(id,empresa_id,nome) values($1,$2,$3)', [f.prof, f.empresa, 'Prof']);
  await q("insert into public.formas_pagamento(empresa_id,code,label) values($1,'pix','Pix')", [f.empresa]);
  for (const c of f.clientes.slice(0, 2)) await q('insert into public.clientes(id,empresa_id,nome,credit_limit_cents) values($1,$2,$3,2500)', [c, f.empresa, 'Cliente']);
  const ag = { id: randomUUID(), status: 'confirmado', profissional_id: f.prof, unidade_id: f.u1, servico_id: f.servico, data: '2026-07-15', horario: '09:00:00' };
  await q("insert into public.agendamentos(id,empresa_id,unidade_id,profissional_id,servico_id,data,horario,status) values($1,$2,$3,$4,$5,$6,$7,$8)",
    [ag.id, f.empresa, ag.unidade_id, ag.profissional_id, ag.servico_id, ag.data, ag.horario, ag.status]);
  const consultar = async () => (await q('select cliente_id,status from public.agendamentos where id=$1', [ag.id])).rows[0];
  const store = new PostgresFlowStore(pool);
  const repo = new SupabaseRepository(f.empresa);
  // Falha na transação deve reverter a identificação e seu evento.
  await assert.rejects(store.transaction(async tx => {
    await repo.identificarClienteNoCheckout({ clienteId: f.clientes[0], ag }, { actorId: f.ator }, tx.client);
    throw new Error('rollback 324');
  }), /rollback 324/);
  assert.deepEqual(await consultar(), { cliente_id: null, status: ag.status });
  assert.equal((await q('select id from public.agendamento_eventos where agendamento_id=$1', [ag.id])).rows.length, 0);

  const real = getSupabase();
  const originais = { from: real.from, rpc: real.rpc };
  Object.assign(real, criarStubSupabaseSobrePg(pool));
  try {
    await comApi(store, f, async post => {
      for (const c of f.clientes.slice(0,2)) {
        const r = await post(`/contas/cliente/${c}/creditos`, { valorCentavos: 1000, formaCode: 'pix', motivo: 'Crédito teste', idempotencyKey: randomUUID() });
        assert.equal(r.status, 201, r.raw);
      }
      const pedidos = f.clientes.slice(0,2).map(clienteId => ({ clienteId, agendamentoId: ag.id, idempotencyKey: randomUUID(),
        itens: [{ tipo: 'servico', servicoId: f.servico, profissionalId: f.prof }], payments: [], carteira: { resgateCentavos: 1000 } }));
      const previa = await post('/checkout/preview', pedidos[0]);
      assert.equal(previa.status, 200, previa.raw);
      assert.equal((await consultar()).cliente_id, null);
      const respostas = await Promise.all(pedidos.map(p => post('/checkout/close', p)));
      assert.equal(respostas.filter(r => r.status === 201).length, 1, respostas.map(r => r.raw).join('\n'));
      const i = respostas.findIndex(r => r.status === 201);
      assert.equal(respostas[i].data.vinculoAgenda.aplicado, true);
      assert.deepEqual(await consultar(), { cliente_id: pedidos[i].clienteId, status: 'concluido' });
      const repetiu = await post('/checkout/close', pedidos[i]);
      assert.equal(repetiu.status, 201, repetiu.raw);
      assert.equal(repetiu.data.saved.comandoId, respostas[i].data.saved.comandoId);
      const vinculadas = await q('select comando_id from public.checkout_agendamentos_046 where empresa_id=$1 and agendamento_id=$2', [f.empresa, ag.id]);
      assert.deepEqual(vinculadas.rows.map(x => x.comando_id), [respostas[i].data.saved.comandoId]);
      assert.equal((await q('select id from public.comandos where empresa_id=$1', [f.empresa])).rows.length, 1);
      assert.equal((await q("select id from public.agendamento_eventos where agendamento_id=$1 and tipo='cliente_identificado'", [ag.id])).rows.length, 1);
      const saldos = await q('select id, wallet_balance_cents from public.clientes where empresa_id=$1', [f.empresa]);
      assert.equal(Number(saldos.rows.find(c => c.id === pedidos[i].clienteId).wallet_balance_cents), 0);
      assert.equal(Number(saldos.rows.find(c => c.id === pedidos[1-i].clienteId).wallet_balance_cents), 1000);

      // #327: real PG17, identificação antecipada e alteração com prova; fechamento antigo deve recusar.
      const ag2 = { ...ag, id: randomUUID(), horario: '10:00:00' };
      await q("insert into public.agendamentos(id,empresa_id,unidade_id,profissional_id,servico_id,data,horario,status) values($1,$2,$3,$4,$5,$6,$7,$8)",
        [ag2.id, f.empresa, ag2.unidade_id, ag2.profissional_id, ag2.servico_id, ag2.data, ag2.horario, ag2.status]);
      const rota = `/agenda/${ag2.id}/identificar-cliente`;
      const [c1,c2] = f.clientes;
      const primeira = { clienteId: c1, anteriorId: null, eventoId: null, chave: randomUUID() };
      const ident = await post(rota, primeira);
      assert.equal(ident.status, 200, ident.raw);
      const replayIdent = await post(rota, primeira);
      assert.equal(replayIdent.data.eventoId, ident.data.eventoId);
      const troca = await post(rota, { clienteId: c2, anteriorId: c1, eventoId: ident.data.eventoId, chave: randomUUID() });
      assert.equal(troca.status, 200, troca.raw);
      const raw = (await q('select cliente_id,status from public.agendamentos where id=$1', [ag2.id])).rows[0];
      assert.deepEqual(raw, { cliente_id: c2, status: 'confirmado' });
      await assert.rejects(store.transaction(tx => repo.conferirClienteVinculadoNoCheckout({ clienteId: c1, agendamentoId: ag2.id }, tx.client)), e => e.code === 'AGENDAMENTO_CLIENTE_ALTERADO');
      const venda2 = { clienteId: c2, agendamentoId: ag2.id, idempotencyKey: randomUUID(), itens: [{ tipo: 'servico', servicoId: f.servico, profissionalId: f.prof }], payments: [{ formaCode: 'pix', valorCentavos: 1000 }] };
      const fechou2 = await post('/checkout/close', venda2);
      assert.equal(fechou2.status, 201, fechou2.raw);
      assert.equal((await post('/checkout/close', venda2)).data.saved.comandoId, fechou2.data.saved.comandoId);
      assert.equal((await post(rota, { clienteId: null, anteriorId: c2, eventoId: troca.data.eventoId, chave: randomUUID() })).status, 409);

      // Corrida real: a venda já leu o titular A, mas outra transação muda para B antes da RPC.
      const ag3 = { ...ag, id: randomUUID(), horario: '11:00:00' };
      await q("insert into public.agendamentos(id,empresa_id,unidade_id,profissional_id,servico_id,data,horario,status) values($1,$2,$3,$4,$5,$6,$7,$8)", [ag3.id, f.empresa, ag3.unidade_id, ag3.profissional_id, ag3.servico_id, ag3.data, ag3.horario, ag3.status]);
      const inicial3 = await post(`/agenda/${ag3.id}/identificar-cliente`, { clienteId: c1, anteriorId: null, eventoId: null, chave: randomUUID() });
      assert.equal(inicial3.status, 200, inicial3.raw);
      let liberarTroca, mudou, guardou;
      const esperaTroca = new Promise(resolve => { liberarTroca = resolve; });
      const jaMudou = new Promise(resolve => { mudou = resolve; });
      const chegouNaTrava = new Promise(resolve => { guardou = resolve; });
      const originalGuarda = SupabaseRepository.prototype.conferirClienteVinculadoNoCheckout;
      SupabaseRepository.prototype.conferirClienteVinculadoNoCheckout = function (payload, ...args) {
        if (payload.agendamentoId === ag3.id) guardou();
        return originalGuarda.call(this, payload, ...args);
      };
      try {
        const trocando = store.transaction(async tx => {
          await repo.identificarClienteNoCheckout({ clienteId: c2, ag: ag3, rascunho: { anteriorId: c1, eventoId: inicial3.data.eventoId, chave: randomUUID() } }, { actorId: f.ator }, tx.client);
          mudou(); await esperaTroca;
        });
        await Promise.race([jaMudou, trocando]);
        const vendaAntiga = post('/checkout/close', { ...venda2, clienteId: c1, agendamentoId: ag3.id, idempotencyKey: randomUUID() });
        try { assert.equal(await Promise.race([chegouNaTrava.then(() => 'trava'), vendaAntiga.then(() => 'resposta')]), 'trava', 'venda leu A e chegou à trava antes de B confirmar'); }
        finally { liberarTroca(); }
        await trocando;
        const recusada = await vendaAntiga;
        assert.equal(recusada.status, 409, recusada.raw);
        assert.equal(recusada.code, 'AGENDAMENTO_CLIENTE_ALTERADO');
        assert.equal((await q('select comando_id from public.checkout_agendamentos_046 where empresa_id=$1 and agendamento_id=$2', [f.empresa, ag3.id])).rows.length, 0);
        assert.equal((await q('select cliente_id from public.agendamentos where id=$1', [ag3.id])).rows[0].cliente_id, c2);
      } finally { liberarTroca(); SupabaseRepository.prototype.conferirClienteVinculadoNoCheckout = originalGuarda; }


    });
  } finally { Object.assign(real, originais); }
});

test('P0 #324 PG17: mesma chave em dois envios ao mesmo tempo devolve a mesma venda, sem erro falso', async () => {
  restaurarPrototipoReal();
  const f = cenarioDaCarteira();
  const q = (sql, vals) => pool.query(sql, vals);
  await q('insert into public.empresas(id,nome) values($1,$2)', [f.empresa, 'Mesma chave PG']);
  for (const u of [f.u1, f.u2]) await q('insert into public.unidades(id,empresa_id,nome) values($1,$2,$3)', [u, f.empresa, u]);
  await q('insert into public.app_users(id,email,nome) values($1,$2,$3)', [f.ator, `mesma-chave-${f.ator}@example.invalid`, 'Ator']);
  await q("insert into public.empresa_memberships(id,empresa_id,user_id,role) values($1,$2,$3,'admin')", [f.membership, f.empresa, f.ator]);
  await q('insert into public.servicos(id,empresa_id,nome,valor_centavos) values($1,$2,$3,1000)', [f.servico, f.empresa, 'Corte']);
  await q('insert into public.profissionais(id,empresa_id,nome) values($1,$2,$3)', [f.prof, f.empresa, 'Prof']);
  await q("insert into public.formas_pagamento(empresa_id,code,label) values($1,'pix','Pix')", [f.empresa]);
  const clienteId = f.clientes[0];
  await q('insert into public.clientes(id,empresa_id,nome,credit_limit_cents) values($1,$2,$3,2500)', [clienteId, f.empresa, 'Cliente']);
  const agId = randomUUID();
  await q("insert into public.agendamentos(id,empresa_id,unidade_id,profissional_id,servico_id,data,horario,status) values($1,$2,$3,$4,$5,'2026-07-15','09:00:00','confirmado')",
    [agId, f.empresa, f.u1, f.prof, f.servico]);
  const store = new PostgresFlowStore(pool);
  const real = getSupabase();
  const originais = { from: real.from, rpc: real.rpc };
  Object.assign(real, criarStubSupabaseSobrePg(pool));
  try {
    await comApi(store, f, async post => {
      const r = await post(`/contas/cliente/${clienteId}/creditos`, { valorCentavos: 1000, formaCode: 'pix', motivo: 'Crédito teste', idempotencyKey: randomUUID() });
      assert.equal(r.status, 201, r.raw);
      const pedido = { clienteId, agendamentoId: agId, idempotencyKey: randomUUID(),
        itens: [{ tipo: 'servico', servicoId: f.servico, profissionalId: f.prof }], payments: [], carteira: { resgateCentavos: 1000 } };
      // Resposta perdida + retomada: os dois envios passam da conferência inicial antes de o primeiro gravar.
      const trava = await pool.connect();
      let respostas;
      try {
        await trava.query('begin');
        await trava.query('select id from public.agendamentos where id=$1 for update', [agId]);
        const envios = [post('/checkout/close', pedido), post('/checkout/close', pedido)];
        for (let i = 0; i < 200; i++) {
          const { rows } = await q("select count(*)::int n from pg_stat_activity where wait_event_type='Lock' and query ilike '%agendamentos%for update%'");
          if (rows[0].n >= 2) break;
          await new Promise(res => setTimeout(res, 25));
        }
        await trava.query('rollback');
        respostas = await Promise.all(envios);
      } finally { trava.release(); }
      assert.deepEqual(respostas.map(x => x.status), [201, 201], respostas.map(x => x.raw).join('\n'));
      assert.equal(respostas[0].data.saved.comandoId, respostas[1].data.saved.comandoId);
      assert.equal((await q('select id from public.comandos where empresa_id=$1', [f.empresa])).rows.length, 1);
      const saldo = await q('select wallet_balance_cents from public.clientes where id=$1', [clienteId]);
      assert.equal(Number(saldo.rows[0].wallet_balance_cents), 0);
    });
  } finally { Object.assign(real, originais); }
});
