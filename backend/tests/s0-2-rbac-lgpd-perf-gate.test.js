const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once, EventEmitter } = require('node:events');
process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SECRET_KEY = 's02-fixture';
const { app } = require('../src/app');
const { createMemoryIdentityStore, setIdentityStore } = require('../src/auth/identityStore');
const { setAuthProvider } = require('../src/auth/provider');
const { installMemoryBackend } = require('../src/dev/memoryBackend');
const { MemoryFlowStore } = require('../src/repositories/FlowStore');
const { configurarFluxoFinanceiro } = require('../src/services/configurarFluxoFinanceiro');
const { criarCachePainel } = require('../src/middleware/painelCache');
const { mapLimit } = require('../src/utils/mapLimit');
const E = randomUUID(), OUT = randomUUID(), U = randomUUID(), P = randomUUID(), P2 = randomUUID();
const users = Object.fromEntries(['admin', 'recepcao', 'profissional'].map(r => [r, randomUUID()]));
const cpf = '12345678909', pix = 'teste-ficticio@example.invalid';
let server, base;
before(async () => {
  require('../src/config/clock').definirRelogio(() => new Date('2026-11-20T12:00:00Z'));
  const memberships = Object.entries(users).map(([role, user_id]) => ({ id: randomUUID(), empresa_id: E, user_id, role, status: 'ativo', profissional_id: role === 'profissional' ? P : null }));
  setAuthProvider({ async getUser(token) { return { id: users[token.split('.')[1]] }; } });
  setIdentityStore(createMemoryIdentityStore({
    app_users: Object.entries(users).map(([r,id]) => ({ id, nome: r, email: r+'@example.invalid', ativo: true })),
    empresas: [{ id: E }], unidades: [{ id: U, empresa_id: E, nome: 'Unidade de teste', ativo: true }],
    empresa_memberships: [...memberships, { id: randomUUID(), empresa_id: OUT, user_id: randomUUID(), role:'admin', status:'ativo' }],
    membership_units: memberships.map(m => ({ membership_id: m.id, unit_id: U }))
  }));
  const seed = { empresas:[{id:E,nome:'Teste'}], unidades:[{id:U,empresa_id:E,ativo:true}], profissionais: [P,P2].map((id,i) => ({id, empresa_id:E,nome:'Profissional '+i,ativo:true,cpf_cnpj:cpf,chave_pix:pix})), comandos:[],clientes:[] };
  seed.profissionais.push({id:randomUUID(),empresa_id:OUT,nome:'Sentinela fora',ativo:true,cpf_cnpj:'98765432100',chave_pix:'fora@example.invalid'});
  installMemoryBackend(seed);
  configurarFluxoFinanceiro(app, { store: new MemoryFlowStore(seed) });
  server=app.listen(0,'127.0.0.1');await once(server,'listening');base='http://127.0.0.1:'+server.address().port;
});
after(async () => { await new Promise(r=>server.close(r));setIdentityStore(null);setAuthProvider(null);require('../src/config/clock').definirRelogio(null);delete app.locals.onda05; });
async function get(path, actor) { const r=await fetch(base+path,{headers:{authorization:`Bearer h.${actor}.s`,'x-unidade-id':U}});return {status:r.status,body:await r.json()}; }
test('RBAC real: recepção/profissional não acessam financeiro nem saldos de terceiro',async()=>{
  assert.equal((await get('/api/cockpit','recepcao')).status,403);
  assert.equal((await get('/api/cockpit','profissional')).status,403);
  assert.equal((await get('/api/contas/colaborador/'+P2,'profissional')).status,403);
});
test('LGPD no JSON da lista e catálogo: máscara para colegas, integral admin/titular',async()=>{
  for(const path of ['/api/profissionais','/api/catalog']) {
    for(const actor of ['recepcao','profissional','admin']) {
      const r=await get(path,actor);assert.equal(r.status,200,JSON.stringify(r.body));
      const rows=path.endsWith('catalog')?r.body.data.profissionais:r.body.data;
      assert.equal(rows.length,2);
      for(const p of rows) {
        if(actor==='admin'||(actor==='profissional'&&p.id===P)) {assert.equal(p.cpf_cnpj,cpf);assert.equal(p.chave_pix,pix);}
        else {assert.equal(p.cpf_cnpj,'***.***.***-09');assert.equal(p.chave_pix,'****alid');assert.ok(!JSON.stringify(p).includes(pix));assert.ok(!JSON.stringify(p).includes(cpf));}
      }
    }
  }
});
test('membros reais: somente empresa autenticada, papel e unidades, 403 para recepção',async()=>{
  const r=await get('/api/admin/memberships','admin');assert.equal(r.status,200);assert.equal(r.body.data.length,3);
  for(const m of r.body.data){assert.equal(m.empresa_id,E);assert.deepEqual(m.unit_ids,[U]);assert.ok(m.user.nome);assert.ok(m.user.email);}
  assert.equal((await get('/api/admin/memberships','recepcao')).status,403);
});
function res() { const r=new EventEmitter();r.statusCode=200;r.json=x=>{r.body=x;return r;};return r; }
test('cache curto: hit, TTL, autoridade/unidade e invalidação inclusive resposta em voo',()=>{
  let time=0;const c=criarCachePainel({now:()=>time,ttl:30});
  const req={method:'GET',auth:{empresa_id:E,unit_id:U,role:'admin'},originalUrl:'/api/cockpit?mes=2026-11'};
  let n=0;const read=(q=req)=>{const r=res();c.leitura(q,r,()=>{n++;r.json({ok:true,data:n});});return r.body.data;};
  assert.equal(read(),1);assert.equal(read(),1);assert.equal(n,1);
  assert.equal(read({...req,auth:{...req.auth,unit_id:'outra'}}),2);
  assert.equal(read({...req,auth:{...req.auth,role:'gestor'}}),3);
  time=31;assert.equal(read(),4);
  const pending=res();c.leitura({...req,originalUrl:'/api/cockpit?mes=2026-10'},pending,()=>{});
  const write=res();c.mutacoes({...req,method:'POST',originalUrl:'/api/comandas/teste/estornos'},write,()=>{});write.emit('finish');
  pending.json({ok:true,data:999});
  assert.equal(read(),5);
  assert.notEqual(read({...req,originalUrl:'/api/cockpit?mes=2026-10'}),999);
  assert.notEqual(read({...req,auth:{...req.auth,empresa_id:OUT}}),5,'empresa diferente não reutiliza a resposta');
});
test('lotes paralelos: teto 4, saída estável e falha propagada',async()=>{
  let active=0,peak=0;const releases=[];
  const run=mapLimit([0,1,2,3,4,5],4,async n=>{active++;peak=Math.max(peak,active);await new Promise(r=>releases.push(r));active--;return n;});
  assert.equal(active,4);releases.splice(0).forEach(r=>r());await new Promise(setImmediate);releases.splice(0).forEach(r=>r());
  assert.deepEqual(await run,[0,1,2,3,4,5]);assert.equal(peak,4);
  await assert.rejects(mapLimit([1],4,async()=>{throw Error('falha');}),/falha/);
});

test('Painel HTTP: 2ª leitura evita banco e escrita invalida a resposta',async t=>{
  const { SupabaseRepository }=require('../src/repositories/SupabaseRepository');
  const original=SupabaseRepository.prototype.list;let reads=0;
  SupabaseRepository.prototype.list=async function(...args){reads++;return original.apply(this,args);};
  try {
    const start=performance.now();
    assert.equal((await get('/api/cockpit','admin')).status,200);const firstMs=performance.now()-start;const first=reads;assert.ok(first>0);
    const warm=performance.now();
    assert.equal((await get('/api/cockpit','admin')).status,200);assert.equal(reads,first);
    assert.equal((await get('/api/cockpit','recepcao')).status,403,'cache financeiro aquecido não evita RBAC');
    t.diagnostic(JSON.stringify({ambiente:'fixture local sem banco remoto',fria_ms:Math.round(firstMs),cache_ms:Math.round(performance.now()-warm),leituras_primeira:first,leituras_segunda:reads-first}));
    const write=await fetch(base+'/api/clientes',{method:'POST',headers:{authorization:'Bearer h.admin.s','x-unidade-id':U,'content-type':'application/json'},body:JSON.stringify({nome:'Cliente de teste',whatsapp:'11988887777'})});
    assert.equal(write.status,201,await write.text());
    const before=reads;assert.equal((await get('/api/cockpit','admin')).status,200);assert.ok(reads>before);
  } finally { SupabaseRepository.prototype.list=original; }
});


test('cache não retém falha parcial de resumo sob HTTP 200',()=>{
  const c=criarCachePainel();const q={method:'GET',auth:{empresa_id:E},originalUrl:'/api/painel/resumo'};
  let chamadas=0;
  for(let i=0;i<2;i++){const r=res();c.leitura(q,r,()=>{chamadas++;r.json({ok:true,data:{retencao:{ok:false,error:{message:'falha'}}}});});}
  assert.equal(chamadas,2);
});

test('membros PostgREST: projeção mínima, FK do titular, paginação e tenant em cada página',async()=>{
  const client=require('../src/db/supabaseClient').getSupabase();
  const original=client.from;const calls=[];
  client.from=table=>{
    const call={table};calls.push(call);
    const q={select(c){call.campos=c;return q;},eq(k,v){call.filtro=[k,v];return q;},order(k){call.ordem=k;return q;},async range(a,b){call.range=[a,b];return {data:a===0?Array.from({length:1000},(_,i)=>({id:String(i),empresa_id:E,user:{id:'u'},membership_units:[{unit_id:U}]})):[],error:null};}};return q;
  };
  try {
    const rows=await require('../src/auth/identityStore').supabaseStore.listMembershipDetailsByEmpresa(E);
    assert.equal(rows.length,1000);assert.deepEqual(rows[0].unit_ids,[U]);assert.ok(!('membership_units' in rows[0]));
    assert.equal(calls.length,2);
    for(const c of calls){assert.equal(c.table,'empresa_memberships');assert.deepEqual(c.filtro,['empresa_id',E]);assert.equal(c.ordem,'id');assert.ok(!c.campos.includes('*'));assert.ok(c.campos.includes('app_users!empresa_memberships_user_id_fkey'));}
  } finally {client.from=original;}
});


test('abortar conexão da escrita não libera cache antes de a operação terminar',()=>{
  const c=criarCachePainel();const q={method:'GET',auth:{empresa_id:E},originalUrl:'/api/cockpit'};
  let n=0;const read=()=>{const r=res();c.leitura(q,r,()=>r.json({ok:true,data:++n}));return r.body.data;};
  assert.equal(read(),1);assert.equal(read(),1);
  const write=res();write.end=()=>{};c.mutacoes({...q,method:'POST'},write,()=>{});write.emit('close');
  assert.equal(read(),2);assert.equal(read(),3,'não guarda leitura enquanto commit estiver em voo');
  write.end();assert.equal(read(),4);assert.equal(read(),4);
});


test('detalhes UI: TTL 30s, unidade/papel e erro recuperável sem duplicar leitura em voo',async()=>{
  const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
  const source=fs.readFileSync(path.resolve(__dirname,'../../apps/business/js/ui/painelSobDemanda.js'),'utf8').replace(/^import .*;\n/gm,'').replace(/export /g,'');
  let time=0;const state={session:{unit_id:U,role:'admin'}};const ctx={state,stateBus:new EventTarget(),folhaAberta:()=>false,Date:{now:()=>time}};
  vm.createContext(ctx);vm.runInContext(source+'\nglobalThis.gate={registrarDetalhe,carregarFolha};',ctx);
  let n=0;ctx.gate.registrarDetalhe('teste',{folhas:['folha'],carregar:()=>{n++;return true;}});
  await ctx.gate.carregarFolha('folha');await ctx.gate.carregarFolha('folha');assert.equal(n,1);
  time=30001;await ctx.gate.carregarFolha('folha');assert.equal(n,2);
  state.session.unit_id='outra';await ctx.gate.carregarFolha('folha');assert.equal(n,3);
  state.session.role='gestor';await ctx.gate.carregarFolha('folha');assert.equal(n,4);
  let concluir;let leituras=0;
  ctx.gate.registrarDetalhe('pendente',{folhas:['outra'],carregar:()=>{leituras++;return new Promise(r=>concluir=r);}});
  const a=ctx.gate.carregarFolha('outra');await Promise.resolve();time+=60000;const b=ctx.gate.carregarFolha('outra');await Promise.resolve();assert.equal(leituras,1);concluir(false);await Promise.all([a,b]);
  const retry=ctx.gate.carregarFolha('outra');await Promise.resolve();assert.equal(leituras,2);concluir(true);await retry;
});
