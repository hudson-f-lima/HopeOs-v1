// E2E (Playwright/Chromium, 360×740): novo agendamento quando a resposta falha.
//   1) resposta perdida: a tela diz que não sabe, confere na agenda e não grava duas vezes, com um ou vários serviços;
//   2) resposta atrasada não fecha nem muda o agendamento seguinte;
//   3) outra pessoa entrou neste navegador: o formulário aberto não grava em nome dela.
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

  // 1) e 2) Resposta perdida e resposta atrasada.
  const noDia = async (d, h) => (await db('agendamentos')).filter(a => a.data === d && String(a.horario).startsWith(h) && a.status === 'agendado');
  const naGravacao = (rota, fazer) => p.route(rota, r => (r.request().method() === 'POST' ? fazer(r) : r.continue()));
  const montar = async (d, h, ...quais) => { await novo.abrirPeloMais(p); await novo.escolherCliente(p, 'Cliente Teste'); for (const q of quais) await novo.escolherServico(p, q); await novo.definirQuando(p, dia(d), h); await situacao(p, /^Livre/); };
  await montar(13, '09:00', 'Corte');
  await naGravacao('**/api/agenda', async r => { await r.fetch(); await r.abort(); });
  await novo.agendar(p);
  confere('gravou, mas a resposta se perdeu: diz que não sabe e não deixa agendar de novo', await situacao(p, /Não sei se o horário foi gravado/) && !(await p.isVisible('#btnConfirmarNovoAgendamento')) && await mostra(p, '#btnAnFalta', /Conferir na agenda/));
  await p.click('#btnAnFalta'); await p.waitForSelector('#modalNovoAgendamento', { state: 'hidden', timeout: 8000 }).catch(() => {});
  confere('conferir acha o horário e fecha, sem gravar outro', !(await p.isVisible('#modalNovoAgendamento')) && (await noDia(dia(13), '09:00')).length === 1, String((await noDia(dia(13), '09:00')).length));
  await p.unroute('**/api/agenda');
  if (await p.isVisible('#modalNovoAgendamento')) await novo.sair(p);
  await montar(13, '11:00', 'Corte');
  await naGravacao('**/api/agenda', r => r.abort());
  await novo.agendar(p); await situacao(p, /Não sei se/); await p.unroute('**/api/agenda');
  await p.click('#btnAnFalta'); await p.waitForSelector('#btnConfirmarNovoAgendamento:not(.hidden)', { timeout: 8000 }).catch(() => {});
  confere('não gravou: depois de conferir, deixa agendar', await p.isVisible('#btnConfirmarNovoAgendamento') && !(await noDia(dia(13), '11:00')).length);
  await novo.agendar(p); await p.waitForSelector('#modalNovoAgendamento', { state: 'hidden' });
  confere('e grava uma vez só', (await noDia(dia(13), '11:00')).length === 1);
  await montar(14, '09:00', 'Corte', 'Barba');
  await naGravacao('**/api/agenda/atendimentos', async r => { await r.fetch(); await r.abort(); });
  await novo.agendar(p);
  const duvidaDosDois = await situacao(p, /Não sei se o horário foi gravado/);
  await p.unroute('**/api/agenda/atendimentos');
  await p.click('#btnAnFalta').catch(() => {}); await p.waitForSelector('#modalNovoAgendamento', { state: 'hidden', timeout: 8000 }).catch(() => {});
  confere('dois serviços sem resposta: confere os dois na agenda', duvidaDosDois && !(await p.isVisible('#modalNovoAgendamento')));
  if (await p.isVisible('#modalNovoAgendamento')) await novo.sair(p);

  // Trocou a pessoa antes de conferir: o que foi gravado é outro pedido, e a tela diz com quem.
  await montar(17, '09:00', 'Barba');
  await naGravacao('**/api/agenda', async r => { await r.fetch(); await r.abort(); });
  await novo.agendar(p); await situacao(p, /Não sei se/); await p.unroute('**/api/agenda');
  await p.click('[data-item="0"]'); await p.click('#btnAnTirar'); await novo.escolherServico(p, 'Corte'); await novo.escolherProfissional(p, 'Bruno');
  await p.click('#btnAnFalta');
  confere('pedido trocado: diz com quem o primeiro foi gravado e continua aberto', await mostra(p, 'body', /09:00 de \d\d\/\d\d, com Ana, está na agenda\. Se quer outro/) && await p.isVisible('#modalNovoAgendamento'));
  await novo.sair(p);
  await montar(18, '09:00', 'Corte'); await novo.escolherProfissional(p, 'Ana'); await situacao(p, /^Livre/);
  await naGravacao('**/api/agenda', async r => { await r.fetch(); await r.abort(); });
  await novo.agendar(p); await situacao(p, /Não sei se/); await p.unroute('**/api/agenda');
  await novo.escolherProfissional(p, 'Bruno'); await p.click('#btnAnFalta');
  confere('só a pessoa mudou: também é outro pedido', await mostra(p, 'body', /com Ana, está na agenda\. Se quer outro/) && await p.isVisible('#modalNovoAgendamento'));
  await novo.sair(p);

  let soltarGravacao; const seguraGravacao = new Promise(ok => { soltarGravacao = ok; });
  await montar(15, '09:00', 'Corte');
  await naGravacao('**/api/agenda', async r => { await seguraGravacao; await r.continue(); });
  const saiu = p.waitForRequest(r => r.url().endsWith('/api/agenda') && r.method() === 'POST');
  await novo.agendar(p); await saiu; await novo.sair(p);
  await novo.abrirPeloMais(p); await novo.escolherCliente(p, 'Outro Cliente');
  const respondeu = p.waitForResponse(r => r.url().endsWith('/api/agenda') && r.request().method() === 'POST');
  soltarGravacao(); await respondeu; await p.waitForTimeout(600); await p.unroute('**/api/agenda');
  confere('resposta atrasada não fecha nem muda o agendamento seguinte', await p.isVisible('#modalNovoAgendamento') && await mostra(p, '#anCliente', /Outro Cliente/));
  await novo.sair(p);

  // Fechou e abriu outro enquanto a tela ainda conferia a agenda: nada foi enviado, e a tela diz isso.
  for (const [d, quais] of [[19, ['Corte']], [20, ['Corte', 'Barba']]]) {
    await montar(d, '09:00', ...quais);
    let soltarLeitura; const seguraLeitura = new Promise(ok => { soltarLeitura = ok; });
    const rota = '**/api/agenda?data=' + dia(d);
    let lendo; const leu = new Promise(ok => { lendo = ok; });
    await p.route(rota, async r => { lendo(); await seguraLeitura; await r.continue(); });
    await novo.agendar(p); await leu; await novo.sair(p);
    await novo.abrirPeloMais(p); await novo.escolherCliente(p, 'Outro Cliente');
    soltarLeitura();
    confere('fechou antes do envio (' + quais.length + '): diz que não gravou, sem falar em troca de acesso', await mostra(p, 'body', /O horário anterior não foi gravado: a janela foi fechada/) && !(await noDia(dia(d), '09:00')).length && await mostra(p, '#anCliente', /Outro Cliente/));
    await p.unroute(rota); await novo.sair(p);
  }

  // Fechou e ficou na agenda enquanto a tela ainda conferia: nada é enviado, com um serviço, vários ou série.
  let enviados = 0; const contar = r => { if (r.method() === 'POST' && /\/api\/agenda(\/atendimentos|\/series)?$/.test(r.url())) enviados++; };
  p.on('request', contar);
  for (const [d, quais, repete] of [[21, ['Corte']], [22, ['Corte', 'Barba']], [23, ['Corte'], true]]) {
    await montar(d, '09:00', ...quais);
    if (repete) await novo.repetir(p, 'semanal', 3);
    let soltar; const segura = new Promise(ok => { soltar = ok; });
    const rota = repete ? '**/api/agenda/series/previa' : '**/api/agenda?data=' + dia(d);
    let lendo; const leu = new Promise(ok => { lendo = ok; });
    await p.route(rota, async r => { lendo(); await segura; await r.continue(); });
    await novo.agendar(p); await leu; await novo.sair(p);
    soltar();
    const avisou = await mostra(p, 'body', /O horário não foi gravado: a janela foi fechada antes do envio/);
    await p.waitForTimeout(500);
    confere('fechou e não reabriu (' + (repete ? 'série' : quais.length) + '): nenhum envio, e a tela diz', avisou && !enviados && !(await noDia(dia(d), '09:00')).length, 'envios ' + enviados);
    enviados = 0; await p.unroute(rota);
  }
  p.off('request', contar);

  // 3) Outra pessoa entrou neste navegador: o formulário aberto não grava em nome dela.
  const po = await entrar('recepcao@dev.local');
  await novo.abrirPeloMais(po); await novo.semCliente(po); await novo.escolherServico(po, 'Corte'); await novo.escolherProfissional(po, 'Bruno'); await novo.definirQuando(po, dia(16), '09:00');
  await po.waitForFunction(() => /^Livre/.test(document.getElementById('anSituacao').innerText));
  const pa = await entrar('admin@dev.local');
  const acesso = await pa.evaluate(() => Object.entries(localStorage).filter(([k]) => /^hopeos\.(session|auth\.)/.test(k)));
  await pa.close();
  const gravacoes = [];
  po.on('request', r => { if (r.url().startsWith(API) && r.method() === 'POST' && !r.url().includes('combinacoes')) gravacoes.push(r.url()); });
  await po.evaluate(l => { for (const [k, v] of l) localStorage.setItem(k, v); document.getElementById('btnConfirmarNovoAgendamento').click(); }, acesso);
  await po.waitForTimeout(1500);
  confere('com outro acesso no navegador, nada é gravado', acesso.length > 0 && !gravacoes.length, JSON.stringify(gravacoes));
  await po.close();

  // 4) A confirmação do app (encaixe, fora do horário) abre no meio da tela, e não presa no canto.
  await p.evaluate(async () => { (await import('/js/utils.js')).confirmAction({ title: 'Fora do horário', message: 'A unidade não abre neste dia. Agendar mesmo assim?' }); });
  const sobra = await p.evaluate(() => { const q = document.getElementById('conflict-dialog').getBoundingClientRect(); return { esquerda: q.left, direita: innerWidth - q.right, cima: q.top, baixo: innerHeight - q.bottom }; });
  confere('confirmação centralizada', sobra.esquerda >= 8 && Math.abs(sobra.esquerda - sobra.direita) <= 1 && Math.abs(sobra.cima - sobra.baixo) <= 1, JSON.stringify(sobra));
  await p.click('#confirm-action-cancel');

  confere('sem erro de página nem janela do navegador', !erros.length, JSON.stringify(erros));
  await b.close();
  console.log(falhas.length ? `FALHAS: ${falhas.join('; ')}` : 'TUDO OK');
  if (falhas.length) process.exitCode = 1;
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
