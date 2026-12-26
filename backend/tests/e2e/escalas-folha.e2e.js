// E2E (Playwright/Chromium, 390x844, CSP de produção) da folha única do dia (auditoria de Escalas, D-130):
//   1) a folha abre preenchida com o estado do dia (unidade e equipe pela semana padrão);
//   2) grava só o que mudou: desligar o Bruno vira folga só dele, sem exceção para a unidade nem para a Ana;
//   3) reabre mostrando a folga e, religado, o dia volta ao padrão (nada fica gravado);
//   4) horas novas da unidade viram horário especial; "Usar o horário padrão" desfaz;
//   5) fechar o salão com agendamento pede revisão de conflito; "Manter e salvar" grava o fechamento;
//   6) várias datas diferentes: a folha avisa e aplica a mudança a todas, preservando o resto;
//   7) folga marcada pela própria profissional (D-046) aparece travada para a gestão;
//   8) recepção: unidade só leitura, sem horas, mas dá folga pela folha;
//   9) sem violação de CSP, sem erro inesperado, alvos ≥ 44px, sem rolagem lateral;
//  11) PR D: lista em cartões; grupo coletivo com "Remover só para fulano" e "Remover de todos" (com
//      confirmação); a ficha diz "Remover só para Bruno"; "Bloquear um trecho do dia" abre direto o bloqueio.
//  10) Ficha do Profissional (PR C): "Configurar datas" abre a folha só com ele, unidade só leitura e
//      calendário de 3 modos dentro; uma sequência de 2 dias vira folga só dele, e a ficha mostra.
const { chromium } = require('playwright');
const { irParaGestao } = require('./navegacao');
const WEB = process.env.E2E_WEB || 'http://127.0.0.1:5599';
const API = process.env.E2E_API || 'http://127.0.0.1:3399';
const BASE = `${WEB}/index.html?apiBase=${API}/api`;
const ANA = 'aaaaaaaa-0000-4000-8000-000000000001';
const BRUNO = 'aaaaaaaa-0000-4000-8000-000000000002';
const CORTE = 'bbbbbbbb-0000-4000-8000-000000000001';
const db = async t => (await fetch(`${API}/__db/${t}`)).json();
const falhas = [];
const confere = (rotulo, ok, detalhe = '') => { console.log(`${ok ? 'OK ' : 'FALHOU'} ${rotulo}${detalhe ? ' | ' + detalhe : ''}`); if (!ok) falhas.push(rotulo); };
const add = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const [D1, D2, D3, D4, D5, D6, D7, D8, D9] = [4, 5, 6, 8, 9, 10, 11, 12, 13].map(n => add(hoje, n));
const ddmm = d => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

async function token(email) {
  const s = await (await fetch(`${API}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'dev12345' }) })).json();
  return { 'content-type': 'application/json', authorization: `Bearer ${s.data.access_token || s.data.session.access_token}` };
}
async function entrar(b, email, esperados = []) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'America/Sao_Paulo' });
  await ctx.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI || '(inline)'}`)); });
  const p = await ctx.newPage();
  p.erros = [];
  p.on('pageerror', e => p.erros.push(e.message));
  p.on('response', r => { const rota = `${r.status()} ${new URL(r.url()).pathname}`; if (r.status() >= 400 && !esperados.some(x => rota.startsWith(x))) p.erros.push(rota); });
  await p.goto(BASE); await p.waitForSelector('#loginScreen:not(.hidden)');
  await p.fill('#loginEmail', email); await p.fill('#loginSenha', 'dev12345'); await p.click('#btnLogin');
  await p.waitForSelector('#appRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
  await irParaGestao(p);
  await p.click('#subtabBtnEscalas'); await p.waitForSelector('#escCal [data-dia]', { timeout: 8000 }); await p.waitForTimeout(500);
  return p;
}
async function irAoMes(p, dia) {
  for (let i = 0; i < 4 && !(await p.locator(`#escCal [data-dia="${dia}"]:not(.fora)`).count()); i++) {
    const mes = await p.$eval('#escCal [data-dia]:not(.fora)', b => b.dataset.dia.slice(0, 7));
    await p.click(`#escCal [data-cal-nav="${dia.slice(0, 7) > mes ? 1 : -1}"]`); await p.waitForTimeout(300);
  }
}
async function abrirFolha(p, dia) {
  if (await p.locator('#escConteudo [data-esc-modo="single"]').count()) await p.click('#escConteudo [data-esc-modo="single"]');
  await irAoMes(p, dia);
  await p.click(`#escCal [data-dia="${dia}"]:not(.fora)`);
  await p.click(`#escCalDia [data-esc-dia-alterar="${dia}"]`);
  await p.waitForSelector('#modalEscDia:not(.hidden) #escDiaCorpo .esc-folha-bloco');
}
const salvar = async p => { await p.click('#btnEscDiaSalvar'); await p.waitForSelector('#modalEscDia', { state: 'hidden', timeout: 8000 }); await p.waitForTimeout(500); };
const doDia = async d => (await db('disponibilidade_excecoes')).filter(e => e.data_inicio <= d && e.data_fim >= d);

(async () => {
  const b = await chromium.launch();
  const adm = await token('admin@dev.local');
  // Agendamento da Ana em D2 (para o conflito) e folga do Bruno em D3 (para as datas diferentes).
  const ag = await (await fetch(`${API}/api/agenda`, { method: 'POST', headers: adm, body: JSON.stringify({ servicoId: CORTE, profissionalId: ANA, data: D2, horario: '10:00', clienteNome: 'Cliente Folha' }) })).json();
  console.log('AGENDAMENTO:', ag.ok);
  const folgaB = await (await fetch(`${API}/api/disponibilidade/excecoes`, { method: 'POST', headers: adm, body: JSON.stringify({ profissionalId: BRUNO, tipo: 'ausencia', dataInicio: D3, motivo: 'Médico' }) })).json();
  console.log('FOLGA BRUNO:', folgaB.ok);
  // D-046: a Ana (login de profissional) marca a própria folga em D5.
  const propria = await (await fetch(`${API}/api/disponibilidade/excecoes`, { method: 'POST', headers: await token('profissional@dev.local'), body: JSON.stringify({ profissionalId: ANA, tipo: 'ausencia', dataInicio: D5, motivo: 'Consulta' }) })).json();
  console.log('FOLGA DA ANA:', propria.ok);
  // Recesso coletivo em D9 (Ana e Bruno, mesmo motivo): vira um grupo na lista.
  const coletiva = await (await fetch(`${API}/api/disponibilidade/lote`, { method: 'POST', headers: adm, body: JSON.stringify({ profissionalIds: [ANA, BRUNO], operacao: { tipo: 'ausencia', dataInicio: D9, dataFim: D9, motivo: 'Recesso' } }) })).json();
  console.log('RECESSO COLETIVO:', coletiva.ok, coletiva.ok ? '' : JSON.stringify(coletiva).slice(0, 200));

  const a = await entrar(b, 'admin@dev.local', ['409 /api/disponibilidade/dias']);

  // 1) Preenchida com o estado do dia.
  await abrirFolha(a, D1);
  const f1 = await a.evaluate(() => ({
    titulo: document.getElementById('escDiaTitulo').textContent,
    unidade: document.querySelector('[data-folha-switch="unidade"]').checked,
    horas: [...document.querySelectorAll('[data-folha-hora="unidade"]')].map(i => i.value),
    equipe: [...document.querySelectorAll('[data-folha-prof]')].map(l => [l.querySelector('b').textContent, l.querySelector('[data-folha-switch]').checked, l.querySelector('.esc-folha-origem').textContent])
  }));
  confere('folha abre no dia, com a unidade e a equipe como estão', f1.titulo.includes(ddmm(D1)) && f1.unidade && f1.horas.join('-') === '09:00-13:00'
    && f1.equipe.length === 2 && f1.equipe.every(([, on, o]) => on && /Escala padrão: 09:00–13:00/.test(o)), JSON.stringify(f1));
  await a.screenshot({ path: require('path').join(require('os').tmpdir(), 'hopeos-escalas-folha.png') });
  const alvos = await a.$$eval('#modalEscDia button:not(.hidden), #modalEscDia input[type="time"], #modalEscDia label.hope-switch-linha', ns => ns.filter(n => n.offsetParent).map(n => Math.round(n.getBoundingClientRect().height)));
  confere('alvos de toque da folha ≥ 44px', alvos.length > 6 && alvos.every(h => h >= 44), JSON.stringify(alvos));

  // Com dois períodos, os campos de hora continuam legíveis (o "−" não pode esmagar os campos).
  await a.click(`[data-folha-mais-periodo="${ANA}"]`);
  const larguras = await a.$$eval(`[data-folha-hora="${ANA}"]`, ns => ns.map(n => Math.round(n.getBoundingClientRect().width)));
  confere('dois períodos: 4 campos de hora com ≥ 100px cada', larguras.length === 4 && larguras.every(w => w >= 100), JSON.stringify(larguras));
  await a.click(`[data-folha-tirar="${ANA}"][data-i="1"]`);
  // 2) Desligar o Bruno grava só a folga dele.
  await a.click(`[data-folha-switch="${BRUNO}"]`);
  confere('desligado mostra "Folga" ao lado (estado em texto)', /Folga/.test(await a.textContent(`[data-folha-prof="${BRUNO}"] .hope-switch-lado`)));
  await a.fill('#escDiaMotivo', 'Curso'); await salvar(a);
  const r2 = await doDia(D1);
  confere('grava só o que mudou: uma folga do Bruno e nada mais', r2.length === 1 && r2[0].profissional_id === BRUNO && r2[0].tipo === 'ausencia' && r2[0].motivo === 'Curso', JSON.stringify(r2.map(e => [e.profissional_id, e.tipo])));

  // 3) Reabre com a folga; religar volta ao padrão.
  await abrirFolha(a, D1);
  const reaberta = await a.evaluate(id => ({ on: document.querySelector(`[data-folha-switch="${id}"]`).checked, txt: document.querySelector(`[data-folha-prof="${id}"] .esc-folha-origem`).textContent }), BRUNO);
  confere('reabre mostrando a folga gravada', !reaberta.on && /Folga: Curso/.test(reaberta.txt), JSON.stringify(reaberta));
  await a.click(`[data-folha-switch="${BRUNO}"]`); await salvar(a);
  confere('religado: o dia volta ao padrão (nenhuma exceção)', (await doDia(D1)).length === 0);

  // 4) Horas novas da unidade = horário especial; "Usar o horário padrão" desfaz.
  await abrirFolha(a, D1);
  await a.fill('[data-folha-hora="unidade"][data-campo="fim"]', '17:00'); await salvar(a);
  const r4 = await doDia(D1);
  confere('horas novas viram horário especial da unidade', r4.length === 1 && !r4[0].profissional_id && r4[0].tipo === 'horario' && String(r4[0].fim).startsWith('17:00'), JSON.stringify(r4));
  await abrirFolha(a, D1);
  confere('reaberta diz "Horário especial"', /Horário especial/.test(await a.textContent('#modalEscDia .esc-folha-bloco')));
  await a.click('[data-folha-padrao="unidade"]'); await salvar(a);
  confere('"Usar o horário padrão" desfaz o horário especial', (await doDia(D1)).length === 0);

  // 5) Fechar com agendamento: revisão de conflito antes de gravar.
  await abrirFolha(a, D2);
  await a.click('[data-folha-switch="unidade"]');
  confere('salão fechado: equipe some e a folha diz por quê', await a.locator('[data-folha-prof]').count() === 0 && /ninguém atende/.test(await a.textContent('#escDiaCorpo')));
  await a.click('#btnEscDiaSalvar'); await a.waitForSelector('#escDiaErro:not(.hidden) #btnEscManter', { timeout: 8000 });
  confere('conflito listado antes de gravar e nada gravado ainda', /1 agendamento/.test(await a.textContent('#escDiaErro')) && (await doDia(D2)).length === 0);
  await a.click('#btnEscManter'); await a.waitForSelector('#modalEscDia', { state: 'hidden', timeout: 8000 }); await a.waitForTimeout(500);
  const r5 = await doDia(D2);
  confere('"Manter e salvar" grava o fechamento com a decisão registrada', r5.length === 1 && r5[0].tipo === 'fechamento'
    && (await db('disponibilidade_eventos')).some(e => (e.decisoes || []).some(d => d.decisao === 'manter')), JSON.stringify(r5.map(e => e.tipo)));

  // 6) Datas diferentes (D3 tem folga do Bruno, D4 não): aviso e mudança aplicada às duas.
  await a.click('#escConteudo [data-esc-modo="multi"]');
  const marcado = await a.$$eval('#escCal [data-dia][aria-pressed="true"]', bs => bs.map(x => x.dataset.dia));
  for (const d of marcado) { await irAoMes(a, d); await a.click(`#escCal [data-dia="${d}"]:not(.fora)`); }
  await irAoMes(a, D3);
  await a.click(`#escCal [data-dia="${D3}"]:not(.fora)`); await irAoMes(a, D4); await a.click(`#escCal [data-dia="${D4}"]:not(.fora)`);
  await a.click('#escCalDia [data-esc-configurar-datas]'); await a.waitForSelector('#modalEscDia:not(.hidden)');
  confere('folha de 2 datas avisa que não estão iguais', /2 datas/.test(await a.textContent('#escDiaTitulo')) && /não estão iguais/.test(await a.textContent('#escDiaCorpo')));
  await a.click(`[data-folha-switch="${ANA}"]`); await salvar(a);
  const r6a = await doDia(D3); const r6b = await doDia(D4);
  confere('Ana de folga nas duas datas; a folga do Bruno em D3 segue', r6a.some(e => e.profissional_id === ANA && e.tipo === 'ausencia') && r6b.some(e => e.profissional_id === ANA && e.tipo === 'ausencia')
    && r6a.some(e => e.profissional_id === BRUNO && e.motivo === 'Médico') && !r6b.some(e => e.profissional_id === BRUNO), JSON.stringify([r6a.length, r6b.length]));

  // 7) D-046: folga que a própria Ana marcou aparece travada para a gestão.
  await abrirFolha(a, D5);
  const trav = await a.evaluate(id => ({ dis: document.querySelector(`[data-folha-switch="${id}"]`).disabled, txt: document.querySelector(`[data-folha-prof="${id}"] .esc-folha-origem`).textContent }), ANA);
  confere('folga marcada pela profissional: travada e dita em texto', trav.dis && /marcada pelo profissional.*preservada/.test(trav.txt), JSON.stringify(trav));
  await a.click('#btnEscDiaCancelar');
  confere('admin: sem rolagem lateral', await a.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));

  // 10) Ficha do Bruno: folha só com ele, calendário dentro, sequência D7–D8 vira folga dele.
  await a.click('#btnFecharGestao').catch(() => {});
  await irParaGestao(a);
  await a.click('[data-subtab="profissionais"]');
  await a.locator(`#listProfissionais [data-id="${BRUNO}"] button[data-action="ficha-profissional"]`).click();
  await a.waitForSelector('#modalFichaProfissional:not(.hidden)');
  await a.click('#fichaProfTabs [data-ficha-tab="escala"]');
  await a.waitForSelector('#fichaProfPainel [data-ficha-pf="nova-excecao"]');
  const botoes = await a.$$eval('#fichaProfPainel .ficha-acao-btn', bs => bs.map(b => [b.dataset.fichaPf, b.className.includes('btn-primary')]));
  confere('ficha: "Editar escala semanal" é o primário e "Configurar datas" o secundário', JSON.stringify(botoes.filter(([k]) => ['editar-escala', 'nova-excecao'].includes(k))) === JSON.stringify([['editar-escala', true], ['nova-excecao', false]]), JSON.stringify(botoes));
  await a.click('#fichaProfPainel [data-ficha-pf="nova-excecao"]');
  await a.waitForSelector('#modalEscDia:not(.hidden) #escDiaCal [data-dia]');
  const fp = await a.evaluate(id => ({ titulo: document.getElementById('escDiaTitulo').textContent, linhas: [...document.querySelectorAll('[data-folha-prof]')].map(l => l.dataset.folhaProf),
    unidade: document.querySelectorAll('[data-folha-switch="unidade"]').length, leitura: (document.querySelector('.esc-folha-leitura') || {}).textContent || '' }), BRUNO);
  confere('folha da ficha: só o Bruno, unidade só leitura, título com o nome', /^Bruno · /.test(fp.titulo) && fp.linhas.join() === BRUNO && fp.unidade === 0 && /Aberto/.test(fp.leitura), JSON.stringify(fp));
  await a.click('#escDiaDatas [data-folha-modo="range"]');
  for (const d of [D7, D8]) {
    for (let i = 0; i < 3 && !(await a.locator(`#escDiaCal [data-dia="${d}"]:not(.fora)`).count()); i++) await a.click('#escDiaCal [data-cal-nav="1"]');
    await a.click(`#escDiaCal [data-dia="${d}"]:not(.fora)`);
  }
  await a.waitForFunction(() => /2 datas/.test(document.getElementById('escDiaTitulo').textContent));
  await a.click(`[data-folha-switch="${BRUNO}"]`); await a.fill('#escDiaMotivo', 'Viagem'); await salvar(a);
  const r10 = [...await doDia(D7), ...await doDia(D8)];
  confere('sequência pela ficha: folga do Bruno nas 2 datas e nada mais', r10.length === 2 && r10.every(e => e.profissional_id === BRUNO && e.tipo === 'ausencia' && e.motivo === 'Viagem'), JSON.stringify(r10.map(e => [e.profissional_id, e.tipo])));
  await a.locator('#fichaProfPainel .ficha-escala-excecao', { hasText: 'Viagem' }).first().waitFor({ timeout: 8000 });
  confere('a ficha mostra as folgas novas sem recarregar', await a.locator('#fichaProfPainel .ficha-escala-excecao', { hasText: 'Viagem' }).count() === 2);
  const recessoFicha = a.locator('#fichaProfPainel .ficha-escala-excecao', { hasText: 'Recesso' });
  confere('ficha: exceção coletiva diz "Remover só para Bruno"', (await recessoFicha.locator('[data-ficha-pf="remover-excecao"]').innerText()).trim() === 'Remover só para Bruno');

  // 11) Lista da Gestão (PR D): grupo do recesso com rótulos claros e "Remover de todos" com confirmação.
  await a.click('#modalFichaProfissional .modal-fechar').catch(() => {});
  await a.click('#btnFecharGestao').catch(() => {});
  await irParaGestao(a);
  await a.click('#subtabBtnEscalas'); await a.waitForSelector('#escExcecoes details.esc-grupo', { timeout: 8000 });
  const grupo = a.locator('#escExcecoes details.esc-grupo', { hasText: 'Recesso' });
  await grupo.locator('summary').click();
  const rotulos = await grupo.locator('[data-esc-remover]').allInnerTexts();
  confere('grupo: cada pessoa com "Remover só para …"', rotulos.map(t => t.trim()).sort().join('|') === 'Remover só para Ana|Remover só para Bruno', JSON.stringify(rotulos));
  confere('grupo: "Remover de todos (2)"', (await grupo.locator('[data-esc-remover-grupo]').innerText()).trim() === 'Remover de todos (2)');
  const cartao = await a.$eval('#escExcecoes > .esc-excecao, #escExcecoes .esc-excecao', n => ({ topo: !!n.querySelector('.esc-exc-topo .esc-chip'), desc: !!n.querySelector('.esc-exc-desc') }));
  confere('lista em cartões: alvo em selo e descrição embaixo', cartao.topo && cartao.desc, JSON.stringify(cartao));
  // Falha no meio (rede cai na 2ª remoção): a 1ª sai, a tela diz quem ficou e repetir termina o serviço.
  const ids = (await grupo.locator('[data-esc-remover-grupo]').getAttribute('data-esc-remover-grupo')).split(',');
  const nomeDe = async id => ((await db('disponibilidade_excecoes')).find(e => e.id === id) || {}).profissional_id === ANA ? 'Ana' : 'Bruno';
  const segundo = await nomeDe(ids[1]);
  await a.route(`**/api/disponibilidade/excecoes/${ids[1]}`, r => r.abort('internetdisconnected'));
  await grupo.locator('[data-esc-remover-grupo]').click();
  await a.waitForSelector('#confirm-action-ok', { timeout: 5000 });
  confere('remover de todos pede confirmação e nada sai antes', (await doDia(D9)).length === 2);
  await a.click('#confirm-action-ok');
  await a.locator('.toast-error', { hasText: 'Ficou para' }).waitFor({ timeout: 8000 });
  const aviso = await a.locator('.toast-error', { hasText: 'Ficou para' }).innerText();
  const sobrou = await doDia(D9);
  confere('falha no meio: 1 saiu, o aviso diz quem ficou e por quê', sobrou.length === 1 && sobrou[0].id === ids[1] && aviso.includes(segundo) && /sem conexão/.test(aviso) && /repetir é seguro/.test(aviso), aviso.replace(/\s+/g, ' '));
  await a.unroute(`**/api/disponibilidade/excecoes/${ids[1]}`);
  a.erros = a.erros.filter(x => !x.includes(ids[1]));
  await a.locator('#escExcecoes .esc-excecao', { hasText: 'Recesso' }).locator('[data-esc-remover]').click();
  await a.waitForFunction(() => ![...document.querySelectorAll('#escExcecoes .esc-excecao')].some(g => /Recesso/.test(g.textContent)), null, { timeout: 8000 });
  confere('repetir termina: recesso removido das duas pessoas', (await doDia(D9)).length === 0);

  // Idempotente: outra pessoa já removeu uma delas (404) — conta como removida, sem erro.
  const feriado = await (await fetch(`${API}/api/disponibilidade/lote`, { method: 'POST', headers: adm, body: JSON.stringify({ profissionalIds: [ANA, BRUNO], operacao: { tipo: 'ausencia', dataInicio: D9, dataFim: D9, motivo: 'Feriado' } }) })).json();
  await a.click('#btnFecharGestao').catch(() => {}); await irParaGestao(a);
  await a.click('#subtabBtnEscalas'); await a.locator('#escExcecoes details.esc-grupo', { hasText: 'Feriado' }).waitFor({ timeout: 8000 });
  const g2 = a.locator('#escExcecoes details.esc-grupo', { hasText: 'Feriado' }); await g2.locator('summary').click();
  const ids2 = (await g2.locator('[data-esc-remover-grupo]').getAttribute('data-esc-remover-grupo')).split(',');
  await fetch(`${API}/api/disponibilidade/excecoes/${ids2[0]}`, { method: 'DELETE', headers: adm, body: '{}' });
  const esperados404 = `404 /api/disponibilidade/excecoes/${ids2[0]}`;
  await g2.locator('[data-esc-remover-grupo]').click(); await a.click('#confirm-action-ok');
  await a.locator('.toast-success', { hasText: 'Removida de 2 pessoas' }).waitFor({ timeout: 8000 });
  confere('já removida por outro conta como removida', feriado.ok && (await doDia(D9)).length === 0);
  a.erros = a.erros.filter(x => x !== esperados404);

  // "Bloquear um trecho do dia…" abre direto o bloqueio (sem escolher intenção).
  await abrirFolha(a, D1);
  confere('atalho com o nome do que faz', (await a.innerText('#modalEscDia [data-folha-mais]')).trim() === 'Bloquear um trecho do dia…');
  await a.click('#modalEscDia [data-folha-mais]');
  await a.waitForSelector('#modalEscExcecao:not(.hidden) #escExcForm:not(.hidden)');
  confere('abre direto no bloqueio', /Bloqueio/.test(await a.textContent('#escExcTitulo')) && await a.isHidden('#escExcIntencoes'), await a.textContent('#escExcTitulo'));
  await a.click('#btnEscExcCancelar');

  // 8) Recepção: unidade só leitura e sem horas; dá folga pela folha.
  const r = await entrar(b, 'recepcao@dev.local');
  await abrirFolha(r, D6);
  const rec = await r.evaluate(() => ({ unidadeSwitch: document.querySelectorAll('[data-folha-switch="unidade"]').length, horas: document.querySelectorAll('#modalEscDia input[type="time"]').length, leitura: document.querySelector('.esc-folha-leitura') && document.querySelector('.esc-folha-leitura').textContent }));
  confere('recepção: unidade só leitura e sem campos de hora', rec.unidadeSwitch === 0 && rec.horas === 0 && /Aberto 09:00–13:00/.test(rec.leitura || ''), JSON.stringify(rec));
  await r.click(`[data-folha-switch="${BRUNO}"]`); await salvar(r);
  const r8 = await doDia(D6);
  confere('recepção deu folga ao Bruno pela folha', r8.length === 1 && r8[0].profissional_id === BRUNO && r8[0].tipo === 'ausencia', JSON.stringify(r8));

  for (const [nome, p] of [['admin', a], ['recepção', r]]) {
    const csp = await p.evaluate(() => window.__csp);
    confere(`${nome}: sem violação de CSP`, csp.length === 0, JSON.stringify(csp));
    confere(`${nome}: sem erro de página ou HTTP inesperado`, p.erros.length === 0, JSON.stringify(p.erros));
  }
  await b.close();
  console.log(falhas.length ? `FALHAS: ${falhas.join('; ')}` : 'TUDO OK');
  process.exit(falhas.length ? 1 : 0);
})().catch(e => { console.error('E2E FALHOU', e); process.exit(1); });
