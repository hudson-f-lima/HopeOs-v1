// E2E da validade por dia do "Precisa de você" (HOPE-QA-PRECISA-01): virada do dia com o app aberto, falha depois de sucesso,
// recuperação, troca de período do caixa e aparelho em outro fuso. Só com todas as fontes pedidas hoje (dia do salão) o cartão
// pode dizer "Tudo em dia" ou "nenhum urgente". Separado de painel-precisa para não estourar o limite de logins por execução.
// O relógio do navegador é injetado; o servidor segue no dia real, que é o "dia seguinte" da tela.
// Uso: node backend/tests/e2e/run-all.js painel-precisa-dia
const { chromium } = require('playwright');
const { abrirFolha } = require('./navegacao');
const BASE = process.env.E2E_BASE || 'http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api';
let falhas = 0;
const confere = (nome, ok, extra = '') => { console.log(`${ok ? 'ok ' : 'FALHOU'} ${nome}${extra ? ' — ' + extra : ''}`); if (!ok) falhas++; };
const hojeSP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const dia = n => new Date(Date.parse(hojeSP + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
async function entrar(b, email, preparo = async () => {}) {
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 })).newPage();
  p.on('pageerror', e => confere('sem erro de JavaScript na página', false, e.message));
  await preparo(p);
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });
  return p;
}
async function segurar(p, rota, responder = r => r.continue()) {
  let soltar; const liberada = new Promise(ok => { soltar = ok; });
  await p.route(u => u.pathname === rota, async r => { await liberada; await responder(r); });
  return soltar;
}
const estadoPrecisa = p => p.evaluate(() => ({
  valor: document.getElementById('bentoPrecisaValor').textContent.trim(), linha: document.getElementById('bentoPrecisaLinha').textContent.trim(),
  ids: [...document.querySelectorAll('#precisaLista .precisa-item')].map(n => n.dataset.pendencia),
  carregando: !!document.getElementById('precisaCarregando'), vazio: !!document.getElementById('precisaVazio')
}));

(async () => {
  const b = await chromium.launch();
  const falhar = rota => rota.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false, error: { code: 'TESTE', message: 'Falha simulada.' } }) });
  const comResposta = mudar => async rota => { const r = await rota.fetch(); const j = await r.json(); mudar(j.data || j); await rota.fulfill({ response: r, json: j }); };
  const semComandas = comResposta(d => { d.quantidadeComandas = 0; });
  const caixaAberto = comResposta(d => { d.quantidadeComandas = 3; d.ultimoFechamento = null; });
  const umaOportunidade = comResposta(d => { d.oportunidades.data = { ...d.oportunidades.data, recompra: [], semHorario: [{ nome: 'Cliente Fictício' }] }; });
  const vazia = rota => rota.fetch().then(async r => { const j = await r.json(); const dias = j.data || j; for (const d of Object.keys(dias)) if (Array.isArray(dias[d])) dias[d] = []; await rota.fulfill({ response: r, json: j }); });
  const CAIXA = '/api/caixa/fechamento'; const AGENDA = '/api/agenda/semana'; const RESUMO = '/api/painel/resumo';
  const concluir = async o => { await o.waitForFunction(() => document.getElementById('bentoPrecisaValor').textContent.trim() !== '…', null, { timeout: 10000 });
    return { ...(await estadoPrecisa(o)), aviso: (await o.locator('#precisaLista .precisa-aviso').allTextContents()).join(' ') }; };
  const conclui = e => /Tudo em dia|nenhum urgente|Nada pendente/.test(e.valor + ' ' + e.linha) || e.vazio;
  // Relógio injetado: a tela começa ontem às 23:58 (fuso do salão) e atravessa a meia-noite. O servidor já está em "hoje".
  const ROTAS_DO_CARTAO = ['/api/caixa/fechamento', '/api/caixa/periodo', AGENDA, RESUMO, '/api/cockpit', '/api/insights/retention', '/api/insights/oportunidades'];
  const vesperaAs = hora => new Date(`${dia(-1)}T${hora.length > 5 ? hora : hora + ':00'}-03:00`);
  const reabrirPainel = async o => { await o.click('#navAgenda'); await o.click('#navDashboard'); };
  const ate = (o, regra) => o.waitForFunction(r => new RegExp(r).test(document.getElementById('bentoPrecisaValor').textContent + ' ' + document.getElementById('bentoPrecisaLinha').textContent), regra, { timeout: 10000 })
    .then(() => true, () => false);

  const comContagem = o => { o.pedidos = []; o.on('request', r => { const rota = new URL(r.url()).pathname; if (ROTAS_DO_CARTAO.includes(rota)) o.pedidos.push(rota); }); };
  // O caixa da véspera vem zerado; o do dia novo, aberto e com comandas.
  const vesperaZerada = async rota => (new URL(rota.request().url()).searchParams.get('data') === hojeSP ? caixaAberto(rota) : semComandas(rota));
  const noite = await entrar(b, 'recepcao@dev.local', async p => {
    await p.context().clock.install({ time: vesperaAs('23:58') });
    await p.route(u => u.pathname === CAIXA, vesperaZerada); await p.route(u => u.pathname === AGENDA, vazia);
    await p.route(u => u.pathname === RESUMO, umaOportunidade);
  });
  await noite.click('#navDashboard');
  const v1 = await concluir(noite);
  confere('véspera, 23:58: tudo respondido e vazio, "Tudo em dia"', v1.valor === 'Tudo em dia' && v1.linha === '1 oportunidade hoje' && !v1.aviso, JSON.stringify(v1));
  // Garante a agenda do dia novo já baixada ontem em qualquer dia da semana (no domingo ela seria de outra semana).
  await noite.evaluate(h => import('/js/state.js').then(m => { m.state.weekAgenda[h] = []; }), hojeSP);
  comContagem(noite);
  await noite.context().clock.fastForward('05:00');
  await ate(noite, 'Parcial');
  const v2 = await concluir(noite);
  confere('passou da meia-noite com o app aberto: vira "Parcial" sozinho e diz todas as fontes que são de ontem',
    v2.valor === 'Parcial' && /caixa de hoje.*agenda de hoje.*clientes a chamar.*oportunidades/.test(v2.linha) && !conclui(v2), JSON.stringify(v2));
  confere('virada do dia: oportunidades de ontem não são contadas como de hoje', !/oportunidades? hoje/.test(v2.linha) && await noite.locator('#precisaOportunidades [data-oport]').count() === 0);
  confere('virada do dia: só redesenha, sem consultar nada', noite.pedidos.length === 0, noite.pedidos.join(' '));
  await reabrirPainel(noite); await ate(noite, '^1');
  const v3 = await concluir(noite);
  confere('dia seguinte, caixa novo aberto: a pendência do caixa aparece', v3.ids.includes('caixa') && !conclui(v3), JSON.stringify(v3));
  confere('dia seguinte: as fontes consultadas de novo se recuperam; só a agenda, carregada ontem, falta', /Sem dados de: agenda de hoje\.? /.test(v3.aviso) && !/caixa de hoje/.test(v3.aviso), v3.aviso);
  await noite.click('#navAgenda');
  // Virada de sábado para domingo troca a semana: "Hoje" já recarrega; na mesma semana, a recarga vem da própria agenda.
  const recarregou = noite.waitForResponse(r => new URL(r.url()).pathname === AGENDA);
  await noite.click('#btnAgendaToday');
  if (new Date(hojeSP + 'T12:00:00Z').getUTCDay() !== 0) await noite.evaluate(() => import('/js/ui/agenda.js').then(m => m.recarregarAgenda()));
  await recarregou;
  await noite.click('#navDashboard'); await noite.waitForFunction(() => !document.querySelector('#precisaLista .precisa-aviso'), null, { timeout: 10000 }).catch(() => {});
  const v4 = await concluir(noite);
  confere('dia seguinte, agenda recarregada: sem aviso, com a pendência', !v4.aviso && v4.ids.includes('caixa'), JSON.stringify(v4));
  await noite.context().close();

  let soltarResumo;
  const atrasado = await entrar(b, 'recepcao@dev.local', async p => {
    await p.context().clock.install({ time: vesperaAs('23:59') });
    await p.route(u => u.pathname === CAIXA, vesperaZerada); await p.route(u => u.pathname === AGENDA, vazia);
    soltarResumo = await segurar(p, RESUMO);
  });
  await atrasado.context().clock.pauseAt(vesperaAs('23:59:50')); // dentro do tempo limite do pedido (30 s)
  await atrasado.click('#navDashboard');
  await atrasado.waitForFunction(() => document.getElementById('bentoPrecisaValor').textContent.trim() === '…');
  await atrasado.context().clock.fastForward(15000);
  soltarResumo();
  const v5 = await concluir(atrasado);
  confere('pedido antes da meia-noite e respondido depois: não vale para hoje', /clientes a chamar.*oportunidades/.test(v5.linha) && !conclui(v5), JSON.stringify(v5));
  await atrasado.context().close();

  // Gestão, com o aparelho dormindo na virada: nenhum temporizador dispara; quem confere é a volta para a tela.
  const dormiu = await entrar(b, 'admin@dev.local', async p => { await p.context().clock.install({ time: vesperaAs('23:58') }); });
  await dormiu.click('#navDashboard');
  confere('gestão, véspera: alertas de gestão respondidos', !/alertas de gestão/.test((await concluir(dormiu)).linha));
  await dormiu.context().clock.setSystemTime(new Date(`${hojeSP}T00:03:00-03:00`));
  await dormiu.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const g1 = await concluir(dormiu);
  confere('gestão, voltou à tela no dia seguinte: alertas de gestão de ontem não valem para hoje', /alertas de gestão/.test(g1.linha) && /alertas de gestão/.test(g1.aviso) && !conclui(g1), JSON.stringify(g1));
  await dormiu.context().close();

  let quebrado = false;
  const cai = await entrar(b, 'recepcao@dev.local', async p => {
    await p.route(u => u.pathname === CAIXA, r => (quebrado ? falhar(r) : semComandas(r)));
    await p.route(u => u.pathname === RESUMO, r => (quebrado ? falhar(r) : r.continue()));
    await p.route(u => u.pathname === AGENDA, vazia);
  });
  await cai.click('#navDashboard');
  confere('falha depois de sucesso: começa em "Tudo em dia"', (await concluir(cai)).valor === 'Tudo em dia');
  quebrado = true; await reabrirPainel(cai); await ate(cai, 'caixa de hoje.*clientes a chamar.*oportunidades');
  const f1 = await concluir(cai);
  confere('falha depois de sucesso: vira "Parcial", sem reaproveitar a resposta anterior', f1.valor === 'Parcial' && /caixa de hoje.*clientes a chamar.*oportunidades/.test(f1.linha) && !conclui(f1), JSON.stringify(f1));
  quebrado = false; await reabrirPainel(cai);
  confere('recuperação: respondeu de novo, volta a "Tudo em dia" sem aviso', await ate(cai, 'Tudo em dia') && !(await concluir(cai)).aviso);
  await cai.context().close();

  const troca = await entrar(b, 'admin@dev.local', async p => { await p.route(u => u.pathname === CAIXA, caixaAberto); });
  await troca.click('#navDashboard');
  confere('troca de período: começa com o caixa de hoje respondido', !/caixa de hoje/.test((await concluir(troca)).linha));
  await abrirFolha(troca, 'caixa');
  await troca.click('#caixaPeriodo [data-atalho="yesterday"]');
  confere('troca de período: ver ontem deixa o caixa de hoje sem confirmação', await ate(troca, 'caixa de hoje') && !conclui(await concluir(troca)));
  await troca.click('#caixaPeriodo [data-atalho="today"]');
  await troca.waitForFunction(() => !/caixa de hoje/.test(document.getElementById('bentoPrecisaLinha').textContent), null, { timeout: 10000 }).catch(() => {});
  const t2 = await concluir(troca);
  confere('troca de período: voltar para hoje recupera', !/caixa de hoje/.test(t2.linha + t2.aviso) && t2.ids.includes('caixa'), JSON.stringify(t2));
  await troca.context().close();

  // Aparelho em outro fuso: em Tóquio já é "hoje", no salão ainda é ontem. Vale o dia do salão.
  const ctxFuso = await b.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Asia/Tokyo' });
  const longe = await entrar({ newContext: async () => ctxFuso }, 'recepcao@dev.local', async p => { await ctxFuso.clock.install({ time: vesperaAs('20:00') }); });
  await longe.click('#navDashboard');
  const z = await concluir(longe);
  confere('aparelho em outro fuso: o caixa do dia do aparelho não confirma o dia do salão', /caixa de hoje/.test(z.linha) && !conclui(z), JSON.stringify(z));
  await ctxFuso.close();

  await b.close();
  if (falhas) { console.log(`E2E FALHOU (${falhas})`); process.exit(1); }
  console.log('E2E painel-precisa-dia OK');
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
