import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const ler = path => readFileSync(new URL('../'+path, import.meta.url), 'utf8');
const css=ler('apps/business/css/app.css');
const tema=ler('apps/business/js/ui/tema.js');
const token=nome=>[...css.matchAll(new RegExp('--'+nome+':(#[0-9a-f]{6});','gi'))].map(m=>m[1]);
const rgb=hex=>hex.slice(1).match(/../g).map(x=>parseInt(x,16));
const linear=v=>{const s=v/255;return s<=.04045?s/12.92:((s+.055)/1.055)**2.4;};
const lum=c=>c.map(linear).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
const contraste=(a,b)=>{const [x,y]=[lum(a),lum(b)].sort((a,b)=>b-a);return (x+.05)/(y+.05);};
const mix=(a,b,op)=>a.map((v,i)=>v*op+b[i]*(1-op));
const ring=()=>css.match(/button:focus-visible,input:focus-visible,select:focus-visible(?:,[^{}]+)?\{([^}]+)\}/)?.[1];
test('anel de teclado no CSS base tem contraste >=3:1 em superfícies neutras claro/escuro',()=>{
  const outline=token('outline'), marca=token('brand-primary');
  assert.equal(outline.length,3,'claro, dark por preferência e dark explícito');
  const regra=ring();assert.ok(regra);
  const opacidade=regra.includes('color-mix')?Number(regra.match(/(\d+)%/)[1])/100:1;
  for(const n of ['bg-app','bg-app-light','bg-surface','surface-variant']){
    const surfaces=token(n);assert.equal(surfaces.length,3);
    surfaces.forEach((bg,i)=>{
      const fundo=rgb(bg), cor=regra.includes('var(--outline)')?rgb(outline[i]):mix(rgb(marca[i]),fundo,opacidade);
      assert.ok(contraste(cor,fundo)>=3,`${n} ${bg}: ${contraste(cor,fundo).toFixed(2)}:1`);
    });
  }
});
test('foco por teclado opaco e independente do white-label; foco posterior não cancela outline',()=>{
  const regra=ring();assert.match(regra,/outline:3px solid var\(--outline\);/);assert.match(regra,/outline-offset:3px/);
  for(const seletor of ['input:focus,select:focus','.input-light:focus']){
    const bloco=css.split(seletor+'{')[1].split('}')[0];assert.doesNotMatch(bloco,/outline\s*:\s*none/);
    assert.match(bloco,/border-color:var\(--(?:md-)?primary\)/);
  }
  assert.doesNotMatch(tema,/setProperty\(['"]--outline['"]/);
  const variaveis=tema.match(/const BRAND_VARS = (\[[^\]]+\])/)[1];assert.doesNotMatch(variaveis,/--outline/);
});
