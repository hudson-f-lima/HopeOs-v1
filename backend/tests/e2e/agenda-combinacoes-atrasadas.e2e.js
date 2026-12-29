// E2E (Playwright/Chromium, 360×740): "Ver outras combinações" quando a resposta chega atrasada.
// Busca antiga, com sucesso ou erro, não aparece nem é escolhida em outro pedido; reordenar vale só a última;
// e o que é gravado é o pedido novo. A prévia da repetição segue a mesma regra.
const { chromium } = require('playwright');
const { randomUUID } = require('crypto');
const novo = require('./montar-agendamento');
const API = 'http://127.0.0.1:3399';
const APP = `http://127.0.0.1:5599/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const plantar = async (t, linhas) => { const r = await fetch(`${API}/__db/${t}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(linhas) }); if (!r.ok) throw new Error(`não plantou ${t}: ${r.status}`); };
const dia = n => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const ddmm = d => d.slice(8) + '/' + d.slice(5, 7);
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`); if (!ok) falhas.push(rotulo); };

(async () => {
  // Um terceiro serviço, feito por quem já faz Corte: o pedido novo muda o dia e o serviço.
  const servicos = await db('servicos'); const corte = servicos.find(s => s.nome === 'Corte');
  const escova = { ...corte, id: randomUUID(), nome: 'Escova' };
  await plantar('servicos', [escova]);
  await plantar('profissional_servicos', (await db('profissional_servicos')).filter(v => v.servico_id === corte.id).map(v => ({ ...v, id: randomUUID(), servico_id: escova.id })));

  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 360, height: 740 }, timezoneId: 'America/Sao_Paulo' });
  const p = await ctx.newPage();
  const erros = [];
  p.on('pageerror', e => erros.push(e.message));
  await p.goto(APP); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', 'recepcao@dev.local'); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });
  await p.click('#navAgenda'); await p.waitForTimeout(500);

  // Segura as buscas da janela (com ordem e sem hora) que o teste escolher, e solta quando ele quiser.
  const presas = [];
  let segurar = () => false;
  await p.route('**/api/agenda/combinacoes', async r => {
    const corpo = r.request().postDataJSON();
    if (corpo.horario || !corpo.ordem || !segurar(corpo)) return r.continue();
    const falhar = await new Promise(solta => presas.push(solta));
    return falhar ? r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false, error: { message: 'Falha antiga' } }) }) : r.continue();
  });
  const chegou = async n => { for (let i = 0; i < 80 && presas.length < n; i++) await p.waitForTimeout(100); if (presas.length < n) throw new Error('a busca não saiu'); };
  const soltar = async (i, falhar = false) => { const veio = p.waitForResponse(r => r.url().endsWith('/api/agenda/combinacoes')); presas[i](falhar); await veio; await p.waitForTimeout(400); };
  const janela = () => p.innerText('#atendimentoDialog');
  const opcoes = () => p.locator('#atendimentoOpcoes .at-opcao').count();
  const [A, B] = [dia(13), dia(14)];

  await novo.abrirPeloMais(p); await novo.escolherCliente(p, 'Cliente Teste');
  await novo.escolherServico(p, 'Corte'); await novo.escolherServico(p, 'Barba'); await novo.definirQuando(p, A, '09:00');
  await p.waitForFunction(() => /^Livre/.test(document.getElementById('anSituacao').innerText));
  segurar = c => c.data === A;
  await p.click('#btnAnCombinacoes'); await chegou(1);
  await p.click('#btnAtendimentoFechar');

  // Pedido novo: outro dia e Escova no lugar do Corte.
  await p.click('[data-item="0"]'); await p.click('#btnAnTirar'); await novo.escolherServico(p, 'Escova'); await novo.definirQuando(p, B, '10:00');
  await p.waitForFunction(() => /^Livre/.test(document.getElementById('anSituacao').innerText));
  segurar = () => false;
  await p.click('#btnAnCombinacoes'); await p.waitForSelector('#atendimentoOpcoes .at-opcao');
  await soltar(0);
  let t = await janela();
  confere('busca antiga não troca as opções do pedido novo', t.includes(ddmm(B)) && /Escova/.test(t) && !/Corte com/.test(t), t.slice(0, 160).replace(/\s+/g, ' '));
  await p.click('#btnAtendimentoFechar');

  // Duas ordens seguidas: vale a última, mesmo que a primeira chegue depois, com sucesso ou com erro.
  for (const falhar of [false, true]) {
    presas.length = 0; segurar = c => c.ordem === 'espera';
    await p.selectOption('#atendimentoOrdem', 'padrao', { force: true }).catch(() => {});
    await p.click('#btnAnCombinacoes'); await p.waitForSelector('#atendimentoOpcoes .at-opcao');
    await p.selectOption('#atendimentoOrdem', 'espera'); await chegou(1);
    confere('reordenando, a opção antiga não pode ser tocada', !(await opcoes()));
    await p.selectOption('#atendimentoOrdem', 'inicio'); await p.waitForSelector('#atendimentoOpcoes .at-opcao');
    const antes = await janela();
    await soltar(0, falhar);
    confere('reordenar: ' + (falhar ? 'erro antigo' : 'resposta antiga') + ' não entra', await janela() === antes);
    await p.selectOption('#atendimentoOrdem', 'padrao'); await p.waitForSelector('#atendimentoOpcoes .at-opcao');
    await p.click('#btnAtendimentoFechar');
  }

  // Fechou sem reabrir: a resposta não traz nada de volta. Depois escolhe e grava exatamente o pedido novo.
  presas.length = 0; segurar = () => true;
  await p.click('#btnAnCombinacoes'); await chegou(1); await p.click('#btnAtendimentoFechar'); await soltar(0);
  confere('fechada, a janela não recebe opções', !(await opcoes()));
  segurar = () => false;
  await p.click('#btnAnCombinacoes'); await p.waitForSelector('#atendimentoOpcoes .at-opcao');
  await p.locator('#atendimentoOpcoes .at-opcao').first().click();
  await p.waitForFunction(() => /^Livre/.test(document.getElementById('anSituacao').innerText));
  const envio = p.waitForRequest(r => r.url().endsWith('/api/agenda/atendimentos') && r.method() === 'POST');
  await novo.agendar(p);
  const corpo = (await envio).postDataJSON();
  await p.waitForSelector('#modalNovoAgendamento', { state: 'hidden' });
  const barba = servicos.find(s => s.nome === 'Barba');
  confere('grava o dia e os serviços do pedido novo', corpo.data === B && corpo.etapas.map(e => e.servicoId).sort().join() === [escova.id, barba.id].sort().join(), JSON.stringify(corpo));

  // Prévia da repetição: a antiga não descreve a data nova.
  let soltarPrevia; const previaPresa = new Promise(ok => { soltarPrevia = ok; });
  await novo.abrirPeloMais(p); await novo.escolherCliente(p, 'Cliente Teste'); await novo.escolherServico(p, 'Corte'); await novo.escolherProfissional(p, 'Bruno'); await novo.definirQuando(p, dia(15), '09:00');
  await p.route('**/api/agenda/series/previa', async r => { if (r.request().postDataJSON().horario === '09:00') await previaPresa; await r.continue(); });
  const pediu = p.waitForRequest('**/api/agenda/series/previa');
  await novo.repetir(p, 'semanal'); await pediu;
  await novo.definirQuando(p, dia(15), '11:00');
  await p.click('#agRepetirBox');
  await p.waitForFunction(() => /às 11:00/.test(document.getElementById('anRepetirPrevia').innerText));
  const velha = p.waitForResponse('**/api/agenda/series/previa'); soltarPrevia(); await velha; await p.waitForTimeout(500);
  confere('prévia antiga da repetição não aparece', /às 11:00/.test(await p.innerText('#anRepetirPrevia')), await p.innerText('#anRepetirPrevia'));

  confere('sem erro de página', !erros.length, JSON.stringify(erros));
  await b.close();
  console.log(falhas.length ? `FALHAS: ${falhas.join('; ')}` : 'TUDO OK');
  if (falhas.length) process.exitCode = 1;
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
