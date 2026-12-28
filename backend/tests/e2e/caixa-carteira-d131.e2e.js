// E2E (Playwright/Chromium, 390×844, CSP de produção): carteira do cliente (D-131, #177) refletindo no Caixa.
// Sem page.route nas rotas de carteira nem de caixa: o que o Caixa mostra vem do backend em memória depois da
// ação feita na Ficha do Cliente (UI → API → CaixaEngine → UI).
//  1) Crédito avulso (recepção, R$ 50,00 PIX) → Ficha: disponível +50 e motivo no extrato; Caixa (gestão):
//     "Recebimentos de carteira" com PIX R$ 50,00 e vendas (bruto) iguais.
//  2) Quitação com compensação cruzada (fiado R$ 30,00, recebe R$ 45,00 em dinheiro) → Ficha: fiado R$ 0,00 e
//     R$ 15,00 de crédito livre; Caixa: Dinheiro R$ 45,00 na seção, gaveta +R$ 45,00, vendas e comissões iguais.
//  3) Ajuste compensatório (gestão, +R$ 20,00 livre) → Ficha: disponível +20 e motivo; Caixa: nada muda.
//  3b) Limite de fiado (D-151, gestão): sem limite por padrão; define, e some a trava do fiado. Outra pessoa mudou antes: avisa.
//  4) RBAC e proteção: profissional não vê as ações; motivo é obrigatório (nenhum envio); o botão fica travado
//     enquanto envia e o duplo clique grava um recebimento só.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');
const { autorizacaoAdmin } = require('./sessao-fixture');
const { abrirFolha, fecharFolhas, irParaGestao } = require('./navegacao');

const WEB = process.env.E2E_WEB || 'http://127.0.0.1:5599';
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const BASE = `${WEB}/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const plantar = async (t, linhas) => {
  const r = await fetch(`${API}/__db/${t}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(linhas) });
  assert.equal(r.status, 200, `plantar ${t}`);
};
const api = async (path, body) => (await fetch(`${API}/api${path}`, { method: body ? 'POST' : 'GET',
  headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: body && JSON.stringify(body) })).json();
const hojeSP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const texto = s => String(s || '').replace(/\s+/g, ' ').trim();

async function entrar(browser, email) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'America/Sao_Paulo' });
  await ctx.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI || '(inline)'}`));
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(12000);
  p.erros = [];
  p.on('pageerror', e => p.erros.push(e.message));
  p.on('console', m => { if (m.type() === 'error') p.erros.push('console: ' + m.text()); });
  p.on('response', r => { if (r.status() >= 400 && r.url().startsWith(API)) p.erros.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  await p.goto(BASE);
  await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email);
  await p.fill('#loginSenha', 'dev12345');
  await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });
  return p;
}

async function abrirContaDoCliente(p, clienteId) {
  await fecharFolhas(p);
  if (!(await p.isVisible('#listClientes'))) {
    await irParaGestao(p);
    await p.click('[data-subtab="clientes"]');
  }
  await p.locator(`#listClientes [data-id="${clienteId}"] button[data-action="ficha-cliente"]`).click();
  await p.waitForSelector('#modalFichaCliente:not(.hidden)');
  await p.click('#fichaClienteTabs [data-ficha-cl-tab="conta"]');
  await p.waitForSelector('#fichaClienteCorpo .fconta-saldos');
}
async function fecharFicha(p) {
  await p.click('#modalFichaCliente .modal-fechar');
  await p.waitForSelector('#modalFichaCliente', { state: 'hidden' });
}
const saldos = async p => texto(await p.innerText('#fichaClienteCorpo .fconta-saldos'));
const extrato = async p => texto(await p.innerText('#fichaClienteCorpo'));

// Tela do Caixa (gestão): recarrega pelo formulário do próprio card e lê o que está na tela.
async function lerCaixa(p) {
  if (await p.isVisible('#btnFecharGestao')) await p.click('#btnFecharGestao');
  await abrirFolha(p, 'caixa');
  await p.waitForSelector('#caixaBruto');
  const resposta = p.waitForResponse(r => new URL(r.url()).pathname === '/api/caixa/fechamento' && r.status() === 200);
  await p.$eval('#caixaForm', f => f.requestSubmit());
  await resposta;
  await p.waitForTimeout(300);
  return p.evaluate(() => ({
    bruto: document.getElementById('caixaBruto').textContent.replace(/\s/g, ' ').trim(),
    esperado: Number(document.getElementById('caixaEsperado').dataset.esperado),
    recebTotal: Number(document.getElementById('caixaRecebCarteira')?.dataset.total || 0),
    recebLinha: (document.getElementById('caixaRecebCarteira')?.textContent || '').replace(/\s+/g, ' ').trim(),
    porForma: Object.fromEntries([...document.querySelectorAll('[data-receb-forma]')]
      .map(r => [r.dataset.recebForma, r.querySelector('b').textContent.replace(/\s/g, ' ').trim()])),
    vendasPorForma: Object.fromEntries([...document.querySelectorAll('#caixaResultado [data-forma]')]
      .map(r => [r.dataset.forma, r.querySelector('b').textContent.replace(/\s/g, ' ').trim()]))
  }));
}

(async () => {
  // Fixtures: forma "dinheiro" no cadastro (o seed só tem PIX) e dois clientes: um sem nada, um com fiado de R$ 30,00.
  const forma = await api('/formas-pagamento', { code: 'dinheiro', label: 'Dinheiro' });
  assert.ok(forma.ok || forma.error?.code === 'PAYMENT_METHOD_ALREADY_EXISTS', JSON.stringify(forma));
  const [empresa] = await db('empresas');
  const semFiado = { id: randomUUID(), empresa_id: empresa.id, nome: 'Carteira Avulso E2E', ativo: true,
    wallet_balance_cents: '0', debt_balance_cents: '0', credit_limit_cents: '0' };
  const comFiado = { id: randomUUID(), empresa_id: empresa.id, nome: 'Carteira Fiado E2E', ativo: true,
    wallet_balance_cents: '0', debt_balance_cents: '3000', credit_limit_cents: '10000' };
  await plantar('clientes', [semFiado, comFiado]);
  // Uma venda real no dia (PIX R$ 60,00): o recebimento de carteira em PIX não pode se misturar a ela.
  const servicos = await db('servicos'); const profs = await db('profissionais');
  const venda = await api('/checkout/close', { data: hojeSP, idempotencyKey: 'e2e-cxcart-venda-' + randomUUID(),
    itens: [{ tipo: 'servico', servicoId: servicos.find(x => x.nome === 'Corte').id, profissionalId: profs.find(x => x.nome === 'Ana').id }],
    payments: [{ formaCode: 'pix', valorCentavos: 6000 }] });
  assert.ok(venda.ok, 'venda de base: ' + JSON.stringify(venda.error));
  const itensAntes = (await db('comando_itens')).length;
  const comandasAntes = (await db('comandos')).length;
  const recebimentosAntes = (await db('caixa_recebimentos_carteira')).length;

  const browser = await chromium.launch();
  try {
    const admin = await entrar(browser, 'admin@dev.local');
    const recep = await entrar(browser, 'recepcao@dev.local');

    // Linha de base do Caixa do dia (gestão).
    const base = await lerCaixa(admin);
    console.log('CAIXA BASE:', JSON.stringify(base));
    assert.match(base.bruto, /60,00/, 'base com a venda do dia');
    assert.match(base.vendasPorForma.pix || '', /60,00/, 'venda em PIX na lista de vendas');

    // ---- 1) Crédito avulso pela recepção, com o botão travado durante o envio e duplo clique ----
    await abrirContaDoCliente(recep, semFiado.id);
    assert.match(await saldos(recep), /Disponível R\$ 0,00/);
    await recep.click('#fichaClienteCorpo [data-conta-acao="credito"]');
    await recep.waitForSelector('#fcontaForm');
    await recep.fill('#fcontaValor', '50,00');
    await recep.selectOption('#fcontaForma', 'pix');
    await recep.fill('#fcontaMotivo', 'Deixou crédito para o próximo corte');
    // Atraso no envio (a requisição segue para o backend real) só para observar o botão travado.
    let liberar;
    const segurar = new Promise(r => { liberar = r; });
    const envios = [];
    await recep.route('**/api/contas/cliente/*/creditos', async rota => { envios.push(rota.request().method()); await segurar; await rota.continue(); });
    await recep.dblclick('#fcontaEnviar');
    await recep.waitForFunction(() => document.getElementById('fcontaEnviar')?.disabled === true);
    assert.equal(texto(await recep.textContent('#fcontaEnviar')), 'Enviando…');
    liberar();
    await recep.waitForFunction(() => !document.getElementById('fcontaForm') && /Disponível\s*R\$\s?50,00/.test(document.querySelector('#fichaClienteCorpo .fconta-saldos').textContent));
    await recep.unroute('**/api/contas/cliente/*/creditos');
    assert.equal(envios.length, 1, 'duplo clique: um envio só');
    const ext1 = await extrato(recep);
    assert.match(ext1, /Crédito avulso/);
    assert.match(ext1, /Deixou crédito para o próximo corte/, 'motivo no extrato');
    const recebidos1 = (await db('caixa_recebimentos_carteira')).filter(r => r.cliente_id === semFiado.id);
    assert.equal(recebidos1.length, 1, 'um recebimento gravado');
    await fecharFicha(recep);

    const caixa1 = await lerCaixa(admin);
    console.log('CAIXA 1:', JSON.stringify(caixa1));
    assert.equal(caixa1.recebTotal - base.recebTotal, 5000, 'Caixa: +R$ 50,00 em recebimentos de carteira');
    assert.match(caixa1.porForma.pix || '', /50,00/, 'Caixa: PIX na seção de recebimentos');
    assert.equal(caixa1.bruto, base.bruto, 'vendas (bruto) iguais');
    assert.deepEqual(caixa1.vendasPorForma, base.vendasPorForma, 'vendas por forma iguais');
    assert.equal(caixa1.esperado, base.esperado, 'PIX não mexe na gaveta');

    // Crédito avulso no cartão: a taxa aparece na linha da forma, pela taxa do cadastro, sem mudar total nenhum (D-153).
    const cartao = await api('/formas-pagamento', { code: 'credito', label: 'Cartão', taxaPct: 1.9 });
    assert.ok(cartao.ok || cartao.error?.code === 'PAYMENT_METHOD_ALREADY_EXISTS', JSON.stringify(cartao));
    const noCartao = { id: randomUUID(), empresa_id: empresa.id, nome: 'Carteira Cartão E2E', ativo: true, wallet_balance_cents: '0', debt_balance_cents: '0', credit_limit_cents: '0' };
    await plantar('clientes', [noCartao]);
    assert.ok((await api(`/contas/cliente/${noCartao.id}/creditos`, { valorCentavos: 50000, formaCode: 'credito', motivo: 'Crédito no cartão', idempotencyKey: randomUUID() })).ok);
    const caixaCartao = await lerCaixa(admin);
    assert.match(texto(await admin.textContent('[data-receb-forma="credito"]')), /taxa R\$ 9,50.*R\$ 500,00/);
    assert.match(texto(await admin.textContent('#caixaRecebTaxa')), /R\$ 9,50, pela taxa atual do cadastro/);
    assert.deepEqual([caixaCartao.recebTotal - caixa1.recebTotal, caixaCartao.bruto, caixaCartao.esperado], [50000, caixa1.bruto, caixa1.esperado]);

    // ---- 2) Quitação com compensação cruzada (fiado 30, recebe 45 em dinheiro) ----
    await abrirContaDoCliente(recep, comFiado.id);
    assert.match(await saldos(recep), /Fiado da empresa R\$ 30,00/);
    await recep.click('#fichaClienteCorpo [data-conta-acao="quitacao"]');
    await recep.fill('#fcontaValor', '45,00');
    await recep.waitForFunction(() => /Abate R\$\s?30,00 do fiado e adiciona R\$\s?15,00 em crédito livre nesta unidade/.test(document.getElementById('fcontaPrevia').textContent));
    await recep.selectOption('#fcontaForma', 'dinheiro');
    await recep.fill('#fcontaMotivo', 'Quitou o fiado da semana passada');
    await recep.click('#fcontaEnviar');
    await recep.waitForFunction(() => !document.getElementById('fcontaForm') && /Fiado da empresa\s*R\$\s?0,00/.test(document.querySelector('#fichaClienteCorpo .fconta-saldos').textContent));
    assert.match(await saldos(recep), /Disponível R\$ 15,00/, 'excedente vira crédito livre');
    const ext2 = await extrato(recep);
    assert.match(ext2, /Quitação de fiado/);
    assert.match(ext2, /Crédito avulso/);
    assert.match(ext2, /Quitou o fiado da semana passada/);
    assert.equal(await recep.locator('#fichaClienteCorpo [data-conta-acao="quitacao"]').count(), 0, 'sem fiado, sem botão de quitar');
    await fecharFicha(recep);

    const caixa2 = await lerCaixa(admin);
    console.log('CAIXA 2:', JSON.stringify(caixa2));
    assert.equal(caixa2.recebTotal - caixaCartao.recebTotal, 4500, 'Caixa: +R$ 45,00');
    assert.match(caixa2.porForma.dinheiro || '', /45,00/, 'Caixa: Dinheiro R$ 45,00 na seção');
    assert.equal(caixa2.esperado - caixa1.esperado, 4500, 'gaveta: +R$ 45,00 em dinheiro');
    assert.match(caixa2.recebLinha, /R\$\s?30,00 \/ R\$\s?565,00/, 'quitação 30 / crédito avulso 50 + 500 + 15');
    assert.equal(caixa2.bruto, base.bruto, 'vendas (bruto) iguais');
    assert.deepEqual(caixa2.vendasPorForma, base.vendasPorForma);
    assert.equal((await db('comando_itens')).length, itensAntes, 'nenhum item (nem comissão) criado');
    assert.equal((await db('comandos')).length, comandasAntes, 'nenhuma comanda criada');

    // ---- 3) Ajuste compensatório (gestão): +R$ 20,00 livre, sem efeito no Caixa ----
    await abrirContaDoCliente(admin, semFiado.id);
    await admin.click('#fichaClienteCorpo [data-conta-acao="ajuste"]');
    assert.match(texto(await admin.textContent('#fcontaForm .fconta-aviso')), /não movimenta o caixa do dia/);
    await admin.fill('#fcontaValor', '20,00');
    await admin.fill('#fcontaMotivo', 'Cortesia combinada com a gerência');
    await admin.click('#fcontaEnviar');
    await admin.waitForFunction(() => !document.getElementById('fcontaForm') && /Disponível\s*R\$\s?70,00/.test(document.querySelector('#fichaClienteCorpo .fconta-saldos').textContent));
    const ext3 = await extrato(admin);
    assert.match(ext3, /Ajuste/);
    assert.match(ext3, /Cortesia combinada com a gerência/);
    await fecharFicha(admin);

    const caixa3 = await lerCaixa(admin);
    console.log('CAIXA 3:', JSON.stringify(caixa3));
    assert.deepEqual({ ...caixa3 }, { ...caixa2 }, 'ajuste não muda nada no Caixa');

    // ---- 3b) Limite de fiado (D-151): a gestão define na ficha ----
    await fecharFolhas(admin);
    await abrirContaDoCliente(admin, semFiado.id);
    assert.equal(texto(await admin.textContent('#fcontaLimiteAtual')), 'Sem fiado');
    await admin.click('#fichaClienteCorpo [data-conta-acao="limite"]');
    await admin.fill('#fcontaValor', '100,00');
    if (process.env.E2E_FOTO) await admin.screenshot({ path: process.env.E2E_FOTO });
    await admin.click('#fcontaEnviar');
    await admin.waitForFunction(() => /100,00/.test(document.getElementById('fcontaLimiteAtual')?.textContent || ''));
    assert.match(await saldos(admin), /Limite restante da empresa R\$ 100,00/);
    const limiteNoBanco = async () => (await db('clientes')).find(c => c.id === semFiado.id).credit_limit_cents;
    assert.equal(String(await limiteNoBanco()), '10000');
    // Outra pessoa muda com a ficha aberta: a tela avisa e mostra o valor atual, sem passar por cima.
    const outro = await api(`/contas/cliente/${semFiado.id}/limite-fiado`, { limiteCentavos: 5000, versaoLimite: 1 });
    assert.ok(outro.ok, JSON.stringify(outro));
    await admin.click('#fichaClienteCorpo [data-conta-acao="limite"]');
    await admin.fill('#fcontaValor', '300,00');
    await admin.click('#fcontaEnviar');
    await admin.waitForFunction(() => /50,00/.test(document.getElementById('fcontaLimiteAtual')?.textContent || ''));
    assert.equal(String(await limiteNoBanco()), '5000');
    admin.erros = admin.erros.filter(e => !/409/.test(e)); // o conflito é o caso testado
    await fecharFicha(admin);

    // ---- 4) RBAC e motivo obrigatório ----
    const prof = await entrar(browser, 'profissional@dev.local');
    await abrirContaDoCliente(prof, semFiado.id);
    assert.equal(await prof.locator('#fichaClienteCorpo [data-ficha-cl="conta-acao"]').count(), 0, 'profissional: nenhuma ação de carteira');
    assert.deepEqual(prof.erros, [], 'profissional sem erro');

    await abrirContaDoCliente(recep, semFiado.id);
    const enviosSemMotivo = [];
    recep.on('request', rq => { if (/\/api\/contas\/cliente\/[^/]+\/creditos$/.test(new URL(rq.url()).pathname)) enviosSemMotivo.push(rq.method()); });
    await recep.click('#fichaClienteCorpo [data-conta-acao="credito"]');
    await recep.fill('#fcontaValor', '10,00');
    await recep.click('#fcontaEnviar');
    await recep.waitForSelector('#fcontaErro:not(.hidden)');
    assert.match(await recep.textContent('#fcontaErro'), /motivo/i);
    assert.equal(enviosSemMotivo.length, 0, 'sem motivo, nada é enviado');
    assert.equal(await recep.locator('#fichaClienteCorpo [data-conta-acao="ajuste"], #fcontaLimiteAtual').count(), 0, 'recepção não vê ajuste nem limite');
    assert.equal((await db('caixa_recebimentos_carteira')).length, recebimentosAntes + 3, 'só os três recebimentos esperados');

    for (const [nome, p] of [['admin', admin], ['recepção', recep], ['profissional', prof]]) {
      assert.deepEqual(await p.evaluate(() => window.__csp), [], `${nome}: sem violação de CSP`);
      assert.deepEqual(p.erros, [], `${nome}: sem erro de página, console ou HTTP`);
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${nome}: sem rolagem lateral`);
    }
    console.log('OK caixa-carteira-d131: crédito avulso, quitação com compensação e ajuste refletidos (ou não) no Caixa; RBAC e motivo');
  } finally {
    await browser.close();
  }
})().catch(e => { console.error('E2E FALHOU', e); process.exitCode = 1; });
