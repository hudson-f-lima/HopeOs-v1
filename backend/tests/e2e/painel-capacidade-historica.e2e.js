// E2E focal da Capacidade Histórica no Raio-X / folhaAgenda (HOPE-RAIOX-UI-PUBLISH).
// Cobre: abertura via #raioOcupacao (lente Financeiro) sem consulta na abertura do Painel;
// mobile 360px e desktop 1280px sem overflow global; grade/legenda/destaques/bloqueio parcial;
// null/lacunas (unidade não confiável e coberturaIncompleta/R===null nunca sugerem livre);
// abort/race na troca de período, erro limpando UI antiga + retry, troca de conta/escopo;
// recepção sem consulta e sem UI; teclado/acessibilidade e ausência de regressão do painel.
// Uso: node backend/tests/e2e/run-all.js painel-capacidade-historica
const { chromium } = require('playwright');
const { abrirFolha, escolherLente, fecharFolhas, isolarFontesExternas, sairDaConta } = require('./navegacao');

const BASE = process.env.E2E_BASE || 'http://127.0.0.1:5599/index.html?apiBase=http://127.0.0.1:3399/api';
const hojeSP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const [ANO, MES] = hojeSP.split('-').map(Number);
const iso = (a, m, d) => new Date(Date.UTC(a, m - 1, d)).toISOString().slice(0, 10);
const INI_ATUAL = hojeSP.slice(0, 7) + '-01';
const INI_ANT = iso(ANO, MES - 1, 1);
const FIM_ANT = iso(ANO, MES, 0);

let falhas = 0;
const confere = (nome, ok, extra = '') => {
  console.log(`${ok ? 'ok ' : 'FALHOU'} ${nome}${extra ? ' — ' + extra : ''}`);
  if (!ok) falhas++;
};

const DIAG_OK = { coberturaIncompleta: false, escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false, reservavelDisponivel: true };

const FIXTURE_OK = {
  periodo: { de: INI_ATUAL, ate: hojeSP },
  porProfissionalDia: [],
  porDiaSemana: [
    { diaSemana: 1, J: 480, B: 60, D: 420, G: 300, F: 120, R: 120, A: 300, U: 300, S: 0, razoes: { ocupacaoGrade: 300 / 420, folga: 120 / 420, reservavel: 120 / 420, preenchimentoGradePct: 71.4, folgaPct: 28.6, reservavelPct: 28.6 }, diagnostico: DIAG_OK },
    { diaSemana: 2, J: 480, B: 60, D: 420, G: 120, F: 300, R: 270, A: 120, U: 120, S: 0, razoes: { ocupacaoGrade: 120 / 420, folga: 300 / 420, reservavel: 270 / 420, preenchimentoGradePct: 28.6, folgaPct: 71.4, reservavelPct: 64.3 }, diagnostico: DIAG_OK },
    { diaSemana: 0, J: 0, B: 0, D: 0, G: 0, F: 0, R: 0, A: 0, U: 0, S: 0, razoes: { ocupacaoGrade: null, folga: null, reservavel: null, preenchimentoGradePct: null, folgaPct: null, reservavelPct: null }, diagnostico: DIAG_OK }
  ],
  porFaixaHora: [
    { hora: 9, faixa: '09:00-10:00', J: 120, B: 0, D: 120, G: 108, F: 12, R: 0, razoes: { ocupacaoGrade: 0.9, folga: 0.1, reservavel: 0, preenchimentoGradePct: 90, folgaPct: 10, reservavelPct: 0 }, diagnostico: DIAG_OK },
    { hora: 12, faixa: '12:00-13:00', J: 120, B: 120, D: 0, G: 0, F: 0, R: 0, razoes: { ocupacaoGrade: null, folga: null, reservavel: null, preenchimentoGradePct: null, folgaPct: null, reservavelPct: null }, diagnostico: DIAG_OK },
    { hora: 14, faixa: '14:00-15:00', J: 120, B: 0, D: 120, G: 24, F: 96, R: 90, razoes: { ocupacaoGrade: 0.2, folga: 0.8, reservavel: 0.75, preenchimentoGradePct: 20, folgaPct: 80, reservavelPct: 75 }, diagnostico: DIAG_OK }
  ],
  porDiaSemanaFaixaHora: [
    { diaSemana: 1, hora: 9, faixa: '09:00-10:00', J: 60, B: 0, D: 60, G: 54, F: 6, R: 0, razoes: { ocupacaoGrade: 0.9, preenchimentoGradePct: 90 }, diagnostico: DIAG_OK },
    { diaSemana: 3, hora: 11, faixa: '11:00-12:00', J: 60, B: 30, D: 30, G: 0, F: 30, R: 30, razoes: { ocupacaoGrade: 0, preenchimentoGradePct: 0 }, diagnostico: DIAG_OK },
    { diaSemana: 1, hora: 12, faixa: '12:00-13:00', J: 60, B: 60, D: 0, G: 0, F: 0, R: 0, razoes: { ocupacaoGrade: null, preenchimentoGradePct: null }, diagnostico: DIAG_OK },
    { diaSemana: 2, hora: 14, faixa: '14:00-15:00', J: 60, B: 0, D: 60, G: 12, F: 48, R: 45, razoes: { ocupacaoGrade: 0.2, preenchimentoGradePct: 20 }, diagnostico: DIAG_OK }
  ],
  totais: {
    J: 960, B: 120, D: 840, G: 420, F: 420, R: 390, A: 420, U: 420, S: 0,
    razoes: { ocupacaoGrade: 0.5, folga: 0.5, reservavel: 390 / 840, preenchimentoGradePct: 50, folgaPct: 50, reservavelPct: 46.4 },
    diagnostico: DIAG_OK
  },
  diagnostico: {
    escopo: 'empresa', escopoUnidade: null, unidadeInferida: false, coberturaIncompleta: false,
    fonteEscala: 'reconstruida', escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false,
    reservavelDisponivel: true, contratoUnidadeConfiavel: null, lacunasContratoUnidade: []
  }
};

const FIXTURE_ALT = {
  ...FIXTURE_OK,
  periodo: { de: INI_ANT, ate: FIM_ANT },
  porDiaSemana: [
    { diaSemana: 5, J: 480, B: 0, D: 480, G: 408, F: 72, R: 60, razoes: { ocupacaoGrade: 0.85, folga: 0.15, reservavel: 0.125, preenchimentoGradePct: 85, folgaPct: 15, reservavelPct: 12.5 }, diagnostico: DIAG_OK },
    { diaSemana: 3, J: 480, B: 0, D: 480, G: 192, F: 288, R: 240, razoes: { ocupacaoGrade: 0.4, folga: 0.6, reservavel: 0.5, preenchimentoGradePct: 40, folgaPct: 60, reservavelPct: 50 }, diagnostico: DIAG_OK }
  ],
  porFaixaHora: [
    { hora: 16, faixa: '16:00-17:00', J: 60, B: 0, D: 60, G: 51, F: 9, R: 0, razoes: { ocupacaoGrade: 0.85, preenchimentoGradePct: 85 }, diagnostico: DIAG_OK },
    { hora: 9, faixa: '09:00-10:00', J: 60, B: 0, D: 60, G: 24, F: 36, R: 30, razoes: { ocupacaoGrade: 0.4, preenchimentoGradePct: 40 }, diagnostico: DIAG_OK }
  ],
  porDiaSemanaFaixaHora: [
    { diaSemana: 5, hora: 16, faixa: '16:00-17:00', J: 60, B: 0, D: 60, G: 51, F: 9, R: 0, razoes: { ocupacaoGrade: 0.85, preenchimentoGradePct: 85 }, diagnostico: DIAG_OK }
  ],
  totais: {
    J: 960, B: 0, D: 960, G: 600, F: 360, R: 300,
    razoes: { ocupacaoGrade: 0.625, folga: 0.375, reservavel: 0.3125, preenchimentoGradePct: 62.5, folgaPct: 37.5, reservavelPct: 31.3 },
    diagnostico: DIAG_OK
  }
};

const FIXTURE_UNIDADE_LACUNA = {
  periodo: { de: INI_ATUAL, ate: hojeSP },
  porProfissionalDia: [],
  porDiaSemana: [],
  porFaixaHora: [],
  porDiaSemanaFaixaHora: [],
  totais: {
    J: 0, B: 0, D: 0, G: 0, F: 0, R: null,
    razoes: { ocupacaoGrade: null, folga: null, reservavel: null, preenchimentoGradePct: null, folgaPct: null, reservavelPct: null },
    diagnostico: { coberturaIncompleta: true, ausenciaUnidade: true, reservavelDisponivel: false }
  },
  diagnostico: {
    escopo: 'unidade', escopoUnidade: 'aaaaaaaa-1111-4111-8111-111111111111', unidadeInferida: false,
    coberturaIncompleta: true, fonteEscala: 'sem_capacidade', escalaEstimada: false,
    ausenciaHora: false, ausenciaUnidade: true, reservavelDisponivel: false,
    contratoUnidadeConfiavel: false,
    lacunasContratoUnidade: ['disponibilidade_eventos_sem_unidade_id', 'comandos_sem_unidade_id']
  }
};

const FIXTURE_INCOMPLETA = {
  periodo: { de: INI_ANT, ate: FIM_ANT },
  porProfissionalDia: [],
  porDiaSemana: [
    { diaSemana: 1, J: 480, B: 0, D: 480, G: 240, F: 240, R: 240, razoes: { ocupacaoGrade: 0.5, preenchimentoGradePct: 50 }, diagnostico: DIAG_OK },
    { diaSemana: 2, J: 480, B: 0, D: 480, G: 0, F: 480, R: null, razoes: { ocupacaoGrade: 0, preenchimentoGradePct: 0 }, diagnostico: { coberturaIncompleta: true, escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false, reservavelDisponivel: false } }
  ],
  porFaixaHora: [
    { hora: 10, faixa: '10:00-11:00', J: 60, B: 0, D: 60, G: 0, F: 60, R: null, razoes: { ocupacaoGrade: 0, preenchimentoGradePct: 0 }, diagnostico: { coberturaIncompleta: true, escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false, reservavelDisponivel: false } }
  ],
  porDiaSemanaFaixaHora: [
    { diaSemana: 2, hora: 10, faixa: '10:00-11:00', J: 60, B: 0, D: 60, G: 0, F: 60, R: null, razoes: { ocupacaoGrade: 0, preenchimentoGradePct: 0 }, diagnostico: { coberturaIncompleta: true, escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false, reservavelDisponivel: false } }
  ],
  totais: {
    J: 960, B: 0, D: 960, G: 240, F: 720, R: null,
    razoes: { ocupacaoGrade: 0.25, folga: 0.75, reservavel: null, preenchimentoGradePct: 25, folgaPct: 75, reservavelPct: null },
    diagnostico: { coberturaIncompleta: true, escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false, reservavelDisponivel: false }
  },
  diagnostico: {
    escopo: 'empresa', escopoUnidade: null, unidadeInferida: false, coberturaIncompleta: true,
    fonteEscala: 'reconstruida', escalaEstimada: false, ausenciaHora: false, ausenciaUnidade: false,
    reservavelDisponivel: false, contratoUnidadeConfiavel: null, lacunasContratoUnidade: [],
    contadores: { agendamentosSemDuracao: 2, servicosSemDuracao: 0, pendenciasVinculo: 0 }
  }
};

async function entrar(b, email, { viewport = { width: 360, height: 800 } } = {}) {
  const ctx = await b.newContext({ viewport, deviceScaleFactor: 1, timezoneId: 'America/Sao_Paulo', reducedMotion: 'reduce' });
  const p = await ctx.newPage();
  await isolarFontesExternas(p);
  p.errs = [];
  p.pedidos = [];
  p.erroEsperado = null;
  p.on('pageerror', e => p.errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error' && /Content Security Policy/i.test(m.text())) p.errs.push('CSP: ' + m.text()); });
  p.on('response', r => { if (r.status() >= 400 && !p.erroEsperado?.(r)) p.errs.push(`${r.status()} ${r.url()}`); });
  p.on('request', r => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/')) p.pedidos.push(u.pathname + u.search);
  });
  await p.goto(BASE);
  await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email);
  await p.fill('#loginSenha', 'dev12345');
  await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });
  await p.waitForTimeout(400);
  return p;
}

(async () => {
  const b = await chromium.launch();

  // ---- 1. Gestor em mobile 360px: fluxo real pelo cartão Ocupação do Raio-X ----
  const a = await entrar(b, 'admin@dev.local');
  await a.click('#navDashboard');
  await a.waitForSelector('#painelBento');
  await a.waitForFunction(() => !/…/.test(document.getElementById('bentoDinheiroValor')?.textContent || '…'), null, { timeout: 15000 });
  await a.waitForTimeout(400);
  confere('abrir o Painel não chama /insights/capacity-history antes da folha', !a.pedidos.some(x => x.startsWith('/api/insights/capacity-history')));

  await escolherLente(a, 'financeiro');
  confere('Raio-X visível na lente Financeiro sem regressão', await a.isVisible('#painelRaioX') && await a.isVisible('#raioOcupacao'));

  const respReal = a.waitForResponse(r => new URL(r.url()).pathname === '/api/insights/capacity-history', { timeout: 15000 });
  await a.click('#raioOcupacao');
  const rReal = await respReal;
  await a.waitForSelector('#folhaAgenda:not(.hidden)');
  await a.waitForSelector('#capacidadeHistoricaBloco:not(.hidden)');
  await a.waitForSelector('#capacidadeHistoricaCorpo .cap-meta', { timeout: 10000 });
  confere('cartão Ocupação abre folhaAgenda e consulta endpoint real com 200', rReal.status() === 200);
  confere('360px sem rolagem horizontal global no fluxo real', await a.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await a.keyboard.press('Escape');
  await a.waitForFunction(() => document.getElementById('folhaAgenda').classList.contains('hidden'));
  confere('Esc fecha folhaAgenda, mantém lente Financeiro e devolve foco ao cartão Ocupação',
    await a.getAttribute('#lenteFinanceiro', 'aria-selected') === 'true'
    && await a.evaluate(() => document.activeElement?.id === 'raioOcupacao'));

  // ---- 2. Fixture sintética por query (from/to): grade/legenda, dedup mesmo chip, 360px e desktop ----
  let modoRota = 'ok';
  let p1Liberar = null;
  let p1Iniciada = null;
  let p1PromessaInicio = null;
  let falharProxima = false;
  let divergirPeriodoProxima = false;

  const comPeriodo = (base, de, ate) => ({ ...base, periodo: { de, ate } });

  await a.route('**/api/insights/capacity-history*', async route => {
    const u = new URL(route.request().url());
    const qFrom = u.searchParams.get('from') || INI_ATUAL;
    const qTo = u.searchParams.get('to') || hojeSP;
    if (falharProxima) {
      falharProxima = false;
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'Falha simulada' } }) }).catch(() => {});
      return;
    }
    if (divergirPeriodoProxima) {
      divergirPeriodoProxima = false;
      // Envia período diferente da janela solicitada para provar rejeição do envelope divergente.
      const deErrado = qFrom === INI_ATUAL ? INI_ANT : INI_ATUAL;
      const ateErrado = qTo === hojeSP ? FIM_ANT : hojeSP;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data: comPeriodo(FIXTURE_ALT, deErrado, ateErrado) }) }).catch(() => {});
      return;
    }
    if (modoRota === 'race-p1') {
      modoRota = 'alt';
      const trava = new Promise(resolve => { p1Liberar = resolve; });
      if (p1Iniciada) p1Iniciada();
      await trava;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data: comPeriodo(FIXTURE_OK, qFrom, qTo) }) }).catch(() => {});
      return;
    }
    const mapa = { ok: FIXTURE_OK, alt: FIXTURE_ALT, unidade: FIXTURE_UNIDADE_LACUNA, incompleta: FIXTURE_INCOMPLETA };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data: comPeriodo(mapa[modoRota] || FIXTURE_OK, qFrom, qTo) }) }).catch(() => {});
  });

  // Troca período com folha fechada NÃO chama /insights/capacity-history; abrir carrega last_month com periodo.de/ate exato.
  const nAntesTrocaFechada = a.pedidos.length;
  await a.click('#painelPeriodo [data-atalho="last_month"]');
  await a.waitForTimeout(200);
  confere('troca de período com folha fechada não consulta /insights/capacity-history',
    !a.pedidos.slice(nAntesTrocaFechada).some(x => x.startsWith('/api/insights/capacity-history')));

  await a.click('#raioOcupacao');
  await a.waitForSelector('#capacidadeHistoricaCorpo .cap-heatmap', { timeout: 10000 });

  const corpoOk = await a.textContent('#capacidadeHistoricaCorpo');
  confere('período renderizado bate com a query last_month solicitada',
    corpoOk.includes(`${INI_ANT} a ${FIM_ANT}`), corpoOk.slice(0, 80));
  confere('legenda e destaques exibem ocupado/parcial/livre/bloqueado/desconhecido e melhores/piores',
    /Ocupado/.test(corpoOk) && /Parcial/.test(corpoOk) && /Livre/.test(corpoOk) && /Bloqueado/.test(corpoOk) && /Desconhecido/.test(corpoOk)
    && /Segunda/.test(corpoOk) && /Terça/.test(corpoOk) && /09:00-10:00/.test(corpoOk) && /14:00-15:00/.test(corpoOk));
  confere('células distinguem ocupado, bloqueado, bloqueio parcial (+Bloq.) e desconhecido',
    await a.locator('#capacidadeHistoricaCorpo .cap-cell--ocupado[data-cap-celula="1|9"]').count() === 1
    && await a.locator('#capacidadeHistoricaCorpo .cap-cell--bloqueado[data-cap-celula="1|12"]').count() === 1
    && await a.locator('#capacidadeHistoricaCorpo .cap-cell--parcial.cap-cell--com-bloqueio[data-cap-celula="3|11"]').count() === 1
    && /\+Bloq\./.test(await a.textContent('[data-cap-celula="3|11"]'))
    && await a.locator('#capacidadeHistoricaCorpo .cap-cell--desconhecido[data-cap-celula="0|9"]').count() === 1);

  const a11yOk = await a.evaluate(() => {
    const celulas = [...document.querySelectorAll('#capacidadeHistoricaCorpo .cap-cell')];
    const min44 = celulas.length > 0 && celulas.every(c => { const r = c.getBoundingClientRect(); return r.width >= 44 && r.height >= 44; });
    const tabela = document.querySelector('#capacidadeHistoricaCorpo table[role="table"]');
    const colTh = document.querySelectorAll('#capacidadeHistoricaCorpo thead th[scope="col"]').length;
    const rowTh = document.querySelectorAll('#capacidadeHistoricaCorpo tbody th[scope="row"]').length;
    const wrap = document.querySelector('#capacidadeHistoricaCorpo .cap-heatmap-wrap');
    return {
      min44,
      tabela: Boolean(tabela) && colTh === 8 && rowTh > 0,
      overflowWrap: wrap ? getComputedStyle(wrap).overflowX : '',
      semOverflowGlobal: document.documentElement.scrollWidth <= window.innerWidth
    };
  });
  confere('360px: alvos >= 44px, tabela acessível e rolagem localizada sem overflow global',
    a11yOk.min44 && a11yOk.tabela && a11yOk.overflowWrap === 'auto' && a11yOk.semOverflowGlobal, JSON.stringify(a11yOk));

  // Teclado: Enter em célula atualiza região aria-live="polite".
  await a.focus('[data-cap-celula="1|9"]');
  await a.keyboard.press('Enter');
  const detalheVivo = await a.textContent('#capacidadeHistoricaDetalhe');
  confere('teclado (Enter) atualiza detalhe acessível da célula em aria-live',
    /Segunda 09:00-10:00/.test(detalheVivo) && /90% ocupado/.test(detalheVivo), detalheVivo);

  // Desktop 1280px sem overflow e com mapa legível.
  await a.setViewportSize({ width: 1280, height: 900 });
  await a.waitForTimeout(150);
  confere('desktop 1280px sem overflow horizontal e heatmap visível',
    await a.isVisible('#capacidadeHistoricaCorpo .cap-heatmap')
    && await a.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await a.setViewportSize({ width: 360, height: 800 });
  await fecharFolhas(a);

  // REPRO BLOQUEANTE (#250): fechar, tocar novamente o MESMO chip ativo (last_month), reabrir em <30s.
  // Deve preservar mapa renderizado e cache (ZERO novo fetch com folha fechada nem na reabertura).
  const nMesmoChip = a.pedidos.length;
  await a.click('#painelPeriodo [data-atalho="last_month"]');
  await a.waitForTimeout(200);
  confere('mesmo chip com folha fechada não dispara fetch',
    !a.pedidos.slice(nMesmoChip).some(x => x.startsWith('/api/insights/capacity-history')));
  await a.click('#raioOcupacao');
  await a.waitForSelector('#folhaAgenda:not(.hidden)');
  await a.waitForTimeout(300);
  confere('reabrir em <30s após mesmo chip preserva mapa renderizado e dedup de cache (zero fetch extra)',
    await a.isVisible('#capacidadeHistoricaCorpo .cap-heatmap')
    && (await a.textContent('#capacidadeHistoricaCorpo')).includes(`${INI_ANT} a ${FIM_ANT}`)
    && !a.pedidos.slice(nMesmoChip).some(x => x.startsWith('/api/insights/capacity-history')));
  await fecharFolhas(a);

  // ---- 3. Null / lacunas: escopo unidade não confiável e coberturaIncompleta/R===null ----
  modoRota = 'unidade';
  await a.click('#painelPeriodo [data-atalho="month_to_date"]');
  await a.waitForTimeout(150);
  await a.click('#raioOcupacao');
  await a.waitForSelector('#capacidadeHistoricaCorpo [data-alerta="unidade"]', { timeout: 10000 });
  const txtUnidade = await a.textContent('#capacidadeHistoricaCorpo');
  confere('lacuna de unidade exibe Desconhecido, alerta e nunca sugere livre',
    /Desconhecido/.test(txtUnidade)
    && await a.locator('#capacidadeHistoricaCorpo [data-cap-destaques="indisponivel"]').count() === 1
    && await a.locator('#capacidadeHistoricaCorpo [data-cap-heatmap="vazio"]').count() === 1
    && !/0% livre|100% livre/i.test(txtUnidade));
  await fecharFolhas(a);

  modoRota = 'incompleta';
  await a.click('#painelPeriodo [data-atalho="last_month"]');
  await a.waitForTimeout(150);
  await a.click('#raioOcupacao');
  await a.waitForSelector('#capacidadeHistoricaCorpo [data-alerta="dados_incompletos"]', { timeout: 10000 });
  confere('coberturaIncompleta / R===null marca célula como Desconhecido (zero botão livre) e mostra alerta',
    await a.locator('#capacidadeHistoricaCorpo .cap-cell--desconhecido[data-cap-celula="2|10"]').count() === 1
    && await a.locator('#capacidadeHistoricaCorpo button.cap-cell--livre').count() === 0
    && /Não presumido livre/.test(await a.textContent('#capacidadeHistoricaCorpo')));
  await fecharFolhas(a);

  // ---- 4. Abort/race na troca de período + divergência de envelope + erro limpa UI antiga + retry ----
  modoRota = 'race-p1';
  p1PromessaInicio = new Promise(resolve => { p1Iniciada = resolve; });
  await a.click('#painelPeriodo [data-atalho="month_to_date"]');
  await a.waitForTimeout(150);
  await a.click('#raioOcupacao');
  await p1PromessaInicio;
  await fecharFolhas(a);
  // Trocar período aborta P1 pendente; abrir folha carrega P2 (FIXTURE_ALT).
  await a.click('#painelPeriodo [data-atalho="last_month"]');
  await a.waitForTimeout(150);
  await a.click('#raioOcupacao');
  await a.waitForSelector('#capacidadeHistoricaCorpo .cap-heatmap', { timeout: 10000 });
  if (p1Liberar) p1Liberar();
  await a.waitForTimeout(250);
  const txtAlt = await a.textContent('#capacidadeHistoricaCorpo');
  confere('CONTROLE NEGATIVO + abort/race: troca de período exibe P2 (Sexta 85%) e P1 atrasada não sobrescreve',
    /Sexta/.test(txtAlt) && /85%/.test(txtAlt) && txtAlt.includes(`${INI_ANT} a ${FIM_ANT}`) && !/71,4%/.test(txtAlt), txtAlt.slice(0, 140));
  await fecharFolhas(a);

  // Envelope periodo.de/ate divergente da janela solicitada: nunca renderiza período errado e permite retry.
  divergirPeriodoProxima = true;
  modoRota = 'ok';
  await a.click('#painelPeriodo [data-atalho="month_to_date"]');
  await a.waitForTimeout(150);
  await a.click('#raioOcupacao');
  await a.waitForSelector('#capacidadeHistoricaCorpo [role="alert"]', { timeout: 10000 });
  const txtDiverg = await a.textContent('#capacidadeHistoricaCorpo');
  confere('envelope periodo.de/ate divergente não renderiza período errado e exibe alerta + retry',
    /diverge/i.test(txtDiverg) && !txtDiverg.includes(INI_ANT) && !/Sexta|85%/.test(txtDiverg));
  await a.click('#capacidadeHistoricaCorpo [data-cap-retry]');
  await a.waitForSelector('#capacidadeHistoricaCorpo .cap-heatmap', { timeout: 10000 });
  confere('retry após divergência de envelope carrega o período MTD correto',
    (await a.textContent('#capacidadeHistoricaCorpo')).includes(`${INI_ATUAL} a ${hojeSP}`));
  await fecharFolhas(a);

  // Erro 500 limpa números antigos e botão retry recupera.
  a.erroEsperado = r => r.url().includes('/api/insights/capacity-history') && r.status() === 500;
  falharProxima = true;
  modoRota = 'alt';
  await a.click('#painelPeriodo [data-atalho="last_month"]');
  await a.waitForTimeout(150);
  await a.click('#raioOcupacao');
  await a.waitForSelector('#capacidadeHistoricaCorpo [role="alert"]', { timeout: 10000 });
  const txtErro = await a.textContent('#capacidadeHistoricaCorpo');
  const retryH = await a.locator('#capacidadeHistoricaCorpo .btn.btn-secondary.cap-retry').evaluate(n => n.getBoundingClientRect().height);
  confere('erro limpa UI antiga (zero números anteriores) e exibe retry >= 44px',
    !/Segunda|71,4%/.test(txtErro) && !txtErro.includes(`${INI_ATUAL} a ${hojeSP}`) && retryH >= 44, `${Math.round(retryH)}px`);
  await a.click('#capacidadeHistoricaCorpo [data-cap-retry]');
  await a.waitForSelector('#capacidadeHistoricaCorpo .cap-heatmap', { timeout: 10000 });
  confere('retry recupera os dados após erro 500', /Sexta/.test(await a.textContent('#capacidadeHistoricaCorpo')));
  a.erroEsperado = null;
  await fecharFolhas(a);
  await a.unroute('**/api/insights/capacity-history*');
  confere('gestor sem erro de página, CSP ou 4xx/5xx inesperado', a.errs.length === 0, a.errs.join(' | '));

  // ---- 5. Troca de conta/escopo no mesmo aparelho limpa estado + Recepção nunca consulta nem vê ----
  await sairDaConta(a);
  await a.waitForSelector('#loginScreen:not(.hidden)', { timeout: 15000 });
  const nAntesRec = a.pedidos.length;
  await a.fill('#loginEmail', 'recepcao@dev.local');
  await a.fill('#loginSenha', 'dev12345');
  await a.click('#btnLogin');
  await a.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 });
  await a.click('#navDashboard');
  await a.waitForSelector('#painelBento');
  await a.waitForTimeout(500);
  await abrirFolha(a, 'agenda');
  await a.waitForTimeout(600);
  const pedidosRec = a.pedidos.slice(nAntesRec);
  const estadoRec = await a.evaluate(() => ({
    oculto: document.getElementById('capacidadeHistoricaBloco')?.classList.contains('hidden'),
    vazio: (document.getElementById('capacidadeHistoricaCorpo')?.innerHTML || '') === ''
  }));
  confere('troca de conta + recepção: zero chamada a /insights/capacity-history e bloco oculto/vazio na folhaAgenda',
    !pedidosRec.some(x => x.startsWith('/api/insights/capacity-history')) && estadoRec.oculto && estadoRec.vazio,
    JSON.stringify({ pedidos: pedidosRec.filter(x => x.includes('capacity')), estadoRec }));
  confere('recepção sem erro de página, CSP ou 4xx/5xx', a.errs.length === 0, a.errs.join(' | '));

  await b.close();
  console.log('ERROS:', JSON.stringify(a.errs));
  process.exit(falhas || a.errs.length ? 1 : 0);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
