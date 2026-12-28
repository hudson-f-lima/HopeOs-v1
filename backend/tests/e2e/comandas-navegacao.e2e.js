// Fila, checkout vinculado e histórico na mesma aba, sob a CSP de produção.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');
const { escolherForma, esperarConferido } = require('./montar-comanda');
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const WEB = process.env.E2E_WEB || 'http://127.0.0.1:5599';
const BASE = `${WEB}/index.html?apiBase=${API}/api`;
const HOJE = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const SEIS_ANTES = new Date(Date.now() - 6 * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
// A lista de Comandas lê hoje e os 6 dias antes num pedido só. A Agenda usa a mesma rota com marcadores=1.
const LISTA = `GET /api/agenda/semana?de=${SEIS_ANTES}&ate=${HOJE}`;
const daLista = chamadas => chamadas.filter(x => /^GET \/api\/(agenda\/semana|comandas)\?/.test(x) && !/marcadores=1/.test(x));
const db = async tabela => {
  const r = await fetch(`${API}/__db/${tabela}`);
  assert.equal(r.status, 200);
  return r.json();
};
const plantar = async (tabela, linhas) => {
  const r = await fetch(`${API}/__db/${tabela}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(linhas)
  });
  assert.equal(r.status, 200);
};

async function entrar(b, papel, erros, chamadas = [], abrirLista = true) {
  const contexto = await b.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'America/Sao_Paulo' });
  const p = await contexto.newPage();
  p.setDefaultTimeout(12000);
  p.on('pageerror', e => erros.push(`${papel}: ${e.message}`));
  p.on('response', r => {
    if (r.status() >= 400 && r.url().startsWith(API)) erros.push(`${papel}: ${r.status()} ${new URL(r.url()).pathname}`);
  });
  await p.goto(BASE);
  await p.fill('#loginEmail', `${papel}@dev.local`);
  await p.fill('#loginSenha', 'dev12345');
  await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)');
  p.on('request', req => {
    if (!req.url().startsWith(API)) return;
    const { pathname, search } = new URL(req.url());
    chamadas.push(`${req.method()} ${pathname}${search}`);
  });
  if (abrirLista) {
    await p.click('#navCheckout');
    await p.locator('#comandasHome').waitFor();
  }
  return p;
}

function linha(p, id) {
  return p.locator(`[data-comandas-agenda="${id}"]`);
}

async function abrirDaFila(p, id) {
  await linha(p, id).click();
  await p.locator('#comandasDetalhe').waitFor();
  assert.equal(await p.isVisible('#comandasCheckout'), false);
  await p.click('#btnComandaDoAtendimento');
}

async function escolherPix(p) {
  await escolherForma(p, 'pix');
}

async function conferirSelecaoPorTeclado(p) {
  await p.click('#btnNovaComanda');
  await p.click('#coTileCliente');
  const cliente = p.locator('#coBuscaCliente');
  await cliente.waitFor();
  await cliente.fill('Cliente Teste');
  await p.waitForFunction(() => document.getElementById('coBuscaCliente').getAttribute('aria-expanded') === 'true');
  await cliente.press('ArrowDown');
  await p.waitForFunction(() => Boolean(document.getElementById('coBuscaCliente').getAttribute('aria-activedescendant')));
  await cliente.press('Escape');
  assert.equal(await p.locator('#dlgCliente').getAttribute('open'), null, 'Esc fecha a janela sem escolher');
  assert.equal(await p.textContent('#coTileClienteNome'), 'Escolher');
  await p.click('#coTileCliente');
  await cliente.fill('Cliente');
  await cliente.press('ArrowDown');
  await cliente.press('Enter');
  assert.equal(await p.textContent('#coTileClienteNome'), 'Cliente Teste');
  assert.equal(await p.locator('#dlgCliente').getAttribute('open'), null);
  await p.click('#btnVoltarCheckoutComandas');
}

(async () => {
  const [empresas, agenda, profs, servicos] = await Promise.all([db('empresas'), db('agendamentos'), db('profissionais'), db('servicos')]);
  const empresa = empresas[0];
  const ana = profs.find(p => p.nome === 'Ana');
  const bruno = profs.find(p => p.nome === 'Bruno');
  const corte = servicos.find(s => s.nome === 'Corte');
  const agAna = agenda.find(a => a.data === HOJE && a.profissional_id === ana.id);
  const agBruno = agenda.find(a => a.data === HOJE && a.profissional_id === bruno.id);
  assert.ok(agAna && agBruno && corte, 'dois atendimentos do seed do dia');

  // Segundo cliente com atendimento único hoje para validar troca de rascunho e fechamento unitário,
  // mantendo agAna + agBruno (mesmo cliente no mesmo dia) para validar o agrupamento automático.
  const cliOutro = { id: randomUUID(), empresa_id: empresa.id, nome: 'Cliente Outro', ativo: true };
  const agOutro = {
    id: randomUUID(), empresa_id: empresa.id, profissional_id: bruno.id, servico_id: corte.id,
    cliente_id: cliOutro.id, data: HOJE, horario: '12:00:00', duracao_min: 60, status: 'agendado', valor_centavos: 6000
  };
  await plantar('clientes', [cliOutro]);
  await plantar('agendamentos', [agOutro]);

  const browser = await chromium.launch();
  const erros = [];
  try {
    const profissional = await entrar(browser, 'profissional', erros);
    await linha(profissional, agAna.id).waitFor();
    assert.equal(await linha(profissional, agBruno.id).isVisible(), false);
    assert.doesNotMatch(await profissional.locator('#comandasHome').innerText(), /R\$|Recebid/, 'sem histórico, sem valores');
    await conferirSelecaoPorTeclado(profissional);

    const admin = await entrar(browser, 'admin', erros);
    // Pode consultar a agenda da equipe, mas continua fechando só os próprios atendimentos.
    const membro = (await db('empresa_memberships')).find(m => m.role === 'profissional');
    await admin.evaluate(async id => {
      const { api } = await import('/js/api.js');
      await api('/equipe/permissoes/' + id, { method: 'PUT', body: { permissoes: ['agenda:ver'] } });
    }, membro.id);
    const leituras = [];
    const equipe = await entrar(browser, 'profissional', erros, leituras, false);
    await equipe.locator(`[data-id="${agBruno.id}"]`).first().click();
    await equipe.locator('#actionSheet:not(.hidden)').waitFor();
    const checkoutDeColega = await equipe.locator('[data-sheet-action="checkout"]').isVisible();
    await equipe.keyboard.press('Escape');
    await equipe.locator(`[data-id="${agAna.id}"]`).first().click();
    leituras.length = 0;
    await equipe.click('[data-sheet-action="checkout"]');
    await equipe.locator('#comandasCheckout').waitFor();
    assert.match(await equipe.locator('#coItensLista').innerText(), /Barba/);
    const consultasOcultas = daLista(leituras).length;
    await equipe.click('#btnVoltarCheckoutComandas');
    await linha(equipe, agAna.id).waitFor();
    const focoRestaurado = await linha(equipe, agAna.id).evaluate(el => el === document.activeElement);
    const medido = { checkoutDeColega, consultasOcultas, focoRestaurado };
    console.log('Agenda → checkout próprio → lista:', medido);
    assert.deepEqual(medido, { checkoutDeColega: false, consultasOcultas: 0, focoRestaurado: true });

    const chamadas = [];
    const p = await entrar(browser, 'recepcao', erros, chamadas);
    const chamadasDaFila = () => daLista(chamadas);
    await linha(p, agAna.id).waitFor();
    await linha(p, agBruno.id).waitFor();
    await linha(p, agOutro.id).waitFor();
    assert.doesNotMatch(await p.locator('#comandasHome').innerText(), /R\$|Recebid/, 'sem histórico, sem valores');
    assert.deepEqual(chamadasDaFila(), [LISTA]);
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    // Mesmo cliente (Cliente Teste) com 2 horários no dia: pré-seleciona ambos com desmarcação em 1 toque.
    await abrirDaFila(p, agAna.id);
    await p.locator('#comandasCheckout').waitFor();
    assert.equal(await p.isVisible('#coGrupoAgendamentos'), true);
    assert.equal(await p.locator(`#coGrupoAgendamentos input[data-co-ag="${agAna.id}"]`).isChecked(), true);
    assert.equal(await p.locator(`#coGrupoAgendamentos input[data-co-ag="${agBruno.id}"]`).isChecked(), true);
    assert.match(await p.locator('#coItensLista').innerText(), /Barba/);
    assert.match(await p.locator('#coItensLista').innerText(), /Corte/);
    assert.equal(await p.getAttribute('#coItensSubtotal', 'data-subtotal'), '10000');
    assert.deepEqual(chamadasDaFila(), [LISTA], 'abrir o detalhe e o editor não repete a leitura');

    // Desmarcar 1 horário remove só ele; remarcar volta ao grupo completo.
    await p.uncheck(`#coGrupoAgendamentos input[data-co-ag="${agBruno.id}"]`);
    assert.equal(await p.getAttribute('#coItensSubtotal', 'data-subtotal'), '4000');
    await p.check(`#coGrupoAgendamentos input[data-co-ag="${agBruno.id}"]`);
    assert.equal(await p.getAttribute('#coItensSubtotal', 'data-subtotal'), '10000');

    await escolherPix(p);
    await esperarConferido(p);
    assert.match(await p.locator('#pvRecebido').textContent(), /100,00/);
    assert.match(await p.locator('#pvCliente').textContent(), /Cliente Teste/);
    assert.match(await p.locator('#pvFormas').textContent(), /Pix/);
    await p.click('#coTileGorjeta');
    await p.click('[data-gorjeta="500"]');
    assert.equal(await p.isDisabled('#btnFechar'), true, 'alterar o valor exige conferir de novo');
    await esperarConferido(p);
    assert.match(await p.textContent('#btnFechar'), /105,00/, 'o botão repete o valor conferido');
    assert.equal((await db('comandos')).length, 0);

    await p.click('#btnVoltarCheckoutComandas');
    await abrirDaFila(p, agAna.id);
    await p.locator('#comandasCheckout').waitFor();
    assert.equal(await p.inputValue('#coForma'), 'Pix', 'a mesma agenda reabre o rascunho');
    await p.click('#btnVoltarCheckoutComandas');

    // Abrir atendimento de OUTRO cliente pede confirmação para descartar o rascunho atual.
    const cancelou = p.waitForEvent('dialog');
    await linha(p, agOutro.id).click();
    const tentarOutro = p.click('#btnComandaDoAtendimento');
    await (await cancelou).dismiss();
    await tentarOutro;
    await p.locator('#comandasDetalhe').waitFor();
    assert.equal(await p.isVisible('#comandasCheckout'), false);
    await p.click('#btnVoltarComandas');
    await abrirDaFila(p, agAna.id);
    await p.locator('#comandasCheckout').waitFor();
    assert.equal(await p.inputValue('#coForma'), 'Pix');
    assert.match(await p.locator('#coItensLista').innerText(), /Barba/);
    await p.click('#btnVoltarCheckoutComandas');

    await linha(p, agOutro.id).click();
    p.once('dialog', dialog => dialog.accept());
    await p.click('#btnComandaDoAtendimento');
    await p.locator('#comandasCheckout').waitFor();
    assert.equal(await p.isVisible('#coGrupoAgendamentos'), false, 'cliente com 1 horário não exibe caixa de agrupamento');
    assert.match(await p.locator('#coItensLista').innerText(), /Corte/);
    assert.equal(await p.inputValue('#coForma'), '', 'a forma do rascunho anterior foi limpa');
    assert.equal(await p.isDisabled('#btnFechar'), true);
    assert.match(await p.locator('#tipValue').textContent(), /0,00/);

    await escolherPix(p);
    await esperarConferido(p);
    assert.match(await p.locator('#pvRecebido').textContent(), /60,00/);
    await p.click('#btnFechar');
    await p.locator('#cardResultado').waitFor();
    const id = (await p.locator('#resComandaId').textContent()).trim();
    assert.ok(id);
    const [comandas, pagamentos, agendaDepois] = await Promise.all([db('comandos'), db('comando_pagamentos'), db('agendamentos')]);
    assert.deepEqual(comandas.map(c => [c.id, c.total_recebido_centavos]), [[id, 6000]]);
    assert.deepEqual(pagamentos.map(x => [x.comando_id, x.forma_code, x.valor_centavos]), [[id, 'pix', 6000]]);
    assert.equal(agendaDepois.find(a => a.id === agOutro.id).status, 'concluido');
    assert.equal(agendaDepois.find(a => a.id === agAna.id).status, agAna.status);
    assert.equal(agendaDepois.find(a => a.id === agBruno.id).status, agBruno.status);
    assert.equal(chamadas.filter(x => x === 'POST /api/checkout/close').length, 1);

    await p.click('#btnVoltarCheckoutComandas');
    await linha(p, agAna.id).waitFor();
    await linha(p, agBruno.id).waitFor();
    assert.equal(await linha(p, agOutro.id).isVisible(), false, 'o atendimento pago sai da fila');

    // Fecha os 2 horários do Cliente Teste agrupados numa única comanda (R$ 100,00).
    await abrirDaFila(p, agAna.id);
    await p.locator('#comandasCheckout').waitFor();
    await escolherPix(p);
    await esperarConferido(p);
    assert.match(await p.locator('#pvRecebido').textContent(), /100,00/);
    await p.click('#btnFechar');
    await p.locator('#cardResultado').waitFor();
    const idGrupo = (await p.locator('#resComandaId').textContent()).trim();
    assert.ok(idGrupo && idGrupo !== id);
    const [comandas2, agendaGrupo] = await Promise.all([db('comandos'), db('agendamentos')]);
    assert.deepEqual(comandas2.map(c => [c.id, c.total_recebido_centavos]), [[id, 6000], [idGrupo, 10000]]);
    assert.equal(agendaGrupo.find(a => a.id === agAna.id).status, 'concluido');
    assert.equal(agendaGrupo.find(a => a.id === agBruno.id).status, 'concluido');
    await p.click('#btnVoltarCheckoutComandas');
    await p.locator('#comandasHome').waitFor();
    assert.equal(await linha(p, agAna.id).isVisible(), false);
    assert.equal(await linha(p, agBruno.id).isVisible(), false);

    // D-149: a mesma lista mostra o recebido; ontem fica à esquerda na faixa.
    const ontem = new Date(Date.now() - 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    await admin.click('#navCheckout'); // tocar na aba lê de novo
    await admin.click(`[data-comandas-dia="${ontem}"]`);
    await admin.waitForFunction(() => /Nenhuma comanda fechada/.test(document.getElementById('comandasRegistros').textContent));
    await admin.click(`[data-comandas-dia="${HOJE}"]`);
    await admin.locator(`[data-comandas-historico="${idGrupo}"]`).click();
    const detalhe = admin.locator('#comandasDetalhe');
    await detalhe.waitFor();
    assert.match(await detalhe.innerText(), /100,00/);
    assert.equal(await admin.isVisible('#btnComandaDoAtendimento'), false);
    assert.equal(await admin.isVisible('#comandasCheckout'), false);
    assert.deepEqual(erros, []);
    console.log('OK fila por papel, teclado, troca de rascunho, fechamento unitário e agrupado no dia, e histórico sem edição');
  } finally {
    await browser.close();
  }
})().catch(e => { console.error('E2E FALHOU', e); process.exitCode = 1; });
