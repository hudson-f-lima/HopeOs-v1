// Tela de montar e fechar a comanda (protótipo aprovado em 27/12/2026): blocos, janelas e conferência automática.
// Aqui ficam as regras de dinheiro da própria tela: crédito já preenchido, valor recebido que não passa para outro
// total nem para outro cliente, e conferência que não se repete sozinha depois de erro ou recusa.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');
const { autorizacaoAdmin, conceder } = require('./sessao-fixture');
const { escolherCliente, adicionarItem, buscarEm, removerItem, escolherForma, definirGorjeta, informarRecebido, esperarConferido, itemN } = require('./montar-comanda');
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const BASE = `${process.env.E2E_WEB || 'http://127.0.0.1:5599'}/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const plantar = async (t, linhas) => assert.equal((await fetch(`${API}/__db/${t}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(linhas) })).status, 200);
const preparar = async (rota, body) => {
  const r = await fetch(`${API}/api${rota}`, { method: 'POST', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.ok(r.ok, `${rota} ${r.status}`);
};
const recusa = (status, message, details = {}) => ({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ ok: false, error: { code: 'TESTE', message, details } }) });

(async () => {
  await preparar('/formas-pagamento', { code: 'credito', label: 'Cartão de crédito', taxaPct: 5 });
  await preparar('/formas-pagamento', { code: 'dinheiro', label: 'Dinheiro' });
  await preparar('/produtos', { nome: 'Pomada', custoCentavos: 1000, precoVendaCentavos: 3000, estoqueInicial: 10, comissaoPct: 10 });
  await conceder(API, 'recepcao', ['comanda:carteira']);
  const empresa = (await db('empresas'))[0].id;
  const servicos = await db('servicos');
  const corte = servicos.find(s => s.nome === 'Corte');
  const modelo = (await db('profissionais')).find(x => x.nome === 'Bruno');
  await plantar('clientes', [{ id: randomUUID(), empresa_id: empresa, nome: 'Marcos Outro', ativo: true, credit_limit_cents: '15000' }]);
  // Salão grande: um serviço que 40 pessoas fazem, entre 70 que fazem Corte ou não.
  const escova = randomUUID();
  await plantar('servicos', [{ ...corte, id: escova, nome: 'Escova', valor_centavos: 9000 }]);
  const equipe = Array.from({ length: 70 }, (_, i) => ({ ...modelo, id: randomUUID(), nome: `Pessoa ${String(i).padStart(2, '0')}` }));
  await plantar('profissionais', equipe);
  await plantar('profissional_servicos', equipe.slice(0, 40).map(x => ({ empresa_id: empresa, profissional_id: x.id, servico_id: escova })));

  const navegador = await chromium.launch();
  const erros = [];
  try {
    const ctx = await navegador.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const p = await ctx.newPage();
    p.setDefaultTimeout(10000);
    p.on('pageerror', e => erros.push(e.message));
    const perguntas = [];
    p.on('dialog', d => { perguntas.push(d.message()); d.accept(); });
    const conferencias = [];
    p.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/api/checkout/preview')) conferencias.push(r.postDataJSON()); });
    await p.goto(BASE);
    await p.fill('#loginEmail', 'recepcao@dev.local'); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
    await p.waitForSelector('#appRoot:not(.hidden)');
    await p.click('#navCheckout'); await p.click('#btnNovaComanda');
    const texto = id => p.textContent(id);
    const quieta = async ms => { const n = conferencias.length; await p.waitForTimeout(ms); return conferencias.length - n; };

    // ---- Vazia: diz o que falta, e o pagamento já vem em crédito ----
    assert.equal(await texto('#btnFalta'), 'Adicione um serviço ou produto');
    assert.equal(await texto('#coTilePagamentoNome'), 'Cartão de crédito');
    assert.equal(await p.isVisible('#coTileColaborador'), false);
    await p.click('#btnVoltarCheckoutComandas');
    assert.equal(await texto('#btnNovaComanda'), '+ Nova comanda', 'o crédito preenchido não conta como comanda começada');
    await p.click('#btnNovaComanda');

    // ---- Completa: confere uma vez, sozinha; fechar continua sendo um toque ----
    await escolherCliente(p, 'Cliente Teste');
    await adicionarItem(p, 'Corte', 'Bruno');
    await esperarConferido(p);
    assert.match(await texto('#btnFechar'), /^Fechar R\$\s60,00 no crédito$/);
    assert.match(await texto('#coTilePagamentoTaxa'), /3,00/);
    assert.deepEqual(conferencias.at(-1).payments, [{ formaCode: 'credito', valorCentavos: 6000 }]);
    assert.equal(await quieta(1500), 0, 'parada, a tela não fica conferindo');
    assert.equal(conferencias.length, 1);
    assert.equal((await db('comandos')).length, 0, 'conferir não grava');
    // Escolher outra coisa pela metade não muda nada.
    await p.click('#coTileCliente'); await p.fill('#coBuscaCliente', 'Mar'); await p.keyboard.press('Escape');
    assert.equal(await texto('#coTileClienteNome'), 'Cliente Teste');
    assert.equal(await p.isEnabled('#btnFechar'), true, 'procurar cliente não desfaz a conferência');

    // ---- Valor recebido vale para o total em que foi informado ----
    await p.click('#btnValorRecebido');
    assert.match(await p.inputValue('#coValorRecebido'), /60,00/, 'abre com o total');
    await p.fill('#coValorRecebido', '1000'); await p.keyboard.press('Escape');
    await p.waitForFunction(() => /60,00/.test(document.getElementById('coTotalVivo').textContent)); // cancelar não deixa fiado
    assert.equal(await texto('#coTotalDif'), 'Valor recebido');
    await informarRecebido(p, 5000);
    // O cliente tem R$ 45,00 de crédito: antes do fiado, a tela pede o crédito, e um toque resolve (D-153).
    assert.match(await texto('#coTotalDif'), /Faltam R\$\s10,00$/);
    assert.match(await texto('#coTotalMeta'), /Recebe agora · total R\$\s60,00/);
    assert.match(await texto('#btnFalta'), /Usar R\$\s10,00 do crédito/);
    await p.click('#btnFalta');
    await esperarConferido(p); // o dinheiro que entrou é o mesmo: não pergunta de novo
    assert.deepEqual([conferencias.at(-1).payments[0].valorCentavos, conferencias.at(-1).carteira.resgateCentavos, conferencias.at(-1).carteira.fiadoCentavos], [5000, 1000, 0]);
    await p.click('#btnLinhaContaUsar'); // desfaz: o crédito volta inteiro
    await adicionarItem(p, 'Pomada');
    await p.waitForFunction(() => /90,00/.test(document.getElementById('coTotalVivo').textContent));
    assert.equal(await texto('#coTelaAviso'), 'A comanda mudou. Diga quanto entrou.');
    await p.click('#btnFalta'); await p.click('#btnUsarRecebido'); // entrou o total: um toque confirma
    await esperarConferido(p);
    assert.equal(conferencias.at(-1).carteira ?? null, null, 'nem o crédito nem o fiado de antes seguem para o total novo');
    assert.equal(conferencias.at(-1).payments[0].valorCentavos, 9000);

    // ---- Trocar o cliente mantém os itens; saldo usado e valor recebido eram da outra conta ----
    await p.click('#btnLinhaContaUsar');
    assert.match(await texto('#btnLinhaConta'), /Crédito usado: − R\$\s45,00/);
    await p.click('#btnFalta'); await p.click('#btnUsarRecebido'); // o que entrou era para R$ 90,00
    await esperarConferido(p);
    assert.equal(conferencias.at(-1).carteira.resgateCentavos, 4500);
    await escolherCliente(p, 'Marcos Outro');
    assert.deepEqual(perguntas, [], 'sem horário da agenda, não há o que perguntar');
    assert.equal(await p.locator('#coItensLista [data-item]').count(), 2);
    assert.equal(await texto('#btnFalta'), 'Confirme o valor recebido');
    await p.click('#btnFalta'); await p.click('#btnUsarRecebido');
    await esperarConferido(p);
    assert.equal(conferencias.at(-1).carteira ?? null, null);
    await p.click('#btnValorRecebido'); await p.click('#btnRecebidoExato'); // daqui em diante, acompanha o total
    assert.equal(conferencias.at(-1).clienteId, (await db('clientes')).find(c => c.nome === 'Marcos Outro').id);

    // ---- Dois toques no mesmo produto somam na linha; remover volta ----
    await adicionarItem(p, 'Pomada');
    assert.match(await itemN(p, 1).innerText(), /Pomada × 2/);
    await removerItem(p, 1);
    await definirGorjeta(p, 700);
    assert.match(await texto('#coTotalVivo'), /67,00/);
    await p.click('#coTileGorjeta'); await p.click('#btnSemGorjeta');
    assert.equal(await texto('#coTileGorjetaValor'), 'Adicionar');

    // ---- Consulta do saldo que falha avisa, em vez de sumir ----
    await p.route('**/api/contas/cliente/*', r => r.fulfill(recusa(500, 'fora do ar')));
    await escolherCliente(p, 'Cliente Teste');
    await p.waitForFunction(() => /Não consegui ver o saldo/.test(document.getElementById('btnLinhaConta').textContent));
    await p.unroute('**/api/contas/cliente/*');
    await p.click('#btnLinhaContaUsar');
    await p.waitForFunction(() => /Saldo R\$\s45,00/.test(document.getElementById('btnLinhaConta').textContent));
    await esperarConferido(p);

    // ---- Erro ao conferir: uma tentativa, o aviso fica, e a pessoa decide ----
    await p.route('**/api/checkout/preview', r => r.fulfill(recusa(422, 'Estoque em conferência.')));
    let antes = conferencias.length;
    await escolherForma(p, 'dinheiro');
    await p.waitForFunction(() => document.getElementById('btnSimular').textContent === 'Conferir o total' && !document.getElementById('btnSimular').disabled);
    assert.equal(await quieta(1500), 0, 'não insiste sozinha');
    assert.equal(conferencias.length, antes + 1);
    assert.match(await p.evaluate(() => document.body.innerText), /Estoque em conferência/);
    assert.equal(await p.isDisabled('#btnFechar'), true);
    await p.unroute('**/api/checkout/preview');
    await p.click('#btnSimular');
    await esperarConferido(p);
    assert.match(await texto('#btnFechar'), /60,00 em dinheiro/);

    // ---- Recusa ao fechar: o motivo continua na tela e nada é reenviado sozinho ----
    await p.route('**/api/checkout/close', r => r.fulfill(recusa(422, 'Estoque insuficiente.', { checkoutNotCommitted: true })));
    await p.click('#btnFechar');
    await p.waitForFunction(() => /Estoque insuficiente/.test(document.body.innerText));
    assert.equal(await quieta(1500), 0);
    assert.match(await p.evaluate(() => document.body.innerText), /Estoque insuficiente/);
    await p.unroute('**/api/checkout/close');
    await escolherForma(p, 'pix'); // corrigiu: volta a conferir sozinha
    await esperarConferido(p);
    assert.equal((await db('comandos')).length, 0);

    // ---- Servidor lento: mudar no meio não gera conferência cruzada, e vale a última ----
    antes = conferencias.length;
    let lentas = 0;
    await p.route('**/api/checkout/preview', async r => { if (!lentas++) await new Promise(x => setTimeout(x, 1200)); await r.continue(); });
    await definirGorjeta(p, 500);
    await p.waitForTimeout(600);
    await definirGorjeta(p, 1000);
    await esperarConferido(p);
    assert.match(await texto('#btnFechar'), /70,00/);
    assert.equal(conferencias.length, antes + 2);
    await p.unroute('**/api/checkout/preview');
    await p.click('#coTileGorjeta'); await p.click('#btnSemGorjeta');

    // ---- Preço do plano que muda na conferência pede um toque, com o aviso à vista ----
    await p.route('**/api/assinaturas/cobertura*', r => r.fulfill({ json: { ok: true, data: { melhor: { assinaturaId: randomUUID(), planoNome: 'Clube', situacaoUso: 'coberto', coberto: true, cobrarCentavos: 0, precoTabelaCentavos: 6000, consomeUso: true, usoDoCiclo: { usados: 0, limite: 4 }, motivos: [] } } } }));
    antes = conferencias.length;
    await p.waitForFunction(() => /Conferir o total/.test(document.getElementById('btnSimular').textContent) || !document.getElementById('btnFechar').disabled);
    if (await p.isEnabled('#btnFechar')) { await escolherForma(p, 'credito'); }
    await p.waitForFunction(() => /Valores do plano atualizados/.test(document.getElementById('coPlanoAviso').textContent) && !document.getElementById('btnSimular').disabled);
    assert.equal(await quieta(1200), 0, 'valor do plano que mudou não é confirmado sozinho');
    assert.equal(await p.isDisabled('#btnFechar'), true);
    await p.unroute('**/api/assinaturas/cobertura*');
    await removerItem(p, 0);

    // ---- 70 pessoas: busca, só com quem faz o serviço ----
    await p.click('#btnOutroItem'); await buscarEm(p, '#coBuscaItem', 'Escova');
    await p.waitForSelector('#coBuscaColaborador:visible');
    assert.equal(await p.getAttribute('#coBuscaColaborador', 'placeholder'), 'Buscar entre 40 pessoas');
    await p.fill('#coBuscaColaborador', 'Pessoa 55');
    assert.doesNotMatch(await p.innerText('#coBuscaColaborador-options'), /Pessoa 55/, 'quem não faz o serviço não aparece');
    await p.fill('#coBuscaColaborador', 'pesoa 12');
    await p.locator('#coBuscaColaborador-options [data-value]').filter({ hasText: 'Pessoa 12' }).click();
    assert.equal(await texto('#coTileColaboradorNome'), 'Pessoa 12');
    await esperarConferido(p);

    // ---- Computador e temas ----
    for (const [largura, altura] of [[820, 1180], [1280, 800]]) {
      await p.setViewportSize({ width: largura, height: altura });
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const barra = await p.locator('#btnFechar').boundingBox();
      assert.ok(barra.y + barra.height <= altura, `fechar à vista em ${largura}px`);
    }

    // ---- Empresa nova, sem nenhum vínculo cadastrado: qualquer pessoa ativa serve, como no servidor ----
    for (const x of await db('profissionais')) {
      const r = await fetch(`${API}/api/profissionais/${x.id}/servicos`, { method: 'PUT', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: JSON.stringify({ servicoIds: [], confirmarSubstituicaoTotal: true }) });
      assert.ok(r.ok, `vínculos ${r.status}`);
    }
    assert.equal((await db('profissional_servicos')).length, 0);
    await ctx.close();
    const nova = await (await navegador.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })).newPage();
    nova.setDefaultTimeout(10000);
    nova.on('pageerror', e => erros.push(e.message));
    await nova.goto(BASE);
    await nova.fill('#loginEmail', 'recepcao@dev.local'); await nova.fill('#loginSenha', 'dev12345'); await nova.click('#btnLogin');
    await nova.waitForSelector('#appRoot:not(.hidden)');
    await nova.click('#navCheckout'); await nova.click('#btnNovaComanda');
    await escolherCliente(nova, 'Cliente Teste');
    await nova.click('#btnOutroItem'); await buscarEm(nova, '#coBuscaItem', 'Barba');
    await nova.waitForSelector('#dlgColaborador[open]');
    assert.doesNotMatch(await nova.textContent('#coColaboradorNota'), /Ninguém da equipe/, 'sem vínculo nenhum, a equipe ativa toda pode atender');
    await buscarEm(nova, '#coBuscaColaborador', 'Bruno');
    await esperarConferido(nova);
    const fechadas = (await db('comandos')).length;
    await nova.click('#btnFechar');
    await nova.waitForFunction(() => /fechada/i.test(document.getElementById('comandasCheckout').innerText));
    assert.equal((await db('comandos')).length, fechadas + 1);

    assert.deepEqual(erros, []);
    console.log('OK blocos, crédito preenchido, conferência única, erro e recusa sem insistência, valor recebido e saldo presos ao total e ao cliente, 70 pessoas, empresa sem vínculos');
  } finally { await navegador.close(); }
})().catch(e => { console.error('E2E FALHOU', e); process.exitCode = 1; });
