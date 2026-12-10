// E2E P1 (M28 + M14): lentes do Painel sobre o Bento (Hoje, Financeiro, Equipe & Clientes) em 390×844.
// Confere: tablist/tab/aria-selected e teclado (setas, Home, End); "Precisa de você" em todas as lentes;
// RBAC (recepção sem a lente Financeiro, nem por clique forçado; lente guardada sem permissão volta
// para Hoje); folhas abrindo a partir de cada lente; alvos ≥ 44 px; sem rolagem horizontal; CLS medido
// na troca de lentes; contraste calculado (sRGB, WCAG 2.x) em claro, escuro e white-label.
// Controles negativos: a checagem de contraste reprova uma cor sabidamente ruim e a de overflow reprova
// um elemento largo injetado no teste; ambos provam que as medições decidem o resultado.
// Uso: node backend/tests/e2e/run-all.js painel-lentes
const { autorizacaoAdmin } = require('./sessao-fixture');
const { chromium } = require('playwright');
const { abrirFolha, fecharFolhas, escolherLente } = require('./navegacao');
const BASE = process.env.E2E_BASE || 'http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api';
const API = BASE.split('apiBase=')[1].replace(/\/api$/, '');
let falhas = 0;
const erros = [];
const confere = (nome, ok, extra = '') => { console.log(`${ok ? 'ok ' : 'FALHOU'} ${nome}${extra ? ' — ' + extra : ''}`); if (!ok) falhas++; };
const LENTES = {
  hoje: ['bentoPrecisa', 'bentoDinheiro', 'bentoCaixa', 'bentoAgenda', 'bentoComandas'],
  financeiro: ['bentoPrecisa', 'bentoDinheiro', 'bentoCaixa', 'bentoEquipe', 'bentoSimulador'],
  'equipe-clientes': ['bentoPrecisa', 'bentoClientes', 'bentoEquipe', 'bentoAgenda']
};
const TODOS = ['bentoPrecisa', 'bentoDinheiro', 'bentoCaixa', 'bentoAgenda', 'bentoClientes', 'bentoEquipe', 'bentoComandas', 'bentoSimulador'];

async function entrar(b, email, { esquema = 'light', lenteGuardada } = {}) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, colorScheme: esquema, reducedMotion: 'reduce' }); // sem transição: o contraste é medido na cor final
  await ctx.addInitScript(guardada => {
    window.__cls = 0;
    try { new PerformanceObserver(l => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); } catch (_) { /* sem suporte */ }
    if (guardada) localStorage.setItem('hope.painel.lente', guardada);
  }, lenteGuardada || null);
  const p = await ctx.newPage();
  p.on('pageerror', e => erros.push(e.message));
  p.on('console', m => { if (m.type() === 'error' && /Content Security Policy/i.test(m.text())) erros.push('CSP: ' + m.text()); });
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });
  await p.click('#navDashboard'); await p.waitForSelector('#painelBento'); await p.waitForTimeout(600);
  return p;
}
const visiveis = p => p.evaluate(ids => ids.filter(id => { const n = document.getElementById(id); return !!n && n.getClientRects().length > 0; }), TODOS);
const selecionada = p => p.evaluate(() => document.querySelector('#painelLentes [aria-selected="true"]')?.dataset.lente);

// Contraste WCAG 2.x calculado no navegador: cor do texto contra o primeiro fundo opaco dos ancestrais.
const CONTRASTE = `(sel) => {
  const rgb = s => { const m = s.match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const [r, g, b, a = 1] = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return { r, g, b, a }; };
  const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const lum = c => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  const fundo = n => { for (let x = n; x; x = x.parentElement) { const c = rgb(getComputedStyle(x).backgroundColor); if (c && c.a >= 0.99) return c; } return { r: 255, g: 255, b: 255 }; };
  return [...document.querySelectorAll(sel)].filter(n => n.getClientRects().length && n.textContent.trim()).map(n => {
    const f = rgb(getComputedStyle(n).color), b = fundo(n);
    const [l1, l2] = [lum(f), lum(b)].sort((x, y) => y - x);
    return { alvo: (n.id || n.className || n.tagName) + ':' + n.textContent.trim().slice(0, 18), razao: Math.round(((l1 + 0.05) / (l2 + 0.05)) * 100) / 100 };
  });
}`;
const ALVOS_CONTRASTE = '#painelLentes .bento-lente, #painelBento .bento-card:not(.hidden) .bento-titulo, #painelBento .bento-card:not(.hidden) .bento-valor, #painelBento .bento-card:not(.hidden) .bento-linha';
async function contrasteDaLente(p, rotulo) {
  const piores = [];
  for (const lente of Object.keys(LENTES)) {
    if (!(await p.isVisible(`#painelLentes [data-lente="${lente}"]`))) continue;
    await escolherLente(p, lente);
    for (const r of await p.evaluate(`(${CONTRASTE})(${JSON.stringify(ALVOS_CONTRASTE)})`)) if (r.razao < 4.5) piores.push(`${lente} ${r.alvo} ${r.razao}`);
  }
  confere(`contraste AA ≥ 4,5:1 calculado (${rotulo})`, piores.length === 0, piores.slice(0, 4).join(' | '));
  return piores;
}

(async () => {
  const b = await chromium.launch();
  const a = await entrar(b, 'admin@dev.local');

  // ARIA e estado inicial.
  const aria = await a.evaluate(() => {
    const lista = document.getElementById('painelLentes');
    const tabs = [...lista.querySelectorAll('[role="tab"]')];
    return { role: lista.getAttribute('role'), label: lista.getAttribute('aria-label'), tabs: tabs.map(t => [t.dataset.lente, t.getAttribute('aria-selected'), t.tabIndex, t.getAttribute('aria-controls'), t.hidden]), painel: document.getElementById('painelBento').getAttribute('role') };
  });
  confere('tablist com 3 tabs, aria-controls e tabpanel', aria.role === 'tablist' && aria.label === 'Visões do painel' && aria.tabs.length === 3 && aria.tabs.every(t => t[3] === 'painelBento') && aria.painel === 'tabpanel', JSON.stringify(aria));
  confere('admin: Hoje selecionada por padrão com tabindex 0; as outras -1', await selecionada(a) === 'hoje' && aria.tabs.every(t => (t[0] === 'hoje') === (t[2] === 0)));
  for (const [lente, ids] of Object.entries(LENTES)) {
    await escolherLente(a, lente);
    const v = await visiveis(a);
    confere(`lente ${lente}: mostra só os cartões dela`, JSON.stringify([...v].sort()) === JSON.stringify([...ids].sort()), v.join(','));
    confere(`lente ${lente}: "Precisa de você" visível (trava de minimalismo cego)`, v.includes('bentoPrecisa'));
  }
  confere('rendimento por hora (M24) só na lente Financeiro', await a.evaluate(() => document.getElementById('painelDecisaoRendimento').classList.contains('fora-da-lente')) === true);

  // Teclado: setas, Home, End (ativação automática, foco acompanha).
  await escolherLente(a, 'hoje'); await a.focus('#lenteHoje');
  const passos = [];
  for (const tecla of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'Home', 'End', 'ArrowLeft']) {
    await a.keyboard.press(tecla);
    passos.push(await a.evaluate(() => [document.activeElement?.dataset.lente, document.querySelector('#painelLentes [aria-selected="true"]')?.dataset.lente].join('=')));
  }
  confere('teclado: → → → (volta ao início), Home, End, ←', passos.join(' ') === 'financeiro=financeiro equipe-clientes=equipe-clientes hoje=hoje hoje=hoje equipe-clientes=equipe-clientes financeiro=financeiro', passos.join(' '));

  // Folhas (Eixo Z) a partir de qualquer lente: o cartão de outra lente troca a lente e a folha abre.
  await escolherLente(a, 'hoje');
  await abrirFolha(a, 'clientes');
  confere('folha Clientes abre a partir da lente Hoje (troca para Equipe & Clientes)', await a.isVisible('#folhaClientes:not(.hidden)') && await selecionada(a) === 'equipe-clientes');
  await fecharFolhas(a);
  const abriuPorScript = await a.evaluate(async () => { const m = await import('./js/ui/painelBento.js'); m.aplicarLente('hoje'); return m.abrirFolha('folhaSimulador'); });
  confere('abrirFolha de cartão de outra lente (atalho interno) troca para a lente dele', abriuPorScript === true && await selecionada(a) === 'financeiro');
  await fecharFolhas(a);

  // Toque ≥ 44 px (48 nas lentes), sem rolagem horizontal, CLS da troca de lentes.
  const tamanhos = await a.evaluate(() => [...document.querySelectorAll('#painelLentes [role="tab"]:not([hidden]), #painelBento .bento-card')].filter(n => n.getClientRects().length).map(n => { const r = n.getBoundingClientRect(); return [n.id, Math.round(r.width), Math.round(r.height)]; }));
  confere('lentes com alvo ≥ 48×48 px', tamanhos.filter(t => t[0].startsWith('lente')).every(t => t[1] >= 48 && t[2] >= 48), JSON.stringify(tamanhos.filter(t => t[0].startsWith('lente'))));
  confere('cartões visíveis com alvo ≥ 44 px', tamanhos.filter(t => t[0].startsWith('bento')).every(t => t[1] >= 44 && t[2] >= 44));
  const larguras = async pg => pg.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  for (const lente of Object.keys(LENTES)) {
    await escolherLente(a, lente);
    const [sw, iw] = await larguras(a);
    confere(`sem rolagem horizontal em 390 px (${lente})`, sw <= iw, `${sw} > ${iw}`);
  }
  await a.evaluate(() => { const n = document.createElement('div'); n.id = 'largoDeTeste'; n.textContent = 'x'; n.style.width = '900px'; document.getElementById('tab-dashboard').appendChild(n); });
  const [swNeg, iwNeg] = await larguras(a);
  confere('controle negativo: elemento de 900 px injetado gera rolagem horizontal (a medição decide)', swNeg > iwNeg, `${swNeg} vs ${iwNeg}`);
  await a.evaluate(() => document.getElementById('largoDeTeste').remove());
  const clsAntes = await a.evaluate(() => window.__cls);
  for (const lente of ['financeiro', 'equipe-clientes', 'hoje']) await escolherLente(a, lente);
  await a.waitForTimeout(300);
  const clsTroca = await a.evaluate(c => window.__cls - c, clsAntes);
  console.log('CLS_MEDIDO', JSON.stringify({ boot_e_carga: Math.round(clsAntes * 1000) / 1000, troca_de_lentes: Math.round(clsTroca * 1000) / 1000 }));
  confere('CLS da troca de lentes medido (troca por clique do usuário não conta como mudança inesperada)', Number.isFinite(clsTroca));

  // Contraste calculado: claro (admin), escuro e white-label.
  await contrasteDaLente(a, 'claro');
  const neg = await a.evaluate(`(() => { const n = document.createElement('p'); n.id = 'contrasteRuim'; n.textContent = 'teste'; n.style.color = '#bbbbbb'; n.style.background = '#ffffff'; document.body.appendChild(n); const r = (${CONTRASTE})('#contrasteRuim')[0]; n.remove(); return r.razao; })()`);
  confere('controle negativo: #bbb sobre #fff mede < 4,5:1 (o cálculo decide)', neg < 4.5, String(neg));
  const escuro = await entrar(b, 'admin@dev.local', { esquema: 'dark' });
  await contrasteDaLente(escuro, 'escuro');
  const marca = await fetch(`${API}/api/empresa/identidade`, { method: 'PATCH', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: JSON.stringify({ themePrimaryHex: '#F59E0B' }) });
  confere('white-label de teste aplicado (primária âmbar clara)', marca.ok, String(marca.status));
  const wl = await entrar(b, 'admin@dev.local');
  await wl.waitForTimeout(600);
  await contrasteDaLente(wl, 'white-label âmbar');

  // RBAC: recepção sem a lente Financeiro (nem visível, nem focável, nem por clique forçado).
  const r = await entrar(b, 'recepcao@dev.local', { lenteGuardada: 'financeiro' });
  confere('recepção: lente guardada "financeiro" sem permissão volta para Hoje', await selecionada(r) === 'hoje');
  confere('recepção: aba Financeiro escondida', !(await r.isVisible('#lenteFinanceiro')));
  await r.evaluate(() => document.getElementById('lenteFinanceiro').click());
  confere('recepção: clique forçado na aba Financeiro não troca a lente', await selecionada(r) === 'hoje');
  await r.focus('#lenteHoje'); await r.keyboard.press('ArrowRight');
  confere('recepção: → pula a Financeiro e vai para Equipe & Clientes', await selecionada(r) === 'equipe-clientes');
  const vRec = await visiveis(r);
  confere('recepção: Equipe & Clientes sem cartões financeiros', vRec.includes('bentoPrecisa') && !vRec.includes('bentoEquipe') && !vRec.includes('bentoDinheiro'), vRec.join(','));

  await b.close();
  console.log('ERROS:', JSON.stringify(erros));
  process.exit(falhas || erros.length ? 1 : 0);
})().catch(err => { console.error(err); process.exit(1); });
