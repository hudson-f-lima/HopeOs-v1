// E2E (Playwright/Chromium): comanda com vários serviços, vários produtos e vários
// profissionais (D-020), sob a CSP de produção. Um cliente, uma comanda: corte com
// um profissional, barba com outro, um kit de 2 produtos vendido por um deles e um
// produto avulso; remoção de item; fechamento; conferência no banco.
const { autorizacaoAdmin, conceder } = require('./sessao-fixture');
const { chromium } = require('playwright');
const { adicionarItem, escolherPessoa, buscarEm, removerItem, escolherForma, definirGorjeta, informarRecebido, esperarConferido, fecharComanda, itemN } = require('./montar-comanda');
const WEB = process.env.E2E_WEB || 'http://127.0.0.1:5599';
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const BASE = `${WEB}/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const preparar = async (path, body) => fetch(`${API}/api${path}`, { method: 'POST', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`); if (!ok) falhas.push(rotulo); };

const somaDosItens = p => p.getAttribute('#coItensSubtotal', 'data-subtotal');
// Produto entra com quem já atende; aqui se diz quem vendeu e quantos.
async function venderKit(p, n, vendedor, quantos) {
  await itemN(p, n).click();
  await p.locator('#coItemCorpo [data-colaborador]').filter({ hasText: vendedor }).first().click();
  for (let i = 1; i < quantos; i++) await p.click('[data-quantidade="1"]');
  await p.click('#coItemCorpo [data-co-fechar]');
}

(async () => {
  // Dois produtos com estoque; pomada com comissão de 10% para quem vende.
  const pomada = await preparar('/produtos', { nome: 'Pomada', custoCentavos: 1000, precoVendaCentavos: 3000, estoqueInicial: 10, comissaoPct: 10 });
  const shampoo = await preparar('/produtos', { nome: 'Shampoo', custoCentavos: 1500, precoVendaCentavos: 4500, estoqueInicial: 5 });
  confere('produtos do seed', pomada.ok && shampoo.ok, JSON.stringify([pomada.error, shampoo.error]));
  const seisx = await preparar('/formas-pagamento', { code: 'credito_6x', label: 'Crédito 6x', taxaPct: 9.5795 });
  confere('forma Crédito 6x criada', seisx.ok, JSON.stringify(seisx.error));
  const profs = await db('profissionais');
  const ana = profs.find(x => x.nome === 'Ana'); const bruno = profs.find(x => x.id !== ana.id);

  await conceder(API, 'recepcao', ['comanda:carteira']); // valor recebido, fiado e troco (D-146)

  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const erros = [];
  p.on('pageerror', e => erros.push(e.message));
  p.on('response', r => { if (r.status() >= 400) erros.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', 'recepcao@dev.local'); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
  await p.click('#navCheckout'); await p.click('#btnNovaComanda');
  confere('abas falsas "Serviços/Produtos" removidas', await p.locator('#checkoutTabs').count() === 0);
  confere('sem histórico de vendas, o bloco "Mais vendidos" não aparece', !(await p.isVisible('#coAtalhos')));

  // 1) Corte com o Bruno: sem ninguém na comanda, a tela pergunta quem fez.
  await p.click('#btnOutroItem'); await buscarEm(p, '#coBuscaItem', 'Corte');
  await p.waitForSelector('#dlgColaborador[open]');
  // Fechar sem escolher deixa o item marcado, e o botão diz o que falta: comissão não se adivinha.
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => /Escolha quem fez Corte/.test(document.getElementById('btnFalta').textContent));
  confere('serviço sem quem fez não confere nem fecha', /Falta quem fez/.test(await itemN(p, 0).innerText()) && await p.isDisabled('#btnFechar'));
  await p.click('#btnFalta'); await escolherPessoa(p, bruno.nome);
  // 2) Barba com a Ana + kit de 2 pomadas vendido por ela.
  await adicionarItem(p, 'Barba', ana.nome);
  await adicionarItem(p, 'Pomada'); await venderKit(p, 2, ana.nome, 2);
  // 3) Shampoo avulso vendido pelo Bruno; 4) item errado, removido em seguida
  await adicionarItem(p, 'Shampoo', bruno.nome);
  await adicionarItem(p, 'Corte', ana.nome);
  confere('5 itens na lista, soma 265,00', await p.locator('#coItensLista [data-item]').count() === 5 && await somaDosItens(p) === '26500', await somaDosItens(p));
  await removerItem(p, 4);
  confere('remover item: 4 itens, soma 205,00', await p.locator('#coItensLista [data-item]').count() === 4 && await somaDosItens(p) === '20500');
  const rotulos = await p.$$eval('#coItensLista .co-item-desc', ns => ns.map(n => n.textContent.trim()));
  confere('cada item mostra o seu colaborador', rotulos[0].includes(bruno.nome) && rotulos[1].includes(ana.nome) && rotulos[2].startsWith('Pomada × 2') && rotulos[2].includes(ana.nome) && rotulos[3].includes(bruno.nome), JSON.stringify(rotulos));

  // Taxa visível antes de fechar: 205,00 em 6x a 9,5795% = 19,64 de taxa; no Pix, zero.
  await escolherForma(p, 'credito_6x'); await esperarConferido(p);
  confere('taxa à vista no bloco Pagamento, sem abrir nada', /Taxa R\$\s19,64/.test(await p.textContent('#coTilePagamentoTaxa')) && await p.isVisible('#coTilePagamentoTaxa'));
  await p.click('#coTilePagamento'); await p.waitForSelector('#coTaxaAviso:not(.hidden)');
  const aviso = (await p.textContent('#coTaxaAviso')).replace(/\s+/g, ' ');
  confere('aviso: 6x custa 19,64 e o Pix sai 19,64 mais barato', await p.getAttribute('#coTaxaAviso', 'data-taxa') === '1964' && /19,64/.test(aviso) && /Pix/.test(aviso) && /a menos/.test(aviso), aviso);
  confere('aviso bate com a taxa do resumo', /19,64/.test(await p.textContent('#pvTaxa')), await p.textContent('#pvTaxa'));
  confere('botão de troca com 44px', (await p.locator('#btnTrocarForma').boundingBox()).height >= 44);
  await p.click('#btnTrocarForma');
  await p.waitForFunction(() => /não tem taxa/.test(document.getElementById('coTaxaAviso').textContent));
  confere('trocar para Pix: campo muda, taxa zera e nada foi gravado', await p.textContent('#coTilePagamentoNome') === 'Pix' && /0,00/.test(await p.textContent('#pvTaxa')) && (await db('comandos')).length === 0);
  await p.locator('#coTaxaAviso').screenshot({ path: require('path').join(require('os').tmpdir(), 'hopeos-taxa-aviso.png') });
  await p.keyboard.press('Escape');
  await esperarConferido(p);
  confere('resumo: serviços 100,00 e produtos 105,00', /100,00/.test(await p.textContent('#pvServicos')) && /105,00/.test(await p.textContent('#pvProdutos')), `${await p.textContent('#pvServicos')} | ${await p.textContent('#pvProdutos')}`);
  await fecharComanda(p);

  const itens = await db('comando_itens'); const comandos = await db('comandos'); const produtos = await db('produtos');
  confere('uma comanda com 4 itens', comandos.length === 1 && itens.length === 4 && itens.every(i => i.comando_id === comandos[0].id));
  const servicos = itens.filter(i => i.tipo === 'servico'); const prods = itens.filter(i => i.tipo === 'produto');
  confere('dois serviços com profissionais diferentes', servicos.length === 2 && new Set(servicos.map(i => i.profissional_id)).size === 2);
  const kit = prods.find(i => i.descricao === 'Pomada');
  confere('kit: 2 pomadas, vendedora Ana, comissão de 10% = 6,00', kit && kit.quantidade === 2 && kit.profissional_id === ana.id && kit.valor_liquido_centavos === 6000 && kit.comissao_centavos === 600, JSON.stringify(kit && [kit.quantidade, kit.valor_liquido_centavos, kit.comissao_centavos]));
  confere('shampoo com vendedor Bruno', prods.some(i => i.descricao === 'Shampoo' && i.profissional_id === bruno.id));
  confere('estoque baixado: pomada 8, shampoo 4', produtos.find(x => x.nome === 'Pomada').estoque_atual === 8 && produtos.find(x => x.nome === 'Shampoo').estoque_atual === 4);
  confere('total recebido 205,00', comandos[0].total_recebido_centavos === 20500);
  confere('lista zerada depois de fechar', await p.locator('#coItensLista [data-item]').count() === 0 && !(await p.isVisible('#coItens')));

  // Fluxo simples: um serviço, uma forma e fechar.
  await p.click('#btnOutraComanda');
  await adicionarItem(p, 'Barba', ana.nome); await escolherForma(p, 'pix'); await fecharComanda(p);
  confere('fluxo simples de um serviço continua funcionando', (await db('comandos')).length === 2 && (await db('comando_itens')).length === 5);

  // ---- Atalhos "Mais vendidos" (aparecem depois das vendas acima) ----
  await p.click('#btnOutraComanda');
  await p.waitForSelector('#coAtalhos:not(.hidden)');
  const atalhos = await p.$$eval('#coAtalhosLista [data-atalho]', ns => ns.map(n => [n.dataset.atalho, n.querySelector('span').textContent]));
  // Barba 2 vendas, Corte 1; Pomada 2 unidades, Shampoo 1.
  confere('atalhos: os três mais vendidos, serviços e produto', JSON.stringify(atalhos) === JSON.stringify([['servico', 'Barba'], ['servico', 'Corte'], ['produto', 'Pomada']]), JSON.stringify(atalhos));
  const visual = await p.$$eval('#coAtalhosLista [data-atalho]', ns => ns.map(n => [n.children.length, n.querySelector('small').textContent.trim()]));
  const colunas = await p.$eval('.co-atalhos-grid', n => getComputedStyle(n).gridTemplateColumns.split(' ').length);
  confere('atalhos: só nome e preço, em 2 colunas', colunas === 2 && visual.every(v => v[0] === 2 && /^R\$\s?\d/.test(v[1])), JSON.stringify([colunas, visual]));
  const alturas = await p.$$eval('#coAtalhosLista [data-atalho]', ns => ns.map(n => n.getBoundingClientRect().height));
  confere('atalhos: alvo de toque ≥ 44px', alturas.every(h => h >= 44), JSON.stringify(alturas));
  await p.click('[data-atalho="servico"] >> text=Corte');
  confere('atalho de serviço sem ninguém na comanda pergunta quem fez', await p.isVisible('#dlgColaborador'));
  await escolherPessoa(p, bruno.nome);
  await p.click('[data-atalho="servico"] >> text=Barba');
  confere('quem está na comanda não faz Barba: só aparece quem faz', JSON.stringify(await p.locator('#coColaboradorOpcoes button').allTextContents()) === JSON.stringify([ana.nome]));
  await escolherPessoa(p, ana.nome);
  await p.click('[data-atalho="produto"] >> text=Pomada');
  await p.waitForSelector('#coItensLista [data-item="2"]');
  const viaAtalho = await p.$$eval('#coItensLista .co-item-desc', ns => ns.map(n => [...n.children].map(x => x.textContent)));
  confere('produto entra em um toque, vendido por quem atendeu por último', JSON.stringify(viaAtalho) === JSON.stringify([['Corte', bruno.nome], ['Barba', ana.nome], ['Pomada', 'Vendido por ' + ana.nome]]) && await somaDosItens(p) === '13000', JSON.stringify(viaAtalho));
  confere('atalho não grava nada', (await db('comandos')).length === 2);
  await escolherForma(p, 'pix'); await fecharComanda(p);
  const ultimos = (await db('comando_itens')).slice(-3);
  confere('comanda montada por atalho fecha com os itens certos', (await db('comandos')).length === 3 && ultimos.filter(i => i.tipo === 'servico').length === 2 && ultimos.some(i => i.tipo === 'produto' && i.descricao === 'Pomada' && i.profissional_id === ana.id && i.quantidade === 1));

  // ---- Total vivo, gorjeta, alvos de toque e largura ----
  await p.click('#btnOutraComanda');
  await adicionarItem(p, 'Barba', ana.nome);
  await p.click('[data-atalho="servico"] >> text=Corte');
  confere('com quem atende já na comanda e fazendo o serviço, um toque basta', !(await p.isVisible('#dlgColaborador')) && (await itemN(p, 1).innerText()).includes(ana.nome));
  confere('total vivo soma os itens', /100,00/.test(await p.textContent('#coTotalVivo')), await p.textContent('#coTotalVivo'));
  await definirGorjeta(p, 500);
  confere('gorjeta de R$ 5 entra no bloco e no total', /5,00/.test(await p.textContent('#coTileGorjetaValor')) && /105,00/.test(await p.textContent('#coTotalVivo')), `${await p.textContent('#coTileGorjetaValor')} | ${await p.textContent('#coTotalVivo')}`);
  await escolherForma(p, 'pix');
  confere('a forma aparece no bloco e fica marcada na janela', await p.textContent('#coTilePagamentoNome') === 'Pix' && await p.getAttribute('#coFormaChips [data-forma-chip="pix"]', 'aria-pressed') === 'true');
  await esperarConferido(p);
  confere('um botão só na barra, com o valor e a forma', await p.locator('#coActionBar .co-cta:visible').count() === 1 && /Fechar R\$\s105,00 no Pix/.test(await p.textContent('#btnFechar')), await p.textContent('#btnFechar'));
  for (const width of [390, 360, 320]) {
    await p.setViewportSize({ width, height: 800 });
    const alvos = await p.$$eval('#comandasCheckout button', ns => ns.filter(n => n.offsetParent).map(n => [n.id || n.className, Math.round(n.getBoundingClientRect().width), Math.round(n.getBoundingClientRect().height)]));
    confere(`${width}px: alvos de 44px e sem rolagem lateral`, alvos.every(([, w, h]) => w >= 44 && h >= 44) && await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), JSON.stringify(alvos.filter(([, w, h]) => w < 44 || h < 44)));
  }
  await p.setViewportSize({ width: 390, height: 844 });

  // ---- A7 do teste real (27/12/2026): fechar o app de vez e reabrir, com o IndexedDB do navegador ----
  await p.waitForFunction(() => /^Salvo neste aparelho às/.test(document.getElementById('coRascunhoStatus').textContent));
  const tela = pg => pg.evaluate(() => [...document.querySelectorAll('#coItensLista .co-item-desc')].map(n => n.textContent.trim())
    .concat(document.getElementById('coTilePagamentoNome').textContent, document.getElementById('coTileGorjetaValor').textContent));
  const antesDeFechar = await tela(p);
  const contexto = p.context();
  await p.close();
  const p2 = await contexto.newPage();
  p2.on('pageerror', e => erros.push(e.message));
  await p2.goto(BASE); await p2.waitForSelector('#appRoot:not(.hidden)');
  await p2.waitForFunction(() => document.querySelectorAll('#coItensLista [data-item]').length === 2);
  await p2.click('#navCheckout');
  await p2.waitForFunction(() => document.getElementById('btnNovaComanda').textContent === 'Continuar comanda');
  await p2.click('#btnNovaComanda');
  confere('A7: itens, forma e gorjeta voltam depois de fechar o app', JSON.stringify(await tela(p2)) === JSON.stringify(antesDeFechar), JSON.stringify(await tela(p2)));
  await contexto.setOffline(true);
  await p2.waitForSelector('#coOfflineAviso:not(.hidden)');
  await definirGorjeta(p2, 1000);
  await p2.waitForFunction(() => /10,00/.test(document.getElementById('tipValue').textContent) && /^Salvo neste aparelho/.test(document.getElementById('coRascunhoStatus').textContent));
  confere('sem internet: edita, salva no aparelho e não promete servidor', !/servidor/.test(await p2.textContent('#coRascunhoStatus')) && /só voltam com a internet/.test(await p2.textContent('#coOfflineAviso')));
  await contexto.setOffline(false);
  await esperarConferido(p2);
  await p2.locator('#tab-checkout').screenshot({ path: require('path').join(require('os').tmpdir(), 'hopeos-comanda.png') });
  // Segunda janela com a mesma comanda, já simulada: só a primeira fecha.
  const p3 = await contexto.newPage();
  p3.on('pageerror', e => erros.push(e.message));
  await p3.goto(BASE); await p3.waitForSelector('#appRoot:not(.hidden)');
  await p3.waitForFunction(() => document.querySelectorAll('#coItensLista [data-item]').length === 2);
  await p3.click('#navCheckout'); await p3.click('#btnNovaComanda');
  await esperarConferido(p3);
  await p2.bringToFront();
  await p2.click('#btnFechar'); await p2.waitForSelector('#cardResultado:not(.hidden)');
  await p3.bringToFront(); await p3.click('#btnFechar');
  await p3.waitForFunction(() => /fechada ou descartada em outra janela/.test(document.getElementById('coRascunhoStatus').textContent));
  confere('duas janelas: a segunda não fecha a mesma comanda', (await db('comandos')).length === 4 && !(await p3.isVisible('#cardResultado')));
  await p3.close();
  await p2.reload(); await p2.waitForSelector('#appRoot:not(.hidden)');
  await p2.click('#navCheckout'); await p2.waitForTimeout(500);
  confere('comanda recuperada fecha uma vez e não volta', (await db('comandos')).length === 4 && (await p2.textContent('#btnNovaComanda')) === '+ Nova comanda');

  // Valor recebido também volta; descartar tira a comanda da tela e do aparelho.
  await p2.click('#btnNovaComanda');
  await adicionarItem(p2, 'Barba', ana.nome);
  await informarRecebido(p2, 5000);
  const recebido = await p2.inputValue('#coValorRecebido');
  await p2.waitForFunction(() => /^Salvo neste aparelho/.test(document.getElementById('coRascunhoStatus').textContent));
  await p2.reload(); await p2.waitForSelector('#appRoot:not(.hidden)');
  await p2.waitForFunction(() => document.querySelectorAll('#coItensLista [data-item]').length === 1);
  confere('valor recebido volta', /50,00/.test(recebido) && await p2.inputValue('#coValorRecebido') === recebido, recebido);
  await p2.click('#navCheckout'); await p2.click('#btnNovaComanda');
  p2.once('dialog', d => d.accept()); await p2.click('#btnMaisComanda'); await p2.click('#btnDescartarComanda');
  await p2.waitForFunction(() => document.querySelectorAll('#coItensLista [data-item]').length === 0);
  await p2.waitForTimeout(300); await p2.reload(); await p2.waitForSelector('#appRoot:not(.hidden)');
  await p2.click('#navCheckout'); await p2.waitForTimeout(500);
  confere('comanda descartada não volta', (await p2.textContent('#btnNovaComanda')) === '+ Nova comanda' && (await db('comandos')).length === 4);

  console.log('RECEPCAO erros:', JSON.stringify(erros));
  await b.close();
  console.log('ERROS:', JSON.stringify(falhas));
  if (falhas.length) process.exitCode = 1;
})();
