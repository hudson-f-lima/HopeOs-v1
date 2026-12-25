// Contrato móvel Metas & Ganhos S0.3: meta oficial, escrita no drawer, contexto e RBAC.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {autorizacaoAdmin}=require('./sessao-fixture');
const API=process.env.E2E_API||'http://127.0.0.1:3399',WEB=process.env.E2E_WEB||'http://127.0.0.1:5599';
const hoje=new Date().toLocaleDateString('en-CA',{timeZone:'America/Sao_Paulo'}),mes=hoje.slice(0,7);
async function api(path,method='GET',body){const r=await fetch(API+'/api'+path,{method,headers:{authorization:await autorizacaoAdmin(API),'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});return{status:r.status,json:await r.json()};}
// Espera com prazo: pedido que não chega ao page.route falha com causa, em vez de travar o shard.
async function comPrazo(promessa,ms,erro){let t;try{return await Promise.race([promessa,new Promise((_,nega)=>{t=setTimeout(()=>nega(new Error(erro)),ms);})]);}finally{clearTimeout(t);}}
// SW bloqueado: pedido feito logo após o service worker assumir a página pode não passar pelo page.route.
async function entrar(browser,email){const p=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'});p.erros=[];p.on('pageerror',e=>p.erros.push(e.message));await p.goto(WEB+'/index.html?apiBase='+API+'/api');await p.waitForSelector('#loginScreen:not(.hidden)');await p.fill('#loginEmail',email);await p.fill('#loginSenha','dev12345');await p.click('#btnLogin');await p.waitForSelector('#appRoot:not(.hidden)');return p;}
(async()=>{
 const profs=await fetch(API+'/__db/profissionais').then(r=>r.json()),ana=profs.find(p=>p.nome==='Ana'),outro=profs.find(p=>p.id!==ana.id);
 assert.equal((await api('/metas','PUT',{profissionalId:ana.id,mes,tipo:'faturamento',valorAlvo:10000,motivo:'Fixture de meta'})).status,201);
 const b=await chromium.launch();
 try{
  const a=await entrar(b,'admin@dev.local');await a.click('#navGestao');await a.click('#navMetas');await a.waitForSelector('#metasEquipe [data-equipe-prof]');
  assert.equal(await a.getAttribute('[data-mg-sort="meta"]','aria-pressed'),'true');assert.equal(await a.locator('#mgPulso progress').count(),1);
  assert.ok((await a.innerText('#mgPeriodo')).includes(mes));assert.ok((await a.innerText('#mgEscopo')).includes('Unidade'));
  await a.locator(`[data-equipe-prof="${ana.id}"]`).click();await a.waitForSelector('#mgDrawer[open]');
  // Uma resposta do editor antigo não pode reaparecer no drawer de outra pessoa.
  assert.equal(await a.evaluate(async()=>(await navigator.serviceWorker.getRegistrations()).length),0,'service worker ativo: page.route pode não ver o pedido');
  let liberar,iniciou;const hold=new Promise(r=>liberar=r),started=new Promise(r=>iniciou=r);
  await a.route('**/api/metas?mes=*',async route=>{const response=await route.fetch();iniciou();await hold;await route.fulfill({response});},{times:1});
  try{
    await a.click('#mgMeta');await comPrazo(started,10000,'GET /api/metas não foi interceptado em 10 s após abrir o editor');await a.click('[data-mg-close]');await a.locator(`[data-equipe-prof="${outro.id}"]`).click();
    const antiga=a.waitForResponse(r=>new URL(r.url()).pathname==='/api/metas');liberar();await antiga;
  }finally{liberar();} // nunca deixa a resposta retida se algo falhar antes
  assert.equal(await a.isVisible('#metasBloco'),false,'editor atrasado não aparece na pessoa nova');
  await a.click('[data-mg-close]');await a.locator(`[data-equipe-prof="${ana.id}"]`).click();
  await a.click('#mgMeta');await a.waitForSelector('#metasForm:not(.hidden)');await a.fill('#metaFaturamento','200,00');
  if(await a.isVisible('#metaMotivoWrap'))await a.fill('#metaMotivo','Revisão explícita E2E');
  const refreshed=a.waitForResponse(r=>r.request().method()==='GET'&&new URL(r.url()).pathname==='/api/metas/visao');
  await a.click('#btnSalvarMetas');const resposta=await(await refreshed).json();
  const valor=resposta.data.linhas.find(p=>p.profissional_id===ana.id).meta;
  assert.equal(valor.alvo,20000);await a.waitForFunction(()=>!document.querySelector('#btnSalvarMetas').disabled);
  await a.waitForFunction(({id,pct})=>document.querySelector(`[data-equipe-prof="${id}"] td[data-label="Meta %"]`)?.textContent===pct+'%',{id:ana.id,pct:valor.percentual});
  // As regras de edição/auditoria continuam no drawer, sem gravação por sugestão.
  if(Number(hoje.slice(8,10))>1){
   await a.fill('#metaDiaCorte','1');await a.click('#btnSalvarCorte');await a.waitForFunction(()=>document.querySelector('#metaCorteMsg')?.textContent.includes('Dia de corte salvo'));
   await a.fill('#metaFaturamento','150,00');await a.fill('#metaMotivo','');
   const recusa=a.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname==='/api/metas');await a.click('#btnSalvarMetas');assert.equal((await recusa).status(),422);
   assert.equal((await api('/metas?mes='+mes)).json.data.metas.find(m=>m.profissionalId===ana.id&&m.tipo==='faturamento').alvo,20000);
   await a.fill('#metaMotivo','Revisão comercial auditada');const atualizou=a.waitForResponse(r=>new URL(r.url()).pathname==='/api/metas/visao');await a.click('#btnSalvarMetas');await atualizou;await a.waitForFunction(()=>!document.querySelector('#btnSalvarMetas').disabled);
   await a.click('#metasHistorico summary');await a.waitForSelector('#metasHistoricoLista [data-acao="alteracao"]');assert.ok((await a.innerText('#metasHistoricoLista')).includes('Revisão comercial auditada'));
  }
  const antes=await fetch(API+'/__db/metas').then(r=>r.json());
  await a.click('#btnSugerirMetas');await a.waitForFunction(()=>document.querySelector('#metasSugestaoMsg')?.textContent.includes('Sem histórico suficiente'));
  assert.deepEqual(await fetch(API+'/__db/metas').then(r=>r.json()),antes,'sugestão nunca grava sem salvar');
  const barba=(await fetch(API+'/__db/servicos').then(r=>r.json())).find(s=>s.nome==='Barba');
  const venda=await api('/checkout/close','POST',{data:hoje,idempotencyKey:'s03-evento-venda',itens:[{tipo:'servico',servicoId:barba.id,profissionalId:ana.id}],payments:[{formaCode:'pix',valorCentavos:5000}],gorjetaCentavos:1000});assert.equal(venda.json.ok,true);
  assert.equal((await api('/contas/checkout/ecossistema','POST',{comandoId:venda.json.data.saved.comandoId,idempotencyKey:'s03-eco-evento'})).json.ok,true);
  const oficial=(await api('/metas/visao?mes='+mes)).json.data.linhas.find(l=>l.profissional_id===ana.id);
  const vendaAtualizada=a.waitForResponse(r=>new URL(r.url()).pathname==='/api/metas/visao');
  await a.evaluate(async()=>{const{stateBus}=await import('./js/state.js');stateBus.dispatchEvent(new CustomEvent('checkout:closed',{detail:{comandoId:'s03-venda'}}));});await vendaAtualizada;
  const saldoOficial=new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(Number(oficial.liquido_centavos)/100).replace(/\s/g,'');
  await a.waitForFunction(s=>document.querySelector('#o5ProfDisponivel')?.textContent.replace(/\s/g,'')===s,saldoOficial);
  assert.ok((await a.locator(`[data-equipe-prof="${ana.id}"]`).innerText()).replace(/\s/g,'').includes(saldoOficial),'venda revalida tabela e extrato sem reload');
  await a.click('[data-mg-close]');assert.equal(await a.locator('#mgPulso progress').count(),1);
  // Um mês fechado continua somente leitura no editor e no servidor.
  const d=new Date(hoje+'T12:00:00Z');d.setUTCMonth(d.getUTCMonth()-1);const anterior=d.toISOString().slice(0,7);
  const consulta=a.waitForResponse(r=>new URL(r.url()).pathname==='/api/metas/visao'&&r.url().includes(anterior));
  await a.evaluate(v=>{const i=document.getElementById('ganhosMes');i.value=v;i.dispatchEvent(new Event('change'));},anterior);await consulta;
  await a.locator(`[data-equipe-prof="${ana.id}"]`).click();await a.click('#mgMeta');await a.waitForSelector('#metasFechado:not(.hidden)');assert.equal(await a.isDisabled('#btnSalvarMetas'),true);
  assert.equal((await api('/metas','PUT',{profissionalId:ana.id,mes:anterior,tipo:'faturamento',valorAlvo:1,motivo:'controle'})).status,422);
  assert.equal(await a.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);assert.deepEqual(a.erros,[]);
  const p=await entrar(b,'profissional@dev.local');await p.click('#navAvatar');await p.click('#navMetas');await p.waitForSelector('#metasEquipe [data-equipe-prof]');assert.equal(await p.locator('[data-equipe-prof]').count(),1);
  await p.locator('[data-equipe-prof]').click();await p.waitForSelector('#mgDrawer[open]');assert.equal(await p.isVisible('#mgMeta'),false);assert.equal(await p.isVisible('#mgVale'),false);assert.deepEqual(p.erros,[]);
  console.log('OK metas: pulso único, meta oficial, editor contextual, mês fechado e profissional próprio');
 }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
