// E2E do Painel, P6 (D-109): preferências por intenção guardadas NO APARELHO (localStorage, por pessoa e salão).
// Esconder e fixar cartões, persistir ao recarregar, voltar ao padrão; "Precisa de você" nunca some; esconder não
// impede abrir a folha por atalho; outra pessoa no mesmo aparelho não herda a preferência.
// Controle negativo: o mesmo conferidor de ordem vê a ordem padrão de volta depois do "Voltar ao padrão".
// Uso: node backend/tests/e2e/run-all.js painel-preferencias
const { chromium } = require('playwright');
const BASE = process.env.E2E_BASE || 'http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api';
let falhas = 0;
const confere = (nome, ok, extra = '') => { console.log(`${ok ? 'ok ' : 'FALHOU'} ${nome}${extra ? ' — ' + extra : ''}`); if (!ok) falhas++; };

async function entrar(ctx, email) {
  const p = await ctx.newPage();
  p.errs = [];
  p.on('pageerror', e => p.errs.push(e.message));
  p.on('response', r => { if (r.status() >= 500) p.errs.push(`${r.status()} ${r.url()}`); });
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });
  await p.click('#navDashboard'); await p.waitForSelector('#painelBento'); await p.waitForTimeout(600);
  return p;
}
// Ordem da grade em qualquer lente do P1: ignora só a classe da lente; `hidden` e `bento-oculto` continuam valendo.
const ordem = p => p.$$eval('#painelBento .bento-card', cs => cs.filter(c => c.classList.contains('fora-da-lente') ? !c.classList.contains('hidden') && !c.classList.contains('bento-oculto') : getComputedStyle(c).display !== 'none').map(c => c.id));
const linha = (p, id, pref) => p.locator(`#personalizarLista [data-cartao="${id}"] input[data-pref="${pref}"]`);

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const a = await entrar(ctx, 'admin@dev.local');
  const padrao = await ordem(a);
  confere('padrão: "Precisa de você" primeiro', padrao[0] === 'bentoPrecisa' && padrao.includes('bentoAgenda') && padrao.includes('bentoClientes'), padrao.join(' '));

  await a.click('#btnPersonalizarPainel');
  await a.waitForSelector('#painelPersonalizar:not(.hidden)');
  confere('"Precisa de você": sempre visível, sem como desligar', await linha(a, 'bentoPrecisa', 'mostrar').isChecked() && await linha(a, 'bentoPrecisa', 'mostrar').isDisabled() && await linha(a, 'bentoPrecisa', 'fixar').count() === 0);
  confere('a lista só traz cartões que o papel vê', (await a.$$eval('#personalizarLista [data-cartao]', ls => ls.map(l => l.dataset.cartao))).join() === padrao.join(), 'mesma lista da grade');

  // M28.2: o Raio-X híbrido nasce OFF, sem nova rota e sem substituir os cartões padrão.
  confere('prévia Raio-X OFF no primeiro acesso', await a.locator('#prefRaioHibrido').count() === 1 && !await a.locator('#prefRaioHibrido').isChecked() && await a.locator('#painelRaioHibrido').count() === 0);
  await a.locator('#prefRaioHibrido').check();
  await a.click('#lenteFinanceiro');
  await a.waitForSelector('#painelRaioHibrido [data-raio-intento="Financeiro"]');
  const intentos = await a.$$eval('#painelRaioHibrido [data-raio-intento]', ns => ns.map(n => n.dataset.raioIntento));
  confere('seis intenções da prévia', intentos.join('|') === 'Financeiro|Clientes|Pessoas|Capacidade|Assinaturas|Estoque');
  confere('fonte estoque não comprovada fica indisponível', await a.locator('[data-raio-intento="Estoque"] .bento-valor').textContent() === '—');
  confere('prévia não cria overflow em 390px', await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  confere('prévia mantém alvos de toque', await a.$$eval('#painelRaioHibrido button', ns => ns.every(n => n.getBoundingClientRect().height >= 44 && n.getBoundingClientRect().width >= 44)));
  await a.locator('[data-raio-intento="Capacidade"]').click(); await a.waitForSelector('#folhaAgenda:not(.hidden)');
  await a.evaluate(async () => (await import('./js/ui/painelBento.js')).fecharFolhas());
  await a.waitForFunction(() => document.activeElement?.dataset.raioIntento === 'Capacidade');
  confere('detalhe reutiliza a folha Agenda e devolve foco', await a.evaluate(() => document.activeElement?.dataset.raioIntento === 'Capacidade'));
  await ctx.setOffline(true);
  await a.waitForFunction(() => [...document.querySelectorAll('#painelRaioHibrido .bento-valor')].every(n=>n.textContent==='—'));
  confere('offline: não apresenta números anteriores como atuais', await a.$$eval('#painelRaioHibrido .bento-valor', ns=>ns.every(n=>n.textContent==='—')));
  await ctx.setOffline(false);
  await a.click('#lenteHoje');
  await a.locator('#prefRaioHibrido').uncheck();
  confere('desligar prévia remove a árvore nova', await a.locator('#painelRaioHibrido').count() === 0);


  await linha(a, 'bentoAgenda', 'mostrar').uncheck();
  await linha(a, 'bentoClientes', 'fixar').check();
  const depois = await ordem(a);
  confere('esconder: Agenda some da grade', !depois.includes('bentoAgenda'), depois.join(' '));
  confere('fixar: Clientes logo depois de "Precisa de você"', depois[0] === 'bentoPrecisa' && depois[1] === 'bentoClientes', depois.join(' '));
  confere('aviso "guardada neste aparelho"', /neste aparelho/.test(await a.textContent('#personalizarMsg')));
  const chaves = await a.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('hopeos.painel.preferencias.v1:')));
  confere('guardado por pessoa e salão (chave com o id do usuário)', chaves.length === 1 && chaves[0].split(':').length === 3, chaves.join());

  // Esconder não bloqueia atalho: a folha da Agenda ainda abre por código (como os atalhos do Precisa de você).
  const abriu = await a.evaluate(async () => { const m = await import('./js/ui/painelBento.js'); return m.abrirFolha('folhaAgenda'); });
  confere('cartão escondido ainda abre a folha por atalho', abriu === true && await a.isVisible('#folhaAgenda'));
  await a.keyboard.press('Escape'); await a.evaluate(async () => { const m = await import('./js/ui/painelBento.js'); m.fecharFolhas(); });

  // Persiste ao recarregar.
  await a.reload(); await a.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });
  await a.click('#navDashboard'); await a.waitForTimeout(800);
  const recarregado = await ordem(a);
  confere('recarregar mantém a preferência', !recarregado.includes('bentoAgenda') && recarregado[1] === 'bentoClientes', recarregado.join(' '));

  // Outra pessoa no MESMO aparelho começa do padrão: um contexto novo com o localStorage deste aparelho
  // (só a chave de preferências do admin; a sessão dele fica de fora) e a recepção entrando.
  const estado = await ctx.storageState();
  estado.origins = estado.origins.map(o => ({ ...o, localStorage: o.localStorage.filter(x => x.name.startsWith('hopeos.painel.preferencias.v1:')) }));
  const ctx2 = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, storageState: estado });
  const r = await entrar(ctx2, 'recepcao@dev.local');
  confere('a chave do admin está no aparelho', (await r.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('hopeos.painel.preferencias.v1:')).length)) >= 1);
  const daRecepcao = await ordem(r);
  confere('outra pessoa no mesmo aparelho não herda (recepção vê a Agenda)', daRecepcao.includes('bentoAgenda'), daRecepcao.join(' '));
  await r.click('#btnPersonalizarPainel');
  confere('recepção não recebe prévia financeira nem controle', await r.locator('#prefRaioHibrido').count() === 0 && await r.locator('#painelRaioHibrido').count() === 0);
  await r.close();

  // Voltar ao padrão (controle negativo do conferidor de ordem).
  await a.click('#btnPersonalizarPainel'); await a.waitForSelector('#painelPersonalizar:not(.hidden)');
  await a.click('#btnRestaurarPainel');
  const restaurado = await ordem(a);
  confere('"Voltar ao padrão" devolve a ordem e os cartões padrão', restaurado.join() === padrao.join(), restaurado.join(' '));
  confere('sem rolagem horizontal em 390px', await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const alturaBotao = (await a.locator('#btnPersonalizarPainel').boundingBox()).height;
  confere('botão com alvo de toque de 44px', alturaBotao >= 44, String(alturaBotao));
  confere('sem erro de página', a.errs.length === 0, a.errs.join(' | '));

  await b.close();
  console.log(falhas ? `\n${falhas} falha(s)` : '\nPainel preferências E2E: tudo ok');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
