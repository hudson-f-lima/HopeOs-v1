// E2E (Playwright/Chromium, 390×844) do D-088, parte 3, sob a CSP de produção: escala em lote, data
// especial (folga/bloqueio) e lembretes com o seletor de período.
// Roteiro (admin):
//   1) Data especial: atalhos para frente (Hoje, Amanhã, Esta semana, Próxima semana, Resto do mês,
//      Próximo mês, Personalizado); ontem fica desligado; "Próxima semana" preenche De/Até com dom–sáb;
//   2) Escala em lote (ausência da Ana): a prévia habilita Aplicar; mudar o período (Amanhã) desliga
//      Aplicar e limpa a prévia (prévia velha não vale para outro período);
//   3) Lembretes: atalhos Hoje, Amanhã, Personalizado; abre em Amanhã; um toque num dia do calendário
//      consulta aquele dia (?data=).
const { chromium } = require('playwright');
const { irParaGestao } = require('./navegacao');
const API = 'http://127.0.0.1:3399';
const APP = `http://127.0.0.1:5599/index.html?apiBase=${API}/api`;
const PROF_ANA = 'aaaaaaaa-0000-4000-8000-000000000001';
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`); if (!ok) falhas.push(rotulo); };
const add = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const dow = new Date(`${hoje}T12:00:00Z`).getUTCDay();
const proxDom = add(hoje, 7 - dow); const proxSab = add(proxDom, 6);

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI || '(inline)'}`)); });
  const p = await ctx.newPage();
  const erros = []; const consultas = [];
  p.on('pageerror', e => erros.push(e.message));
  p.on('response', r => { if (r.status() >= 500) erros.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  p.on('request', r => { const u = new URL(r.url()); if (u.pathname === '/api/agenda/lembretes') consultas.push(u.search); });
  await p.goto(APP); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', 'admin@dev.local'); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
  const atalhos = raiz => p.$$eval(`${raiz} [data-atalho]`, bs => bs.map(x => x.textContent.trim()));

  // 1) Data especial.
  await irParaGestao(p);
  await p.click('#subtabBtnEscalas'); await p.waitForSelector('#escConteudo .esc-linha');
  // Sem botão solto de "Nova data especial": o dia de hoje já vem escolhido e o cartão tem "Configurar esta data".
  await p.waitForSelector(`#escCalDia [data-esc-dia-alterar="${hoje}"]`); await p.click(`#escCalDia [data-esc-dia-alterar="${hoje}"]`);
  await p.waitForSelector('#modalEscDia:not(.hidden) [data-folha-mais]'); await p.click('#modalEscDia [data-folha-mais]');
  await p.waitForSelector('#modalEscExcecao:not(.hidden) #escExcForm:not(.hidden)'); await p.click('#btnEscExcVoltar');
  await p.waitForSelector('#modalEscExcecao:not(.hidden)');
  await p.click('[data-esc-intencao="folga"]'); // Onda 1 (D-126): a intenção vem antes do período
  const at1 = await atalhos('#escExcPeriodo');
  confere('data especial: atalhos para frente', at1.join('|') === 'Hoje|Amanhã|Esta semana|Próxima semana|Resto do mês|Próximo mês|Personalizado', at1.join('|'));
  confere('abre em hoje (De e Até)', (await p.inputValue('#escExcDe')) === hoje && (await p.inputValue('#escExcAte')) === hoje);
  await p.click('#escExcPeriodo [data-atalho="custom"]');
  const ontem = add(hoje, -1);
  const offOntem = await p.evaluate(d => { const x = document.querySelector(`#escExcPeriodo [data-dia="${d}"]`); return x ? x.disabled : 'fora do mês'; }, ontem);
  confere('ontem fica desligado', offOntem === true || offOntem === 'fora do mês', String(offOntem));
  await p.click('#escExcPeriodo [data-atalho="next_week"]');
  confere('"Próxima semana" preenche De/Até com domingo a sábado', (await p.inputValue('#escExcDe')) === proxDom && (await p.inputValue('#escExcAte')) === proxSab, `${await p.inputValue('#escExcDe')}..${await p.inputValue('#escExcAte')}`);
  await p.click('#btnEscExcCancelar').catch(async () => { await p.keyboard.press('Escape'); });
  await p.waitForSelector('#modalEscExcecao', { state: 'hidden' }).catch(() => {});

  // 2) Escala em lote.
  await p.click('#btnEscLote'); await p.waitForSelector('#modalEscLote:not(.hidden)');
  await p.check(`#escLoteAlvos input[data-lote-alvo="${PROF_ANA}"]`);
  await p.selectOption('#escLoteAcao', 'ausencia');
  await p.click('#escLotePeriodo [data-atalho="next_week"]');
  confere('lote: período no De/Até', (await p.inputValue('#escLoteDe')) === proxDom && (await p.inputValue('#escLoteAte')) === proxSab);
  await p.click('#btnEscLotePrevia'); await p.waitForSelector('#escLotePrevia p'); await p.waitForTimeout(300);
  const aplicarDepoisPrevia = await p.isDisabled('#btnEscLoteAplicar');
  await p.click('#escLotePeriodo [data-atalho="tomorrow"]'); await p.waitForTimeout(200);
  const depois = { desligado: await p.isDisabled('#btnEscLoteAplicar'), previa: (await p.textContent('#escLotePrevia')).trim() };
  confere('a prévia habilita Aplicar; mudar o período desliga Aplicar e limpa a prévia', !aplicarDepoisPrevia && depois.desligado && depois.previa === '', JSON.stringify({ aplicarDepoisPrevia, ...depois }));
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);

  // 3) Lembretes.
  await p.goto(APP); await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
  await p.click('#navAgenda'); await p.waitForTimeout(400);
  await p.click('#btnAgendaLembretes'); await p.waitForTimeout(900);
  const at3 = await atalhos('#lembretesPeriodo');
  const amanhaMarcado = await p.getAttribute('#lembretesPeriodo [data-atalho="tomorrow"]', 'aria-pressed');
  confere('lembretes: Hoje, Amanhã, Personalizado; abre em Amanhã', at3.join('|') === 'Hoje|Amanhã|Personalizado' && amanhaMarcado === 'true' && consultas[0] === `?data=${add(hoje, 1)}`, `${at3.join('|')} | ${amanhaMarcado} | ${consultas[0]}`);
  await p.click('#lembretesPeriodo [data-atalho="custom"]');
  const alvo = add(hoje, 2);
  if (!(await p.locator(`#lembretesPeriodo [data-dia="${alvo}"]:not(.fora)`).count())) await p.click('#lembretesPeriodo [data-cal-nav="1"]');
  const antes = consultas.length;
  await p.click(`#lembretesPeriodo [data-dia="${alvo}"]:not(.fora)`); await p.waitForTimeout(800);
  confere('um toque no calendário consulta aquele dia', consultas.length === antes + 1 && consultas[consultas.length - 1] === `?data=${alvo}`, JSON.stringify(consultas.slice(-2)));

  await p.screenshot({ path: '/tmp/hopeos-periodo-escala.png' });
  const csp = await p.evaluate(() => window.__csp);
  confere('sem violação de CSP', csp.length === 0, JSON.stringify(csp));
  confere('sem erro de página ou 5xx', erros.length === 0, JSON.stringify(erros));
  await b.close();
  console.log(falhas.length ? `FALHAS: ${falhas.join('; ')}` : 'TUDO OK');
  if (falhas.length) process.exitCode = 1;
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
