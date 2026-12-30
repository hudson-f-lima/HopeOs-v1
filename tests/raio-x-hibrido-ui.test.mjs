import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const carregar = (arquivo, deps) => {
  const src = readFileSync(new URL('../apps/business/js/ui/' + arquivo, import.meta.url), 'utf8')
    .replace(/^import [\s\S]*?;$/gm, '').replace(/^export /gm, '');
  const ctx = vm.createContext(deps); vm.runInContext(src, ctx); return (codigo) => vm.runInContext(codigo, ctx);
};
const periodo = {inicio:'2026-09-26', fim:'2026-12-24'};
const hoje = '2026-12-24';
const indicador = (valor, fonte) => ({valor, fonte, qualidade:{status:'parcial', cobertura_dias:null}});
const metricas = {...periodo,dados:{raio_x:{escopo:'empresa',periodo:{...periodo,parcial:true},indicadores:{
  faturamento_liquido_cents:indicador(12345,'metricasPeriodo.financeiroDoIntervalo'),
  ocupacao_pct:indicador(125,'metricasPeriodo.ocupacaoDoPeriodo')
}}}};
const cockpit = {mes:'2026-12',mesEncerrado:false,equipe:[{id:'sigilo-profissional'}],recorrencia:{ativos:4,mrrCentavos:10000}};
const retention = {quemChamar:[{nome:'segredo cliente',whatsapp:'000'}]};
function modelo(overrides={}) {
  const ctx={stateBus:new EventTarget(),state:{},centsToBRL:n=>'R$ '+(n/100).toFixed(2),mesPorExtenso:m=>m,entrada:{periodo,hoje,metricas,cockpit,cockpitDia:hoje,retention,retentionDia:hoje,online:true,...overrides}};
  const run=carregar('painelBento.js',ctx); return JSON.parse(run('JSON.stringify(montarRaioHibrido(entrada))'));
}
test('seis intenções, fontes e posições explícitas, sem PII nem misturar a seleção 90d com mês',()=>{
  const a=modelo(); assert.deepEqual(a.map(c=>c.titulo),['Financeiro','Clientes','Pessoas','Capacidade','Assinaturas','Estoque']);
  assert.equal(a[0].valor,'R$ 123.45'); assert.match(a[0].linha,/26\/09.*24\/12.*Parcial/);
  assert.equal(a[3].valor,'125%'); assert.match(a[3].linha,/Intensidade/);
  assert.match(a[1].linha,/Sugestões.*posição/); assert.match(a[2].linha,/posição.*2026-12/);
  assert.match(a[4].linha,/Ativas.*posição/); assert.equal(a[5].valor,'—');
  const serial=JSON.stringify(a); assert.equal(serial.includes('segredo cliente'),false); assert.equal(serial.includes('sigilo-profissional'),false);
  assert.equal(a[0].folha,'folhaDinheiro'); assert.equal(a[3].folha,'folhaAgenda');
});
test('sem contrato, recorte antigo, fonte sem cobertura, erro ou offline: não mostra número indevido',()=>{
  assert.equal(modelo({metricas:{...periodo,dados:{faturamento_liquido_cents:999}}})[0].valor,'—');
  assert.equal(modelo({metricas:{...metricas, inicio:'2026-10-01'}})[0].valor,'—');
  const nulls=structuredClone(metricas); nulls.dados.raio_x.indicadores.faturamento_liquido_cents.valor=null;
  assert.equal(modelo({metricas:nulls})[0].valor,'—');
  assert.equal(modelo({cockpit:{...cockpit,mes:'2026-11'},retentionDia:'2026-12-23'})[1].valor,'—');
  assert.equal(modelo({cockpit:{...cockpit,mes:'2026-11'}})[2].valor,'—');
  assert.equal(modelo({cockpit:{...cockpit,mesEncerrado:true}})[4].valor,'—');
  assert.ok(modelo({online:false}).every(c=>c.valor==='—'));
});
test('prévia restrita a pessoa autorizada em empresa de uma unidade; preferência OFF por padrão',()=>{
  const sessao={principal:'user',role:'admin',user_id:'A',empresa_id:'E',empresas:[{empresa_id:'E',unidades:[{id:'U'}]}]};
  const state={session:sessao}; const store=new Map();
  const run=carregar('painelPreferencias.js',{state,sessionPode:(_,total)=>total&&['admin','gestor'].includes(state.session?.role),localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)}});
  assert.equal(run('podePreviaRaioX()'),true); assert.equal(run('lerPreferencias().raioHibrido'),false);
  state.session={...sessao,role:'profissional'}; assert.equal(run('podePreviaRaioX()'),false);
  state.session={...sessao,empresas:[{empresa_id:'E',unidades:[{id:'U'},{id:'V'}]}]}; assert.equal(run('podePreviaRaioX()'),false);
  state.session=null; assert.equal(run('podePreviaRaioX()'),false);
});

test('posição do Cockpit precisa ter dia civil comprovado: ontem ou sem dia não vira hoje',()=>{
  const ontem=modelo({cockpitDia:'2026-12-23'});
  assert.equal(ontem[2].valor,'—');
  assert.equal(ontem[4].valor,'—');
  assert.equal(modelo({cockpitDia:null})[4].valor,'—');
  assert.equal(modelo({cockpitDia:hoje})[4].valor,'4');
});
test('queda com prévia OFF invalida dados anteriores e só aceita nova leitura',()=>{
  const sessao={user_id:'A'};
  const state={session:sessao,insights:{retention,retentionSessao:sessao,retentionDia:hoje}};
  const raiz={classList:{remove(){},add(){}}};
  const prev={querySelectorAll:()=>[],remove(){}};
  const navigator={onLine:true};
  let optIn=false;
  const run=carregar('painelBento.js',{
    state,stateBus:new EventTarget(),navigator,
    document:{getElementById:id=>id==='painelRaioX'?raiz:id==='painelRaioHibrido'?prev:null},
    podePreviaRaioX:()=>true,lerPreferencias:()=>({raioHibrido:optIn}),
    todayStr:()=>hoje,hojeNoSalao:()=>hoje,periodoPainel:()=>periodo,
    entrada:{metricas,cockpit},saida:null
  });
  run('metricas=entrada.metricas; cockpit=entrada.cockpit; montarRaioHibrido=x=>{saida=x;return [];};');
  navigator.onLine=false; run('facesHibrido()');
  navigator.onLine=true; run('facesHibrido()');
  optIn=true; run('facesHibrido()');
  assert.equal(run('saida.metricas'),null);
  assert.equal(run('saida.cockpit'),null);
  assert.equal(run('saida.retention'),null);
  run('metricas={...entrada.metricas}; cockpit={...entrada.cockpit}; state.insights.retention={...state.insights.retention}; facesHibrido()');
  assert.ok(run('saida.metricas && saida.cockpit && saida.retention'));
});
