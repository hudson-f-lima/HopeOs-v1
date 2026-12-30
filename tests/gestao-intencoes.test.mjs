import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const ler=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const html=ler('apps/business/index.html');
const app=ler('apps/business/js/app.js');
const menu=html.split('<div class="gestao-grupos" id="subtabRow">')[1].split('</section>\n  </main>')[0];
const attr=(b,k)=>b.match(new RegExp('\\b'+k+'="([^"]+)"'))?.[1]??null;
const baseline=[{"id": "subtabBtnEscalas", "data-subtab": "escalas", "aria-controls": "subtab-escalas", "aria-haspopup": "dialog", "class": "gestao-atalho subtab-btn hidden", "data-termos": "agenda e atendimento expediente folga"}, {"id": "subtabBtnRegras", "data-subtab": "regras", "aria-controls": "subtab-regras", "aria-haspopup": "dialog", "class": "gestao-atalho subtab-btn hidden", "data-termos": "agenda e atendimento antecedência tolerância atraso faltas no-show intervalo buffer sugestão de horários"}, {"id": "subtabBtnIdentidade", "data-subtab": "identidade", "aria-controls": "subtab-identidade", "aria-haspopup": "dialog", "class": "gestao-atalho subtab-btn hidden", "data-termos": "marca logo tema cores white-label aparencia escuro claro"}, {"id": "subtabBtnAparencia", "data-subtab": "aparencia", "aria-controls": "subtab-aparencia", "aria-haspopup": "dialog", "class": "gestao-atalho subtab-btn", "data-termos": "neste aparelho zoom grade passo arraste tema claro escuro aparência"}, {"id": "subtabBtnOnline", "data-subtab": "online", "aria-controls": "subtab-online", "aria-haspopup": "dialog", "class": "gestao-atalho subtab-btn hidden", "data-termos": "agenda e atendimento link"}, {"id": null, "data-subtab": "espera", "aria-controls": "subtab-espera", "aria-haspopup": "dialog", "class": "gestao-atalho subtab-btn", "data-termos": "agenda e atendimento fila"}, {"id": null, "data-subtab": "profissionais", "aria-controls": "subtab-profissionais", "aria-haspopup": "dialog", "class": "gestao-atalho subtab-btn", "data-termos": "pessoas e acessos"}, {"id": "subtabBtnEquipe", "data-subtab": "equipe", "aria-controls": "subtab-equipe", "aria-haspopup": "dialog", "class": "gestao-atalho subtab-btn hidden", "data-termos": "pessoas e acessos permissões convites usuários"}, {"id": null, "data-subtab": "servicos", "aria-controls": "subtab-servicos", "aria-haspopup": "dialog", "class": "gestao-atalho subtab-btn", "data-termos": "serviços e produtos duração preço"}, {"id": null, "data-subtab": "produtos", "aria-controls": "subtab-produtos", "aria-haspopup": "dialog", "class": "gestao-atalho subtab-btn", "data-termos": "serviços e produtos estoque"}, {"id": "subtabBtnPlanos", "data-subtab": "planos", "aria-controls": "subtab-planos", "aria-haspopup": "dialog", "class": "gestao-atalho subtab-btn hidden", "data-termos": "clientes e assinaturas clube"}, {"id": null, "data-subtab": "clientes", "aria-controls": "subtab-clientes", "aria-haspopup": "dialog", "class": "gestao-atalho subtab-btn", "data-termos": "clientes e assinaturas cadastro"}, {"id": "subtabBtnAssinantes", "data-subtab": "assinantes", "aria-controls": "subtab-assinantes", "aria-haspopup": "dialog", "class": "gestao-atalho subtab-btn hidden", "data-termos": "clientes e assinaturas inadimplente"}, {"id": "subtabBtnSaasConta", "data-subtab": "saas-conta", "aria-controls": "subtab-saas-conta", "aria-haspopup": "dialog", "class": "gestao-atalho subtab-btn hidden", "data-termos": "plano unidades créditos carteira recarga pix sms whatsapp cobrança assinatura sistema"}, {"id": null, "data-subtab": "formas", "aria-controls": "subtab-formas", "aria-haspopup": "dialog", "class": "gestao-atalho subtab-btn", "data-termos": "financeiro taxas pix cartão"}, {"id": "subtabBtnComissoes", "data-subtab": "comissoes", "aria-controls": "subtab-comissoes", "aria-haspopup": "dialog", "class": "gestao-atalho subtab-btn hidden", "data-termos": "financeiro"}, {"id": "gestaoCaixa", "data-subtab": null, "aria-controls": "folhaCaixa", "aria-haspopup": null, "class": "gestao-atalho hidden", "data-termos": "financeiro"}, {"id": "navMetas", "data-subtab": null, "aria-controls": "tab-metas", "aria-haspopup": null, "class": "gestao-atalho hidden", "data-termos": "financeiro desempenho"}, {"id": "btnAbrirAssistente", "data-subtab": null, "aria-controls": null, "aria-haspopup": null, "class": "gestao-atalho hidden", "data-termos": "pessoas e acessos onboarding"}];

test('cinco disclosures nativos inicialmente abertos conservam os 19 destinos e seus atributos/RBAC',()=>{
  const grupos=[...menu.matchAll(/<details[^>]*class="gestao-grupo"[^>]*>[\s\S]*?<\/details>/g)].map(x=>x[0]);
  assert.equal(grupos.length,5);assert.ok(grupos.every(g=>/<details[^>]*\bopen\b/.test(g)));
  const novos=grupos.flatMap(g=>[...g.matchAll(/<button[^>]*>[\s\S]*?<\/button>/g)].map(m=>m[0]));
  assert.equal(novos.length,19);
  for(const b of baseline){
    const n=novos.find(n=>attr(n,'id')===b.id&&attr(n,'data-subtab')===b['data-subtab']);
    assert.ok(n,JSON.stringify(b));for(const key of ['class','aria-controls','aria-haspopup'])assert.equal(attr(n,key),b[key]);
    assert.ok(attr(n,'data-termos').includes(b['data-termos']));
  }
});
function fixture(){
  const busca={value:''}, aviso={textContent:'',classList:{toggle(){}}};
  const grupo=(nome,defs)=>{
    const g={open:true,hidden:false,querySelector:()=>({textContent:nome}),querySelectorAll:()=>g.botoes};
    g.botoes=defs.map(([id,texto,termos,oculto])=>({id,textContent:texto,dataset:{termos},hidden:false,classList:{contains:()=>!!oculto},closest:()=>g}));
    return g;
  };
  const agenda=grupo('Agenda',[['subtabBtnAparencia','Zoom e passo do arraste','agenda zoom'],['subtabBtnEscalas','Horários e escalas','escalas']]);
  const equipe=grupo('Equipe',[['subtabBtnEquipe','Equipe e acessos','equipe',true],['subtabBtnComissoes','Regras de comissão','financeiro']]);
  const grupos=[agenda,equipe],todos=grupos.flatMap(g=>g.botoes);let consultas=0;
  const ctx=vm.createContext({document:{getElementById:id=>id==='buscaGestao'?busca:id==='gestaoSemResultados'?aviso:{classList:{toggle(){}}},querySelectorAll:s=>s==='.gestao-grupo'?grupos:todos},
    buscar:(q,b,{texto})=>{consultas++;return {certos:q?b.filter(x=>texto(x).toLowerCase().includes(q)):[],parecidos:[]}},AVISO_PARECIDOS:'Parecidos, confira'});
  const inicio=app.indexOf('let gestaoAntesDaBusca');
  vm.runInContext(app.slice(inicio>=0?inicio:app.indexOf('function filtrarGestao('),app.indexOf('// Isola falhas de montagem da Gestão')),ctx);
  return {ctx,busca,aviso,agenda,equipe,filtrar:q=>{busca.value=q;vm.runInContext('filtrarGestao()',ctx)},revelar:b=>{ctx.btn=b;return vm.runInContext('revelarAtalhoGestao(btn)',ctx)},consultas:()=>consultas};
}
test('buscar abre grupo correspondente, ignora sem permissão e limpar restaura a expansão escolhida',()=>{
  const f=fixture();f.agenda.open=false;f.filtrar('zoom');
  assert.equal(f.agenda.open,true);assert.equal(f.equipe.hidden,true);assert.equal(f.equipe.botoes[0].hidden,true);
  f.filtrar('equipe e acessos');assert.equal(f.equipe.hidden,true);assert.equal(f.aviso.textContent,'Nenhum recurso encontrado.');
  f.filtrar('');assert.equal(f.agenda.open,false);assert.equal(f.equipe.open,true);assert.equal(f.agenda.botoes[0].hidden,false);assert.equal(f.consultas(),3);
});
test('atalho D083 reabre intenção recolhida/filtrada sem liberar destino negado por RBAC',()=>{
  const f=fixture();f.agenda.open=false;f.filtrar('financeiro');
  const alvo=f.agenda.botoes[0];assert.equal(alvo.hidden,true);
  assert.equal(f.revelar(alvo),true);assert.equal(f.busca.value,'');assert.equal(f.agenda.open,true);assert.equal(alvo.hidden,false);
  assert.equal(f.revelar(f.equipe.botoes[0]),false);
});
