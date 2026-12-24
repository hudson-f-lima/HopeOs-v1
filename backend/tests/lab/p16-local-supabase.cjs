// Lab opt-in, disposable; never runs production or the required test suite.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { randomUUID, randomBytes } = require('node:crypto');
const { once } = require('node:events');
function guard(ok,label) { if(!ok) throw Error('LAB_GUARD: '+label); }
(async()=>{
  guard(process.env.KORTEX_TEST_DB_DISPOSABLE==='1','disposable flag');
  const lab=fs.realpathSync(process.env.LAB_ROOT), status=fs.realpathSync(process.env.LAB_STATUS_FILE);
  guard(path.basename(lab).startsWith('hope-p16.')&&status===path.join(lab,'status.env')&&fs.existsSync(path.join(lab,'supabase','config.json')),'isolated status file');
  const f={};
  for(const line of fs.readFileSync(status,'utf8').split(/\r?\n/)){
    const m=/^(API_URL|DB_URL|ANON_KEY|SERVICE_ROLE_KEY|PUBLISHABLE_KEY|SECRET_KEY)="([^"\r\n]+)"$/.exec(line);
    if(m){guard(!Object.hasOwn(f,m[1]),'duplicate variable');f[m[1]]=m[2];}
  }
  let api,db;
  try{api=new URL(f.API_URL);db=new URL(f.DB_URL);}catch{throw Error('LAB_GUARD: endpoints missing');}
  const local=u=>['127.0.0.1','localhost','[::1]'].includes(u.hostname)&&!u.search&&!u.hash;
  guard(local(api)&&api.protocol==='http:'&&api.port==='54321'&&api.pathname==='/'&&!api.username&&!api.password,'local API only');
  guard(local(db)&&['postgresql:','postgres:'].includes(db.protocol)&&db.port==='54322'&&db.pathname==='/postgres'&&db.username==='postgres'&&db.password==='postgres','local PG only');
  const sk=f.SERVICE_ROLE_KEY||f.SECRET_KEY, pk=f.PUBLISHABLE_KEY||f.ANON_KEY;
  guard(sk&&pk&&sk!==pk,'separate generated keys');
  const {offlineEnv}=await import('../../../scripts/run-offline-gate.mjs');
  Object.assign(process.env,offlineEnv({}),{NODE_ENV:'test',PORT:'3399',CORS_ORIGIN:'http://127.0.0.1:5599',APP_PUBLIC_URL:'http://127.0.0.1:5599/index.html',SUPABASE_URL:api.origin,DATABASE_URL:db.href,
    SUPABASE_SECRET_KEY:sk,SUPABASE_SERVICE_ROLE_KEY:'',SUPABASE_PUBLISHABLE_KEY:pk,LEMBRETES_INTERVALO_MS:'0',PUBLIC_BOOKING_LINKS:'',API_ACCESS_TOKEN:'',APP_TIMEZONE:'America/Sao_Paulo'});
  const {createClient}=require('@supabase/supabase-js'),{Pool}=require('pg');
  const {opcoesPoolPostgres}=require('../../src/db/postgresPool'), {app}=require('../../src/app'), {iniciarServidor}=require('../../src/server');
  const clock=require('../../src/config/clock');
  const policy={auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}};
  const svc=createClient(api.origin,sk,policy);
  const pub=jwt=>createClient(api.origin,pk,{...policy,...(jwt?{global:{headers:{Authorization:'Bearer '+jwt}}}:{})});
  const pool=new Pool(opcoesPoolPostgres(db.href)), query=async(sql,args)=>(await pool.query(sql,args)).rows;
  let server,base,browser;
  try{
    const [{version,dia,db:dbname}]=await query("select current_setting('server_version_num')::int version,current_date::text dia,current_database() db");
    guard(Math.trunc(version/10000)===17&&dbname==='postgres','PG17 local');
    console.log('PG version:',version);
    clock.definirRelogio(()=>new Date(dia+'T12:00:00-03:00'));
    server=iniciarServidor();await once(server,'listening');
    assert.equal(app.locals.onda05.store.constructor.name,'PostgresFlowStore');
    base='http://127.0.0.1:'+server.address().port+'/api';
    async function http(route,body,token,empresa,unidade){
      const r=await fetch(base+route,{method:body?'POST':'GET',headers:{
        ...(token?{authorization:'Bearer '+token}:{}),...(empresa?{'x-empresa-id':empresa}:{}),...(unidade?{'x-unidade-id':unidade}:{}),...(body?{'content-type':'application/json'}:{})},
        body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(15000)});
      return {status:r.status,json:await r.json()};
    }
    const ok=(r,status,label)=>{assert.equal(r.status,status,label+' '+(r.json.error?.code||''));assert.equal(r.json.ok,true,label);return r.json.data;};
    async function seed(label){
      const empresa=randomUUID(),unidade=randomUUID(),prof=randomUUID(),servico=randomUUID(),email=randomUUID()+'@example.invalid',password=randomBytes(24).toString('hex');
      const {data,error}=await svc.auth.admin.createUser({email,password,email_confirm:true,user_metadata:{nome:'Lab '+label},app_metadata:{hopeos_privacy:{versao:'2026-11-10',aceito_em:new Date().toISOString()}}});
      assert.ok(!error&&data.user?.id,'local auth createUser');const actor=data.user.id;
      assert.deepEqual(await query('select id from public.app_users where id=$1',[actor]),[{id:actor}]);
      const c=await pool.connect();
      try{
        await c.query('begin');
        await c.query('insert into public.empresas(id,nome,telefone) values($1,$2,$3)',[empresa,'Lab '+label,'11999990000']);
        await c.query('insert into public.unidades(id,empresa_id,nome) values($1,$2,$3)',[unidade,empresa,'Lab unidade']);
        await c.query("insert into public.empresa_memberships(empresa_id,user_id,role) values($1,$2,'admin')",[empresa,actor]);
        await c.query('insert into public.profissionais(id,empresa_id,nome,escala_publicada_em,escala_publicada_por) values($1,$2,$3,now(),$4)',[prof,empresa,'Lab prof',actor]);
        await c.query('insert into public.servicos(id,empresa_id,nome,valor_centavos,comissao_pct) values($1,$2,$3,1000,50)',[servico,empresa,'Lab corte']);
        await c.query('insert into public.profissional_servicos(empresa_id,profissional_id,servico_id) values($1,$2,$3)',[empresa,prof,servico]);
        await c.query("insert into public.formas_pagamento(empresa_id,code,label,taxa_pct,taxa_fixa_centavos,dias_recebimento,ativo) values($1,'pix','Pix',0,0,0,true)",[empresa]);
        // Onboarding deriva dados e escala reais (013); não desviar da tela.
        await c.query("insert into public.disponibilidade_semanal(empresa_id,unidade_id,profissional_id,dia_semana,inicio,fim,created_by) select $1,$2,null,d,'09:00','18:00',$3 from generate_series(0,6) d",[empresa,unidade,actor]);
        await c.query("insert into public.disponibilidade_semanal(empresa_id,unidade_id,profissional_id,dia_semana,inicio,fim,created_by) select $1,$2,$3,d,'09:00','18:00',$4 from generate_series(0,6) d",[empresa,unidade,prof,actor]);
        await c.query('insert into public.no_show_governance_policies(empresa_id,unidade_id) values($1,$2)',[empresa,unidade]);
        await c.query('commit');
      }catch(e){await c.query('rollback');throw e;}finally{c.release();}
      const proof=await svc.from('empresas').select('id').eq('id',empresa);
      assert.deepEqual(proof.data,[{id:empresa}],'PG and PostgREST same DB');
      const login=ok(await http('/auth/login',{email,password}),200,'app real login');
      assert.equal(login.user.id,actor);assert.ok(login.access_token?.split('.').length===3);
      const token=login.access_token,call=(route,body)=>http(route,body,token,empresa,unidade);
      return {empresa,unidade,prof,servico,token,call,email,password};
    }
    const a=await seed('A'),b=await seed('B');
    const sum=(rows,key)=>rows.reduce((n,r)=>n+BigInt(r[key]),0n);
    async function journey(f){
      const cli=ok(await f.call('/clientes',{nome:'Cliente sintético'}),201,'client create');
      const ag=ok(await f.call('/agenda',{clienteId:cli.id,profissionalId:f.prof,servicoId:f.servico,data:dia,horario:'10:00'}),201,'agenda create');
      const pedido={clienteId:cli.id,agendamentoId:ag.id,idempotencyKey:'p16-lab/'+ag.id,itens:[{tipo:'servico',servicoId:f.servico,profissionalId:f.prof}],payments:[{formaCode:'pix',valorCentavos:1100}],gorjetaCentavos:100};
      const close=ok(await f.call('/checkout/close',pedido),201,'checkout'),id=close.saved.comandoId;
      assert.ok(close.vinculoAgenda?.aplicado);
      assert.deepEqual(await query('select cliente_id from public.comandos where empresa_id=$1 and id=$2',[f.empresa,id]),[{cliente_id:cli.id}]);
      assert.deepEqual(await query('select agendamento_id,unidade_id from public.checkout_agendamentos_046 where empresa_id=$1 and comando_id=$2',[f.empresa,id]),[{agendamento_id:ag.id,unidade_id:f.unidade}]);
      assert.deepEqual(await query('select status from public.agendamentos where empresa_id=$1 and id=$2',[f.empresa,ag.id]),[{status:'concluido'}]);
      const snapshot=async()=>({
        ledger:await query('select id,source_type,source_id,net_cents::text from public.professional_wallet_ledger where empresa_id=$1 and unidade_id=$2 and professional_id=$3 order by id',[f.empresa,f.unidade,f.prof]),
        caixa:await query('select id,valor_centavos::text from public.caixa_movimentos where empresa_id=$1 and comando_id=$2 order by id',[f.empresa,id]),
        itens:await query('select to_jsonb(x) item from public.comando_itens x where empresa_id=$1 and comando_id=$2 order by id',[f.empresa,id])
      });
      const before=await snapshot();assert.equal(before.itens.length,1);
      assert.ok(before.ledger.some(l=>l.source_type==='comando_item'&&l.source_id===before.itens[0].item.id&&l.net_cents==='500'));
      assert.equal(sum(before.ledger,'net_cents'),600n,'M16 before any recovery');
      assert.ok(before.caixa.some(m=>BigInt(m.valor_centavos)>0n));
      assert.equal(ok(await f.call('/checkout/close',pedido),201,'replay').saved.comandoId,id);
      const wrong=await f.call('/checkout/close',{...pedido,agendamentoId:randomUUID()});
      assert.equal(wrong.status,409);assert.equal(wrong.json.error.code,'IDEMPOTENCY_MISMATCH');
      assert.deepEqual(await snapshot(),before);
      return {id,pedido,snapshot,before};
    }
    const x=await journey(a),y=await journey(b);
    const wrong=await http('/checkout/close',x.pedido,a.token,b.empresa,b.unidade);
    assert.ok([403,404].includes(wrong.status),'cross tenant');
    const bad=await http('/relatorios/servicos-prestados?mes='+dia.slice(0,7),null,'invalid.jwt.fixture',a.empresa,a.unidade);
    assert.ok([401,403].includes(bad.status),'invalid JWT');
    assert.deepEqual(await x.snapshot(),x.before);assert.deepEqual(await y.snapshot(),y.before);
    for(const f of [a,b]){
      const r=await pub(f.token).from('no_show_governance_policies').select('empresa_id,unidade_id');
      assert.ifError(r.error);assert.deepEqual(r.data,[{empresa_id:f.empresa,unidade_id:f.unidade}]);
      for(const table of ['comandos','checkout_agendamentos_046','professional_wallet_ledger']){
        const denied=await pub(f.token).from(table).select('*').limit(1);
        assert.ok(denied.error&&!denied.data,'direct read denied: '+table);
      }
      const denied=await pub(f.token).from('no_show_governance_policies').update({deposit_pct:55}).eq('empresa_id',f.empresa);
      assert.ok(denied.error,'direct write denied');
    }
    const anon=await pub().from('no_show_governance_policies').select('id');
    assert.ok(anon.error&&!anon.data);
    assert.deepEqual(await query('select deposit_pct from public.no_show_governance_policies where empresa_id=any($1::uuid[]) order by empresa_id',[[a.empresa,b.empresa]]),[{deposit_pct:30},{deposit_pct:30}]);
    console.log('PASS Auth + PostgREST + RLS real local, 040 unchanged.');

    assert.equal(ok(await a.call('/onboarding/status'),200,'fixture onboarding').completo,true,'fixture must satisfy real setup');
    // Same real local API/DB, now through PWA and existing CSP-serving helper.
    const {chromium}=require('playwright');
    const {abrirFolha}=require('../e2e/navegacao');
    browser=await chromium.launch();
    const ctx=await browser.newContext({viewport:{width:390,height:844},timezoneId:'America/Sao_Paulo',acceptDownloads:true,serviceWorkers:'block'});
    const page=await ctx.newPage(), errors=[], outside=[];
    await ctx.route('**/*', route=>{
      const u=new URL(route.request().url());
      if(['http:','https:'].includes(u.protocol)&&!['127.0.0.1','localhost','[::1]'].includes(u.hostname)){outside.push(u.origin);return route.abort();}
      return route.continue();
    });
    await page.addInitScript(()=>{window.__labCsp=[];document.addEventListener('securitypolicyviolation',e=>window.__labCsp.push(e.violatedDirective));});
    page.on('pageerror',e=>errors.push(e.name));
    page.on('response',r=>{if(r.status()>=400)errors.push(String(r.status())+' '+new URL(r.url()).pathname);});
    await page.clock.setFixedTime(new Date(dia+'T12:00:00-03:00'));
    await page.goto('http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api');
    await page.waitForSelector('#loginScreen:not(.hidden)',{timeout:15000});
    await page.fill('#loginEmail',a.email);await page.fill('#loginSenha',a.password);
    await page.click('#btnLogin');await page.waitForSelector('#appRoot:not(.hidden)',{timeout:15000});
    await page.click('#navDashboard');await abrirFolha(page,'dinheiro');
    await page.waitForSelector('#dbCotaPartePanel:not(.hidden)',{timeout:10000});
    async function exportRows(){
      const [d]=await Promise.all([page.waitForEvent('download',{timeout:10000}),page.click('#btnExportarContador')]);
      assert.equal(d.suggestedFilename(),'servicos-prestados-'+dia.slice(0,7)+'.csv');
      const csv=fs.readFileSync(await d.path(),'utf8');
      assert.equal(csv.charCodeAt(0),0xFEFF);
      const lines=csv.trim().split('\r\n').slice(1).map(l=>l.split(';'));
      assert.ok(!lines.some(l=>l[2]===y.id),'tenant B absent in browser CSV');
      return lines.filter(l=>l[2]===x.id).map(l=>[l[1],l[7]]).sort();
    }
    assert.deepEqual(await exportRows(),[['venda','10,00']]);
    console.log('PASS browser real login and original CSV for same order.');
    const shut=ok(await a.call('/caixa/fechamentos',{data:dia,contadoDinheiroCentavos:0,idempotencyKey:'p16-caixa/'+x.id}),201,'cash close');
    assert.equal(shut.quantidadeComandas,1);assert.equal(shut.diferencaCentavos,0);
    const body={tipo:'total',idempotencyKey:'p16-estorno/'+x.id,motivoCodigo:'erro_lancamento',motivo:'Lab synthetic'};
    const est=ok(await a.call('/comandas/'+x.id+'/estorno',body),201,'reverse');
    const after=await x.snapshot();assert.deepEqual(after.itens,x.before.itens);
    assert.ok(after.caixa.some(m=>BigInt(m.valor_centavos)<0n));assert.equal(sum(after.caixa,'valor_centavos'),0n);
    assert.ok(after.ledger.some(l=>BigInt(l.net_cents)<0n));assert.equal(sum(after.ledger,'net_cents'),0n);
    for(const row of x.before.ledger)assert.ok(after.ledger.some(r=>r.id===row.id&&r.net_cents===row.net_cents));
    assert.equal(ok(await a.call('/comandas/'+x.id+'/estorno',body),200,'reverse retry').estornoId,est.estornoId);
    assert.deepEqual(await x.snapshot(),after);assert.deepEqual(await y.snapshot(),y.before);
    assert.equal((await query('select id from public.caixa_fechamentos where empresa_id=$1 and id=$2',[a.empresa,shut.id])).length,1);
    const gains=ok(await a.call('/relatorios/meus-ganhos?mes='+dia.slice(0,7)+'&profissionalId='+a.prof),200,'gains');
    const lines=gains.extrato.linhas.filter(l=>l.comandaId===x.id);
    assert.ok(lines.some(l=>l.lancamento==='venda'&&l.valorCentavos>0));assert.ok(lines.some(l=>l.lancamento==='estorno'&&l.valorCentavos<0));
    assert.equal(lines.reduce((n,l)=>n+l.valorCentavos,0),0);
    const fiscal=ok(await a.call('/relatorios/servicos-prestados?mes='+dia.slice(0,7)),200,'fiscal report');
    assert.deepEqual(fiscal.linhas.filter(l=>l.comandaId===x.id).map(l=>[l.lancamento,l.valorCentavos]).sort(),[['estorno',-1000],['venda',1000]]);

    assert.deepEqual(await exportRows(),[['estorno',"'\u002d10,00"],['venda','10,00']]);
    assert.deepEqual(errors,[],'browser HTTP/runtime errors');
    assert.deepEqual(await page.evaluate(()=>window.__labCsp),[],'CSP violations');
    assert.deepEqual(outside,[],'external origin attempts (blocked by lab)');
    await browser.close();browser=null;
    console.log('PASS browser reversal CSV, same API/PG, CSP and runtime.');

    // Additional A2 exists in same company; restricted reception only belongs to A1.
    const unit2=randomUUID(),member=randomUUID(),email=randomUUID()+'@example.invalid',password=randomBytes(24).toString('hex');
    const auth=await svc.auth.admin.createUser({email,password,email_confirm:true,user_metadata:{nome:'Lab recepção'}});
    assert.ok(!auth.error&&auth.data.user?.id);
    await query('insert into public.unidades(id,empresa_id,nome) values($1,$2,$3)',[unit2,a.empresa,'Lab A2']);
    await query('insert into public.no_show_governance_policies(empresa_id,unidade_id) values($1,$2)',[a.empresa,unit2]);
    await query("insert into public.empresa_memberships(id,empresa_id,user_id,role) values($1,$2,$3,'recepcao')",[member,a.empresa,auth.data.user.id]);
    await query('insert into public.membership_units(membership_id,unit_id) values($1,$2)',[member,a.unidade]);
    const restricted=ok(await http('/auth/login',{email,password}),200,'restricted real login');
    const allow=await http('/agenda?data='+dia,null,restricted.access_token,a.empresa,a.unidade);
    assert.equal(allow.status,200);
    const refuse=await http('/agenda?data='+dia,null,restricted.access_token,a.empresa,unit2);
    assert.ok([403,404].includes(refuse.status),'same-tenant unauthorized unit denied');
    const direct=await pub(restricted.access_token).from('no_show_governance_policies').select('empresa_id,unidade_id');
    assert.ifError(direct.error);assert.deepEqual(direct.data,[{empresa_id:a.empresa,unidade_id:a.unidade}]);
    console.log('PASS same-tenant A1/A2 HTTP+RLS negative control.');
    console.log('PASS P1.6 local same order + real browser CSV.');
  }finally{
    if(browser)await browser.close();
    if(server?.listening)await new Promise(resolve=>server.close(resolve));
    clock.definirRelogio();await pool.end();
  }
})().catch(e=>{console.error('LAB_FAIL',e.code||e.name,String(e.message||'').replace(/(Bearer|postgres(?:ql)?:\/\/|sb_secret_)[^\s]+/gi,'[redacted]').slice(0,500),String(e.stack||'').split('\n').find(x=>x.includes('p16-local-supabase.cjs'))||'');process.exitCode=1;});
