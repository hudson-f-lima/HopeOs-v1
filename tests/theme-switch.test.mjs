import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const source=read('apps/business/js/ui/tema.js');
function montar(codigo=source,valor=null,bloquear=false){
  const attrs=new Map(),storage=new Map(valor?[['hopeos.tema',valor]]:[]),gravacoes=[];
  const controle=value=>({value,checked:false,attrs:new Map(),listeners:[],setAttribute(k,v){this.attrs.set(k,v);},addEventListener(type,fn){this.listeners.push({type,fn});},change(){for(const l of this.listeners)if(l.type==='change')l.fn({currentTarget:this});}});
  const radios=['auto','claro','escuro'].map(controle),input=controle(''),media={matches:false,addEventListener(type,fn){this.changed=fn;}};
  const root={setAttribute:(k,v)=>attrs.set(k,v),getAttribute:k=>attrs.get(k)||null,removeAttribute:k=>attrs.delete(k),style:{setProperty(){},removeProperty(){}}};
  const context={document:{documentElement:root,getElementById:()=>input,querySelectorAll:s=>s==='input[name="tema"]'?radios:[]},window:{matchMedia:()=>media},localStorage:{getItem:k=>storage.get(k)||null,setItem(k,v){if(bloquear)throw Error('storage indisponível');gravacoes.push(k);storage.set(k,v);},removeItem(k){if(bloquear)throw Error('storage indisponível');gravacoes.push(k);storage.delete(k);}},derivarTokensMarca:()=>null};
  const api=vm.runInNewContext(codigo.replace(/^import .*;\n/gm,'').replace(/^export /gm,'')+';({initTema,aplicarTemaEmpresa,limparTemaEmpresa});',context);
  api.initTema();return{...api,attrs,storage,gravacoes,radios,input,media};
}
test('switch usa a preferência existente, sincroniza Minha conta e persiste no próximo boot',()=>{
  const conferir=m=>{m.input.checked=true;m.input.change();assert.equal(m.attrs.get('data-theme'),'dark');assert.equal(m.input.attrs.get('aria-checked'),'true');assert.equal(m.storage.get('hopeos.tema'),'escuro');assert.equal(m.radios.find(r=>r.checked).value,'escuro');};
  const m=montar();conferir(m);const novo=montar(source,m.storage.get('hopeos.tema'));assert.equal(novo.input.checked,true);
  const claro=m.radios.find(r=>r.value==='claro');claro.checked=true;claro.change();assert.equal(m.input.checked,false);assert.equal(m.input.attrs.get('aria-checked'),'false');assert.equal(m.attrs.get('data-theme'),'light');
  m.initTema();assert.equal(m.input.listeners.length,1,'login não duplica o listener');
  const mutante=source.replace("escolherTema(ev.currentTarget.checked ? 'escuro' : 'claro');",'/* controle negativo: handler desligado */');
  assert.throws(()=>conferir(montar(mutante)),assert.AssertionError,'mesma asserção detecta switch inerte');
});
test('Automático segue marca/sistema e troca de contexto não persiste dados de empresa/unidade',()=>{
  const m=montar();m.aplicarTemaEmpresa({themeMode:'dark'});assert.equal(m.input.checked,true);m.aplicarTemaEmpresa({themeMode:'light'});assert.equal(m.input.checked,false);assert.equal(m.gravacoes.length,0);
  m.input.checked=true;m.input.change();m.aplicarTemaEmpresa({themeMode:'light'});assert.equal(m.input.checked,true,'escolha pessoal prevalece');
  const auto=m.radios.find(r=>r.value==='auto');auto.checked=true;auto.change();assert.equal(m.input.checked,false);assert.equal(m.storage.has('hopeos.tema'),false);
  m.limparTemaEmpresa();m.media.matches=true;m.media.changed();assert.equal(m.input.checked,true);m.media.matches=false;m.media.changed();assert.equal(m.input.checked,false);assert.ok(m.gravacoes.every(k=>k==='hopeos.tema'));
});
test('localStorage indisponível não impede a aplicação imediata nem inventa persistência',()=>{
  const m=montar(source,null,true);m.input.checked=true;assert.doesNotThrow(()=>m.input.change());assert.equal(m.attrs.get('data-theme'),'dark');assert.equal(m.input.attrs.get('aria-checked'),'true');assert.equal(m.storage.size,0);
});
test('MIT, escopo CSS, movimento reduzido, CSP e registro modular preservados',()=>{
  const css=read('apps/business/css/theme-switch.css'),html=read('apps/business/index.html');
  assert.ok(css.startsWith('/*\n * From Uiverse.io by andrew-demchenk0 - [https://uiverse.io/andrew-demchenk0/honest-stingray-90](https://uiverse.io/andrew-demchenk0/honest-stingray-90)\n * MIT License, Copyright (c) andrew-demchenk0 (A)\n */'));
  for(const color of ['#73C0FC','#183153','#e8e8e8'])assert.ok(css.includes(color));assert.ok(html.includes('fill="#ffd43b"'));
  assert.doesNotMatch(css,/\.(switch|sun|moon|input|slider)\b/);assert.match(css,/prefers-reduced-motion:reduce/);assert.match(css,/:focus-visible/);
  const trecho=html.slice(html.indexOf('<!-- From Uiverse.io'),html.indexOf('<label for="agZoom">'));
  assert.match(trecho,/MIT License, Copyright \(c\) andrew-demchenk0 \(A\)/);assert.match(trecho,/role="switch"/);assert.doesNotMatch(trecho,/<script|<style|\son\w+=|\sstyle=/i);
  for(const p of ['apps/business/index.html','scripts/public-assets.json','apps/business/service-worker.js'])assert.ok(read(p).includes('css/theme-switch.css'));
});
