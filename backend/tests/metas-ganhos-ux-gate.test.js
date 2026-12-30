const {before,after,test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('crypto');
const {once}=require('events');
const fs=require('fs'),path=require('path');
process.env.SUPABASE_URL='https://example.invalid';process.env.SUPABASE_SECRET_KEY='fixture-ganhos';
const {app}=require('../src/app');
const {installMemoryBackend}=require('../src/dev/memoryBackend');
const {createMemoryIdentityStore,setIdentityStore}=require('../src/auth/identityStore');
const {setAuthProvider}=require('../src/auth/provider');
const {MemoryFlowStore}=require('../src/repositories/FlowStore');
const {configurarFluxoFinanceiro}=require('../src/services/configurarFluxoFinanceiro');
const clock=require('../src/config/clock');
const E=randomUUID(),OUT=randomUUID(),U=randomUUID(),U2=randomUUID(),P=randomUUID(),P2=randomUUID();
const users={admin:randomUUID(),profissional:randomUUID(),recepcao:randomUUID()};
let server,base,db,identidade,flowStore;
const hoje='2026-11-20',week=Object.fromEntries(['dom','seg','ter','qua','qui','sex','sab'].map(d=>[d,{ativo:true,inicio:'09:00',fim:'10:00'}]));
before(async()=>{
  clock.definirRelogio(()=>new Date(hoje+'T12:00:00Z'));
  setAuthProvider({async getUser(token){return{id:users[token.split('.')[1]]};}});
  const memberships=Object.entries(users).map(([role,user_id])=>({id:randomUUID(),empresa_id:E,user_id,role,status:'ativo',profissional_id:role==='profissional'?P:null}));
  identidade=createMemoryIdentityStore({app_users:Object.values(users).map(id=>({id,ativo:true})),empresas:[{id:E}],unidades:[{id:U,empresa_id:E,nome:'Matriz',ativo:true},{id:U2,empresa_id:E,nome:'Filial',ativo:true}],empresa_memberships:memberships,membership_units:memberships.flatMap(m=>[{membership_id:m.id,unit_id:U},...(m.role==='admin'?[{membership_id:m.id,unit_id:U2}]:[])])});setIdentityStore(identidade);
  const a=randomUUID(),b=randomUUID(),c=randomUUID(),c2=randomUUID(),i=randomUUID(),i2=randomUUID();
  const empresa={id:E,nome:'Teste',horario_por_dia:week,intervalo_almoco:false,buffer_min:0};
  db=installMemoryBackend({empresas:[empresa],unidades:[{id:U,empresa_id:E,nome:'Matriz',ativo:true},{id:U2,empresa_id:E,nome:'Filial',ativo:true}],profissionais:[{id:P,empresa_id:E,nome:'Ana',ativo:true,horario:week,escala_publicada_em:'2026-10-01T12:00:00Z'},{id:P2,empresa_id:E,nome:'Bruno',ativo:true,horario:week,escala_publicada_em:'2026-10-01T12:00:00Z'}],
    agendamentos:[{id:a,empresa_id:E,unidade_id:U,profissional_id:P,data:hoje,horario:'09:00',duracao_min:60,status:'concluido'},{id:b,empresa_id:E,unidade_id:U2,profissional_id:P2,data:hoje,horario:'09:00',duracao_min:60,status:'concluido'}],
    comandos:[{id:c,empresa_id:E,data:hoje,status:'fechado',snapshot:{request:{raw:{agendamentoId:a}}},itens_liquidos_centavos:6000,receita_empresa_centavos:3000},{id:c2,empresa_id:E,data:hoje,status:'fechado',snapshot:{request:{raw:{agendamentoId:b}}},itens_liquidos_centavos:999999,receita_empresa_centavos:999999}],
    comando_itens:[{id:i,empresa_id:E,comando_id:c,profissional_id:P,tipo:'servico',duracao_min:60,quantidade:1,valor_liquido_centavos:6000,receita_empresa_centavos:3000},{id:i2,empresa_id:E,comando_id:c2,profissional_id:P2,tipo:'servico',quantidade:1,valor_liquido_centavos:999999,receita_empresa_centavos:999999}],
    metas:[{id:randomUUID(),empresa_id:E,mes:'2026-11',profissional_id:P,tipo:'faturamento',valor_alvo:10000}],
    disponibilidade_semanal:[null,P].flatMap(profissional_id=>Array.from({length:7},(_,dia_semana)=>({id:randomUUID(),empresa_id:E,profissional_id,dia_semana,inicio:'09:00',fim:'10:00',a_cada_semanas:1})))
  });
  const ledger=(prof,unidade,net,tax)=>({id:randomUUID(),empresa_id:E,unidade_id:unidade,professional_id:prof,net_cents:net,gross_cents:net,tax_classification:tax,created_at:hoje+'T12:00:00Z'});
  const store=flowStore=new MemoryFlowStore({empresas:[empresa],unidades:db.unidades,profissionais:db.profissionais,
    professional_wallet_accounts:[{id:randomUUID(),empresa_id:E,unidade_id:U,professional_id:P,available_balance_cents:'3000',pending_balance_cents:'0',open_vales_balance_cents:'500',max_advance_pct:80,min_guarantee_monthly_cents:'0',tax_regime:'salao_parceiro_cnpj'}],
    professional_wallet_ledger:[ledger(P,U,'3000','partner_quota'),ledger(P,U,'500','tip_exempt'),ledger(P,U,'-500','advance_offset'),ledger(P,U2,'88888','partner_quota'),{...ledger(P,U,'777777','partner_quota'),empresa_id:OUT}]
  });configurarFluxoFinanceiro(app,{store});
  server=app.listen(0,'127.0.0.1');await once(server,'listening');base='http://127.0.0.1:'+server.address().port;
});
after(async()=>{await new Promise(r=>server.close(r));setAuthProvider(null);setIdentityStore(null);clock.definirRelogio(null);delete app.locals.onda05;});
async function req(url,actor='admin',method='GET',body){const r=await fetch(base+'/api'+url,{method,headers:{authorization:`Bearer h.${actor}.s`,'x-unidade-id':U,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});return{status:r.status,body:await r.json()};}
test('unidade e fonte única: meta, produção e saldo isolados; escala ambígua sem base',async()=>{
  const r=await req('/metas/visao?mes=2026-11');assert.equal(r.status,200,JSON.stringify(r.body));
  const d=r.body.data;assert.equal(d.periodo.escopo,'unidade');assert.equal(d.periodo.unidade_id,U);assert.ok(d.periodo.label);
  const ana=d.linhas.find(p=>p.profissional_id===P),bruno=d.linhas.find(p=>p.profissional_id===P2);
  assert.equal(ana.meta.percentual,60);assert.equal(ana.producao_centavos,6000);assert.equal(ana.liquido_centavos,'3000');
  assert.equal(bruno.producao_centavos,0);assert.equal(bruno.liquido_centavos,'0');assert.equal(ana.rendimento_hora_cents,null);assert.equal(ana.status_base,'sem_base');
  assert.equal(d.pulso.ritmo_detalhe,null);assert.ok(!JSON.stringify(d).includes('999999'));assert.ok(!JSON.stringify(d).includes('88888'));assert.ok(!JSON.stringify(d).includes('777777'));
});
test('barbeiro recebe somente própria linha e extrato; vale/fechamento de terceiros bloqueados',async()=>{
  const r=await req('/metas/visao?mes=2026-11','profissional');assert.equal(r.status,200);assert.deepEqual(r.body.data.linhas.map(p=>p.profissional_id),[P]);assert.ok(!JSON.stringify(r.body).includes(P2));assert.equal(r.body.data.pode_extrato,true);assert.equal(r.body.data.linhas[0].liquido_centavos,'3000');assert.equal(r.body.data.linhas[0].meta.percentual,60);
  assert.equal((await req('/contas/colaborador/'+P2,'profissional')).status,403);
  assert.equal((await req('/contas/colaborador/'+P+'/vales','profissional','POST',{valorCentavos:100})).status,403);
  assert.equal((await req('/contas/colaborador/'+P+'/fechamentos','profissional','POST',{})).status,403);
  assert.equal((await req('/metas/visao?mes=2026-11','recepcao')).status,403);
});
test('M16 extrato separa gorjeta isenta, comissão e vale; líquido é ledger e limite não é recalculado na UI',async()=>{
  const r=await req('/contas/colaborador/eu?inicio=2026-11-01&fim=2026-11-30','profissional');assert.equal(r.status,200,JSON.stringify(r.body));
  const d=r.body.data;assert.equal(d.account.available_balance_cents,'3000');assert.equal(d.totals_cents.partner_quota,'3000');assert.equal(d.totals_cents.tip_exempt,'500');assert.equal(d.totals_cents.advance_offset,'-500');assert.equal(d.remaining_advance_allowance_cents,'2300');
});
test('M13 atribuível à unidade única mantém paridade com o motor oficial',async()=>{
  db.unidades.splice(1,1);db.agendamentos.splice(1,1);db.comandos.splice(1,1);db.comando_itens.splice(1,1);require('../src/middleware/painelCache').cachePainel.invalidar(E);identidade.db.unidades.splice(1,1);identidade.db.membership_units=identidade.db.membership_units.filter(x=>x.unit_id!==U2);
  const r=await req('/metas/visao?mes=2026-11');assert.equal(r.status,200);
  const {SupabaseRepository}=require('../src/repositories/SupabaseRepository');const empresa=await new SupabaseRepository(E).empresaComEscalaHistorica();
  const expected=require('../src/engines/insights/metricasPeriodo').metricasDoPeriodo({comandos:db.comandos.slice(0,1),comandoItens:db.comando_itens.slice(0,1),estornos:[],estornoItens:[],agendamentos:db.agendamentos.slice(0,1),profissionais:db.profissionais.slice(0,1),empresa},'2026-11-01',hoje,'America/Sao_Paulo');
  assert.notEqual(expected.rendimento_hora_cents,null,'fixture possui escala publicada e base positiva');
  assert.equal(r.body.data.linhas[0].rendimento_hora_cents,expected.rendimento_hora_cents);
});
test('pulso próprio de serviços e ritmo monetário diário declaram bases distintas',async()=>{
  const meta={id:randomUUID(),empresa_id:E,mes:'2026-11',profissional_id:P,tipo:'produtos',valor_alvo:5000};
  const produto={...db.comando_itens[0],id:randomUUID(),tipo:'produto',valor_liquido_centavos:2000};
  db.metas.push(meta);db.comando_itens.push(produto);
  require('../src/middleware/painelCache').cachePainel.invalidar(E);
  try {
    const r=await req('/metas/visao?mes=2026-11','profissional');assert.equal(r.status,200);
    const m=r.body.data.pulso;
    assert.deepEqual([m.metaCentavos,m.realizadoCentavos],[10000,6000]);
    assert.equal(m.base,'servicos');
    assert.equal(m.ritmo_base,'servicos_e_produtos');
    assert.notEqual(m.ritmo_diario_centavos,null);
    const admin=await req('/metas/visao?mes=2026-11');
    assert.equal(admin.body.data.pulso.base,'servicos_e_produtos');
  } finally {
    db.metas.pop();db.comando_itens.pop();require('../src/middleware/painelCache').cachePainel.invalidar(E);
  }
});
test('ritmo detalhado usa a mesma hora e o mesmo motor, separa feito hoje de agenda futura e não inventa mês fechado',async()=>{
  const servico={id:randomUUID(),empresa_id:E,valor_centavos:3000};
  db.servicos ||= [];db.servicos.push(servico);
  const agendaHoje=(horario)=>({id:randomUUID(),empresa_id:E,unidade_id:U,profissional_id:P,data:hoje,horario,duracao_min:30,status:'confirmado',servico_id:servico.id});
  db.agendamentos.push(agendaHoje('08:00'),agendaHoje('11:00'));
  const profissional=db.profissionais.find(p=>p.id===P);
  profissional.overrides={[servico.id]:{valor_centavos:2500}};
  require('../src/middleware/painelCache').cachePainel.invalidar(E);
  try {
    const r=await req('/metas/visao?mes=2026-11','profissional');assert.equal(r.status,200);
    const m=r.body.data.pulso;
    assert.equal(m.ritmo_detalhe.feito_hoje_centavos,6000);
    assert.equal(m.ritmo_detalhe.previsto_agenda_centavos,2500,'só agenda ainda futura, incluindo preço efetivo');
    assert.equal(m.ritmo_detalhe.falta_hoje_centavos,0);
    assert.ok(m.ritmo_detalhe.dias_restantes>0);
    assert.equal(m.ritmo_detalhe.estimativa,true);
    assert.equal((await req('/metas/visao?mes=2026-10')).body.data.pulso.ritmo_detalhe,null);
  } finally {
    db.servicos.pop();db.agendamentos.splice(-2);delete profissional.overrides;
    require('../src/middleware/painelCache').cachePainel.invalidar(E);
  }
});

test('tela de metas não apresenta comparação entre produção da unidade e meta da empresa',()=>{
  const source=fs.readFileSync(path.resolve(__dirname,'../../apps/business/js/ui/ganhos.js'),'utf8');
  const fn=source.match(/function render\(\) \{[\s\S]*?\n\}/)[0];
  const nodes=Object.fromEntries(['mgPeriodo','mgEscopo','mgPulso','metasEquipe','ganhosProfissional','mgDrawer'].map(id=>[id,{}]));
  const dados={periodo:{label:'Nov',unidade_nome:'Matriz',timezone:'America/Sao_Paulo'},base_escala:'sem_vinculo_historico_de_unidade',
    pulso:{temMetas:true,base:'servicos',ritmo_base:'servicos_e_produtos',realizadoCentavos:6000,metaCentavos:10000,percentual:60,ritmo_diario_centavos:null},
    linhas:[{profissional_id:'p',nome:'Ana',meta:{percentual:60},producao_centavos:6000,liquido_centavos:'3000'}]};
  const run=()=>require('node:vm').runInNewContext(fn+';render()', {dados,el:id=>nodes[id],dinheiro:x=>x==null?'Sem base':String(x),escapeHtml:String,ordem:'meta',selecionado:null});
  run();assert.doesNotMatch(nodes.mgPulso.innerHTML,/<progress|60%/);assert.doesNotMatch(nodes.metasEquipe.innerHTML,/60%/);assert.match(nodes.mgPulso.innerHTML,/Sem comparação/);
  dados.base_escala='empresa_unica_unidade';dados.pulso.ritmo_diario_centavos=1200;
  run();assert.doesNotMatch(nodes.mgPulso.innerHTML,/Falta hoje após agenda/);
  dados.pulso.ritmo_detalhe={feito_hoje_centavos:6000,previsto_agenda_centavos:2500,falta_hoje_centavos:0,dias_restantes:4,estimativa:true};
  run();assert.match(nodes.mgPulso.innerHTML,/Falta hoje após agenda/);assert.match(nodes.mgPulso.innerHTML,/Realizado hoje/);assert.match(nodes.mgPulso.innerHTML,/Previsto na agenda/);assert.match(nodes.mgPulso.innerHTML,/Estimativa/);
  dados.base_escala='sem_vinculo_historico_de_unidade';run();assert.doesNotMatch(nodes.mgPulso.innerHTML,/Falta hoje após agenda/);dados.base_escala='empresa_unica_unidade';run();assert.match(nodes.mgPulso.innerHTML,/Meta de serviços/);assert.match(nodes.mgPulso.innerHTML,/serviços e produtos/);assert.match(nodes.mgPulso.innerHTML,/60%/);
});

test('registro modular e CSP: período/escopo/saldo visíveis e quatro colunas, sem escrita fora do drawer',()=>{
  const root=path.resolve(__dirname,'../..');const read=p=>fs.readFileSync(path.join(root,p),'utf8');
  const html=read('apps/business/index.html'), trecho=html.slice(html.indexOf('<section id="tab-metas"'),html.indexOf('<section id="tab-gestao"'));
  assert.ok(html.includes('css/metas-ganhos.css'));assert.ok(read('scripts/public-assets.json').includes('css/metas-ganhos.css'));assert.ok(read('apps/business/service-worker.js').includes('./css/metas-ganhos.css'));
  assert.doesNotMatch(trecho,/<script|<style|\son\w+=|\sstyle=/i);assert.ok(trecho.includes('id="mgPeriodo"'));assert.ok(trecho.includes('id="mgEscopo"'));assert.ok(trecho.includes('id="mgDrawerSaldo"'));
  const ui=read('apps/business/js/ui/ganhos.js');assert.equal((ui.match(/<th>/g)||[]).length,4);assert.ok(ui.includes("'checkout:closed'"));assert.ok(ui.includes('rendimento_hora_cents'));assert.doesNotMatch(ui,/fetch\(|onclick=|eval\(/);
});


test('M16 usa APP_TIMEZONE na virada do mês, sem mover ou reescrever o ledger',async()=>{
  flowStore.state.professional_wallet_ledger.push({id:randomUUID(),empresa_id:E,unidade_id:U,professional_id:P,net_cents:'100',gross_cents:'100',tax_classification:'tip_exempt',created_at:'2026-12-01T01:00:00Z'});
  const antes=JSON.stringify(flowStore.state.professional_wallet_ledger);
  const nov=await req('/contas/colaborador/eu?inicio=2026-11-01&fim=2026-11-30','profissional');
  const dez=await req('/contas/colaborador/eu?inicio=2026-12-01&fim=2026-12-31','profissional');
  assert.equal(nov.status,200);assert.equal(nov.body.data.totals_cents.tip_exempt,'600');assert.equal(dez.body.data.totals_cents.tip_exempt,'0');assert.equal(nov.body.data.account.available_balance_cents,'3100');assert.equal(JSON.stringify(flowStore.state.professional_wallet_ledger),antes);
});
test('extrato M16 traz o período inteiro em ordem e fecha com o saldo; sem período fica nas 25 últimas; snapshot divergente não sobrescreve ledger',async()=>{
  const entries=Array.from({length:30},(_,n)=>({id:`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`,empresa_id:E,unidade_id:U,professional_id:P,net_cents:'100',tax_classification:'partner_quota',created_at:`2026-11-${String(1+n%15).padStart(2,'0')}T12:00:00Z`}));
  const store=new MemoryFlowStore({empresas:[{id:E}],unidades:[{id:U,empresa_id:E}],profissionais:[{id:P,empresa_id:E}],professional_wallet_accounts:[{empresa_id:E,unidade_id:U,professional_id:P,available_balance_cents:'999999',open_vales_balance_cents:'0'}],professional_wallet_ledger:entries});
  const {ProfessionalAccountService}=require('../src/flow/ProfessionalAccountService');
  const service=new ProfessionalAccountService({store});const before=JSON.stringify(store.state);
  const r=await service.getAccountSummary({empresa_id:E,unidade_id:U},P,{period_start:'2026-11-01',period_end:'2026-11-30'});
  const expected=Array.from({length:15},(_,i)=>[29-i,14-i]).flat().map(i=>entries[i].id);
  assert.deepEqual(r.entries.map(e=>e.id),expected);assert.deepEqual([r.saldo_anterior_cents,r.saldo_final_cents],['0','3000']);assert.equal(r.account.available_balance_cents,'3000');assert.equal(r.totals_cents.partner_quota,'3000');assert.equal(JSON.stringify(store.state),before);
});
test('extrato M16: quinzena traz o saldo anterior e o final; sem período corta em 25; dia segue São Paulo',async()=>{
  const linha=(n,created_at)=>({id:`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`,empresa_id:E,unidade_id:U,professional_id:P,net_cents:'100',tax_classification:'partner_quota',created_at});
  // 30 linhas ao meio-dia de 1 a 15/11 e uma às 22h30 de 15/11 em São Paulo (já é dia 16 em UTC).
  const entries=[...Array.from({length:30},(_,n)=>linha(n,`2026-11-${String(1+n%15).padStart(2,'0')}T12:00:00Z`)),linha(30,'2026-11-16T01:30:00Z')];
  const store=new MemoryFlowStore({empresas:[{id:E}],unidades:[{id:U,empresa_id:E}],profissionais:[{id:P,empresa_id:E}],professional_wallet_ledger:entries});
  const {ProfessionalAccountService}=require('../src/flow/ProfessionalAccountService');
  const ler=p=>new ProfessionalAccountService({store}).getAccountSummary({empresa_id:E,unidade_id:U},P,p);
  const r=await ler({period_start:'2026-11-11',period_end:'2026-11-15'});
  assert.deepEqual([r.saldo_anterior_cents,r.entries.length,r.saldo_final_cents],['2000',11,'3100']);
  assert.equal(r.entries[0].dia,'2026-11-15');
  const tudo=await ler({});assert.equal(tudo.entries.length,25);assert.equal(tudo.entries[0].id,entries[30].id);
  assert.deepEqual([tudo.saldo_anterior_cents,tudo.saldo_final_cents],[null,null]);
});
test('extrato M16 na tela: resumo por grupo fechado, lançamentos ao tocar, nada zerado e texto escapado',()=>{
  const source=fs.readFileSync(path.resolve(__dirname,'../../apps/business/js/ui/contasOnda05.js'),'utf8');
  const parte=re=>source.match(re)[0].replace('export ','');
  const html=require('node:vm').runInNewContext([
    parte(/export function moedaM16\(valor\) \{[\s\S]*?\n\}/),parte(/const MOTIVOS_ESTORNO = \{[\s\S]*?\n\};/),parte(/const GRUPOS_EXTRATO = \{[\s\S]*?\n\};/),
    parte(/function diaCurto\(iso, base\) \{[\s\S]*?\n\}/),parte(/export function linhaExtratoM16\(e\) \{[\s\S]*?\n\}/),parte(/export function extratoM16Html\(data\) \{[\s\S]*?\n\}/)
  ].join('\n')+';extratoM16Html',{escapeHtml:s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;')});
  const texto=d=>html(d).replace(/<[^>]+>/g,'|').replace(/\s*\|[\s|]*/g,'|');
  const c={comanda_id:'x',comanda_data:'2026-12-15',comanda_hora:'10:00',motivo_codigo:null};
  const e=(grupo,source_type,net_cents,origem=null,dia='2026-12-15')=>({id:source_type,grupo,source_type,net_cents,dia,created_at:'2026-12-16T01:00:00Z',origem});
  const g=(grupo,total_cents,quantidade)=>({grupo,total_cents,quantidade});
  const data={account:{available_balance_cents:'1500'},saldo_anterior_cents:'500',saldo_final_cents:'1500',
    resumo:[g('comissoes','2400',2),g('gorjetas','1000',1),g('estornos','-2400',1),g('vales','-1000',1),g('pagamentos','1000',2)],entries:[
    e('estornos','comanda_estorno_item','-2400',{descricao:'Corte',...c,motivo_codigo:'erro_lancamento'},'2026-12-16'),e('comissoes','comando_item','2400',{descricao:'Corte',...c}),
    e('gorjetas','order_tip','1000',{descricao:null,...c}),e('vales','professional_advance','-1000'),e('pagamentos','settlement_batch','-1000'),
    e('pagamentos','settlement_batch_reversal','2000'),e('comissoes','comando_item','0',{descricao:'<b>x',...c,comanda_hora:null,comanda_data:'2025-12-30'},'2026-01-02')]};
  const t=texto(data);
  // Analítico: serviço, dia, comanda e motivo. O dia da comanda só aparece quando é outro.
  for(const x of ['|Corte estornado|16/12 · comanda de 15/12, 10:00 · Erro de lançamento|-R$ 24,00|','|Corte|15/12 · comanda das 10:00|R$ 24,00|','|02/01 · comanda de 30/12/2025|',
    // Sintético: saldo antes, um total por grupo, saldo agora.
    '|Antes do período|R$ 5,00|','|Comissões|2|R$ 24,00|','|Gorjetas|1|R$ 10,00|','|Estornos|1|-R$ 24,00|','|Vales|1|-R$ 10,00|','|Pagamentos|2|R$ 10,00|','|Pagamento desfeito|','|Saldo agora|R$ 15,00|'])assert.ok(t.includes(x),`${x} em ${t}`);
  assert.ok(!t.includes('Fim do período'),'saldo repetido some');assert.ok(!html(data).includes('<b>x'));
  assert.equal((html(data).match(/<details/g)||[]).length,5);assert.ok(!/<details[^>]* open/.test(html(data)),'abre no resumo');
  assert.match(html(data),/id="o5ProfDisponivel"/);
  // App e API publicam em horários diferentes: a API anterior responde sem resumo, grupo, dia nem origem.
  const antiga=texto({account:{available_balance_cents:'2400'},entries:[{id:'l1',source_type:'comando_item',net_cents:'2400',created_at:'2026-12-16T01:00:00Z'}]});
  assert.ok(!antiga.includes('Nenhum lançamento'),antiga);
  for(const x of ['|Resumo indisponível agora. Estes são os lançamentos mais recentes.|','|Comissão|15/12|R$ 24,00|','|Saldo agora|R$ 24,00|'])assert.ok(antiga.includes(x),`${x} em ${antiga}`);
  assert.ok(texto({}).includes('|Saldo agora|Sem base|')&&!texto({}).includes('Nenhum lançamento'),'sem dado não vira zero');
  const vazio=texto({account:{available_balance_cents:'700'},entries:[],resumo:[],saldo_anterior_cents:'0',saldo_final_cents:'0'});
  assert.ok(!vazio.includes('Antes do período')&&vazio.includes('Nenhum lançamento neste período')&&vazio.includes('|Fim do período|R$ 0,00|')&&vazio.includes('|Saldo agora|R$ 7,00|'),vazio);
});
test('formatação em centavos bigint preserva precisão e ausência explícita de base',()=>{
  const source=fs.readFileSync(path.resolve(__dirname,'../../apps/business/js/ui/contasOnda05.js'),'utf8');
  const fn=source.match(/export function moedaM16\(valor\) \{[\s\S]*?\n\}/)[0].replace('export ','');
  const format=require('node:vm').runInNewContext(fn+';moedaM16');
  assert.equal(format('9007199254740993'),'R$ 90.071.992.547.409,93');assert.equal(format('-1'),'-R$ 0,01');assert.equal(format(null),'Sem base');assert.equal(format(''),'Sem base');assert.equal(format(Number.MAX_SAFE_INTEGER+1),'Sem base');
});

test('CTA financeiro preserva próprio dinheiro do gestor e permissão comissoes:pagar',()=>{
  const source=fs.readFileSync(path.resolve(__dirname,'../../apps/business/js/ui/contasOnda05.js'),'utf8');
  const fn=source.match(/export function canManageCollaborator\(targetProfId\) \{[\s\S]*?\n\}/)[0].replace('export ','');
  const state={session:{principal:'user',role:'gestor',profissional_id:P}};const grants=new Set(['comissoes:pagar']);
  const can=require('node:vm').runInNewContext(fn+';canManageCollaborator',{state,sessionPode:p=>grants.has(p)});
  assert.equal(can(P),false);assert.equal(can(P2),true);grants.add('financeiro:proprio');assert.equal(can(P),true);grants.clear();assert.equal(can(P2),false);
});
test('mês corrente respeita o fim civil exibido, sem somar venda futura ao pulso/produção',async()=>{
  const id=randomUUID(),item=randomUUID();db.comandos.push({...db.comandos[0],id,data:'2026-11-21',itens_liquidos_centavos:999999,receita_empresa_centavos:999999});
  db.comando_itens.push({...db.comando_itens[0],id:item,comando_id:id,valor_liquido_centavos:999999});
  require('../src/middleware/painelCache').cachePainel.invalidar(E);
  try{const r=await req('/metas/visao?mes=2026-11');assert.equal(r.status,200);assert.equal(r.body.data.periodo.fim,hoje);assert.equal(r.body.data.linhas.find(x=>x.profissional_id===P).producao_centavos,6000);assert.equal(r.body.data.pulso.realizadoCentavos,6000);}
  finally{db.comandos.pop();db.comando_itens.pop();require('../src/middleware/painelCache').cachePainel.invalidar(E);}
});
