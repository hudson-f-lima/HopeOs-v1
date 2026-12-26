// E2E (Playwright/Chromium): Ganhos > "Pagar a equipe" (M16 · PR 6) sob a CSP de produção.
// Gestor fecha a semana (exceção), paga a equipe em lote (<= 4 toques), estorna um lote e vê o saldo
// recomposto, refecha e paga 1 pessoa (<= 3 toques). Profissional não vê ações de pagamento.
// 390×844 e desktop; saldos conferidos contra o ledger (__db), nunca contra soma da tela.
// Requer: node backend/scripts/dev-memory-api.js (seed padrão) + PWA em :5599.
const { autorizacaoAdmin } = require('./sessao-fixture');
const { chromium } = require('playwright');
const WEB = process.env.E2E_WEB || 'http://127.0.0.1:5599';
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const BASE = `${WEB}/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const preparar = async (path, body) => fetch(`${API}/api${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: body && JSON.stringify(body) }).then(r => r.json());
const hojeSP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`); if (!ok) falhas.push(rotulo); };
const brl = v => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(v) / 100).replace(/\s/g, '');
const semEspaco = s => String(s).replace(/\s/g, '');

const ORIGENS_LOCAIS = new Set([new URL(WEB).origin, new URL(API).origin]);
const TABELAS_FINANCEIRAS = [
  'professional_wallet_ledger',
  'professional_settlement_batches',
  'professional_wallet_accounts',
  'professional_advances',
  'cash_flow_ledger'
];
const retratoFinanceiro = async () => {
  const entradas = await Promise.all(TABELAS_FINANCEIRAS.map(async t => {
    const linhas = await db(t);
    return [t, [...linhas].sort((a, b) => String(a?.id ?? '').localeCompare(String(b?.id ?? '')))];
  }));
  const tabelas = Object.fromEntries(entradas);
  return { tabelas, json: JSON.stringify(tabelas) };
};

async function entrar(b, email) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  p.erros = []; p.toques = 0; p.origensExternas = []; p.pedidosLotes = 0; p.escritasFinanceiras = [];
  p.on('pageerror', e => { p.erros.push(e.message); console.error('RUNTIME', e.stack); });
  p.on('request', r => {
    const u = new URL(r.url());
    if ((u.protocol === 'http:' || u.protocol === 'https:') && !ORIGENS_LOCAIS.has(u.origin)) p.origensExternas.push(r.url());
    if (u.pathname === '/api/contas/equipe/lotes') p.pedidosLotes += 1;
    if (r.method() !== 'GET' && /^\/api\/(contas|comissoes|caixa|checkout)/.test(u.pathname)) p.escritasFinanceiras.push(`${r.method()} ${u.pathname}`);
  });
  p.on('response', r => { if (r.status() >= 400) p.erros.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  p.on('console', m => { if (m.type() === 'error' && /Content Security Policy/i.test(m.text())) p.erros.push('CSP: ' + m.text()); });
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
  return p;
}
const toque = async (p, seletor) => { p.toques += 1; await p.click(seletor); };
const pronto = p => p.waitForFunction(() => document.getElementById('pagarEquipe')?.getAttribute('aria-busy') === 'false', null, { timeout: 10000 });
const fechado = p => p.waitForFunction(() => !document.getElementById('peConfirmar').open, null, { timeout: 10000 });
const confirmarDialogo = async p => {
  await p.waitForSelector('#peConfirmar[open]');
  await toque(p, '#peConfOk');
  await fechado(p);
  await pronto(p);
};

(async () => {
  const servicos = await db('servicos'); const profs = await db('profissionais');
  const corte = servicos.find(s => s.nome === 'Corte'); const barba = servicos.find(s => s.nome === 'Barba');
  const ana = profs.find(p => p.nome === 'Ana'); const outro = profs.find(p => p.id !== ana.id);
  const c1 = await preparar('/checkout/close', { data: hojeSP, idempotencyKey: 'e2e-pe-1', itens: [{ tipo: 'servico', servicoId: barba.id, profissionalId: ana.id }], payments: [{ formaCode: 'pix', valorCentavos: 5000 }], gorjetaCentavos: 1000 });
  const c2 = await preparar('/checkout/close', { data: hojeSP, idempotencyKey: 'e2e-pe-2', itens: [{ tipo: 'servico', servicoId: corte.id, profissionalId: outro.id }], payments: [{ formaCode: 'pix', valorCentavos: 6500 }], gorjetaCentavos: 500 });
  confere('checkouts do seed', c1.ok && c2.ok, JSON.stringify([c1.error, c2.error]));
  for (const c of [c1, c2]) {
    const eco = await preparar('/contas/checkout/ecossistema', { comandoId: c.data.saved.comandoId, idempotencyKey: 'eco:' + c.data.saved.comandoId });
    confere('integração M16 do fechamento', eco.ok, JSON.stringify(eco.error || ''));
  }
  const unidade = (await db('unidades'))[0].id;
  const saldo = async id => (await db('professional_wallet_ledger')).filter(l => l.professional_id === id && l.unidade_id === unidade).reduce((n, l) => n + Number(l.net_cents), 0);
  const saldoInicialAna = await saldo(ana.id); const saldoInicialOutro = await saldo(outro.id);
  confere('seed com saldo a pagar', saldoInicialAna > 0 && saldoInicialOutro > 0, JSON.stringify([saldoInicialAna, saldoInicialOutro]));

  const b = await chromium.launch();
  try {

  // Profissional comum: só o próprio extrato, sem ação de pagamento.
  const prof = await entrar(b, 'profissional@dev.local');
  await prof.click('#navAvatar'); await prof.click('#navMetas');
  await prof.waitForSelector('#metasEquipe [data-equipe-prof]');
  confere('profissional: sem "Pagar a equipe"', !(await prof.isVisible('#btnPagarEquipe')) && !(await prof.isVisible('#pagarEquipe')));
  await prof.locator(`#metasEquipe [data-equipe-prof="${ana.id}"] button`).click();
  await prof.waitForSelector('#mgDrawer[open] #o5ProfDisponivel');
  confere('profissional: drawer sem botão de pagar', !(await prof.isVisible('#mgPagar')));
  confere('profissional: sem prévia semanal e sem chamada a /contas/equipe/lotes', !(await prof.isVisible('#pePrevia')) && prof.pedidosLotes === 0, String(prof.pedidosLotes));
  confere('profissional: zero origens externas', prof.origensExternas.length === 0, JSON.stringify(prof.origensExternas));
  confere('profissional: sem erros (nenhum 403 de plano)', prof.erros.length === 0, JSON.stringify(prof.erros));

  // Gestão: abrir a tela.
  const admin = await entrar(b, 'admin@dev.local');
  await admin.click('#navGestao'); await admin.click('#navMetas');
  await admin.waitForSelector('#btnPagarEquipe:not(.hidden)');
  const retratoAntesPrevia = await retratoFinanceiro();
  await admin.click('#btnPagarEquipe'); await pronto(admin);
  confere('tela: unidade sempre visível', /Unidade:/.test(await admin.innerText('#peUnidade')));
  confere('tela: semana fechada pré-selecionada', /^Semana \d{2}\/\d{2} a \d{2}\/\d{2}/.test(await admin.innerText('#pePeriodoResumo')));

  // Período com as vendas de hoje (o seed é do dia): HopeDateCalendar, hoje → hoje.
  await admin.click('#pePeriodoResumo');
  await admin.click(`#pePeriodoCal [data-dia="${hojeSP}"]`); await admin.click(`#pePeriodoCal [data-dia="${hojeSP}"]`);
  await pronto(admin);
  const d = hojeSP.slice(8, 10) + '/' + hojeSP.slice(5, 7);
  confere('período escolhido no calendário', (await admin.innerText('#pePeriodoResumo')).includes(`${d} a ${d}`));

  // Prévia semanal somente leitura (N2) antes de existir lote fechado: conferida contra o ledger (__db).
  const diaSP = iso => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
  const opsPrevia = new Set(['partner_quota', 'tip_exempt', 'tip_reversal', 'indemnity_no_show', 'advance_offset', 'bonus']);
  const ledgerAntesPrevia = retratoAntesPrevia.tabelas.professional_wallet_ledger;
  const lotesAntesPrevia = retratoAntesPrevia.tabelas.professional_settlement_batches;
  const movDia = id => ledgerAntesPrevia
    .filter(l => l.professional_id === id && l.unidade_id === unidade && diaSP(l.created_at) === hojeSP
      && opsPrevia.has(l.tax_classification) && !(l.tax_classification === 'bonus' && l.source_type === 'min_guarantee_topup'))
    .reduce((n, l) => n + Number(l.net_cents), 0);
  const movEsperadoTotal = movDia(ana.id) + movDia(outro.id);
  const prevTotalPeriodo = semEspaco(await admin.innerText('#pePrevia [data-pe-previa-total-periodo]'));
  const prevTotalSaldo = semEspaco(await admin.innerText('#pePrevia [data-pe-previa-total-saldo]'));
  confere('prévia N2: visível antes de lote fechado (SEM_LOTE)', lotesAntesPrevia.length === 0
    && await admin.isVisible('#pePrevia .pe-previa') && /Somente leitura/.test(await admin.innerText('#pePrevia')));
  confere('prévia N2: total do período e saldo conferem com ledger',
    prevTotalPeriodo === brl(movEsperadoTotal) && prevTotalSaldo === brl(saldoInicialAna + saldoInicialOutro),
    `${prevTotalPeriodo}/${prevTotalSaldo} vs ${brl(movEsperadoTotal)}/${brl(saldoInicialAna + saldoInicialOutro)}`);
  confere('prévia N2: linhas por profissional com composição e zero botões de escrita',
    await admin.locator(`#pePrevia [data-pe-previa-prof="${ana.id}"][data-pe-previa-disp="1"]`).count() === 1
    && await admin.locator(`#pePrevia [data-pe-previa-prof="${outro.id}"][data-pe-previa-disp="1"]`).count() === 1
    && /Comissão/.test(await admin.innerText(`#pePrevia [data-pe-previa-prof="${ana.id}"]`))
    && /gorjeta/.test(await admin.innerText(`#pePrevia [data-pe-previa-prof="${ana.id}"]`))
    && await admin.locator('#pePrevia button').count() === 0);
  const retratoAposPrevia = await retratoFinanceiro();
  confere('prévia N2: leitura pura sem escrita financeira, tabelas intactas e zero origens externas',
    admin.escritasFinanceiras.length === 0
    && retratoAposPrevia.json === retratoAntesPrevia.json
    && admin.origensExternas.length === 0,
    JSON.stringify({ escritas: admin.escritasFinanceiras, tabelasIguais: retratoAposPrevia.json === retratoAntesPrevia.json, externas: admin.origensExternas }));

  // Exceções no topo: semana não fechada -> "Fechar semana" (cenário de correção, fora da contagem).
  for (const p of [ana, outro]) {
    await admin.waitForSelector(`#peExcecoes [data-pe-fechar-semana="${p.id}"]`);
    await admin.click(`#peExcecoes [data-pe-fechar-semana="${p.id}"]`);
    await confirmarDialogo(admin);
  }
  confere('fechamento: duas pessoas a pagar', await admin.locator('#peLista [data-pe-pagar]').count() === 2);
  confere('lista: valores em tabular-nums', await admin.locator('#pagarEquipe .pe-valor').first().evaluate(n => getComputedStyle(n).fontVariantNumeric.includes('tabular-nums')));
  confere('mobile 390: sem rolagem horizontal', await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  const ergonomia = await admin.evaluate(() => {
    const botoes = [...document.querySelectorAll('#pagarEquipe .pe-acao, #btnPagarEquipe')].filter(n => n.getClientRects().length);
    const cor = s => (s.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
    const lum = rgb => rgb.map(x => x / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4).reduce((s, x, i) => s + x * [.2126, .7152, .0722][i], 0);
    const contraste = n => { const st = getComputedStyle(n); let p = n, bg = st.backgroundColor; while (bg === 'rgba(0, 0, 0, 0)' && p.parentElement) { p = p.parentElement; bg = getComputedStyle(p).backgroundColor; } const a = lum(cor(st.color)), b = lum(cor(bg)); return (Math.max(a, b) + .05) / (Math.min(a, b) + .05); };
    return { n: botoes.length, toque: botoes.every(n => n.getBoundingClientRect().height >= 44 && n.getBoundingClientRect().width >= 44), contraste: botoes.every(n => contraste(n) >= 4.5),
      blur: [...document.querySelectorAll('#pagarEquipe, #pagarEquipe .pe-valor')].every(n => ['none', ''].includes(getComputedStyle(n).backdropFilter)) };
  });
  confere('mobile: alvos >=44px e contraste AA', ergonomia.n > 0 && ergonomia.toque && ergonomia.contraste, JSON.stringify(ergonomia));
  confere('mobile: valores sem backdrop-filter', ergonomia.blur);
  await admin.screenshot({ path: '/tmp/hopeos-pr6-pagar-equipe-mobile.png' });

  // Pagar a equipe: tela pronta -> "Pagar equipe" -> Confirmar (duplo toque protegido).
  const pagamentos = [];
  admin.on('request', r => {
    if (r.method() === 'POST' && /\/contas\/equipe\/(?:[^/]+\/)?pagamentos$/.test(new URL(r.url()).pathname)) pagamentos.push(r.postDataJSON());
  });
  const lotesAntes = await db('professional_settlement_batches');
  const revisaoEsperada = lote => ({ loteId: lote.id, profissionalId: lote.professional_id, valorCentavos: Number(lote.net_payout_cents) });
  const ordenar = lotes => [...lotes].sort((a, b) => a.loteId.localeCompare(b.loteId));
  admin.toques = 0;
  const totalTela = semEspaco(await admin.innerText('#peAcaoLote .pe-valor'));
  confere('lote: total do servidor exibido', totalTela === brl(saldoInicialAna + saldoInicialOutro), `${totalTela} vs ${brl(saldoInicialAna + saldoInicialOutro)}`);
  await toque(admin, '#pePagarLote');
  await admin.waitForSelector('#peConfirmar[open]');
  confere('confirmação: total exato em R$', semEspaco(await admin.innerText('#peConfCorpo .pe-conf-valor')) === totalTela);
  // Uma revalidação troca o plano atrás do modal. A confirmação tem de enviar os lotes e valores apresentados.
  await admin.route('**/api/contas/equipe/lotes?*', async route => {
    const response = await route.fetch();
    const json = await response.json();
    const linha = json.data.linhas.find(l => l.profissional_id === ana.id);
    linha.lote.liquido_centavos = String(Number(linha.lote.liquido_centavos) + 100);
    json.data.lote.total_centavos = String(Number(json.data.lote.total_centavos) + 100);
    await route.fulfill({ response, json });
  }, { times: 1 });
  await admin.evaluate(() => window.dispatchEvent(new Event('focus')));
  await pronto(admin);
  confere('revalidação atualiza a lista sem trocar o valor revisado no modal',
    semEspaco(await admin.locator('#peAcaoLote .pe-valor').textContent()) === brl(saldoInicialAna + saldoInicialOutro + 100)
    && semEspaco(await admin.innerText('#peConfCorpo .pe-conf-valor')) === totalTela);
  admin.toques += 1; await admin.dblclick('#peConfOk');
  await fechado(admin); await pronto(admin);
  confere('lote: envia exclusivamente o período, total e lotes revisados', pagamentos.length === 1
    && pagamentos[0].periodoInicio === hojeSP && pagamentos[0].periodoFim === hojeSP
    && pagamentos[0].valorRevisadoCentavos === saldoInicialAna + saldoInicialOutro
    && JSON.stringify(ordenar(pagamentos[0].lotesRevisados || [])) === JSON.stringify(ordenar(lotesAntes.map(revisaoEsperada))));
  confere('lote: <= 4 toques (abrir + pagar + confirmar)', admin.toques + 1 <= 4, String(admin.toques + 1));
  confere('lote: feedback imediato', /Equipe paga/.test(await admin.innerText('#peStatus')));
  const saidas = (await db('cash_flow_ledger')).filter(c => c.direction === 'outflow');
  confere('lote: 2 saídas de caixa (duplo toque não duplica)', saidas.length === 2, String(saidas.length));
  confere('lote: saldos zerados no ledger', await saldo(ana.id) === 0 && await saldo(outro.id) === 0);
  confere('lote: lista revalidada sem F5', await admin.locator('#peLista [data-pe-pagar]').count() === 0 && await admin.locator('#peExcecoes [data-pe-excecao="JA_PAGO"]').count() === 2);

  // Estornar o lote da Ana: Estornado (reversed) e saldo recomposto na hora.
  await admin.click('#peHistorico summary');
  const loteAna = (await db('professional_settlement_batches')).find(x => x.professional_id === ana.id && x.status === 'paid');
  await admin.click(`#peHistoricoLista [data-pe-estornar="${loteAna.id}"]`);
  await admin.waitForSelector('#peConfirmar[open] #peConfMotivo');
  await admin.fill('#peConfMotivo', 'Pago na conta errada');
  await confirmarDialogo(admin);
  confere('estorno: lote Estornado na lista', await admin.locator(`#peHistoricoLista [data-pe-lote="${loteAna.id}"][data-pe-status="reversed"]`).count() === 1);
  confere('estorno: saldo recomposto no ledger', await saldo(ana.id) === saldoInicialAna);
  confere('estorno: saldo recomposto na tela', semEspaco(await admin.innerText(`#peExcecoes [data-pe-prof="${ana.id}"]`)).includes(brl(saldoInicialAna)));
  confere('estorno: entrada inversa no caixa', (await db('cash_flow_ledger')).filter(c => c.direction === 'inflow').length === 1);

  // Refechar (nova chave) e pagar 1 pessoa: tela pronta -> Pagar -> Confirmar.
  await admin.click(`#peExcecoes [data-pe-fechar-semana="${ana.id}"]`);
  await confirmarDialogo(admin);
  const loteRefeito = (await db('professional_settlement_batches')).find(lote => lote.professional_id === ana.id && lote.status === 'draft');
  admin.toques = 0;
  await toque(admin, `#peLista [data-pe-pagar="${ana.id}"]`);
  await admin.waitForSelector('#peConfirmar[open]');
  confere('1 pessoa: composição oficial no modal', /Comissão/.test(await admin.innerText('#peConfCorpo')));
  await toque(admin, '#peConfOk');
  await fechado(admin); await pronto(admin);
  confere('1 pessoa: envia o novo lote com seu valor revisado', pagamentos.length === 2 && loteRefeito
    && JSON.stringify(pagamentos[1].lotesRevisados) === JSON.stringify([revisaoEsperada(loteRefeito)]));
  confere('1 pessoa: <= 3 toques (abrir + pagar + confirmar)', admin.toques + 1 <= 3, String(admin.toques + 1));
  confere('1 pessoa: feedback imediato', /^Pago:/.test(await admin.innerText('#peStatus')));
  confere('1 pessoa: saldo zerado', await saldo(ana.id) === 0);

  await admin.setViewportSize({ width: 1280, height: 900 });
  confere('desktop: sem rolagem horizontal', await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  confere('desktop: tela visível', await admin.isVisible('#pagarEquipe'));
  await admin.screenshot({ path: '/tmp/hopeos-pr6-pagar-equipe-desktop.png' });
  confere('gestão: sem erros/CSP', admin.erros.length === 0, JSON.stringify(admin.erros));
  confere('gestão: zero origens externas', admin.origensExternas.length === 0, JSON.stringify(admin.origensExternas));

  } finally { await b.close(); }
  console.log('ERROS:', JSON.stringify(falhas));
  if (falhas.length) process.exitCode = 1;
})().catch(e => { console.error(e); console.log('ERROS:', JSON.stringify([...falhas, String(e.message || e)])); process.exitCode = 1; });
