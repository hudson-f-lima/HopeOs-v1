// Contrato da PWA com o sandbox PIX. Catálogo, horários e login OTP usam a API em memória.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const API = 'http://127.0.0.1:3399/api';
const WEB = 'http://127.0.0.1:5599';
const SLUG = 'salao-dev';
const PERFIL = '03a93113-68a4-43a8-b269-74879f651df4';
const LINK = 'a'.repeat(43);
const PIX = 'PIX-COPIA-E-COLA-FIXTURE-LOCAL';
const resposta = (rota, data, status = 200) => rota.fulfill({ status, json: { ok: true, data } });

async function escolherHorario(pagina) {
  const amanha = new Date(Date.now() + 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  await pagina.locator('#listaServicos .opcao', { hasText: 'Barba' }).click();
  await pagina.locator('#listaProfissionais .opcao', { hasText: 'Ana' }).click();
  await pagina.locator(`#listaDias [data-dia="${amanha}"]`).click();
  await pagina.locator('#listaHorarios .horario').first().click();
}

async function main() {
  const browser = await chromium.launch();
  try {
    const contexto = await browser.newContext({
      viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
      permissions: ['clipboard-read', 'clipboard-write']
    });
    const pagina = await contexto.newPage();
    pagina.setDefaultTimeout(10000);
    const erros = [];
    pagina.on('pageerror', erro => erros.push(erro.message));

    let pedido, perfilAuth, consultaAuth, expira;
    let situacao = 'pending';
    await pagina.route('**/api/cliente/perfis-familiares?*', rota => {
      perfilAuth = rota.request().headers().authorization;
      return resposta(rota, { perfis: [
        { reserva_id: PERFIL, rotulo: 'Perfil 1', primeiro_nome: 'Ana', shared_phone_family: true }
      ] });
    });
    await pagina.route('**/api/public/agendar/' + SLUG, rota => {
      if (rota.request().method() !== 'POST') return rota.continue();
      pedido = rota.request().postDataJSON();
      expira = new Date(Date.now() + 90_000).toISOString();
      return resposta(rota, { status: 'pending_deposit', amount_cents: 1250, expires_at: expira, pix_copy_paste: PIX, link: LINK }, 202);
    });
    await pagina.route('**/api/public/meu-agendamento/sinal', rota => {
      consultaAuth = rota.request().headers().authorization;
      return resposta(rota, {
        status: situacao === 'paid' ? 'confirmado' : 'agendado', deposit_status: situacao, expires_at: expira
      });
    });
    await pagina.goto(WEB + '/agendar.html?s=' + SLUG + '&apiBase=' + API);
    await pagina.click('#btnBentoConta');
    await pagina.fill('#contaEmailInput', 'familia@dev.local');
    await pagina.click('#btnEnviarLink');
    await pagina.fill('#contaOtpInput', '123456');
    await pagina.click('#btnConfirmarOtp');
    await pagina.locator('#dlgConta').waitFor({ state: 'hidden' });

    await escolherHorario(pagina);
    await pagina.fill('#whatsapp', '11987654321');
    const familiar = pagina.locator('#familiaChips button').first();
    await familiar.click();
    assert.equal(await familiar.getAttribute('aria-pressed'), 'true');
    await pagina.click('#novoFamiliar');
    assert.equal(await pagina.locator('#nome').isEnabled(), true);
    await familiar.click();
    assert.equal(await pagina.locator('#nome').isVisible(), false);
    await pagina.check('#consentimento');
    await pagina.click('#btnAgendar');
    await pagina.locator('#sinalPix').waitFor();
    assert.match(perfilAuth, /^Bearer /);
    assert.equal(pedido.perfil_reserva_id, PERFIL);
    assert.equal(pedido.nome, undefined);
    assert.equal(pedido.whatsapp, undefined);
    assert.equal(pedido.empresa_id, undefined);
    assert.equal(pedido.unidade_id, undefined);
    assert.match(await pagina.locator('#sinalValor').innerText(), /12,50/);
    const prazo = (await pagina.locator('#sinalPrazo').innerText()).trim();
    assert.match(prazo, /\d/);
    await pagina.click('#copiarPix');
    assert.equal(await pagina.evaluate(() => navigator.clipboard.readText()), PIX);
    await pagina.waitForFunction(inicial => document.getElementById('sinalPrazo').textContent.trim() !== inicial, prazo);
    situacao = 'paid';
    await pagina.waitForFunction(() => /confirmado|recebido|pago/i.test(document.getElementById('sinalStatus').textContent), null, { timeout: 20000 });
    assert.equal(consultaAuth, 'Bearer ' + LINK);
    assert.deepEqual(erros, []);
    console.log('OK perfil familiar autenticado, payload, PIX pendente, TTL regressivo, cópia e pagamento confirmado');
  } finally {
    await browser.close();
  }
}
main().catch(erro => { console.error(erro); process.exitCode = 1; });
