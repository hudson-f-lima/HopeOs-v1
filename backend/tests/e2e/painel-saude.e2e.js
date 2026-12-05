// E2E do Painel, P2 (D-105): bloco "Saúde financeira do mês" na folha Dinheiro.
// Dados reais do dev-memory-api: comandas fechadas hoje (checkout com sessão de administrador) e metas do mês semeadas.
// Para os casos que o seed não alcança (sem meta, conciliação torta, texto com HTML), a mesma rota respondida
// com números controlados. A recepção não chama /cockpit/dinheiro. O bloco só carrega quando a folha abre.
// Controle negativo: o conferidor dos números da tela reprova quando a rota manda outro realizado.
// Uso: node backend/tests/e2e/run-all.js painel-saude   (E2E_SHOT_DIR=pasta guarda as capturas)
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
  if (rota) await p.route('**/api/cockpit/saude*', rota);
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(500);
  return p;
}
// Abre a folha Dinheiro e devolve o JSON que a rota mandou (o que a tela recebeu).
async function abrirSaude(p) {
  await p.click('#navDashboard');
  await p.waitForSelector('#painelBento');
  await p.waitForTimeout(800);
  const antes = p.pedidos.filter(x => x === '/api/cockpit/saude').length;
  const resposta = p.waitForResponse(r => new URL(r.url()).pathname === '/api/cockpit/saude', { timeout: 15000 });
  await abrirFolha(p, 'dinheiro');
  const dados = (await (await resposta).json()).data;
  await p.waitForSelector('#saudeMesCorpo .comp-total', { timeout: 8000 });
  return { dados, antes };
}
const rotaCom = mutar => async route => {
  const r = await route.fetch(); const j = await r.json(); mutar(j.data); await route.fulfill({ response: r, json: j });
};

(async () => {
  const servicos = await db('servicos'); const profs = await db('profissionais');
  const corte = servicos.find(s => s.nome === 'Corte'); const ana = profs.find(x => x.nome === 'Ana');
  const c1 = await preparar('/checkout/close', { data: hojeSP, idempotencyKey: 'e2e-saude-1', itens: [{ tipo: 'servico', servicoId: corte.id, profissionalId: ana.id }], payments: [{ formaCode: 'pix', valorCentavos: 6000 }] });
  confere('preparo: comanda fechada hoje', c1.ok === true, JSON.stringify(c1.error || ''));
  const b = await chromium.launch();

  // ---- Gestor: dados reais ----
  const a = await entrar(b, 'admin@dev.local');
  const { dados, antes } = await abrirSaude(a);
  confere('abrir o Painel não chama /cockpit/saude (só a folha)', antes === 0, String(antes));
  const total = norm(await a.textContent('#saudeMesCorpo .comp-total'));
  confere('número grande = contribuição da rota', digitos(total) === digitos(brl(dados.contribuicaoCentavos)), `${total} × ${brl(dados.contribuicaoCentavos)}`);
  const linhas = await a.locator('#saudeMes .saude-cascata li').evaluateAll(ns => ns.map(n => n.dataset.saude));
  confere('cascata na ordem da rota', JSON.stringify(linhas) === JSON.stringify(dados.cascata.map(l => l.chave)), linhas.join(' '));
  const valores = await a.locator('#saudeMes .saude-cascata li b').allTextContents();
  const esperados = dados.cascata.map(l => (l.centavos === null ? 'indisponível' : brl(l.centavos)));
  confere('cada linha com o valor da rota', JSON.stringify(valores.map(v => (/indispon/.test(v) ? v : digitos(v)))) === JSON.stringify(esperados.map(v => (/indispon/.test(v) ? v : digitos(v)))), valores.join(' | '));
  confere('despesas, tributos e resultado aparecem como indisponível, com o motivo', await a.locator('#saudeMes .saude-indisponivel').count() === 3 && /cadastro de despesas/.test(await a.textContent('[data-saude="despesas"]')) && /contador/.test(await a.textContent('[data-saude="tributos"]')));
  confere('a parte do salão fecha com faturamento e deduções', dados.fechaCentavos === 0);
  confere('dinheiro recebido com o aviso de que não é lucro', /Não é lucro/.test(await a.textContent('#saudeMesCorpo')));
  confere('taxas por quem paga: salão e profissionais', /Salão: maquininhas/.test(await a.textContent('.saude-taxas')) && /Profissionais: gorjetas/.test(await a.textContent('.saude-taxas')));
  confere('sem rolagem horizontal em 390px', await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await fecharFolhas(a);
  const n0 = a.pedidos.length;
  await abrirFolha(a, 'dinheiro'); await a.waitForTimeout(600);
  confere('reabrir a folha não chama a rota de novo', !a.pedidos.slice(n0).includes('/api/cockpit/saude'));
  if (SHOTS) {
    await a.locator('#saudeMesTitulo').evaluate(n => { const box = n.closest('.sheet-box'); box.scrollTop = n.offsetTop - 70; });
    await a.screenshot({ path: path.join(SHOTS, 'saude-bloco.png'), animations: 'disabled' });
  }
  confere('gestor sem erro de página nem 4xx/5xx', a.errs.length === 0, a.errs.join(' | '));

  // ---- Rota controlada: provisório marcado e texto escapado ----
  const x = await entrar(b, 'admin@dev.local', { rota: rotaCom(d => {
    const l = d.cascata.find(c => c.chave === 'assinatura_comissao'); l.provisorio = true; l.nota = '1 ciclo(s) ainda aberto(s)';
    d.cascata[0].rotulo = '<img src=x id=inj>Faturamento';
    d.contribuicaoCentavos += 4321;
  }) });
  const { dados: dx } = await abrirSaude(x);
  confere('linha provisória marcada como "provisório"', /provisório/.test(await x.textContent('[data-saude="assinatura_comissao"]')));
  confere('texto da rota escapado (nenhum <img> injetado)', await x.locator('#inj').count() === 0);
  const tx = norm(await x.textContent('#saudeMesCorpo .comp-total'));
  confere('CONTROLE NEGATIVO: com outra contribuição na rota, a tela mostra a outra', digitos(tx) === digitos(brl(dx.contribuicaoCentavos)) && digitos(tx) !== digitos(brl(dados.contribuicaoCentavos)), tx);

  // ---- Recepção ----
  const r = await entrar(b, 'recepcao@dev.local');
  await r.click('#navDashboard'); await r.waitForTimeout(1200);
  confere('recepção não chama /cockpit/saude', !r.pedidos.includes('/api/cockpit/saude'));
  confere('recepção sem erro de página', r.errs.length === 0, r.errs.join(' | '));

  await b.close();
  console.log(falhas ? `\n${falhas} falha(s)` : '\nPainel saúde E2E: tudo ok');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
