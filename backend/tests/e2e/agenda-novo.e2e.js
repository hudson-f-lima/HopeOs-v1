// E2E (Playwright/Chromium, 360×740): três erros da janela "Novo agendamento", sob a CSP de produção.
//   1) nome de cliente digitado e não escolhido na lista (ou cliente novo não salvo) não grava em silêncio
//      "sem cliente"; campo vazio de propósito continua gravando sem cliente, como sempre;
//   2) cancelar limpa serviço extra e repetição: nada passa para o próximo cliente, nos dois jeitos de abrir;
//   3) o botão + não sugere horário que já passou.
const { chromium } = require('playwright');
const API = 'http://127.0.0.1:3399';
const APP = `http://127.0.0.1:5599/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const dia = n => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`); if (!ok) falhas.push(rotulo); };

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 360, height: 740 }, timezoneId: 'America/Sao_Paulo' });
  await ctx.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(e.violatedDirective)); });
  const p = await ctx.newPage();
  const erros = [];
  p.on('pageerror', e => erros.push(e.message));
  await p.goto(APP); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', 'recepcao@dev.local'); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });
  await p.click('#navAgenda'); await p.waitForTimeout(500);

  const abrir = async () => { await p.click('#fab'); await p.waitForSelector('#modalNovoAgendamento:not(.hidden)'); };
  const cancelar = async () => { await p.click('#btnCancelarNovoAgendamento'); await p.waitForSelector('#modalNovoAgendamento', { state: 'hidden' }); };
  const escolher = async (campo, texto) => { await p.fill(campo, texto); await p.locator(`${campo} ~ div [data-value]`).first().click(); };
  const preencher = async horario => {
    await escolher('#agServico', 'Barba'); await escolher('#agProfissional', 'Ana');
    await p.fill('#agData', dia(1)); await p.dispatchEvent('#agData', 'change'); await p.fill('#agHorario', horario);
  };
  const gravados = async horario => (await db('agendamentos')).filter(a => a.data === dia(1) && String(a.horario).startsWith(horario));
  const aviso = () => p.evaluate(() => document.body.innerText);
  const agendar = async () => { await p.click('#btnConfirmarNovoAgendamento'); await p.waitForTimeout(1200); };

  // 1) Nome digitado, ninguém escolhido.
  const antes = (await gravados('09:00')).length;
  await abrir(); await preencher('09:00'); await p.fill('#agCliente', 'Cliente Tes'); await agendar();
  confere('nome digitado sem escolher: nada é gravado', (await gravados('09:00')).length === antes);
  confere('a janela continua aberta e avisa do cliente', await p.isVisible('#modalNovoAgendamento') && /não foi escolhido/.test(await aviso()));
  if (await p.isVisible('#modalNovoAgendamento')) {
    confere('o que foi digitado fica no campo', await p.inputValue('#agCliente') === 'Cliente Tes');
    await escolher('#agCliente', 'Cliente Tes'); await agendar();
    confere('escolhido na lista, grava com o cliente', (await gravados('09:00')).slice(antes).every(a => a.cliente_id) && (await gravados('09:00')).length === antes + 1);
  }

  // 1b) Cliente novo preenchido e não salvo.
  await abrir(); await preencher('10:30'); await p.click('#btnAgNovoCliente'); await p.fill('#agNovoClienteNome', 'Pessoa Nova'); await agendar();
  confere('cliente novo não salvo: nada é gravado e avisa', !(await gravados('10:30')).length && /Salve o cliente novo/.test(await aviso()));
  if (await p.isVisible('#modalNovoAgendamento')) await cancelar();

  // 1c) Sem cliente de propósito.
  await abrir(); await preencher('11:30'); await agendar();
  const sem = await gravados('11:30');
  confere('campo de cliente vazio continua gravando sem cliente', sem.length === 1 && !sem[0].cliente_id, JSON.stringify(sem.map(a => a.cliente_id)));

  // 1d) Resposta atrasada do cadastro rápido: o cliente entra no cadastro, mas não no agendamento de outra pessoa.
  const atrasado = async (nome, depois) => {
    let soltar; const espera = new Promise(ok => { soltar = ok; });
    await p.route('**/api/clientes', async r => { if (r.request().method() === 'POST') await espera; await r.continue(); });
    await abrir(); await p.click('#btnAgNovoCliente'); await p.fill('#agNovoClienteNome', nome); await p.click('#btnAgNovoClienteSalvar');
    await depois();
    const chegou = p.waitForResponse(r => r.url().endsWith('/api/clientes') && r.request().method() === 'POST');
    soltar(); await chegou; await p.waitForTimeout(400); await p.unroute('**/api/clientes');
    confere(`${nome}: o cliente ficou cadastrado`, (await db('clientes')).some(c => c.nome === nome));
  };
  await atrasado('Zulmira Atrasada', async () => { await p.click('#btnAgNovoClienteCancelar'); await cancelar(); await abrir(); await escolher('#agCliente', 'Cliente Tes'); });
  confere('resposta atrasada não troca o cliente do agendamento seguinte', /Cliente Teste/.test(await p.inputValue('#agCliente')), await p.inputValue('#agCliente'));
  confere('e avisa que o cadastro não entrou nele', /Zulmira Atrasada foi cadastrado, mas não entrou/.test(await aviso()));
  await cancelar();
  await atrasado('Quirino Demorado', async () => { await cancelar(); await abrir(); await p.click('#btnAgNovoCliente'); await p.fill('#agNovoClienteNome', 'Pessoa Seguinte'); });
  confere('resposta atrasada não fecha nem trava o cadastro seguinte', await p.isVisible('#agNovoCliente') && await p.inputValue('#agNovoClienteNome') === 'Pessoa Seguinte' && await p.inputValue('#agCliente') === '' && await p.isEnabled('#btnAgNovoClienteSalvar'));
  await cancelar();
  await atrasado('Olavo Trocado', async () => { await escolher('#agCliente', 'Cliente Tes'); });
  confere('quem foi escolhido na lista durante a espera continua escolhido', /Cliente Teste/.test(await p.inputValue('#agCliente')), await p.inputValue('#agCliente'));
  await cancelar();
  await atrasado('Nair Normal', async () => {});
  confere('sem mexer em nada, a resposta que demora entra no agendamento', await p.inputValue('#agCliente') === 'Nair Normal' && !(await p.isVisible('#agNovoCliente')));
  await cancelar();

  // 2) Nada sobra do formulário cancelado.
  const sobra = () => p.evaluate(() => ({ extras: document.querySelectorAll('.ag-extra').length, repetir: document.getElementById('agRepetir').value, vezes: document.getElementById('agOcorrencias').value, novo: !document.getElementById('agNovoCliente').classList.contains('hidden') }));
  const sujar = async () => { await abrir(); await p.click('#btnAgAddServico'); await p.selectOption('#agRepetir', 'semanal'); await p.fill('#agOcorrencias', '3'); if (await p.isVisible('#btnAgNovoCliente')) await p.click('#btnAgNovoCliente'); await cancelar(); };
  const limpo = JSON.stringify({ extras: 0, repetir: '', vezes: '8', novo: false });
  await sujar(); await abrir();
  const peloMais = JSON.stringify(await sobra());
  confere('botão + abre limpo depois de cancelar', peloMais === limpo, peloMais);
  await cancelar(); await sujar();
  for (let i = 0; i < 2 && !(await p.locator(`[data-day="${dia(1)}"]`).count()); i++) { await p.click('#btnNextWeekMobile'); await p.waitForTimeout(800); }
  await p.locator(`[data-day="${dia(1)}"]`).first().click();
  await p.locator('[data-action="add-slot"][data-time="12:20"]').first().click();
  await p.waitForSelector('#modalSlot:not(.hidden), #modalNovoAgendamento:not(.hidden)');
  if (await p.isVisible('#btnSlotAgendar')) await p.click('#btnSlotAgendar');
  await p.waitForSelector('#modalNovoAgendamento:not(.hidden)');
  const pelaVaga = JSON.stringify(await sobra());
  confere('vaga da agenda abre limpa depois de cancelar', pelaVaga === limpo, pelaVaga);
  confere('a vaga mantém o horário tocado', await p.inputValue('#agHorario') === '12:20');
  await cancelar();

  // 3) Horário sugerido pelo botão +, com o relógio do aparelho parado em cada hora.
  await p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
  await p.click('#btnAgendaToday').catch(() => {}); await p.waitForTimeout(500);
  for (const [agora, esperado] of [['14:20', '14:30'], ['14:40', '15:00'], ['23:10', '']]) {
    await p.clock.setFixedTime(new Date(`${dia(0)}T${agora}:00-03:00`));
    await p.evaluate(d => { const el = document.querySelector(`[data-day="${d}"]`); if (el) el.click(); }, dia(0));
    await abrir();
    const h = await p.inputValue('#agHorario'); const d = await p.inputValue('#agData');
    confere(`às ${agora}, o botão + não sugere hora que passou`, d === dia(0) && h === esperado, `${d} "${h}"`);
    await cancelar();
  }

  const csp = await p.evaluate(() => window.__csp);
  confere('sem violação de CSP', !csp.length, JSON.stringify(csp));
  confere('sem erro de página', !erros.length, JSON.stringify(erros));
  await b.close();
  console.log(falhas.length ? `FALHAS: ${falhas.join('; ')}` : 'TUDO OK');
  if (falhas.length) process.exitCode = 1;
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
