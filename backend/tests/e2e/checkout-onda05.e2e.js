// E2E + Homologação Piloto DEEP (Playwright/Chromium): Onda 05 (M11 · M14 · M15 · M16)
// Cobre: simples + métricas viewport (390x844 / 360x800, alvos >=44px, contraste sRGB >=4,5:1 claro/escuro),
// multi-profissional + edição inline (sem campo Token) + gorjeta paga na comanda,
// carteira FIFO + fiado, crédito e troco no próprio fechamento (D-146) + bloqueio de limite + cashback off-peak,
// split + guarda offline (setOffline(true)), permissões (admin/recepcao/profissional) e Ganhos M16 (vale 80% + lote NFSe).
const { autorizacaoAdmin, conceder } = require('./sessao-fixture');
const { chromium } = require('playwright');
const { outraComanda, escolherCliente, adicionarItem, trocarQuemFez, escolherForma, informarRecebido, esperarConferido } = require('./montar-comanda');

const WEB = process.env.E2E_WEB || 'http://127.0.0.1:5599';
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const BASE = `${WEB}/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const preparar = async (path, body) =>
  fetch(`${API}/api${path}`, {
    method: 'POST',
    headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' },
    body: JSON.stringify(body)
  }).then(r => r.json());

const falhas = [];
const confere = (rotulo, ok, detalhe = '') => {
  console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`);
  if (!ok) falhas.push(rotulo);
};

async function entrar(b, email, esperados = []) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  const p = await ctx.newPage();
  p.erros = [];
  p.on('pageerror', e => p.erros.push(e.message));
  p.on('response', r => {
    const rota = `${r.status()} ${new URL(r.url()).pathname}`;
    if (r.status() >= 400 && !esperados.some(e => (e instanceof RegExp ? e.test(rota) : rota === e))) {
      p.erros.push(rota);
    }
  });
  await p.goto(BASE);
  await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email);
  await p.fill('#loginSenha', 'dev12345');
  await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });
  await p.waitForTimeout(700);
  return { ctx, p };
}

(async () => {
  await preparar('/formas-pagamento', { code: 'dinheiro', label: 'Dinheiro' });
  const profs = await db('profissionais');
  const clientes = await db('clientes');
  const ana = profs.find(x => x.nome === 'Ana');
  const bruno = profs.find(x => x.id !== ana.id);
  const clienteTeste = clientes.find(c => c.nome === 'Cliente Teste');
  confere('seed dev pronto (Ana, Bruno, Cliente Teste)', Boolean(ana && bruno && clienteTeste));

  const b = await chromium.launch();

  // Sem a permissão, a comanda não oferece crédito, fiado nem troco.
  const { ctx: ctxSem, p: sem } = await entrar(b, 'recepcao@dev.local');
  await sem.click('#navCheckout');
  await sem.click('#btnNovaComanda');
  await escolherCliente(sem, 'Cliente Teste');
  await sem.waitForFunction(() => /Disponível/.test(document.getElementById('coCarteiraBox')?.textContent || ''));
  confere('sem a permissão: vê o saldo, mas não usa crédito nem lança fiado',
    (await sem.locator('#coCarteiraUsar').count()) === 0 && await sem.isDisabled('#btnValorRecebido') && await sem.$eval('#coDeltaDetails', e => e.classList.contains('hidden')));
  await ctxSem.close();
  // D-146: fiado, crédito e troco começam só com a gestão; o proprietário concede.
  await conceder(API, 'recepcao', ['comanda:carteira']);

  // ---- 1. Recepção: métricas viewport (claro & escuro), contraste, alvos, edição inline, gorjetas separadas, FIFO, crédito/fiado, offline ----
  const { ctx: ctxRec, p: rec } = await entrar(b, 'recepcao@dev.local');
  await rec.click('#navCheckout');
  await rec.click('#btnNovaComanda');
  await rec.waitForSelector('#coTileCliente');

  const m390 = await rec.evaluate(() => {
    const section = document.getElementById('comandasCheckout');
    const card = document.querySelector('#comandasCheckout .checkout-card');
    const interactive = [...document.querySelectorAll('#comandasCheckout button, #comandasCheckout input, #comandasCheckout select, #comandasCheckout summary')]
      .filter(el => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      });
    const below44 = interactive.filter(el => el.getBoundingClientRect().height < 44).map(el => `${el.id || el.className}:${Math.round(el.getBoundingClientRect().height)}`);
    const hasTokenInput = [...document.querySelectorAll('#comandasCheckout input, #comandasCheckout label')]
      .some(n => /\btoken\b/i.test((n.textContent || '') + ' ' + (n.placeholder || '') + ' ' + (n.name || '') + ' ' + (n.id || '')));
    return {
      sectionHeight: Math.round(section.getBoundingClientRect().height),
      checkoutHeight: Math.round(card.getBoundingClientRect().height),
      docScrollHeight: document.documentElement.scrollHeight,
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
      visibleTargets: interactive.length,
      below44,
      hasTokenInput
    };
  });

  await rec.setViewportSize({ width: 360, height: 800 });
  const m360 = await rec.evaluate(() => ({
    sectionHeight: Math.round(document.getElementById('comandasCheckout').getBoundingClientRect().height),
    checkoutHeight: Math.round(document.querySelector('#comandasCheckout .checkout-card').getBoundingClientRect().height),
    docScrollHeight: document.documentElement.scrollHeight,
    overflowX: document.documentElement.scrollWidth > window.innerWidth
  }));
  await rec.setViewportSize({ width: 390, height: 844 });

  console.log('PILOT_METRICS_390:', JSON.stringify(m390));
  console.log('PILOT_METRICS_360:', JSON.stringify(m360));
  confere('sem campo Token no Checkout', !m390.hasTokenInput);
  confere('zero scroll horizontal em 390px e 360px', !m390.overflowX && !m360.overflowX);
  confere('todos alvos visíveis em Checkout >= 44px', m390.below44.length === 0, JSON.stringify(m390.below44));

  // Selecionar Cliente Teste e verificar carteira FIFO (R$ 45,00: 35,00 expirando + 10,00 livre)
  await escolherCliente(rec, 'Cliente Teste');
  await rec.waitForFunction(() => /Disponível/.test(document.getElementById('coCarteiraBox').textContent));
  const walletText = await rec.textContent('#coCarteiraBox');
  confere('carteira exibe saldo R$ 45,00 e expiração FIFO R$ 35,00', /45,00/.test(walletText) && /35,00/.test(walletText) && /150,00/.test(walletText), walletText);

  // Adicionar Barba com Ana (40,00) e Corte com Bruno (60,00) -> total 100,00
  await adicionarItem(rec, 'Barba', ana.nome);
  await rec.waitForSelector('#coItensLista [data-item="0"]');

  await adicionarItem(rec, 'Corte', bruno.nome);
  await rec.waitForSelector('#coItensLista [data-item="1"]');

  // Trocar quem fez o item 1 (Corte · Bruno) para Ana e de volta para Bruno: Ana na Barba 40,00 e Bruno no Corte 60,00.
  await trocarQuemFez(rec, 1, ana.nome);
  confere('trocar quem fez, no item 1', (await rec.textContent('#coItensLista [data-item="1"] small')).includes(ana.nome));
  await trocarQuemFez(rec, 1, bruno.nome);

  // Validar sRGB contrast ratio >= 4.5:1 no claro e no escuro
  const verificarContraste = async () => rec.evaluate(() => {
    const parseColor = (str) => {
      const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/.exec(str || '');
      if (!m) return null;
      return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
    };
    const relLum = ({ r, g, b }) => {
      const c = [r, g, b].map(v => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const effectiveBg = (el) => {
      let cur = el;
      while (cur) {
        const c = parseColor(getComputedStyle(cur).backgroundColor);
        if (c && c.a > 0.1) return c;
        cur = cur.parentElement;
      }
      return { r: 255, g: 255, b: 255, a: 1 };
    };
    const targets = ['#coCarteiraBox .co5-pill-ok', '#coCarteiraBox .co5-pill-warn', '#coTileClienteNome', '#coTileGorjetaValor', '#coTotalMeta', '#coTotalDif', '#btnLinhaConta', '#btnFechar', '#coTilePagamentoNome', '.co-item small'];
    return targets.map(sel => {
      const el = document.querySelector(sel);
      if (!el) return { sel, ratio: 0 };
      const fg = parseColor(getComputedStyle(el).color);
      const bg = effectiveBg(el);
      const l1 = Math.max(relLum(fg), relLum(bg));
      const l2 = Math.min(relLum(fg), relLum(bg));
      return { sel, ratio: Number(((l1 + 0.05) / (l2 + 0.05)).toFixed(2)) };
    });
  });

  const contrastLight = await verificarContraste();
  await rec.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  const contrastDark = await verificarContraste();
  await rec.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  console.log('CONTRAST_LIGHT:', JSON.stringify(contrastLight));
  console.log('CONTRAST_DARK:', JSON.stringify(contrastDark));
  confere('contraste WCAG AA >= 4,5:1 no claro e escuro',
    contrastLight.every(c => c.ratio >= 4.5) && contrastDark.every(c => c.ratio >= 4.5),
    JSON.stringify({ contrastLight, contrastDark }));

  // Usa R$ 30,00 do saldo (25,00 do lote 1 + 5,00 do lote 2), na janela que abre pela linha do saldo.
  await rec.click('#btnLinhaConta');
  await rec.fill('#coCarteiraUsar', '3000');
  await rec.waitForFunction(() => /30,00 expirando.*25,00.*\+.*5,00/.test(document.getElementById('coFifoSimulacaoMsg')?.textContent || ''));
  await rec.click('#dlgConta .co-cta');
  confere('a linha do saldo mostra o que foi usado, com desfazer', /30,00/.test(await rec.textContent('#btnLinhaConta')) && await rec.textContent('#btnLinhaContaUsar') === 'Desfazer');
  await escolherForma(rec, 'pix');
  // Saldo 30,00 + recebido 85,00 numa comanda de 100,00: sobram 15,00.
  await rec.click('#btnValorRecebido');
  await rec.fill('#coValorRecebido', '8500');
  await rec.waitForFunction(() => /15,00: vira crédito/.test(document.getElementById('coDeltaPreview')?.textContent || ''));
  await rec.click('#btnUsarRecebido');
  await esperarConferido(rec);
  confere('resumo destaca o que entra agora: R$ 85,00', /85,00/.test(await rec.textContent('#pvRecebido')), await rec.textContent('#pvRecebido'));
  await rec.click('#btnFechar');
  await rec.waitForSelector('#coOnda05Result:not(.hidden)');

  const resTxt = await rec.textContent('#coOnda05Result');
  confere('resultado mostra crédito usado R$ 30,00 e troco guardado R$ 15,00',
    /Crédito usado\s*R\$\s*30,00/.test(resTxt) && /Troco guardado como crédito\s*R\$\s*15,00/.test(resTxt), resTxt);
  confere('comanda fechada destaca o total de R$ 100,00 e diz que entraram R$ 85,00',
    /100,00/.test(await rec.textContent('#resValor')) && /^Entrou R\$\s85,00 · Pix · Cliente Teste$/.test(await rec.textContent('#resForma')), (await rec.textContent('#resValor')) + ' ' + (await rec.textContent('#resForma')));
  const pagos = (await db('comando_pagamentos')).map(x => [x.forma_code, x.valor_centavos]).sort();
  confere('comanda de R$ 100,00 grava R$ 70,00 em Pix e R$ 30,00 de crédito, sem inflar o caixa',
    JSON.stringify(pagos) === JSON.stringify([['carteira_credito', 3000], ['pix', 7000]]), JSON.stringify(pagos));

  confere('comanda sem gorjeta não lança gorjeta', (await db('order_tips')).length === 0);

  // Depois de fechar, só o resultado fica na tela; outra comanda devolve o formulário.
  confere('comanda fechada esconde o formulário', !(await rec.isVisible('#coTileCliente')) && !(await rec.isVisible('#btnSimular')));
  await outraComanda(rec);
  confere('outra comanda abre o formulário vazio e tira o resultado', (await rec.isVisible('#coTileCliente')) && !(await rec.isVisible('#cardResultado')) && (await rec.textContent('#coTileClienteNome')) === 'Escolher');

  // ---- 2. Teste de Fiado (-fiado) + Bloqueio de Limite + Split + Offline Guard ----
  await escolherCliente(rec, 'Cliente Teste');
  await rec.waitForFunction(() => /Disponível/.test(document.getElementById('coCarteiraBox').textContent));
  await adicionarItem(rec, 'Corte', ana.nome);
  await adicionarItem(rec, 'Corte', bruno.nome);
  await adicionarItem(rec, 'Corte', ana.nome);
  // O crédito vem antes do fiado (D-153): usa os R$ 40,00 que sobraram (15,00 do seed, 15,00 de troco e 10,00 de cashback).
  await rec.click('#btnLinhaContaUsar');
  await rec.waitForFunction(() => /Crédito usado: − R\$\s40,00/.test(document.getElementById('btnLinhaConta').textContent));
  await adicionarItem(rec, 'Corte', bruno.nome);
  // Subtotal 240,00 menos 40,00 de crédito; recebido 0,00 -> fiado 200,00 > limite 150,00 -> deve bloquear!
  await escolherForma(rec, 'pix');
  await rec.click('#btnValorRecebido');
  await rec.fill('#coValorRecebido', '0');
  await rec.waitForSelector('#coDeltaErro:not(.hidden)');
  confere('bloqueio visual de fiado acima do limite exibido em #coDeltaErro',
    /excede o limite/.test(await rec.textContent('#coDeltaErro')));

  const cmdsBeforeLimit = (await db('comandos')).length;
  confere('acima do limite o valor não pode ser usado', await rec.isDisabled('#btnUsarRecebido'));
  await rec.keyboard.press('Enter');
  await rec.waitForTimeout(800);
  confere('acima do limite não confere nem fecha', await rec.isDisabled('#btnFechar') && await rec.locator('#dlgRecebido[open]').count() === 1);
  await rec.keyboard.press('Escape');
  confere('bloqueio de fiado impediu gravação da comanda acima do limite', (await db('comandos')).length === cmdsBeforeLimit);

  // Ajustar para recebido 120,00 -> fiado 80,00 (dentro do limite 150,00) + Split payment
  await informarRecebido(rec, 12000);
  confere('fiado de 80,00 aceito dentro do limite', await rec.locator('#coDeltaErro').evaluate(e => e.classList.contains('hidden')));

  // Split do que entra agora (120,00): 60,00 pix + 60,00 dinheiro; os outros 80,00 ficam fiados
  await rec.click('#coTilePagamento');
  await rec.click('#splitToggle');
  await rec.selectOption('.split-row-form[data-split-idx="0"]', 'pix');
  await rec.fill('.split-row-input[data-split-idx="0"]', '6000');
  await rec.selectOption('.split-row-form[data-split-idx="1"]', 'dinheiro');
  confere('a última linha recebe só o que falta em dinheiro', /60,00/.test(await rec.textContent('.split-row-amount[data-split-idx="1"]')));
  await rec.click('#splitRowsContainer [data-co-fechar]');
  await esperarConferido(rec);
  confere('a barra diz que os 80,00 que faltam viram fiado', /80,00: vira fiado/.test(await rec.textContent('#coTotalDif')));

  // Offline guard: em modo offline não confirma pagamento!
  await ctxRec.setOffline(true);
  await rec.waitForSelector('#coOfflineAviso:not(.hidden)');
  const cmdsBeforeOffline = (await db('comandos')).length;
  await rec.click('#btnFechar');
  await rec.waitForTimeout(400);
  confere('offline bloqueia confirmação sem gravar comanda', (await db('comandos')).length === cmdsBeforeOffline);

  await ctxRec.setOffline(false);
  await rec.waitForFunction(() => document.getElementById('coOfflineAviso').classList.contains('hidden'));
  await rec.click('#btnFechar');
  await rec.waitForSelector('#coOnda05Result:not(.hidden)');
  const clienteAtual = (await db('clientes')).find(c => c.id === clienteTeste.id);
  confere('fiado gravou debt_balance_cents = 8000', String(clienteAtual.debt_balance_cents) === '8000', JSON.stringify(clienteAtual));
  console.log('RECEPCAO erros:', JSON.stringify(rec.erros));

  // ---- 3. Profissional: M16 somente leitura (zero formulários de vale/lote, zero 4xx) ----
  const { p: prof } = await entrar(b, 'profissional@dev.local');
  await prof.click('#navAvatar');
  await prof.click('#navMetas');
  await prof.locator('#metasEquipe [data-equipe-prof]').click();
  await prof.waitForSelector('#o5ProfDisponivel');
  confere('profissional: vê conta corrente M16 somente leitura',
    await prof.isVisible('#ganhosContaOnda05') && (await prof.locator('#o5ValeForm').count()) === 0 && (await prof.locator('#o5LoteForm').count()) === 0);
  console.log('PROFISSIONAL erros:', JSON.stringify(prof.erros));

  // ---- 4. Admin: M16 Ganhos (bloqueio vale > 80%, vale válido 2x e fechamento de lote com NFSe) ----
  const { p: adm } = await entrar(b, 'admin@dev.local', [`422 /api/contas/colaborador/${ana.id}/vales`]);
  await adm.click('#navGestao');
  await adm.click('#navMetas');
  await adm.locator(`#metasEquipe [data-equipe-prof="${ana.id}"]`).click();
  await adm.waitForSelector('#o5ProfDisponivel');

  // Tentar vale acima de 80% (saldo Ana >= 110,00 -> tentar 500,00 falha 422 ADVANCE_LIMIT_EXCEEDED)
  await adm.click('#o5ValeDisclosure summary');
  await adm.fill('#o5ValeValor', '50000');
  await adm.click('#btnO5LancarVale');
  await adm.waitForFunction(() => /excede o limite/i.test(document.getElementById('o5ValeMsg')?.textContent || ''));
  confere('admin: vale acima de 80% bloqueado com mensagem', /excede o limite/i.test(await adm.textContent('#o5ValeMsg')));

  // Lançar vale válido (R$ 40,00 em 2x)
  await adm.fill('#o5ValeValor', '4000');
  await adm.fill('#o5ValeParcelas', '2');
  await adm.click('#btnO5LancarVale');
  await adm.waitForFunction(() => /registrado em 2x/i.test(document.getElementById('o5ValeMsg')?.textContent || ''));
  const advDb = await db('professional_advances');
  confere('admin: vale em 2x gravado em professional_advances', advDb.some(a => a.professional_id === ana.id && a.total_amount_cents === '4000' && a.installments_total === 2));

  // Fechar lote do período com NFSe
  await adm.click('#o5LoteDisclosure summary');
  await adm.fill('#o5LoteNfse', 'NFSE-2026-001');
  await adm.click('#btnO5GerarLote');
  await adm.waitForFunction(() => /Lote approved/i.test(document.getElementById('o5LoteMsg')?.textContent || ''));
  const batchDb = await db('professional_settlement_batches');
  confere('admin: lote NFSE-2026-001 gravado com topup garantia mínima',
    batchDb.some(x => x.professional_id === ana.id && x.nfse_reference === 'NFSE-2026-001' && Number(x.min_guarantee_topup_cents) > 0),
    JSON.stringify(batchDb));
  console.log('ADMIN erros:', JSON.stringify(adm.erros));

  await b.close();
  console.log('ERROS:', JSON.stringify(falhas));
  if (falhas.length || rec.erros.length || prof.erros.length || adm.erros.length) process.exitCode = 1;
})().catch(e => {
  console.error('E2E FALHOU', e);
  process.exit(1);
});
