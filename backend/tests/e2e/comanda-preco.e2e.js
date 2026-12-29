// Preço combinado e cortesia na tela da comanda (D-150): quem pode, o que a tela diz antes de confirmar e o que fica gravado.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');
const { autorizacaoAdmin, conceder } = require('./sessao-fixture');
const { escolherCliente, adicionarItem, esperarConferido, fecharComanda, itemN } = require('./montar-comanda');
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const BASE = `${process.env.E2E_WEB || 'http://127.0.0.1:5599'}/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const plantar = async (t, linhas) => assert.equal((await fetch(`${API}/__db/${t}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(linhas) })).status, 200);
const pedir = async (rota, body) => {
  const r = await fetch(`${API}/api${rota}`, { method: 'POST', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.ok(r.ok, `${rota} ${r.status}`);
  return (await r.json()).data;
};

(async () => {
  await pedir('/formas-pagamento', { code: 'credito', label: 'Cartão de crédito', taxaPct: 5 });
  await pedir('/formas-pagamento', { code: 'dinheiro', label: 'Dinheiro' });
  await conceder(API, 'recepcao', ['comanda:historico']);
  const empresa = (await db('empresas'))[0].id;
  const corte = (await db('servicos')).find(s => s.nome === 'Corte');
  const pessoa = Object.fromEntries(['Preco Um', 'Preco Dois', 'Preco Tres', 'Preco Plano'].map(nome => [nome, randomUUID()]));
  await plantar('clientes', Object.entries(pessoa).map(([nome, id]) => ({ id, empresa_id: empresa, nome, ativo: true, credit_limit_cents: '0', debt_balance_cents: '0' })));
  const plano = await pedir('/assinaturas/planos', { nome: 'Clube', precoCentavos: 11500, comissao: { regra: 'rateio', percentual: 50 }, itens: [{ servicoId: corte.id, limitePorCiclo: 4 }] });
  await pedir('/assinaturas', { clienteId: pessoa['Preco Plano'], planoId: plano.id, pagamento: { forma: 'dinheiro' } });

  const navegador = await chromium.launch();
  const p = await (await navegador.newContext({ viewport: { width: 360, height: 780 }, serviceWorkers: 'block' })).newPage();
  p.setDefaultTimeout(8000);
  const erros = [];
  p.on('pageerror', e => erros.push(e.message));
  p.on('dialog', d => d.accept());
  const abrir = async () => { await p.click('#navCheckout'); await p.click('#btnNovaComanda'); };
  const entrar = async () => { await p.goto(BASE); await p.waitForSelector('#appRoot:not(.hidden)'); await abrir(); };
  const vendaDe = async nome => (await db('comandos')).find(c => c.cliente_id === pessoa[nome]);

  await p.goto(BASE);
  await p.fill('#loginEmail', 'recepcao@dev.local'); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)');

  // Sem a liberação: vê o preço e o motivo, sem campo.
  await abrir();
  await escolherCliente(p, 'Preco Um'); await adicionarItem(p, 'Corte', 'Bruno');
  await itemN(p, 0).click();
  assert.equal(await p.locator('#coItemPreco').count(), 0);
  assert.match(await p.innerText('#coItemCorpo'), /R\$ 60,00[\s\S]*Só quem o proprietário liberar/);
  await p.click('#coItemCorpo [data-co-fechar]');
  await conceder(API, 'recepcao', ['comanda:historico', 'comanda:preco']);

  // Preço combinado: o botão diz o valor, desistir não muda nada, e o total acompanha.
  await entrar();
  await itemN(p, 0).click();
  assert.equal(await p.innerText('#btnItemPronto'), 'Pronto');
  await p.fill('#coItemPreco', '4500');
  assert.match(await p.innerText('#btnItemPronto'), /Usar R\$ 45,00/);
  await p.keyboard.press('Escape');
  assert.match(await itemN(p, 0).innerText(), /R\$ 60,00/);
  await itemN(p, 0).click(); await p.fill('#coItemPreco', '4500'); await p.keyboard.press('Enter');
  await p.waitForSelector('#dlgItem', { state: 'hidden' });
  assert.match(await itemN(p, 0).innerText(), /preço combinado[\s\S]*R\$ 60,00[\s\S]*R\$ 45,00/);
  await esperarConferido(p);
  assert.match(await p.innerText('#btnFechar'), /45,00/);
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, 'sem rolagem lateral em 360 px');
  // Recarregar não perde o que foi combinado.
  await p.waitForFunction(() => /^Salvo/.test(document.getElementById('coRascunhoStatus').textContent));
  await entrar();
  assert.match(await itemN(p, 0).innerText(), /R\$ 45,00/);
  await fecharComanda(p);
  assert.match(await p.textContent('#resItens'), /preço combinado/);
  const combinada = await vendaDe('Preco Um');
  const [item] = (await db('comando_itens')).filter(i => i.comando_id === combinada.id);
  assert.equal(item.valor_liquido_centavos, 4500);

  // Cortesia: só pelo botão, nunca pelo Enter; fecha sem pagamento e sem comissão.
  await entrar();
  await escolherCliente(p, 'Preco Dois'); await adicionarItem(p, 'Corte', 'Bruno');
  await itemN(p, 0).click(); await p.fill('#coItemPreco', '0'); await p.keyboard.press('Enter');
  assert.equal(await p.isVisible('#dlgItem'), true, 'zero por engano não vira cortesia no Enter');
  assert.equal(await p.innerText('#btnItemPronto'), 'Dar cortesia');
  await p.click('#btnItemPronto');
  await esperarConferido(p);
  assert.equal(await p.innerText('#btnFechar'), 'Fechar como cortesia');
  assert.equal(await p.innerText('#coTilePagamentoNome'), 'Cortesia');
  // Voltar à tabela e dar de novo; trocar por outro cliente desfaz.
  await itemN(p, 0).click(); await p.click('#btnPrecoDeTabela'); await p.click('#btnItemPronto');
  await p.waitForFunction(() => /60,00/.test(document.getElementById('coTotalVivo').textContent));
  await itemN(p, 0).click(); await p.fill('#coItemPreco', '0'); await p.click('#btnItemPronto');
  await escolherCliente(p, 'Preco Tres');
  await p.waitForFunction(() => /60,00/.test(document.getElementById('coTotalVivo').textContent));
  await itemN(p, 0).click(); await p.fill('#coItemPreco', '0'); await p.click('#btnItemPronto');
  await fecharComanda(p);
  const cortesia = await vendaDe('Preco Tres');
  assert.deepEqual((await db('comando_pagamentos')).filter(x => x.comando_id === cortesia.id), []);
  assert.deepEqual((await db('comando_itens')).filter(i => i.comando_id === cortesia.id).map(i => [i.valor_liquido_centavos, i.comissao_centavos]), [[0, 0]]);

  // No plano, o item não oferece preço até a pessoa dispensar o plano.
  await entrar();
  await escolherCliente(p, 'Preco Plano'); await adicionarItem(p, 'Corte', 'Bruno');
  await p.waitForFunction(() => /coberto/.test(document.getElementById('coItensLista').textContent));
  await itemN(p, 0).click();
  assert.equal(await p.locator('#coItemPreco').count(), 0);
  await p.click('#coItemCorpo [data-sem-plano]');
  await itemN(p, 0).click(); await p.fill('#coItemPreco', '3000'); await p.click('#btnItemPronto');
  await esperarConferido(p);
  assert.match(await p.innerText('#btnFechar'), /30,00/);

  // Internet lenta: com o plano ainda sem resposta, o campo espera. O plano chega e o campo sai.
  const cobertura = '**/api/assinaturas/cobertura*';
  let soltar;
  const presa = new Promise(ok => { soltar = ok; });
  await p.route(cobertura, async r => { await presa; await r.continue(); });
  await itemN(p, 0).click(); await p.click('#btnPrecoDeTabela'); await p.click('#btnItemPronto');
  await escolherCliente(p, 'Preco Um'); await escolherCliente(p, 'Preco Plano');
  await itemN(p, 0).click();
  assert.equal(await p.isDisabled('#coItemPreco'), true);
  assert.match(await p.innerText('#coItemPrecoNota'), /Consultando o plano/);
  soltar();
  await p.waitForSelector('#coItemPreco', { state: 'detached' });
  assert.match(await p.innerText('#coItemCorpo'), /coberto/);
  await p.click('#btnItemPronto');
  await p.unroute(cobertura);
  // Sem resposta do plano, o preço só abre depois de escolher não usar o plano.
  let derrubar;
  const queda = new Promise(ok => { derrubar = ok; });
  await p.route(cobertura, async r => { await queda; await r.abort(); });
  await escolherCliente(p, 'Preco Um'); await escolherCliente(p, 'Preco Plano');
  await itemN(p, 0).click();
  assert.equal(await p.isDisabled('#coItemPreco'), true);
  derrubar(); // a consulta cai com a janela aberta: a saída aparece sem fechar e abrir de novo
  await p.waitForFunction(() => /Não deu para saber/.test(document.getElementById('coItemCorpo').textContent));
  assert.equal(await p.locator('#coItemPreco').count(), 0);
  await p.click('#coItemCorpo [data-sem-plano]');
  await p.unroute(cobertura);
  await itemN(p, 0).click(); await p.fill('#coItemPreco', '2500'); await p.click('#btnItemPronto');
  await esperarConferido(p);
  assert.match(await p.innerText('#btnFechar'), /25,00/);

  // O detalhe da venda diz quem deu a cortesia.
  await p.goto(BASE); await p.waitForSelector('#appRoot:not(.hidden)'); await p.click('#navCheckout');
  await p.click(`[data-comandas-historico="${cortesia.id}"]`);
  assert.match(await p.innerText('#comandasDetalheConteudo'), /cortesia por Recepção Dev, tabela R\$ 60,00/);
  await p.click('#btnVoltarComandas');
  await p.click(`[data-comandas-historico="${combinada.id}"]`);
  assert.match(await p.innerText('#comandasDetalheConteudo'), /preço combinado por Recepção Dev, tabela R\$ 60,00/);

  await navegador.close();
  assert.deepEqual(erros, []);
  console.log('OK preço combinado e cortesia');
})().catch(e => { console.error('E2E FALHOU', e); process.exit(1); });
