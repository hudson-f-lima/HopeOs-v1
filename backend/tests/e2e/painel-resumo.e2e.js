// E2E do resumo do Painel (D-096): a abertura busca a face Clientes e "Precisa de você" numa chamada só,
// GET /api/painel/resumo, e não chama /insights/retention nem /insights/oportunidades separadas.
// - Os números das faces batem com as folhas e com as rotas de detalhe (o resumo traz o mesmo JSON delas).
// - A recepção recebe o resumo sem campo financeiro (e o detector acha esses campos no do gestor).
// - Controles negativos: o mesmo contador vê o resumo de novo quando o Painel reabre; uma parte com erro mostra
//   o motivo na folha, a outra parte segue, e a tela não cai para as rotas antigas (a conta não dobra).
// Uso: node backend/tests/e2e/run-all.js painel-resumo   (E2E_SHOT_DIR=pasta guarda a captura)
const path = require('path');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');
const { abrirFolha, fecharFolhas } = require('./navegacao');
const BASE = process.env.E2E_BASE || 'http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api';
const API = BASE.split('apiBase=')[1].replace(/\/api$/, '');
const SHOTS = process.env.E2E_SHOT_DIR;
let falhas = 0;
const confere = (nome, ok, extra = '') => { console.log(`${ok ? 'ok ' : 'FALHOU'} ${nome}${extra ? ' — ' + extra : ''}`); if (!ok) falhas++; };
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const CLOCK_FIXO = process.env.DEV_CLOCK_ISO ? new Date(process.env.DEV_CLOCK_ISO) : null;
if (CLOCK_FIXO && Number.isNaN(CLOCK_FIXO.getTime())) throw new Error(`DEV_CLOCK_ISO inválido: ${process.env.DEV_CLOCK_ISO}`);
const hojeSP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(CLOCK_FIXO || new Date());
const dia = n => new Date(Date.parse(hojeSP + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const semear = async (tabela, linhas) => {
  const r = await fetch(API + '/__db/' + tabela, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(linhas) });
  confere('preparo: ' + tabela, (await r.json()).ok === true);
};
// Rotas de detalhe pela API, com o token do próprio papel (o mesmo que a tela usa).
async function detalhe(email, rota) {
  const login = await (await fetch(`${API}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'dev12345' }) })).json();
  const r = await fetch(`${API}/api${rota}`, { headers: { authorization: 'Bearer ' + login.data.access_token } });
  return (await r.json()).data;
}
const CAMPOS_FINANCEIROS = ['segmentos', 'assinaturaCandidatos', 'somaEstimadaCentavos', 'estimativa', 'precoAtualCentavos', 'valor180dCentavos', 'prioridade'];
const camposFinanceiros = corpo => CAMPOS_FINANCEIROS.filter(c => JSON.stringify(corpo).includes(`"${c}"`));

async function entrar(b, email) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  if (CLOCK_FIXO) await ctx.clock.setFixedTime(CLOCK_FIXO);
  const p = await ctx.newPage();
  p.errs = []; p.pedidos = []; p.pendentes = 0; p.resumos = [];
  p.on('pageerror', e => p.errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') p.errs.push(m.text()); });
  p.on('response', async r => {
    if (r.status() >= 400) p.errs.push(`${r.status()} ${r.url()}`);
    if (new URL(r.url()).pathname === '/api/painel/resumo') { try { p.resumos.push({ status: r.status(), corpo: await r.json() }); } catch { p.resumos.push({ status: r.status() }); } }
  });
  p.on('request', r => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/')) { p.pendentes++; p.pedidos.push(u.pathname); } });
  const fim = r => { if (new URL(r.url()).pathname.startsWith('/api/')) p.pendentes--; };
  p.on('requestfinished', fim); p.on('requestfailed', fim);
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });
  await ocioso(p);
  return p;
}
async function ocioso(p, ms = 300) {
  let parado = 0;
  for (let i = 0; i < 400 && parado < ms; i++) { await sleep(25); parado = p.pendentes > 0 ? 0 : parado + 25; }
}
const vezes = (lista, rota) => lista.filter(x => x === rota).length;
// Agenda → Painel, até as faces ficarem prontas e a rede parar. Devolve as rotas pedidas nesse trecho.
async function abrirPainel(p) {
  await p.click('#navAgenda'); await ocioso(p);
  const n = p.pedidos.length;
  await p.click('#navDashboard');
  await p.waitForFunction(() => [...document.querySelectorAll('#painelBento .bento-card:not(.hidden) .bento-valor[id]')].every(x => !/…/.test(x.textContent)), null, { timeout: 15000 });
  await ocioso(p);
  return p.pedidos.slice(n);
}
const ANTIGAS = ['/api/insights/retention', '/api/insights/oportunidades'];

(async () => {
  // ---- Preparo: 3 clientes sumidos (quem chamar / sem horário) e uma recompra de quem vem hoje ----
  const barba = (await db('servicos')).find(x => x.nome === 'Barba'); const ana = (await db('profissionais')).find(x => x.nome === 'Ana');
  const empresa = (await db('clientes'))[0].empresa_id;
  const novo = (nome, whatsapp) => ({ id: randomUUID(), empresa_id: empresa, nome, ativo: true, ...(whatsapp ? { whatsapp } : {}) });
  const rita = novo('Rita Resumo'); const marcos = novo('Marcos Resumo', '(11) 98888-1111'); const nina = novo('Nina Resumo'); const otto = novo('Otto Resumo', '(11) 97777-2222');
  await semear('clientes', [rita, marcos, nina, otto]);
  const pomada = randomUUID();
  await semear('produtos', [{ id: pomada, empresa_id: empresa, nome: 'Pomada Resumo', ativo: true, preco_venda_centavos: 3500 }]);
  const comandas = []; const itens = [];
  const venda = (cli, d, produto) => {
    const id = randomUUID();
    comandas.push({ id, empresa_id: empresa, cliente_id: cli.id, data: dia(d), status: 'fechado', itens_liquidos_centavos: 5000, total_recebido_centavos: 5000, receita_empresa_centavos: 5000 });
    if (produto) itens.push({ id: randomUUID(), empresa_id: empresa, comando_id: id, tipo: 'produto', produto_id: produto, quantidade: 1 });
  };
  for (const d of [-100, -70, -40]) venda(rita, d, pomada);
  venda(marcos, -90); venda(nina, -80); venda(otto, -70);
  await semear('comandos', comandas);
  await semear('comando_itens', itens);
  await semear('agendamentos', [{ id: randomUUID(), empresa_id: empresa, profissional_id: ana.id, servico_id: barba.id, cliente_id: rita.id, data: hojeSP, horario: '14:00:00', duracao_min: 30, status: 'agendado', valor_centavos: 4000 }]);

  const b = await chromium.launch();

  // ---- 1. Gestor: a abertura chama o resumo e não as rotas separadas ----
  const a = await entrar(b, 'admin@dev.local');
  const abertura = await abrirPainel(a);
  confere('abrir o Painel chama /painel/resumo uma vez', vezes(abertura, '/api/painel/resumo') === 1, abertura.join(' '));
  confere('abrir o Painel não chama /insights/retention nem /insights/oportunidades', !ANTIGAS.some(r => abertura.includes(r)), abertura.filter(r => ANTIGAS.includes(r)).join(' '));
  const resumo = a.resumos.at(-1);
  confere('resumo respondeu 200 com as duas partes ok', resumo && resumo.status === 200 && resumo.corpo.data.retencao.ok && resumo.corpo.data.oportunidades.ok, JSON.stringify(resumo && resumo.status));
  const ret = resumo.corpo.data.retencao.data; const op = resumo.corpo.data.oportunidades.data;

  // ---- 2. Os números batem com as rotas de detalhe e com as folhas ----
  confere('retenção do resumo = GET /insights/retention (gestor)', JSON.stringify(ret) === JSON.stringify(await detalhe('admin@dev.local', '/insights/retention')));
  confere('oportunidades do resumo = GET /insights/oportunidades (gestor)', JSON.stringify(op) === JSON.stringify(await detalhe('admin@dev.local', '/insights/oportunidades')));
  const nChamar = ret.quemChamar.length;
  confere('o cenário tem gente para chamar e uma recompra', nChamar >= 3 && op.recompra.length === 1 && op.semHorario.length >= 3, `${nChamar} ${op.recompra.length} ${op.semHorario.length}`);
  const faceClientes = await a.textContent('#bentoClientesValor');
  const linhaClientes = await a.textContent('#bentoClientesLinha');
  confere('face Clientes: o número é o tamanho de quemChamar', faceClientes.trim() === String(nChamar), `${faceClientes} × ${nChamar}`);
  const rebookingTxt = Number(ret.rebookingRatePct).toFixed(1).replace('.', ',') + '%';
  confere('face Clientes: o rebooking é o do resumo', linhaClientes.includes('rebooking ' + rebookingTxt), linhaClientes);
  const linhaPrecisa = await a.textContent('#bentoPrecisaLinha');
  const nOport = op.recompra.length + op.semHorario.length;
  confere('face "Precisa de você": as oportunidades são recompra + sem horário', linhaPrecisa.includes(`${nOport} oportunidades hoje`), linhaPrecisa);
  const antesDasFolhas = a.pedidos.length;
  await abrirFolha(a, 'clientes'); await ocioso(a);
  const folhaClientes = await a.innerText('#dbPeopleWidget');
  const nomesFolha = await a.locator('#dbPeopleWidget .row span').allTextContents();
  const esperados = ret.quemChamar.slice(0, 5).map(q => q.nome);
  confere('folha Clientes: "Quem chamar" lista os mesmos clientes, na mesma ordem', esperados.every((n, i) => nomesFolha.filter(x => !/Taxa|Retenção/.test(x))[i] === n), nomesFolha.join(' | '));
  confere('folha Clientes: a taxa de rebooking é a da face', folhaClientes.includes(rebookingTxt), folhaClientes.slice(0, 120));
  await abrirFolha(a, 'precisa'); await ocioso(a);
  const oportTexto = (await a.innerText('#precisaOportunidades')).replace(/\s+/g, ' ');
  confere('folha "Precisa de você": a recompra e os sem horário do resumo aparecem', oportTexto.includes('Pomada Resumo') && op.semHorario.every(s => oportTexto.includes(s.nome)), oportTexto.slice(0, 200));
  await fecharFolhas(a);
  const nasFolhas = a.pedidos.slice(antesDasFolhas);
  confere('abrir as folhas Clientes e "Precisa de você" não chama as rotas separadas', !ANTIGAS.some(r => nasFolhas.includes(r)), nasFolhas.join(' '));
  if (SHOTS) { await a.click('#navDashboard').catch(() => {}); await ocioso(a); await a.screenshot({ path: path.join(SHOTS, 'painel-resumo-gestor.png') }); }

  // ---- 3. Controles negativos ----
  const reabertura = await abrirPainel(a);
  confere('controle: o mesmo contador vê o resumo de novo quando o Painel reabre', vezes(reabertura, '/api/painel/resumo') === 1, reabertura.join(' '));
  await a.route('**/api/painel/resumo', async route => {
    const resposta = await route.fetch();
    const corpo = await resposta.json();
    corpo.data.retencao = { ok: false, error: { code: 'X', message: 'Falha simulada na retenção', details: null } };
    await route.fulfill({ response: resposta, json: corpo });
  });
  const comErro = await abrirPainel(a);
  confere('parte com erro: a face Clientes diz o motivo (não fica em "Carregando…" nem com o número antigo)',
    (await a.textContent('#bentoClientesValor')).trim() === '—' && (await a.textContent('#bentoClientesLinha')).includes('Falha simulada na retenção'), await a.textContent('#bentoClientesLinha'));
  await abrirFolha(a, 'clientes'); await ocioso(a);
  confere('parte com erro: a folha Clientes mostra o motivo', (await a.innerText('#dbPeopleWidget')).includes('Falha simulada na retenção'), await a.innerText('#dbPeopleWidget'));
  await abrirFolha(a, 'precisa'); await ocioso(a);
  confere('parte com erro: as oportunidades seguem (a outra parte não cai)', (await a.innerText('#precisaOportunidades')).includes('Pomada Resumo'));
  confere('parte com erro: a tela não cai para /insights/retention (a conta não dobra)', !comErro.some(r => ANTIGAS.includes(r)) && vezes(comErro, '/api/painel/resumo') === 1, comErro.join(' '));
  await fecharFolhas(a); await a.unroute('**/api/painel/resumo');
  confere('gestor: o detector acha campos financeiros no resumo do gestor', camposFinanceiros(resumo.corpo).length === CAMPOS_FINANCEIROS.length, camposFinanceiros(resumo.corpo).join(','));
  confere('gestor sem erro de página nem 4xx/5xx', a.errs.length === 0, a.errs.join(' | '));

  // ---- 4. Recepção: resumo sem campo financeiro, igual às rotas de detalhe dela ----
  const r = await entrar(b, 'recepcao@dev.local');
  const aberturaR = await abrirPainel(r);
  confere('recepção: abrir o Painel chama /painel/resumo uma vez e não as rotas separadas', vezes(aberturaR, '/api/painel/resumo') === 1 && !ANTIGAS.some(x => aberturaR.includes(x)), aberturaR.join(' '));
  const resumoR = r.resumos.at(-1);
  confere('recepção: nenhum campo financeiro no resumo', resumoR && camposFinanceiros(resumoR.corpo).length === 0, camposFinanceiros(resumoR && resumoR.corpo).join(','));
  confere('recepção: WhatsApp de quem tem número (clientes:contato)', resumoR.corpo.data.oportunidades.data.semHorario.some(s => s.whatsapp));
  confere('recepção: retenção do resumo = GET /insights/retention dela', JSON.stringify(resumoR.corpo.data.retencao.data) === JSON.stringify(await detalhe('recepcao@dev.local', '/insights/retention')));
  confere('recepção: oportunidades do resumo = GET /insights/oportunidades dela', JSON.stringify(resumoR.corpo.data.oportunidades.data) === JSON.stringify(await detalhe('recepcao@dev.local', '/insights/oportunidades')));
  confere('recepção: face Clientes com o mesmo número', (await r.textContent('#bentoClientesValor')).trim() === String(resumoR.corpo.data.retencao.data.quemChamar.length));
  confere('recepção sem erro de página nem 4xx/5xx', r.errs.length === 0, r.errs.join(' | '));

  await b.close();
  console.log(falhas ? `\n${falhas} FALHA(S)` : '\nTodas as checagens passaram.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
