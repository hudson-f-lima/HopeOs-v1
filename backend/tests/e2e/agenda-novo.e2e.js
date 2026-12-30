// E2E (Playwright/Chromium, 360×740): novo agendamento em cartões, sob a CSP de produção.
//   1) nome digitado e não escolhido, ou cliente novo não salvo, nunca vira horário sem cliente; sem cliente é escolha;
//   2) fechar limpa tudo: nada passa para o próximo cliente, nos dois jeitos de abrir;
//   3) o botão + não sugere hora que passou: oferece os primeiros livres, que vêm do servidor;
//   4) o conflito aparece antes de gravar, com saídas, e o encaixe só para quem tem a permissão;
//   5) serviço e pessoa de costume, próximo horário do cliente; vários serviços sem confirmação do navegador;
//   6) "Livre" só depois de o servidor conferir aquele dia, aquela hora e a duração inteira;
//   7) quem foi escolhido não pode: outra pessoa livre na mesma hora, trocando só quem não pode, ou o aviso de que ninguém pode;
//   8) sem rolagem lateral e com alvos de 44 px em 360 e 320 px.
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
  const profs = await db('profissionais'); const servicos = await db('servicos');
  const [ana, bruno] = ['Ana', 'Bruno'].map(n => profs.find(x => x.nome === n)); const barba = servicos.find(s => s.nome === 'Barba');
  const [fiel, ocupa] = ['Fiel da Barba', 'Quem Ocupa'].map(nome => ({ id: randomUUID(), empresa_id: empresa.id, nome, ativo: true }));
  await plantar('clientes', [fiel, ocupa]);
  const ag = (c, d, h, status) => ({ id: randomUUID(), empresa_id: empresa.id, profissional_id: ana.id, servico_id: barba.id, cliente_id: c.id, data: d, horario: h + ':00', duracao_min: 30, status, valor_centavos: 4000 });
  await plantar('agendamentos', [ag(fiel, dia(-40), '10:00', 'concluido'), ag(fiel, dia(-20), '10:00', 'concluido'), ag(fiel, dia(9), '10:00', 'agendado'), ag(ocupa, dia(1), '10:00', 'agendado'), ag(ocupa, dia(8), '10:00', 'agendado')]);
  // Fora da semana carregada: um horário ocupado e um bloqueio no meio do expediente.
  const s = await (await fetch(`${API}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@dev.local', password: 'dev12345' }) })).json();
  const bloquear = async (quem, d, inicio, fim) => {
    const r = await fetch(`${API}/api/disponibilidade/excecoes`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${s.data.access_token || s.data.session.access_token}` }, body: JSON.stringify({ profissionalId: quem.id, tipo: 'bloqueio', dataInicio: d, dataFim: d, periodos: [{ inicio, fim }], motivo: 'teste' }) });
    if (!r.ok) throw new Error('não criou o bloqueio: ' + r.status);
  };
  await bloquear(ana, dia(8), '11:00', '11:30'); await bloquear(bruno, dia(8), '11:00', '11:30'); await bloquear(ana, dia(12), '00:00', '23:59');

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
  const irParaAmanha = async p => {
    for (let i = 0; i < 2 && !(await p.locator(`[data-day="${dia(1)}"]`).count()); i++) { await p.click('#btnNextWeekMobile'); await p.waitForTimeout(800); }
    await p.locator(`[data-day="${dia(1)}"]`).first().click();
  };
  const gravados = async h => (await db('agendamentos')).filter(a => a.data === dia(1) && String(a.horario).startsWith(h) && a.status === 'agendado');
  const ver = (p, s) => p.locator(s).innerText();
  const situacao = (p, re) => p.waitForFunction(r => new RegExp(r).test(document.getElementById('anSituacao').innerText), re.source, { timeout: 8000 }).then(() => true, () => false);
  const mostra = (p, s, re) => p.waitForFunction(([s, r]) => new RegExp(r).test(document.querySelector(s).innerText), [s, re.source], { timeout: 8000 }).then(() => true, () => false);
  const medir = async (p, onde) => {
    const r = await p.evaluate(() => {
      const janela = document.querySelector('dialog[open]') || document.querySelector('.an-box');
      return { lateral: document.documentElement.scrollWidth - innerWidth, corta: janela.scrollWidth - janela.clientWidth,
        pequenos: [...janela.querySelectorAll('button, input, select')].map(e => [e.id || e.textContent.trim().slice(0, 20), e.getBoundingClientRect()]).filter(([, q]) => q.width && (q.height < 44 || q.width < 44)).map(([n, q]) => `${n} ${Math.round(q.width)}x${Math.round(q.height)}`) };
    });
    confere(`${onde}: sem rolagem lateral e alvos de 44 px`, r.lateral <= 0 && r.corta <= 1 && !r.pequenos.length, JSON.stringify(r));
  };

  const p = await entrar('recepcao@dev.local');

  // 1) Cliente: digitar não é escolher.
  await novo.abrirPeloMais(p);
  await medir(p, 'janela do cliente');
  await p.fill('#agCliente', 'Fiel da');
  confere('o nome digitado aparece no botão de cadastrar', await mostra(p, '#btnAgNovoCliente', /Cadastrar “Fiel da”/));
  await novo.fechar(p, '#dlgAgCliente');
  confere('nome digitado sem escolher: continua pedindo o cliente', await mostra(p, '#btnAnFalta', /Escolha o cliente/) && !(await p.isVisible('#btnConfirmarNovoAgendamento')));
  await p.click('#anCliente'); await p.click('#btnAgNovoCliente'); await p.fill('#agNovoClienteNome', 'Pessoa Nova'); await novo.fechar(p, '#dlgAgCliente');
  confere('cliente novo não salvo: continua pedindo o cliente', await mostra(p, '#btnAnFalta', /Escolha o cliente/));
  await p.click('#anCliente');
  confere('a janela do cliente reabre limpa', !(await p.isVisible('#agNovoCliente')) && await p.inputValue('#agCliente') === '');

  // 5) Costume e próximo horário; 3) primeiros livres.
  await novo.escolherCliente(p, 'Fiel da Barba');
  await p.waitForSelector('#anSugestoes .an-costume');
  confere('serviço de costume em primeiro', await mostra(p, '#anSugestoes .co-opcao', /Barba/) && await mostra(p, '#anSugestoes .co-opcao', /De costume/));
  confere('mostra o próximo horário do cliente', await mostra(p, '#anClienteDado', /Já tem horário/));
  confere('o botão + abre sem hora', await p.inputValue('#agHorario') === '');
  await p.click('#anSugestoes .an-costume');
  confere('o costume traz a pessoa', await mostra(p, '#anQuem', /Ana/));
  await p.waitForSelector('#anLivres [data-hora]');
  const livre = await p.locator('#anLivres [data-hora]').evaluateAll(l => l.map(x => ({ dia: x.dataset.dia, hora: x.dataset.hora })));
  confere('oferece de 1 a 3 primeiros livres, nenhum ocupado', livre.length >= 1 && livre.length <= 3 && !livre.some(x => x.dia === dia(1) && x.hora === '10:00'), JSON.stringify(livre));
  await medir(p, 'formulário com horários');

  // 4) Conflito antes de gravar.
  await novo.definirQuando(p, dia(1), '10:00');
  confere('horário ocupado: avisa antes de gravar, com o nome', await situacao(p, /Quem Ocupa/));
  await p.waitForSelector('#anLivres [data-hora]');
  confere('horário ocupado: saídas livres e encaixe, sem Agendar', await p.isVisible('#btnAnEncaixar') && !(await p.isVisible('#btnConfirmarNovoAgendamento')));
  await medir(p, 'formulário com conflito');
  await novo.definirQuando(p, dia(1), '09:50');
  confere('serviço que não cabe: diz até quando iria', await situacao(p, /Iria até 10:20/));
  const saida = await p.locator('#anLivres [data-hora]').first().getAttribute('data-hora');
  await p.locator('#anLivres [data-hora]').first().click();
  confere('um toque na saída resolve', await situacao(p, /^Livre/) && await p.inputValue('#agHorario') === saida);
  await novo.agendar(p); await p.waitForSelector('#modalNovoAgendamento', { state: 'hidden' });
  confere('grava com o cliente, o serviço e a pessoa', (await gravados(saida)).some(a => a.cliente_id === fiel.id && a.servico_id === barba.id && a.profissional_id === ana.id));

  // 4b) Encaixe de propósito.
  await novo.abrirPeloMais(p); await novo.escolherCliente(p, 'Cliente Teste'); await novo.escolherServico(p, 'Barba'); await novo.escolherProfissional(p, 'Ana'); await novo.definirQuando(p, dia(1), '10:00');
  await p.click('#btnAnEncaixar'); await p.waitForSelector('#modalNovoAgendamento', { state: 'hidden' });
  confere('encaixar grava o segundo das 10:00', (await gravados('10:00')).length === 2);
  await novo.abrirPeloMais(p); await novo.semCliente(p); await novo.escolherServico(p, 'Barba'); await novo.escolherProfissional(p, 'Ana'); await novo.definirQuando(p, dia(1), '14:00');
  confere('fora do expediente: avisa antes', await situacao(p, /Fora do horário/));
  await novo.definirQuando(p, dia(1), '12:30'); await situacao(p, /^Livre/);
  confere('sem cliente fica à vista', await mostra(p, '#anCliente', /Sem cliente/));
  await novo.agendar(p); await p.waitForSelector('#modalNovoAgendamento', { state: 'hidden' });
  confere('sem cliente, por escolha, grava sem cliente', (await gravados('12:30')).some(a => !a.cliente_id));

  // 7) Quem foi escolhido não pode: outra pessoa na mesma hora.
  const saidas = () => p.locator('#anLivres [data-hora]').allInnerTexts();
  await novo.abrirPeloMais(p); await novo.escolherCliente(p, 'Cliente Teste'); await novo.escolherServico(p, 'Corte'); await novo.escolherProfissional(p, 'Ana'); await novo.definirQuando(p, dia(8), '10:00');
  confere('um serviço: oferece outra pessoa na mesma hora', await mostra(p, '#anLivres', /10:00\s+com Bruno/), JSON.stringify(await saidas()));
  await novo.definirQuando(p, dia(8), '11:00');
  confere('ninguém pode nessa hora: a tela diz', await situacao(p, /Ninguém mais está livre às 11:00/), await ver(p, '#anSituacao'));
  await novo.escolherServico(p, 'Barba'); await novo.definirQuando(p, dia(8), '09:30');
  confere('dois serviços: troca só quem não pode', await mostra(p, '#anLivres', /09:30\s+Corte com Bruno/), JSON.stringify(await saidas()));
  await medir(p, 'conflito com dois serviços');
  await p.locator('#anLivres [data-hora]').filter({ hasText: 'Corte com Bruno' }).first().click();
  confere('um toque troca e fica livre', await situacao(p, /^Livre/) && await mostra(p, '#anItens [data-item="0"]', /Corte[^]*Bruno/) && await mostra(p, '#anItens [data-item="1"]', /Barba[^]*Ana/), await ver(p, '#anItens'));
  const naTela = (await p.locator('#anItens [data-item]').allInnerTexts()).map(x => x.replace(/^(\S+)\s+(\d\d:\d\d) às \S+ · (\S+)[^]*$/, '$1 $3 $2')).sort();
  await novo.agendar(p); await p.waitForSelector('#modalNovoAgendamento', { state: 'hidden' });
  const trocados = (await db('agendamentos')).filter(a => a.data === dia(8) && a.status === 'agendado' && a.cliente_id !== ocupa.id).map(a => [a.servico_id === barba.id ? 'Barba' : 'Corte', a.profissional_id === ana.id ? 'Ana' : 'Bruno', String(a.horario).slice(0, 5)].join(' ')).sort();
  confere('grava cada serviço com quem a tela mostrou', trocados.length === 2 && JSON.stringify(trocados) === JSON.stringify(naTela), JSON.stringify([trocados, naTela]));
  await novo.abrirPeloMais(p); await novo.escolherCliente(p, 'Cliente Teste'); await novo.escolherServico(p, 'Corte'); await novo.escolherProfissional(p, 'Ana'); await novo.definirQuando(p, dia(12));
  confere('sem hora: diz quem atende antes', await mostra(p, '#anLivres', /com Bruno/), JSON.stringify(await saidas()));
  await p.click('#anQuando');
  confere('dia sem vaga: a janela Quando mostra quem atende', await mostra(p, '#anOutros', /Bruno/));
  await medir(p, 'janela Quando sem vaga');
  await p.locator('#anOutros [data-hora]').first().click();
  confere('um toque escolhe a pessoa e a hora', await situacao(p, /^Livre/) && await mostra(p, '#anQuem', /Bruno/));
  await novo.sair(p);

  // 6) "Livre" só com a resposta do servidor. 3b) Desfazer cliente e pessoa já escolhidos.
  await novo.abrirPeloMais(p); await novo.escolherCliente(p, 'Cliente Teste'); await novo.escolherServico(p, 'Barba'); await novo.escolherProfissional(p, 'Ana');
  const nuncaLivre = async (rotulo, h) => {
    await p.evaluate(() => { window.__livre = false; new MutationObserver(() => { if (/^Livre/.test(document.getElementById('anSituacao').innerText)) window.__livre = true; }).observe(document.getElementById('anSituacao'), { childList: true, subtree: true, characterData: true }); });
    await novo.definirQuando(p, dia(8), h);
    const avisou = await situacao(p, /Não cabe/);
    confere(rotulo, avisou && !(await p.evaluate(() => window.__livre)), await ver(p, '#anSituacao'));
  };
  await nuncaLivre('ocupado em outra semana: nunca aparece "Livre"', '10:00');
  await nuncaLivre('bloqueio em outra semana: nunca aparece "Livre"', '11:00');
  await novo.definirQuando(p, dia(8), '12:00');
  confere('livre de verdade em outra semana: diz "Livre"', await situacao(p, /^Livre/));
  await p.route('**/api/agenda/combinacoes', r => r.abort());
  await novo.definirQuando(p, dia(8), '12:10');
  confere('sem resposta do servidor: "Sem conferir"', await situacao(p, /^Sem conferir/), await ver(p, '#anSituacao'));
  await p.unroute('**/api/agenda/combinacoes');
  await p.click('#anQuem'); await p.click('#btnAnQualquer'); await p.waitForTimeout(300);
  confere('"Quem estiver livre" tira a pessoa escolhida', await p.evaluate(() => !document.getElementById('agProfissional').value) && await p.evaluate(async () => (await import('/js/state.js')).state.fuzzyAgProfissional.getValue()) === null);
  await novo.semCliente(p); await p.waitForTimeout(300);
  confere('"Agendar sem cliente" tira o cliente escolhido', await mostra(p, '#anCliente', /Sem cliente/), await ver(p, '#anCliente'));
  await novo.sair(p);

  // 5b) Vários serviços, uma pessoa por serviço, tirar um.
  await novo.abrirPeloMais(p); await novo.escolherCliente(p, 'Cliente Teste'); await novo.escolherServico(p, 'Corte'); await novo.escolherServico(p, 'Barba');
  confere('com dois serviços, não oferece repetir', !(await p.isVisible('#agRepetirBox')));
  await p.click('[data-item="0"]'); await medir(p, 'janela do serviço'); await p.click('#btnAnTirar');
  confere('tirar o primeiro deixa o segundo', await p.locator('#anItens [data-item]').count() === 1 && await mostra(p, '#anItens', /Barba/));
  await novo.repetir(p, 'semanal', 3);
  confere('repetição resumida no cartão', await mostra(p, '#agRepetirBox', /Toda semana, 3 vezes/));

  // 2b) Resposta atrasada do cadastro rápido: o cliente entra no cadastro, mas não no agendamento de outra pessoa.
  await novo.sair(p);
  const atrasado = async (nome, depois) => {
    let soltar; const espera = new Promise(ok => { soltar = ok; });
    await p.route('**/api/clientes', async r => { if (r.request().method() === 'POST') await espera; await r.continue(); });
    await novo.abrirPeloMais(p); await p.click('#btnAgNovoCliente'); await p.fill('#agNovoClienteNome', nome); await p.click('#btnAgNovoClienteSalvar');
    await depois();
    const chegou = p.waitForResponse(r => r.url().endsWith('/api/clientes') && r.request().method() === 'POST');
    soltar(); await chegou; await p.waitForTimeout(400); await p.unroute('**/api/clientes');
    confere(`${nome}: o cliente ficou cadastrado`, (await db('clientes')).some(c => c.nome === nome));
  };
  await atrasado('Zulmira Atrasada', async () => { await novo.sair(p); await novo.abrirPeloMais(p); await novo.escolherCliente(p, 'Cliente Teste'); });
  confere('resposta atrasada não troca o cliente do agendamento seguinte', /Cliente Teste/.test(await ver(p, '#anCliente')), await ver(p, '#anCliente'));
  confere('e avisa que o cadastro não entrou nele', /Zulmira Atrasada foi cadastrado, mas não entrou/.test(await ver(p, 'body')));
  await novo.sair(p);
  await atrasado('Quirino Demorado', async () => { await novo.sair(p); await novo.abrirPeloMais(p); await p.click('#btnAgNovoCliente'); await p.fill('#agNovoClienteNome', 'Pessoa Seguinte'); });
  confere('resposta atrasada não fecha nem trava o cadastro seguinte', await p.isVisible('#agNovoCliente') && await p.inputValue('#agNovoClienteNome') === 'Pessoa Seguinte' && await p.isEnabled('#btnAgNovoClienteSalvar'));
  await novo.sair(p);
  await atrasado('Olavo Trocado', async () => { await novo.semCliente(p); });
  confere('"Agendar sem cliente" durante a espera continua valendo', /Sem cliente/.test(await ver(p, '#anCliente')), await ver(p, '#anCliente'));
  await novo.sair(p);
  await atrasado('Wanda Fechada', async () => { await novo.fechar(p, '#dlgAgCliente'); });
  confere('fechar só a busca, sem cliente antes: continua pedindo o cliente', await mostra(p, '#btnAnFalta', /Escolha o cliente/) && !/Wanda/.test(await ver(p, '#anCliente')), await ver(p, '#anCliente'));
  await novo.sair(p);
  await atrasado('Ximena Fechada', async () => {
    await novo.fechar(p, '#dlgAgCliente'); await novo.escolherCliente(p, 'Cliente Teste');
    await p.click('#anCliente'); await novo.fechar(p, '#dlgAgCliente');
  });
  confere('fechar a busca, com cliente antes: fica o de antes, no cartão e no que grava', /Cliente Teste/.test(await ver(p, '#anCliente')) && await p.evaluate(async () => { const { state } = await import('/js/state.js'); return state.catalog.clientes.find(c => c.id === state.fuzzyAgCliente.getValue())?.nome; }) === 'Cliente Teste', await ver(p, '#anCliente'));
  // O pedido sai com um cliente já escolhido e a busca fecha antes da resposta.
  let soltar; const espera = new Promise(ok => { soltar = ok; });
  await p.route('**/api/clientes', async r => { if (r.request().method() === 'POST') await espera; await r.continue(); });
  await p.click('#anCliente'); await p.click('#btnAgNovoCliente'); await p.fill('#agNovoClienteNome', 'Yara Fechada'); await p.click('#btnAgNovoClienteSalvar');
  await novo.fechar(p, '#dlgAgCliente');
  const chegou = p.waitForResponse(r => r.url().endsWith('/api/clientes') && r.request().method() === 'POST');
  soltar(); await chegou; await p.unroute('**/api/clientes');
  confere('salvar com cliente antes e fechar a busca: fica o de antes e a tela avisa', await mostra(p, 'body', /Yara Fechada foi cadastrado, mas não entrou/) && /Cliente Teste/.test(await ver(p, '#anCliente')), await ver(p, '#anCliente'));
  await novo.sair(p);
  await atrasado('Nair Normal', async () => {});
  confere('sem mexer em nada, a resposta que demora entra no agendamento', await mostra(p, '#anCliente', /Nair Normal/) && !(await p.isVisible('#dlgAgCliente')));

  // 2) Nada sobra do formulário fechado.
  await novo.escolherServico(p, 'Corte'); await novo.sair(p);
  const sobra = () => p.evaluate(() => ({ itens: document.querySelectorAll('#anItens [data-item]').length, repetir: document.getElementById('agRepetir').value, cliente: document.getElementById('anClienteNome').textContent }));
  const limpo = JSON.stringify({ itens: 0, repetir: '', cliente: 'Escolher' });
  await novo.abrirPeloMais(p);
  confere('botão + abre limpo depois de fechar', JSON.stringify(await sobra()) === limpo, JSON.stringify(await sobra()));
  await novo.sair(p); await irParaAmanha(p);
  await p.locator(`[data-action="add-slot"][data-prof="${ana.id}"][data-time="12:00"]`).first().click();
  await p.waitForSelector('#modalSlot:not(.hidden), #modalNovoAgendamento:not(.hidden)');
  if (await p.isVisible('#btnSlotAgendar')) await p.click('#btnSlotAgendar');
  await p.waitForSelector('#dlgAgCliente[open]');
  confere('vaga da agenda abre limpa, com hora e pessoa tocadas', JSON.stringify(await sobra()) === limpo && await p.inputValue('#agHorario') === '12:00' && await mostra(p, '#anQuem', /Ana/));
  await novo.fechar(p, '#dlgAgCliente'); await p.click('#anQuando'); await medir(p, 'janela Quando'); await novo.fechar(p, '#dlgAgQuando'); await novo.sair(p);

  // 4c) Profissional: só a própria agenda, sem repetir.
  const pp = await entrar('profissional@dev.local', 320);
  await novo.abrirPeloMais(pp); await novo.semCliente(pp);
  confere('profissional: a pessoa é ela mesma e não troca', await pp.locator('#anQuem').isDisabled() && await mostra(pp, '#anQuem', /Sua agenda/));
  await novo.escolherServico(pp, 'Corte');
  confere('profissional: sem repetir', !(await pp.isVisible('#agRepetirBox')));
  await medir(pp, 'profissional em 320 px');

  // 7b) Muita gente livre na mesma hora: duas na tela, o resto num toque, em 320 px.
  const corte = servicos.find(x => x.nome === 'Corte');
  const mais = ['Caio', 'Davi', 'Lia'].map(nome => ({ ...bruno, id: randomUUID(), nome }));
  await plantar('profissionais', mais); await plantar('profissional_servicos', mais.map(x => ({ empresa_id: empresa.id, profissional_id: x.id, servico_id: corte.id })));
  const escala = (await db('disponibilidade_semanal')).filter(x => x.profissional_id === bruno.id);
  await plantar('disponibilidade_semanal', mais.flatMap(x => escala.map(l => ({ ...l, id: randomUUID(), profissional_id: x.id }))));
  const pc = await entrar('recepcao@dev.local', 320);
  await novo.abrirPeloMais(pc); await novo.semCliente(pc); await novo.escolherServico(pc, 'Corte'); await novo.escolherProfissional(pc, 'Ana'); await novo.definirQuando(pc, dia(1), '10:00');
  const comOutros = () => pc.locator('#anLivres [data-prof]').count();
  confere('mostra duas pessoas e quantas mais há', await mostra(pc, '#btnAnMais', /Mais \d+ livres? às 10:00/) && await comOutros() === 2, await ver(pc, '.an-barra'));
  await medir(pc, 'conflito em 320 px');
  await pc.click('#btnAnMais');
  confere('um toque mostra todas', await comOutros() > 2 && !(await pc.isVisible('#btnAnMais')), String(await comOutros()));
  await medir(pc, 'conflito em 320 px, com todas');

  const csp = [...await p.evaluate(() => window.__csp), ...await pp.evaluate(() => window.__csp)];
  confere('sem violação de CSP', !csp.length, JSON.stringify(csp));
  confere('sem erro de página nem janela do navegador', !erros.length, JSON.stringify(erros));
  await b.close();
  console.log(falhas.length ? `FALHAS: ${falhas.join('; ')}` : 'TUDO OK');
  if (falhas.length) process.exitCode = 1;
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
