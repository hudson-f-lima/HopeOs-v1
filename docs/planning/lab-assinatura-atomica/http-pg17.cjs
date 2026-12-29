// LAB ONLY — adaptador de PostgREST sobre PG17 local descartável. Não é gate de produção.
// Executar do diretório raiz. A RPC foi previamente carregada do SQL DRAFT no cluster recém-criado.
if (process.env.KORTEX_TEST_DB_DISPOSABLE !== '1') throw new Error('Somente laboratório descartável');
process.env.SUPABASE_URL='https://example.invalid';
process.env.SUPABASE_SECRET_KEY='lab-placeholder';
process.env.API_ACCESS_TOKEN='lab-placeholder';
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {setAuthProvider}=require('../../../backend/src/auth/provider');
const {createMemoryIdentityStore,setIdentityStore}=require('../../../backend/src/auth/identityStore');
const {getSupabase}=require('../../../backend/src/db/supabaseClient');
const {createAppError}=require('../../../backend/src/errors');
const clock=require('../../../backend/src/config/clock');
const {app}=require('../../../backend/src/app');
const pool=new Pool({host:'127.0.0.1',port:55441,user:'postgres',database:'postgres',options:'-c statement_timeout=5000'});
const ids=Object.fromEntries(['e','other','unit','actor','gestor','prof','otherActor','plan','fail','parallel','sem','future','forbidden','foreign','hidden','lost','missing'].map(k=>[k,randomUUID()]));
const q=(sql,args=[])=>pool.query(sql,args);
const user=(actor,empresa,role)=>({id:randomUUID(),empresa_id:empresa,user_id:actor,role,status:'ativo'});
const tables=new Set(['assinaturas','assinatura_planos','assinatura_plano_itens','assinatura_plano_profissionais','profissionais','clientes','assinatura_cobrancas','assinatura_usos','assinatura_usos_estornos','formas_pagamento','unidades','empresas']);
const rpcArgs=['p_empresa_id','p_cliente_id','p_plano_id','p_inicio','p_dia','p_vencimento','p_preco_esperado','p_tipo_vencimento','p_dia_vencimento','p_forma','p_observacao','p_actor_id','p_pode_fora_vitrine'];
// SQL queries are restricted to the fixture whitelist and use parameterized values.
async function serviceQuery(sql,args) {
  const c=await pool.connect();
  try { await c.query('set role service_role'); return await c.query(sql,args); }
  finally { await c.query('reset role'); c.release(); }
}
const supa=getSupabase();
supa.rpc=async (name,params)=>{
  assert.equal(name,'assinatura_vender_paga'); assert.deepEqual(Object.keys(params).sort(),rpcArgs.slice().sort());
  try {
    const r=await serviceQuery('select public.assinatura_vender_paga('+rpcArgs.map((_,i)=>'$'+(i+1)).join(',')+') as data',rpcArgs.map(k=>params[k]));
    return {data:r.rows[0].data,error:null};
  }catch(e){return {data:null,error:{code:e.code,message:e.message,details:e.detail||null}};}
};
supa.from=table=>{
  assert.ok(tables.has(table),table);
  const state={eq:{},insert:null}; const safe=k=>{assert.match(k,/^[a-z_]+$/);return k;};
  const run=async()=>{
    try{
      if(state.insert){
        const fields=Object.keys(state.insert).map(safe);
        const {rows}=await serviceQuery('insert into public.'+table+' as t('+fields.join(',')+') values('+fields.map((_,i)=>'$'+(i+1)).join(',')+') returning to_jsonb(t) data',fields.map(k=>state.insert[k]));
        return {data:rows[0].data,error:null};
      }
      const fields=Object.keys(state.eq).map(safe), vals=fields.map(k=>state.eq[k]);
      const where=fields.length?' where '+fields.map((k,i)=>k+'=$'+(i+1)).join(' and '):'';
      const {rows}=await serviceQuery('select to_jsonb(t) data from public.'+table+' t'+where,vals);
      return {data:rows.map(r=>r.data),error:null};
    }catch(e){return{data:null,error:{code:e.code,message:e.message,details:e.detail||null}};}
  };
  const b={select:()=>b,eq:(k,v)=>{state.eq[k]=v;return b;},insert:p=>{state.insert=p;return b;},range:run,single:run,order:()=>b};
  return b;
};
async function main(){
 let server;
 try{
  assert.match((await q('select version()')).rows[0].version,/PostgreSQL 17\./);
  const {e,other,unit,actor,gestor,prof,otherActor,plan}=ids;
  const actors=[actor,gestor,prof,otherActor];
  const memberships=[user(actor,e,'recepcao'),user(gestor,e,'admin'),user(prof,e,'profissional'),user(otherActor,other,'admin')];
  const units=[{id:unit,empresa_id:e,nome:'Lab',ativo:true}];
  setIdentityStore(createMemoryIdentityStore({app_users:actors.map(id=>({id,email:id+'@lab.invalid',nome:id,ativo:true})),unidades:units,empresa_memberships:memberships,membership_units:[{membership_id:memberships[0].id,unit_id:unit},{membership_id:memberships[2].id,unit_id:unit}]}));
  setAuthProvider({async getUser(token){const id=({recep:actor,gestor,prof,other:otherActor})[token.split('.')[1]];if(!id)throw createAppError('UNAUTHENTICATED','Não autorizado',401);return{id};}});
  clock.definirRelogio(()=>new Date('2026-11-16T12:00:00Z'));
  await q("insert into empresas(id,nome) values($1,'Lab A'),($2,'Lab B')",[e,other]);
  await q("insert into unidades(id,empresa_id,nome) values($1,$2,'Lab')",[unit,e]);
  for(const id of actors) await q("insert into app_users(id,nome) values($1,'Lab')",[id]);
  for(const m of memberships) await q('insert into empresa_memberships(id,empresa_id,user_id,role) values($1,$2,$3,$4)',[m.id,m.empresa_id,m.user_id,m.role]);
  for(const k of ['fail','parallel','sem','future','forbidden','foreign','hidden','lost','missing']) await q("insert into clientes(id,empresa_id,nome) values($1,$2,'Lab')",[ids[k],k==='foreign'?other:e]);
  await q("insert into assinatura_planos(id,empresa_id,nome,preco_centavos,comissao_regra) values($1,$2,'Plano lab',9490,'tabela')",[plan,e]);
  await q("insert into formas_pagamento(empresa_id,code,label,taxa_pct,taxa_fixa_centavos) values($1,'pix','Pix',1.5,10),($1,'dinheiro','Dinheiro',0,0) on conflict(empresa_id,code) do update set taxa_pct=excluded.taxa_pct,taxa_fixa_centavos=excluded.taxa_fixa_centavos,ativo=true",[e]);
  // Falha dentro do segundo INSERT, depois de a assinatura já estar inserida na transação.
  await q(`create function public.lab_atomic_http_failure() returns trigger language plpgsql as $$ begin
    if exists(select 1 from public.assinaturas a where a.id=new.assinatura_id and a.cliente_id='${ids.fail}'::uuid)
    then raise exception 'FALHA_PG_HTTP' using errcode='XX000'; end if; return new; end $$;
    create trigger lab_atomic_http_failure before insert on public.assinatura_cobrancas for each row execute function public.lab_atomic_http_failure();`);
  server=app.listen(0); await new Promise(r=>server.once('listening',r));
  const url='http://127.0.0.1:'+server.address().port+'/api/assinaturas';
  const post=async (clienteId,pagamento,token='recep',inicio)=>{
    const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer h.'+token+'.a'},body:JSON.stringify({clienteId,planoId:plan,pagamento,inicio})});
    return{status:r.status,data:await r.json()};
  };
  const counts=async id=>(await q('select count(distinct a.id)::int n,count(c.id)::int charges from assinaturas a left join assinatura_cobrancas c on a.id=c.assinatura_id where a.cliente_id=$1',[id])).rows[0];
  const paid=async id=>(await q('select c.forma,c.valor_centavos,c.comissao_regra,c.taxa_pct,c.taxa_fixa_centavos,c.regra_origem,c.created_by from assinatura_cobrancas c join assinaturas a on a.id=c.assinatura_id where a.cliente_id=$1',[id])).rows[0];
  let r=await post(ids.fail,{forma:'pix'}); assert.equal(r.status,500,JSON.stringify(r));assert.deepEqual(await counts(ids.fail),{n:0,charges:0});
  await q('drop trigger lab_atomic_http_failure on assinatura_cobrancas');
  r=await post(ids.fail,{forma:'pix'});assert.equal(r.status,201,JSON.stringify(r));assert.deepEqual(await counts(ids.fail),{n:1,charges:1});
  assert.deepEqual(await paid(ids.fail),{forma:'pix',valor_centavos:9490,comissao_regra:'tabela',taxa_pct:'1.5000',taxa_fixa_centavos:10,regra_origem:'pagamento',created_by:actor});
  assert.equal((await post(ids.fail,{forma:'dinheiro'})).status,409);assert.deepEqual(await counts(ids.fail),{n:1,charges:1});
  console.log('PASS HTTP PG17 failure rollback, retry/snapshot, duplicate refusal');
  const rpcReal=supa.rpc;
  try {
    supa.rpc=async(name,params)=>{const r=await rpcReal(name,params);assert.equal(r.error,null);return{data:null,error:{code:'XX000',message:'Resposta perdida simulada após commit'}};};
    assert.equal((await post(ids.lost,{forma:'pix'})).status,500);
  } finally {supa.rpc=rpcReal;}
  assert.deepEqual(await counts(ids.lost),{n:1,charges:1});
  assert.equal((await post(ids.lost,{forma:'dinheiro'})).status,409);
  assert.equal((await paid(ids.lost)).forma,'pix');
  try {
    supa.rpc=async()=>({data:null,error:{code:'42883',message:'RPC não instalada'}});
    const missing=await post(ids.missing,{forma:'pix'}); assert.ok(missing.status>=400);
  } finally {supa.rpc=rpcReal;}
  assert.deepEqual(await counts(ids.missing),{n:0,charges:0});
  console.log('PASS HTTP PG17 lost response after commit reconciles via 409; missing RPC fails closed 0/0');
  const rs=await Promise.all([post(ids.parallel,{forma:'pix'}),post(ids.parallel,{forma:'dinheiro'})]);
  assert.deepEqual(rs.map(r=>r.status).sort(),[201,409]);assert.deepEqual(await counts(ids.parallel),{n:1,charges:1});
  assert.equal((await paid(ids.parallel)).forma,rs[0].status===201?'pix':'dinheiro');
  console.log('PASS HTTP PG17 two concurrent requests, 1/1, winning form');
  assert.equal((await post(ids.sem)).status,201);assert.deepEqual(await counts(ids.sem),{n:1,charges:0});
  assert.equal((await post(ids.future,{forma:'pix'},'recep','2026-11-17')).status,201);assert.deepEqual(await counts(ids.future),{n:1,charges:0});
  console.log('PASS HTTP PG17 intended no-payment and future 1/0');
  const forbidden=await post(ids.forbidden,{forma:'pix'},'prof');assert.equal(forbidden.status,403);assert.equal(forbidden.data.error.code,'INSUFFICIENT_ROLE');assert.equal((await post(ids.foreign,{forma:'pix'})).status,422);
  assert.equal((await post(ids.forbidden,{forma:'pix'},'other')).status,422);
  await q('update assinatura_planos set disponivel_venda=false where id=$1',[plan]);
  assert.equal((await post(ids.hidden,{forma:'pix'})).status,403);assert.deepEqual(await counts(ids.hidden),{n:0,charges:0});
  assert.equal((await post(ids.hidden,{forma:'pix'},'gestor')).status,201);assert.deepEqual(await counts(ids.hidden),{n:1,charges:1});
  assert.deepEqual(await counts(ids.foreign),{n:0,charges:0});assert.deepEqual(await counts(ids.forbidden),{n:0,charges:0});
  console.log('PASS HTTP PG17 RBAC and tenant; authorized management only for hidden plan');
 }finally{if(server)await new Promise(r=>server.close(r));await pool.end();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
