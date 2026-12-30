import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const src=readFileSync(new URL('../apps/business/js/ui/painelRitmo.js',import.meta.url),'utf8').replace(/^import [\s\S]*?;$/gm,'').replace(/^export /gm,'');
const ctx=vm.createContext({centsToBRL:x=>'R$ '+x,escapeHtml:String});
vm.runInContext(src,ctx);
const face=vm.runInContext('textoDaFace',ctx), render=vm.runInContext('htmlRitmo',ctx);
const d=m=>({salao:{meta:{metaMesCentavos:100000,realizadoAteOntemCentavos:0,diasRestantes:10,metaDiaCentavos:10000,feitoHojeCentavos:0,jaNaAgendaCentavos:10000,faltaCentavos:0,faltaPorClienteCentavos:null,...m}},profissionais:[]});

test('previsão na agenda não vira vitória (face Caixa e bloco Dinheiro/Caixa)',()=>{
  const data=d({});assert.match(face(data),/coberta pela agenda/i);assert.doesNotMatch(face(data),/alcançada/i);
  const html=render(data);assert.match(html,/data-ritmo="prevista"/);assert.doesNotMatch(html,/data-ritmo="alcancada"/);assert.match(html,/Falta após agenda/);
});
test('vitória só após realizado atingir o alvo; falta positiva declara diferença após agenda',()=>{
  const ganhou=d({feitoHojeCentavos:10000,jaNaAgendaCentavos:0});
  assert.equal(face(ganhou),'Meta de hoje alcançada');assert.match(render(ganhou),/data-ritmo="alcancada"/);
  const falta=d({feitoHojeCentavos:4000,jaNaAgendaCentavos:3000,faltaCentavos:3000});
  assert.match(face(falta),/Falta R\$ 3000 após agenda/);assert.doesNotMatch(render(falta),/data-ritmo="alcancada"|data-ritmo="prevista"/);
});
test('zero sem dia restante ou campo ausente nunca é verde; mês já atingido é distinto de vitória diária',()=>{
  assert.equal(face(d({diasRestantes:0,metaDiaCentavos:0})),null);
  assert.equal(face(d({feitoHojeCentavos:null})),null);
  assert.equal(face(d({faltaCentavos:undefined})),null);
  const mes=d({metaDiaCentavos:0,realizadoAteOntemCentavos:100000,feitoHojeCentavos:0,jaNaAgendaCentavos:0});
  assert.equal(face(mes),'Meta do mês alcançada');
  assert.doesNotMatch(render(mes),/Meta de hoje alcançada/);
});
