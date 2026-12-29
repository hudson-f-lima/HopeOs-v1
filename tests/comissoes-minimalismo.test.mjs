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
