// Diagnóstico local somente leitura. Não promove schema nem autoriza operação financeira.
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
const ROOT=fileURLToPath(new URL('../',import.meta.url));
// PR 6: a liberação local dos pagamentos exige schema 045 íntegro, paridade D-137 PASS e a tela "Pagar a equipe"
// presente (assets registrados) com o gate dela verde. Continua sem autorizar produção (producao NAO_VERIFICADA).
export function avaliar({schema,paridade='DESCONHECIDO',ui_pr6='DESCONHECIDO'}) {
  const bloqueios=[];
  if(schema!=='VALIDADO')bloqueios.push(schema==='AUSENTE'?'MIGRATION_045_NAO_PUBLICADA':'MIGRATION_045_NAO_VALIDADA');
  if(paridade==='FAIL')bloqueios.push('D137_LEITORES_DIVERGENTES');
  if(ui_pr6==='FAIL')bloqueios.push('PR6_GATE_FALHOU');
  const status=bloqueios.length?'BLOQUEADO':paridade==='PASS'?'PARCIAL':'DESCONHECIDO';
  const liberacao=!bloqueios.length&&schema==='VALIDADO'&&paridade==='PASS'&&ui_pr6==='PASS';
  return {escopo:'M16_PREPARACAO_LOCAL',status,schema_045:schema,paridade_d137:paridade,ui_pr6,bloqueios,
    producao:'NAO_VERIFICADA',liberacao_pagamentos:liberacao,auto_executavel:false,
    pendencias_externas:['aplicacao_schema_producao','corte_saldos_e_assinaturas','estorno_e_desativacao_legado','concorrencia_pg','aceite_operacional_owner']};
}
export function classificarParidade({status,stdout='',stderr='',error,signal}) {
  if(error||signal)return 'DESCONHECIDO';
  const output=stdout+'\n'+stderr;
  const fixture=output.match(/^ok 1 - D137-01[^\n]*$/m)?.[0];
  const target=output.match(/^(?:not )?ok 2 - D137-02 \[ALVO\][^\n]*$/m)?.[0];
  const executados=fixture&&target&&!/# (?:SKIP|TODO)\b/i.test(fixture+' '+target);
  const completo=/# tests 2\s/.test(output+'\n')&&/# cancelled 0\s/.test(output+'\n')&&/# skipped 0\s/.test(output+'\n')&&/# todo 0\s/.test(output+'\n');
  if(status===0&&executados&&completo&&target.startsWith('ok ')&&/# pass 2\s/.test(output+'\n')&&/# fail 0\s/.test(output+'\n'))return 'PASS';
  const divergencia=/L(?:1_relatorios|2_ganhosLinhas|3_metasVisao|4_alertasFinanceiros)=-?\d+ ≠ ledger=-?\d+/.test(output);
  if(status===1&&executados&&completo&&target.startsWith('not ok ')&&/# pass 1\s/.test(output+'\n')&&/# fail 1\s/.test(output+'\n')&&/ERR_ASSERTION/.test(output)&&divergencia)return 'FAIL';
  return 'DESCONHECIDO';
}
export function classificarGatePr6({status,stdout='',stderr='',error,signal}) {
  if(error||signal)return 'DESCONHECIDO';
  const output=stdout+'\n'+stderr+'\n';
  const n=k=>Number((output.match(new RegExp('^# '+k+' (\\d+)\\s*$','m'))||[])[1]);
  const [tests,pass,fail]=[n('tests'),n('pass'),n('fail')];
  if(!Number.isInteger(tests)||n('cancelled')!==0||n('skipped')!==0||n('todo')!==0)return 'DESCONHECIDO';
  if(status===0&&tests>=7&&pass===tests&&fail===0)return 'PASS';
  if(status===1&&fail>0)return 'FAIL';
  return 'DESCONHECIDO';
}
const PR6_ASSETS=['js/ui/pagarEquipe.js','css/pagar-equipe.css'];
const PR6_GATE='pr6-pagar-equipe-ui-gate.test.js';
export async function validarUiPr6(root=ROOT) {
  try {
    const [html,sw,manifesto,agregado]=await Promise.all(['apps/business/index.html','apps/business/service-worker.js','scripts/public-assets.json','scripts/run-offline-gate.mjs']
      .map(f=>readFile(resolve(root,f),'utf8')));
    await Promise.all([...PR6_ASSETS.map(a=>readFile(resolve(root,'apps/business',a))),readFile(resolve(root,'backend/tests',PR6_GATE))]);
    const business=JSON.parse(manifesto).business||[];
    const ok=html.includes('href="css/pagar-equipe.css"')&&html.includes('id="pagarEquipe"')&&agregado.includes(`'${PR6_GATE}'`)
      &&PR6_ASSETS.every(a=>business.includes(a)&&sw.includes(`'./${a}'`));
    return ok?'PRESENTE':'AUSENTE';
  }catch{return 'AUSENTE';}
}
export async function validarSchema(root=ROOT) {
  const lock=await readFile(resolve(root,'supabase/migrations.lock'),'utf8');
  const rows=lock.split('\n').filter(l=>l.trim()&&!l.trim().startsWith('#')).map(l=>l.trim().split(/\s+/));
  const rows045=rows.filter(r=>r[1]?.startsWith('045_'));
  if(!rows045.length)return 'AUSENTE';
  const row=rows045[0];
  if(rows045.length!==1||row.length!==5||row[1]!=='045_equipe_payout_ledger.sql'||row[2]!=='D-140'||row[4]!=='045_down.sql')return 'INVALIDO';
  try {
    for(const [dir,name,hash] of [['migrations',row[1],row[0]],['rollback',row[4],row[3]]]){
      const data=await readFile(resolve(root,'supabase',dir,name));
      if(!/^[a-f0-9]{64}$/.test(hash)||createHash('sha256').update(data).digest('hex')!==hash)return 'INVALIDO';
    }
    return 'VALIDADO';
  }catch{return 'INVALIDO';}
}
export async function executar(args,root=ROOT) {
  if(args.some(a=>!['--json','--check-parity','--help'].includes(a)))return {exit:2,report:{status:'USO_INVALIDO',erro:'Opção não reconhecida. Use --help.'}};
  if(args.includes('--help'))return {exit:0,help:'Uso: node scripts/check-saida-readiness.mjs [--json] [--check-parity]\nSomente leitura local. 0=parcial local; 1=bloqueado; 2=uso; 3=desconhecido. Nunca autoriza produção.'};
  try {
    const schema=await validarSchema(root);
    let paridade='DESCONHECIDO';
    if(args.includes('--check-parity')){
      // dotenv usa cwd; um diretório vazio impede leitura de .env do operador.
      const isolated=await mkdtemp(resolve(tmpdir(),'hopeos-parity-'));
      let result;
      try { result=spawnSync(process.execPath,['--test','--test-reporter=tap',resolve(root,'backend/tests/d137-paridade-saldo-equipe.test.js')],{
        cwd:isolated,encoding:'utf8',timeout:60000,maxBuffer:2*1024*1024,
        env:{PATH:process.env.PATH||'',APP_TIMEZONE:'America/Sao_Paulo',D137_ENFORCE_PARITY:'1',SUPABASE_URL:'https://example.invalid',SUPABASE_SECRET_KEY:'fixture-readiness'}});
      } finally { await rm(isolated,{recursive:true,force:true}); }
      paridade=classificarParidade(result);
    }
    let ui_pr6=await validarUiPr6(root);
    if(ui_pr6==='PRESENTE'){
      ui_pr6='DESCONHECIDO';
      if(args.includes('--check-parity')){
        const isolated=await mkdtemp(resolve(tmpdir(),'hopeos-pr6-'));
        let result;
        try { result=spawnSync(process.execPath,['--test','--test-reporter=tap',resolve(root,'backend/tests',PR6_GATE)],{
          cwd:isolated,encoding:'utf8',timeout:60000,maxBuffer:2*1024*1024,
          env:{PATH:process.env.PATH||'',APP_TIMEZONE:'America/Sao_Paulo',SUPABASE_URL:'https://example.invalid',SUPABASE_SECRET_KEY:'fixture-readiness'}});
        } finally { await rm(isolated,{recursive:true,force:true}); }
        ui_pr6=classificarGatePr6(result);
      }
    }
    const report=avaliar({schema,paridade,ui_pr6});
    const git=spawnSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',timeout:5000});
    const dirty=spawnSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8',timeout:5000});
    report.snapshot={commit_base:git.status===0&&/^[a-f0-9]{40}$/.test(git.stdout.trim())?git.stdout.trim():null,
      arvore:dirty.status===0?(dirty.stdout.trim()?'ALTERADA':'LIMPA'):'DESCONHECIDO'};
    if(report.status==='PARCIAL'&&(!report.snapshot.commit_base||report.snapshot.arvore!=='LIMPA'))report.status='DESCONHECIDO';
    if(report.status!=='PARCIAL')report.liberacao_pagamentos=false;
    return {exit:report.status==='BLOQUEADO'?1:report.status==='PARCIAL'?0:3,report};
  }catch{return {exit:3,report:{status:'DESCONHECIDO',erro:'Não foi possível ler a evidência local.',producao:'NAO_VERIFICADA',liberacao_pagamentos:false,auto_executavel:false}};}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const r=await executar(process.argv.slice(2));
  process.stdout.write(r.help? r.help+'\n':JSON.stringify(r.report,null,2)+'\n');process.exitCode=r.exit;
}
