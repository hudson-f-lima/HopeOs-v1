// E2E do Painel, P1 (D-102): bloco "Realizado × meta acumulada" na folha Dinheiro.
// Dados reais do dev-memory-api: comandas fechadas hoje (checkout com sessão de administrador) e metas do mês semeadas.
// Para os casos que o seed não alcança (sem meta, conciliação torta, texto com HTML), a mesma rota respondida
// com números controlados. A recepção não chama /cockpit/dinheiro. O bloco só carrega quando a folha abre.
// Controle negativo: o conferidor dos números da tela reprova quando a rota manda outro realizado.
// Uso: node backend/tests/e2e/run-all.js painel-dinheiro   (E2E_SHOT_DIR=pasta guarda as capturas)
const { autorizacaoAdmin } = require('./sessao-fixture');
const path = require('path');
const { chromium } = require('playwright');
const { abrirFolha, fecharFolhas } = require('./navegacao');
const BASE = process.env.E2E_BASE || 'http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api';
const API = BASE.split('apiBase=')[1].replace(/\/api$/, '');
const SHOTS = process.env.E2E_SHOT_DIR;
let falhas = 0;
const confere = (nome, ok, extra = '') => { console.log(`${ok ? 'ok ' : 'FALHOU'} ${nome}${extra ? ' — ' + extra : ''}`); if (!ok) falhas++; };
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const preparar = async (p, body) => fetch(`${API}/api${p}`, { method: 'POST', headers: { authorization: await autorizacaoAdmin(API), 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const hojeSP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const brl = c => (c < 0 ? '-' : '') + 'R$ ' + (Math.abs(c) / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const digitos = t => String(t).replace(/\D/g, '');
const norm = t => String(t).replace(/\s+/g, ' ').replace(/ /g, ' ').trim();

async function entrar(b, email, { rota } = {}) {
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 })).newPage();
  p.errs = []; p.pedidos = [];
  p.on('pageerror', e => p.errs.push(e.message));
  p.on('response', r => { if (r.status() >= 400) p.errs.push(`${r.status()} ${r.url()}`); });
  p.on('request', r => p.pedidos.push(new URL(r.url()).pathname));
  if (rota) await p.route('**/api/cockpit/dinheiro*', rota);
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(500);
  return p;
}
// Abre a folha Dinheiro e devolve o JSON que a rota mandou (o que a tela recebeu).
async function abrirDinheiro(p) {
  await p.click('#navDashboard');
  await p.waitForSelector('#painelBento');
  await p.waitForTimeout(800);
  const antes = p.pedidos.filter(x => x === '/api/cockpit/dinheiro').length;
  const resposta = p.waitForResponse(r => new URL(r.url()).pathname === '/api/cockpit/dinheiro', { timeout: 15000 });
  await abrirFolha(p, 'dinheiro');
  const dados = (await (await resposta).json()).data;
  await p.waitForSelector('#dinheiroMesCorpo .comp-total', { timeout: 8000 });
  return { dados, antes };
}
const rotaCom = mutar => async route => {
  const r = await route.fetch(); const j = await r.json(); mutar(j.data); await route.fulfill({ response: r, json: j });
};

(async () => {
  // ---- Preparo: duas comandas hoje e metas do mês ----
  const servicos = await db('servicos'); const profs = await db('profissionais');
  const corte = servicos.find(s => s.nome === 'Corte'); const barba = servicos.find(s => s.nome === 'Barba');
  const ana = profs.find(x => x.nome === 'Ana'); const bruno = profs.find(x => x.nome === 'Bruno');
  const c1 = await preparar('/checkout/close', { data: hojeSP, idempotencyKey: 'e2e-din-1', itens: [{ tipo: 'servico', servicoId: barba.id, profissionalId: ana.id }], payments: [{ formaCode: 'pix', valorCentavos: 4000 }] });
  const c2 = await preparar('/checkout/close', { data: hojeSP, idempotencyKey: 'e2e-din-2', itens: [{ tipo: 'servico', servicoId: corte.id, profissionalId: bruno.id }], payments: [{ formaCode: 'pix', valorCentavos: 6000 }] });
  confere('preparo: 2 comandas fechadas hoje', c1.ok && c2.ok, JSON.stringify([c1.error, c2.error]));
  const mes = hojeSP.slice(0, 7);
  const sessao = await (await fetch(`${API}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@dev.local', password: 'dev12345' }) })).json();
  const token = sessao.data.access_token || sessao.data.session.access_token;
  const auth = { 'content-type': 'application/json', authorization: `Bearer ${token}` };
  const putMeta = body => fetch(`${API}/api/metas`, { method: 'PUT', headers: auth, body: JSON.stringify(body) }).then(r => r.json());
  const m1 = await putMeta({ profissionalId: ana.id, mes, tipo: 'faturamento', valorAlvo: 300000, motivo: 'E2E' });
  const m2 = await putMeta({ profissionalId: bruno.id, mes, tipo: 'produtos', valorAlvo: 50000, motivo: 'E2E' });
  const m = { ok: m1.ok === true && m2.ok === true, m1, m2 };
  confere('preparo: metas do mês semeadas', m.ok === true, JSON.stringify(m));

  const b = await chromium.launch();

  // ---- Gestor: dados reais ----
  const a = await entrar(b, 'admin@dev.local');
  const { dados, antes } = await abrirDinheiro(a);
  confere('abrir o Painel não chama /cockpit/dinheiro (só a folha)', antes === 0, String(antes));
  confere('meta do mês = 3000,00 + 500,00', dados.meta.metaMesCentavos === 350000, JSON.stringify(dados.meta));
  confere('realizado contém as comandas de hoje', dados.realizadoCentavos >= 10000, String(dados.realizadoCentavos));
  const total = norm(await a.textContent('#dinheiroMesCorpo .comp-total'));
  confere('número grande = realizado da rota', digitos(total) === digitos(brl(dados.realizadoCentavos)), `${total} × ${brl(dados.realizadoCentavos)}`);
  confere('"de R$ … esperado até hoje" = meta até hoje da rota', norm(await a.textContent('.din-contra')).includes(brl(dados.meta.metaAteHojeCentavos)));
  confere('gráfico com as duas linhas (real cheia, meta tracejada)', await a.locator('#dinheiroMes svg .din-linha-real').count() === 1 && await a.locator('#dinheiroMes svg .din-linha-meta').count() === 1);
  const tracejado = await a.locator('.din-linha-meta').evaluate(n => getComputedStyle(n).strokeDasharray);
  confere('a meta é tracejada (forma, não só cor)', tracejado && tracejado !== 'none', tracejado);
  const nReal = (await a.getAttribute('.din-linha-real', 'points')).trim().split(/\s+/).length;
  const diasAte = dados.serie.filter(p => p.realizadoAcumCentavos !== null).length;
  confere('linha do realizado tem um ponto por dia até hoje', nReal === diasAte, `${nReal} × ${diasAte}`);
  const nMeta = (await a.getAttribute('.din-linha-meta', 'points')).trim().split(/\s+/).length;
  confere('linha da meta vai até o fim do mês', nMeta === dados.serie.length, `${nMeta} × ${dados.serie.length}`);
  confere('svg tem descrição para leitor de tela', /Realizado acumulado/.test(await a.getAttribute('#dinheiroMes svg', 'aria-label')));
  const cat = await a.locator('#dinheiroMes .din-lista').first().locator('li b').allTextContents();
  const esperadoCat = dados.categorias.itens.map(i => brl(i.centavos)).concat(brl(dados.categorias.totalCentavos));
  confere('categorias que somam: valores e total da rota', JSON.stringify(cat.map(digitos)) === JSON.stringify(esperadoCat.map(digitos)), cat.join(' | '));
  confere('categorias fecham com o realizado', dados.categorias.totalCentavos === dados.realizadoCentavos && dados.categorias.conciliacao.diferencaCentavos === 0);
  const aoLado = norm(await a.textContent('.din-ao-lado'));
  confere('ao lado: pacotes e taxa do cliente indisponíveis, com motivo', /Pacotes.*cadastro de pacotes.*indisponível/.test(aoLado) && /Taxa cobrada do cliente.*indisponível/.test(aoLado), aoLado);
  confere('ao lado: MRR do mês corrente com a fotografia', /Fotografia de hoje/.test(aoLado));
  confere('"Atualizado às HH:MM" (§29)', /Atualizado às \d{2}:\d{2}/.test(await a.textContent('.din-atualizado')));
  if (SHOTS) {
    await a.locator('#dinheiroMesTitulo').evaluate(n => { const box = n.closest('.sheet-box'); box.scrollTop = n.offsetTop - 70; });
    await a.screenshot({ path: path.join(SHOTS, 'dinheiro-bloco.png'), animations: 'disabled' });
  }
  await a.click('#dinheiroMes .comp-detalhe summary');
  confere('dia a dia: uma linha por dia até hoje', await a.locator('.din-tabela tbody tr').count() === diasAte);
  confere('sem rolagem horizontal em 390px', await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  // Abrir de novo a folha não busca outra vez (guardado por mês, D-093).
  await fecharFolhas(a);
  const n0 = a.pedidos.length;
  await abrirFolha(a, 'dinheiro'); await a.waitForTimeout(600);
  confere('reabrir a folha não chama a rota de novo', !a.pedidos.slice(n0).includes('/api/cockpit/dinheiro'));
  confere('gestor sem erro de página nem 4xx/5xx', a.errs.length === 0, a.errs.join(' | '));

  // ---- Sem meta, conciliação torta e texto com HTML (rota controlada) ----
  const x = await entrar(b, 'admin@dev.local', { rota: rotaCom(d => {
    d.meta = { ...d.meta, metaMesCentavos: null, metaAteHojeCentavos: null, diferencaCentavos: null, percentualDaMetaAteHoje: null, nota: null, motivo: 'Cadastre a meta do mês' };
    d.serie.forEach(p => { p.metaAcumCentavos = null; });
    d.categorias.conciliacao.diferencaCentavos = 500;
    d.aoLado[2].rotulo = '<img src=x id=inj>Pacotes';
  }) });
  await abrirDinheiro(x);
  confere('sem meta: mostra o motivo e não desenha a linha da meta', /Cadastre a meta do mês/.test(await x.textContent('#dinheiroMesCorpo')) && await x.locator('.din-linha-meta').count() === 0);
  confere('conciliação torta aparece na tela', /não fecham com as comandas por R\$ 5,00/.test(norm(await x.textContent('#dinheiroMesCorpo'))));
  confere('texto da rota escapado (nenhum <img> injetado)', await x.locator('#inj').count() === 0 && /<img src=x id=inj>Pacotes/.test(await x.textContent('.din-ao-lado')));

  // ---- Controle negativo: o conferidor reprova realizado diferente ----
  const y = await entrar(b, 'admin@dev.local', { rota: rotaCom(d => { d.realizadoCentavos += 12345; }) });
  const { dados: dy } = await abrirDinheiro(y);
  const ty = norm(await y.textContent('#dinheiroMesCorpo .comp-total'));
  confere('CONTROLE NEGATIVO: com outro realizado na rota, a tela mostra o outro número', digitos(ty) === digitos(brl(dy.realizadoCentavos)) && digitos(ty) !== digitos(brl(dados.realizadoCentavos)), ty);

  // ---- Recepção: não chama a rota, não vê o bloco ----
  const r = await entrar(b, 'recepcao@dev.local');
  await r.click('#navDashboard'); await r.waitForTimeout(1200);
  confere('recepção não vê o cartão Dinheiro', !(await r.isVisible('#bentoDinheiro')));
  confere('recepção não chama /cockpit/dinheiro', !r.pedidos.includes('/api/cockpit/dinheiro'));
  confere('recepção sem erro de página', r.errs.length === 0, r.errs.join(' | '));

  await b.close();
  console.log(falhas ? `\n${falhas} falha(s)` : '\nPainel dinheiro E2E: tudo ok');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
