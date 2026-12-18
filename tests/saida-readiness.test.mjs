import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {avaliar,classificarParidade,classificarGatePr6,validarSchema,executar} from '../scripts/check-saida-readiness.mjs';
test('matriz de prontidão nunca autoriza pagamento nem confunde evidência local com produção',()=>{
 for(const schema of ['AUSENTE','INVALIDO','VALIDADO'])for(const paridade of ['PASS','FAIL','DESCONHECIDO']){
  const r=avaliar({schema,paridade});assert.equal(r.liberacao_pagamentos,false);assert.equal(r.auto_executavel,false);assert.equal(r.producao,'NAO_VERIFICADA');
  assert.equal(r.status,schema!=='VALIDADO'||paridade==='FAIL'?'BLOQUEADO':paridade==='PASS'?'PARCIAL':'DESCONHECIDO');
 }
});
test('paridade exige o modo alvo e fixture executada; timeout, infra e gate padrão não viram PASS',()=>{
 const summary=(fail=0)=>`\n# tests 2\n# pass ${2-fail}\n# fail ${fail}\n# cancelled 0\n# skipped 0\n# todo 0\n`;
 const base={status:0,stdout:'ok 1 - D137-01 fixture\nok 2 - D137-02 [ALVO] os 4 leitores'+summary()};
 assert.equal(classificarParidade(base),'PASS');
 for(const tag of ['[CI]','[ALVO] # SKIP','[ALVO] # TODO'])assert.equal(classificarParidade({...base,stdout:base.stdout.replace('[ALVO]',tag)}),'DESCONHECIDO');
 assert.equal(classificarParidade({...base,signal:'SIGTERM'}),'DESCONHECIDO');
 assert.equal(classificarParidade({status:1,stderr:'Cannot find module secret-path'}),'DESCONHECIDO');
 const fail='ok 1 - D137-01 fixture\nnot ok 2 - D137-02 [ALVO]\ncode: ERR_ASSERTION\nL1_relatorios=4800 ≠ ledger=2900'+summary(1);
 assert.equal(classificarParidade({status:1,stdout:fail}),'FAIL');
 assert.equal(classificarParidade({status:1,stdout:fail.replace('L1_relatorios=4800 ≠ ledger=2900','503 !== 200')}),'DESCONHECIDO');
 assert.equal(classificarParidade({status:1,stdout:fail.replace('ok 1 -','not ok 1 -')}),'DESCONHECIDO');
 assert.equal(classificarParidade({...base,stdout:base.stdout.replace('# skipped 0','# skipped 1')}),'DESCONHECIDO');
});
test('lock futuro só é validado com ambos hashes, rollback e D-140; nenhum DDL é aplicado',async()=>{
 const root=await mkdtemp(join(tmpdir(),'hopeos-readiness-'));
 try{
  await mkdir(join(root,'supabase/migrations'),{recursive:true});await mkdir(join(root,'supabase/rollback'));
  const lock=join(root,'supabase/migrations.lock');await writeFile(lock,'');assert.equal(await validarSchema(root),'AUSENTE');
  const up='-- fixture up',down='-- fixture down',hash=s=>createHash('sha256').update(s).digest('hex');
  await writeFile(join(root,'supabase/migrations/045_equipe_payout_ledger.sql'),up);await writeFile(join(root,'supabase/rollback/045_down.sql'),down);
  const row=`${hash(up)}  045_equipe_payout_ledger.sql  D-140  ${hash(down)}  045_down.sql`;
  await writeFile(lock,row);assert.equal(await validarSchema(root),'VALIDADO');
  await writeFile(lock,row.replace('D-140','D-999'));assert.equal(await validarSchema(root),'INVALIDO');
  await writeFile(lock,row);await writeFile(join(root,'supabase/rollback/045_down.sql'),'adulterado');assert.equal(await validarSchema(root),'INVALIDO');
 }finally{await rm(root,{recursive:true,force:true});}
});
test('CLI rejeita force e não imprime conteúdo de exceções ou caminhos de credenciais',async()=>{
 assert.equal((await executar(['--force'])).exit,2);
 const r=await executar([], '/local/inexistente/credencial-privada');assert.equal(r.exit,3);assert.ok(!JSON.stringify(r).includes('credencial-privada'));assert.equal(r.report.liberacao_pagamentos,false);
});
test('CLI integra alvo isolado sem ler .env da origem; SHA limpo não vira aprovação de produção',async()=>{
 const {spawnSync}=await import('node:child_process');
 const root=await mkdtemp(join(tmpdir(),'hopeos-readiness-cli-'));
 try{
  await mkdir(join(root,'supabase/migrations'),{recursive:true});await mkdir(join(root,'supabase/rollback'));await mkdir(join(root,'backend/tests'),{recursive:true});
  const hash=s=>createHash('sha256').update(s).digest('hex');
  await writeFile(join(root,'supabase/migrations/045_equipe_payout_ledger.sql'),'-- up');await writeFile(join(root,'supabase/rollback/045_down.sql'),'-- down');
  await writeFile(join(root,'supabase/migrations.lock'),`${hash('-- up')} 045_equipe_payout_ledger.sql D-140 ${hash('-- down')} 045_down.sql`);
  await writeFile(join(root,'.env'),'PRIVATE_READINESS_FIXTURE=must-not-load');
  await writeFile(join(root,'backend/tests/d137-paridade-saldo-equipe.test.js'),`const{test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');test('D137-01 fixture',()=>{assert.equal(fs.existsSync(path.join(process.cwd(),'.env')),false);assert.equal(process.env.PRIVATE_READINESS_FIXTURE,undefined);});test('D137-02 [ALVO] fixture',()=>assert.equal(process.env.D137_ENFORCE_PARITY,'1'));`);
  const git=args=>{const r=spawnSync('git',args,{cwd:root,encoding:'utf8'});assert.equal(r.status,0,r.stderr);};
  git(['init','-q']);git(['add','.']);git(['-c','user.name=Readiness Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture']);
  const r=await executar(['--json','--check-parity'],root);assert.equal(r.exit,0,JSON.stringify(r));assert.equal(r.report.status,'PARCIAL');assert.equal(r.report.paridade_d137,'PASS');assert.equal(r.report.snapshot.arvore,'LIMPA');assert.match(r.report.snapshot.commit_base,/^[a-f0-9]{40}$/);assert.equal(r.report.liberacao_pagamentos,false);
  await writeFile(join(root,'untracked'),'alterada');const dirty=await executar(['--check-parity'],root);assert.equal(dirty.exit,3);assert.equal(dirty.report.status,'DESCONHECIDO');
 }finally{await rm(root,{recursive:true,force:true});}
});
test('PR 6: liberação local só com schema VALIDADO, paridade PASS e UI + gate do PR 6 PASS; produção segue não verificada',()=>{
 for(const schema of ['AUSENTE','INVALIDO','VALIDADO'])for(const paridade of ['PASS','FAIL','DESCONHECIDO'])for(const ui_pr6 of ['PASS','FAIL','AUSENTE','DESCONHECIDO']){
  const r=avaliar({schema,paridade,ui_pr6});
  assert.equal(r.liberacao_pagamentos,schema==='VALIDADO'&&paridade==='PASS'&&ui_pr6==='PASS',JSON.stringify({schema,paridade,ui_pr6}));
  assert.equal(r.producao,'NAO_VERIFICADA');assert.equal(r.auto_executavel,false);
  assert.equal(r.bloqueios.includes('PR6_GATE_FALHOU'),ui_pr6==='FAIL');
  if(ui_pr6==='FAIL')assert.equal(r.status,'BLOQUEADO');
 }
 const tap=(n,fail=0,extra='')=>`\n# tests ${n}\n# pass ${n-fail}\n# fail ${fail}\n# cancelled 0\n# skipped 0\n# todo 0\n${extra}`;
 assert.equal(classificarGatePr6({status:0,stdout:tap(7)}),'PASS');
 assert.equal(classificarGatePr6({status:0,stdout:tap(3)}),'DESCONHECIDO','gate encolhido não vira PASS');
 assert.equal(classificarGatePr6({status:1,stdout:tap(7,1)}),'FAIL');
 assert.equal(classificarGatePr6({status:0,stdout:tap(7).replace('# skipped 0','# skipped 1')}),'DESCONHECIDO');
 assert.equal(classificarGatePr6({status:0,stdout:tap(7),signal:'SIGTERM'}),'DESCONHECIDO');
 assert.equal(classificarGatePr6({status:1,stderr:'Cannot find module'}),'DESCONHECIDO');
});
test('CLI com a tela do PR 6 registrada e gate verde libera pagamentos localmente; gate vermelho bloqueia',async()=>{
 const {spawnSync}=await import('node:child_process');
 const root=await mkdtemp(join(tmpdir(),'hopeos-readiness-pr6-'));
 try{
  for(const d of ['supabase/migrations','supabase/rollback','backend/tests','apps/business/js/ui','apps/business/css','scripts'])await mkdir(join(root,d),{recursive:true});
  const hash=s=>createHash('sha256').update(s).digest('hex');
  await writeFile(join(root,'supabase/migrations/045_equipe_payout_ledger.sql'),'-- up');await writeFile(join(root,'supabase/rollback/045_down.sql'),'-- down');
  await writeFile(join(root,'supabase/migrations.lock'),`${hash('-- up')} 045_equipe_payout_ledger.sql D-140 ${hash('-- down')} 045_down.sql`);
  await writeFile(join(root,'backend/tests/d137-paridade-saldo-equipe.test.js'),`const{test}=require('node:test');test('D137-01 fixture',()=>{});test('D137-02 [ALVO] fixture',()=>{});`);
  await writeFile(join(root,'apps/business/js/ui/pagarEquipe.js'),'export {};');await writeFile(join(root,'apps/business/css/pagar-equipe.css'),'.pe{}');
  await writeFile(join(root,'apps/business/index.html'),'<link rel="stylesheet" href="css/pagar-equipe.css"/><section id="pagarEquipe"></section>');
  await writeFile(join(root,'apps/business/service-worker.js'),"const SHELL_ASSETS=['./js/ui/pagarEquipe.js','./css/pagar-equipe.css'];");
  await writeFile(join(root,'scripts/public-assets.json'),JSON.stringify({business:['js/ui/pagarEquipe.js','css/pagar-equipe.css']}));
  await writeFile(join(root,'scripts/run-offline-gate.mjs'),"export const flowGateTests=['pr6-pagar-equipe-ui-gate.test.js'];");
  const gate=ok=>`const{test}=require('node:test');const assert=require('node:assert/strict');for(let i=1;i<=7;i++)test('PR6-0'+i,()=>assert.ok(${ok}||i<7));`;
  await writeFile(join(root,'backend/tests/pr6-pagar-equipe-ui-gate.test.js'),gate(true));
  const git=args=>{const r=spawnSync('git',args,{cwd:root,encoding:'utf8'});assert.equal(r.status,0,r.stderr);};
  const commit=()=>{git(['add','.']);git(['-c','user.name=Readiness Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture']);};
  git(['init','-q']);commit();
  const r=await executar(['--json','--check-parity'],root);
  assert.equal(r.exit,0,JSON.stringify(r));assert.equal(r.report.ui_pr6,'PASS');assert.equal(r.report.liberacao_pagamentos,true);assert.equal(r.report.producao,'NAO_VERIFICADA');
  assert.equal((await executar(['--json'],root)).report.liberacao_pagamentos,false,'sem rodar o gate não libera');
  await writeFile(join(root,'backend/tests/pr6-pagar-equipe-ui-gate.test.js'),gate(false));commit();
  const vermelho=await executar(['--json','--check-parity'],root);
  assert.equal(vermelho.exit,1);assert.equal(vermelho.report.ui_pr6,'FAIL');assert.equal(vermelho.report.liberacao_pagamentos,false);
  await writeFile(join(root,'untracked'),'x');await writeFile(join(root,'backend/tests/pr6-pagar-equipe-ui-gate.test.js'),gate(true));
  assert.equal((await executar(['--json','--check-parity'],root)).report.liberacao_pagamentos,false,'árvore alterada não libera');
 }finally{await rm(root,{recursive:true,force:true});}
});
