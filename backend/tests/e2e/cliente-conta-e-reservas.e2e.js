// E2E completo da Missão Kortex Client App (D-118, Migration 034):
// visitante → múltiplos serviços (Corte + Barba) → 2ª reserva independente futura →
// recuperação múltipla no mesmo aparelho → autenticação progressiva sem senha (Magic Link/OTP) →
// vínculo integral → gerenciamento (confirmar, remarcar, cancelar + rebooking) →
// novo dispositivo (contexto limpo sem storage/link) → recuperação integral de próximos e histórico.
// Sob CSP estrita do render.yaml + <meta>, zero erros de console, zero overflow horizontal em 390px.
const { autorizacaoAdmin } = require('./sessao-fixture');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const WEB = 'http://127.0.0.1:5599';
const API = 'http://127.0.0.1:3399';
const SLUG = 'salao-dev';
const URL_AGENDAR = `${WEB}/agendar.html?s=${SLUG}&apiBase=${API}/api`;
const URL_HORARIOS = `${WEB}/meu-horario.html?s=${SLUG}&apiBase=${API}/api`;
const EMAIL = 'cliente.e2e@dev.local';

async function prepararPagina(ctx) {
  await ctx.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI || '(inline)'}`));
  });
  const page = await ctx.newPage();
  const erros = [];
  const cspConsole = [];
  page.on('pageerror', e => erros.push(`pageerror: ${e.message}`));
  page.on('console', m => {
    if (/Content Security Policy/i.test(m.text())) cspConsole.push(m.text());
    else if (m.type() === 'error') erros.push(`console: ${m.text()}`);
  });
  return { page, erros, cspConsole };
}

(async () => {
  // Garante 2 serviços ativos (Corte + Barba) e limite amplo de reservas futuras no seed
  const h = { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' };
  const servs = (await (await fetch(`${API}/api/servicos`, { headers: h })).json()).data;
  const profs = (await (await fetch(`${API}/api/profissionais`, { headers: h })).json()).data;
  assert.ok(servs.length >= 1 && profs.length >= 1, 'seed base presente');
  let barba = servs.find(s => /barba/i.test(s.nome));
  if (!barba) {
    barba = (await (await fetch(`${API}/api/servicos`, {
      method: 'POST', headers: h,
      body: JSON.stringify({ nome: 'Barba', categoria: 'Barba', valorCentavos: 3500, duracaoMin: 30, slotMin: 30, comissaoPct: 40 })
    })).json()).data;
    await fetch(`${API}/api/profissionais/${profs[0].id}/servicos`, {
      method: 'PUT', headers: h,
      body: JSON.stringify({ servicoIds: [...servs.map(s => s.id), barba.id] })
    });
  }
  const rCor = await fetch(`${API}/api/profissionais/${profs[0].id}`, {
    method: 'PATCH', headers: h,
    body: JSON.stringify({ corAgenda: '#7c3aed' })
  });
  assert.equal(rCor.status, 200, 'PATCH profissional corAgenda');
  const rOn = await fetch(`${API}/api/empresa/agendamento-online`, {
    method: 'PATCH', headers: h,
    body: JSON.stringify({ ativo: true, slug: SLUG, maxFuturos: 6, mostrarPreco: true, antecedenciaMin: 30, cancelamentoPrazoMin: 60 })
  });
  assert.equal(rOn.status, 200, 'PATCH empresa agendamento-online');

  const browser = await chromium.launch();
  try {
    // =========================================================================
    // DISPOSITIVO 1 — Visitante (Guest-first) → 2 reservas independentes → Login
    // =========================================================================
    const ctx1 = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    ctx1.setDefaultTimeout(15000);
    const { page: p1, erros: erros1, cspConsole: cspConsole1 } = await prepararPagina(ctx1);

    await p1.goto(URL_AGENDAR);
    await p1.waitForSelector('#fluxo:not([hidden])');
    await p1.waitForSelector('#bentoInicio:not([hidden])');

    // 1) Visitante agenda MÚLTIPLOS SERVIÇOS (2 serviços) no 1º dia disponível
    const botoesServ = p1.locator('#listaServicos button');
    assert.ok(await botoesServ.count() >= 2, 'ao menos 2 serviços no catálogo');
    await botoesServ.nth(0).click();
    await botoesServ.nth(1).click();
    await p1.waitForSelector('#resumoCarrinho:not([hidden])');
    await p1.locator('#listaProfissionais button').first().click();
    await p1.waitForSelector('#secDia:not([hidden])');
    await p1.locator('#listaDias button').nth(1).click();
    await p1.waitForSelector('#listaHorarios button');
    await p1.locator('#listaHorarios button').first().click();
    await p1.waitForSelector('#secDados:not([hidden])');
    await p1.fill('#nome', 'Carla Cliente');
    await p1.fill('#whatsapp', '11 98765-4321');
    await p1.check('#consentimento');
    await p1.click('#btnAgendar');
    await p1.waitForSelector('#secConfirmacao:not([hidden])');
    assert.equal(await p1.locator('#confirmacaoEtapas li').count(), 2, 'reserva 1 com 2 etapas');

    // 2) Visitante agenda 2ª RESERVA INDEPENDENTE FUTURA (outro dia, 1 serviço)
    await p1.click('#btnNovo');
    await p1.waitForSelector('#fluxo:not([hidden])');
    await p1.locator('#listaServicos button').nth(0).click();
    await p1.locator('#listaProfissionais button').first().click();
    await p1.locator('#listaDias button').nth(2).click();
    await p1.waitForSelector('#listaHorarios button');
    await p1.locator('#listaHorarios button').first().click();
    await p1.waitForSelector('#secDados:not([hidden])');
    await p1.fill('#nome', 'Carla Cliente');
    await p1.fill('#whatsapp', '11 98765-4321');
    await p1.check('#consentimento');
    await p1.click('#btnAgendar');
    await p1.waitForSelector('#secConfirmacao:not([hidden])');

    // 3) P0 no mesmo aparelho: tocar em Horários mostra AMBAS as reservas ainda como visitante!
    const csp1Agendar = await p1.evaluate(() => window.__csp);
    await p1.click('#navMeuHorario');
    await p1.waitForSelector('#secListaReservas:not([hidden])');
    const cardsVisitante = await p1.locator('#listaReservas .reserva-card').count();
    assert.equal(cardsVisitante, 2, `visitante deve recuperar ambas as reservas no aparelho, viu ${cardsVisitante}`);
    assert.equal(await p1.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'sem overflow em 390px');

    // 4) Autenticação progressiva sem senha (e-mail + código OTP 123456)
    await p1.click('#btnEntrarBanner');
    await p1.waitForSelector('#dlgConta[open]');
    await p1.fill('#contaEmailInput', EMAIL);
    await p1.click('#btnEnviarLink');
    await p1.waitForSelector('#contaSecOtp:not([hidden])');
    await p1.fill('#contaOtpInput', '123456');
    await p1.click('#btnConfirmarOtp');
    await p1.waitForSelector('#dlgConta', { state: 'hidden' });

    // Após autenticar, ambas as reservas continuam listadas e vinculadas à conta (banner de login some)
    await p1.waitForSelector('#bannerEntrarLista[hidden]', { state: 'attached' });
    assert.equal(await p1.locator('#listaReservas .reserva-card').count(), 2, '2 reservas vinculadas após login');

    // 5) Gerenciamento autenticado: confirmar 1ª visita (multi-serviço)
    // Carteira com 2 lotes de cashback fora de ordem na resposta: a tela ordena pelo vencimento, avisa em
    // texto o que vence em até 7 dias e ignora lote expirado ou zerado (Onda 07A PR 3).
    const em = d => new Date(Date.now() + d * 864e5 - 60_000).toISOString();
    await p1.route('**/api/cliente/reservas/*/carteira', rota => rota.fulfill({ json: { ok: true, data: {
      cashback_expiring: '1500', free_credit_non_expiring: '250', lotes: [
        { valor_centavos: '1000', expira_em: em(30) }, { valor_centavos: '500', expira_em: em(3) },
        { valor_centavos: '0', expira_em: em(5) }, { valor_centavos: '700', expira_em: em(-1) }
      ] } } }));
    await p1.locator('#listaReservas .reserva-card').nth(0).click();
    await p1.waitForSelector('#secHorario:not([hidden])');
    await p1.waitForSelector('#lotesCashbackBox:not([hidden])');
    const lotes = await p1.evaluate(() => [...document.querySelectorAll('#lotesCashback li')].map(li => ({
      texto: li.textContent.replace(/\s+/g, ' ').trim(), perto: li.classList.contains('lote-perto'),
      altura: li.getBoundingClientRect().height, tabular: getComputedStyle(li).fontVariantNumeric })));
    console.log('LOTES:', JSON.stringify(lotes));
    assert.equal(lotes.length, 2, 'só os 2 lotes ativos com saldo');
    assert.match(lotes[0].texto, /^Vence em \d{2}\/\d{2}\/\d{4} · faltam 3 dias\s?R\$\s?5,00$/);
    assert.equal(lotes[0].perto, true);
    assert.match(lotes[1].texto, /^Vence em \d{2}\/\d{2}\/\d{4}\s?R\$\s?10,00$/);
    assert.equal(lotes[1].perto, false);
    assert.ok(lotes.every(l => l.altura >= 44 && /tabular-nums/.test(l.tabular)), 'linhas >= 44px e tabular-nums');
    assert.match(await p1.locator('#minhaCarteira').innerText(), /balcão desta unidade/);
    await p1.unroute('**/api/cliente/reservas/*/carteira');
    assert.equal(await p1.locator('#etapasLista li').count(), 2, 'detalhe exibe as 2 etapas');
    await p1.click('#btnConfirmar');
    await p1.waitForFunction(() => document.getElementById('status').textContent.trim() === 'Confirmado');

    // Volta para a lista e remarca + cancela a 2ª reserva
    await p1.click('#btnVoltarLista');
    await p1.waitForSelector('#secListaReservas:not([hidden])');
    await p1.locator('#listaReservas .reserva-card').nth(1).click();
    await p1.waitForSelector('#secHorario:not([hidden])');

    await p1.click('#btnRemarcar');
    await p1.waitForSelector('#secRemarcar:not([hidden])');
    await p1.waitForSelector('#listaHorarios button');
    const novoH = (await p1.locator('#listaHorarios button').first().textContent()).trim();
    await p1.locator('#listaHorarios button').first().click();
    await p1.click('#btnConfirmarRemarcacao');
    await p1.waitForFunction(hh => !document.getElementById('secHorario').hidden && document.getElementById('quando').textContent.includes(hh), novoH);

    // Cancela a 2ª reserva e confere botão "Agendar novamente" (rebooking) + 0 botões em .acoes
    p1.once('dialog', d => d.accept());
    await p1.click('#btnCancelar');
    await p1.waitForFunction(() => document.getElementById('status').textContent.trim() === 'Cancelado');
    assert.equal(await p1.locator('#secHorario .acoes button:not([hidden])').count(), 0, 'cancelado não mostra botões de ação em .acoes');
    assert.equal(await p1.isVisible('#linkReagendar'), true, 'cancelado exibe Agendar novamente');
    const hrefRebook = await p1.getAttribute('#linkReagendar', 'href');
    assert.ok(hrefRebook && hrefRebook.includes('rebook='), `rebooking deve levar servicoIds: ${hrefRebook}`);

    const csp1 = [...csp1Agendar, ...(await p1.evaluate(() => window.__csp)), ...cspConsole1];
    assert.deepEqual(csp1, [], 'zero violações CSP no dispositivo 1 (incluindo avatar com cor_agenda)');
    assert.deepEqual(erros1, [], 'zero erros de console no dispositivo 1');
    await ctx1.close();

    // =========================================================================
    // DISPOSITIVO 2 — Contexto completamente limpo (zero storage / zero #t=)
    // =========================================================================
    const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    ctx2.setDefaultTimeout(15000);
    const { page: p2, erros: erros2, cspConsole: cspConsole2 } = await prepararPagina(ctx2);

    // Controle negativo Login CSRF: #access_token= não solicitado NÃO cria sessão
    await p2.goto(`${URL_HORARIOS}#access_token=fake.csrf.token`);
    await p2.waitForSelector('#invalido:not([hidden])');
    const sessaoCsrf = await p2.evaluate(() => localStorage.getItem('hopeos.cliente.auth.sessao.v1'));
    assert.equal(sessaoCsrf, null, 'callback #access_token sem auth_state local deve ser rejeitado');

    await p2.click('#btnRecuperarConta');
    await p2.waitForSelector('#dlgConta[open]');
    await p2.fill('#contaEmailInput', EMAIL);
    await p2.click('#btnEnviarLink');
    await p2.waitForSelector('#contaSecOtp:not([hidden])');
    await p2.fill('#contaOtpInput', '123456');
    await p2.click('#btnConfirmarOtp');
    await p2.waitForSelector('#secListaReservas:not([hidden])');

    // Novo dispositivo recuperou integralmente a visita confirmada em Próximos E a cancelada em Histórico!
    const proxCount = await p2.locator('#listaReservas .reserva-card').count();
    assert.equal(proxCount, 1, `novo dispositivo deve mostrar 1 próximo confirmado, viu ${proxCount}`);
    const txtProx = await p2.locator('#listaReservas').innerText();
    assert.match(txtProx, /Confirmado/i);
    assert.match(txtProx, /2 serviços/i);

    await p2.click('#tabHistorico');
    const histCount = await p2.locator('#listaReservas .reserva-card').count();
    assert.equal(histCount, 1, `histórico deve mostrar exatamente 1 visita cancelada (sem duplicata de remarcado), viu ${histCount}`);
    const txtHist = await p2.locator('#listaReservas').innerText();
    assert.match(txtHist, /Cancelado/i);

    // Perfil salvo acessível na aba Conta
    await p2.click('#navConta');
    await p2.waitForSelector('#contaSecPerfil:not([hidden])');
    assert.equal((await p2.textContent('#contaEmailLogado')).trim(), EMAIL);
    await p2.fill('#contaNomeInput', 'Carla Atualizada');
    await p2.click('#btnSalvarPerfilCliente');
    await p2.waitForSelector('#contaStatus:not([hidden])');
    await p2.click('#btnFecharConta');

    // Navegar para agendar.html JÁ AUTENTICADO testa GET /api/cliente/reservas?slug= e pré-preenchimento
    const csp2Horarios = await p2.evaluate(() => window.__csp);
    await p2.goto(URL_AGENDAR);
    await p2.waitForSelector('#fluxo:not([hidden])');
    await p2.waitForFunction(() => (document.getElementById('tileHorariosTitulo')?.textContent || '').includes('1 próximo'));
    assert.match((await p2.textContent('#bentoEyebrow')) || '', /CARLA ATUALIZADA/i);
    assert.equal(await p2.inputValue('#nome'), 'Carla Atualizada', 'nome do perfil pré-preenchido em agendar.html');

    assert.equal(await p2.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'sem overflow em 390px no dispositivo 2');
    const csp2 = [...csp2Horarios, ...(await p2.evaluate(() => window.__csp)), ...cspConsole2];
    assert.deepEqual(csp2, [], 'zero violações CSP no dispositivo 2');
    assert.deepEqual(erros2, [], 'zero erros de console no dispositivo 2');
    await ctx2.close();

    console.log('OK cliente-conta-e-reservas: visitante → multi-serviço + 2ª reserva → login sem senha → gestão → novo dispositivo + agendar autenticado + anti-CSRF, zero CSP/overflow');
  } finally {
    await browser.close();
  }
})().catch(e => { console.error('E2E FALHOU', e); process.exitCode = 1; });
