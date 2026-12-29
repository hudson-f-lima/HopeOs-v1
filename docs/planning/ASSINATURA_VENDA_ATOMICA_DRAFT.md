# Venda inicial com pagamento — DRAFT técnico (P1)

Base: b5ff6752b7dcc5fc8640313315af5296b93dab97. Não autoriza merge, migration, deploy, ajuste de registros ou alteração de regra financeira. Complementa #329 (validação pré-INSERT); não duplica essa correção.

## Prova
HTTP contra app e banco sintético memoryBackend: POST /api/assinaturas com pix válido, falha injetada somente em persistência de assinatura_cobrancas. Resultado 500, 1 assinatura viva, 0 cobranças, repetição 409 ASSINATURA_DUPLICADA. Gate 19/20 (novo cenário RED; restantes verdes). A falha persiste mesmo validando todos os campos antes.
A rota atual faz duas chamadas PostgREST independentes (insertScoped em SupabaseRepository.js). Não há transação de venda; RPC assinatura_plano_salvar trata cadastro de plano, checkout_close_assinatura trata uso no checkout, não venda. A 022 garante unicidade de assinatura viva e cobrança por ciclo; não garante que a segunda chamada ocorra. DELETE/TRUNCATE de assinaturas e cobranças revogados de service_role. A 029 congela a regra/taxa quando paga; não admite compensar por alteração retroativa. Não existe transação aberta compartilhável entre duas chamadas REST.

## Contrato mínimo de correção
* Criar uma RPC aditiva de venda de assinatura com pagamento inicial (nome sugerido assinatura_vender_paga), SECURITY INVOKER e privilégios de EXECUTE somente service_role, sem fallback de dois INSERTs. Não altera migrations existentes. Não definir número de migration antes de conciliar fila #236/#312 etc.
* Usar somente empresa autenticada, ator da sessão, cliente/plano validado; RBAC assinatura:vender, exceção vitrine somente assinatura:gerir; nunca confiar em empresa/ator/preço recebido do browser. Triggers de referência e unicidade da 022 continuam mandando. A RPC verifica tenant, plano não arquivado/vitrine e forma ativa na mesma transação e controla concorrência; use locks de linha curtos no plano/forma (ordem determinística) e unique index existente, sem lock global.
* Reusar AssinaturaCicloEngine para calcular vencimento e primeiro ciclo, data comercial única capturada na rota. Na entrada RPC passar o vencimento calculado e a fotografia esperada dos campos de preço/tipo_vencimento/dia_vencimento, rejeitando divergência concorrente antes dos INSERTs; preço vem da linha canônica bloqueada. A 029 continua sendo autora única do snapshot taxa/comissão no banco. Não duplicar regras de vencimento/comissão em SQL; novos parâmetros são internos, não do navegador.
* Inserir assinatura e imediatamente a cobrança correspondente em uma única transação SQL, retornar ID/linha. Falha do segundo INSERT aborta ambos sem compensação. Venda sem pagamento intencional, inclusive o contrato atual de início futuro, permanece separada; não transformar ausência ou falha do pagamento em venda sem pagamento. Contrato existente para pagamento enviado junto com início futuro: forma validada, cobrança não gravada; apresentar isso explicitamente ao Owner se desejar alterar, sem mudança silenciosa nesta correção.
* Duas janelas: índice de assinatura viva escolhe um vencedor; outra requisição recebe 409, jamais duas assinaturas vivas nem duas cobranças. Constraint de ciclo único também protege a rota /pagar. Não pagar, cancelar, excluir, estornar ou completar uma assinatura já existente em retry automático: estado existente pode pertencer a criação sem pagamento ou a outro operador.
* Se retorno da RPC se perder APÓS commit, a integridade garante ambos gravados, não confirmação visual do resultado. Manter 409 no retry e permitir GET por assinaturaId escopado como reconciliação; não interpretar 409 como sucesso. Idempotência exata de intenção entre sessões exigiria chave persistida, binding de payload e resposta de operação; é uma entrega separada, sem afirmar replay idempotente neste slice. Se pós-commit carregarContexto falhar, o mesmo princípio se aplica.
* Reutilizar trilha 029 (snapshot pago), tabelas de uso/estorno e motores financeiros sem mudança; estorno de comanda devolve uso, não cancela cobrança de assinatura. Não criar movimentos de Caixa/M16, não estornar cobrança ou mover dinheiro, não inferir recebimento bancário do registro manual.
* Memória deve espelhar rollback e unicidade, incluindo simultaneidade de assinatura viva (atualmente memoryBackend só reproduz unique da cobrança; o teste precisa acrescentar esse controle para validar duas janelas). Não usar restauração de todo array em concorrência; isolar linhas da operação sintética. Não chamar DELETE real.

## Gate obrigatório em PG17 descartável e HTTP
1. Trigger sintético falha após INSERT de assinatura e antes da conclusão da cobrança: 500/rollback (0/0), remover injeção e repetir = 201 (1/1). Controle negativo na rota antiga RED.
2. Sem pagamento = 201 (1/0), preservando regra atual e acesso permitido pela tolerância; primeiro ciclo futuro não vira cobrança.
3. Duas sessões/mesma empresa mesmo cliente/plano, pagamento igual ou diferente: 201+409; 1/1. Outro cliente e outro tenant não podem ser bloqueados indevidamente; cruzar referências deve falhar sem writes.
4. Perda de resposta após commit/retry: 409, verificação de assinatura/cobrança original, sem pagamento novamente. /pagar mesmo ciclo = 409.
5. Plano arquivado/fora da vitrine, forma inativa, divergência de preço/vencimento durante venda: rejeitar antes dos INSERTs; roles recepção/gestão/profissional e anon/authenticated/tenant cruzado; RPC não exposta ao cliente.
6. Snapshot da 029 permaneceu imutável após alterar cadastro; valor em centavos canônico, vencimento igual ao engine, data São Paulo na virada; receita/relatório de assinatura, comissão, usos e estorno sem regressão. Casos com data fixa/fim de mês/regras de comissão.
7. CI Node22 + PG17 + CodeQL + auditor independente no SHA final; prova de rollback/recuperação e promoção explicitamente aprovada. Rollback do aplicativo deve evitar reintroduzir dupla gravação; preferir roll-forward, sem DROP destrutivo/alterar dados.

Status: diagnóstico HTTP RED preservado; candidata RPC e gate SQL focal agora PASS no PG17.12 descartável (ver evidência ao final). Sem integração de rota, migration, gates completos ou alteração de produção.

## RPC experimental para laboratório (NÃO É MIGRATION)
O bloco abaixo é candidato de teste somente depois de carregar shim + migrations 001–047 num PostgreSQL descartável. A aplicação ainda não invoca esta RPC. O contrato requer que a rota compute vencimentoDoCiclo/plano esperado usando o engine e aplique RBAC antes de chamar a RPC; autorização de vitrine é derivada de req.auth, não de JSON do usuário. Nenhum parâmetro define valor cobrado.

```sql
create function public.assinatura_vender_paga(
  p_empresa_id uuid, p_cliente_id uuid, p_plano_id uuid,
  p_inicio date, p_dia date, p_vencimento date, p_preco_esperado int,
  p_tipo_vencimento text, p_dia_vencimento int, p_forma text,
  p_observacao text, p_actor_id uuid, p_pode_fora_vitrine boolean
) returns jsonb
language plpgsql security invoker set search_path = pg_catalog, public as $fn$
declare
  v_plano public.assinatura_planos%rowtype;
  v_assinatura public.assinaturas%rowtype;
  v_cobranca public.assinatura_cobrancas%rowtype;
begin
  if p_inicio is null or p_dia is null or p_vencimento is null
     or p_inicio > p_dia or p_dia - p_inicio > 400 then
    raise exception 'ASSINATURA_DADOS_INVALIDOS' using errcode='22023';
  end if;
  select * into v_plano from public.assinatura_planos
    where id=p_plano_id and empresa_id=p_empresa_id for share;
  if not found or v_plano.arquivado_em is not null then
    raise exception 'ASSINATURA_PLANO_INVALIDO' using errcode='22023';
  end if;
  if v_plano.disponivel_venda is false and p_pode_fora_vitrine is distinct from true then
    raise exception 'PLANO_FORA_DE_VENDA' using errcode='42501';
  end if;
  if (v_plano.preco_centavos, v_plano.tipo_vencimento, v_plano.dia_vencimento)
     is distinct from (p_preco_esperado,p_tipo_vencimento,p_dia_vencimento) then
    raise exception 'ASSINATURA_PLANO_ALTERADO' using errcode='40001';
  end if;
  if not exists(select 1 from public.clientes where id=p_cliente_id and empresa_id=p_empresa_id) then
    raise exception 'ASSINATURA_CLIENTE_INVALIDO' using errcode='22023';
  end if;
  perform 1 from public.formas_pagamento where empresa_id=p_empresa_id and code=p_forma and ativo for share;
  if not found then raise exception 'ASSINATURA_FORMA_INVALIDA' using errcode='22023'; end if;

  insert into public.assinaturas(empresa_id,cliente_id,plano_id,status,inicio,created_by,updated_by)
    values(p_empresa_id,p_cliente_id,p_plano_id,'ativa',p_inicio,p_actor_id,p_actor_id)
    returning * into v_assinatura;
  -- 022 garante mesma empresa/ciclo único; 029 materializa a regra/taxa.
  -- Falha de qualquer espécie aborta os dois inserts.
  insert into public.assinatura_cobrancas(empresa_id,assinatura_id,ciclo_inicio,vencimento,
      valor_centavos,estado,pago_em,forma,observacao,created_by,updated_by)
    values(p_empresa_id,v_assinatura.id,p_inicio,p_vencimento,v_plano.preco_centavos,
      'paga',p_dia,p_forma,p_observacao,p_actor_id,p_actor_id)
    returning * into v_cobranca;
  return jsonb_build_object('assinatura',to_jsonb(v_assinatura),'cobrancaId',v_cobranca.id);
end $fn$;
revoke all on function public.assinatura_vender_paga(uuid,uuid,uuid,date,date,date,int,text,int,text,text,uuid,boolean) from public,anon,authenticated;
grant execute on function public.assinatura_vender_paga(uuid,uuid,uuid,date,date,date,int,text,int,text,text,uuid,boolean) to service_role;
```

### Gate focal de PostgreSQL 17 — executado PASS (laboratório)
Em banco descartável, após carregar o SQL de laboratório acima, executar o bloco integral. Gate usa fixtures sintéticas e transação revertida. Este teste sozinho não comprova concorrência; o runner complementar ao final demonstrou espera em duas sessões reais.

```sql
begin;
set local timezone='America/Sao_Paulo';
create function pg_temp.atomic_id(n int) returns uuid language sql immutable strict as $$
  select ('0a700000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
insert into public.empresas(id,nome) values(pg_temp.atomic_id(1),'Atomic lab');
insert into public.app_users(id,nome) values(pg_temp.atomic_id(2),'Operador lab');
insert into public.empresa_memberships(empresa_id,user_id,role)
  values(pg_temp.atomic_id(1),pg_temp.atomic_id(2),'admin');
insert into public.clientes(id,empresa_id,nome) values(pg_temp.atomic_id(3),pg_temp.atomic_id(1),'Cliente lab');
insert into public.assinatura_planos(id,empresa_id,nome,preco_centavos,comissao_regra)
  values(pg_temp.atomic_id(4),pg_temp.atomic_id(1),'Plano lab',9490,'tabela');
insert into public.formas_pagamento(empresa_id,code,label,taxa_pct,taxa_fixa_centavos)
  values(pg_temp.atomic_id(1),'pix','Pix lab',1.5,10)
  on conflict(empresa_id,code) do update set taxa_pct=1.5,taxa_fixa_centavos=10,ativo=true;

create function pg_temp.inject_atomic_failure() returns trigger language plpgsql as $$
begin
  if new.empresa_id=pg_temp.atomic_id(1) and current_setting('hopeos.test_fail_initial_charge',true)='yes'
  then raise exception 'FALHA_INJETADA' using errcode='P0001'; end if;
  return new;
end $$;
create trigger lab_atomic_charge_failure before insert on public.assinatura_cobrancas
  for each row execute function pg_temp.inject_atomic_failure();

set local role service_role;
do $test$
declare a uuid;
begin
  if has_function_privilege('anon','public.assinatura_vender_paga(uuid,uuid,uuid,date,date,date,int,text,int,text,text,uuid,boolean)','EXECUTE')
     or has_function_privilege('authenticated','public.assinatura_vender_paga(uuid,uuid,uuid,date,date,date,int,text,int,text,text,uuid,boolean)','EXECUTE')
  then raise exception 'RPC exposta a papel de cliente'; end if;
  perform set_config('hopeos.test_fail_initial_charge','yes',true);
  begin
    perform public.assinatura_vender_paga(pg_temp.atomic_id(1),pg_temp.atomic_id(3),pg_temp.atomic_id(4),
      date '2026-11-16',date '2026-11-16',date '2026-11-16',9490,'base_contratacao',null,'pix',null,pg_temp.atomic_id(2),false);
    raise exception 'injeção não disparou' using errcode='22000';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'FALHA_INJETADA' then raise; end if;
  end;
  if exists(select 1 from public.assinaturas where cliente_id=pg_temp.atomic_id(3))
     or exists(select 1 from public.assinatura_cobrancas where empresa_id=pg_temp.atomic_id(1)) then
    raise exception 'falha da cobrança deixou registro órfão'; end if;
  perform set_config('hopeos.test_fail_initial_charge','no',true);
  a := ((public.assinatura_vender_paga(pg_temp.atomic_id(1),pg_temp.atomic_id(3),pg_temp.atomic_id(4),
      date '2026-11-16',date '2026-11-16',date '2026-11-16',9490,'base_contratacao',null,'pix',null,pg_temp.atomic_id(2),false)
      ->'assinatura')->>'id')::uuid;
  if (select count(*) from public.assinatura_cobrancas where assinatura_id=a and estado='paga'
      and valor_centavos=9490 and ciclo_inicio=date '2026-11-16' and vencimento=date '2026-11-16'
      and comissao_regra='tabela' and taxa_pct=1.5 and taxa_fixa_centavos=10 and regra_origem='pagamento'
      and created_by=pg_temp.atomic_id(2)) <> 1 then raise exception 'snapshot ou cobrança inválida'; end if;
  begin
    perform public.assinatura_vender_paga(pg_temp.atomic_id(1),pg_temp.atomic_id(3),pg_temp.atomic_id(4),
      date '2026-11-16',date '2026-11-16',date '2026-11-16',9490,'base_contratacao',null,'pix',null,pg_temp.atomic_id(2),false);
    raise exception 'repetição aceitou nova assinatura' using errcode='22000';
  exception when unique_violation then null;
  end;
  if (select count(*) from public.assinaturas where cliente_id=pg_temp.atomic_id(3)) <> 1
     or (select count(*) from public.assinatura_cobrancas where assinatura_id=a) <> 1
  then raise exception 'repetição duplicou registro'; end if;
end $test$;
reset role;
rollback;
```

### Reprodutor HTTP RED (não incluir gate vermelho na main)

```diff
--- a/backend/tests/assinantes-gate.test.js
+++ b/backend/tests/assinantes-gate.test.js
@@ -104,6 +104,28 @@
 const test = (n, f) => tests.push({ n, f });
 const ids = {};
 
+test('ATOMIC venda com pagamento: falha de persistência da cobrança não deixa assinatura', async () => {
+  const P = require('../src/repositories/SupabaseRepository').SupabaseRepository.prototype;
+  const orig = P.insertScoped;
+  const cli = randomUUID();
+  db.clientes.push({ id: cli, empresa_id: A, nome: 'Atomic Test' });
+  P.insertScoped = async function(table, row) {
+    if (table === 'assinatura_cobrancas') throw new Error('falha injetada na persistência');
+    return orig.call(this, table, row);
+  };
+  const body = { clienteId: cli, planoId: SMART, pagamento: { forma: 'pix' } };
+  let r;
+  try { r = await request('POST', '/api/assinaturas', { token: 'h.recep.a', body }); }
+  finally { P.insertScoped = orig; }
+  assert.strictEqual(r.status, 500, r.raw);
+  const after = db.assinaturas.filter(a => a.cliente_id === cli);
+  const retry = await request('POST', '/api/assinaturas', { token: 'h.recep.a', body });
+  const cobrancas = db.assinatura_cobrancas.filter(c => after.some(a => a.id === c.assinatura_id));
+  console.log('ATOMIC rows=' + after.length + ' cobrança=' + cobrancas.length + ' retry=' + retry.status + ' ' + code(retry));
+  assert.strictEqual(after.length, 0, 'assinatura não pode sobreviver à falha de cobrança');
+  assert.strictEqual(retry.status, 201, retry.raw);
+});
+
 test('A01 vender com pagamento: em dia, ciclo de um mês a partir de hoje, valor do plano (nunca o da tela)', async () => {
   const r = await request('POST', '/api/assinaturas', { token: 'h.recep.a', body: { clienteId: CLI1, planoId: SMART, pagamento: { forma: 'pix' }, valorCentavos: 1 } });
   assert.strictEqual(r.status, 201, r.raw);
```


## Evidência PostgreSQL 17.12 — 29/12/2026

Executado duas vezes em cluster descartável local, TCP loopback 127.0.0.1:55441 (sem socket Unix); último run UTF8, shim + **46 migrations existentes** de 001 a 047 (não há arquivo 036), sem modificar lock ou migrations. A RPC candidata acima foi instalada **somente** nesse cluster e o gate focal passou integralmente. O cluster foi encerrado depois do teste.

- Gatilho de falha injetada: RPC abortou, 0 assinaturas/0 cobranças; repetição após retirar falha 1/1, cobrança 9490 centavos e snapshot correto.
- Controle negativo em PostgreSQL: duas chamadas com autocommit, segunda falha 23514; 1 assinatura/0 cobranças persistidas, reproduz a invariante quebrada do HTTP antigo.
- Duas sessões PostgreSQL independentes: primeira transação segurou INSERT, segunda esperou realmente pelo lock transactionid; commit do vencedor, perdedor 23505. Pix do vencedor preservado, dinheiro do perdedor não gravado; total 1/1.
- Replay pós-commit: 23505 (não afirma idempotência de resposta), 1/1 permanece.
- Tenant cruzado, preço desatualizado, plano fora da vitrine sem autorização e forma inativa: recusados; 0/0.
- Regra D-098/029: valor, taxa percentual e fixa originais permanecem após editar cadastro; tentativa de alterar snapshot diretamente rejeitada com 55000.
- Privilégio RPC anon/authenticated negado (gate focal executado como service_role).

Resultado focal **PASS**, não release GREEN: a rota HTTP de produção ainda não usa RPC, #329 é separado, e a homologação com Node22, RBAC ponta a ponta, cenários futuros/sem pagamento, regressão completa de checkout/estorno/financeiro, calendário/data fixa, CI, revisão cruzada e promoção continua pendente. Não foi criado PR ou migration.

### Runner de laboratório reprodutível (Node + pg já instalado)
Salvar o bloco JavaScript em arquivo temporário fora da árvore de migrations, executar no diretório raiz de uma cópia isolada do repositório. **Nunca usar banco real**, nem apontar DATABASE_URL nem sobrescrever host; porta loopback fixa. Iniciar um cluster PostgreSQL 17 limpo na porta 55441 (TCP exclusivamente, `unix_socket_directories=''` permitido onde Unix socket é bloqueado), usando `initdb -U postgres --no-locale -E UTF8 -A trust` somente no diretório descartável. Encerrar cluster ao final.

```js
const fs=require('fs'), path=require('path'), assert=require('assert/strict'),{Client}=require('pg');
const base=process.cwd();
const opts={host:'127.0.0.1',port:55441,user:'postgres',database:'postgres'};
(async()=>{const db=new Client(opts); await db.connect();
try{
  console.log((await db.query('select version()')).rows[0]);
  for(const f of ['supabase/tests/supabase_shim.sql',...fs.readdirSync(base+'/supabase/migrations').filter(f=>/^\d{3}_.*\.sql$/.test(f)).sort().map(f=>'supabase/migrations/'+f)]){
    await db.query(fs.readFileSync(path.join(base,f),'utf8')); console.log('PASS '+f);
  }
  const doc=fs.readFileSync(base+'/docs/planning/ASSINATURA_VENDA_ATOMICA_DRAFT.md','utf8');
  const blocks=[...doc.matchAll(/```sql\n([\s\S]*?)\n```/g)].map(m=>m[1]); assert.equal(blocks.length,2);
  await db.query(blocks[0]); console.log('PASS candidate RPC installed on isolated DB only');
  await db.query(blocks[1]); console.log('PASS focal PG17 gate');
  const id=n=>'0a710000-0000-4000-8000-'+String(n).padStart(12,'0');
  const e=id(1),e2=id(2),actor=id(3),plan=id(4),cli1=id(5),cli2=id(6),cli3=id(7),outsider=id(8);
  const q=(sql,a=[])=>db.query(sql,a);
  await q("insert into empresas(id,nome) values($1,'Lab A'),($2,'Lab B')",[e,e2]);
  await q("insert into app_users(id,nome) values($1,'Lab Actor')",[actor]);
  await q("insert into empresa_memberships(empresa_id,user_id,role) values($1,$2,'admin')",[e,actor]);
  await q("insert into clientes(id,empresa_id,nome) values($1,$2,'A'),($3,$2,'B'),($4,$2,'C'),($5,$6,'D')",[cli1,e,cli2,cli3,outsider,e2]);
  await q("insert into assinatura_planos(id,empresa_id,nome,preco_centavos,comissao_regra) values($1,$2,'Plano A',9490,'tabela')",[plan,e]);
  await q("insert into formas_pagamento(empresa_id,code,label,taxa_pct,taxa_fixa_centavos) values($1,'pix','Pix',1.5,10),($1,'dinheiro','Dinheiro',0,0) on conflict(empresa_id,code) do update set taxa_pct=excluded.taxa_pct,taxa_fixa_centavos=excluded.taxa_fixa_centavos,ativo=true",[e]);
  const rpc="select public.assinatura_vender_paga($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) r";
  const args=(cli,forma='pix',gestao=false,expected=9490)=>[e,cli,plan,'2026-11-16','2026-11-16','2026-11-16',expected,'base_contratacao',null,forma,null,actor,gestao];
  const counts=async(cli)=> (await q("select count(distinct a.id)::int n, count(c.id)::int charges from assinaturas a left join assinatura_cobrancas c on a.id=c.assinatura_id where a.cliente_id=$1",[cli])).rows[0];
  const c1=new Client({...opts,application_name:'atomic-window-1'}),c2=new Client({...opts,application_name:'atomic-window-2',statement_timeout:5000});
  await Promise.all([c1.connect(),c2.connect()]);
  try{
    await Promise.all([c1.query("set role service_role"),c2.query("set role service_role")]);
    // PostgreSQL negative control: two autocommit inserts previously issued by route.
    await c1.query("insert into assinaturas(empresa_id,cliente_id,plano_id,inicio) values($1,$2,$3,'2026-11-16')",[e,cli3,plan]);
    await assert.rejects(c1.query("insert into assinatura_cobrancas(empresa_id,assinatura_id,ciclo_inicio,vencimento,valor_centavos,estado,pago_em) select $1,a.id,'2026-11-16','2026-11-16',-1,'paga','2026-11-16' from assinaturas a where a.cliente_id=$2",[e,cli3]),err=>err.code==='23514');
    assert.deepEqual(await counts(cli3),{n:1,charges:0});
    console.log('PASS PG17 negative control: two commits leave 1/0 after second insert failure');
    // Hold winner transaction open. Distinct payment form determines whether loser silently overwrites.
    await c1.query('begin');
    const winner=(await c1.query(rpc,args(cli1))).rows[0].r.assinatura.id;
    const race=c2.query(rpc,args(cli1,'dinheiro')).then(r=>({r}),err=>({err}));
    let waited=false;
    for(let n=0;n<30;n++){
      const row=(await q("select wait_event_type,wait_event from pg_stat_activity where application_name='atomic-window-2'")).rows[0];
      if(row?.wait_event_type==='Lock'){waited=true;console.log('PASS second session blocked on '+row.wait_event);break;}
      await new Promise(r=>setTimeout(r,50));
    }
    assert.ok(waited,'second session did not actually wait for concurrent transaction');
    await c1.query('commit');
    const loser=await race;
    assert.equal(loser.err?.code,'23505');
    assert.deepEqual(await counts(cli1),{n:1,charges:1});
    const paid=(await q('select * from assinatura_cobrancas where assinatura_id=$1',[winner])).rows[0];
    assert.deepEqual([paid.forma,paid.valor_centavos,paid.comissao_regra,Number(paid.taxa_pct),paid.taxa_fixa_centavos,paid.regra_origem],['pix',9490,'tabela',1.5,10,'pagamento']);
    console.log('PASS two concurrent sessions, differing forms: winner 1/1, loser 23505; snapshot winner retained');
    await assert.rejects(c2.query(rpc,args(cli1)),err=>err.code==='23505');
    assert.deepEqual(await counts(cli1),{n:1,charges:1});
    console.log('PASS post-commit replay: 23505 and original 1/1 (no false idempotent success)');
    await assert.rejects(c1.query(rpc,args(outsider)),err=>err.code==='22023');
    await assert.rejects(c1.query(rpc,args(cli2,'pix',false,9491)),err=>err.code==='40001');
    await q("update assinatura_planos set disponivel_venda=false where id=$1",[plan]);
    await assert.rejects(c1.query(rpc,args(cli2)),err=>err.code==='42501');
    await q("update formas_pagamento set ativo=false where empresa_id=$1 and code='pix'",[e]);
    await assert.rejects(c1.query(rpc,args(cli2,'pix',true)),err=>err.code==='22023');
    assert.deepEqual(await counts(outsider),{n:0,charges:0});
    assert.deepEqual(await counts(cli2),{n:0,charges:0});
    console.log('PASS tenant mismatch, stale price, outside-vitrine and inactive payment form leave no rows');
    await q("update assinatura_planos set preco_centavos=12345 where id=$1",[plan]);
    await q("update formas_pagamento set taxa_pct=5,taxa_fixa_centavos=100 where empresa_id=$1 and code='pix'",[e]);
    const frozen=(await q("select valor_centavos,taxa_pct,taxa_fixa_centavos from assinatura_cobrancas where assinatura_id=$1",[winner])).rows[0];
    assert.deepEqual([frozen.valor_centavos,Number(frozen.taxa_pct),frozen.taxa_fixa_centavos],[9490,1.5,10]);
    await assert.rejects(c1.query("update assinatura_cobrancas set taxa_pct=5 where assinatura_id=$1",[winner]),err=>err.code==='55000');
    console.log('PASS 029 snapshot preserved after catalog mutation, direct overwrite rejected 55000');
  }finally{await Promise.allSettled([c1.end(),c2.end()]);}
}catch(e){ console.error(e);process.exitCode=1;} finally{await db.end();}})();

```

## Integração da candidata em branch LAB (base #329 05b6c017ae00eb8cf942ffed6505b98343b3c191)

O branch `lab/assinatura-venda-atomica-integracao` inclui a integração rota/repositório e espelho de memória, exclusivamente de laboratório. A candidata SQL segue acima (não está em supabase/migrations, não altera migrations.lock). Nesse branch a rota de contratação inicial com pagamento chama RPC sem fallback; uma ausência da RPC é uma falha, nunca cria assinatura sem cobrança. Início futuro e contratação sem pagamento seguem caminho original. Não abrir PR de produção, não mergear, não publicar esse branch.

Provas:
- HTTP/memória contra #329 exato + os dois novos testes AT01/AT02: **RED 21/22** (AT01 constatou 1/0). Candidata: **GREEN 22/22**; injeção 500 sem linhas órfãs, retry 201, repetição 409; duas janelas e venda sem pagamento/futura.
- Gates focais Node24 (não CI Node22): Assinatura Planos 17/17; Assinatura Comissão 10/10; assinatura e abertura ledger 7/7.
- HTTP real Express + repositório real via adaptador PostgREST de teste sobre PostgreSQL 17.12 local com shim e 46 migrations: `docs/planning/lab-assinatura-atomica/http-pg17.cjs`. Trigger XX000 injetado no segundo INSERT: HTTP 500 e rollback 0/0; retirar trigger, retry 201 e 1/1 com snapshot 029, preço 9490 e ator recepção; repetição 409, sem cobrar de novo.
- Resposta perdida deliberadamente após commit: HTTP 500, 1/1 preservado; retry 409 não transforma o resultado em falso sucesso ou dupla cobrança. RPC ausente simulada (42883): HTTP 500, 0/0, sem fallback.
- Duas requisições HTTP simultâneas, PIX e dinheiro: 201/409, 1/1 com forma vencedora. PG17 direto demonstrou bloqueio transactionid no segundo pedido.
- Venda intencional sem pagamento e início futuro com pagamento informado: 201, 1/0 (contrato vigente).
- Profissional autenticado com unidade: INSUFFICIENT_ROLE 403; referência de tenant cruzado: 422; recepção em plano fora de vitrine: 403; gestão: 201, 1/1.

O adaptador de teste utiliza consultas PostgreSQL reais e substitui somente o transporte PostgREST e identidade para fixtures; não equivale a prova em Supabase/PostgREST real. Nenhum dado real, migration, lock, PR, merge ou deploy. SQL está fora de migrations e test-only. Para reproduzir a integração, executar o runner acima no cluster isolado e, sem encerrar o cluster, `KORTEX_TEST_DB_DISPOSABLE=1 NODE_PATH=backend/node_modules node docs/planning/lab-assinatura-atomica/http-pg17.cjs` (usar caminho absoluto para NODE_PATH se necessário). Encerrar cluster imediatamente.

Pendências para promover: #329 integrado; nome/numeração de migration conciliado com fila, rollback/roll-forward e política de promoção aprovada; CI Node22/PG17, CodeQL, gate completo e auditoria independente do SHA final. Não liberar produção sem esses requisitos.
