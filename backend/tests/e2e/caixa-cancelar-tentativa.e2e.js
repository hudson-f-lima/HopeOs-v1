// E2E: um fechamento sem resposta passa a exigir justificativa. A pessoa cancela a tentativa, a resposta do
// cancelamento se perde, a página recarrega (IndexedDB real) e só depois da confirmação sai outro fechamento.
// O envio antigo que chega atrasado não grava. A guarda aqui é a do banco em memória; a real está em
// scripts/prova-caixa-cancelamento.mjs. Uso: node backend/tests/e2e/run-all.js caixa-cancelar-tentativa
const { chromium } = require('playwright');
const { abrirFolha } = require('./navegacao');
const WEB = process.env.E2E_WEB || 'http://127.0.0.1:5599';
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const falhas = [];
const confere = (nome, ok, extra = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${nome}${extra ? ' | ' + extra : ''}`); if (!ok) falhas.push(nome); };

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'America/Sao_Paulo', serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const erros = []; const enviados = []; let modo = 'normal'; let original = null;
  p.on('pageerror', e => erros.push(e.message));
  await p.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(e.violatedDirective)); });
  await p.route(/\/api\/caixa\/fechamentos(\/tentativa\/cancelar)?$/, async rota => {
    const r = rota.request();
    if (r.method() !== 'POST') return rota.continue();
    const cancelar = r.url().endsWith('/cancelar');
    enviados.push({ cancelar, chave: r.postDataJSON().idempotencyKey });
    if (modo === 'nao-chega') { original = { url: r.url(), headers: await r.allHeaders(), body: r.postData() }; return rota.abort('connectionreset'); }
    if (modo === 'perde') { await rota.fetch(); return rota.abort('connectionreset'); }
    return rota.continue();
  });
  await p.goto(`${WEB}/index.html?apiBase=${API}/api`); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', 'admin@dev.local'); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  const abrir = async () => { await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.click('#navDashboard'); await abrirFolha(p, 'caixa'); await p.waitForSelector('#caixaAjusteForm:visible'); };
  const card = '#caixaPendenteFechamento'; const cancelar = p.locator(card).getByRole('button', { name: 'Cancelar esta tentativa' });
  const fechar = async (contado, texto) => { await p.fill('#caixaContado', contado); await p.fill('#caixaJustificativa', texto); await p.click('#btnFecharCaixa'); await p.click('#confirm-action-ok'); };
  const mensagem = re => p.waitForFunction(s => new RegExp(s).test(document.getElementById('caixaFechamentoMsg').textContent), re.source, { timeout: 8000 });
  await abrir();

  modo = 'nao-chega';
  await fechar('1,00', ''); await p.waitForSelector(`${card}[data-estado="pendente"]`);
  confere('sem exigência de justificativa, cancelar não aparece', (await cancelar.count()) === 0);
  modo = 'normal';
  await p.click(`${card} [data-caixa-acao="retomar"]`); await cancelar.waitFor();
  confere('reenvio exige justificativa: oferece cancelar e nada foi cancelado', (await db('caixa_intencoes')).length === 0 && /Escreva a justificativa/.test(await p.textContent(card)));
  if (process.env.E2E_PRINT) await p.locator(card).screenshot({ path: process.env.E2E_PRINT });
  const alturas = await p.$$eval(`${card} button`, bs => bs.map(x => x.getBoundingClientRect().height));
  confere('três botões com nome e pelo menos 44 px, sem estourar a tela', alturas.length === 3 && alturas.every(h => h >= 43.99) && await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), alturas.join());
  confere('pendência anunciada ao leitor de tela', (await p.getAttribute(card, 'role')) === 'status');

  modo = 'perde';
  await cancelar.focus(); await p.keyboard.press('Enter');
  await p.waitForFunction(c => /Cancelamento não confirmado/.test(document.querySelector(c).textContent), card);
  confere('resposta do cancelamento perdida: continua pendente, com o foco no botão', await cancelar.evaluate(x => x === document.activeElement));
  modo = 'normal'; const antes = enviados.length;
  await p.reload(); await abrir(); await cancelar.waitFor();
  confere('recarga mantém a opção e não envia nada', enviados.length === antes);
  await fechar('1,00', 'Sobra conferida'); await mensagem(/Nada novo foi enviado/);
  confere('antes da confirmação, outro fechamento não sai', enviados.length === antes && (await db('caixa_fechamentos')).length === 0);

  await cancelar.click(); await mensagem(/cancelada: ela não será gravada/);
  confere('confirmado: cartão some e o foco vai para a justificativa', !(await p.isVisible(card)) && await p.evaluate(() => document.activeElement?.id === 'caixaJustificativa'));
  confere('cancelar não reenvia nem cria outra', enviados.filter(e => !e.cancelar).length === 2 && new Set(enviados.map(e => e.chave)).size === 1);
  const { 'content-length': _t, host: _h, ...headers } = original.headers;
  // Um suprimento zera a diferença: o envio antigo passa pela justificativa e quem o barra é a guarda.
  const suprimento = await fetch(`${API}/api/caixa/ajustes`, { method: 'POST', headers, body: JSON.stringify({ tipo: 'suprimento', valorCentavos: 100, motivo: 'Troco inicial', idempotencyKey: 'e2e-suprimento' }) });
  const atrasado = await fetch(original.url, { method: 'POST', headers, body: original.body });
  confere('o envio original, atrasado, é recusado e não grava', suprimento.status === 201 && atrasado.status === 409 && (await atrasado.json()).error.code === 'CAIXA_TENTATIVA_NAO_ACEITA' && (await db('caixa_fechamentos')).length === 0, String(atrasado.status));

  await fechar('1,00', 'Sobra conferida'); await mensagem(/Caixa fechado/);
  const linhas = await db('caixa_fechamentos');
  confere('fechamento novo, com justificativa e outra chave', linhas.length === 1 && linhas[0].idempotency_key !== enviados[0].chave && linhas[0].observacao === 'Sobra conferida');
  // Cancela a tentativa de ontem com hoje na tela: a página não pode orientar um dia e enviar outro.
  const hoje = linhas[0].data; const ontem = new Date(Date.parse(hoje + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);
  const br = d => d.split('-').reverse().join('/');
  await p.click('#caixaPeriodo [data-atalho="yesterday"]');
  modo = 'nao-chega'; await fechar('2,00', ''); await p.waitForSelector(`${card}[data-estado="pendente"]`);
  modo = 'normal'; await p.click(`${card} [data-caixa-acao="retomar"]`); await cancelar.waitFor();
  await p.click('#caixaPeriodo [data-atalho="today"]');
  await p.fill('#caixaContado', '7,00'); await p.fill('#caixaFundo', '3,00'); await p.fill('#caixaJustificativa', 'Texto de hoje');
  await cancelar.click(); await mensagem(/cancelada: ela não será gravada/);
  const ir = p.locator('#caixaFechamentoMsg').getByRole('button', { name: `Ir para ${br(ontem)}` });
  const aviso = await p.textContent('#caixaFechamentoMsg');
  confere('outro dia na tela: diz os dois dias e o foco fica na troca, não na justificativa', aviso.includes(br(ontem)) && aviso.includes(br(hoje)) && await ir.evaluate(x => x === document.activeElement));
  confere('botão de troca com 44 px e sem estourar a tela', (await ir.boundingBox()).height >= 43.99 && await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.E2E_PRINT_DIA) await p.locator('#cardCaixa').screenshot({ path: process.env.E2E_PRINT_DIA });
  const antesDaTroca = enviados.length;
  const consulta = p.waitForRequest(r => /\/api\/caixa\/fechamento\?/.test(r.url()));
  await p.keyboard.press('Enter');
  confere('a troca consulta o dia da tentativa, sem o contado digitado', new URL((await consulta).url()).search === `?data=${ontem}`);
  await mensagem(/na tela\. Informe/);
  confere('formulário vazio, foco no dinheiro contado e nada enviado', enviados.length === antesDaTroca && await p.evaluate(() => document.activeElement?.id === 'caixaContado' && !document.getElementById('caixaJustificativa').value && /^R\$\s0,00$/.test(document.getElementById('caixaContado').value) && /^R\$\s0,00$/.test(document.getElementById('caixaFundo').value)));
  await p.fill('#caixaContado', '2,00'); await p.fill('#caixaJustificativa', 'Sobra de ontem'); await p.click('#btnFecharCaixa');
  const dialogo = await p.textContent('#conflict-dialog');
  confere('diálogo final diz o dia e os valores', dialogo.includes(br(ontem)) && /R\$\s2,00 contados e fundo de troco de R\$\s0,00/.test(dialogo));
  await p.click('#confirm-action-ok'); await mensagem(/Caixa fechado/);
  confere('grava no dia da tentativa, uma vez', JSON.stringify((await db('caixa_fechamentos')).map(l => [l.data, l.observacao])) === JSON.stringify([[hoje, 'Sobra conferida'], [ontem, 'Sobra de ontem']]));
  // Limite das consultas (60 por minuto, relógio real): a tentativa fica guardada e recarregar não envia.
  modo = 'nao-chega'; await fechar('4,00', 'Sobra conferida'); await p.waitForSelector(`${card}[data-estado="pendente"]`);
  modo = 'normal';
  const { 'content-length': _c, host: _o, ...sessao } = original.headers;
  const gastos = await Promise.all(Array.from({ length: 60 }, () => fetch(`${API}/api/caixa/fechamentos/tentativa?idempotencyKey=x`, { headers: sessao })));
  const barrada = p.waitForResponse(r => /fechamentos\/tentativa\?/.test(r.url()) && r.status() === 429);
  await p.click(`${card} [data-caixa-acao="conferir"]`);
  const r429 = await barrada; await p.waitForFunction(c => /Muitas requisições seguidas/.test(document.querySelector(c).textContent), card);
  confere('consulta acima do teto: 429 com espera, e a tentativa continua pendente', gastos.some(r => r.status === 429) && /^([1-9]|[1-5]\d|60)$/.test(r429.headers()['retry-after'] || '') && (await p.getAttribute(card, 'data-estado')) === 'pendente');
  const antesDoLimite = enviados.length;
  await p.reload(); await abrir(); await p.waitForSelector(`${card}[data-estado="pendente"]`);
  confere('recarga com a consulta limitada: continua guardada e nada é enviado', enviados.length === antesDoLimite && (await db('caixa_fechamentos')).length === 2);
  await p.click(`${card} [data-caixa-acao="retomar"]`); await mensagem(/Caixa fechado/);
  confere('reenviar a mesma tentativa grava uma vez, mesmo com a consulta limitada', (await db('caixa_fechamentos')).length === 3 && enviados.at(-1).chave === enviados.at(-2).chave && !(await p.isVisible(card)));
  confere('sem erro de página nem violação de CSP', !erros.length && !(await p.evaluate(() => window.__csp.length)), JSON.stringify(erros));
  await b.close();
  if (falhas.length) { console.log(`\n${falhas.length} falha(s): ${falhas.join('; ')}`); process.exit(1); }
  console.log('\ncaixa-cancelar-tentativa: tudo certo.');
})().catch(err => { console.error(err); process.exit(1); });
