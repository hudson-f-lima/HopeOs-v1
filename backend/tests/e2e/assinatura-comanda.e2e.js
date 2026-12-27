// E2E (Playwright/Chromium): plano de assinatura na agenda e na comanda (Onda A, fase 2; D-043).
// Pela API: plano "Clube Corte" (corte ilimitado... limite 4, todos os dias, todos os profissionais)
// e assinatura paga para o cliente do seed. Na tela, a recepção:
//   1) abre o card do horário de corte de hoje e vê o selo "Assinante · Plano Clube Corte: coberto (1 de 4)";
//   2) monta a comanda com o cliente e o corte: o item mostra o plano, o resumo cobra R$ 0,00 e fecha sem
//      forma de pagamento; o banco registra o uso preso ao item a R$ 0;
//   3) "Não usar o plano" volta ao valor cheio (precisa de forma de pagamento).
// Teste de 13/12/2026 (cobertura tardia): a cobertura aparece ANTES do Simular; Simular nunca muda
// preço em silêncio (invalida com aviso); comanda paga de assinante mantém o valor cheio no resumo.
const AVISO_MUDOU = /Valores do plano atualizados\. Confira a comanda e simule novamente\./;
const { chromium } = require('playwright');
const API = 'http://127.0.0.1:3399';
const APP = `http://127.0.0.1:5599/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();

async function escolher(p, campo, texto) {
  await p.click(campo); await p.fill(campo, texto); await p.waitForTimeout(250);
  await p.locator(`${campo} ~ div [data-value]`).first().click();
}

// A comanda em andamento sobrevive à recarga: cada caso começa descartando a anterior.
async function novaComanda(pg) {
  await pg.click('#navCheckout'); await pg.click('#btnNovaComanda'); await pg.waitForTimeout(500);
  if (!await pg.isVisible('#btnDescartarComanda')) return;
  pg.once('dialog', d => d.accept());
  await pg.click('#btnDescartarComanda');
}

(async () => {
  const sessao = await (await fetch(`${API}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@dev.local', password: 'dev12345' }) })).json();
  const token = sessao.data.access_token || sessao.data.session.access_token;
  const auth = { 'content-type': 'application/json', authorization: `Bearer ${token}` };
  const cat = (await (await fetch(`${API}/api/catalog`, { headers: auth })).json()).data;
  const corte = cat.servicos.find(s => s.nome === 'Corte');
  const cliente = cat.clientes[0];
  const plano = (await (await fetch(`${API}/api/assinaturas/planos`, { method: 'POST', headers: auth, body: JSON.stringify({ nome: 'Clube Corte', precoCentavos: 11500, comissao: { regra: 'rateio', percentual: 50 }, itens: [{ servicoId: corte.id, limitePorCiclo: 4 }] }) })).json()).data;
  const ass = await (await fetch(`${API}/api/assinaturas`, { method: 'POST', headers: auth, body: JSON.stringify({ clienteId: cliente.id, planoId: plano.id, pagamento: { forma: 'pix' } }) })).json();
  console.log('ASSINATURA PELA API:', ass.ok, ass.data && ass.data.situacao.estado);
  // Plano que NÃO cobre o dia de hoje (fora da regra: cobra 60% e gasta 1 uso), para outro cliente.
  const hojeDow = new Date(new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }) + 'T12:00:00Z').getUTCDay();
  const outrosDias = [0, 1, 2, 3, 4, 5, 6].filter(d => d !== hojeDow);
  const cli2 = (await (await fetch(`${API}/api/clientes`, { method: 'POST', headers: auth, body: JSON.stringify({ nome: 'Cliente Fora do Dia', whatsapp: '11 97777-6666' }) })).json()).data;
  const planoDias = (await (await fetch(`${API}/api/assinaturas/planos`, { method: 'POST', headers: auth, body: JSON.stringify({ nome: 'Smart Dias', precoCentavos: 9490, comissao: { regra: 'rateio', percentual: 50 }, foraDaRegra: { acao: 'cobrar_percentual_consumir', percentual: 60 }, itens: [{ servicoId: corte.id, limitePorCiclo: 4, diasSemana: outrosDias }] }) })).json()).data;
  const ass2 = await (await fetch(`${API}/api/assinaturas`, { method: 'POST', headers: auth, body: JSON.stringify({ clienteId: cli2.id, planoId: planoDias.id, pagamento: { forma: 'pix' } }) })).json();
  console.log('PLANO FORA DO DIA:', ass2.ok);

  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI || '(inline)'}`)); });
  const p = await ctx.newPage();
  const errs = []; const csp = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (/Content Security Policy/i.test(m.text())) csp.push(m.text()); else if (m.type() === 'error' && !/40[0-9]|Failed to load/.test(m.text())) errs.push(m.text()); });
  await p.goto(APP); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', 'recepcao@dev.local'); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(1000);

  // 1) Selo no card do horário de corte do cliente (seed: hoje 11:00 com o Bruno).
  const ag = (await db('agendamentos')).find(a => a.servico_id === corte.id && a.cliente_id === cliente.id && a.status === 'agendado');
  await p.locator(`[data-id="${ag.id}"]`).first().click();
  await p.waitForSelector('#sheetPlano:not(.hidden)', { timeout: 8000 });
  const selo = (await p.textContent('#sheetPlano')).trim();
  console.log('SELO NA AGENDA:', selo);
  if (!/Assinante · Plano Clube Corte: coberto \(1 de 4\)/.test(selo)) errs.push('selo do plano errado');
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  await p.goto(APP); await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);

  // 2) Comanda: cliente + corte com o Bruno → plano cobre, R$ 0,00, fecha sem forma de pagamento.
  await novaComanda(p);
  const bruno = cat.profissionais.find(x => x.nome === 'Bruno');
  await escolher(p, '#coCliente', cliente.nome);
  await escolher(p, '#coServico', 'Corte'); await escolher(p, '#coProfissional', bruno.nome); await p.click('#btnAddItem');
  // 2a) Cobertura antes do Simular: item já marcado e total vivo R$ 0,00, sem passar por R$ 60.
  await p.waitForFunction(() => /coberto \(1 de 4\)/.test(document.getElementById('coItensLista').textContent), null, { timeout: 8000 });
  const vivo = (await p.textContent('#coTotalVivo')).trim();
  const meta = (await p.textContent('#coTotalMeta')).trim();
  const profCampo = await p.inputValue('#coProfissional');
  console.log('ANTES DO SIMULAR:', vivo, '|', meta, '| profissional no campo:', profCampo);
  if (!/R\$\s*0,00/.test(vivo) || !/Coberto pelo plano/.test(meta)) errs.push('cobertura não aplicada antes do Simular');
  if (!profCampo.includes(bruno.nome)) errs.push('campo Profissional limpou ao adicionar item');
  await p.click('#btnSimular');
  await p.waitForSelector('#cardPreview:not(.hidden)', { timeout: 8000 });
  if (AVISO_MUDOU.test(await p.textContent('#coPlanoAviso'))) errs.push('Simular acusou mudança com a cobertura já na tela');
  const linha = (await p.locator('#coItensLista .row').first().innerText()).replace(/\s+/g, ' ');
  const aviso = (await p.textContent('#coPlanoAviso')).trim();
  const recebido = (await p.textContent('#pvRecebido')).trim();
  console.log('ITEM:', linha, '| RESUMO:', aviso, '| RECEBIDO:', recebido);
  if (!/Plano Clube Corte: coberto \(1 de 4\)/.test(linha) || !/R\$\s*0,00/.test(recebido) || !/cobra R\$\s*0,00 de R\$\s*60,00/.test(aviso)) errs.push('comanda sem a cobertura do plano');
  await p.screenshot({ path: require('path').join(require('os').tmpdir(), 'hopeos-comanda-plano.png'), fullPage: true });
  await p.click('#btnFechar'); await p.waitForSelector('#cardResultado:not(.hidden)', { timeout: 8000 });
  const usos = await db('assinatura_usos');
  const itens = await db('comando_itens');
  const item = usos[0] && itens.find(i => i.id === usos[0].comando_item_id);
  const vinculos = await db('checkout_agendamentos_046');
  if (!Array.isArray(vinculos) || vinculos.some(v => v.comando_id === item?.comando_id)) {
    errs.push('a venda avulsa de assinatura ganhou vínculo com a agenda');
  }
  console.log('BANCO: usos', usos.length, '| tipo', usos[0] && usos[0].tipo, '| item a', item && item.preco_unitario_centavos, '| pagamentos da comanda', (await db('comando_pagamentos')).filter(x => item && x.comando_id === item.comando_id).length);
  if (usos.length !== 1 || usos[0].tipo !== 'coberto' || !item || item.preco_unitario_centavos !== 0) errs.push('uso não gravado preso ao item a R$ 0');

  // 2b) Caso do dono (16/11): serviço deixado nos campos, sem "Adicionar à comanda", e Simular.
  //     Antes ia para o fechamento sem passar pelo plano (valor cheio, sem aviso).
  await p.click('#btnOutraComanda');
  await escolher(p, '#coCliente', cliente.nome);
  await escolher(p, '#coServico', 'Corte'); await escolher(p, '#coProfissional', bruno.nome);
  // Serviço ainda nos campos: a cobertura já aparece (aviso do campo e total R$ 0,00) antes do Simular,
  // e o Simular vai direto ao resumo, sem mudar preço.
  await p.waitForFunction(() => /coberto \(2 de 4\)/.test(document.getElementById('coCampoPendenteAviso').textContent), null, { timeout: 8000 });
  const vivoCampos = (await p.textContent('#coTotalVivo')).trim();
  if (!/R\$\s*0,00/.test(vivoCampos)) errs.push('serviço nos campos sem cobertura antes do Simular: ' + vivoCampos);
  await p.click('#btnSimular'); await p.waitForSelector('#cardPreview:not(.hidden)', { timeout: 8000 });
  if (AVISO_MUDOU.test(await p.textContent('#coPlanoAviso'))) errs.push('Simular acusou mudança com a cobertura dos campos já na tela');
  const linhaCampos = (await p.locator('#coItensLista .row').first().innerText()).replace(/\s+/g, ' ');
  const recebidoCampos = (await p.textContent('#pvRecebido')).trim();
  console.log('SEM "ADICIONAR":', linhaCampos, '| RECEBIDO:', recebidoCampos);
  if (!/Plano Clube Corte: coberto \(2 de 4\)/.test(linhaCampos) || !/R\$\s*0,00/.test(recebidoCampos)) errs.push('serviço deixado nos campos não passou pelo plano');
  await p.click('[data-remover-item="0"]'); await p.waitForTimeout(300);

  // 2c) Fora do dia do plano: a tela diz o PORQUÊ (achado do dono, 16/11: parecia erro).
  await p.goto(APP); await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
  await novaComanda(p);
  await escolher(p, '#coCliente', 'Cliente Fora do Dia');
  await escolher(p, '#coServico', 'Corte'); await escolher(p, '#coProfissional', bruno.nome); await p.click('#btnAddItem');
  await escolher(p, '#coForma', 'Pix'); // fora do dia sobra valor a pagar
  await p.waitForFunction(() => /fora da regra/.test(document.getElementById('coItensLista').textContent), null, { timeout: 8000 });
  await p.click('#btnSimular'); await p.waitForSelector('#cardPreview:not(.hidden)', { timeout: 8000 });
  const linhaFora = (await p.locator('#coItensLista .row').first().innerText()).replace(/\s+/g, ' ');
  const avisoFora = (await p.textContent('#coPlanoAviso')).trim();
  console.log('FORA DO DIA:', linhaFora, '| RESUMO:', avisoFora);
  if (!/fora da regra, R\$\s*36,00, gasta 1 uso — O plano não cobre/.test(linhaFora) || !/\(O plano não cobre/.test(avisoFora)) errs.push('fora do dia sem o motivo na tela');
  await p.click('[data-remover-item="0"]'); await p.waitForTimeout(300);
  await p.goto(APP); await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
  await novaComanda(p);

  // 3) Comanda paga de assinante: "Não usar o plano" logo na abertura; o valor cheio vale do início
  //    ao resumo (no teste de 13/12 o Simular derrubava o total para a cobertura).
  await escolher(p, '#coCliente', cliente.nome);
  await escolher(p, '#coServico', 'Corte'); await escolher(p, '#coProfissional', bruno.nome); await p.click('#btnAddItem');
  await p.waitForSelector('[data-sem-plano="0"]', { timeout: 8000 });
  await p.click('[data-sem-plano="0"]');
  await escolher(p, '#coForma', 'Pix');
  await p.waitForFunction(() => !document.getElementById('btnSimular').disabled, null, { timeout: 8000 });
  const vivoPago = (await p.textContent('#coTotalVivo')).trim();
  await p.click('#btnSimular'); await p.waitForSelector('#cardPreview:not(.hidden)', { timeout: 8000 });
  const linha2 = (await p.locator('#coItensLista .row').first().innerText()).replace(/\s+/g, ' ');
  const recebido2 = (await p.textContent('#pvRecebido')).trim();
  const vivoDepois = (await p.textContent('#coTotalVivo')).trim();
  console.log('SEM O PLANO:', linha2, '| VIVO ANTES:', vivoPago, '| RECEBIDO:', recebido2, '| VIVO DEPOIS:', vivoDepois);
  if (!/sem o plano/.test(linha2) || !/60,00/.test(linha2)) errs.push('"Não usar o plano" não voltou ao valor cheio');
  if (!/60,00/.test(vivoPago) || !/60,00/.test(recebido2) || !/60,00/.test(vivoDepois)) errs.push('comanda paga de assinante mudou de valor no Simular');

  // 4) Corrida da cobertura: a consulta parte com o serviço nos campos e só responde depois do
  //    "Adicionar à comanda". O service worker fica fora: com ele o page.route pode não ver o pedido.
  const ctx4 = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const p4 = await ctx4.newPage();
  p4.on('pageerror', e => errs.push(e.message));
  const consultas = []; let reter = true;
  const soltar = async lista => { for (const c of lista) { if (c.solta) continue; const chegou = p4.waitForResponse(r => r.url() === c.url && r.request() === c.req, { timeout: 8000 }); c.solta = true; c.liberar(); await chegou; } };
  await p4.route('**/api/assinaturas/cobertura?*', async route => {
    const c = { url: route.request().url(), req: route.request(), solta: !reter };
    const espera = new Promise(r => { c.liberar = r; });
    const response = await route.fetch(); consultas.push(c);
    if (!c.solta) await espera;
    await route.fulfill({ response });
  });
  const doCliente = id => consultas.filter(c => new URL(c.url).searchParams.get('clienteId') === id);
  const aguardar = async (teste, erro) => { const fim = Date.now() + 8000; while (!teste()) { if (Date.now() > fim) throw new Error(erro); await p4.waitForTimeout(25); } };
  const lista4 = async () => (await p4.locator('#coItensLista').innerText()).replace(/\s+/g, ' ');
  const total4 = async () => (await p4.textContent('#coTotalVivo')).trim();
  const abrir4 = async nome => {
    await p4.goto(APP); await p4.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p4.waitForTimeout(800);
    await novaComanda(p4);
    consultas.length = 0;
    await escolher(p4, '#coCliente', nome); await escolher(p4, '#coServico', 'Corte'); await escolher(p4, '#coProfissional', bruno.nome);
  };
  const conferir4 = async (rotulo, itemRe, totalRe) => {
    await p4.waitForFunction(() => document.getElementById('coTotalVivo').textContent !== 'calculando…', null, { timeout: 8000 });
    const item = await lista4(); const total = await total4(); const aviso = (await p4.textContent('#coPlanoAviso')).trim();
    console.log(`CORRIDA ${rotulo}:`, item, '| TOTAL:', total, '| AVISO:', aviso);
    if (!itemRe.test(item) || !totalRe.test(total)) errs.push(`corrida ${rotulo}: item sem a cobertura certa`);
    if (/Não foi possível consultar/.test(aviso)) errs.push(`corrida ${rotulo}: consulta 200 virou indisponível`);
  };
  const FORA = /fora da regra, R\$\s*36,00, gasta 1 uso/;
  try {
    await p4.goto(APP); await p4.waitForSelector('#loginScreen:not(.hidden)');
    await p4.fill('#loginEmail', 'recepcao@dev.local'); await p4.fill('#loginSenha', 'dev12345'); await p4.click('#btnLogin');
    await p4.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });

    // 4a) Coberto (R$ 0,00): adiciona com a resposta retida; pendente não mostra valor nem libera o Simular.
    await abrir4(cliente.nome);
    await aguardar(() => doCliente(cliente.id).length > 0, 'cobertura não consultada com o serviço nos campos');
    const antesDoAdd = consultas.length;
    await p4.click('#btnAddItem');
    if (await total4() !== 'calculando…' || !await p4.isDisabled('#btnSimular')) errs.push('cobertura pendente liberou valor ou Simular');
    await soltar([...consultas]);
    await conferir4('coberto', /Plano Clube Corte: coberto \(2 de 4\)/, /R\$\s*0,00/);
    if (consultas.length !== antesDoAdd) errs.push('adicionar o item refez a consulta de cobertura');

    // 4b) Cliente trocado: a resposta do cliente antigo chega por último e não altera a comanda.
    await abrir4(cliente.nome);
    await aguardar(() => doCliente(cliente.id).length > 0, 'cobertura do primeiro cliente não consultada');
    await p4.click('#btnAddItem');
    p4.once('dialog', d => d.accept()); // trocar o cliente descarta a comanda, com confirmação
    await escolher(p4, '#coCliente', 'Cliente Fora do Dia');
    await escolher(p4, '#coServico', 'Corte'); await escolher(p4, '#coProfissional', bruno.nome);
    await aguardar(() => doCliente(cli2.id).length > 0, 'cobertura do segundo cliente não consultada');
    await p4.click('#btnAddItem'); await soltar(doCliente(cli2.id));
    await conferir4('cliente novo', FORA, /R\$\s*36,00/);
    await soltar(doCliente(cliente.id)); await p4.waitForTimeout(200);
    await conferir4('resposta antiga', FORA, /R\$\s*36,00/);

    // 4c) Resposta antes do Adicionar: a cobertura dos campos segue para o item, sem nova consulta.
    reter = false;
    await abrir4('Cliente Fora do Dia');
    await p4.waitForFunction(() => /fora da regra/.test(document.getElementById('coCampoPendenteAviso').textContent), null, { timeout: 8000 });
    const respondidas = consultas.length;
    await p4.click('#btnAddItem');
    await conferir4('adicionar depois', FORA, /R\$\s*36,00/);
    if (consultas.length !== respondidas) errs.push('adicionar depois da resposta refez a consulta');

    // 4d) Fora do dia até o fechamento: Simular reconsulta, não muda o valor e grava R$ 36,00 com 1 uso.
    reter = true;
    await abrir4('Cliente Fora do Dia');
    await aguardar(() => doCliente(cli2.id).length > 0, 'cobertura fora do dia não consultada');
    await p4.click('#btnAddItem'); await soltar([...consultas]);
    await conferir4('fora do dia', FORA, /R\$\s*36,00/);
    await escolher(p4, '#coForma', 'Pix');
    reter = false; const antesDoSimular = consultas.length;
    await p4.click('#btnSimular'); await p4.waitForSelector('#cardPreview:not(.hidden)', { timeout: 8000 });
    if (consultas.length <= antesDoSimular) errs.push('Simular não reconsultou a cobertura');
    if (AVISO_MUDOU.test(await p4.textContent('#coPlanoAviso'))) errs.push('Simular acusou mudança depois da corrida');
    if (!/36,00/.test(await p4.textContent('#pvRecebido'))) errs.push('resumo da corrida diferente de R$ 36,00');
    const usosAntes = (await db('assinatura_usos')).map(u => u.id);
    await p4.click('#btnFechar'); await p4.waitForSelector('#cardResultado:not(.hidden)', { timeout: 8000 });
    const novos = (await db('assinatura_usos')).filter(u => !usosAntes.includes(u.id));
    const itemFora = novos[0] && (await db('comando_itens')).find(i => i.id === novos[0].comando_item_id);
    const pagos = itemFora ? (await db('comando_pagamentos')).filter(x => x.comando_id === itemFora.comando_id).map(x => x.valor_centavos) : [];
    console.log('CORRIDA BANCO: usos novos', novos.length, '| item a', itemFora && itemFora.preco_unitario_centavos, '| pagamentos', JSON.stringify(pagos));
    if (novos.length !== 1 || !itemFora || itemFora.preco_unitario_centavos !== 3600 || JSON.stringify(pagos) !== '[3600]') errs.push('fechamento da corrida não gravou R$ 36,00 com 1 uso');
  } finally { reter = false; consultas.forEach(c => c.liberar()); await ctx4.close(); }

  const violacoes = [...await p.evaluate(() => window.__csp), ...csp];
  console.log('VIOLAÇÕES CSP:', JSON.stringify(violacoes)); if (violacoes.length) process.exitCode = 1;
  console.log('ERROS:', JSON.stringify(errs)); if (errs.length) process.exitCode = 1;
  await b.close();
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
