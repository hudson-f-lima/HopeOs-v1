// E2E (Playwright/Chromium) de horários e escalas (D-033) sob a CSP de produção.
// Data especial pela tela, efeito nos horários oferecidos, origem da regra, permissões por papel
// e conflito com agendamento existente (nada é gravado sem decisão).
const { chromium } = require('playwright');
const { irParaGestao } = require('./navegacao');
const WEB = process.env.E2E_WEB || 'http://127.0.0.1:5599';
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const BASE = `${WEB}/index.html?apiBase=${API}/api`;
const PROF_ANA = 'aaaaaaaa-0000-4000-8000-000000000001';
const PROF_BRUNO = 'aaaaaaaa-0000-4000-8000-000000000002';
const CORTE = 'bbbbbbbb-0000-4000-8000-000000000001';
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`); if (!ok) falhas.push(rotulo); };
const add = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const D = add(hoje, 3);

async function entrar(b, email, esperados = []) {
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  p.erros = [];
  p.pedidos = [];
  p.on('request', r => p.pedidos.push(new URL(r.url()).pathname));
  p.on('pageerror', e => p.erros.push(e.message));
  p.on('response', r => { const rota = `${r.status()} ${new URL(r.url()).pathname}`; if (r.status() >= 400 && !esperados.some(x => rota.startsWith(x))) p.erros.push(rota); });
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
  return p;
}
async function abrirEscalas(p) {
  await irParaGestao(p);
  await p.click('#subtabBtnEscalas'); await p.waitForSelector('#escConteudo .esc-linha');
}
const slots = (p, prof, data) => p.evaluate(async ([prof, data, serv]) => {
  const { api } = await import('/js/api.js');
  return api(`/agenda/slots?data=${data}&profissionalId=${prof}&servicoId=${serv}`);
}, [prof, data, CORTE]);

// D-088, parte 3 / D-127: as datas vêm do HopeDateCalendar (Personalizado + toques), como uma pessoa faria.
async function irAoMes(pg, raiz, dia) {
  for (let i = 0; i < 4 && !(await pg.locator(`${raiz} [data-dia="${dia}"]:not(.fora)`).count()); i++) {
    const mesVisivel = await pg.$eval(`${raiz} [data-dia]:not(.fora)`, b => b.dataset.dia.slice(0, 7));
    await pg.click(`${raiz} [data-cal-nav="${dia.slice(0, 7) > mesVisivel ? 1 : -1}"]`); await pg.waitForTimeout(300);
  }
}
async function tocarDia(pg, raiz, dia) {
  await irAoMes(pg, raiz, dia);
  await pg.click(`${raiz} [data-dia="${dia}"]:not(.fora)`);
}
async function escolherPeriodo(pg, raiz, de, ate) {
  await pg.click(`${raiz} [data-atalho="custom"]`);
  for (const dia of [de, ate]) await tocarDia(pg, raiz, dia);
}
async function escolherDia(pg, raiz, dia) {
  await pg.click(`${raiz} [data-atalho="custom"]`);
  await tocarDia(pg, raiz, dia);
}

// Onda 1 (D-126): modal por intenção.
async function abrirModal(pg) {
  // Auditoria de 07/12: a entrada é o cartão do dia (hoje vem escolhido), não um botão solto.
  // PR B: o cartão abre a folha única; as intenções (bloqueio de trecho, período longo) ficam em "Mais opções".
  await pg.waitForSelector('#escCalDia [data-esc-dia-alterar]'); await pg.click('#escCalDia [data-esc-dia-alterar]');
  await pg.waitForSelector('#modalEscDia:not(.hidden) [data-folha-mais]'); await pg.click('#modalEscDia [data-folha-mais]');
  // PR D: o atalho abre direto o bloqueio; "← Trocar o que fazer" leva às outras intenções.
  await pg.waitForSelector('#modalEscExcecao:not(.hidden) #escExcForm:not(.hidden)'); await pg.click('#btnEscExcVoltar');
  await pg.waitForSelector('#modalEscExcecao:not(.hidden) #escExcIntencoes:not(.hidden)');
}
const intencoesVisiveis = pg => pg.$$eval('#escExcIntencoes [data-esc-intencao]', ns => ns.filter(n => n.offsetParent).map(n => n.dataset.escIntencao));
async function umPeriodo(pg, ini, fim) {
  while (await pg.locator('#escExcPeriodos .esc-periodo').count() > 1) await pg.click('#escExcPeriodos .esc-periodo:last-child [data-esc-tirar]');
  if (!(await pg.locator('#escExcPeriodos .esc-periodo').count())) await pg.click('#btnEscExcMais');
  await pg.fill('#escExcPeriodos .esc-ini', ini); await pg.fill('#escExcPeriodos .esc-fim', fim);
}
async function fecharModal(pg) {
  await pg.click('#btnEscExcCancelar'); await pg.waitForSelector('#modalEscExcecao', { state: 'hidden' });
}

(async () => {
  const b = await chromium.launch();

  // ---- Proprietário: unidade abre mais cedo e mais tarde em D; Ana só à tarde em D ----
  const a = await entrar(b, 'admin@dev.local', ['409 /api/agenda', '409 /api/disponibilidade/excecoes']);
  // Onda 2 de desempenho: escalas, fichas e o estilo das escalas ficam fora do boot e descem ao abrir a tela.
  const sobDemanda = ['/js/ui/escalas.js', '/js/ui/fichas.js', '/css/escalas-intencoes.css'];
  const noBoot = a.pedidos.filter(u => sobDemanda.includes(u));
  confere('boot sem escalas.js, fichas.js nem escalas-intencoes.css', noBoot.length === 0, JSON.stringify(noBoot));
  await abrirEscalas(a);
  confere('abrir Horários e escalas baixa o módulo e o estilo da tela',
    a.pedidos.includes('/js/ui/escalas.js') && a.pedidos.includes('/css/escalas-intencoes.css') && !a.pedidos.includes('/js/ui/fichas.js'));
  confere('escalas: unidade e profissionais com a semana padrão', await a.locator('#escConteudo .esc-linha').count() >= 3);
  // Onda 1 (D-126): o modal começa pela intenção; sem "prioridade" e sem semanas alternadas na tela.
  await abrirModal(a);
  confere('admin vê as 4 intenções', JSON.stringify(await intencoesVisiveis(a)) === '["fechar","abrir","folga","bloqueio"]', JSON.stringify(await intencoesVisiveis(a)));
  const textoModal = (await a.textContent('#modalEscExcecao')).toLowerCase();
  confere('sem prioridade nem semanas alternadas no modal', !/prioridade|alternad|a cada \d+ semanas/.test(textoModal) && await a.locator('#modalEscExcecao [name*="semanas"], #modalEscExcecao [id*="Semanas"], #modalEscExcecao [id*="Prioridade"]').count() === 0);
  const alvosIntencao = await a.$$eval('#escExcIntencoes [data-esc-intencao]', ns => ns.map(n => Math.round(n.getBoundingClientRect().height)));
  confere('intenções com alvo de toque ≥ 44px', alvosIntencao.every(h => h >= 44), JSON.stringify(alvosIntencao));
  await a.click('[data-esc-intencao="abrir"]'); await a.waitForSelector('#escExcDiaBox:not(.hidden)');
  // D-127: o mesmo componente na tela principal, na data especial e no dia do "abrir".
  confere('mesmo HopeDateCalendar na tela, no período e no dia', await a.locator('#escCal[data-hope-cal], #escExcPeriodo[data-hope-cal], #escExcDiaCal[data-hope-cal]').count() === 3);
  const sw = a.locator('#escExcAbre');
  confere('interruptor "Salão abre" ligado no abrir', await sw.getAttribute('role') === 'switch' && await sw.isChecked() && /Abre/.test(await a.textContent('#escExcAbreEstado')));
  await escolherDia(a, '#escExcDiaCal', D);
  await umPeriodo(a, '08:00', '18:00');
  await a.waitForSelector(`#escExcEquipe [data-equipe-prof="${PROF_ANA}"]`);
  // Interruptor bidirecional: desligar registra folga; teclado e períodos múltiplos mantêm a edição local.
  const linhaB = `#escExcEquipe [data-equipe-prof="${PROF_BRUNO}"]`;
  await a.uncheck(`${linhaB} [data-equipe-marcar]`);
  const horasAntes = await a.locator(`${linhaB} .esc-ini`).count();
  await a.focus(`${linhaB} [data-equipe-marcar]`); await a.keyboard.press('Space');
  await a.waitForSelector(`${linhaB} .esc-ini`);
  const horasLigado = await a.locator(`${linhaB} .esc-ini`).count();
  await a.click(`${linhaB} [data-equipe-mais]`);
  confere('equipe aceita dois períodos e preserva o primeiro', await a.locator(`${linhaB} .esc-periodo`).count() === 2
    && Boolean(await a.locator(`${linhaB} .esc-ini`).first().inputValue()));
  await a.locator(`${linhaB} [data-equipe-tirar]`).last().click();
  confere('equipe mantém pelo menos um período ao remover', await a.locator(`${linhaB} .esc-periodo`).count() === 1
    && await a.locator(`${linhaB} [data-equipe-tirar]`).isDisabled());
  await a.uncheck(`${linhaB} [data-equipe-marcar]`);
  const horasDesligado = await a.locator(`${linhaB} .esc-ini`).count();
  confere('equipe: horas só com o interruptor ligado (teclado liga)', horasAntes === 0 && horasLigado > 0 && horasDesligado === 0
    && await a.getAttribute(`${linhaB} [data-equipe-marcar]`, 'role') === 'switch', JSON.stringify({ horasAntes, horasLigado, horasDesligado }));
  confere('prévia ao vivo mostra quem atende', /profissional\(is\) (?:já )?atendem|ninguém trabalha|nenhum profissional/.test(await a.textContent('#escExcPrevia')), (await a.textContent('#escExcPrevia')).trim());
  await a.check(`#escExcEquipe [data-equipe-prof="${PROF_ANA}"] [data-equipe-marcar]`);
  await a.waitForSelector(`#escExcEquipe [data-equipe-prof="${PROF_ANA}"] .esc-ini`);
  await a.fill(`#escExcEquipe [data-equipe-prof="${PROF_ANA}"] .esc-ini`, '14:00'); await a.fill(`#escExcEquipe [data-equipe-prof="${PROF_ANA}"] .esc-fim`, '18:00');
  await a.fill('#escExcMotivo', 'Mutirão');
  await a.click('#btnEscExcSalvar'); await a.waitForSelector('#modalEscExcecao', { state: 'hidden' });
  await a.waitForSelector('.esc-excecao');
  const horD = (await db('disponibilidade_excecoes')).filter(e => e.data_inicio === D && e.tipo === 'horario');
  confere('desligado não vai: só unidade e Ana em D', horD.length === 2 && !horD.some(e => e.profissional_id === PROF_BRUNO), JSON.stringify(horD.map(e => e.profissional_id)));
  // D-127: ponto semântico e faixa do dia na tela principal.
  await a.waitForSelector('#escCal [data-dia]'); await irAoMes(a, '#escCal', D);
  await a.waitForSelector(`#escCal [data-dia="${D}"][data-dot]`);
  confere('dia especial com ponto "special"', await a.getAttribute(`#escCal [data-dia="${D}"]:not(.fora)`, 'data-dot') === 'special');
  const celulas = await a.$$eval('#escCal .hcal-dia', ns => ({ umPonto: ns.every(n => n.querySelectorAll('.hcal-dot').length === 1), simbolos: ns.some(n => /[✕★⚠–]/.test(n.textContent)), alturas: ns.map(n => n.getBoundingClientRect().height) }));
  confere('célula limpa: 1 ponto no máximo, sem ✕★⚠, toque ≥ 44px', celulas.umPonto && !celulas.simbolos && celulas.alturas.every(h => h >= 44), JSON.stringify({ ...celulas, alturas: Math.min(...celulas.alturas) }));
  confere('datas especiais listadas na tela', await a.locator('.esc-excecao').count() === 3, String(await a.locator('.esc-excecao').count()));
  const ana = (await slots(a, PROF_ANA, D)).slots.map(s => s.horario);
  const bruno = (await slots(a, PROF_BRUNO, D)).slots.map(s => s.horario);
  confere('Ana só no horário excepcional (14–18)', ana.includes('14:00') && !ana.includes('09:00') && !ana.some(h => h > '17:15'), ana.join(','));
  confere('interruptor desligado grava ausência e não oferece Bruno', bruno.length === 0
    && (await db('disponibilidade_excecoes')).some(e => e.profissional_id === PROF_BRUNO && e.data_inicio === D && e.tipo === 'ausencia'), bruno.join(','));
  const outro = (await slots(a, PROF_ANA, add(D, 7))).slots.map(s => s.horario);
  confere('na semana seguinte a regra recorrente volta', outro.includes('09:00') && !outro.includes('14:00'), outro.join(','));

  // ---- Conflito: agendamento da Ana às 15:00 em D; tirar o horário excepcional exige decisão ----
  const ag = await a.evaluate(async ([prof, data, serv]) => { const { api } = await import('/js/api.js'); return api('/agenda', { method: 'POST', body: { servicoId: serv, profissionalId: prof, data, horario: '15:00' } }); }, [PROF_ANA, D, CORTE]);
  confere('agendamento dentro da disponibilidade aceito', Boolean(ag && ag.id));
  const fora = await a.evaluate(async ([prof, data, serv]) => { const { api } = await import('/js/api.js'); try { await api('/agenda', { method: 'POST', body: { servicoId: serv, profissionalId: prof, data, horario: '10:00' } }); return 'gravou'; } catch (e) { return e.code; } }, [PROF_ANA, D, CORTE]);
  confere('servidor recusa fora da disponibilidade', fora === 'FORA_DA_DISPONIBILIDADE', fora);
  await abrirModal(a); await a.click('[data-esc-intencao="folga"]');
  await a.selectOption('#escExcAlvo', PROF_ANA);
  await escolherPeriodo(a, '#escExcPeriodo', D, D);
  await a.click('#btnEscExcSalvar'); await a.waitForSelector('#escExcErro:not(.hidden) .esc-conflitos');
  confere('conflito mostrado com o agendamento afetado', /15:00/.test(await a.textContent('#escExcErro')));
  confere('nada gravado sem decisão', !(await db('disponibilidade_excecoes')).some(e => e.tipo === 'ausencia' && e.profissional_id === PROF_ANA));
  await a.click('#btnEscManter'); await a.waitForSelector('#modalEscExcecao', { state: 'hidden' });
  confere('mantido e registrado; o agendamento continua', (await db('disponibilidade_excecoes')).some(e => e.tipo === 'ausencia') && (await db('agendamentos')).find(x => x.id === ag.id).status === 'agendado'
    && (await db('disponibilidade_eventos')).some(e => (e.decisoes || []).some(d => d.decisao === 'manter')));
  await a.waitForSelector('#escCal [data-dia]'); await irAoMes(a, '#escCal', D);
  await a.waitForSelector(`#escCal [data-dia="${D}"][data-dot="conflict"]`, { timeout: 8000 }).catch(() => {});
  confere('conflito vence no ponto do dia', await a.getAttribute(`#escCal [data-dia="${D}"]:not(.fora)`, 'data-dot') === 'conflict');
  await a.click(`#escCal [data-dia="${D}"]:not(.fora)`); await a.waitForSelector('#escCalDia .esc-cal-dia-itens');
  const faixa = (await a.textContent('#escCalDia')).replace(/\s+/g, ' ');
  confere('faixa do dia: agendamentos, conflito e "Configurar esta data"', /1 agendamento\(s\)/.test(faixa) && /conflito/.test(faixa) && /Horário especial/.test(faixa) && await a.locator('#escCalDia [data-esc-dia-alterar]').count() === 1, faixa);
  const origem = await slots(a, PROF_ANA, D);
  confere('origem da regra explicada na agenda', origem.slots.length === 0 && /ausente/i.test(origem.disponibilidade.origem), origem.disponibilidade.origem);
  const alvos = await a.$$eval('#escConteudo button, .esc-excecao button', ns => ns.filter(n => n.offsetParent).map(n => Math.round(n.getBoundingClientRect().height)));
  confere('alvos de toque ≥ 44px', alvos.every(h => h >= 44), JSON.stringify(alvos));
  // ---- Onda 2 (D-035): modelo pela tela e alteração em lote com prévia ----
  await a.click('#btnEscNovoModelo'); await a.waitForSelector('#modalEscSemanal:not(.hidden)');
  await a.fill('#escSemanalNome', 'Equipe de sábado');
  await a.click('#escSemana [data-esc-mais="6"]');
  await a.fill('#escSemana .esc-dia[data-dia="6"] .esc-ini', '08:00'); await a.fill('#escSemana .esc-dia[data-dia="6"] .esc-fim', '12:00');
  await a.click('#btnEscSemanalSalvar'); await a.waitForSelector('#modalEscSemanal', { state: 'hidden' });
  await a.waitForSelector('[data-esc-modelo-editar]');
  confere('modelo criado pela tela', (await db('escala_modelos')).some(m => m.nome === 'Equipe de sábado' && m.conteudo.length === 1));
  const L = add(D, 9);
  await a.click('#btnEscLote'); await a.waitForSelector('#modalEscLote:not(.hidden)');
  await a.check(`#escLoteAlvos input[data-lote-alvo="${PROF_ANA}"]`); await a.check(`#escLoteAlvos input[data-lote-alvo="${PROF_BRUNO}"]`);
  await a.selectOption('#escLoteAcao', 'ausencia');
  await escolherPeriodo(a, '#escLotePeriodo', L, L); await a.fill('#escLoteMotivo', 'Treinamento');
  confere('aplicar só depois da prévia', await a.isDisabled('#btnEscLoteAplicar'));
  await a.click('#btnEscLotePrevia'); await a.waitForSelector('#escLotePrevia p');
  const previa = await a.textContent('#escLotePrevia');
  confere('prévia mostra quem e o quê, sem gravar', /Ana/.test(previa) && /Bruno/.test(previa) && /Ausência/.test(previa) && !(await db('disponibilidade_excecoes')).some(e => e.data_inicio === L), previa.replace(/\s+/g, ' ').slice(0, 160));
  await a.click('#btnEscLoteAplicar'); await a.waitForSelector('#modalEscLote', { state: 'hidden' });
  const aus = (await db('disponibilidade_excecoes')).filter(e => e.data_inicio === L && e.tipo === 'ausencia').map(e => e.profissional_id).sort();
  confere('lote aplicado aos dois', JSON.stringify(aus) === JSON.stringify([PROF_ANA, PROF_BRUNO].sort()), JSON.stringify(aus));
  // ---- Onda 1: recesso coletivo numa linha que expande ----
  await a.waitForSelector('details.esc-grupo');
  const grupo = a.locator('details.esc-grupo', { hasText: 'Treinamento' });
  confere('ausência coletiva agrupada numa linha', await grupo.count() === 1 && /2 profissionais/.test(await grupo.locator('summary').innerText()), (await grupo.locator('summary').innerText()).replace(/\s+/g, ' '));
  const fechado = await grupo.locator('.esc-grupo-itens').isVisible();
  await grupo.locator('summary').click();
  const itensGrupo = await grupo.locator('.esc-grupo-itens .esc-excecao').allInnerTexts();
  confere('grupo expande e mostra cada pessoa', !fechado && itensGrupo.length === 2 && itensGrupo.some(t => /Ana/.test(t)) && itensGrupo.some(t => /Bruno/.test(t)), JSON.stringify(itensGrupo));
  const altGrupo = await grupo.locator('summary').evaluate(n => n.getBoundingClientRect().height);
  confere('linha do grupo com alvo ≥ 44px', altGrupo >= 44, String(altGrupo));
  // ---- Onda 1: aviso humano quando a unidade abre e ninguém trabalha (todos em treinamento em L) ----
  await abrirModal(a); await a.click('[data-esc-intencao="abrir"]');
  await escolherDia(a, '#escExcDiaCal', L);
  // Espera a prévia de L (não a do dia em que o modal abriu, que também pode não ter ninguém).
  await a.waitForFunction(ddmm => new RegExp(ddmm + ' é .+Quem vai atender\\?').test(document.querySelector('#escExcPrevia').textContent),
    `${L.slice(8, 10)}/${L.slice(5, 7)}`, { timeout: 5000 }).catch(() => {});
  const aviso = (await a.textContent('#escExcPrevia')).trim();
  confere('aviso humano: ninguém trabalha, quem vai atender?', new RegExp(`${L.slice(8, 10)}/${L.slice(5, 7)} é .+ e nenhum profissional trabalha\\. Quem vai atender\\?`).test(aviso), aviso);
  confere('salvar avisa que fica sem ninguém', /sem ninguém/.test(await a.textContent('#btnEscExcSalvar')));
  await fecharModal(a);
  // ---- Onda 1: copiar a escala de sábado preserva quem já tem folga na data ----
  const X = add(D, 12);
  await abrirModal(a); await a.click('[data-esc-intencao="folga"]');
  await a.selectOption('#escExcAlvo', PROF_BRUNO);
  await escolherPeriodo(a, '#escExcPeriodo', X, X); await a.fill('#escExcMotivo', 'Folga');
  await a.click('#btnEscExcSalvar'); await a.waitForSelector('#modalEscExcecao', { state: 'hidden' });
  await abrirModal(a); await a.click('[data-esc-intencao="abrir"]');
  await escolherDia(a, '#escExcDiaCal', X);
  await a.waitForSelector(`#escExcEquipe [data-equipe-prof="${PROF_BRUNO}"][data-estado="ausente"]`);
  await a.click('#btnEscCopiarSabado'); await a.waitForSelector('#escExcPrevia .esc-copia');
  const nota = await a.textContent('#escExcPrevia .esc-copia');
  const anaMarcada = await a.isChecked(`#escExcEquipe [data-equipe-prof="${PROF_ANA}"] [data-equipe-marcar]`);
  const anaHoras = await a.$$eval(`#escExcEquipe [data-equipe-prof="${PROF_ANA}"] .esc-periodo input`, ns => ns.map(n => n.value));
  const brunoCaixa = a.locator(`#escExcEquipe [data-equipe-prof="${PROF_BRUNO}"] [data-equipe-marcar]`);
  confere('cópia de sábado marca quem trabalha no sábado', anaMarcada && anaHoras.length >= 2 && anaHoras.every(Boolean), JSON.stringify(anaHoras));
  confere('cópia de sábado preserva a folga do Bruno', !(await brunoCaixa.isChecked()) && /Remova-a individualmente/.test(await a.textContent(`#escExcEquipe [data-equipe-prof="${PROF_BRUNO}"]`)) && /Preservado\(s\) por folga ou férias: Bruno/.test(nota)
    && /fica preservada/.test(await a.textContent(`#escExcEquipe [data-equipe-prof="${PROF_BRUNO}"]`)), nota);
  const antes = (await db('disponibilidade_excecoes')).filter(e => e.data_inicio === X).length;
  await fecharModal(a);
  confere('cópia não grava nada sem salvar', (await db('disponibilidade_excecoes')).filter(e => e.data_inicio === X).length === antes && antes === 1, String(antes));
  // ---- D-127: fechar pelo interruptor (sem voltar), dia inteiro, ponto "closed" e passado desligado ----
  const F = add(D, 20);
  await abrirModal(a); await a.click('[data-esc-intencao="abrir"]');
  await a.uncheck('#escExcAbre');
  confere('virar o interruptor vira "Fechar" sem voltar', await a.isVisible('#escExcPeriodo') && await a.isHidden('#escExcDiaBox') && await a.isChecked('#escExcDiaInteiro') && await a.isHidden('#escExcPeriodosBox') && /Fechado/.test(await a.textContent('#escExcAbreEstado')));
  await a.uncheck('#escExcDiaInteiro');
  const trecho = await a.isVisible('#escExcPeriodosBox') && await a.locator('#escExcPeriodos .esc-periodo').count() === 1;
  await a.check('#escExcDiaInteiro');
  confere('"Dia inteiro" desligado mostra o trecho; ligado esconde e limpa', trecho && await a.isHidden('#escExcPeriodosBox') && await a.locator('#escExcPeriodos .esc-periodo').count() === 0);
  await a.click('#escExcPeriodo [data-atalho="custom"]');
  const ontemE = add(hoje, -1);
  const ontemOff = await a.evaluate(d => { const x = document.querySelector(`#escExcPeriodo [data-dia="${d}"]`); return x ? x.disabled : 'fora'; }, ontemE);
  confere('dia antes de hoje desligado no modal', ontemOff === true || ontemOff === 'fora', String(ontemOff));
  const nomesPresets = await a.$$eval('#escExcPeriodo [data-atalho]', bs => bs.map(b => b.textContent.trim()).join('|'));
  confere('atalhos para frente no modal', nomesPresets === 'Hoje|Amanhã|Esta semana|Próxima semana|Resto do mês|Próximo mês|Personalizado', nomesPresets);
  await tocarDia(a, '#escExcPeriodo', F); await tocarDia(a, '#escExcPeriodo', F);
  await a.fill('#escExcMotivo', 'Inventário');
  await a.click('#btnEscExcSalvar'); await a.waitForSelector('#modalEscExcecao', { state: 'hidden' });
  const fech = (await db('disponibilidade_excecoes')).filter(e => e.data_inicio === F && e.tipo === 'fechamento');
  confere('fechamento do dia inteiro gravado', fech.length === 1 && !fech[0].profissional_id && !(fech[0].inicio || (fech[0].periodos || []).length), JSON.stringify(fech));
  await a.waitForSelector('#escCal [data-dia]'); await irAoMes(a, '#escCal', F);
  await a.waitForSelector(`#escCal [data-dia="${F}"][data-dot="closed"]`, { timeout: 8000 }).catch(() => {});
  confere('dia fechado com ponto "closed" e rótulo acessível', await a.getAttribute(`#escCal [data-dia="${F}"]:not(.fora)`, 'data-dot') === 'closed'
    && /fechado/.test(await a.getAttribute(`#escCal [data-dia="${F}"]:not(.fora)`, 'aria-label')));
  // ---- Onda 1: profissional sem login não fica "Aguardando aceite" para sempre ----
  const linhaBruno = (await a.locator('#escConteudo .esc-linha', { hasText: 'Bruno' }).first().innerText()).replace(/\s+/g, ' ');
  confere('Bruno sem login: status neutro, sem "Aguardando aceite"', !/Aguardando aceite/.test(linhaBruno) && /Ativo — gerido pela recepção/.test(linhaBruno), linhaBruno);
  confere('status neutro aparece para quem não tem login', await a.locator('[data-aceite="sem_login"]').count() >= 1);
  console.log('ADMIN erros:', JSON.stringify(a.erros));
  await a.close();

  // ---- Recepção: vê, bloqueia, não muda horário da unidade nem escala ----
  const r = await entrar(b, 'recepcao@dev.local');
  await abrirEscalas(r);
  confere('recepção sem botões de horário da unidade, escala, lote e modelos', await r.locator('[data-esc-semanal], #btnEscLote, #btnEscNovoModelo').count() === 0);
  await abrirModal(r);
  const intRecep = await intencoesVisiveis(r);
  confere('recepção não fecha nem abre a unidade: só folga e bloqueio', JSON.stringify(intRecep) === '["folga","bloqueio"]', JSON.stringify(intRecep));
  await r.click('[data-esc-intencao="folga"]');
  const alvosRecep = await r.$$eval('#escExcAlvo option', os => os.map(o => o.value));
  confere('recepção não escolhe a unidade como alvo', !alvosRecep.includes(''), JSON.stringify(alvosRecep));
  await fecharModal(r);
  console.log('RECEPÇÃO erros:', JSON.stringify(r.erros));
  await r.close();

  // ---- Profissional: vê só a própria escala e bloqueia o próprio horário ----
  const p = await entrar(b, 'profissional@dev.local');
  await abrirEscalas(p);
  const nomes = await p.$$eval('#escConteudo .esc-linha b', ns => ns.map(n => n.textContent));
  confere('profissional vê a unidade e só a própria escala', JSON.stringify(nomes) === '["Unidade","Ana"]', JSON.stringify(nomes));
  await abrirModal(p);
  const intProf = await intencoesVisiveis(p);
  await p.click('[data-esc-intencao="bloqueio"]');
  const alvosProf = await p.$$eval('#escExcAlvo option', os => os.map(o => o.value));
  confere('profissional: só para si, só bloqueio e folga', JSON.stringify(alvosProf) === JSON.stringify([PROF_ANA]) && JSON.stringify(intProf) === '["folga","bloqueio"]', `${alvosProf} ${intProf}`);
  const amanha2 = add(D, 1);
  await escolherPeriodo(p, '#escExcPeriodo', amanha2, amanha2);
  await umPeriodo(p, '09:00', '10:00');
  await p.fill('#escExcMotivo', 'Médico');
  await p.click('#btnEscExcSalvar'); await p.waitForSelector('#modalEscExcecao', { state: 'hidden' });
  const bloq = (await slots(p, PROF_ANA, amanha2)).slots.map(s => s.horario);
  confere('bloqueio do próprio horário vale nos horários oferecidos', !bloq.includes('09:00') && bloq.includes('10:00'), bloq.join(','));
  // D-046: histórico com cópia conferível.
  await p.click('#btnEscHistorico'); await p.waitForSelector('#escHistorico [data-historico], #escHistorico [role="alert"]');
  const hist = (await p.textContent('#escHistorico')).replace(/\s+/g, ' ');
  confere('histórico mostra o bloqueio marcado pelo próprio profissional', /Ana marcou bloqueio em .* 09:00–10:00 · Médico · pelo próprio profissional/.test(hist), hist.slice(0, 200));
  const [download] = await Promise.all([p.waitForEvent('download'), p.click('#btnEscHistBaixar')]);
  const arquivo = require('fs').readFileSync(await download.path(), 'utf8');
  const sha = require('crypto').createHash('sha256').update(arquivo, 'utf8').digest('hex');
  confere('CSV baixado confere com o código SHA-256 da tela', hist.includes(sha) && arquivo.startsWith('evento,seq,hash,quando,acao,'), sha);
  console.log('PROFISSIONAL erros:', JSON.stringify(p.erros));
  await p.close();

  // ---- Recepção e admin: veem o bloqueio da Ana, mas não removem (D-046) ----
  for (const email of ['recepcao@dev.local', 'admin@dev.local']) {
    const q = await entrar(b, email);
    await abrirEscalas(q);
    const linha = q.locator('.esc-excecao', { hasText: 'Médico' });
    const texto = (await linha.innerText()).replace(/\s+/g, ' ');
    confere(`${email}: bloqueio da Ana marcado pelo profissional e sem "Remover"`, /marcado pelo profissional/.test(texto) && await linha.locator('[data-esc-remover]').count() === 0, texto);
    if (email === 'admin@dev.local') {
      await abrirModal(q); await q.click('[data-esc-intencao="abrir"]');
      await escolherDia(q, '#escExcDiaCal', amanha2);
      const linhaPropria = q.locator(`#escExcEquipe [data-equipe-prof="${PROF_ANA}"]`);
      await linhaPropria.getByText('Marcado pelo profissional (preservado)', { exact: true }).waitFor();
      confere('autonomia própria desabilita interruptor com selo explícito', await linhaPropria.locator('[data-equipe-marcar]').isDisabled());
      await fecharModal(q);
    }
    console.log(email, 'erros:', JSON.stringify(q.erros));
    if (q.erros.length) falhas.push(`${email} com erros`);
    await q.close();
  }

  await b.close();
  console.log('ERROS:', JSON.stringify(falhas));
  if (falhas.length) process.exitCode = 1;
})().catch(e => { console.error('E2E FALHOU', e.message); process.exit(1); });
