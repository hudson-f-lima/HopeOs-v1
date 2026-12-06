// Contrato de cobrança B2B simulado na fronteira HTTP. Login, agenda e CSV usam a API local.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { chromium } = require('playwright');
const { autorizacaoAdmin } = require('./sessao-fixture');
const { abrirFolha, irParaGestao, isolarFontesExternas } = require('./navegacao');

const API = 'http://127.0.0.1:3399';
const APP = 'http://127.0.0.1:5599/index.html?apiBase=' + API + '/api';
const db = async tabela => (await fetch(API + '/__db/' + tabela)).json();
async function plantar(tabela, dados) {
  const r = await fetch(API + '/__db/' + tabela, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(dados) });
  assert.equal(r.status, 200);
}
async function preparar() {
  const [empresa] = await db('empresas');
  const [profissional] = await db('profissionais');
  const servico = (await db('servicos')).find(s => s.nome === 'Barba');
  const cliente = { id: randomUUID(), empresa_id: empresa.id, nome: 'Cliente do sinal', ativo: true, no_show_trust_level: 3 };
  const reserva = { id: randomUUID(), empresa_id: empresa.id, cliente_id: cliente.id, profissional_id: profissional.id,
    servico_id: servico.id, data: new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }),
    horario: '11:00:00', duracao_min: 30, status: 'agendado', deposit_status: 'pending', valor_centavos: 4000 };
  await plantar('clientes', [cliente]);
  await plantar('agendamentos', [reserva]);
  const venda = await fetch(API + '/api/checkout/close', {
    method: 'POST', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' },
    body: JSON.stringify({ idempotencyKey: 'e2e-saas-fiscal', data: reserva.data,
      itens: [{ tipo: 'servico', servicoId: servico.id, profissionalId: profissional.id }],
      payments: [{ formaCode: 'pix', valorCentavos: 4000 }] })
  });
  assert.equal((await venda.json()).ok, true, 'preparo fiscal');
  return reserva;
}

async function main() {
  const reserva = await preparar();
  const browser = await chromium.launch();
  try {
    const pagina = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    pagina.setDefaultTimeout(10000);
    const erros = [];
    pagina.on('pageerror', erro => erros.push(erro.message));
    await isolarFontesExternas(pagina);
    const dunning = { status: 'restricted' };
    const carteira = { sms_credits_cents: '1250', whatsapp_credits_cents: '10500', reserved_credits_cents: '500' };
    const ok = (rota, data, status = 200) => rota.fulfill({ status, json: { ok: true, data } });
    await pagina.route('**/api/saas/dunning', rota => ok(rota, dunning));
    await pagina.route('**/api/saas/overview', rota => ok(rota, {
      plan: { code: 'teste', name: 'Plano do salão' }, dunning, active_units: 2, included_units: 1,
      monthly_estimate_cents: '13000', entitlements: { caixa: true }, wallet: carteira, health: {}
    }));
    let recarga;
    await pagina.route('**/api/saas/wallet/recharge-intent', rota => {
      recarga = rota.request().postDataJSON();
      return ok(rota, { id: 'recarga-sandbox', amount_cents: recarga.amount_cents, status: 'created' }, 201);
    });
    await pagina.goto(APP);
    await pagina.fill('#loginEmail', 'admin@dev.local');
    await pagina.fill('#loginSenha', 'dev12345');
    await pagina.click('#btnLogin');
    await pagina.locator('#appRoot:not(.hidden)').waitFor();
    await pagina.locator('#saasDunningBanner').waitFor();
    assert.match(await pagina.locator('#saasDunningTexto').innerText(), /restrita/i);
    await irParaGestao(pagina);
    await pagina.click('#subtabBtnSaasConta');
    const conta = pagina.locator('#saasContaConteudo');
    await conta.getByText('Plano do salão', { exact: true }).waitFor();
    assert.match(await conta.innerText(), /130,00/);
    assert.match(await conta.innerText(), /12,50/);
    await pagina.locator('#saasValor').pressSequentially('4500');
    await pagina.locator('#formSaasRecarga button[type=submit]').click();
    assert.match(await pagina.locator('#conflict-dialog[open]').innerText(), /R\$\s*45,00\b/);
    await pagina.click('#confirm-action-ok');
    await pagina.getByText(/Aguarde a confirmação do pagamento/).waitFor();
    assert.equal(recarga.channel, 'sms');
    assert.equal(recarga.method, 'pix');
    assert.equal(recarga.amount_cents, '4500');
    assert.ok(recarga.requestKey);
    assert.equal(recarga.empresa_id, undefined);
    assert.equal(recarga.unidade_id, undefined);
    assert.match(await conta.innerText(), /12,50/);
    await pagina.keyboard.press('Escape');
    await abrirFolha(pagina, 'dinheiro');
    const [download] = await Promise.all([pagina.waitForEvent('download'), pagina.click('#btnExportarContador')]);
    assert.match(download.suggestedFilename(), /^servicos-prestados-.*\.csv$/);
    const csv = await readFile(await download.path(), 'utf8');
    assert.match(csv, /Cota-parte salão/);
    assert.match(csv, /;40,00;/);
    await pagina.keyboard.press('Escape');
    await pagina.click('#navAgenda');
    const cartao = pagina.locator('.ag-card[data-ag-id="' + reserva.id + '"]');
    await cartao.waitFor();
    assert.deepEqual(await cartao.locator('.saas-badge').allTextContents(), ['N3', 'Sinal pendente']);
    await cartao.click();
    const detalhe = pagina.locator('#actionSheet');
    assert.match(await detalhe.innerText(), /N3/);
    assert.match(await detalhe.innerText(), /sinal pendente/i);
    assert.deepEqual(erros, []);
    console.log('OK conta SaaS, intenção de recarga, saldo, exportação fiscal sob restrição e sinal N3 na agenda');
  } finally {
    await browser.close();
  }
}
main().catch(erro => { console.error(erro); process.exitCode = 1; });
