// E2E (Playwright/Chromium, CSP de produção) do caixa por período (D-155): abrir, retirar, desfazer, fechar, reabrir e a trava da comanda.
// Roteiro: 1) antes da primeira abertura a tela de um dia continua inteira; 2) recepção abre, confere, fecha às cegas e não vê o esperado;
// 3) comanda com o caixa fechado oferece abrir ali e fecha com a mesma chave; 4) resposta perdida ao fechar não grava duas vezes;
// 5) gestão vê o esperado e reabre; 6) dois aparelhos; 7) alvos de 44px e largura em 320, 360 e 430.
// Uso: node backend/tests/e2e/run-all.js caixa-gaveta
const { chromium } = require('playwright');
const { abrirFolha, fecharFolhas } = require('./navegacao');
const { escolherCliente, adicionarItem, escolherForma } = require('./montar-comanda');
const { autorizacaoAdmin } = require('./sessao-fixture');
const API = 'http://127.0.0.1:3399';
const APP = `http://127.0.0.1:5599/index.html?apiBase=${API}/api`;
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe !== '' ? ' | ' + detalhe : ''}`); if (!ok) falhas.push(rotulo); };
const texto = async (p, s) => String(await p.locator(s).first().innerText()).replace(/\s+/g, ' ').trim();
const ESPERADOS = new Set(['409 /api/checkout/close']);

async function entrar(b, email, width = 390) {
  const ctx = await b.newContext({ viewport: { width, height: 844 } });
  await ctx.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI || '(inline)'}`)); });
  const p = await ctx.newPage();
  p.setDefaultTimeout(10000);
  p.erros = []; p.atuais = [];
  p.on('pageerror', e => p.erros.push(e.message));
  p.on('response', async r => {
    const u = new URL(r.url());
    if (r.status() >= 400 && !ESPERADOS.has(`${r.status()} ${u.pathname}`) && !(p.tolera && p.tolera.test(u.pathname))) p.erros.push(`${r.status()} ${u.pathname}`);
    if (u.pathname.startsWith('/api/caixa/')) try { p.atuais.push(await r.text()); } catch (_) { /* sem corpo */ }
  });
  await p.goto(APP); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });
  return p;
}
const caixa = async p => { await p.click('#navDashboard'); await abrirFolha(p, 'caixa'); await p.waitForSelector('#gaveta > *'); };
const contar = async (p, centavos, campo = '#gvCont') => { await p.click(campo); await p.keyboard.type(String(centavos)); };
const sairDaJanela = p => p.waitForSelector('#dlgGaveta[open]', { state: 'hidden' });
const medidas = (p, raiz) => p.evaluate(r => ({
  largura: document.documentElement.scrollWidth - innerWidth,
  pequenos: [...document.querySelectorAll(`${r} button, ${r} input`)].filter(e => e.offsetParent).map(e => [e.id || e.innerText, e.getBoundingClientRect()]).filter(([, q]) => q.height < 44 || q.width < 44).map(([n, q]) => `${n} ${Math.round(q.width)}x${Math.round(q.height)}`),
  estouro: [...document.querySelectorAll(`${r} *`)].filter(e => e.offsetParent && e.getBoundingClientRect().right > innerWidth + 1).length
}), raiz);
const mede = async (p, nome, raiz) => { const m = await medidas(p, raiz); confere(`${nome}: alvos de 44px e sem rolagem lateral`, m.largura <= 0 && !m.pequenos.length && !m.estouro, JSON.stringify(m)); };
async function montarCorte(p) {
  await p.click('#navCheckout');
  await p.click('#btnNovaComanda');
  await escolherCliente(p, 'Cliente Teste');
  await adicionarItem(p, 'Corte', 'Ana');
  await escolherForma(p, 'dinheiro');
}

(async () => {
  await fetch(`${API}/api/formas-pagamento`, { method: 'POST', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: JSON.stringify({ code: 'dinheiro', label: 'Dinheiro' }) });
  const b = await chromium.launch();
  const r = await entrar(b, 'recepcao@dev.local');

  // 1) Nunca aberto
  await caixa(r);
  confere('antes da primeira abertura a tela de um dia continua', await r.isVisible('#btnFecharCaixa') && await r.isVisible('#gvAbrirOutro'));
  await mede(r, 'nunca aberto', '#gaveta');

  // 2) Abrir com valor contado por cédula
  await r.click('#gvAbrirOutro');
  confere('sem valor não abre', await r.isDisabled('#gvEnviar'));
  await r.click('#gvPorCedula'); await r.fill('#gvCed100', '1'); await r.fill('#gvCed50', '1');
  confere('soma por cédula', /Abrir com R\$ 150,00/.test(await texto(r, '#gvEnviar')), await texto(r, '#gvEnviar'));
  await mede(r, 'abrir por cédula', '#dlgGaveta');
  await r.click('#gvEnviar'); await sairDaJanela(r);
  await r.waitForSelector('#gvSituacao[data-situacao="aberto"]');
  confere('abriu com o fundo contado', /Fundo contado na abertura: R\$ 150,00/.test(await texto(r, '#gaveta')) && (await db('caixa_periodos')).length === 1);
  confere('aberto: a tela de um dia sai para a recepção', !(await r.isVisible('#btnFecharCaixa')) && !(await r.isVisible('#caixaResultado')));
  await mede(r, 'aberto', '#gaveta');

  // Comanda em dinheiro com o caixa aberto: 60,00
  await fecharFolhas(r);
  await montarCorte(r);
  await r.click('#btnFechar:not([disabled])'); await r.waitForSelector('#cardResultado:not(.hidden)');
  confere('comanda grava em qual caixa entrou', (await db('comandos'))[0].caixa_periodo_id === (await db('caixa_periodos'))[0].id);

  // Retirar e desfazer
  await caixa(r);
  await r.click('#gvRetirar'); await contar(r, 2000);
  await r.click('[data-gv="motivo"][data-v="Compra"]');
  confere('compra pede o que foi comprado', await r.isDisabled('#gvEnviar') && await r.inputValue('#gvCont') === 'R$ 20,00', await r.inputValue('#gvCont'));
  await r.fill('#gvTexto', 'café <b>e</b> copos'); await mede(r, 'retirar', '#dlgGaveta');
  await r.click('#gvEnviar'); await sairDaJanela(r);
  await r.waitForSelector('#gaveta [data-tipo="retirada"]');
  confere('motivo aparece como texto', /Compra: café <b>e<\/b> copos/.test(await texto(r, '#gaveta [data-tipo="retirada"]')));
  await r.click('#gaveta [data-tipo="retirada"]'); await r.click('#gvEnviar'); await sairDaJanela(r);
  await r.waitForSelector('#gaveta [data-tipo="desfeito"]');
  confere('desfazer grava o inverso e mantém o original', (await db('caixa_ajustes')).length === 2 && /Desfeita/.test(await texto(r, '#gaveta [data-tipo="retirada"]')));

  // Conferir e fechar às cegas: esperado 210,00
  await r.click('#gvConferir'); await contar(r, 21000); await r.click('#gvEnviar'); await sairDaJanela(r);
  confere('conferir não fecha', (await db('caixa_contagens')).length === 1 && !(await db('caixa_periodos'))[0].fechado_em);
  await r.click('#gvFechar'); await contar(r, 20000); await mede(r, 'fechar', '#dlgGaveta');
  confere('diz quanto sai e para onde', /Saem R\$ 50,00 para/.test(await texto(r, '#gvSaida')), await texto(r, '#gvSaida'));
  await r.click('#gvEnviar'); await r.waitForSelector('#gvNaoBateu');
  const cega = await texto(r, '#dlgGaveta');
  confere('não bateu: conta de novo sem ver valores', /Conte de novo/.test(cega) && !/210|10,00/.test(cega), cega);
  await contar(r, 20000); await r.click('#gvEnviar');
  await r.waitForFunction(() => document.getElementById('dlgGavetaTitulo')?.textContent === 'Ainda não bateu');
  confere('segunda diferença pede motivo', await r.isDisabled('#gvEnviar') && !/210|10,00/.test(await texto(r, '#dlgGaveta')));
  confere('antes de fechar nenhuma resposta trouxe o esperado', r.atuais.length > 5 && !r.atuais.some(t => /esperadoCentavos|diferencaCentavos|foraDaGaveta/.test(t)));
  await r.click('[data-gv="motivo"][data-v="Troco errado"]'); await r.click('#gvEnviar');
  await r.waitForSelector('#gvFeito');
  confere('fechou: agora mostra a diferença', /Faltaram R\$ 10,00/.test(await texto(r, '#gvFeito')) && /Primeira contagem/.test(await texto(r, '#gvResumo')) === false, await texto(r, '#gvResumo'));
  await mede(r, 'fechado', '#dlgGaveta');
  await r.click('#gvPronto');
  const f = (await db('caixa_fechamentos'))[0];
  confere('fechamento gravado uma vez', (await db('caixa_fechamentos')).length === 1 && f.esperado_dinheiro_centavos === 21000 && f.fica_centavos === 15000 && f.destino === 'cofre' && f.observacao === 'Troco errado', JSON.stringify([f.esperado_dinheiro_centavos, f.fica_centavos, f.destino, f.observacao]));
  await r.click('#gvUltimo'); confere('recepção não reabre', !(await r.isVisible('#gvReabrir')) && /Só a gestão reabre/.test(await texto(r, '#dlgGaveta')));
  await r.click('#dlgGaveta [data-gv="sair"]');

  // 3) Comanda com o caixa fechado
  await fecharFolhas(r);
  confere('cartão do Painel diz Fechado e quanto ficou', /Fechado/.test(await texto(r, '#bentoCaixa')) && /150,00/.test(await texto(r, '#bentoCaixa')), await texto(r, '#bentoCaixa'));
  await montarCorte(r);
  await r.waitForSelector('#coCaixaFechado:not(.hidden)');
  confere('comanda avisa antes e troca o botão de fechar pelo de abrir', !(await r.isVisible('#btnFechar')) && /contei R\$ 150,00/.test(await texto(r, '#coAbrirCerto')), await texto(r, '#coActionBar'));
  await mede(r, 'comanda com caixa fechado', '#coActionBar');
  await r.click('#coAbrirCerto');
  await r.click('#btnFechar:not([disabled])'); await r.waitForSelector('#cardResultado:not(.hidden)');
  confere('abre ali e a comanda fecha com mais um toque', (await db('comandos')).length === 2 && (await db('caixa_periodos')).length === 2);

  // Outro aparelho fecha o caixa com a comanda já na tela: o servidor recusa e a mesma comanda segue
  await r.click('#btnSairDaComanda'); await montarCorte(r); await r.waitForSelector('#btnFechar:not([disabled])');
  const a = await entrar(b, 'admin@dev.local');
  await caixa(a);
  confere('gestão vê o esperado', await a.getAttribute('#gvEsperado', 'data-centavos') === '21000', await texto(a, '#gaveta'));
  confere('gestão mantém o relatório por dia, sem o fechar do dia', await a.isVisible('#caixaPeriodo') && !(await a.isVisible('#btnFecharCaixa')) && !(await a.isVisible('#caixaEsperado')));
  await a.click('#gvFechar'); await contar(a, 21000);
  // 4) A resposta do fechamento se perde depois de gravar
  let envios = 0;
  await a.route('**/api/caixa/periodos/*/fechamento', async rota => { envios += 1; if (envios === 1) { await rota.fetch(); await rota.abort(); } else await rota.continue(); });
  await a.route('**/api/caixa/atual', rota => (envios === 1 ? rota.abort() : rota.continue()));
  await a.click('#gvEnviar'); await a.waitForSelector('#gvDuvida');
  confere('resposta perdida: diz que não sabe e trava um novo fechamento', await a.isDisabled('#gvFechar'));
  await a.click('#gvDuvida button'); await a.waitForSelector('#gvFeito');
  confere('conferir agora mostra o que já estava gravado, uma vez só', envios === 2 && (await db('caixa_fechamentos')).length === 2 && /Bateu/.test(await texto(a, '#gvFeito')));
  await a.click('#gvPronto');

  await r.click('#btnFechar'); await r.waitForSelector('#dlgGaveta[open]');
  confere('recusa por caixa fechado abre a janela e não grava', (await db('comandos')).length === 2 && /O caixa está fechado/.test(await texto(r, '#dlgGavetaTitulo')));
  // 6) Dois aparelhos: a gestão abre primeiro
  await a.click('#gvAbrirCerto'); await a.waitForSelector('#gvSituacao[data-situacao="aberto"]');
  r.tolera = /caixa\/periodos$/;
  await r.click('#dlgAbrirCerto'); await sairDaJanela(r);
  await r.waitForFunction(() => /em outro aparelho/.test(document.getElementById('toast-container').textContent));
  confere('dois aparelhos: o segundo toque não abre outro', (await db('caixa_periodos')).length === 3);
  await r.click('#btnFechar:not([disabled])'); await r.waitForSelector('#cardResultado:not(.hidden)');
  confere('a comanda recusada fecha depois, uma vez', (await db('comandos')).length === 3);

  // 5) Reabrir é da gestão
  await a.click('#gvFechar'); await contar(a, 1); await a.click('#gvEnviar'); await a.waitForSelector('#gvNaoBateu');
  confere('gestão vê quanto deveria ter', /Deveria ter R\$ 210,00/.test(await texto(a, '#gvNaoBateu')), await texto(a, '#gvNaoBateu'));
  await contar(a, 21000); await a.click('#dlgGaveta [data-gv="fica"][data-v="tudo"]'); await a.click('#gvEnviar'); await a.waitForSelector('#gvFeito'); await a.click('#gvPronto');
  await a.click('#gvUltimo'); await a.click('#gvReabrir'); await a.click('[data-gv="motivo"][data-v="Fechei antes da hora"]'); await mede(a, 'reabrir', '#dlgGaveta');
  await a.click('#gvEnviar'); await sairDaJanela(a); await a.waitForSelector('#gvSituacao[data-situacao="aberto"]');
  confere('reabriu o mesmo caixa, com registro', (await db('caixa_reaberturas')).length === 1 && /Caixa reaberto/.test(await texto(a, '#gaveta')) && await a.getAttribute('#gvEsperado', 'data-centavos') === '21000');

  for (const largura of [320, 360, 430]) {
    await a.setViewportSize({ width: largura, height: 740 }); await mede(a, `${largura}px, gestão`, '#gaveta');
    await a.click('#gvFechar'); await contar(a, 21000); await mede(a, `${largura}px, fechar`, '#dlgGaveta'); await a.click('#dlgGaveta [data-gv="sair"]'); await sairDaJanela(a);
  }
  if (process.env.E2E_FOTOS) { await a.setViewportSize({ width: 390, height: 844 }); await a.screenshot({ path: `${process.env.E2E_FOTOS}/gestao.png` }); await r.screenshot({ path: `${process.env.E2E_FOTOS}/recepcao.png` }); }
  for (const [nome, p] of [['recepção', r], ['gestão', a]]) confere(`${nome}: sem erro de página, resposta inesperada nem violação de CSP`, !p.erros.length && !(await p.evaluate(() => window.__csp.length)), JSON.stringify(p.erros));
  await b.close();
  if (falhas.length) { console.log(`\n${falhas.length} falha(s): ${falhas.join('; ')}`); process.exit(1); }
  console.log('\ncaixa-gaveta: tudo certo.');
})().catch(err => { console.error(err); process.exit(1); });
