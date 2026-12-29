// E2E: mudança de intenção enquanto o pedido espera leitura ou prévia.
const { chromium } = require('playwright');
const { randomUUID } = require('crypto');
const novo = require('./montar-agendamento');
const API = 'http://127.0.0.1:3399';
const APP = `http://127.0.0.1:5599/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const plantar = async (t, linhas) => { const r = await fetch(`${API}/__db/${t}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(linhas) }); if (!r.ok) throw new Error(`não plantou ${t}: ${r.status}`); };
const dia = n => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`); if (!ok) falhas.push(rotulo); };

(async () => {
  const empresa = (await db('empresas'))[0];
  await plantar('clientes', [{ id: randomUUID(), empresa_id: empresa.id, nome: 'Outro Cliente', ativo: true }]);
  const b = await chromium.launch();
  const erros = [];
  const entrar = async (email, largura = 360) => {
    const ctx = await b.newContext({ viewport: { width: largura, height: 740 }, timezoneId: 'America/Sao_Paulo' });
    await ctx.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(e.violatedDirective)); });
    const p = await ctx.newPage();
    p.on('pageerror', e => erros.push(e.message));
    p.on('dialog', d => { erros.push('janela do navegador: ' + d.message().slice(0, 60)); d.dismiss(); });
    await p.goto(APP); await p.waitForSelector('#loginScreen:not(.hidden)');
    await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
    await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });
    await p.click('#navAgenda'); await p.waitForTimeout(500);
    return p;
  };
  const situacao = (p, re) => p.waitForFunction(r => new RegExp(r).test(document.getElementById('anSituacao').innerText), re.source, { timeout: 8000 }).then(() => true, () => false);
  const mostra = (p, s, re) => p.waitForFunction(([s, r]) => new RegExp(r).test(document.querySelector(s).innerText), [s, re.source], { timeout: 8000 }).then(() => true, () => false);
  const p = await entrar('recepcao@dev.local');


  const montar = async d => {
    await novo.abrirPeloMais(p); await novo.escolherCliente(p, 'Cliente Teste');
    await novo.escolherServico(p,'Corte'); await novo.escolherProfissional(p,'Bruno');
    await novo.definirQuando(p,dia(d),'09:00');
    if (!await situacao(p,/^Livre/)) throw new Error('fixture sem horário livre');
  };
  for (const [d, serie] of [[24,false],[25,true]]) {
    await montar(d);
    if (serie) await novo.repetir(p,'semanal',3);
    const rota = serie ? '**/api/agenda/series/previa' : '**/api/agenda?data=' + dia(d);
    const gravacoes=[];
    const contar=r=>{if(r.method()==='POST' && /\/api\/agenda(\/atendimentos|\/series)?$/.test(r.url())) gravacoes.push(r.postDataJSON());};
    p.on('request',contar);
    let liberar,lendo; const espera=new Promise(ok=>{liberar=ok;}); const leu=new Promise(ok=>{lendo=ok;});
    await p.route(rota,async r=>{lendo();await espera;await r.continue();});
    await novo.agendar(p); await leu;
    const travado=!(await p.isEnabled('#anQuando')) && !(await p.isEnabled('#anCliente'));
    // O bloqueio de clique não substitui a validação da intenção na fronteira do envio.
    await p.evaluate(d=>{document.getElementById('agData').value=d;},dia(d+1));
    liberar();
    const avisou=await mostra(p,'body',/agendamento mudou antes do envio/i);
    await p.waitForTimeout(300);
    confere((serie?'série':'individual')+': não grava pedido alterado durante leitura', !gravacoes.length && avisou && travado && await p.isEnabled('#anQuando'),JSON.stringify({gravacoes,avisou,travado}));
    p.off('request',contar); await p.unroute(rota);
    if(await p.isVisible('#modalNovoAgendamento')) await novo.sair(p);
  }

  // O envio incerto só aparece na segunda conferência, após fechar e abrir outra janela.
  // O fixture é exclusivamente a memória do E2E; não há escrita em banco publicado.
  await montar(26);
  const duracaoAnterior=Number((await p.locator('#anItens .co-item-desc small').first().innerText()).match(/\d+/)[0]);
  let pedidoAnterior;
  await p.route('**/api/agenda', async r => { if(r.request().method()!=='POST') return r.continue(); pedidoAnterior=r.request().postDataJSON(); await r.abort(); });
  await novo.agendar(p);
  if (!await situacao(p,/Não sei se/)) throw new Error('fixture sem envio incerto');
  await p.unroute('**/api/agenda');
  const rotaIncerta='**/api/agenda?data='+dia(26);
  await p.click('#btnAnFalta');
  if (!await mostra(p,'body',/não apareceu na agenda/)) throw new Error('fixture sem primeira conferência');
  let liberarIncerta,lendoIncerta;const seguraIncerta=new Promise(ok=>{liberarIncerta=ok;});const leuIncerta=new Promise(ok=>{lendoIncerta=ok;});
  await p.route(rotaIncerta,async r=>{lendoIncerta();await seguraIncerta;await r.continue();});
  const novos=[];const contarNovo=r=>{if(r.method()==='POST' && /\/api\/agenda(\/atendimentos|\/series)?$/.test(r.url())) novos.push(r.url());};
  p.on('request',contarNovo);await novo.agendar(p);await leuIncerta;await novo.sair(p);
  await novo.abrirPeloMais(p);await novo.escolherCliente(p,'Outro Cliente');
  await plantar('agendamentos',[{id:randomUUID(),empresa_id:empresa.id,cliente_id:pedidoAnterior.clienteId,servico_id:pedidoAnterior.servicoId,profissional_id:pedidoAnterior.profissionalId,data:pedidoAnterior.data,horario:pedidoAnterior.horario+':00',duracao_min:duracaoAnterior,status:'agendado'}]);
  liberarIncerta();
  confere('horário anterior encontrado: avisa sem gravar ou alterar a nova janela', await mostra(p,'body',/O horário anterior está na agenda/) && !novos.length && await p.isVisible('#modalNovoAgendamento') && await mostra(p,'#anCliente',/Outro Cliente/),JSON.stringify(novos));
  p.off('request',contarNovo);await p.unroute(rotaIncerta);await novo.sair(p);
  confere('sem erro de página nem janela do navegador',!erros.length,JSON.stringify(erros));
  await b.close();
  console.log(falhas.length ? 'FALHAS: '+falhas.join('; ') : 'TUDO OK');
  if(falhas.length) process.exitCode=1;
})().catch(e=>{console.error('E2E FALHOU',e.message);process.exit(1);});
