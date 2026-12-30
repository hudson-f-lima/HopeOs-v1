import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const ler = path => readFileSync(new URL('../'+path, import.meta.url), 'utf8');
const source = ler('apps/business/js/ui/cadastros.js').replace(/^import [\s\S]*?;$/gm,'').replace(/^export /gm,'');
const html = ler('apps/business/index.html');

function fixture() {
  const calls=[], nodes={}; let erro=null, retorno;
  const node = id => nodes[id] ||= {value:'',textContent:'',open:false,checked:false,options:[{value:''},{value:'0'},{value:'60'}],add(o){this.options.push(o)},focus(){calls.push(['focus',id])},classList:{contains:()=>false,toggle(){}}};
  const ctx=vm.createContext({document:{getElementById:node},state:{session:{},catalog:{servicos:[]}},Option:function(text,value){this.textContent=text;this.value=value;},setMasked:(n,v)=>{n.value=v??'';},readCents:n=>Number(n.value),readNumber:n=>Number(n.value),clearModalError(){},openModal(){},closeModal(){calls.push(['close'])},
    api:async(path,options)=>{calls.push([path,JSON.parse(JSON.stringify(options.body))]);if(retorno)await retorno;if(erro)throw erro;return {}},
    submitCadastro:async fn=>{try{return await fn()}catch(e){return null}},renderList(){}});
  vm.runInContext(source,ctx);
  return {node,calls,open:s=>{ctx.servico=s;vm.runInContext('openServicoModal(servico)',ctx)},save:()=>vm.runInContext('submitServicoForm()',ctx),erro:e=>{erro=e},esperar:p=>{retorno=p}};
}
const base={id:'s1',nome:'Corte',valor_centavos:5500,duracao_min:30,comissao_pct:50,ativo:true};

test('Serviço usa disclosure nativo nos dois campos sem duplicar IDs ou modificar opções',()=>{
  const trecho=html.match(/<details[^>]*id="svRegrasOnline"[^>]*>[\s\S]*?<\/details>/)?.[0];
  assert.ok(trecho);assert.match(trecho,/<summary>/);for(const id of ['svAntecedencia','svPrazo']){assert.match(trecho,new RegExp('id="'+id+'"'));assert.equal((html.match(new RegExp('id="'+id+'"','g'))||[]).length,1);}
  assert.match(trecho,/value=""[^>]*>Igual/);assert.equal((trecho.match(/value="0"/g)||[]).length,2);
});
test('Padrão recolhido; zero e exceção preenchem e abrem; outro serviço e novo modal voltam ao padrão',()=>{
  const f=fixture();
  f.open(base);assert.equal(f.node('svRegrasOnline').open,false);assert.equal(f.node('svRegrasOnlineResumo').textContent,'Padrão do salão');
  f.open({...base,antecedencia_min_online:0,cancelamento_prazo_min:90});
  assert.equal(f.node('svRegrasOnline').open,true);assert.equal(f.node('svAntecedencia').value,'0');assert.equal(f.node('svPrazo').value,'90');assert.match(f.node('svRegrasOnlineResumo').textContent,/Personalizado/);
  f.open({...base,id:'s2'});assert.equal(f.node('svRegrasOnline').open,false);assert.equal(f.node('svAntecedencia').value,'');assert.equal(f.node('svPrazo').value,'');
  f.open(null);assert.equal(f.node('svRegrasOnline').open,false);
});
test('Payload conserva zero explícito, null e clearing individual sem alterar dinheiro',async()=>{
  const f=fixture();f.open({...base,antecedencia_min_online:0,cancelamento_prazo_min:90});
  f.node('svPrazo').value='';await f.save();
  const [,body]=f.calls.find(c=>c[0]==='/servicos/s1');
  assert.equal(body.antecedenciaMinOnline,0);assert.equal(body.cancelamentoPrazoMin,null);assert.equal(body.valorCentavos,5500);assert.equal(body.comissaoPct,50);
});
test('Erro de campo online abre disclosure, preserva valor e devolve foco; erro genérico não abre',async()=>{
  const f=fixture();f.open(base);f.erro({details:{field:'cancelamentoPrazoMin'}});await f.save();
  assert.equal(f.node('svRegrasOnline').open,true);assert.ok(f.calls.some(c=>c[0]==='focus'&&c[1]==='svPrazo'));assert.equal(f.node('svPrazo').value,'');
  f.open({...base,id:'s2'});f.erro({details:{field:'nome'}});await f.save();assert.equal(f.node('svRegrasOnline').open,false);
});
test('Resposta de erro atrasada de outro modal nunca rouba o foco do serviço novo',async()=>{
  const f=fixture();f.open(base);let liberar;f.esperar(new Promise(resolve=>{liberar=resolve}));f.erro({details:{field:'antecedenciaMinOnline'}});
  const save=f.save();f.open({...base,id:'s2'});liberar();await save;
  assert.equal(f.node('svRegrasOnline').open,false);assert.equal(f.calls.filter(c=>c[0]==='focus').length,0);
});
