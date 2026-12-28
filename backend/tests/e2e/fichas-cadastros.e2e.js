// E2E (Playwright/Chromium, 390x844, CSP de produção):
// Etapa 1B — Ficha Inteligente do Cliente + Ficha Unificada do Colaborador (4 abas).
// Valida:
//   1) Admin vê ficha completa do cliente (próximo horário, faltas, total gasto/ticket) e edita com refresh ao vivo;
//   2) Admin abre ficha unificada do colaborador com 4 abas (Perfil, Serviços, Escala, Acesso) e edita/navega;
//   3) Recepção vê ficha do cliente SEM financeiro (Q5) e ficha do colaborador SEM aba Acesso / edição (Q7);
//   4) Zero violações de CSP, zero erros HTTP/JS inesperados e zero rolagem lateral no celular.
//   6) Aba Conta da Ficha do Colaborador (Onda 07A PR 2, ganhos:ver): só ao abrir a aba, saldo/vales/limite da
//      unidade, só leitura com atalho que abre Ganhos já na pessoa; recepção não vê; o profissional vê a própria.
//   5) Aba Conta (somente leitura, comanda:fechar): GET /contas/cliente só ao abrir a aba; "Créditos desta unidade",
//      3 saldos (R$ 50,00 disponível = 30,00 livre + 20,00 a expirar; fiado da empresa R$ 15,00), lote e extrato; sem ação de resgate.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');

const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const { autorizacaoAdmin } = require('./sessao-fixture');
const hojeCaixa = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const WEB = process.env.E2E_WEB || 'http://127.0.0.1:5599';
const BASE = `${WEB}/index.html?apiBase=${API}/api`;
const HOJE = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

const db = async t => {
  const r = await fetch(`${API}/__db/${t}`);
  assert.equal(r.status, 200);
  return r.json();
};

const plantar = async (t, linhas) => {
  const r = await fetch(`${API}/__db/${t}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(linhas)
  });
  assert.equal(r.status, 200);
};

async function entrar(browser, email, { semConta = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'America/Sao_Paulo' });
  await ctx.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI || '(inline)'}`));
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(12000);
  p.erros = [];
  p.errosEsperados = new Set();
  if (semConta) {
    await p.route(`${API}/api/me`, async route => {
      const response = await route.fetch();
      const json = await response.json();
      for (const empresa of json.data.empresas) {
        empresa.permissoes = { ...empresa.permissoes, 'comanda:fechar': null };
      }
      await route.fulfill({ response, json });
    });
  }
  p.on('pageerror', e => p.erros.push(e.message));
  p.on('response', r => {
    const falha = `${r.status()} ${new URL(r.url()).pathname}`;
    if (r.status() >= 400 && r.url().startsWith(API) && !p.errosEsperados.has(falha)) p.erros.push(falha);
  });
  await p.goto(BASE);
  await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email);
  await p.fill('#loginSenha', 'dev12345');
  await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });
  return p;
}

(async () => {
  const [empresas, clientes, profs] = await Promise.all([db('empresas'), db('clientes'), db('profissionais')]);
  const empresa = empresas[0];
  const cliente = clientes.find(c => c.nome === 'Cliente Teste');
  const ana = profs.find(p => p.nome === 'Ana');
  assert.ok(empresa && cliente && ana, 'fixtures do seed presentes');

  // Planta 1 comanda fechada de R$ 60,00 para testar bloco financeiro (admin vê, recepção não).
  await plantar('comandos', [{
    id: randomUUID(), empresa_id: empresa.id, cliente_id: cliente.id,
    data: HOJE, hora: '09:30:00', status: 'fechado',
    itens_liquidos_centavos: 6000, total_recebido_centavos: 6000
  }]);

  const futuro = dias => { const data = new Date(HOJE + 'T12:00:00Z'); data.setUTCDate(data.getUTCDate() + dias); return data.toISOString().slice(0, 10); };
  const [usuarioProf] = (await db('app_users')).filter(u => u.email === 'profissional@dev.local');
  const datasFicha = Array.from({ length: 7 }, (_, i) => ({ id: randomUUID(), empresa_id: empresa.id,
    profissional_id: ana.id, tipo: 'bloqueio', data_inicio: futuro(10 + i), data_fim: futuro(10 + i),
    inicio: '09:00', fim: '10:00', motivo: 'Ficha individual ' + i }));
  const propria = { ...datasFicha[0], id: randomUUID(), data_inicio: futuro(20), data_fim: futuro(20),
    motivo: 'Autonomia profissional', created_by: usuarioProf.id };
  const fechamento = { id: randomUUID(), empresa_id: empresa.id, profissional_id: null,
    tipo: 'fechamento', data_inicio: futuro(25), data_fim: futuro(25), motivo: 'Fechamento da unidade' };
  await plantar('disponibilidade_excecoes', [...datasFicha, propria, fechamento]);

  // Cliente novo, sem carteira no seed, com crédito livre de R$ 30,00 + cashback de R$ 20,00 (validade em 30
  // dias) na unidade do seed: disponível 50,00, a expirar 20,00, fiado 0,00; 1 lote e 2 lançamentos.
  const [unidade] = await db('unidades');
  const clienteConta = { id: randomUUID(), empresa_id: empresa.id, nome: 'Conta Ficha E2E', ativo: true,
    wallet_balance_cents: '5000', debt_balance_cents: '1500', credit_limit_cents: '10000' };
  await plantar('clientes', [clienteConta]);
  const agora = new Date().toISOString();
  const validade = new Date(Date.now() + 30 * 864e5).toISOString();
  const lanc = (valor, bucket, tipo, expira, seq) => ({
    id: randomUUID(), empresa_id: empresa.id, unidade_id: unidade.id, cliente_id: clienteConta.id, amount_cents: String(valor),
    bucket_type: bucket, tx_type: tipo, expires_at: expira, created_at: agora, lot_sequence: String(seq),
    idempotency_key: `e2e-ficha-conta-${seq}`, reference_ledger_id: null
  });
  await plantar('client_wallet_ledger', [
    lanc(3000, 'free_credit_non_expiring', 'topup', null, 1),
    lanc(2000, 'cashback_expiring', 'off_peak_cashback', validade, 2)
  ]);

  // Conta da Ana (seed: R$ 100,00, sem vale): um vale de R$ 20,00 em 2 parcelas pela rota real e um vale
  // quitado plantado, que não deve aparecer. A tela tem de mostrar exatamente o que a API devolve.
  const login = await (await fetch(`${API}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@dev.local', password: 'dev12345' }) })).json();
  const admH = { 'content-type': 'application/json', authorization: `Bearer ${login.data.access_token || login.data.session.access_token}` };
  const novoVale = await fetch(`${API}/api/contas/colaborador/${ana.id}/vales`, { method: 'POST', headers: admH,
    body: JSON.stringify({ valorCentavos: 2000, parcelas: 2, idempotencyKey: 'e2e-ficha-vale-aberto-' + randomUUID() }) });
  assert.equal(novoVale.status, 201, 'vale de teste criado pela rota real');
  await plantar('professional_advances', [{ id: randomUUID(), empresa_id: empresa.id, unidade_id: unidade.id, professional_id: ana.id,
    total_amount_cents: '1000', remaining_amount_cents: '0', installments_total: 1, installments_paid: 1, status: 'settled',
    idempotency_key: 'e2e-ficha-vale-quitado', created_at: agora }]);
  const resumoAna = (await (await fetch(`${API}/api/contas/colaborador/${ana.id}`, { headers: admH })).json()).data;
  const brl = c => 'R$ ' + (Number(c) / 100).toFixed(2).replace('.', ',');
  const saldosAna = [`Saldo disponível=${brl(resumoAna.account.available_balance_cents)}`, `Vales em aberto=${brl(resumoAna.account.open_vales_balance_cents)}`,
    `Pode adiantar=${brl(resumoAna.remaining_advance_allowance_cents)}`];
  assert.equal(saldosAna[1], 'Vales em aberto=R$ 20,00', 'o vale entrou na conta');

  const browser = await chromium.launch();
  try {
    // ---- 1) Admin: Ficha do Cliente + Ficha Unificada do Colaborador (4 abas) ----
    const admin = await entrar(browser, 'admin@dev.local');
    await admin.click('#navGestao');
    await admin.click('[data-subtab="clientes"]');
    await admin.locator(`#listClientes [data-id="${cliente.id}"] button[data-action="ficha-cliente"]`).click();
    await admin.waitForSelector('#modalFichaCliente:not(.hidden)');
    await admin.waitForSelector('#fichaClienteCorpo .ficha-kpis');

    const textoFichaAdmin = await admin.locator('#fichaClienteCorpo').innerText();
    assert.match(textoFichaAdmin, /Próximo horário/i);
    assert.match(textoFichaAdmin, /2 falta\(s\)/);
    assert.match(textoFichaAdmin, /Total gasto/i);
    assert.match(textoFichaAdmin, /60,00/);
    assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);

    // S0.2: reabertura hidratada não espera outra consulta; cache é só da sessão/unidade.
    await admin.click('#modalFichaCliente .modal-fechar');
    let leiturasFicha = 0;
    const contarFicha = r => { if (new URL(r.url()).pathname === `/api/clientes/${cliente.id}/ficha`) leiturasFicha++; };
    admin.on('request', contarFicha);
    const inicioDialogo = performance.now();
    await admin.locator(`#listClientes [data-id="${cliente.id}"] button[data-action="ficha-cliente"]`).click();
    await admin.waitForSelector('#fichaClienteCorpo .ficha-kpis');
    const dialogoMs = Math.round(performance.now() - inicioDialogo);
    assert.equal(leiturasFicha, 0, 'reabertura em 30s usa resumo da mesma sessão/unidade');
    admin.off('request', contarFicha);
    console.log('[fichas] S02 diálogo cache (fixture local, não produção):', dialogoMs, 'ms');

    // Ficha e edição unificadas: a linha tem uma só entrada e a edição acontece na aba Cadastro
    // da própria ficha (campos 032: apelido, aniversário, opt-in LGPD), sem modal por cima.
    const linhaCliente = admin.locator(`#listClientes [data-id="${cliente.id}"]`);
    assert.equal(await linhaCliente.locator('button').count(), 1, 'linha do cliente tem uma única ação (Abrir)');
    assert.equal(await admin.isVisible('#fichaClienteTabs [data-ficha-cl-tab="cadastro"]'), true);
    await admin.click('#fichaClienteCorpo [data-ficha-cl="editar"]');
    await admin.waitForSelector('#fichaClienteForm');
    assert.equal(await admin.isVisible('#modalCliente'), false, 'editar não abre outro modal');
    assert.equal(await admin.getAttribute('#fichaClienteTabs [data-ficha-cl-tab="cadastro"]', 'aria-selected'), 'true');
    await admin.fill('#fcWhatsapp', '11 98888-7777');
    await admin.fill('#fcApelido', 'Clie');
    await admin.fill('#fcAniversario', '1991-06-20');
    await admin.check('#fcAceitaMensagens');
    await admin.click('#btnFichaClienteSalvar');
    await admin.waitForSelector('#fichaClienteCorpo .ficha-kpis');
    await admin.waitForFunction(() => {
      const txt = document.getElementById('fichaClienteCorpo').textContent || '';
      return /11 98888-7777/.test(txt) && /Clie/.test(txt) && /Aceita avisos/.test(txt);
    });
    assert.equal(await admin.getAttribute('#fichaClienteTabs [data-ficha-cl-tab="resumo"]', 'aria-selected'), 'true');
    // A aba Cadastro reabre com os dados salvos.
    await admin.click('#fichaClienteTabs [data-ficha-cl-tab="cadastro"]');
    assert.equal(await admin.inputValue('#fcApelido'), 'Clie');
    await admin.click('#fichaClienteTabs [data-ficha-cl-tab="resumo"]');
    await admin.waitForSelector('#fichaClienteCorpo .ficha-kpis');
    await admin.click('#modalFichaCliente .modal-fechar');
    await admin.locator(`#listClientes [data-id="${clienteConta.id}"] button[data-action="ficha-cliente"]`).click();
    await admin.waitForSelector('#modalFichaCliente:not(.hidden)');
    await admin.waitForSelector('#fichaClienteCorpo .ficha-kpis');

    // Aba Conta: lazy (nada de /contas/cliente antes do toque), somente leitura, escopo da unidade explícito.
    const contas = [];
    admin.on('request', r => { if (new URL(r.url()).pathname.startsWith('/api/contas/cliente/')) contas.push(r.method()); });
    await admin.waitForTimeout(300);
    assert.equal(contas.length, 0, 'abrir a ficha não consulta a conta');
    assert.equal(await admin.isVisible('#fichaClienteTabs [data-ficha-cl-tab="conta"]'), true);
    await admin.click('#fichaClienteTabs [data-ficha-cl-tab="conta"]');
    await admin.waitForSelector('#fichaClienteCorpo .fconta-saldos');
    assert.deepEqual(contas, ['GET'], 'uma consulta GET ao abrir a aba');
    const conta = await admin.evaluate(() => ({
      badge: document.querySelector('#fichaClienteCorpo .fconta-badge')?.textContent.trim(),
      saldos: [...document.querySelectorAll('#fichaClienteCorpo .fconta-saldo')].map(c => c.querySelector('.fconta-rotulo').textContent + '=' + c.querySelector('.fconta-valor').textContent.replace(/\s/g, ' ')),
      lotes: document.querySelectorAll('#fichaClienteCorpo .fconta-lista')[0]?.children.length || 0,
      extrato: document.querySelectorAll('#fichaClienteCorpo .fconta-lista')[1]?.children.length || 0,
      acoes: document.querySelectorAll('#fichaClienteCorpo input, #fichaClienteCorpo button:not([data-ficha-cl="conta-retry"]):not([data-ficha-cl="conta-acao"])').length,
      botoesCarteira: [...document.querySelectorAll('#fichaClienteCorpo [data-ficha-cl="conta-acao"]')].map(b => b.dataset.contaAcao),
      tabular: getComputedStyle(document.querySelector('#fichaClienteCorpo .fconta-valor')).fontVariantNumeric,
      alturaLinha: Math.min(...[...document.querySelectorAll('#fichaClienteCorpo .fconta-lista li')].map(li => li.getBoundingClientRect().height))
    }));
    console.log('CONTA:', JSON.stringify(conta));
    assert.equal(conta.badge, 'Créditos desta unidade');
    assert.deepEqual(conta.saldos, ['Disponível=R$ 50,00', 'A expirar=R$ 20,00', 'Fiado da empresa=R$ 15,00']);
    assert.equal(conta.lotes, 1, 'um lote com validade');
    assert.equal(conta.extrato, 2, 'dois lançamentos no extrato');
    assert.equal(conta.acoes, 0, 'fora as ações da carteira, sem campo nem botão');
    assert.deepEqual(conta.botoesCarteira, ['limite', 'credito', 'quitacao', 'ajuste'], 'admin: limite de fiado (D-151), crédito avulso, quitar fiado (há fiado) e ajuste');
    assert.match(conta.tabular, /tabular-nums/);
    assert.ok(conta.alturaLinha >= 44, `linhas do extrato >= 44px (${conta.alturaLinha})`);
    await admin.click('#fichaClienteTabs [data-ficha-cl-tab="resumo"]');
    await admin.waitForSelector('#fichaClienteCorpo .ficha-kpis');
    await admin.click('#fichaClienteTabs [data-ficha-cl-tab="conta"]');
    await admin.waitForSelector('#fichaClienteCorpo .fconta-saldos');
    assert.equal(contas.length, 1, 'voltar à aba não consulta de novo');
    const escopoConta = await admin.locator('#fichaClienteCorpo').innerText();
    assert.match(escopoConta, /Lotes a expirar nesta unidade/);
    assert.match(escopoConta, /Extrato desta unidade/);
    assert.match(escopoConta, /Limite restante da empresa R\$ 85,00/);
    assert.match(escopoConta, /Fiado e limite são compartilhados entre as unidades da empresa/);

    // D-131: quitar fiado com compensação cruzada (R$ 20,00 pagos, fiado R$ 15,00 → R$ 5,00 de crédito livre),
    // prévia antes de confirmar, saldo e extrato atualizados na hora, caixa do dia com o recebimento.
    await admin.click('#fichaClienteCorpo [data-conta-acao="quitacao"]');
    await admin.waitForSelector('#fcontaForm');
    await admin.fill('#fcontaValor', '20,00');
    await admin.waitForFunction(() => /Abate R\$\s?15,00 do fiado e adiciona R\$\s?5,00 em crédito livre nesta unidade/.test(document.getElementById('fcontaPrevia').textContent));
    await admin.selectOption('#fcontaForma', 'pix');
    await admin.fill('#fcontaMotivo', 'Pagou o fiado no balcão');
    await admin.click('#fcontaEnviar');
    await admin.waitForFunction(() => !document.getElementById('fcontaForm') && /Fiado da empresa\s*R\$\s?0,00/.test(document.querySelector('#fichaClienteCorpo .fconta-saldos').textContent));
    const posQuitacao = (await admin.locator('#fichaClienteCorpo').innerText()).replace(/\s+/g, ' ');
    assert.match(posQuitacao, /Disponível R\$ 55,00/);
    assert.match(posQuitacao, /Quitação de fiado/);
    assert.match(posQuitacao, /Pagou o fiado no balcão/, 'motivo no extrato');
    assert.equal(await admin.locator('#fichaClienteCorpo [data-conta-acao="quitacao"]').count(), 0, 'sem fiado, sem botão de quitar');
    const caixa = await (await fetch(`${API}/api/caixa/fechamento?data=${hojeCaixa}`, { headers: { authorization: await autorizacaoAdmin(API) } })).json();
    assert.equal(caixa.data.recebimentosCarteira.porForma.find(f => f.formaCode === 'pix')?.valorCentavos, 2000, 'recebimento no caixa do dia, por forma');
    assert.equal(caixa.data.recebimentosCarteira.quitacaoFiadoCentavos, 1500);

    // Motivo curto: erro em texto, formulário e valor preservados.
    await admin.click('#fichaClienteCorpo [data-conta-acao="credito"]');
    await admin.fill('#fcontaValor', '1,00');
    await admin.fill('#fcontaMotivo', 'ab');
    await admin.click('#fcontaEnviar');
    await admin.waitForSelector('#fcontaErro:not(.hidden)');
    assert.match(await admin.textContent('#fcontaErro'), /motivo/i);
    assert.match(await admin.inputValue('#fcontaValor'), /^(R\$\s?)?1,00$/, 'valor preservado');
    await admin.click('#fichaClienteCorpo [data-ficha-cl="conta-cancelar"]');

    // Ajuste compensatório (débito de R$ 5,00 no crédito livre): aviso de que não mexe no caixa.
    await admin.click('#fichaClienteCorpo [data-conta-acao="ajuste"]');
    assert.match(await admin.textContent('#fcontaForm .fconta-aviso'), /não movimenta o caixa do dia/);
    await admin.check('#fcontaForm input[name="fcontaDirecao"][value="-"]');
    await admin.fill('#fcontaValor', '5,00');
    await admin.fill('#fcontaMotivo', 'Crédito lançado em dobro');
    await admin.click('#fcontaEnviar');
    await admin.waitForFunction(() => !document.getElementById('fcontaForm') && /Disponível\s*R\$\s?50,00/.test(document.querySelector('#fichaClienteCorpo .fconta-saldos').textContent));
    const caixaDepois = await (await fetch(`${API}/api/caixa/fechamento?data=${hojeCaixa}`, { headers: { authorization: await autorizacaoAdmin(API) } })).json();
    assert.equal(caixaDepois.data.recebimentosCarteira.totalCentavos, caixa.data.recebimentosCarteira.totalCentavos, 'ajuste fora do caixa');
    const alvoAcao = await admin.locator('#fichaClienteCorpo [data-conta-acao="credito"]').boundingBox();
    assert.ok(alvoAcao.height >= 44, `ações da carteira com alvo >= 44px (${alvoAcao.height})`);

    // Falhas deliberadas da API cobrem recuperação e negação sem mostrar saldos anteriores.
    const contaUrl = `${API}/api/contas/cliente/${clienteConta.id}`;
    await admin.click('#modalFichaCliente .modal-fechar');
    admin.errosEsperados.add(`503 /api/contas/cliente/${clienteConta.id}`);
    await admin.route(contaUrl, route => route.fulfill({ status: 503,
      json: { ok: false, error: { code: 'ONDA05_UNAVAILABLE', message: 'Conta temporariamente indisponível.' } }
    }), { times: 1 });
    await admin.locator(`#listClientes [data-id="${clienteConta.id}"] button[data-action="ficha-cliente"]`).click();
    await admin.waitForSelector('#fichaClienteCorpo .ficha-kpis');
    await admin.click('#fichaClienteTabs [data-ficha-cl-tab="conta"]');
    await admin.waitForSelector('#fichaClienteCorpo .fconta-erro');
    assert.equal(await admin.locator('#fichaClienteCorpo .fconta-saldos').count(), 0);
    const retry = admin.locator('[data-ficha-cl="conta-retry"]');
    const alvoRetry = await retry.boundingBox();
    assert.ok(alvoRetry.height >= 44 && alvoRetry.width >= 44, 'recuperação tem alvo mínimo de 44px');
    await retry.focus();
    await admin.keyboard.press('Enter');
    await admin.waitForSelector('#fichaClienteCorpo .fconta-saldos');
    assert.match(await admin.locator('#fichaClienteCorpo').innerText(), /R\$ 50,00/);
    await admin.click('#modalFichaCliente .modal-fechar');

    admin.errosEsperados.add(`403 /api/contas/cliente/${clienteConta.id}`);
    await admin.route(contaUrl, route => route.fulfill({ status: 403,
      json: { ok: false, error: { code: 'FORBIDDEN', message: 'Detalhe privado que não deve aparecer.' } }
    }), { times: 1 });
    await admin.locator(`#listClientes [data-id="${clienteConta.id}"] button[data-action="ficha-cliente"]`).click();
    await admin.waitForSelector('#fichaClienteCorpo .ficha-kpis');
    await admin.click('#fichaClienteTabs [data-ficha-cl-tab="conta"]');
    await admin.waitForFunction(() => document.querySelector('#fichaClienteCorpo .fconta-estado')
      ?.textContent.includes('não está disponível para o seu acesso nesta unidade'));
    const negacao = await admin.locator('#fichaClienteCorpo').innerText();
    assert.doesNotMatch(negacao, /R\$|Detalhe privado/);
    assert.equal(await admin.locator('#fichaClienteCorpo .fconta-saldos, [data-ficha-cl="conta-retry"]').count(), 0);
    await admin.click('#modalFichaCliente .modal-fechar');
    await admin.click('#btnFecharGestao');

    // Ficha Unificada do Colaborador (Ana)
    await admin.click('[data-subtab="profissionais"]');
    assert.equal(await admin.locator(`#listProfissionais [data-id="${ana.id}"] button`).count(), 1, 'linha do colaborador tem uma única ação (Abrir)');
    await admin.locator(`#listProfissionais [data-id="${ana.id}"] button[data-action="ficha-profissional"]`).click();
    await admin.waitForSelector('#modalFichaProfissional:not(.hidden)');
    assert.equal(await admin.isVisible('#fichaProfTabs [data-ficha-tab="acesso"]'), true);
    assert.equal(await admin.isVisible('#fichaProfPerfilForm'), true);

    // Aba Perfil: edição inline (campos 032 operacionais + gestão/Salão-Parceiro)
    await admin.fill('#fpWhatsapp', '11 97777-1111');
    await admin.fill('#fpApelido', 'Aninha');
    await admin.fill('#fpBio', 'Especialista em corte e coloração');
    await admin.fill('#fpChavePix', 'ana@pix.dev.local');
    await admin.fill('#fpCpfCnpj', '529.982.247-25');
    await admin.selectOption('#fpTipoVinculo', 'parceiro');
    await admin.click('#btnFichaProfSalvar');
    await admin.waitForFunction(() => {
      const txt = document.getElementById('fichaProfHeader').textContent || '';
      return /11 97777-1111/.test(txt) && /Aninha/.test(txt);
    });

    // Upload e remoção de foto (PNG 1x1 válido) sob CSP de produção (blob: + img-src)
    const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
    await admin.setInputFiles('#fpFotoInput', { name: 'avatar.png', mimeType: 'image/png', buffer: png1x1 });
    await admin.waitForSelector('#fichaProfAvatar img.ficha-avatar-img');
    await admin.click('#fichaProfPainel [data-ficha-pf="remover-foto"]');
    await admin.waitForFunction(() => !document.querySelector('#fichaProfAvatar img.ficha-avatar-img'));

    // Aba Serviços: lista + abrir modal de vínculos
    await admin.click('#fichaProfTabs [data-ficha-tab="servicos"]');
    const textoServ = await admin.locator('#fichaProfPainel').innerText();
    assert.match(textoServ, /Corte/);
    assert.match(textoServ, /Barba/);
    await admin.click('#fichaProfPainel [data-ficha-pf="editar-servicos"]');
    await admin.waitForSelector('#modalVinculos:not(.hidden)');
    await admin.click('#btnFecharVinculos');

    // Aba Escala: carrega e abre modal de escala semanal
    await admin.click('#fichaProfTabs [data-ficha-tab="escala"]');
    await admin.waitForSelector('#fichaProfPainel [data-ficha-pf="editar-escala"]');
    await admin.click('#fichaProfPainel [data-ficha-pf="editar-escala"]');
    await admin.waitForSelector('#modalEscSemanal:not(.hidden)');
    await admin.click('#btnEscSemanalCancelar');
    assert.ok(await admin.locator('#fichaProfPainel .ficha-escala-excecao').count() >= 9, 'todas as exceções, sem corte em seis');
    const unidadeSomenteLeitura = admin.locator(`#fichaProfPainel .ficha-escala-excecao[data-excecao-id="${fechamento.id}"]`);
    assert.match(await unidadeSomenteLeitura.innerText(), /Definido na unidade/);
    assert.equal(await unidadeSomenteLeitura.locator('button').count(), 0);
    const marcada = admin.locator(`#fichaProfPainel .ficha-escala-excecao[data-excecao-id="${propria.id}"]`);
    for (const button of await marcada.locator('button').all()) assert.equal(await button.isDisabled(), true);

    // Abrir a exceção pela ficha funciona mesmo sem a raiz da Gestão no DOM.
    await admin.evaluate(() => { window.__escConteudo = document.getElementById('escConteudo');
      window.__escPai = window.__escConteudo.parentElement; window.__escConteudo.remove(); });
    // PR C: "Configurar datas" abre a folha já no profissional (calendário dentro); intenções em "Mais opções".
    await admin.click('[data-ficha-pf="nova-excecao"]');
    await admin.waitForSelector('#modalEscDia:not(.hidden) #escDiaCal [data-dia]');
    assert.equal(await admin.locator(`#modalEscDia [data-folha-prof="${ana.id}"]`).count(), 1, 'folha só com a profissional da ficha');
    assert.equal(await admin.locator('#modalEscDia [data-folha-switch="unidade"]').count(), 0, 'unidade só leitura na ficha');
    await admin.click('#modalEscDia [data-folha-mais]');
    await admin.waitForSelector('#modalEscExcecao:not(.hidden) #escExcForm:not(.hidden)');
    await admin.click('#btnEscExcVoltar');
    const intencoes = await admin.locator('#escExcIntencoes [data-esc-intencao]:visible').evaluateAll(ns => ns.map(n => n.dataset.escIntencao));
    assert.deepEqual(intencoes, ['folga', 'bloqueio']);
    assert.equal(await admin.locator('#escExcAlvo').inputValue(), ana.id);
    assert.equal(await admin.locator('#escExcAlvo').isDisabled(), true);
    await admin.click('[data-esc-intencao="bloqueio"]');
    await admin.click('#escExcPeriodo [data-atalho="tomorrow"]');
    await admin.fill('#escExcPeriodos .esc-ini', '21:00');
    await admin.fill('#escExcPeriodos .esc-fim', '22:00');
    await admin.fill('#escExcMotivo', 'Criado pela ficha');
    await admin.click('#btnEscExcSalvar');
    await admin.waitForSelector('#modalEscExcecao', { state: 'hidden' });
    await admin.locator('#fichaProfPainel .ficha-escala-excecao', { hasText: 'Criado pela ficha' }).waitFor();
    await admin.evaluate(async () => { window.__escPai.appendChild(window.__escConteudo);
      const { carregarEscalas } = await import('/js/ui/escalas.js'); await carregarEscalas(); });
    await admin.locator('#escConteudo .esc-excecao', { hasText: 'Criado pela ficha' }).waitFor({ state: 'attached' });
    const nova = admin.locator('#fichaProfPainel .ficha-escala-excecao', { hasText: 'Criado pela ficha' });
    await nova.locator('[data-ficha-pf="remover-excecao"]').click();
    await nova.waitFor({ state: 'detached' });
    assert.equal(await admin.locator('#escConteudo .esc-excecao', { hasText: 'Criado pela ficha' }).count(), 0);
    const encurtar = admin.locator(`#fichaProfPainel .ficha-escala-excecao[data-excecao-id="${datasFicha[0].id}"]`);
    await encurtar.locator('[data-ficha-pf="encurtar-excecao"]').click();
    await admin.waitForSelector('#modalSlot:not(.hidden)');
    await admin.fill('#slotNovoFim', '09:30');
    await admin.click('#btnSlotEncurtar');
    await admin.waitForSelector('#modalSlot', { state: 'hidden' });
    await admin.waitForFunction(id => document.querySelector(`#fichaProfPainel .ficha-escala-excecao[data-excecao-id="${id}"]`)?.textContent.includes('09:30'), datasFicha[0].id);


    // Aba Acesso: mostra conta vinculada da Ana e abre permissões individuais
    await admin.click('#fichaProfTabs [data-ficha-tab="acesso"]');
    await admin.waitForSelector('#fichaProfPainel [data-ficha-pf="editar-permissoes"]');
    assert.match(await admin.locator('#fichaProfPainel').innerText(), /Ana \(profissional\)/);
    await admin.click('#fichaProfPainel [data-ficha-pf="editar-permissoes"]');
    await admin.waitForSelector('#modalPermissoes:not(.hidden)');
    await admin.click('#btnPermCancelar');

    // Aba Conta do colaborador: lazy, só leitura, escopo da unidade e atalho para Ganhos já na Ana.
    const contasProf = [];
    admin.on('request', rq => { const u = new URL(rq.url()).pathname; if (u.startsWith('/api/contas/colaborador/')) contasProf.push(u); });
    assert.equal(contasProf.length, 0, 'abrir a ficha não consulta a conta do colaborador');
    await admin.click('#fichaProfTabs [data-ficha-tab="conta"]');
    await admin.waitForSelector('#fichaProfPainel .fconta-saldos');
    assert.deepEqual(contasProf, [`/api/contas/colaborador/${ana.id}`]);
    const contaProf = await admin.evaluate(() => ({
      badge: document.querySelector('#fichaProfPainel .fconta-badge')?.textContent.trim(),
      saldos: [...document.querySelectorAll('#fichaProfPainel .fconta-saldo')].map(c => c.querySelector('.fconta-rotulo').textContent + '=' + c.querySelector('.fconta-valor').textContent.replace(/\s/g, ' ')),
      vales: document.querySelectorAll('#fichaProfPainel .fconta-lista li').length,
      acoes: [...document.querySelectorAll('#fichaProfPainel input, #fichaProfPainel button')].map(b => b.dataset.fichaPf || b.tagName),
      alvo: (() => { const b = document.querySelector('[data-ficha-pf="abrir-ganhos"]').getBoundingClientRect(); return Math.min(b.width, b.height); })(),
      linhasAbas: new Set([...document.querySelectorAll('#fichaProfTabs .ficha-tab:not(.hidden)')].map(t => Math.round(t.getBoundingClientRect().top))).size,
      abas: document.querySelectorAll('#fichaProfTabs .ficha-tab:not(.hidden)').length
    }));
    console.log('CONTA COLABORADOR:', JSON.stringify(contaProf));
    assert.equal(contaProf.badge, 'Saldo desta unidade');
    assert.deepEqual(contaProf.saldos, saldosAna, 'a tela mostra o que a API calcula');
    assert.equal(contaProf.vales, 1, 'só o vale em aberto aparece');
    assert.deepEqual(contaProf.acoes, ['abrir-ganhos'], 'só leitura: a única ação é ir para Ganhos');
    assert.ok(contaProf.alvo >= 44, `atalho com alvo >= 44px (${contaProf.alvo})`);
    assert.equal(contaProf.abas, 5); assert.equal(contaProf.linhasAbas, 1, 'as 5 abas cabem numa linha em 390px');
    await admin.click('#fichaProfTabs [data-ficha-tab="perfil"]');
    await admin.click('#fichaProfTabs [data-ficha-tab="conta"]');
    await admin.waitForSelector('#fichaProfPainel .fconta-saldos');
    assert.equal(contasProf.length, 1, 'voltar à aba não consulta de novo');
    await admin.click('[data-ficha-pf="abrir-ganhos"]');
    await admin.waitForSelector('#modalFichaProfissional', { state: 'hidden' });
    await admin.waitForSelector('#tab-metas:not(.hidden)');
    await admin.waitForFunction(v => document.getElementById('o5ProfDisponivel')?.textContent.replace(/\s/g, ' ') === v, saldosAna[0].split('=')[1]);
    assert.equal(await admin.inputValue('#ganhosProfissional'), ana.id, 'Ganhos abre já na Ana');

    assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
    const cspAdmin = await admin.evaluate(() => window.__csp);
    assert.deepEqual(cspAdmin, []);
    assert.deepEqual(admin.erros, []);

    // ---- 2) Recepção: Q5 (sem financeiro na ficha do cliente) e Q7 (sem aba Acesso, sem edição nem chave Pix) ----
    const recep = await entrar(browser, 'recepcao@dev.local');
    await recep.click('#navGestao');
    await recep.click('[data-subtab="clientes"]');
    await recep.locator(`#listClientes [data-id="${cliente.id}"] button[data-action="ficha-cliente"]`).click();
    await recep.waitForSelector('#modalFichaCliente:not(.hidden)');
    await recep.waitForSelector('#fichaClienteCorpo .ficha-kpis');
    const textoFichaRecep = await recep.locator('#fichaClienteCorpo').innerText();
    assert.match(textoFichaRecep, /11 98888-7777/);
    assert.doesNotMatch(textoFichaRecep, /Total gasto/i, 'recepção não pode ver total gasto (Q5)');
    assert.doesNotMatch(textoFichaRecep, /Ticket médio/i, 'recepção não pode ver ticket médio (Q5)');
    await recep.click('#modalFichaCliente .modal-fechar');
    // D-131: a recepção recebe crédito avulso (e quitaria fiado, se houvesse), mas não faz ajuste compensatório.
    await recep.locator(`#listClientes [data-id="${clienteConta.id}"] button[data-action="ficha-cliente"]`).click();
    await recep.waitForSelector('#fichaClienteCorpo .ficha-kpis');
    await recep.click('#fichaClienteTabs [data-ficha-cl-tab="conta"]');
    await recep.waitForSelector('#fichaClienteCorpo .fconta-saldos');
    const botoesRecep = await recep.$$eval('#fichaClienteCorpo [data-ficha-cl="conta-acao"]', bs => bs.map(b => b.dataset.contaAcao));
    assert.deepEqual(botoesRecep, ['credito'], 'recepção: só crédito avulso (sem fiado em aberto, sem ajuste)');
    await recep.click('#modalFichaCliente .modal-fechar');
    await recep.click('#btnFecharGestao');

    await recep.click('[data-subtab="profissionais"]');
    await recep.locator(`#listProfissionais [data-id="${ana.id}"] button[data-action="ficha-profissional"]`).click();
    await recep.waitForSelector('#modalFichaProfissional:not(.hidden)');
    assert.equal(await recep.isVisible('#fichaProfTabs [data-ficha-tab="acesso"]'), false, 'recepção não vê aba Acesso (Q7)');
    assert.equal(await recep.locator('#fichaProfPerfilForm').count(), 0, 'perfil de colaborador é somente leitura para recepção');
    const textoPerfilRecep = await recep.locator('#fichaProfPainel').innerText();
    assert.match(textoPerfilRecep, /Especialista em corte/);
    assert.ok(textoPerfilRecep.includes('***.***.***-25'), 'CPF aparece mascarado para recepção');
    assert.ok(textoPerfilRecep.includes('****ocal'), 'Pix aparece mascarado para recepção');
    assert.doesNotMatch(textoPerfilRecep, /ana@pix\.dev\.local/, 'chave Pix não pode vazar para recepção (Q7)');

    await recep.click('#fichaProfTabs [data-ficha-tab="servicos"]');
    const textoServRecep = await recep.locator('#fichaProfPainel').innerText();
    assert.match(textoServRecep, /Corte/);
    assert.doesNotMatch(textoServRecep, /comissão/i, 'recepção não vê comissão do colaborador');

    await recep.click('#fichaProfTabs [data-ficha-tab="escala"]');
    await recep.waitForSelector('#fichaProfPainel .ficha-escala-semana');
    assert.equal(await recep.isVisible('#fichaProfTabs [data-ficha-tab="conta"]'), false, 'recepção (sem ganhos:ver) não vê a conta do colaborador');

    assert.equal(await recep.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
    const cspRecep = await recep.evaluate(() => window.__csp);
    assert.deepEqual(cspRecep, []);
    assert.deepEqual(recep.erros, []);
    // O contrato /me pode negar comanda:fechar sem trocar a identidade do profissional.
    // A aba não aparece nem dispara a consulta financeira quando falta essa permissão.
    const profissional = await entrar(browser, 'profissional@dev.local', { semConta: true });
    const consultasSemPermissao = [];
    profissional.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/api/contas/cliente/')) consultasSemPermissao.push(request.method());
    });
    await profissional.click('#navGestao');
    await profissional.click('[data-subtab="clientes"]');
    await profissional.locator(`#listClientes [data-id="${cliente.id}"] button[data-action="ficha-cliente"]`).click();
    await profissional.waitForSelector('#fichaClienteCorpo .ficha-kpis');
    assert.equal(await profissional.isVisible('#fichaClienteTabs [data-ficha-cl-tab="conta"]'), false);
    assert.deepEqual(consultasSemPermissao, []);
    assert.doesNotMatch(await profissional.locator('#fichaClienteCorpo').innerText(), /R\$/);
    assert.equal(await profissional.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
    assert.deepEqual(await profissional.evaluate(() => window.__csp), []);
    assert.deepEqual(profissional.erros, []);
    await profissional.click('#modalFichaCliente .modal-fechar');
    await profissional.click('#btnFecharGestao');
    await profissional.click('[data-subtab="profissionais"]');
    await profissional.locator(`#listProfissionais [data-id="${ana.id}"] button[data-action="ficha-profissional"]`).click();
    await profissional.waitForSelector('#modalFichaProfissional:not(.hidden)');
    const perfilTitular = await profissional.locator('#fichaProfPainel').innerText();
    assert.ok(perfilTitular.includes('52998224725'), 'titular vê seu próprio CPF integral');
    assert.ok(perfilTitular.includes('ana@pix.dev.local'), 'titular vê sua própria chave Pix integral');
    // A profissional vê a própria conta pela rota "eu".
    await profissional.click('#fichaProfTabs [data-ficha-tab="conta"]');
    await profissional.waitForSelector('#fichaProfPainel .fconta-saldos');
    assert.ok((await profissional.locator('#fichaProfPainel').innerText()).replace(/\s/g, ' ').includes(saldosAna[0].split('=')[1]), 'a profissional vê o próprio saldo');
    await profissional.click('#fichaProfTabs [data-ficha-tab="escala"]');
    const propriaNaFicha = profissional.locator(`#fichaProfPainel .ficha-escala-excecao[data-excecao-id="${propria.id}"]`);
    await propriaNaFicha.waitFor();
    for (const button of await propriaNaFicha.locator('button').all()) assert.equal(await button.isDisabled(), true);
    const bruno = profs.find(p => p.nome === 'Bruno');
    if (bruno && await profissional.locator(`#listProfissionais [data-id="${bruno.id}"] button[data-action="ficha-profissional"]`).count()) {
      await profissional.click('#modalFichaProfissional .modal-fechar');
      await profissional.locator(`#listProfissionais [data-id="${bruno.id}"] button[data-action="ficha-profissional"]`).click();
      await profissional.waitForSelector('#modalFichaProfissional:not(.hidden)');
      assert.equal(await profissional.isVisible('#fichaProfTabs [data-ficha-tab="conta"]'), false, 'profissional não vê a conta de outro colaborador');
    }
    assert.deepEqual(profissional.erros, []);
    console.log('OK fichas-cadastros: Conta preservada e Escalas bidirecionais, sem CSP/overflow');
  } finally {
    await browser.close();
  }
})().catch(e => { console.error('E2E FALHOU', e); process.exitCode = 1; });
