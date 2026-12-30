import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const ler = path => readFileSync(new URL('../'+path, import.meta.url), 'utf8');
const source = ler('apps/business/js/ui/cadastros.js').replace(/^import [\s\S]*?;$/gm,'').replace(/^export /gm,'');
const html = ler('apps/business/index.html');

const helper = ler('apps/business/js/utils.js').match(/export async function submitCadastro\([\s\S]*?\n\}/)[0].replace('export ', '');

function fixture() {
  const calls=[], nodes={}; let erro=null, retorno, relerErro, relerRetorno, inicioReleitura;
  const releituraComecou = new Promise(resolve=>{inicioReleitura=resolve;});
  const node = id => nodes[id] ||= {value:'',textContent:'',open:false,checked:false,disabled:false,options:[{value:''},{value:'0'},{value:'60'}],add(o){this.options.push(o)},focus(){calls.push(['focus',id])},classList:{contains:()=>false,toggle(){}}};
  const state={session:{},catalog:{servicos:[]}};
  const ctx=vm.createContext({document:{getElementById:node},state,capturarContextoAgenda:()=>{const original=state.session;return ()=>state.session===original;},Option:function(text,value){this.textContent=text;this.value=value;},setMasked:(n,v)=>{n.value=v??'';},readCents:n=>Number(n.value),readNumber:n=>Number(n.value),
    clearModalError:id=>{node(id).textContent='';},showModalError:(id,msg)=>{node(id).textContent=msg;calls.push(['error',id,msg]);},
    openModal(){},closeModal(){calls.push(['close'])},showBanner:(...args)=>calls.push(['banner',...args]),
    loadCatalog:async()=>{calls.push(['reler']);inicioReleitura();if(relerRetorno)await relerRetorno;if(relerErro)throw relerErro;return state.catalog;},
    api:async(path,options)=>{calls.push([path,JSON.parse(JSON.stringify(options.body))]);if(retorno)await retorno;if(erro)throw erro;return {}},
    renderList(){calls.push(['render'])}});
  vm.runInContext(helper+'\n'+source,ctx);
  return {node,calls,open:s=>{ctx.servico=s;vm.runInContext('openServicoModal(servico)',ctx)},save:()=>vm.runInContext('submitServicoForm()',ctx),erro:e=>{erro=e},esperar:p=>{retorno=p},trocarSessao:()=>{state.session={};},relerErro:e=>{relerErro=e},esperarReleitura:p=>{relerRetorno=p},releituraComecou};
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
  const f=fixture();f.open(base);let liberar;f.esperar(new Promise(resolve=>{liberar=resolve}));f.erro({message:'erro A',details:{field:'antecedenciaMinOnline'}});
  const save=f.save();f.open({...base,id:'s2'});liberar();await save;
  assert.equal(f.node('svRegrasOnline').open,false);assert.equal(f.calls.filter(c=>c[0]==='focus').length,0);assert.equal(f.node('svError').textContent,'');assert.equal(f.calls.filter(c=>c[0]==='error').length,0);
});

test('Sucesso lento de A relê catálogo na mesma sessão mas nunca afeta visualmente modal B',async()=>{
  const f=fixture();f.open(base);let liberar;f.esperar(new Promise(resolve=>{liberar=resolve;}));
  const save=f.save();f.open({...base,id:'s2'});liberar();await save;
  assert.equal(f.calls.filter(c=>c[0]==='reler').length,1);assert.equal(f.calls.filter(c=>c[0]==='render').length,1);
  assert.equal(f.calls.filter(c=>['banner','close','focus','error'].includes(c[0])).length,0);
  assert.equal(f.node('svId').value,'s2');assert.equal(f.node('btnSalvarServico').disabled,false);
});
test('Resposta após troca de sessão não relê catálogo nem exibe efeito no novo contexto',async()=>{
  const f=fixture();f.open(base);let liberar;f.esperar(new Promise(resolve=>{liberar=resolve;}));const save=f.save();
  f.trocarSessao();liberar();await save;
  assert.equal(f.calls.filter(c=>['reler','render','banner','close','focus','error'].includes(c[0])).length,0);
});
test('Cliques repetidos durante a mesma gravação chamam a API uma vez e offline libera nova tentativa',async()=>{
  const f=fixture();f.open(base);let liberar;f.esperar(new Promise(resolve=>{liberar=resolve;}));f.erro(new Error('Offline'));
  const a=f.save(), b=f.save();assert.equal(f.node('btnSalvarServico').disabled,true);
  liberar();await Promise.all([a,b]);
  assert.equal(f.calls.filter(c=>c[0]==='/servicos/s1').length,1);
  assert.equal(f.node('svError').textContent,'Offline');assert.equal(f.node('btnSalvarServico').disabled,false);
  assert.equal(f.node('svRegrasOnline').open,false);
});
test('Gravação confirmada com releitura falha não anuncia sucesso nem permite enviar o mesmo formulário novamente',async()=>{
  const f=fixture();f.open(base);f.relerErro(new Error('Rede indisponível'));await f.save();
  assert.match(f.node('svError').textContent,/confirme o catálogo|catálogo não confirmado/i);
  assert.equal(f.node('btnSalvarServico').disabled,true);
  await f.save();assert.equal(f.calls.filter(c=>c[0]==='/servicos/s1').length,1);
  assert.equal(f.calls.filter(c=>['banner','close'].includes(c[0])).length,0);
});

test('Trocar modal durante releitura canônica impede banner/fechamento do modal novo',async()=>{
  const f=fixture();f.open(base);let liberar;f.esperarReleitura(new Promise(resolve=>{liberar=resolve;}));
  const save=f.save();await f.releituraComecou;assert.equal(f.calls.filter(c=>c[0]==='reler').length,1);
  f.open({...base,id:'s2'});liberar();await save;
  assert.equal(f.calls.filter(c=>c[0]==='render').length,1);
  assert.equal(f.calls.filter(c=>['banner','close','focus','error'].includes(c[0])).length,0);
  assert.equal(f.node('btnSalvarServico').disabled,false);
});
