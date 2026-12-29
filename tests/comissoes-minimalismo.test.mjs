import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../apps/business/js/ui/comissoes.js', import.meta.url), 'utf8')
  .replace(/^import [\s\S]*?;$/gm, '').replace(/^export /gm, '');

function fixture() {
  let abertos = [];
  const conteudo = { innerHTML: '', querySelectorAll: () => abertos.map(comissaoGrupo => ({ dataset: { comissaoGrupo } })) };
  const state = { catalog: { profissionais: [{id:'p1',nome:'Ana',ativo:true,cargo_id:'r1'}], servicos:[{id:'s1',nome:'Corte',ativo:true,comissao_pct:50}] } };
  const escapeHtml = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  const acessos = [];
  const ctx = vm.createContext({ document:{getElementById:()=>conteudo},state,sessionPode:()=>true,
    escapeHtml,maskAttrs:()=>'',api: async path => {
      acessos.push(path);
      return path==='/cargos' ? [{id:'r1',nome:'Barbeiro',comissao_pct:50,modelo_comissao:'dividido'}] : [{id:'c1',nome:'Cabelo',comissao_pct:40}];
    }
  });
  vm.runInContext(source,ctx);
  return { conteudo, acessos, render:()=>vm.runInContext('renderComissoes()',ctx), abrir: ids=>{abertos=ids;} };
}

const sections = html => [...html.matchAll(/<details\b[^>]*data-comissao-grupo="([^"]+)"[^>]*>/g)].map(m=>({grupo:m[1],aberto:/\sopen(?:\s|>)/.test(m[0])}));
test('Comissões renderiza quatro resumos recolhidos e preserva os editores canônicos', async()=>{
  const f=fixture();await f.render();
  assert.deepEqual(sections(f.conteudo.innerHTML),['cargos','categorias','profissionais','servicos'].map(grupo=>({grupo,aberto:false})));
  for(const tipo of ['cargo','categoria','profissional','servico']) assert.match(f.conteudo.innerHTML,new RegExp('data-tipo="'+tipo+'"'));
  assert.deepEqual(f.acessos,['/cargos','/categorias']);
});
test('Comissões mantém apenas os assuntos já abertos em nova renderização',async()=>{
  const f=fixture();await f.render();f.abrir(['categorias','servicos']);await f.render();
  assert.deepEqual(sections(f.conteudo.innerHTML).filter(x=>x.aberto).map(x=>x.grupo),['categorias','servicos']);
});

const lerFonte = nome => readFileSync(new URL(`../apps/business/js/${nome}`, import.meta.url), 'utf8')
  .replace(/^import [\s\S]*?;$/gm,'').replace(/^export /gm,'');

test('editor e ficha não confundem comissão de tabela com a regra herdada', () => {
  const prof = {id:'p1',overrides:{}};
  const lista = {innerHTML:'',querySelectorAll:()=>[]};
  const ctx = vm.createContext({state:{catalog:{profissionais:[prof],servicos:[{id:'s1',nome:'Corte',comissao_pct:40,valor_centavos:5500,duracao_min:50}],profissional_servicos:[{profissional_id:'p1',servico_id:'s1'}]},session:{profissional_id:'p1'}},
    document:{getElementById:id=>id==='vinculosOverridesList'?lista:{classList:{add(){},remove(){}}}},
    escapeHtml:String,centsToBRL:String,maskAttrs:()=>'',sessionPode:()=>true,preencherComissoesServicos:()=>{}});
  vm.runInContext(lerFonte('ui/cadastros.js'),ctx);
  vm.runInContext('renderOverridesSection(state.catalog.profissionais[0])',ctx);
  assert.match(lista.innerHTML,/data-comissao-tipo="padrao"/);
  assert.doesNotMatch(lista.innerHTML,/40%/);
  const ctx2=vm.createContext({state:ctx.state,stateBus:{addEventListener(){}},escapeHtml:String,centsToBRL:String,sessionPode:()=>true});
  vm.runInContext(lerFonte('ui/fichas.js'),ctx2);
  const html=vm.runInContext('renderFichaProfServicos(state.catalog.profissionais[0])',ctx2);
  assert.match(html,/data-comissao-tipo="efetiva"/);
  assert.doesNotMatch(html,/40% comissão/);
});

test('leitura de comissão apresenta origem e zero explícito e ignora elementos que já saíram da tela',async()=>{
  const nodes=[{dataset:{comissaoServico:'s1',comissaoTipo:'padrao'},textContent:'Consultando',isConnected:true},
    {dataset:{comissaoServico:'s1',comissaoTipo:'efetiva'},textContent:'Consultando',isConnected:true},
    {dataset:{comissaoServico:'s1',comissaoTipo:'efetiva'},textContent:'Consultando',isConnected:false}];
  const ctx=vm.createContext({api:async()=>[{servico_id:'s1',comissao_padrao:{pct:50,origem:'cargo'},comissao_efetiva:{pct:0,origem:'override_profissional'}}],container:{querySelectorAll:()=>nodes}});
  vm.runInContext(lerFonte('utils.js'),ctx);
  await vm.runInContext("preencherComissoesServicos('p1',container,()=>true)",ctx);
  assert.equal(nodes[0].textContent,'50% · Cargo');
  assert.equal(nodes[1].textContent,'0% · Personalizada');
  assert.equal(nodes[2].textContent,'Consultando');
});

test('comissão sem fonte ou após mudança de contexto não apresenta percentual fictício',async()=>{
  const node={dataset:{comissaoServico:'s1',comissaoTipo:'padrao'},textContent:'Consultando',isConnected:true};
  let consultas=0;
  const ctx=vm.createContext({api:async()=>{consultas++;throw new Error('offline');},container:{querySelectorAll:()=>[node]}});
  vm.runInContext(lerFonte('utils.js'),ctx);
  await vm.runInContext("preencherComissoesServicos('p1',container,()=>false)",ctx);
  assert.equal(node.textContent,'Consultando');
  await vm.runInContext("preencherComissoesServicos('p1',container,()=>true)",ctx);
  assert.equal(node.textContent,'Comissão indisponível');
  assert.equal(consultas,2);
});
